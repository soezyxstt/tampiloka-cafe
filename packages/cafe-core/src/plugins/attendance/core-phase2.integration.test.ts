import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pushSchema } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/pglite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createEvidenceLinks } from './evidence-links.ts';
import { attendanceEvidenceIntegrity } from './evidence-integrity-schema.ts';
import { createIdentityAttendanceRuntime } from './identity-runtime.ts';
import * as schema from './schema.ts';
import { createLocalEvidenceStore } from './storage/index.mjs';

const coreRoot = process.env.ATTENDANCE_TEST_CORE_ROOT;

test('uses built Core Phase 2 introspection for real outlet entitlements, geofences and reviewer scope', {
  skip: !coreRoot && 'set ATTENDANCE_TEST_CORE_ROOT to a built Phase 2 Core checkout',
}, async () => {
  const dist = resolve(coreRoot!, 'apps/identity/dist');
  const load = (file: string) => import(pathToFileURL(join(dist, file)).href);
  const [{ createIdentityDb }, { bootstrapIdentitySchema }, { createIdentityAuth }, { createIdentityApp }] =
    await Promise.all(['db/index.js', 'db/bootstrap.js', 'auth.js', 'app.js'].map(load));
  const directory = await mkdtemp(join(tmpdir(), 'attendance-core-phase2-'));
  const { client: identity, db } = createIdentityDb({ url: `file:${join(directory, 'identity.db')}` });
  const cafe = new PGlite();
  try {
    await bootstrapIdentitySchema(identity);
    const issuer = 'https://identity.test';
    const origin = 'https://portal.test';
    const key = 'test-introspection-key';
    const core = createIdentityApp({ db, introspectionApiKey: key,
      auth: createIdentityAuth({ db, secret: 'local-core-phase2-only-secret-32-bytes', baseURL: issuer }) });
    const now = new Date().toISOString();
    await identity.batch([
      { sql: "INSERT INTO organizations (id,slug,name,created_at,updated_at) VALUES ('tenant','tenant','Tenant',?,?), ('other','other','Other',?,?)", args: [now, now, now, now] },
      { sql: "INSERT INTO outlets (id,organization_id,slug,name,created_at) VALUES ('entitled','tenant','entitled','Entitled',?), ('denied','tenant','denied','Denied',?), ('other-outlet','other','other','Other',?)", args: [now, now, now] },
      { sql: "INSERT INTO service_instances (id,organization_id,service_type,label,base_url,created_at) VALUES ('service','tenant','cafe','Cafe','https://cafe.test',?)", args: [now] },
      ...['staff', 'owner', 'admin', 'foreign'].flatMap((actor) => {
        const tenant = actor === 'foreign' ? 'other' : 'tenant';
        return [
          { sql: 'INSERT INTO user (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)', args: [actor, actor, `${actor}@test.test`, Date.now(), Date.now()] },
          { sql: 'INSERT INTO memberships (id,organization_id,user_id,created_at) VALUES (?,?,?,?)', args: [`membership-${actor}`, tenant, actor, now] },
          { sql: 'INSERT INTO role_assignments (id,user_id,organization_id,role,created_at) VALUES (?,?,?,?,?)', args: [`role-${actor}`, actor, tenant, actor === 'foreign' ? 'admin' : actor, now] },
        ];
      }),
      { sql: "INSERT INTO organization_entitlements (organization_id,code,enabled,updated_at) VALUES ('tenant','selfie-attendance',1,?)", args: [now] },
      { sql: "INSERT INTO outlet_entitlements (outlet_id,code,enabled,updated_at) VALUES ('denied','selfie-attendance',0,?)", args: [now] },
      "INSERT INTO outlet_geofences (outlet_id, latitude, longitude, radius_meters) VALUES ('entitled',-6,107,100), ('denied',-6,107,100)",
    ], 'write');
    const database = drizzle(cafe, { schema });
    await (await pushSchema({ ...schema, attendanceEvidenceIntegrity }, drizzle(cafe))).apply();
    await database.insert(schema.attendanceEvents).values([
      { id: 'own-event', tenantId: 'tenant', outletId: 'entitled' },
      { id: 'foreign-event', tenantId: 'other', outletId: 'entitled' },
      { id: 'different-outlet', tenantId: 'tenant', outletId: 'denied' },
    ].map((row) => ({ ...row, staffId: 'staff', kind: 'IN', occurredAt: new Date(), sequence: 1,
      businessDate: '2026-01-02', shiftId: row.id, latitude: -6, longitude: 107, accuracyMeters: 3,
      evidenceKey: row.id, idempotencyKey: row.id, requestHash: row.id })));
    const pair = await generateKeyPair('ES256');
    const jwks = { keys: [await exportJWK(pair.publicKey)] };
    const store = createLocalEvidenceStore({ directory, retentionSeconds: 3600 });
    const createRuntime = (outletId: string) => createIdentityAttendanceRuntime({
      identity: { identityBaseUrl: issuer, organizationId: 'tenant', coreOutletId: outletId,
        serviceInstanceId: 'service', introspectionApiKey: key, localJwks: jwks,
        fetchImpl: ((input: RequestInfo | URL, init?: RequestInit) => core.request(input, init)) as typeof fetch },
      tenantSlug: 'tenant', outletSlug: outletId, timezone: 'Asia/Jakarta', businessCutoff: '00:00',
      maxAccuracyMeters: 40, maxLocationAgeMs: 60_000,
      runtime: { database: database as never, databaseKind: 'pglite', store, allowedOrigins: [origin],
        evidenceLinks: createEvidenceLinks('phase2-integration-evidence-key-32-bytes') },
    });
    const entitled = createRuntime('entitled');
    const denied = createRuntime('denied');
    async function get(runtime: typeof entitled, actor: string, query: string) {
      const token = await new SignJWT({ scope: 'tampiloka:workspaces' }).setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
        .setIssuer(issuer).setAudience(issuer).setSubject(actor).setExpirationTime('5m').sign(pair.privateKey);
      return runtime.handle(new Request(`https://cafe.test/api/attendance?${query}`, { headers: { authorization: `Bearer ${token}` } }));
    }
    const capability = 'resource=capabilities&tenantSlug=tenant&outletSlug=';
    assert.equal((await get(entitled, 'staff', capability + 'entitled')).status, 200);
    assert.equal((await get(denied, 'staff', capability + 'denied')).status, 403);
    await identity.execute("DELETE FROM outlet_geofences WHERE outlet_id='entitled'");
    assert.equal((await get(entitled, 'staff', capability + 'entitled')).status, 403);
    await identity.execute("INSERT INTO outlet_geofences VALUES ('entitled',-6,107,100)");
    const review = 'resource=review&outletId=entitled';
    for (const actor of ['owner', 'admin']) {
      const response = await get(entitled, actor, review);
      assert.equal(response.status, 200);
      const { events } = await response.json();
      assert.deepEqual(events.map(({ id }: { id: string }) => id), ['own-event']);
      assert.deepEqual(events[0].location, { latitude: -6, longitude: 107, accuracyMeters: 3 });
    }
    assert.equal((await get(entitled, 'foreign', review)).status, 403);
    assert.equal((await get(entitled, 'foreign', 'resource=evidence&outletId=entitled&id=own-event')).status, 403);
    assert.equal((await get(entitled, 'owner', 'resource=evidence&outletId=denied&id=different-outlet')).status, 403);
    await identity.execute("UPDATE memberships SET status='suspended' WHERE user_id='admin'");
    assert.equal((await get(entitled, 'admin', review)).status, 403);
  } finally {
    identity.close();
    await cafe.close();
    await rm(directory, { recursive: true, force: true });
  }
});
