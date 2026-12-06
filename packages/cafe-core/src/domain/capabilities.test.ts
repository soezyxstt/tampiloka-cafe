import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCommandAllowed, filterSnapshotByModules } from './capabilities.ts';

const run = (command: string, modules: string[], surface: 'customer' | 'staff' = 'customer', payload: Record<string, unknown> = {}) =>
  assertCommandAllowed(command, payload, { modules, surface, demo: true });

test('catalog-only API cannot quote or place an order', () => {
  for (const command of ['CREATE_QUOTE', 'SUBMIT_ORDER_REQUEST', 'RECORD_PAYMENT', 'ACCEPT_ORDER_REQUEST']) {
    assert.throws(() => run(command, ['catalog'], 'staff', { method: 'CASH' }));
  }
});

test('cashier-only can create a staff order and take cash without public ordering', () => {
  assert.doesNotThrow(() => run('CREATE_QUOTE', ['cashier'], 'staff', { manualDiscountIdr: 5000 }));
  assert.doesNotThrow(() => run('SUBMIT_ORDER_REQUEST', ['cashier'], 'staff'));
  assert.doesNotThrow(() => run('RECORD_PAYMENT', ['cashier'], 'staff', { method: 'CASH' }));
  assert.throws(() => run('CREATE_QUOTE', ['cashier']));
  assert.throws(() => run('RECORD_PAYMENT', ['cashier'], 'staff', { method: 'QRIS' }));
});

test('ordering package has an inbox and fulfillment without enabling cashier', () => {
  const modules = ['catalog', 'ordering'];
  assert.doesNotThrow(() => run('CREATE_QUOTE', modules));
  assert.doesNotThrow(() => run('ACCEPT_ORDER_REQUEST', modules, 'staff'));
  assert.throws(() => run('ACCEPT_ORDER_REQUEST', modules));
  assert.throws(() => run('RECORD_PAYMENT', modules, 'staff', { method: 'CASH' }));
  assert.doesNotThrow(() => run('TRANSITION_UNITS', modules, 'staff'));
  assert.doesNotThrow(() => run('RECORD_PAYMENT', modules, 'staff', { method: 'EXTERNAL_COUNTER' }));
  assert.throws(() => run('RECORD_PAYMENT', modules, 'customer', { method: 'EXTERNAL_COUNTER' }));
});

test('visit completion is available to small packages without exposing table management', () => {
  for (const modules of [['cashier'], ['catalog', 'ordering'], ['catalog', 'ordering', 'payments']]) {
    assert.doesNotThrow(() => run('TABLE_OR_VISIT_ACTION', modules, 'staff', { action: 'DEPART_VISIT' }));
    assert.throws(() => run('TABLE_OR_VISIT_ACTION', modules, 'customer', { action: 'DEPART_VISIT' }));
    for (const action of ['START_VISIT', 'MARK_CLEAN', 'ENABLE_TABLE', 'MOVE_TABLE']) {
      assert.throws(() => run('TABLE_OR_VISIT_ACTION', modules, 'staff', { action }));
    }
  }
  for (const modules of [['catalog'], ['catalog', 'ordering', 'payments'], ['cashier']]) {
    assert.throws(() => run('RECORD_PAYMENT', modules, 'staff', { method: 'EXTERNAL_COUNTER' }));
  }
});

test('customer cannot set a manual discount or directly mark a payment paid', () => {
  const modules = ['catalog', 'ordering', 'cashier', 'payments'];
  assert.throws(() => run('CREATE_QUOTE', modules, 'customer', { manualDiscountIdr: 5000 }));
  assert.throws(() => run('RECORD_PAYMENT', modules, 'customer', { method: 'QRIS' }));
  assert.doesNotThrow(() => run('RECORD_PAYMENT', modules, 'customer', { method: 'QRIS', createExternalAttemptOnly: true }));
});

test('disabled loyalty, promotion and floor plan actions reject direct requests', () => {
  const modules = ['catalog', 'ordering'];
  assert.throws(() => run('CREATE_QUOTE', modules, 'customer', { promoCode: 'HEMAT10' }));
  assert.throws(() => run('CREATE_QUOTE', modules, 'customer', { memberId: 'mem_any' }));
  assert.throws(() => run('FLOOR_PLAN_ACTION', modules, 'staff'));
  assert.throws(() => run('SETTINGS_PROMO_FEEDBACK_ACTION', modules, 'staff', { action: 'CREATE_PROMO' }));
});

test('a guest can check their own waitlist token without gaining staff table actions', () => {
  const modules = ['catalog', 'ordering', 'tables'];
  assert.doesNotThrow(() => run('WAITLIST_ACTION', modules, 'customer', { action: 'GET_STATUS', privateToken: 'own-token' }));
  for (const action of ['CALL', 'SEAT', 'SKIP', 'CANCEL', 'EXPIRE_HOLD']) assert.throws(() => run('WAITLIST_ACTION', modules, 'customer', { action }));
  assert.throws(() => run('SERVICE_REQUEST_ACTION', modules, 'customer', { action: 'GET_STATUS' }));
  assert.throws(() => run('WAITLIST_ACTION', ['catalog'], 'customer', { action: 'GET_STATUS' }));
});

test('demo settlement and reset are unavailable outside explicit demo mode', () => {
  for (const command of ['SETTLE_OR_CANCEL_ATTEMPT', 'RESET_DEMO_DATA']) {
    assert.throws(() => assertCommandAllowed(command, {}, { modules: ['payments'], surface: 'staff', demo: false }));
  }
});

test('snapshot filters preserve cashier catalog and QR context while hiding disabled modules', () => {
  const initial = { catalog: [1], categories: [1], tables: [1], orders: [1], bills: [1], paymentAccount: { isDemo: true }, members: [1], cashShifts: [1] };
  const menu = filterSnapshotByModules(initial, ['catalog']);
  assert.deepEqual(menu.catalog, [1]);
  assert.deepEqual(menu.tables, [1]);
  assert.deepEqual(menu.orders, []);
  assert.deepEqual(menu.members, []);
  assert.equal(menu.paymentAccount, null);
  const cashier = filterSnapshotByModules(initial, ['cashier']);
  assert.deepEqual(cashier.catalog, [1]);
  assert.deepEqual(cashier.bills, [1]);
  assert.deepEqual(cashier.cashShifts, [1]);
  assert.deepEqual(initial.orders, [1]);
});

test('owners and managers can manage shifts and stock and inspect operational data', () => {
  const modules = ['cashier', 'catalog', 'kitchen', 'tables', 'ordering', 'payments'];
  for (const actorRole of ['OWNER', 'MANAGER']) {
    for (const command of ['CREATE_QUOTE', 'ACCEPT_ORDER_REQUEST', 'RECORD_PAYMENT', 'SPLIT_BILL', 'TRANSITION_UNITS', 'FLOOR_PLAN_ACTION', 'SERVICE_REQUEST_ACTION', 'WAITLIST_ACTION', 'TABLE_OR_VISIT_ACTION']) {
      assert.throws(() => run(command, modules, 'staff', { actorRole, action: 'DEPART_VISIT' }), { code: 'READ_ONLY_ROLE' });
    }
    for (const command of ['CASH_SHIFT_ACTION', 'MENU_STOCK_ACTION']) run(command, modules, 'staff', { actorRole });
    assert.throws(() => run('TABLE_OR_VISIT_ACTION', modules, 'staff', { actorRole, action: 'DEPART_VISIT_EXCEPTION' }), { code: 'READ_ONLY_ROLE' });
    run('WAITLIST_ACTION', modules, 'staff', { actorRole, action: 'GET_STATUS' });
  }
});

test('owners and managers can reject pending requests and cancel units, but cash shift and outlet policy stay staff-gated by module', () => {
  const modules = ['cashier', 'catalog', 'kitchen', 'tables', 'ordering', 'payments'];
  for (const actorRole of ['OWNER', 'MANAGER']) {
    // Supervisory reject/cancel are exempt from the operational read-only gate
    // (command-rbac is the authoritative role matrix for these two commands).
    assert.doesNotThrow(() => run('REJECT_ORDER_REQUEST', modules, 'staff', { actorRole }));
    assert.doesNotThrow(() => run('CANCEL_UNIT_OR_REFUND', modules, 'staff', { actorRole }));
    // Cash shift already passes for supervisors; outlet policy requires the staff surface.
    assert.doesNotThrow(() => run('CASH_SHIFT_ACTION', modules, 'staff', { actorRole, action: 'OPEN_SHIFT' }));
    assert.doesNotThrow(() => run('SETTINGS_PROMO_FEEDBACK_ACTION', modules, 'staff', { actorRole, action: 'UPDATE_OUTLET_POLICY', acceptingOrders: false }));
    assert.throws(() => run('SETTINGS_PROMO_FEEDBACK_ACTION', modules, 'customer', { actorRole, action: 'UPDATE_OUTLET_POLICY', acceptingOrders: false }));
    assert.throws(() => run('CASH_SHIFT_ACTION', modules, 'customer', { actorRole, action: 'OPEN_SHIFT' }));
  }
  // Cashier (the drawer operator) can open/close the shift and reject requests.
  assert.doesNotThrow(() => run('CASH_SHIFT_ACTION', modules, 'staff', { actorRole: 'CASHIER', action: 'OPEN_SHIFT' }));
  assert.doesNotThrow(() => run('REJECT_ORDER_REQUEST', modules, 'staff', { actorRole: 'CASHIER' }));
});

test('cashiers, baristas and kitchen staff can change availability only in the catalogue', () => {
  for (const actorRole of ['CASHIER', 'BAR', 'KITCHEN']) {
    run('MENU_STOCK_ACTION', ['catalog'], 'staff', { actorRole, action: 'TOGGLE_SOLD_OUT' });
    for (const action of ['ADJUST_STOCK', 'ADD_ITEM', 'UPDATE_PHOTOS']) {
      assert.throws(() => run('MENU_STOCK_ACTION', ['catalog'], 'staff', { actorRole, action }), { code: 'ROLE_REQUIRED' });
    }
  }
  for (const actorRole of ['WAITER', undefined]) {
    assert.throws(() => run('MENU_STOCK_ACTION', ['catalog'], 'staff', { actorRole, action: 'TOGGLE_SOLD_OUT' }), { code: 'ROLE_REQUIRED' });
    assert.throws(() => run('TABLE_OR_VISIT_ACTION', ['tables'], 'staff', { actorRole, action: 'DEPART_VISIT_EXCEPTION' }), { code: 'MANAGER_REQUIRED' });
  }
});
