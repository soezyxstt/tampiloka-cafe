import { createHash } from 'node:crypto';
import rawConfig from '../../config/cafe.json' with { type: 'json' };
import { cafeConfig } from '../../src/config/cafe.ts';
import { getIdentityConfigFromEnv } from '../../src/auth/tampiloka-identity.ts';
import { and, eq } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import { outlets, tenants } from '../../src/db/schema.ts';
import { DEFAULT_OUTLET_ID, DEFAULT_TENANT_ID } from '../../src/db/seed.ts';

const headers = { 'cache-control': 'no-store' };
const canonicalConfig = JSON.stringify(rawConfig, (_key, value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
});
const configDigest = createHash('sha256').update(canonicalConfig).digest('hex');
// Set by the managed Next build. The fronting Worker does not supply this identity.
const buildRelease = process.env.TAMPILOKA_CAFE_BUILD_RELEASE;

export async function GET() {
  const unavailable = () => Response.json({ ready: false }, { status: 503, headers });
  const identity = getIdentityConfigFromEnv();
  const projectId = process.env.TAMPILOKA_PROJECT_ID;
  if (
    process.env.CAFE_RUNTIME_MODE !== 'production' || process.env.CAFE_DEMO_DB === '1' ||
    !projectId || !identity?.coreOutletId || !identity.serviceInstanceId || !identity.introspectionApiKey
  ) return unavailable();

  const database = process.env.DATABASE_PROVIDER ?? 'postgresql';
  if (
    database === 'postgresql' ? !/^postgres(?:ql)?:\/\//.test(process.env.DATABASE_URL ?? '') :
    database === 'turso' ? !/^libsql:\/\//.test(process.env.TURSO_DATABASE_URL ?? '') || !process.env.TURSO_AUTH_TOKEN :
    true
  ) return unavailable();

  try {
    const [outlet] = await db.select({ id: outlets.id, slug: outlets.slug, tenantId: outlets.tenantId }).from(outlets)
      .innerJoin(tenants, eq(outlets.tenantId, tenants.id))
      .where(and(
        eq(tenants.id, DEFAULT_TENANT_ID),
        eq(outlets.id, DEFAULT_OUTLET_ID),
        eq(tenants.slug, cafeConfig.venue.tenantSlug),
        eq(outlets.slug, cafeConfig.venue.outletSlug),
        eq(tenants.status, 'ACTIVE'),
      )).limit(1);
    if (!outlet) return unavailable();
    return Response.json({
      ready: true,
      projectId,
      tenantSlug: cafeConfig.venue.tenantSlug,
      outletSlug: outlet.slug,
      databaseOutletId: outlet.id,
      databaseTenantId: outlet.tenantId,
      configDigest,
      ...(buildRelease && { buildRelease }),
      issuer: identity.identityBaseUrl,
      organizationId: identity.organizationId,
      serviceId: identity.serviceInstanceId,
      outletId: identity.coreOutletId,
    }, { headers });
  } catch {
    return unavailable();
  }
}
