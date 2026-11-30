import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';

export type CafeStaffRole = 'owner' | 'admin' | 'manager' | 'cashier' | 'kitchen' | 'staff' | 'viewer';

export interface TampilokaIdentityConfig {
  identityBaseUrl: string;
  organizationId: string;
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
      status: 401 | 403;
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
    audience: process.env.TAMPILOKA_AUTH_AUDIENCE?.trim() || undefined,
    introspectionApiKey: process.env.TAMPILOKA_INTROSPECTION_API_KEY?.trim() || undefined,
  };
}

export async function verifyStaffIdentityRequest(
  headers: Headers,
  options: {
    outletId?: string | null;
    allowedRoles?: CafeStaffRole[];
    requiredPermission?: string;
    config?: TampilokaIdentityConfig | null;
  } = {}
): Promise<StaffAuthResult> {
  const config = options.config === undefined ? getIdentityConfigFromEnv() : options.config;

  // Demo / standalone mode without central identity configured
  if (!config) {
    return {
      ok: true,
      mode: 'demo_passthrough',
      userId: 'demo-staff',
      role: 'owner',
      permissions: ['*'],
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
      audience: config.audience,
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

  const res = await fetchFn(`${config.identityBaseUrl}/v1/access/introspect`, {
    method: 'POST',
    headers: introspectHeaders,
    body: JSON.stringify({
      userId,
      organizationId: config.organizationId,
      outletId: options.outletId ?? null,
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
      message: 'Akses ke outlet ini tidak diizinkan atau telah dicabut.',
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
