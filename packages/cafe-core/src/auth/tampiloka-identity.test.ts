import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  isExplicitDemoAuthBypassAllowed,
  verifyStaffIdentityRequest,
} from './tampiloka-identity.ts';
import {
  assertStaffCommandAuthorized,
  getAllowedRolesForStaffCommand,
} from './command-rbac.ts';
import { assertTransactionRuntime } from '../db/runtime.ts';

describe('Tampiloka Identity staff middleware, command RBAC & production runtime', () => {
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
    assert.equal(
      isExplicitDemoAuthBypassAllowed({
        CAFE_RUNTIME_MODE: 'production',
        CAFE_EXPLICIT_DEMO_AUTH_BYPASS: '1',
      }),
      false
    );
  });

  it('enforces command-level RBAC (kitchen vs cashier vs manager)', () => {
    // Kitchen can transition kitchen units, CANNOT record payment or alter menu/settings
    assert.doesNotThrow(() => assertStaffCommandAuthorized('TRANSITION_UNITS', 'kitchen'));
    assert.throws(() => assertStaffCommandAuthorized('RECORD_PAYMENT', 'kitchen'));
    assert.throws(() => assertStaffCommandAuthorized('MENU_STOCK_ACTION', 'kitchen'));

    // Cashier can quote, accept order, record payment, CANNOT change outlet settings or menu prices
    assert.doesNotThrow(() => assertStaffCommandAuthorized('CREATE_QUOTE', 'cashier'));
    assert.doesNotThrow(() => assertStaffCommandAuthorized('ACCEPT_ORDER_REQUEST', 'cashier'));
    assert.doesNotThrow(() => assertStaffCommandAuthorized('RECORD_PAYMENT', 'cashier'));
    assert.throws(() => assertStaffCommandAuthorized('SETTINGS_PROMO_FEEDBACK_ACTION', 'cashier'));
    assert.throws(() => assertStaffCommandAuthorized('CANCEL_UNIT_OR_REFUND', 'cashier'));

    // Manager/Owner can manage menu & refunds
    assert.doesNotThrow(() => assertStaffCommandAuthorized('MENU_STOCK_ACTION', 'manager'));
    assert.doesNotThrow(() => assertStaffCommandAuthorized('CANCEL_UNIT_OR_REFUND', 'owner'));

    // Universal POS operational controls: cash shift is operated by the cashier
    // drawer roles only; outlet order acceptance is owner/admin/manager only.
    for (const role of ['owner', 'admin', 'manager', 'cashier'] as const) {
      assert.doesNotThrow(() => assertStaffCommandAuthorized('CASH_SHIFT_ACTION', role));
      assert.doesNotThrow(() => assertStaffCommandAuthorized('REJECT_ORDER_REQUEST', role));
    }
    for (const role of ['staff', 'kitchen', 'viewer'] as const) {
      assert.throws(() => assertStaffCommandAuthorized('CASH_SHIFT_ACTION', role));
      assert.throws(() => assertStaffCommandAuthorized('REJECT_ORDER_REQUEST', role));
    }
    for (const role of ['owner', 'admin', 'manager'] as const) {
      assert.doesNotThrow(() => assertStaffCommandAuthorized('SETTINGS_PROMO_FEEDBACK_ACTION', role));
      assert.doesNotThrow(() => assertStaffCommandAuthorized('CANCEL_UNIT_OR_REFUND', role));
    }
    for (const role of ['cashier', 'staff', 'kitchen', 'viewer'] as const) {
      assert.throws(() => assertStaffCommandAuthorized('SETTINGS_PROMO_FEEDBACK_ACTION', role));
      assert.throws(() => assertStaffCommandAuthorized('CANCEL_UNIT_OR_REFUND', role));
    }

    // Unknown/fake commands are denied
    assert.throws(() => assertStaffCommandAuthorized('POS_CREATE_ORDER', 'owner'));
  });

  it('separates production transaction runtime from demo runtime', () => {
    const prodEnv = {
      CAFE_RUNTIME_MODE: 'production',
      DATABASE_URL: 'libsql://gulapadi.turso.io',
    } as unknown as NodeJS.ProcessEnv;

    // RESET_DEMO_DATA strictly forbidden in production
    assert.throws(() =>
      assertTransactionRuntime({
        surface: 'staff',
        command: 'RESET_DEMO_DATA',
        staffAuth: { ok: true, mode: 'identity', userId: 'u1', role: 'owner', permissions: [] },
        env: prodEnv,
      })
    );

    // demo_passthrough rejected in production
    assert.throws(() =>
      assertTransactionRuntime({
        surface: 'staff',
        command: 'RECORD_PAYMENT',
        staffAuth: { ok: true, mode: 'demo_passthrough', userId: 'demo', role: 'owner', permissions: [] },
        env: prodEnv,
      })
    );

    // Verified identity mode succeeds in production
    assert.equal(
      assertTransactionRuntime({
        surface: 'staff',
        command: 'RECORD_PAYMENT',
        staffAuth: { ok: true, mode: 'identity', userId: 'u1', role: 'cashier', permissions: [] },
        env: prodEnv,
      }),
      'production'
    );
  });

  it('sends serviceInstanceId and Core outletId to introspect and denies immediately after revocation', async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'k1';
    jwk.alg = 'EdDSA';

    const token = await new SignJWT({ email: 'budi@gulapadi.id' })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setSubject('usr_budi')
      .setIssuer('https://auth.tampiloka.site')
      .setAudience('https://auth.tampiloka.site')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    let revoked = false;
    const introspectPayloads: Record<string, unknown>[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      introspectPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify(
          revoked
            ? { active: false, role: null, permissions: [], reason: 'no_active_assignment' }
            : { active: true, role: 'cashier', permissions: ['pos:checkout'] }
        ),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const headers = new Headers({ authorization: `Bearer ${token}` });
    const config = {
      identityBaseUrl: 'https://auth.tampiloka.site',
      organizationId: 'org_gp',
      serviceInstanceId: 'svc_gp_cafe',
      coreOutletId: 'out_garut',
      localJwks: { keys: [jwk] },
      fetchImpl: mockFetch,
    };

    const landingToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1', typ: 'at+jwt' })
      .setSubject('usr_budi')
      .setIssuer('https://auth.tampiloka.site')
      .setAudience('https://auth.tampiloka.site/api/auth/oauth2/userinfo')
      .setExpirationTime('5m')
      .sign(privateKey);
    const wrongAudience = await verifyStaffIdentityRequest(
      new Headers({ authorization: `Bearer ${landingToken}` }), { config }
    );
    assert.equal(wrongAudience.ok, false);
    if (!wrongAudience.ok) assert.equal(wrongAudience.code, 'AUTH_TOKEN_INVALID');
    assert.equal(introspectPayloads.length, 0);

    const allowed = await verifyStaffIdentityRequest(headers, {
      allowedRoles: getAllowedRolesForStaffCommand('RECORD_PAYMENT'),
      config,
    });
    assert.equal(allowed.ok, true);
    assert.equal(introspectPayloads.at(-1)?.outletId, 'out_garut');
    assert.equal(introspectPayloads.at(-1)?.serviceInstanceId, 'svc_gp_cafe');
    assert.equal(introspectPayloads[0]?.outletId, 'out_garut');
    assert.equal(introspectPayloads[0]?.serviceInstanceId, 'svc_gp_cafe');

    revoked = true;
    const denied = await verifyStaffIdentityRequest(headers, {
      allowedRoles: getAllowedRolesForStaffCommand('RECORD_PAYMENT'),
      config,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.status, 403);
      assert.equal(denied.code, 'AUTH_ACCESS_DENIED');
    }
  });
});
