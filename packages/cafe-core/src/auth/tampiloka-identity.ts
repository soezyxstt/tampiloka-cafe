import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';

export type CafeStaffRole = 'owner' | 'admin' | 'manager' | 'cashier' | 'kitchen' | 'staff' | 'viewer';

const INTROSPECT_TIMEOUT_MS = 5_000;
const INTROSPECT_CACHE_TTL_MS = 10_000;
const INTROSPECT_CACHE_MAX_ENTRIES = 500;

type RemoteJWKSetFn = ReturnType<typeof createRemoteJWKSet>;
const remoteJwksByIssuer = new Map<string, RemoteJWKSetFn>();

function getMemoizedRemoteJWKSet(identityBaseUrl: string): RemoteJWKSetFn {
  let jwks = remoteJwksByIssuer.get(identityBaseUrl);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${identityBaseUrl}/.well-known/jwks.json`));
    remoteJwksByIssuer.set(identityBaseUrl, jwks);
  }
  return jwks;
}

type IntrospectResult =
  | { ok: true; data: CoreAccessResponse }
  | { ok: false; upstreamUnavailable: boolean };

const introspectCache = new Map<string, { data: CoreAccessResponse; expiresAt: number }>();
const inFlightIntrospections = new Map<string, Promise<IntrospectResult>>();

function buildIntrospectCacheKey(
  config: TampilokaIdentityConfig,
  scope: {
    userId: string;
    outletId: string | null;
    serviceInstanceId: string | null;
    allowedRoles: readonly CafeStaffRole[];
    requiredPermission?: string;
  },
): string {
  const rolesKey = [...scope.allowedRoles].sort().join(',');
  return [
    config.identityBaseUrl,
    config.organizationId,
    scope.userId,
    scope.outletId ?? '',
    scope.serviceInstanceId ?? '',
    rolesKey,
    scope.requiredPermission ?? '',
  ].join('|');
}

function setIntrospectCache(key: string, data: CoreAccessResponse, ttlMs: number): void {
  if (introspectCache.size >= INTROSPECT_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, entry] of introspectCache) {
      if (entry.expiresAt <= now) introspectCache.delete(k);
    }
    while (introspectCache.size >= INTROSPECT_CACHE_MAX_ENTRIES) {
      const oldestKey = introspectCache.keys().next().value;
      if (oldestKey === undefined) break;
      introspectCache.delete(oldestKey);
    }
  }
  introspectCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

export interface TampilokaIdentityConfig {
  identityBaseUrl: string;
  organizationId: string;
  /** Core service_instance ID registered in tampiloka-core */
  serviceInstanceId?: string;
  /** Default Core outlet ID registered in tampiloka-core */
  coreOutletId?: string;
  audience?: string;
  introspectionApiKey?: string;
  localJwks?: JSONWebKeySet;
  fetchImpl?: typeof fetch;
  /** Optional override for positive introspection cache TTL (ms). Defaults to 10s for real fetch and 0 for custom fetchImpl. */
  introspectionCacheTtlMs?: number;
}

interface CoreAccessResponse {
  active?: boolean;
  role?: CafeStaffRole | null;
  permissions?: string[];
  entitlements?: unknown;
  geofence?: unknown;
}

export type StaffAuthResult =
  | {
      ok: true;
      mode: 'identity' | 'demo_passthrough';
      userId: string;
      role: CafeStaffRole;
      permissions: string[];
      attendance?: { entitlements: unknown; geofence: unknown };
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      code: string;
      message: string;
    };

export function extractBearerToken(headers: Headers): string | null {
  const raw = headers.get('authorization');
  if (!raw) return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1]!.trim() : null;
}

export function getIdentityConfigFromEnv(): TampilokaIdentityConfig | null {
  const identityBaseUrl = process.env.TAMPILOKA_IDENTITY_URL?.trim();
  const organizationId = process.env.TAMPILOKA_ORG_ID?.trim();
  if (!identityBaseUrl || !organizationId) return null;
  return {
    identityBaseUrl: identityBaseUrl.replace(/\/$/, ''),
    organizationId,
    serviceInstanceId: process.env.TAMPILOKA_SERVICE_INSTANCE_ID?.trim() || undefined,
    coreOutletId: process.env.TAMPILOKA_OUTLET_ID?.trim() || undefined,
    audience: process.env.TAMPILOKA_AUTH_AUDIENCE?.trim() || undefined,
    introspectionApiKey: process.env.TAMPILOKA_INTROSPECTION_API_KEY?.trim() || undefined,
  };
}

export function isExplicitDemoAuthBypassAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'production' || env.CAFE_RUNTIME_MODE === 'production') return false;
  return env.CAFE_EXPLICIT_DEMO_AUTH_BYPASS === '1';
}

async function introspectStaffAccessDetailed(
  config: TampilokaIdentityConfig,
  scope: {
    userId: string;
    outletId: string | null;
    serviceInstanceId: string | null;
    allowedRoles: readonly CafeStaffRole[];
    requiredPermission?: string;
  },
): Promise<IntrospectResult> {
  const ttlMs =
    config.introspectionCacheTtlMs ?? (config.fetchImpl ? 0 : INTROSPECT_CACHE_TTL_MS);
  const cacheKey = buildIntrospectCacheKey(config, scope);

  if (ttlMs > 0) {
    const cached = introspectCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: true, data: cached.data };
    }
    if (cached) introspectCache.delete(cacheKey);

    const existingFlight = inFlightIntrospections.get(cacheKey);
    if (existingFlight) return existingFlight;
  }

  const perform = async (): Promise<IntrospectResult> => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (config.introspectionApiKey) headers['x-tampiloka-introspect-key'] = config.introspectionApiKey;
    try {
      const response = await (config.fetchImpl ?? fetch)(`${config.identityBaseUrl}/v1/access/introspect`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...scope, organizationId: config.organizationId }),
        redirect: 'error',
        signal: AbortSignal.timeout(INTROSPECT_TIMEOUT_MS),
      });
      if (response.status >= 500) {
        return { ok: false, upstreamUnavailable: true };
      }
      if (!response.ok) {
        return { ok: false, upstreamUnavailable: false };
      }
      const data = (await response.json()) as CoreAccessResponse;
      if (ttlMs > 0 && data && data.active === true && data.role) {
        setIntrospectCache(cacheKey, data, ttlMs);
      }
      return { ok: true, data };
    } catch {
      return { ok: false, upstreamUnavailable: true };
    }
  };

  if (ttlMs > 0) {
    const promise = perform().finally(() => {
      inFlightIntrospections.delete(cacheKey);
    });
    inFlightIntrospections.set(cacheKey, promise);
    return promise;
  }

  return perform();
}

export async function introspectStaffAccess(
  config: TampilokaIdentityConfig,
  scope: {
    userId: string;
    outletId: string | null;
    serviceInstanceId: string | null;
    allowedRoles: readonly CafeStaffRole[];
    requiredPermission?: string;
  },
): Promise<CoreAccessResponse | null> {
  const result = await introspectStaffAccessDetailed(config, scope);
  return result.ok ? result.data : null;
}

export async function verifyStaffIdentityRequest(
  headers: Headers,
  options: {
    outletId?: string | null;
    serviceInstanceId?: string | null;
    allowedRoles?: CafeStaffRole[];
    requiredPermission?: string;
    requiredAccessTokenScope?: string;
    config?: TampilokaIdentityConfig | null;
    explicitDemoBypass?: boolean;
  } = {}
): Promise<StaffAuthResult> {
  const config = options.config === undefined ? getIdentityConfigFromEnv() : options.config;

  if (!config) {
    const allowDemo =
      options.explicitDemoBypass === true &&
      process.env.NODE_ENV !== 'production' &&
      process.env.CAFE_RUNTIME_MODE !== 'production'
        ? true
        : options.explicitDemoBypass === undefined && isExplicitDemoAuthBypassAllowed();

    if (allowDemo) {
      return {
        ok: true,
        mode: 'demo_passthrough',
        userId: 'demo-staff',
        role: 'owner',
        permissions: ['*'],
      };
    }

    return {
      ok: false,
      status: 503,
      code: 'AUTH_NOT_CONFIGURED',
      message:
        'Konfigurasi Tampiloka Identity (TAMPILOKA_IDENTITY_URL & TAMPILOKA_ORG_ID) belum lengkap. Akses staf ditolak (fail-closed).',
    };
  }

  const token = extractBearerToken(headers);
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_TOKEN_REQUIRED',
      message: 'Token autentikasi Tampiloka Identity diperlukan untuk mengakses ruang staf.',
    };
  }

  let userId: string;
  try {
    const jwks = config.localJwks
      ? createLocalJWKSet(config.localJwks)
      : getMemoizedRemoteJWKSet(config.identityBaseUrl);

    const { payload } = await jwtVerify(token, jwks, {
      issuer: config.identityBaseUrl,
      audience: config.audience ?? config.identityBaseUrl,
      typ: options.requiredAccessTokenScope ? 'at+jwt' : undefined,
    });
    if (options.requiredAccessTokenScope &&
        (typeof payload.scope !== 'string' || !payload.scope.split(' ').includes(options.requiredAccessTokenScope))) {
      throw new Error('Missing access-token scope');
    }
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new Error('Missing sub claim');
    }
    userId = payload.sub;
  } catch (err: any) {
    const errCode = typeof err?.code === 'string' ? err.code : '';
    const errName = typeof err?.name === 'string' ? err.name : '';
    const errMessage = typeof err?.message === 'string' ? err.message : '';
    // Distinguish upstream JWKS fetch / network / timeout failures from invalid tokens
    const isNetworkTypeError =
      errName === 'TypeError' && /fetch|network|url|connect|socket|dns/i.test(errMessage);
    if (
      errName === 'AbortError' ||
      errName === 'TimeoutError' ||
      isNetworkTypeError ||
      errCode === 'ERR_JWKS_TIMEOUT' ||
      errCode === 'ERR_JWK_FETCH_FAILED'
    ) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_IDENTITY_UNAVAILABLE',
        message: 'Layanan autentikasi Tampiloka sedang tidak dapat dijangkau. Silakan coba lagi.',
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'AUTH_TOKEN_INVALID',
      message: 'Token autentikasi tidak valid atau telah kedaluwarsa.',
    };
  }

  // Server-side binding: never authorize one outlet/service while executing transactions against another
  if (config.coreOutletId && options.outletId && options.outletId !== config.coreOutletId) {
    return {
      ok: false,
      status: 403,
      code: 'OUTLET_CONTEXT_MISMATCH',
      message: 'Permintaan tidak sesuai dengan outlet yang terikat pada layanan ini.',
    };
  }
  if (
    config.serviceInstanceId &&
    options.serviceInstanceId &&
    options.serviceInstanceId !== config.serviceInstanceId
  ) {
    return {
      ok: false,
      status: 403,
      code: 'SERVICE_CONTEXT_MISMATCH',
      message: 'Permintaan tidak sesuai dengan instance layanan yang terikat.',
    };
  }

  const resolvedOutletId = config.coreOutletId ?? options.outletId ?? null;
  const resolvedServiceInstanceId = config.serviceInstanceId ?? options.serviceInstanceId ?? null;
  const allowedRoles = options.allowedRoles ?? ['owner', 'admin', 'manager', 'cashier', 'kitchen', 'staff'];

  const introspected = await introspectStaffAccessDetailed(config, {
    userId,
    outletId: resolvedOutletId,
    serviceInstanceId: resolvedServiceInstanceId,
    allowedRoles,
    requiredPermission: options.requiredPermission,
  });

  if (!introspected.ok) {
    if (introspected.upstreamUnavailable) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_INTROSPECTION_UNAVAILABLE',
        message: 'Layanan autentikasi Tampiloka sedang tidak dapat dijangkau. Silakan coba lagi.',
      };
    }
    return {
      ok: false,
      status: 403,
      code: 'AUTH_INTROSPECT_FAILED',
      message: 'Gagal memverifikasi hak akses ke Tampiloka Identity.',
    };
  }

  const body = introspected.data;
  if (body.active !== true || !body.role) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_ACCESS_DENIED',
      message: 'Akses ke outlet atau layanan ini tidak diizinkan atau telah dicabut.',
    };
  }

  const permissions = Array.isArray(body.permissions) ? body.permissions : [];
  if (!allowedRoles.includes(body.role)) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_ROLE_DENIED',
      message: 'Peran Anda tidak diizinkan untuk mengakses layanan ini.',
    };
  }
  if (
    options.requiredPermission &&
    !permissions.includes('*') &&
    !permissions.includes(options.requiredPermission)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_PERMISSION_DENIED',
      message: 'Izin yang diperlukan untuk tindakan ini tidak tersedia.',
    };
  }

  return {
    ok: true,
    mode: 'identity',
    userId,
    role: body.role,
    permissions,
    ...(options.requiredAccessTokenScope && {
      attendance: { entitlements: body.entitlements, geofence: body.geofence },
    }),
  };
}
