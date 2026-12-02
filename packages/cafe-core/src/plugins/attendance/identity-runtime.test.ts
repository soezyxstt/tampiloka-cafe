import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pushSchema } from 'drizzle-kit/api';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import sharp from 'sharp';
import { createEvidenceLinks } from './evidence-links.ts';
import { attendanceEvidenceIntegrity } from './evidence-integrity-schema.ts';
import { createIdentityAttendanceRuntime } from './identity-runtime.ts';
import * as schema from './schema.ts';
import { createLocalEvidenceStore } from './storage/index.mjs';

test('Core-gated attendance records server time and gives owner/admin expiring evidence access', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'identity-attendance-'));
  const client = new PGlite();
  try {
    const database = drizzle(client, { schema });
    await (await pushSchema({ ...schema, attendanceEvidenceIntegrity }, drizzle(client))).apply();
    const { privateKey, publicKey } = await generateKeyPair('ES256');
    const issuer = 'https://identity.test';
    const origin = 'https://portal.test';
    const roles: Record<string, string> = { employee: 'cashier', owner: 'owner', admin: 'admin' };
    let enabled = false;
    let geofence: { latitude: number; longitude: number; radiusMeters: number } | null = null;
    let evidenceClock = Date.now();
    const runtime = createIdentityAttendanceRuntime({
      identity: {
        identityBaseUrl: issuer,
        organizationId: 'tenant',
        coreOutletId: 'outlet',
        serviceInstanceId: 'cafe-service',
        introspectionApiKey: 'test-key',
        localJwks: { keys: [await exportJWK(publicKey)] },
        fetchImpl: async (url, init) => {
          assert.equal(url, `${issuer}/v1/access/introspect`);
          assert.equal(new Headers(init?.headers).get('x-tampiloka-introspect-key'), 'test-key');
          const request = JSON.parse(String(init?.body));
          assert.equal(request.organizationId, 'tenant');
          assert.equal(request.outletId, 'outlet');
          assert.equal(request.serviceInstanceId, 'cafe-service');
          const role = roles[request.userId];
          return Response.json({
            active: request.allowedRoles.includes(role), role,
            entitlements: enabled ? ['selfie-attendance'] : [], geofence,
          });
        },
      },
      tenantSlug: 'tenant-slug', outletSlug: 'outlet-slug', timezone: 'Asia/Jakarta',
      businessCutoff: '04:00', maxAccuracyMeters: 30, maxLocationAgeMs: 60_000,
      runtime: {
        database: database as never,
        databaseKind: 'pglite',
        store: createLocalEvidenceStore({ directory, retentionSeconds: 3600 }),
        evidenceLinks: createEvidenceLinks('local-test-evidence-signing-key-32-bytes', () => evidenceClock),
        allowedOrigins: [origin],
      },
    });
    const sign = (staffId: string, type = 'at+jwt') => new SignJWT({ scope: 'tampiloka:workspaces' })
      .setProtectedHeader({ alg: 'ES256', typ: type }).setIssuer(issuer).setAudience(issuer)
      .setSubject(staffId).setExpirationTime('5m').sign(privateKey);
    const [employee, owner, admin, invalidType] = await Promise.all([
      sign('employee'), sign('owner'), sign('admin'), sign('employee', 'JWT'),
    ]);
    function call(query: string, token: string, method = 'GET', body?: BodyInit, requestOrigin = origin) {
      const headers = new Headers({ origin: requestOrigin, 'sec-fetch-site': 'cross-site',
        'x-tampiloka-outlet-id': 'outlet', 'x-tampiloka-service-id': 'cafe-service' });
      if (token) headers.set('authorization', `Bearer ${token}`);
      return runtime.handle(new Request(`https://cafe.test/api/attendance${query}`, { method, headers, body }));
    }

    const capabilities = '?resource=capabilities&tenantSlug=tenant-slug&outletSlug=outlet-slug';
    const preflight = await call('', '', 'OPTIONS');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /X-Tampiloka-Outlet-Id.*X-Tampiloka-Service-Id/);
    assert.equal((await call('', '', 'OPTIONS', undefined, 'https://other.test')).status, 403);
    assert.equal((await call(capabilities, invalidType)).status, 401);
    assert.equal((await call(capabilities, employee)).status, 403, 'entitlement required');
    enabled = true;
    assert.equal((await call(capabilities, employee)).status, 403, 'geofence required');
    geofence = { latitude: -6, longitude: 107, radiusMeters: 100 };
    assert.equal((await call(capabilities, employee)).status, 200);
    assert.equal((await call(capabilities.replace('tenant-slug', 'other'), employee)).status, 403);
    const mismatched = await runtime.handle(new Request(`https://cafe.test/api/attendance${capabilities}`, {
      headers: { authorization: `Bearer ${employee}`, 'x-tampiloka-outlet-id': 'other' },
    }));
    assert.equal(mismatched.status, 403);

    const image = new Uint8Array(await sharp({ create: {
      width: 2, height: 2, channels: 3, background: 'white',
    } }).jpeg().toBuffer());
    const evidenceUrl = '?resource=evidence&outletId=outlet';
    assert.equal((await call(evidenceUrl, owner, 'POST', image)).status, 403);
    const upload = async () => {
      const response = await call(evidenceUrl, employee, 'POST', image);
      assert.equal(response.status, 201);
      return (await response.json()).evidenceKey as string;
    };
    const first = await upload();
    const capturedAt = new Date(Date.now() - 5_000).toISOString();
    const record = (kind: 'IN' | 'OUT', evidenceKey: string, location = { latitude: -6, longitude: 107, accuracyMeters: 5 }) =>
      call('', employee, 'POST', JSON.stringify({
        action: 'record', outletId: 'outlet', kind, evidenceKey,
        idempotencyKey: `test-attendance-${kind}`, location: { ...location, capturedAt },
      }));
    assert.equal((await (await record('IN', first, { ...geofence, accuracyMeters: 31 })).json()).error, 'LOW_ACCURACY');
    assert.equal((await (await record('IN', first, { ...geofence, latitude: -7, accuracyMeters: 5 })).json()).error, 'OUTSIDE_GEOFENCE');
    const inResponse = await record('IN', first);
    assert.equal(inResponse.status, 200);
    const checkedIn = await inResponse.json();
    assert.ok(Date.parse(checkedIn.occurredAt) > Date.parse(capturedAt));
    const outResponse = await record('OUT', await upload());
    assert.equal(outResponse.status, 200);
    assert.equal((await outResponse.json()).shiftId, checkedIn.shiftId);

    const reviewUrl = '?resource=review&outletId=outlet&staffId=employee';
    assert.equal((await call(reviewUrl, employee)).status, 403);
    assert.equal((await call(reviewUrl.replace('outletId=outlet', 'outletId=other'), owner)).status, 403);
    const review = await call(reviewUrl, owner);
    assert.equal(review.status, 200);
    const report = await review.json();
    assert.equal(report.events.length, 2);
    assert.deepEqual(report.events[1].location, { latitude: -6, longitude: 107, accuracyMeters: 5 });
    const myHistory = await (await call('?resource=history&outletId=outlet', employee)).json();
    assert.ok(myHistory.events.every((event: object) => !Object.hasOwn(event, 'location')));
    assert.deepEqual(myHistory.events.map((event: { evidence: unknown }) => event.evidence), [null, null]);
    const myStatus = await (await call(`?resource=status&outletId=outlet&idempotencyKey=test-attendance-IN&pendingEvidenceKey=${first}`, employee)).json();
    assert.equal(Object.hasOwn(myStatus.current, 'location'), false);
    assert.equal(myStatus.pendingOwned, true);
    assert.equal(myStatus.current.evidence, null);
    assert.equal(myStatus.operation.id, checkedIn.id);
    assert.equal(myStatus.operation.evidence, null);
    const proofUrl = report.events[1].evidence.readUrl;
    assert.equal((await call(`${evidenceUrl}&id=${first}`, employee)).status, 403);
    assert.equal((await call(proofUrl, employee)).status, 403);
    assert.equal((await call(`${evidenceUrl}&id=${first}`, owner)).status, 404);
    assert.equal((await call(proofUrl, admin)).status, 404, 'proof belongs to its original principal');
    const adminProof = (await (await call(reviewUrl, admin)).json()).events[1].evidence.readUrl;
    assert.equal((await call(adminProof, admin)).headers.get('content-type'), 'image/jpeg');
    assert.equal((await call(proofUrl, owner)).status, 200);
    const privatePath = join(directory, 'attendance', 'tenant', 'outlet', 'employee', first);
    const normalized = await readFile(privatePath);
    const changed = Buffer.from(normalized);
    changed[changed.length - 1] ^= 1;
    await writeFile(privatePath, changed);
    assert.equal((await call(proofUrl, owner)).status, 503);
    await writeFile(privatePath, normalized);
    enabled = false;
    assert.equal((await call(proofUrl, owner)).status, 403);
    enabled = true;
    evidenceClock += 60_001;
    assert.equal((await call(proofUrl, owner)).status, 404);
    await database.delete(attendanceEvidenceIntegrity)
      .where(eq(attendanceEvidenceIntegrity.evidenceId, first));
    const legacyReport = await (await call(reviewUrl, owner)).json();
    assert.equal(legacyReport.events[1].id, checkedIn.id);
    assert.equal(legacyReport.events[1].evidence, null);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
