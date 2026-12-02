import { getIdentityConfigFromEnv } from '../../auth/tampiloka-identity.ts';
import { cafeConfig } from '../../config/cafe.ts';
import { db, selectedDatabaseProvider } from '../../db/index.ts';
import { createEvidenceLinks } from './evidence-links.ts';
import { createIdentityAttendanceRuntime } from './identity-runtime.ts';
import { createS3EvidenceStore } from './storage/index.mjs';

function setting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

/** Server-only configuration for a Cafe bound to one Core tenant, service, and outlet. */
export function configureAttendance(): ReturnType<typeof createIdentityAttendanceRuntime> | null {
  if (process.env.ATTENDANCE_ENABLED !== '1') return null;
  if (selectedDatabaseProvider !== 'postgresql') throw new Error('Cafe attendance requires PostgreSQL');

  const identity = getIdentityConfigFromEnv();
  if (!identity?.coreOutletId || !identity.serviceInstanceId || !identity.introspectionApiKey) {
    throw new Error('Bind attendance to the Core organization, service, and outlet');
  }
  const { coreOutletId, serviceInstanceId, introspectionApiKey } = identity;
  const store = createS3EvidenceStore({
    endpoint: setting('ATTENDANCE_S3_ENDPOINT'),
    region: setting('ATTENDANCE_S3_REGION'),
    bucket: setting('ATTENDANCE_S3_BUCKET'),
    accessKeyId: setting('ATTENDANCE_S3_ACCESS_KEY_ID'),
    secretAccessKey: setting('ATTENDANCE_S3_SECRET_ACCESS_KEY'),
    sessionToken: process.env.ATTENDANCE_S3_SESSION_TOKEN,
    retentionSeconds: Number(setting('ATTENDANCE_RETENTION_SECONDS')),
  });
  return createIdentityAttendanceRuntime({
    identity: { ...identity, coreOutletId, serviceInstanceId, introspectionApiKey },
    tenantSlug: process.env.ATTENDANCE_TENANT_SLUG?.trim() || cafeConfig.venue.tenantSlug,
    outletSlug: process.env.ATTENDANCE_OUTLET_SLUG?.trim() || cafeConfig.venue.outletSlug,
    timezone: cafeConfig.timezone,
    businessCutoff: process.env.ATTENDANCE_BUSINESS_CUTOFF || '00:00',
    maxAccuracyMeters: Number(process.env.ATTENDANCE_MAX_ACCURACY_METERS ?? 50),
    maxLocationAgeMs: 60_000,
    runtime: {
      database: db,
      store,
      evidenceLinks: createEvidenceLinks(setting('ATTENDANCE_EVIDENCE_SIGNING_KEY')),
      allowedOrigins: setting('ATTENDANCE_ALLOWED_ORIGINS').split(',').map((origin) => origin.trim()),
    },
  });
}
