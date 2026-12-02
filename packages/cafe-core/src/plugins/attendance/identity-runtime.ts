import { z } from 'zod';
import {
  introspectStaffAccess,
  verifyStaffIdentityRequest,
  type CafeStaffRole,
  type TampilokaIdentityConfig,
} from '../../auth/tampiloka-identity.ts';
import type { AttendancePrincipal, OutletPolicy } from './contracts.ts';
import type { EvidenceLinks } from './evidence-links.ts';
import { createAttendanceRuntime, type AttendanceRuntimeOptions } from './runtime.ts';
import { AttendanceError } from './service.ts';

const staffRoles: readonly CafeStaffRole[] = ['manager', 'cashier', 'kitchen', 'staff'];
const supervisorRoles: readonly CafeStaffRole[] = ['owner', 'admin'];
const reviewPermission = 'attendance:evidence:review';
const geofenceSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusMeters: z.number().min(1).max(10_000),
});

export type BoundAttendanceIdentity = TampilokaIdentityConfig & {
  coreOutletId: string;
  serviceInstanceId: string;
  introspectionApiKey: string;
};

export function createIdentityAttendanceRuntime(options: {
  identity: BoundAttendanceIdentity;
  tenantSlug: string;
  outletSlug: string;
  timezone: string;
  businessCutoff: string;
  maxAccuracyMeters: number;
  maxLocationAgeMs: number;
  runtime: Pick<AttendanceRuntimeOptions, 'database' | 'databaseKind' | 'store' | 'allowedOrigins'> & { evidenceLinks: EvidenceLinks };
}) {
  const { organizationId: tenantId, coreOutletId: outletId, serviceInstanceId } = options.identity;
  const issuer = new URL(options.identity.identityBaseUrl);
  const loopback = issuer.hostname === 'localhost' || issuer.hostname === '127.0.0.1';
  if (issuer.origin !== options.identity.identityBaseUrl ||
      (issuer.protocol !== 'https:' && !(issuer.protocol === 'http:' && loopback))) {
    throw new Error('Invalid attendance Identity issuer');
  }
  const identity = { ...options.identity, audience: issuer.origin };
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(options.businessCutoff) ||
      !Number.isFinite(options.maxAccuracyMeters) || options.maxAccuracyMeters <= 0 ||
      !Number.isFinite(options.maxLocationAgeMs) || options.maxLocationAgeMs <= 0) {
    throw new Error('Invalid attendance policy settings');
  }
  new Intl.DateTimeFormat('en', { timeZone: options.timezone });
  const policies = new WeakMap<AttendancePrincipal, OutletPolicy>();

  return createAttendanceRuntime({
    ...options.runtime,
    allowCrossSiteBearer: true,
    reviewerEvidenceOnly: true,
    retentionScope: { tenantId, outletId },
    principal: {
      async authenticate(request) {
        const outlet = request.headers.get('x-tampiloka-outlet-id');
        const service = request.headers.get('x-tampiloka-service-id');
        if ((outlet !== null && outlet !== outletId) || (service !== null && service !== serviceInstanceId)) {
          throw new AttendanceError('FORBIDDEN');
        }
        const access = await verifyStaffIdentityRequest(request.headers, {
          config: identity,
          explicitDemoBypass: false,
          requiredAccessTokenScope: 'tampiloka:workspaces',
          allowedRoles: [...staffRoles, ...supervisorRoles],
        });
        if (!access.ok) {
          if (access.status === 403) throw new AttendanceError('FORBIDDEN');
          return null;
        }
        if (access.mode !== 'identity') return null;
        const review = supervisorRoles.includes(access.role) && await introspectStaffAccess(identity, {
          userId: access.userId,
          outletId,
          serviceInstanceId,
          allowedRoles: supervisorRoles,
          requiredPermission: reviewPermission,
        });
        const reviewer = review && review.active === true && review.role && supervisorRoles.includes(review.role) ? review : null;
        const principal: AttendancePrincipal = {
          tenantId,
          staffId: access.userId,
          outletIds: staffRoles.includes(access.role) ? [outletId] : [],
          supervisorOutletIds: reviewer ? [outletId] : [],
        };
        const { entitlements, geofence } = reviewer ?? access.attendance ?? {};
        const parsed = geofenceSchema.safeParse(geofence);
        if (Array.isArray(entitlements) && entitlements.includes('selfie-attendance') && parsed.success) {
          policies.set(principal, {
            tenantId,
            outletId,
            ...parsed.data,
            maxAccuracyMeters: Math.min(options.maxAccuracyMeters, parsed.data.radiusMeters),
            maxLocationAgeMs: options.maxLocationAgeMs,
            timezone: options.timezone,
            businessCutoff: options.businessCutoff,
            requireFace: false,
            requireLiveness: false,
          });
        }
        return principal;
      },
    },
    async policy(tenant, outlet, principal) {
      return tenant === tenantId && outlet === outletId ? policies.get(principal) ?? null : null;
    },
    async resolveOutlet(tenantSlug, outletSlug) {
      return tenantSlug === options.tenantSlug && outletSlug === options.outletSlug ? [{ tenantId, outletId }] : [];
    },
    async member(tenant, outlet, staff) {
      if (tenant !== tenantId || outlet !== outletId) return false;
      const result = await introspectStaffAccess(identity, {
        userId: staff,
        outletId,
        serviceInstanceId,
        allowedRoles: staffRoles,
      });
      return result?.active === true && !!result.role && staffRoles.includes(result.role);
    },
  });
}
