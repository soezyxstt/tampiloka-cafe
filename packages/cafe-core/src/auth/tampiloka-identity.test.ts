import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  isExplicitDemoAuthBypassAllowed,
  verifyStaffIdentityRequest,
} from './tampiloka-identity.ts';

describe('Tampiloka Identity staff middleware (fail-closed)', () => {
  it('fails closed (503) by default when identity config is missing', async () => {
    const res = await verifyStaffIdentityRequest(new Headers(), { config: null });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 503);
      assert.equal(res.code, 'AUTH_NOT_CONFIGURED');
    }
  });

  it('allows demo passthrough ONLY when explicitly opted in outside production', async () => {
    const res = await verifyStaffIdentityRequest(new Headers(), {
      config: null,
      explicitDemoBypass: true,
    });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.mode, 'demo_passthrough');

    assert.equal(
      isExplicitDemoAuthBypassAllowed({
        NODE_ENV: 'production',
        CAFE_EXPLICIT_DEMO_AUTH_BYPASS: '1',
      }),
      false
    );
  });

  it('rejects 401 when bearer token is missing', async () => {
    const res = await verifyStaffIdentityRequest(new Headers(), {
      config: {
        identityBaseUrl: 'https://auth.tampiloka.site',
        organizationId: 'org_gp',
      },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 401);
  });

  it('accepts valid JWT + active role and denies immediately after revocation', async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'k1';
    jwk.alg = 'EdDSA';

    const token = await new SignJWT({ email: 'budi@gulapadi.id' })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setSubject('usr_budi')
      .setIssuer('https://auth.tampiloka.site')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    let revoked = false;
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify(
          revoked
            ? { active: false, role: null, permissions: [], reason: 'no_active_assignment' }
            : { active: true, role: 'cashier', permissions: ['pos:checkout'] }
        ),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const headers = new Headers({ authorization: `Bearer ${token}` });
    const config = {
      identityBaseUrl: 'https://auth.tampiloka.site',
      organizationId: 'org_gp',
      localJwks: { keys: [jwk] },
      fetchImpl: mockFetch,
    };

    const allowed = await verifyStaffIdentityRequest(headers, {
      outletId: 'out_garut',
      allowedRoles: ['cashier', 'manager', 'owner'],
      config,
    });
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.equal(allowed.userId, 'usr_budi');
      assert.equal(allowed.role, 'cashier');
    }

    revoked = true;
    const denied = await verifyStaffIdentityRequest(headers, {
      outletId: 'out_garut',
      allowedRoles: ['cashier', 'manager', 'owner'],
      config,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'AUTH_ACCESS_DENIED');
    }
  });
});
