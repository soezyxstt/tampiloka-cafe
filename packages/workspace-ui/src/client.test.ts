import assert from 'node:assert/strict';
import test from 'node:test';
import {
  billCustomerLabel,
  summarizeCafeDay,
  type CafeBillSummary,
  type CafeOrderUnit,
} from './client.ts';

const bill = (overrides: Partial<CafeBillSummary>): CafeBillSummary => ({
  id: 'bill_1',
  totalIdr: 50000,
  balanceIdr: 0,
  verifiedReceiptsIdr: 0,
  lifecycle: 'FINALIZED',
  receipts: [],
  ...overrides,
});

const unit = (id: string, fulfillmentStatus: string): CafeOrderUnit => ({
  id,
  orderId: 'ord_1',
  itemName: 'Kopi',
  fulfillmentStatus,
  grossIdr: 20000,
});

test('billCustomerLabel prefers submitted names over the generic Tamu fallback', () => {
  assert.equal(billCustomerLabel({ customerName: 'Rani' }), 'Rani');
  assert.equal(billCustomerLabel({ visitCustomerName: 'Dimas', ownerLabel: 'Orang Lain (M06)' }), 'Dimas');
  assert.equal(billCustomerLabel({ unitCustomerName: 'Sinta' }), 'Sinta');
  // ownerLabel is stored as "Nama (Meja)": the table part must not be repeated as the name.
  assert.equal(billCustomerLabel({ ownerLabel: 'Budi Santoso (M12)' }), 'Budi Santoso');
  assert.equal(billCustomerLabel({}), 'Tamu');
  assert.equal(billCustomerLabel({ customerName: '  ', ownerLabel: '' }), 'Tamu');
});

test('summarizeCafeDay splits net cash and non-cash revenue and counts open work', () => {
  const summary = summarizeCafeDay({
    bills: [
      bill({
        id: 'paid_cash',
        verifiedReceiptsIdr: 45000,
        receipts: [
          { method: 'CASH', amountIdr: 50000, refundedFromReceiptIdr: 5000 },
        ],
      }),
      bill({
        id: 'paid_qris',
        verifiedReceiptsIdr: 30000,
        receipts: [{ method: 'QRIS', amountIdr: 30000 }],
      }),
      bill({ id: 'open_1', lifecycle: 'OPEN', paymentState: 'UNPAID', balanceIdr: 25000 }),
      bill({ id: 'void_1', lifecycle: 'VOID', balanceIdr: 99000 }),
    ],
    orderUnits: [
      unit('u_held', 'HELD_FOR_PAYMENT'),
      unit('u_ready', 'READY'),
      unit('u_done', 'DELIVERED'),
      unit('u_cancelled', 'CANCELLED'),
    ],
  });
  assert.equal(summary.paidBillsCount, 2);
  assert.equal(summary.totalRevenueIdr, 75000);
  assert.equal(summary.cashRevenueIdr, 45000);
  assert.equal(summary.nonCashRevenueIdr, 30000);
  assert.equal(summary.openBillsCount, 1);
  assert.equal(summary.openBillsBalanceIdr, 25000);
  assert.equal(summary.activeKitchenUnits, 2);
});

test('summarizeCafeDay falls back to verified totals when receipt rows are absent', () => {
  const summary = summarizeCafeDay({
    bills: [bill({ verifiedReceiptsIdr: 12000 })],
    orderUnits: [],
  });
  assert.equal(summary.paidBillsCount, 1);
  assert.equal(summary.totalRevenueIdr, 12000);
  assert.equal(summary.cashRevenueIdr, 0);
  assert.equal(summary.nonCashRevenueIdr, 12000);
});
