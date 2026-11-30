export type CafeApiCommand =
  | 'CREATE_QUOTE'
  | 'SUBMIT_ORDER_REQUEST'
  | 'ACCEPT_ORDER_REQUEST'
  | 'REJECT_ORDER_REQUEST'
  | 'TRANSITION_UNITS'
  | 'RECORD_PAYMENT'
  | 'TABLE_OR_VISIT_ACTION';

export interface CafeApiClientOptions {
  apiBaseUrl: string;
  outletSlug: string;
  coreOutletId?: string;
  serviceInstanceId?: string;
  getAccessToken?: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}

export interface CafeMenuItem {
  id: string;
  name: string;
  category: string;
  priceIdr: number;
  available: boolean;
}

export interface CafeTable {
  id: string;
  code: string;
  area?: string;
  seats?: number;
  status: string;
}

export interface CafeOrderUnit {
  id: string;
  itemName: string;
  fulfillmentStatus: string;
  priceIdr: number;
}

export interface CafeBillSummary {
  id: string;
  customerName?: string;
  tableCode?: string;
  totalIdr: number;
  balanceIdr: number;
  status: string;
}

export interface CafeSnapshotData {
  outletName: string;
  menuItems: CafeMenuItem[];
  tables: CafeTable[];
  orderUnits: CafeOrderUnit[];
  bills: CafeBillSummary[];
  raw: Record<string, unknown>;
}

/**
 * Shared typed Cafe API client speaking ONLY the real backend contracts in `routes/api/snapshot.ts`:
 * `CREATE_QUOTE`, `SUBMIT_ORDER_REQUEST`, `ACCEPT_ORDER_REQUEST`, `TRANSITION_UNITS`, `RECORD_PAYMENT`.
 */
export function createCafeApiClient(options: CafeApiClientOptions) {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = options.apiBaseUrl.replace(/\/$/, '');

  async function buildHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    const token = options.getAccessToken ? await options.getAccessToken() : null;
    if (token) headers.authorization = `Bearer ${token}`;
    if (options.coreOutletId) headers['x-tampiloka-outlet-id'] = options.coreOutletId;
    if (options.serviceInstanceId) headers['x-tampiloka-service-id'] = options.serviceInstanceId;
    return headers;
  }

  async function getStaffSnapshot(): Promise<CafeSnapshotData> {
    const res = await fetchFn(
      `${baseUrl}/api/snapshot?surface=staff&outlet=${encodeURIComponent(options.outletSlug)}`,
      { method: 'GET', headers: await buildHeaders() }
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(err?.error?.message || `HTTP ${res.status}`);
    }
    const json = (await res.json()) as { data?: Record<string, unknown> };
    const data = json.data ?? {};
    const outlet = data.outlet as { name?: string } | undefined;
    const rawMenu = (data.menuItems ?? data.menu ?? []) as Array<Record<string, unknown>>;
    const rawTables = (data.tables ?? []) as Array<Record<string, unknown>>;
    const rawUnits = (data.orderUnits ?? data.units ?? []) as Array<Record<string, unknown>>;
    const rawBills = (data.bills ?? []) as Array<Record<string, unknown>>;

    return {
      outletName: outlet?.name || options.outletSlug,
      menuItems: rawMenu.map((m) => ({
        id: String(m.id ?? ''),
        name: String(m.name ?? 'Menu'),
        category: String(m.categoryName ?? m.category ?? 'Menu'),
        priceIdr: Number(m.priceIdr ?? m.basePriceIdr ?? 0),
        available: m.available !== false,
      })),
      tables: rawTables.map((t) => ({
        id: String(t.id ?? ''),
        code: String(t.code ?? t.name ?? t.id ?? ''),
        area: typeof t.area === 'string' ? t.area : undefined,
        seats: typeof t.seats === 'number' ? t.seats : undefined,
        status: String(t.status ?? 'AVAILABLE'),
      })),
      orderUnits: rawUnits.map((u) => ({
        id: String(u.id ?? ''),
        itemName: String(u.itemNameSnapshot ?? u.itemName ?? 'Item'),
        fulfillmentStatus: String(u.fulfillmentStatus ?? u.status ?? 'QUEUED'),
        priceIdr: Number(u.unitPriceIdr ?? u.priceIdr ?? 0),
      })),
      bills: rawBills.map((b) => ({
        id: String(b.id ?? ''),
        customerName: typeof b.customerName === 'string' ? b.customerName : undefined,
        tableCode: typeof b.tableCode === 'string' ? b.tableCode : undefined,
        totalIdr: Number(b.totalIdr ?? 0),
        balanceIdr: Number(b.balanceIdr ?? 0),
        status: String(b.status ?? 'OPEN'),
      })),
      raw: data,
    };
  }

  async function sendStaffCommand<T = unknown>(
    command: CafeApiCommand,
    payload: Record<string, unknown>
  ): Promise<{ result: T; snapshot: Record<string, unknown> }> {
    const res = await fetchFn(`${baseUrl}/api/snapshot`, {
      method: 'POST',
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
      throw new Error(err?.error?.message || `${err?.error?.code || 'COMMAND_FAILED'} (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { data: { result: T; snapshot: Record<string, unknown> } };
    return json.data;
  }

  return {
    getStaffSnapshot,
    sendStaffCommand,
    createQuote: (payload: {
      tableId?: string;
      orderChannel: 'DINE_IN' | 'TAKEAWAY';
      items: Array<{ menuItemId: string; quantity: number }>;
    }) => sendStaffCommand('CREATE_QUOTE', payload),
    submitOrderRequest: (payload: {
      quoteId: string;
      customerName: string;
      idempotencyKey: string;
    }) => sendStaffCommand('SUBMIT_ORDER_REQUEST', payload),
    acceptOrderRequest: (payload: { orderRequestId: string }) =>
      sendStaffCommand('ACCEPT_ORDER_REQUEST', payload),
    transitionOrderUnits: (payload: { unitIds: string[]; targetStatus: string }) =>
      sendStaffCommand('TRANSITION_UNITS', payload),
    recordBillPayment: (payload: {
      billId: string;
      amountIdr: number;
      method: 'CASH' | 'QRIS' | 'MANUAL_TRANSFER';
      idempotencyKey: string;
    }) => sendStaffCommand('RECORD_PAYMENT', payload),
  };
}
