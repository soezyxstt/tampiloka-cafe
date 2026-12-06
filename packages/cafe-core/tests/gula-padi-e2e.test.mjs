import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function extractCookie(res) {
  const raw = res.headers.get('set-cookie');
  if (!raw) throw new Error('Expected set-cookie');
  return raw.split(/,(?=\s*[^;=]+=[^;]+)/).map((p) => p.split(';')[0].trim()).join('; ');
}

function startCafeHttpServer(routes, browserBundle) {
  return new Promise((resolveServer) => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const url = `http://127.0.0.1:${server.address().port}${req.url}`;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers.set(k, v);
          else if (Array.isArray(v)) headers.set(k, v.join(', '));
        }
        const webReq = new Request(url, {
          method: req.method,
          headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
        });
        const path = new URL(url).pathname;
        if (browserBundle && (path === '/test/kitchen' || path === '/test/kitchen.js')) {
          res.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' : 'text/html');
          res.end(path.endsWith('.js') ? browserBundle : '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/test/kitchen.js"></script>');
          return;
        }
        const route = path === '/api/v1/snapshot' ? routes[req.method] : undefined;
        const webRes = route ? await route(webReq) : new Response(null, { status: 404 });
        res.statusCode = webRes.status;
        webRes.headers.forEach((value, key) => res.setHeader(key, value));
        const resBuf = Buffer.from(await webRes.arrayBuffer());
        res.end(resBuf);
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { code: 'SERVER_ERROR', message: String(err) } }));
      }
    });
    server.listen(0, '127.0.0.1', () => {
      resolveServer({
        server,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
      });
    });
  });
}

test('Reproducible 13-step real-HTTP Gula Padi E2E (Identity HTTP + Cafe HTTP + isolated SQLite production runtime)', async () => {
  const coreRoot = resolve(import.meta.dirname, '../../../../tampiloka-core');
  const identityDist = join(coreRoot, 'apps/identity/dist');
  const identityNodeModules = join(coreRoot, 'apps/identity/node_modules');

  // Dynamic imports from sibling tampiloka-core build
  const { serve } = await import(join(identityNodeModules, '@hono/node-server/dist/index.js'));
  const { eq } = await import(join(identityNodeModules, 'drizzle-orm/index.js'));
  const { createIdentityApp } = await import(join(identityDist, 'app.js'));
  const { createIdentityAuth } = await import(join(identityDist, 'auth.js'));
  const { bootstrapIdentitySchema } = await import(join(identityDist, 'db/bootstrap.js'));
  const { createIdentityDb } = await import(join(identityDist, 'db/index.js'));
  const { user: userTable } = await import(join(identityDist, 'db/schema.js'));

  // Shared workspace API client from @tampiloka/cafe-workspace
  const { createCafeApiClient } = await import('../../workspace-ui/dist/index.js');

  const identityDbPath = join(tmpdir(), `tampiloka-id-e2e-${Date.now()}.db`);
  const cafeDbPath = join(tmpdir(), `tampiloka-cafe-e2e-${Date.now()}.db`);

  // 1. Initialize isolated real SQLite database for Cafe with non-demo client catalog + stock pools
  const { sqliteSchema, createSqliteDatabase } = await import('../src/db/sqlite.ts');
  const { clientCatalogStatements } = await import('../src/db/client-catalog.ts');
  const { cafeConfig } = await import('../src/config/cafe.ts');
  const { registerHooks } = await import('node:module');

  const sql = new DatabaseSync(cafeDbPath);
  for (const statement of sqliteSchema()) sql.exec(statement);
  const menuRaw = JSON.parse(await readFile(new URL('../content/menu.json', import.meta.url), 'utf8'));
  const tablesRaw = JSON.parse(await readFile(new URL('../content/tables.json', import.meta.url), 'utf8'));
  menuRaw.sample = false;
  for (const stmt of clientCatalogStatements(menuRaw, tablesRaw, cafeConfig)) {
    sql.prepare(stmt.sql).run(...(stmt.args ?? stmt.params ?? []));
  }
  // Ensure stock pool exists and is linked to the first variant so inventory decrement is verified
  const outletRow = sql.prepare('SELECT id, tenant_id FROM outlets LIMIT 1').get();
  const firstVariant = sql.prepare('SELECT id, menu_item_id, price_idr FROM menu_variants LIMIT 1').get();
  assert.ok(outletRow && firstVariant, 'Expected outlet and at least 1 menu variant in client catalog');
  sql.prepare('UPDATE outlets SET accepting_orders = 1 WHERE id = ?').run(outletRow.id);
  sql.prepare(
    `INSERT OR REPLACE INTO stock_pools (id, tenant_id, outlet_id, code, name, mode, on_hand, reserved, version, updated_at)
     VALUES (?, ?, ?, ?, ?, 'FINITE', ?, 0, 1, ?)`
  ).run('pool_e2e_beans', outletRow.tenant_id, outletRow.id, 'E2E_BEANS', 'Biji Kopi E2E', 20, Date.now());
  sql.prepare('UPDATE menu_variants SET stock_pool_id = ?, consumption_units = 2 WHERE id = ?').run(
    'pool_e2e_beans',
    firstVariant.id
  );
  if (process.env.CAFE_E2E_BROWSER) {
    sql.prepare(`INSERT INTO tables (id, tenant_id, outlet_id, room_id, area_name, label, qr_token, qr_issued_at)
      VALUES ('table_e2e', ?, ?, 'room_e2e', 'Utama', 'E2E-01', 'qr_e2e', ?)`)
      .run(outletRow.tenant_id, outletRow.id, Date.now());
  }
  // Open cash shift for real payment ledger recording
  sql.prepare(
    `INSERT OR REPLACE INTO cash_shifts (id, tenant_id, outlet_id, drawer_name, operator_name, business_date, state, opening_float_idr, expected_cash_idr, opened_at)
     VALUES (?, ?, ?, 'Laci Kas E2E', 'owner', '2026-11-30', 'OPEN', 200000, 200000, ?)`
  ).run('shift_e2e_1', outletRow.tenant_id, outletRow.id, Date.now());

  const executeSql = async ({ sql: query, args }) => {
    const stmt = sql.prepare(query);
    const columns = stmt.columns().map((c) => c.name);
    stmt.setReturnArrays(true);
    const rows = stmt.all(...args);
    return { columns, rows };
  };
  const sqliteClient = {
    execute: executeSql,
    transaction: async () => {
      sql.exec('BEGIN IMMEDIATE');
      return {
        execute: executeSql,
        commit: async () => { sql.exec('COMMIT'); },
        rollback: async () => { sql.exec('ROLLBACK'); },
        close() {},
      };
    },
  };
  globalThis.__cafeE2eSqliteDb = createSqliteDatabase(sqliteClient);
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier === '#cafe-database' || specifier === './index' || specifier === './index.ts' || specifier === '../db/index' || specifier === '../../src/db/index.ts') &&
        (context.parentURL?.includes('/packages/cafe-core/src/') || context.parentURL?.endsWith('/routes/api/deployment.ts'))
      ) {
        return { url: 'data:text/javascript,export const db = globalThis.__cafeE2eSqliteDb; export const usingDemoDatabase = false;', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });

  // Boot REAL Identity HTTP server
  const { client: idClient, db: idDb } = createIdentityDb({ url: `file:${identityDbPath}` });
  await bootstrapIdentitySchema(idClient);
  const idPort = 19788 + Math.floor(Math.random() * 1000);
  const idBaseUrl = `http://127.0.0.1:${idPort}`;
  const introspectKey = 'e2e-live-introspect-secret-key';

  const auth = createIdentityAuth({
    db: idDb,
    secret: 'e2e-live-better-auth-secret-32-chars-minimum',
    baseURL: idBaseUrl,
    trustedOrigins: [idBaseUrl],
  });
  const idApp = createIdentityApp({
    db: idDb,
    auth,
    issuer: idBaseUrl,
    introspectionApiKey: introspectKey,
    requireVerifiedEmailForInvites: true,
  });
  const idServer = serve({ fetch: idApp.fetch, port: idPort, hostname: '127.0.0.1' });
  await new Promise((r) => setTimeout(r, 150));

  let cafeHttp;
  const savedEnv = { ...process.env };
  try {
    async function signUp(name, email, password) {
      const res = await fetch(`${idBaseUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: idBaseUrl },
        body: JSON.stringify({ name, email, password }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      return { user: body.user, cookie: extractCookie(res) };
    }

    async function issueJwt(cookie) {
      const res = await fetch(`${idBaseUrl}/api/auth/token`, { headers: { cookie } });
      assert.equal(res.status, 200);
      return (await res.json()).token;
    }

    // STEP 1: Register owner, Gula Padi org, Garut outlet, Cafe service
    const owner = await signUp('Andi Owner', 'andi@gulapadi.id', 'SuperSecure123!');
    const org = await (await fetch(`${idBaseUrl}/v1/organizations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie },
      body: JSON.stringify({ name: 'Gula Padi', slug: 'gulapadi' }),
    })).json();
    const garut = await (await fetch(`${idBaseUrl}/v1/organizations/${org.id}/outlets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie },
      body: JSON.stringify({ name: 'Garut', slug: 'garut' }),
    })).json();
    const cafeSvc = await (await fetch(`${idBaseUrl}/v1/organizations/${org.id}/services`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie },
      body: JSON.stringify({ serviceType: 'cafe', label: 'Cafe POS', baseUrl: 'https://gulapadi.tampiloka.site' }),
    })).json();

    // Configure Cafe server strictly in PRODUCTION runtime bound to Gula Padi + Garut + Cafe service
    process.env.CAFE_RUNTIME_MODE = 'production';
    process.env.CAFE_DEMO_DB = '0';
    process.env.DATABASE_URL = `file:${cafeDbPath}`;
    process.env.TAMPILOKA_IDENTITY_URL = idBaseUrl;
    process.env.TAMPILOKA_ORG_ID = org.id;
    process.env.TAMPILOKA_OUTLET_ID = garut.id;
    process.env.TAMPILOKA_SERVICE_INSTANCE_ID = cafeSvc.id;
    process.env.TAMPILOKA_INTROSPECTION_API_KEY = introspectKey;

    // Readiness checks the exact database rows used by transactions. The test's
    // SQLite hook supplies the database driver while the readiness route validates
    // the same staging variables as a configured PostgreSQL deployment.
    process.env.TAMPILOKA_PROJECT_ID = 'project_e2e';
    process.env.DATABASE_URL = 'postgresql://database.example.test/cafe';
    const { GET: deploymentReadiness } = await import('../routes/api/deployment.ts');
    const readiness = await deploymentReadiness();
    assert.equal(readiness.status, 200);
    assert.deepEqual(await readiness.json().then(({ databaseOutletId, databaseTenantId }) => ({ databaseOutletId, databaseTenantId })), {
      databaseOutletId: outletRow.id, databaseTenantId: outletRow.tenant_id,
    });
    sql.exec('BEGIN; PRAGMA defer_foreign_keys=ON');
    try {
      sql.prepare('UPDATE outlets SET id = ? WHERE id = ?').run('outlet_wrong_primary_key', outletRow.id);
      assert.equal((await deploymentReadiness()).status, 503);
    } finally {
      sql.exec('ROLLBACK');
    }
    process.env.DATABASE_URL = `file:${cafeDbPath}`;

    process.env.CAFE_WORKSPACE_ORIGINS = 'https://app.tampiloka.site';
    const browser = process.env.CAFE_E2E_BROWSER ? await import('./workspace-kitchen-browser.mjs') : null;
    cafeHttp = await startCafeHttpServer(await import('../routes/api/snapshot.ts'), await browser?.makeKitchenBrowserBundle());

    const preflight = await fetch(`${cafeHttp.baseUrl}/api/v1/snapshot`, {
      method: 'OPTIONS', headers: {
        Origin: 'https://app.tampiloka.site', 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,x-tampiloka-outlet-id,x-tampiloka-service-id',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://app.tampiloka.site');
    const foreignPreflight = await fetch(`${cafeHttp.baseUrl}/api/v1/snapshot`, {
      method: 'OPTIONS', headers: { Origin: 'https://untrusted.example' },
    });
    assert.equal(foreignPreflight.status, 403);
    assert.equal(foreignPreflight.headers.get('access-control-allow-origin'), null);

    // STEP 2: Invite & authenticate cashier (Budi) and kitchen (Siti)
    const invBudi = await (await fetch(`${idBaseUrl}/v1/organizations/${org.id}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie },
      body: JSON.stringify({ email: 'budi@gulapadi.id', outletId: garut.id, serviceInstanceId: cafeSvc.id, role: 'cashier' }),
    })).json();
    const invSiti = await (await fetch(`${idBaseUrl}/v1/organizations/${org.id}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie },
      body: JSON.stringify({ email: 'siti@gulapadi.id', outletId: garut.id, serviceInstanceId: cafeSvc.id, role: 'kitchen' }),
    })).json();

    const budi = await signUp('Budi Kasir', 'budi@gulapadi.id', 'SuperSecure123!');
    const siti = await signUp('Siti Dapur', 'siti@gulapadi.id', 'SuperSecure123!');
    await idDb.update(userTable).set({ emailVerified: true }).where(eq(userTable.id, budi.user.id));
    await idDb.update(userTable).set({ emailVerified: true }).where(eq(userTable.id, siti.user.id));

    const budiAccepted = await (await fetch(`${idBaseUrl}/v1/invitations/${invBudi.token}/accept`, {
      method: 'POST',
      headers: { cookie: budi.cookie },
    })).json();
    assert.equal(budiAccepted.accepted, true);
    const sitiAccepted = await (await fetch(`${idBaseUrl}/v1/invitations/${invSiti.token}/accept`, {
      method: 'POST',
      headers: { cookie: siti.cookie },
    })).json();
    assert.equal(sitiAccepted.accepted, true);

    const budiJwt = await issueJwt(budi.cookie);
    const sitiJwt = await issueJwt(siti.cookie);

    const cashierClient = createCafeApiClient({
      apiBaseUrl: cafeHttp.baseUrl,
      outletSlug: cafeConfig.venue.outletSlug,
      coreOutletId: garut.id,
      serviceInstanceId: cafeSvc.id,
      getAccessToken: () => budiJwt,
    });
    const kitchenClient = createCafeApiClient({
      apiBaseUrl: cafeHttp.baseUrl,
      outletSlug: cafeConfig.venue.outletSlug,
      coreOutletId: garut.id,
      serviceInstanceId: cafeSvc.id,
      getAccessToken: () => sitiJwt,
    });

    // STEP 3: Retrieve staff snapshot via real HTTP
    const initialSnap = await cashierClient.getStaffSnapshot();
    assert.ok(initialSnap.menuItems.length > 0, 'Menu items should load from real SQLite');
    const stockBefore = initialSnap.stockPools.find((p) => p.id === 'pool_e2e_beans')?.quantityRemaining;
    assert.equal(stockBefore, 20);

    // Invalid payload check (missing principalId/mode) -> HTTP 400
    const badRes = await fetch(`${cafeHttp.baseUrl}/api/v1/snapshot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${budiJwt}` },
      body: JSON.stringify({ surface: 'staff', command: 'CREATE_QUOTE', payload: { items: [] } }),
    });
    assert.equal(badRes.status, 400);

    // STEP 4: Create a valid quote via shared API client over HTTP (including required modifiers!)
    const targetItem = initialSnap.menuItems.find((m) => m.id === firstVariant.menu_item_id);
    assert.ok(targetItem, 'Expected target menu item in snapshot');
    const principalId = `pos_${budi.user.id}`;
    const quoteRes = await cashierClient.createQuote({
      principalId,
      mode: 'TAKEAWAY',
      items: [
        {
          menuItemId: firstVariant.menu_item_id,
          variantId: firstVariant.id,
          modifierOptionIds: targetItem.defaultModifierOptionIds,
          note: 'less ice',
          quantity: 1,
        },
      ],
    });
    assert.ok(quoteRes.result.quoteId);
    assert.ok(quoteRes.result.totalIdr > 0);

    // STEP 5: Submit and accept order via HTTP
    const submitRes = await cashierClient.submitOrderRequest({
      quoteId: quoteRes.result.quoteId,
      principalId,
      customerName: 'Pelanggan E2E',
      mode: 'TAKEAWAY',
      presenceVerified: true,
      idempotencyKey: `e2e-order-${Date.now()}`,
    });
    assert.ok(submitRes.result.orderRequestId);

    const acceptRes = await cashierClient.acceptOrderRequest({
      orderRequestId: submitRes.result.orderRequestId,
      paymentPolicyOverride: 'PAY_LATER',
    });
    assert.equal(acceptRes.result.state, 'ACCEPTED');
    assert.ok(acceptRes.result.orderId);
    assert.ok(acceptRes.result.billId);

    // STEP 6: Verify persisted order records in SQLite
    const persistedOrder = sql.prepare('SELECT id, mode FROM orders WHERE id = ?').get(acceptRes.result.orderId);
    assert.ok(persistedOrder, 'Order must be persisted in SQLite');

    // STEP 7: Verify order appears in kitchen's HTTP snapshot
    const kitchenSnap = await kitchenClient.getStaffSnapshot();
    const orderUnits = kitchenSnap.orderUnits.filter((u) => u.orderId === acceptRes.result.orderId);
    assert.equal(orderUnits.length, 1);
    const unitIds = orderUnits.map((u) => u.id);

    // STEP 8: Kitchen transitions fulfillment status (PREPARING -> READY -> PICKED_UP)
    assert.equal(orderUnits[0].orderMode, 'TAKEAWAY');
    const kitchenFixture = { token: sitiJwt, coreOutletId: garut.id, serviceInstanceId: cafeSvc.id,
      outletSlug: cafeConfig.venue.outletSlug, outletName: 'Garut', organizationName: 'Gula Padi' };
    if (browser) {
      await browser.completeKitchenOrderInBrowser(cafeHttp.baseUrl, kitchenFixture, unitIds[0], 'TAKEAWAY');
    } else {
      for (const targetStatus of ['PREPARING', 'READY', 'PICKED_UP']) {
        await kitchenClient.transitionOrderUnits({ unitIds, targetStatus });
      }
    }
    assert.equal(sql.prepare('SELECT fulfillment_status AS status FROM order_item_units WHERE id = ?').get(unitIds[0]).status, 'PICKED_UP');
    // Kitchen MUST be denied RECORD_PAYMENT (HTTP 403)
    await assert.rejects(
      kitchenClient.recordBillPayment({
        billId: acceptRes.result.billId,
        amountIdr: acceptRes.result.totalIdr,
        method: 'CASH',
        idempotencyKey: `kitchen-denied-${Date.now()}`,
      }),
      /403|tidak diizinkan|tidak memiliki izin/i
    );

    // STEP 9: Cashier records payment and verifies bill balance = 0 & payment receipt ledger
    await cashierClient.recordBillPayment({
      billId: acceptRes.result.billId,
      amountIdr: acceptRes.result.totalIdr,
      tenderedIdr: acceptRes.result.totalIdr,
      method: 'CASH',
      idempotencyKey: `pay-e2e-${Date.now()}`,
    });
    const receiptCount = sql.prepare('SELECT COUNT(*) as c FROM payment_receipts WHERE bill_id = ?').get(acceptRes.result.billId).c;
    assert.equal(receiptCount, 1);

    // STEP 10 & 11: Reload fresh snapshot & verify bill settled + inventory decremented (20 - 2 = 18)
    const reloadedSnap = await cashierClient.getStaffSnapshot();
    const settledBill = reloadedSnap.bills.find((b) => b.id === acceptRes.result.billId);
    assert.equal(settledBill?.balanceIdr, 0);
    const stockAfter = reloadedSnap.stockPools.find((p) => p.id === 'pool_e2e_beans')?.quantityRemaining;
    assert.equal(stockAfter, 18, 'Stock pool must decrement by consumption_units (2)');

    if (browser) {
      const table = initialSnap.tables.find(entry => entry.status === 'AVAILABLE');
      assert.ok(table, 'An available table is required for dine-in verification');
      const mode = 'DINE_IN';
      const tableId = table.id;
      const quote = await cashierClient.createQuote({
        principalId, mode, tableId,
        items: [{ menuItemId: targetItem.id, variantId: firstVariant.id,
          modifierOptionIds: targetItem.defaultModifierOptionIds, note: '', quantity: 1 }],
      });
      const orderRequest = await cashierClient.submitOrderRequest({
        quoteId: quote.result.quoteId, principalId, mode, tableId,
        customerName: 'Tamu meja E2E', presenceVerified: true, idempotencyKey: crypto.randomUUID(),
      });
      const order = await cashierClient.acceptOrderRequest({
        orderRequestId: orderRequest.result.orderRequestId, paymentPolicyOverride: 'PAY_LATER',
      });
      const dineIn = (await kitchenClient.getStaffSnapshot()).orderUnits.find(unit => unit.orderId === order.result.orderId);
      assert.equal(dineIn?.orderMode, mode);
      await browser.completeKitchenOrderInBrowser(cafeHttp.baseUrl, kitchenFixture, dineIn.id, mode);
      assert.equal(sql.prepare('SELECT fulfillment_status AS status FROM order_item_units WHERE id = ?').get(dineIn.id).status, 'DELIVERED');

      const cashierFixture = { ...kitchenFixture, token: budiJwt };
      const expireQuote = id => {
        assert.equal(sql.prepare('UPDATE quotes SET expires_at = 0 WHERE id = ?').run(id).changes, 1);
      };
      await browser.recoverCashierOrderInBrowser(cafeHttp.baseUrl, cashierFixture, targetItem.name, expireQuote);
      const requests = sql.prepare('SELECT state, accepted_order_id FROM order_requests WHERE customer_name = ?').all('Kasir pemulihan E2E');
      assert.equal(requests.length, 1, 'Retry must leave exactly one cashier order request');
      assert.equal(requests[0].state, 'ACCEPTED');
      assert.ok(sql.prepare('SELECT id FROM orders WHERE id = ?').get(requests[0].accepted_order_id));
    }

    // STEP 12: Cross-outlet and cross-service denial (HTTP 403)
    const wrongOutletRes = await fetch(`${cafeHttp.baseUrl}/api/v1/snapshot?surface=staff`, {
      headers: { authorization: `Bearer ${budiJwt}`, 'x-tampiloka-outlet-id': 'out_other' },
    });
    assert.equal(wrongOutletRes.status, 403);

    const wrongSvcRes = await fetch(`${cafeHttp.baseUrl}/api/v1/snapshot?surface=staff`, {
      headers: { authorization: `Bearer ${budiJwt}`, 'x-tampiloka-service-id': 'svc_other' },
    });
    assert.equal(wrongSvcRes.status, 403);

    // STEP 13: Owner revokes cashier access -> next HTTP request fails immediately (HTTP 403)
    const revokeRes = await fetch(`${idBaseUrl}/v1/role-assignments/${budiAccepted.roleAssignmentId}`, {
      method: 'DELETE',
      headers: { cookie: owner.cookie },
    });
    assert.equal(revokeRes.status, 200);

    const afterRevokeRes = await fetch(`${cafeHttp.baseUrl}/api/v1/snapshot?surface=staff`, {
      headers: { authorization: `Bearer ${budiJwt}` },
    });
    assert.equal(afterRevokeRes.status, 403);
  } finally {
    cafeHttp?.server.close();
    idServer?.close();
    idClient.close();
    delete globalThis.__cafeE2eSqliteDb;
    hook.deregister();
    sql.close();
    rmSync(identityDbPath, { force: true });
    rmSync(cafeDbPath, { force: true });
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
  }
});
