import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';

export type CafeStaffRole = 'owner' | 'admin' | 'manager' | 'cashier' | 'kitchen' | 'staff' | 'viewer';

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
}

export type StaffAuthResult =
  | {
      ok: true;
      mode: 'identity' | 'demo_passthrough';
      userId: string;
      role: CafeStaffRole;
      permissions: string[];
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

export async function verifyStaffIdentityRequest(
  headers: Headers,
  options: {
    outletId?: string | null;
    serviceInstanceId?: string | null;
    allowedRoles?: CafeStaffRole[];
    requiredPermission?: string;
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

  const jwks = config.localJwks
    ? createLocalJWKSet(config.localJwks)
    : createRemoteJWKSet(new URL(`${config.identityBaseUrl}/.well-known/jwks.json`));

  let userId: string;
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: config.identityBaseUrl,
      audience: config.audience ?? config.identityBaseUrl,
    });
    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new Error('Missing sub claim');
    }
    userId = payload.sub;
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_TOKEN_INVALID',
      message: 'Token autentikasi tidak valid atau telah kedaluwarsa.',
    };
  }

  const fetchFn = config.fetchImpl ?? fetch;
  const introspectHeaders: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (config.introspectionApiKey) {
    introspectHeaders['x-tampiloka-introspect-key'] = config.introspectionApiKey;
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

  const res = await fetchFn(`${config.identityBaseUrl}/v1/access/introspect`, {
    method: 'POST',
    headers: introspectHeaders,
    body: JSON.stringify({
      userId,
      organizationId: config.organizationId,
      outletId: resolvedOutletId,
      serviceInstanceId: resolvedServiceInstanceId,
      allowedRoles: options.allowedRoles ?? ['owner', 'admin', 'manager', 'cashier', 'kitchen', 'staff'],
      requiredPermission: options.requiredPermission,
    }),
  });

  if (!res.ok) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_INTROSPECT_FAILED',
      message: 'Gagal memverifikasi hak akses ke Tampiloka Identity.',
    };
  }

  const body = (await res.json()) as {
    active?: boolean;
    role?: CafeStaffRole | null;
    permissions?: string[];
    reason?: string;
  };

  if (!body.active || !body.role) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_ACCESS_DENIED',
      message: 'Akses ke outlet atau layanan ini tidak diizinkan atau telah dicabut.',
    };
  }

  return {
    ok: true,
    mode: 'identity',
    userId,
    role: body.role,
    permissions: Array.isArray(body.permissions) ? body.permissions : [],
  };
}
