import { cafeConfig } from '../../src/config/cafe';
import { getIdentityConfigFromEnv } from '../../src/auth/tampiloka-identity';
import { and, eq } from 'drizzle-orm';
import { db } from '../../src/db/index';
import { outlets, tenants } from '../../src/db/schema';

const headers = { 'cache-control': 'no-store' };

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
    const [outlet] = await db.select({ slug: outlets.slug }).from(outlets)
      .innerJoin(tenants, eq(outlets.tenantId, tenants.id))
      .where(and(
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
      issuer: identity.identityBaseUrl,
      organizationId: identity.organizationId,
      serviceId: identity.serviceInstanceId,
      outletId: identity.coreOutletId,
    }, { headers });
  } catch {
    return unavailable();
  }
}
