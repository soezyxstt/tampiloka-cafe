export type CafeApiCommand =
  | 'CREATE_QUOTE'
  | 'SUBMIT_ORDER_REQUEST'
  | 'ACCEPT_ORDER_REQUEST'
  | 'REJECT_ORDER_REQUEST'
  | 'TRANSITION_UNITS'
  | 'RECORD_PAYMENT'
  | 'CASH_SHIFT_ACTION'
  | 'CANCEL_UNIT_OR_REFUND'
  | 'SETTINGS_PROMO_FEEDBACK_ACTION'
  | 'MENU_STOCK_ACTION'
  | 'SERVICE_REQUEST_ACTION'
  | 'TABLE_OR_VISIT_ACTION';

export type OrderMode = 'DINE_IN' | 'TAKEAWAY';
export type FulfillmentTargetStatus = 'PREPARING' | 'READY' | 'DELIVERED' | 'PICKED_UP';
export type PaymentMethod = 'CASH' | 'QRIS' | 'VIRTUAL_ACCOUNT' | 'MANUAL_TRANSFER' | 'EXTERNAL_COUNTER';

export interface CafeApiClientOptions {
  apiBaseUrl: string;
  outletSlug: string;
  coreOutletId?: string;
  serviceInstanceId?: string;
  getAccessToken?: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}

export interface CafeMenuVariant {
  id: string;
  name: string;
  priceIdr: number;
  stockPoolId?: string | null;
}

export interface CafeMenuItem {
  id: string;
  name: string;
  category: string;
  priceIdr: number;
  defaultVariantId: string;
  defaultModifierOptionIds: string[];
  variants: CafeMenuVariant[];
  available: boolean;
  manualSoldOut: boolean;
}

export interface CafeTable {
  id: string;
  code: string;
  area?: string;
  seats?: number;
  qrToken?: string;
  status: string;
}

export interface CafeOrderUnit {
  id: string;
  orderId: string;
  itemName: string;
  variantName?: string;
  customerName?: string;
  tableLabel?: string;
  fulfillmentStatus: string;
  orderMode?: OrderMode;
  grossIdr: number;
}

export interface CafeBillReceipt {
  id?: string;
  method: string;
  amountIdr: number;
  refundedFromReceiptIdr?: number;
}

export interface CafeBillSummary {
  id: string;
  /** Resolved display label: submitted customer/visit/unit name when present, never a bare placeholder for data the snapshot carries. */
  customerName?: string;
  tableCode?: string;
  visitId?: string;
  totalIdr: number;
  balanceIdr: number;
  verifiedReceiptsIdr: number;
  paymentState?: string;
  lifecycle: string;
  receipts: CafeBillReceipt[];
}

export interface CafeCashShift {
  id: string;
  state: string;
  operatorName?: string;
  businessDate?: string;
  openingFloatIdr: number;
  cashReceiptsIdr: number;
  cashInIdr: number;
  cashRefundsIdr: number;
  cashOutIdr: number;
  expectedCashIdr: number;
  countedCashIdr?: number | null;
  varianceIdr?: number | null;
}

/** Cash-shift / daily summary computed from the live staff snapshot (never from a local cache). */
export interface CafeDailySummary {
  /** Bills that received at least one verified receipt. */
  paidBillsCount: number;
  /** Net received revenue (receipts minus refunded portions). Falls back to verified receipt totals when receipt rows are absent. */
  totalRevenueIdr: number;
  cashRevenueIdr: number;
  nonCashRevenueIdr: number;
  openBillsCount: number;
  openBillsBalanceIdr: number;
  /** Units still needing kitchen work or payment release (HELD_FOR_PAYMENT, QUEUED, PREPARING, READY). */
  activeKitchenUnits: number;
}

const ACTIVE_KITCHEN_STATUSES = new Set(['HELD_FOR_PAYMENT', 'QUEUED', 'PREPARING', 'READY']);

/**
 * Resolve the customer label shown on a bill. Bills carry no customer-name
 * column of their own: the name lives on the visit, the order, each allocated
 * unit snapshot, and in the bill's ownerLabel ("Nama (Meja)"). Prefer the most
 * specific non-empty source; strip the table suffix from ownerLabel so the UI
 * does not repeat it next to the table label.
 */
export function billCustomerLabel(input: {
  customerName?: unknown;
  ownerLabel?: unknown;
  visitCustomerName?: unknown;
  unitCustomerName?: unknown;
}): string {
  const clean = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const direct = clean(input.customerName) ?? clean(input.visitCustomerName) ?? clean(input.unitCustomerName);
  if (direct) return direct;
  const owner = clean(input.ownerLabel);
  if (owner) {
    const withoutTable = owner.replace(/\s*\([^()]*\)\s*$/, '').trim();
    if (withoutTable) return withoutTable;
  }
  return 'Tamu';
}

/** Pure rekap over mapped snapshot data: safe to unit-test without a server. */
export function summarizeCafeDay(input: {
  bills: CafeBillSummary[];
  orderUnits: CafeOrderUnit[];
}): CafeDailySummary {
  let paidBillsCount = 0;
  let totalRevenueIdr = 0;
  let cashRevenueIdr = 0;
  let nonCashRevenueIdr = 0;
  let openBillsCount = 0;
  let openBillsBalanceIdr = 0;
  for (const bill of input.bills) {
    const netReceiptIdr = bill.receipts.reduce(
      (sum, receipt) => sum + Math.max(0, receipt.amountIdr - (receipt.refundedFromReceiptIdr ?? 0)),
      0,
    );
    const receivedIdr = bill.receipts.length > 0 ? netReceiptIdr : Math.max(0, bill.verifiedReceiptsIdr || 0);
    if (receivedIdr > 0) paidBillsCount += 1;
    totalRevenueIdr += receivedIdr;
    for (const receipt of bill.receipts) {
      const net = Math.max(0, receipt.amountIdr - (receipt.refundedFromReceiptIdr ?? 0));
      if (receipt.method === 'CASH') cashRevenueIdr += net;
      else nonCashRevenueIdr += net;
    }
    if (bill.lifecycle !== 'VOID' && bill.balanceIdr > 0) {
      openBillsCount += 1;
      openBillsBalanceIdr += bill.balanceIdr;
    }
  }
  return {
    paidBillsCount,
    totalRevenueIdr,
    cashRevenueIdr,
    // When receipt rows are absent the verified totals cannot be split by method.
    nonCashRevenueIdr: input.bills.some((bill) => bill.receipts.length > 0)
      ? nonCashRevenueIdr
      : Math.max(0, totalRevenueIdr - cashRevenueIdr),
    openBillsCount,
    openBillsBalanceIdr,
    activeKitchenUnits: input.orderUnits.filter((unit) => ACTIVE_KITCHEN_STATUSES.has(unit.fulfillmentStatus)).length,
  };
}

export interface CafeStockPool {
  id: string;
  name: string;
  quantityRemaining: number;
}

export interface CafeOrderRequest {
  id: string;
  customerName: string;
  tableLabel: string;
  state: string;
}

export interface CafeServiceRequest {
  id: string;
  tableLabel: string;
  type: string;
  state: string;
}

export interface CafeSnapshotData {
  outletName: string;
  /** Whether the outlet currently accepts new orders (`outlet.acceptingOrders` in the staff snapshot). */
  acceptingOrders: boolean;
  /** Cash shift variance threshold (IDR) requiring supervisor approval (`outlet.cashVarianceApprovalThresholdIdr`). */
  cashVarianceApprovalThresholdIdr: number;
  menuItems: CafeMenuItem[];
  tables: CafeTable[];
  orderUnits: CafeOrderUnit[];
  orderRequests: CafeOrderRequest[];
  serviceRequests: CafeServiceRequest[];
  bills: CafeBillSummary[];
  stockPools: CafeStockPool[];
  cashShifts: CafeCashShift[];
  /** The currently OPEN cash shift, or null when no shift is open (cash tenders are then refused server-side). */
  openShift: CafeCashShift | null;
  dailySummary: CafeDailySummary;
  raw: Record<string, unknown>;
}

/**
 * Shared typed Cafe API client aligned 1-to-1 with `packages/cafe-core/src/contracts/snapshot-api.ts`
 * and `packages/cafe-core/src/db/service.ts`.
 */
function readOrderMode(value: unknown): OrderMode | undefined {
  if (value === 'TAKEAWAY' || value === 'DINE_IN') return value;
}

export class CafeCommandError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'CafeCommandError';
    this.status = status;
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

function createFetchSignal(timeoutMs: number, outer?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) {
      controller.abort(outer.reason);
    } else {
      outer.addEventListener('abort', onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Permintaan melebihi batas waktu.', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', onOuterAbort);
    },
  };
}

export function parseStaffSnapshot(data: Record<string, unknown>, outletSlug: string): CafeSnapshotData {
  const outlet = data.outlet as { name?: string; acceptingOrders?: unknown; cashVarianceApprovalThresholdIdr?: unknown } | undefined;
  const rawItems = (data.catalog ?? data.menuItems ?? []) as Array<Record<string, unknown>>;
  const rawTables = (data.tables ?? []) as Array<Record<string, unknown>>;
  const rawOrders = (data.orders ?? []) as Array<Record<string, unknown>>;
  const orderModes = new Map(rawOrders.map(order => [order.id, order.mode]));
  const rawUnits = (data.orderUnits ?? []) as Array<Record<string, unknown>>;
  const rawServiceRequests = (data.serviceRequests ?? []) as Array<Record<string, unknown>>;
  const rawRequests = (data.orderRequests ?? []) as Array<Record<string, unknown>>;
  const rawBills = (data.bills ?? []) as Array<Record<string, unknown>>;
  const rawPools = (data.stockPools ?? []) as Array<Record<string, unknown>>;
  const rawVisits = (data.visits ?? []) as Array<Record<string, unknown>>;
  const rawShifts = (data.cashShifts ?? []) as Array<Record<string, unknown>>;
  const visitCustomerNames = new Map(
    rawVisits.map((visit) => [String(visit.id ?? ''), typeof visit.customerName === 'string' ? visit.customerName : undefined]),
  );
  const orderUnits: CafeOrderUnit[] = rawUnits.map((u) => ({
    id: String(u.id ?? ''),
    orderId: String(u.orderId ?? ''),
    itemName: String(u.itemNameSnapshot ?? u.itemName ?? 'Item'),
    variantName: typeof u.variantNameSnapshot === 'string' ? u.variantNameSnapshot : undefined,
    customerName: typeof u.customerNameSnapshot === 'string' ? u.customerNameSnapshot : undefined,
    tableLabel: typeof u.tableLabelSnapshot === 'string' ? u.tableLabelSnapshot : undefined,
    orderMode: readOrderMode(orderModes.get(u.orderId)),
    fulfillmentStatus: String(u.fulfillmentStatus ?? 'QUEUED'),
    grossIdr: Number(u.grossIdr ?? 0),
  }));

  const bills: CafeBillSummary[] = rawBills.map((b) => {
    const allocated = Array.isArray(b.allocatedUnits) ? (b.allocatedUnits as Array<Record<string, unknown>>) : [];
    const firstUnit = allocated[0];
    const receiptsRaw = Array.isArray(b.receipts) ? (b.receipts as Array<Record<string, unknown>>) : [];
    const customerName = billCustomerLabel({
      customerName: b.customerName,
      ownerLabel: b.ownerLabel,
      visitCustomerName: visitCustomerNames.get(String(b.visitId ?? '')),
      unitCustomerName: firstUnit && typeof firstUnit.customerNameSnapshot === 'string'
        ? firstUnit.customerNameSnapshot
        : undefined,
    });
    return {
      id: String(b.id ?? ''),
      customerName,
      tableCode: typeof b.tableLabel === 'string' ? b.tableLabel : undefined,
      visitId: typeof b.visitId === 'string' ? b.visitId : undefined,
      totalIdr: Number(b.originalTotalIdr ?? b.totalIdr ?? b.subtotalIdr ?? 0),
      balanceIdr: Number(b.balanceIdr ?? 0),
      verifiedReceiptsIdr: Number(b.verifiedReceiptsIdr ?? 0),
      paymentState: typeof b.paymentState === 'string' ? b.paymentState : undefined,
      lifecycle: String(b.lifecycle ?? b.status ?? 'OPEN'),
      receipts: receiptsRaw.map((receipt) => ({
        id: typeof receipt.id === 'string' ? receipt.id : undefined,
        method: String(receipt.method ?? ''),
        amountIdr: Number(receipt.amountIdr ?? 0),
        refundedFromReceiptIdr: Number(receipt.refundedFromReceiptIdr ?? 0),
      })),
    };
  });

  const cashShifts: CafeCashShift[] = rawShifts.map((shift) => ({
    id: String(shift.id ?? ''),
    state: String(shift.state ?? ''),
    operatorName: typeof shift.operatorName === 'string' ? shift.operatorName : undefined,
    businessDate: typeof shift.businessDate === 'string' ? shift.businessDate : undefined,
    openingFloatIdr: Number(shift.openingFloatIdr ?? 0),
    cashReceiptsIdr: Number(shift.cashReceiptsIdr ?? 0),
    cashInIdr: Number(shift.cashInIdr ?? 0),
    cashRefundsIdr: Number(shift.cashRefundsIdr ?? 0),
    cashOutIdr: Number(shift.cashOutIdr ?? 0),
    expectedCashIdr: Number(shift.expectedCashIdr ?? 0),
    countedCashIdr: typeof shift.countedCashIdr === 'number' ? shift.countedCashIdr : null,
    varianceIdr: typeof shift.varianceIdr === 'number' ? shift.varianceIdr : null,
  }));

  return {
    outletName: outlet?.name || outletSlug,
    acceptingOrders: typeof outlet?.acceptingOrders === 'boolean' ? outlet.acceptingOrders : true,
    cashVarianceApprovalThresholdIdr:
      typeof outlet?.cashVarianceApprovalThresholdIdr === 'number' && Number.isFinite(outlet.cashVarianceApprovalThresholdIdr)
        ? outlet.cashVarianceApprovalThresholdIdr
        : 20000,
    menuItems: rawItems.map((m) => {
      const id = String(m.id ?? '');
      const embedded = Array.isArray(m.variants) ? (m.variants as Array<Record<string, unknown>>) : [];
      const variants: CafeMenuVariant[] = embedded.map((v) => ({
        id: String(v.id ?? ''),
        name: String(v.name ?? 'Regular'),
        priceIdr: Number(v.priceIdr ?? 0),
        stockPoolId: typeof v.stockPoolId === 'string' ? v.stockPoolId : null,
      }));
      const modGroups = Array.isArray(m.modifierGroups)
        ? (m.modifierGroups as Array<{ required?: boolean; options?: Array<{ id?: string }> }>)
        : [];
      const defaultModifierOptionIds = modGroups
        .filter((g) => g.required && Array.isArray(g.options) && g.options[0]?.id)
        .map((g) => String(g.options![0]!.id));
      const firstVariant = variants[0];
      return {
        id,
        name: String(m.name ?? 'Menu'),
        category: String(m.categoryName ?? m.categoryId ?? 'Menu'),
        priceIdr: firstVariant ? firstVariant.priceIdr : Number(m.minPriceIdr ?? 0),
        defaultVariantId: firstVariant?.id ?? '',
        defaultModifierOptionIds,
        variants,
        manualSoldOut: m.manualSoldOut === true,
        available: m.isAvailable !== false && m.active !== false,
      };
    }),
    tables: rawTables.map((t) => ({
      id: String(t.id ?? ''),
      code: String(t.code ?? t.label ?? t.name ?? t.id ?? ''),
      area: typeof t.area === 'string' ? t.area : undefined,
      seats: typeof t.capacity === 'number' ? t.capacity : typeof t.seats === 'number' ? t.seats : undefined,
      qrToken: typeof t.qrToken === 'string' ? t.qrToken : undefined,
      status: String(t.physicalState ?? t.status ?? ''),
    })),
    orderUnits,
    serviceRequests: rawServiceRequests.map((request) => ({
      id: String(request.id ?? ''),
      tableLabel: String(request.tableLabel ?? ''),
      type: String(request.type ?? ''),
      state: String(request.state ?? ''),
    })),
    orderRequests: rawRequests.map((order) => ({
      id: String(order.id ?? ''),
      customerName: String(order.customerName ?? 'Tamu'),
      tableLabel: String(order.tableLabel ?? 'Bungkus'),
      state: String(order.state ?? ''),
    })),
    bills,
    stockPools: rawPools.map((p) => ({
      id: String(p.id ?? ''),
      name: String(p.name ?? p.code ?? ''),
      quantityRemaining: Number(p.onHand ?? p.quantityRemaining ?? 0),
    })),
    cashShifts,
    openShift: cashShifts.find((shift) => shift.state === 'OPEN') ?? null,
    dailySummary: summarizeCafeDay({ bills, orderUnits }),
    raw: data,
  };
}

export function createCafeApiClient(options: CafeApiClientOptions) {
  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = new URL('/api/v1/snapshot', options.apiBaseUrl);

  async function buildHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    const token = options.getAccessToken ? await options.getAccessToken() : null;
    if (options.getAccessToken && !token) throw new Error('Sesi berakhir. Masuk kembali untuk membuka ruang kerja.');
    if (token) headers.authorization = `Bearer ${token}`;
    if (options.coreOutletId) headers['x-tampiloka-outlet-id'] = options.coreOutletId;
    if (options.serviceInstanceId) headers['x-tampiloka-service-id'] = options.serviceInstanceId;
    return headers;
  }

  function parseSnapshot(data: Record<string, unknown>): CafeSnapshotData {
    return parseStaffSnapshot(data, options.outletSlug);
  }

  async function getStaffSnapshot(requestOptions?: { signal?: AbortSignal }): Promise<CafeSnapshotData> {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ surface: 'staff', outlet: options.outletSlug }).toString();
    const { signal, cleanup } = createFetchSignal(REQUEST_TIMEOUT_MS, requestOptions?.signal);
    try {
      const res = await fetchFn(url, {
        method: 'GET',
        headers: await buildHeaders(),
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal,
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
        throw new Error(err?.error?.message || `${err?.error?.code || 'SNAPSHOT_ERROR'} (HTTP ${res.status})`);
      }
      const json = (await res.json()) as { data?: Record<string, unknown> };
      if (!json.data || typeof json.data !== 'object' || Array.isArray(json.data)) {
        throw new Error('Data outlet yang diterima tidak valid.');
      }
      return parseSnapshot(json.data);
    } finally {
      cleanup();
    }
  }

  async function sendStaffCommand<T = Record<string, unknown>>(
    command: CafeApiCommand,
    payload: Record<string, unknown>
  ): Promise<{ result: T; snapshot: Record<string, unknown> }> {
    const { signal, cleanup } = createFetchSignal(REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: await buildHeaders(),
        signal,
        body: JSON.stringify({
          surface: 'staff',
          command,
          payload: {
            ...payload,
            outletSlug: options.outletSlug,
            coreOutletId: options.coreOutletId,
            serviceInstanceId: options.serviceInstanceId,
          },
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
        const code = err?.error?.code;
        throw new CafeCommandError(err?.error?.message || `${code || 'COMMAND_FAILED'} (HTTP ${res.status})`, res.status, code);
      }
      const json = (await res.json()) as { data: { result: T; snapshot: Record<string, unknown> } };
      if (!json.data || typeof json.data.result !== 'object' || json.data.result === null) {
        throw new Error('Hasil operasi Cafe belum dapat dikonfirmasi.');
      }
      return json.data;
    } finally {
      cleanup();
    }
  }

  return {
    getStaffSnapshot,
    parseSnapshot,
    sendStaffCommand,
    createQuote: (payload: {
      principalId: string;
      mode: OrderMode;
      tableId?: string;
      items: Array<{
        menuItemId: string;
        variantId: string;
        modifierOptionIds: string[];
        note: string;
        quantity: number;
      }>;
    }) => sendStaffCommand<{ quoteId: string; totalIdr: number }>('CREATE_QUOTE', payload),

    submitOrderRequest: (payload: {
      quoteId: string;
      principalId: string;
      customerName: string;
      mode: OrderMode;
      tableId?: string;
      presenceVerified: boolean;
      idempotencyKey: string;
    }) => sendStaffCommand<{ orderRequestId: string; state: string }>('SUBMIT_ORDER_REQUEST', payload),

    acceptOrderRequest: (payload: {
      orderRequestId: string;
      paymentPolicyOverride?: 'PREPAY' | 'PAY_LATER';
    }) =>
      sendStaffCommand<{
        orderRequestId: string;
        state: string;
        orderId: string;
        billId: string;
        totalIdr?: number;
      }>('ACCEPT_ORDER_REQUEST', payload),

    transitionOrderUnits: (payload: {
      unitIds: string[];
      targetStatus: FulfillmentTargetStatus;
    }) => sendStaffCommand<{ updatedCount: number }>('TRANSITION_UNITS', payload),

    recordBillPayment: (payload: {
      billId: string;
      amountIdr: number;
      method: PaymentMethod;
      tenderedIdr?: number;
      idempotencyKey: string;
    }) => sendStaffCommand<{ receiptId?: string; billId: string }>('RECORD_PAYMENT', payload),

    rejectOrderRequest: (payload: {
      orderRequestId: string;
      reason?: string;
    }) => sendStaffCommand<{ orderRequestId: string; state: string; reason?: string }>('REJECT_ORDER_REQUEST', payload),

    cancelOrderUnit: (payload: {
      unitId: string;
      reason: string;
      restockChoice?: 'RESTOCK' | 'WASTE';
      issueRefundNow?: boolean;
      approverName?: string;
    }) => sendStaffCommand<{ unitId: string; billId: string; creditAmountIdr: number; balanceIdr: number }>(
      'CANCEL_UNIT_OR_REFUND',
      { restockChoice: 'RESTOCK', issueRefundNow: false, ...payload },
    ),

    openCashShift: (payload: { amountIdr?: number } = {}) =>
      sendStaffCommand<{ shiftId: string; state: string; expectedCashIdr: number }>('CASH_SHIFT_ACTION', {
        action: 'OPEN_SHIFT',
        amountIdr: payload.amountIdr ?? 0,
      }),

    closeCashShift: (payload: {
      shiftId?: string;
      countedCashIdr: number;
      reason?: string;
      approverName?: string;
    }) => sendStaffCommand<{ shiftId: string; state: string; expectedCashIdr: number; countedCashIdr: number; varianceIdr: number }>(
      'CASH_SHIFT_ACTION',
      { action: 'CLOSE_SHIFT', ...payload },
    ),

    setOutletAcceptingOrders: (acceptingOrders: boolean) =>
      sendStaffCommand<{ updated: boolean; acceptingOrders: boolean }>('SETTINGS_PROMO_FEEDBACK_ACTION', {
        action: 'UPDATE_OUTLET_POLICY',
        acceptingOrders,
      }),
  };
}
