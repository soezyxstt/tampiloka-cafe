export type CafeApiCommand =
  | 'CREATE_QUOTE'
  | 'SUBMIT_ORDER_REQUEST'
  | 'ACCEPT_ORDER_REQUEST'
  | 'REJECT_ORDER_REQUEST'
  | 'TRANSITION_UNITS'
  | 'RECORD_PAYMENT'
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
  fulfillmentStatus: string;
  orderMode?: OrderMode;
  grossIdr: number;
}

export interface CafeBillSummary {
  id: string;
  customerName?: string;
  tableCode?: string;
  totalIdr: number;
  balanceIdr: number;
  lifecycle: string;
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
  menuItems: CafeMenuItem[];
  tables: CafeTable[];
  orderUnits: CafeOrderUnit[];
  orderRequests: CafeOrderRequest[];
  serviceRequests: CafeServiceRequest[];
  bills: CafeBillSummary[];
  stockPools: CafeStockPool[];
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
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'CafeCommandError';
  }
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

  async function getStaffSnapshot(): Promise<CafeSnapshotData> {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ surface: 'staff', outlet: options.outletSlug }).toString();
    const res = await fetchFn(url, {
      method: 'GET', headers: await buildHeaders(), credentials: 'omit', redirect: 'error', cache: 'no-store',
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
      throw new Error(err?.error?.message || `${err?.error?.code || 'SNAPSHOT_ERROR'} (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { data?: Record<string, unknown> };
    if (!json.data || typeof json.data !== 'object' || Array.isArray(json.data)) {
      throw new Error('Data outlet yang diterima tidak valid.');
    }
    const data = json.data;
    const outlet = data.outlet as { name?: string } | undefined;
    const rawItems = (data.catalog ?? data.menuItems ?? []) as Array<Record<string, unknown>>;
    const rawTables = (data.tables ?? []) as Array<Record<string, unknown>>;
    const rawOrders = (data.orders ?? []) as Array<Record<string, unknown>>;
    const orderModes = new Map(rawOrders.map(order => [order.id, order.mode]));
    const rawUnits = (data.orderUnits ?? []) as Array<Record<string, unknown>>;
    const rawServiceRequests = (data.serviceRequests ?? []) as Array<Record<string, unknown>>;
    const rawRequests = (data.orderRequests ?? []) as Array<Record<string, unknown>>;
    const rawBills = (data.bills ?? []) as Array<Record<string, unknown>>;
    const rawPools = (data.stockPools ?? []) as Array<Record<string, unknown>>;

    return {
      outletName: outlet?.name || options.outletSlug,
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
      orderUnits: rawUnits.map((u) => ({
        id: String(u.id ?? ''),
        orderId: String(u.orderId ?? ''),
        itemName: String(u.itemNameSnapshot ?? u.itemName ?? 'Item'),
        variantName: typeof u.variantNameSnapshot === 'string' ? u.variantNameSnapshot : undefined,
        orderMode: readOrderMode(orderModes.get(u.orderId)),
        fulfillmentStatus: String(u.fulfillmentStatus ?? 'QUEUED'),
        grossIdr: Number(u.grossIdr ?? 0),
      })),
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
      bills: rawBills.map((b) => ({
        id: String(b.id ?? ''),
        customerName: typeof b.customerName === 'string' ? b.customerName : undefined,
        tableCode: typeof b.tableLabel === 'string' ? b.tableLabel : undefined,
        totalIdr: Number(b.totalIdr ?? 0),
        balanceIdr: Number(b.balanceIdr ?? 0),
        lifecycle: String(b.lifecycle ?? b.status ?? 'OPEN'),
      })),
      stockPools: rawPools.map((p) => ({
        id: String(p.id ?? ''),
        name: String(p.name ?? p.code ?? ''),
        quantityRemaining: Number(p.onHand ?? p.quantityRemaining ?? 0),
      })),
      raw: data,
    };
  }

  async function sendStaffCommand<T = Record<string, unknown>>(
    command: CafeApiCommand,
    payload: Record<string, unknown>
  ): Promise<{ result: T; snapshot: Record<string, unknown> }> {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: await buildHeaders(),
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
  }

  return {
    getStaffSnapshot,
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
  };
}
