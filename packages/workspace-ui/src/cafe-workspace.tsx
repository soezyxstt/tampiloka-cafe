import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CafeCommandError,
  createCafeApiClient,
  type CafeBillSummary,
  type CafeMenuItem,
  type CafeOrderUnit,
  type CafeOrderRequest,
  type CafeServiceRequest,
  type CafeTable,
} from './client.js';

export interface CafeReceiptPayload {
  title: string;
  orderId: string;
  outletName: string;
  lines: Array<{ label: string; amountIdr: number }>;
  totalIdr: number;
}

export interface CafeWorkspaceProps {
  organizationName: string;
  outletSlug: string;
  outletName: string;
  coreOutletId?: string;
  serviceInstanceId?: string;
  apiBaseUrl: string;
  getAccessToken?: () => Promise<string | null> | string | null;
  roleLabel?: string;
  onPrintReceipt?: (payload: CafeReceiptPayload) => Promise<void> | void;
  onNotify?: (payload: { title: string; body: string }) => Promise<void> | void;
  staffContent?: ReactNode;
  scanTableCode?: () => Promise<string | null>;
  onActionConfirmed?: () => void;
}

const roleNames: Record<string, string> = {
  owner: 'Pemilik', admin: 'Admin', manager: 'Manajer', cashier: 'Kasir',
  kitchen: 'Dapur', staff: 'Staf', viewer: 'Pembaca',
};

function formatIdr(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amount);
}

/**
 * Single source of truth for Cafe POS / Kitchen (KDS) / Tables / Billing (`@tampiloka/cafe-workspace`).
 * Consumed by both Web (`app.tampiloka.site`) and Native (`tampiloka-app`).
 * Uses ONLY the real Cafe backend contracts (`CREATE_QUOTE`, `SUBMIT_ORDER_REQUEST`, `ACCEPT_ORDER_REQUEST`, `TRANSITION_UNITS`, `RECORD_PAYMENT`).
 */
export function CafeWorkspace({
  organizationName,
  outletSlug,
  outletName,
  coreOutletId,
  serviceInstanceId,
  apiBaseUrl,
  getAccessToken,
  roleLabel = 'Kasir',
  onPrintReceipt,
  onNotify,
  staffContent,
  scanTableCode,
  onActionConfirmed,
}: CafeWorkspaceProps) {
  const client = useMemo(
    () =>
      createCafeApiClient({
        apiBaseUrl,
        outletSlug,
        coreOutletId,
        serviceInstanceId,
        getAccessToken,
      }),
    [apiBaseUrl, outletSlug, coreOutletId, serviceInstanceId, getAccessToken]
  );

  const [activeTab, setActiveTab] = useState(roleLabel === 'kitchen' ? 'dapur' : roleLabel === 'viewer' ? 'menu' : 'kasir');
  const [serviceRequests, setServiceRequests] = useState<CafeServiceRequest[]>([]);
  const [orderRequests, setOrderRequests] = useState<CafeOrderRequest[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const canOrder = ['owner', 'admin', 'manager', 'cashier', 'staff', 'Kasir'].includes(roleLabel);
  const canPrepare = ['owner', 'admin', 'manager', 'cashier', 'kitchen', 'Kasir'].includes(roleLabel);
  const canCharge = ['owner', 'admin', 'manager', 'cashier', 'Kasir'].includes(roleLabel);
  const canManageMenu = ['owner', 'admin', 'manager'].includes(roleLabel);
  const receivedSnapshot = useRef(false);
  const actionInFlight = useRef(false);
  const pendingOrder = useRef<Parameters<typeof client.submitOrderRequest>[0] | null>(null);
  const paymentKeys = useRef(new Map<string, { key: string; amount: number }>());
  const [menuItems, setMenuItems] = useState<CafeMenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [orderUnits, setOrderUnits] = useState<CafeOrderUnit[]>([]);
  const [bills, setBills] = useState<CafeBillSummary[]>([]);
  const [resolvedOutletName, setResolvedOutletName] = useState(outletName);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTableId, setSelectedTableId] = useState<string>('TAKEAWAY');
  const [customerName, setCustomerName] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);

  const fetchSnapshot = useCallback(async () => {
    if (!receivedSnapshot.current) setLoading(true);
    try {
      const snap = await client.getStaffSnapshot();
      setResolvedOutletName(snap.outletName);
      setMenuItems(snap.menuItems);
      setTables(snap.tables);
      setOrderUnits(snap.orderUnits);
      setBills(snap.bills);
      setOrderRequests(snap.orderRequests.filter(order => order.state === 'REQUESTED'));
      setServiceRequests(snap.serviceRequests.filter(request => ['OPEN', 'ACKNOWLEDGED'].includes(request.state)));
      receivedSnapshot.current = true;
      setRefreshNeeded(false);
    } catch (err) {
      setRefreshNeeded(true);
      setApiError(err instanceof Error ? err.message : 'Gagal memuat data Cafe');
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void fetchSnapshot();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !actionInFlight.current) void fetchSnapshot();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [fetchSnapshot]);

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return menuItems;
    return menuItems.filter(
      (m) => m.name.toLowerCase().includes(q) || m.category.toLowerCase().includes(q)
    );
  }, [menuItems, searchQuery]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const item = menuItems.find((m) => m.id === id);
        return item ? { item, qty, lineTotal: item.priceIdr * qty } : null;
      })
      .filter((x): x is { item: CafeMenuItem; qty: number; lineTotal: number } => x !== null);
  }, [cart, menuItems]);

  const cartTotal = useMemo(
    () => cartLines.reduce((acc, l) => acc + l.lineTotal, 0),
    [cartLines]
  );

  function updateQty(itemId: string, delta: number) {
    setCart((prev) => {
      const next = (prev[itemId] ?? 0) + delta;
      if (next > 99) return prev;
      if (next <= 0) {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      }
      return { ...prev, [itemId]: next };
    });
  }

  async function runAction(action: () => Promise<void>) {
    if (actionInFlight.current || refreshNeeded) return;
    actionInFlight.current = true;
    setSubmitting(true);
    setApiError(null);
    setNotice(null);
    try {
      await action();
      onActionConfirmed?.();
      await fetchSnapshot();
    } catch (error) {
      setApiError(error instanceof Error ? error.message : 'Operasi belum dapat dikonfirmasi.');
    } finally {
      actionInFlight.current = false;
      setSubmitting(false);
    }
  }

  async function printConfirmed(payload: CafeReceiptPayload, message: string) {
    setNotice(message);
    if (!onPrintReceipt) return;
    try {
      await onPrintReceipt(payload);
    } catch {
      setNotice(message + ' Struk belum bisa dicetak.');
    }
  }

  async function submitRealPosOrder() {
    if (cartLines.length === 0 && !pendingOrder.current) return;
    await runAction(async () => {
      const mode = selectedTableId === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE_IN';
      if (!pendingOrder.current) {
        const name = customerName.trim() || 'Tamu Kasir';
        if (name.length < 2 || name.length > 60) {
          throw new Error('Nama pelanggan harus terdiri dari 2–60 karakter atau dikosongkan.');
        }
        const principalId = `pos_${crypto.randomUUID()}`;
        const tableId = mode === 'DINE_IN' ? selectedTableId : undefined;
        const quote = await client.createQuote({
          principalId, mode, tableId,
          items: cartLines.map(({ item, qty }) => ({
            menuItemId: item.id, variantId: item.defaultVariantId,
            modifierOptionIds: item.defaultModifierOptionIds, note: '', quantity: qty,
          })),
        });
        if (!quote.result.quoteId) throw new Error('Harga pesanan belum dapat dikonfirmasi.');
        pendingOrder.current = {
          quoteId: quote.result.quoteId, principalId, mode, tableId,
          customerName: name,
          presenceVerified: true, idempotencyKey: crypto.randomUUID(),
        };
      }
      const submitted = await client.submitOrderRequest(pendingOrder.current).catch(error => {
        if (error instanceof CafeCommandError && error.status === 409 && error.code === 'QUOTE_EXPIRED') {
          pendingOrder.current = null;
        }
        throw error;
      });
      if (!submitted.result.orderRequestId) throw new Error('Pengiriman pesanan belum dapat dikonfirmasi.');
      const accepted = await client.acceptOrderRequest({ orderRequestId: submitted.result.orderRequestId });
      if (accepted.result.state !== 'ACCEPTED' || !accepted.result.orderId) {
        throw new Error('Penerimaan pesanan belum dapat dikonfirmasi.');
      }
      pendingOrder.current = null;
      setCart({});
      setCustomerName('');
      setNotice('Pesanan diterima.');
      if (typeof accepted.result.totalIdr === 'number') {
        await printConfirmed({
          title: `Struk ${resolvedOutletName}`, orderId: accepted.result.orderId,
          outletName: resolvedOutletName, lines: cartLines.map(({ item, qty, lineTotal }) => ({
            label: `${qty}x ${item.name}`, amountIdr: lineTotal,
          })),
          totalIdr: accepted.result.totalIdr,
        }, 'Pesanan diterima.');
      }
      if (onNotify) void Promise.resolve(onNotify({
        title: 'Pesanan diterima', body: resolvedOutletName,
      })).catch(() => undefined);
    });
  }

  async function transitionUnit(unitId: string, targetStatus: 'PREPARING' | 'READY' | 'DELIVERED' | 'PICKED_UP') {
    await runAction(async () => {
      await client.transitionOrderUnits({ unitIds: [unitId], targetStatus });
    });
  }

  async function payBillCash(bill: CafeBillSummary) {
    await runAction(async () => {
      const payment = paymentKeys.current.get(bill.id) ?? { key: crypto.randomUUID(), amount: bill.balanceIdr };
      paymentKeys.current.set(bill.id, payment);
      const { result } = await client.recordBillPayment({
        billId: bill.id, amountIdr: payment.amount, method: 'CASH', idempotencyKey: payment.key,
      });
      paymentKeys.current.delete(bill.id);
      if (result.receiptId) {
        await printConfirmed({
          title: `Struk ${resolvedOutletName}`, orderId: bill.id, outletName: resolvedOutletName,
          lines: [{ label: 'Pembayaran tunai', amountIdr: payment.amount }], totalIdr: payment.amount,
        }, 'Pembayaran tercatat.');
      }
    });
  }

  async function selectScannedTable() {
    if (!scanTableCode) return;
    setApiError(null);
    try {
      const code = await scanTableCode();
      if (!code) return;
      const table = tables.find((entry) => entry.qrToken && entry.qrToken === code);
      if (!table || !['AVAILABLE', 'OCCUPIED'].includes(table.status)) {
        throw new Error('QR meja tidak berlaku di outlet ini.');
      }
      setSelectedTableId(table.id);
    } catch (error) {
      setApiError(error instanceof Error ? error.message : 'QR meja tidak dapat dipindai.');
    }
  }

  const busy = submitting || refreshNeeded;
  const editingLocked = busy || Boolean(pendingOrder.current);

  return (
    <section
      data-tampiloka-module="cafe-workspace"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '20px',
        borderRadius: '20px',
        border: '1px solid #e4e4e7',
        background: '#ffffff',
      }}
    >
      <style>{`
        [data-tampiloka-module="cafe-workspace"] .cafe-order-layout { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: 16px; }
        [data-tampiloka-module="cafe-workspace"] button { min-height: 40px; }
        [data-tampiloka-module="cafe-workspace"] .cafe-secondary-action {
          flex-shrink: 0; border: 1px solid #d4d4d8; border-radius: 10px; background: #fff;
          padding: 8px 12px; font-size: 13px; font-weight: 600;
        }
        [data-tampiloka-module="cafe-workspace"] .cafe-secondary-action:disabled { opacity: .5; }
        @media (max-width: 700px) {
          [data-tampiloka-module="cafe-workspace"] .cafe-order-layout { grid-template-columns: minmax(0, 1fr); }
        }
      `}</style>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '12px', color: '#71717a' }}>{organizationName} · Cafe POS</div>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#18181b' }}>
            {resolvedOutletName}
          </h2>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={() => void fetchSnapshot()}
            style={{
              padding: '6px 12px',
              borderRadius: '999px',
              border: '1px solid #e4e4e7',
              background: '#ffffff',
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            Muat Ulang
          </button>
          <span
            style={{
              fontSize: '12px',
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: '999px',
              background: '#18181b',
              color: '#ffffff',
            }}
          >
            {roleNames[roleLabel] ?? roleLabel}
          </span>
        </div>
      </header>

      <nav aria-label="Operasional Cafe" style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {[
          { id: 'kasir', label: 'Kasir', shown: canOrder },
          { id: 'pesanan', label: `Pesanan (${orderRequests.length})`, shown: canOrder },
          { id: 'dapur', label: 'Dapur', shown: canPrepare },
          { id: 'menu', label: 'Menu', shown: true },
          { id: 'meja', label: 'Meja', shown: canOrder },
          { id: 'tagihan', label: 'Tagihan', shown: canCharge },
          { id: 'staf', label: 'Staf', shown: canOrder || Boolean(staffContent) },
        ].filter(tab => tab.shown).map(tab => (
          <button key={tab.id} type="button" aria-pressed={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            style={{ padding: '8px 14px', borderRadius: '12px', border: '1px solid #e4e4e7',
              background: activeTab === tab.id ? '#18181b' : '#fff',
              color: activeTab === tab.id ? '#fff' : '#18181b', fontSize: 13, fontWeight: 600 }}>
            {tab.label}
          </button>
        ))}
      </nav>

      {apiError && <div role="alert" style={{ fontSize: 13, color: '#991b1b' }}>{apiError}</div>}
      {notice && <div role="status" style={{ fontSize: 13, color: '#166534' }}>{notice}</div>}

      {activeTab === 'staf' && <>
        {staffContent}
        {canOrder && !loading && <div style={{ display: 'grid', gap: 10 }}>
          <strong>Permintaan bantuan meja</strong>
          {serviceRequests.length === 0 && <p>Belum ada permintaan aktif.</p>}
          {serviceRequests.map(request => {
            const label = {
              CALL_WAITER: 'Panggil staf', REQUEST_BILL: 'Minta tagihan',
              CUTLERY_NAPKIN: 'Minta alat makan', PACK_LEFTOVER: 'Bungkus sisa makanan', ORDER_ISSUE: 'Kendala pesanan',
            }[request.type] ?? 'Bantuan meja';
            const acknowledge = request.state === 'OPEN';
            return <div key={request.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <span>{request.tableLabel} · {label}</span>
              <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void runAction(async () => {
                await client.sendStaffCommand('SERVICE_REQUEST_ACTION', {
                  requestId: request.id, action: acknowledge ? 'ACKNOWLEDGE' : 'RESOLVE',
                });
              })}>{acknowledge ? 'Tangani' : 'Tandai selesai'}</button>
            </div>;
          })}
        </div>}
      </>}
      {!loading && activeTab === 'pesanan' && (
        <div style={{ display: 'grid', gap: 10 }}>
          {orderRequests.length === 0 && <p>Belum ada pesanan yang menunggu.</p>}
          {orderRequests.map(order => (
            <div key={order.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span>{order.customerName} · {order.tableLabel}</span>
              <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void runAction(async () => {
                await client.acceptOrderRequest({ orderRequestId: order.id });
              })}>Terima pesanan</button>
            </div>
          ))}
        </div>
      )}

      {!loading && activeTab === 'menu' && (
        <ul style={{ display: 'grid', gap: 10, padding: 0, listStyle: 'none' }}>
          {menuItems.map(item => (
            <li key={item.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span>{item.name} · {formatIdr(item.priceIdr)} · {item.available ? 'Tersedia' : 'Tidak tersedia'}</span>
              {canManageMenu && <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void runAction(async () => {
                await client.sendStaffCommand('MENU_STOCK_ACTION', {
                  action: 'TOGGLE_SOLD_OUT', menuItemId: item.id, manualSoldOut: !item.manualSoldOut,
                });
              })}>{item.manualSoldOut ? 'Buka penjualan' : 'Tandai habis'}</button>}
            </li>
          ))}
        </ul>
      )}

      {loading && <div style={{ fontSize: '13px', color: '#71717a' }}>Menyinkronkan data outlet...</div>}

      {!loading && activeTab === 'kasir' && (
        <div className="cafe-order-layout">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <input
              type="search"
              aria-label="Cari menu"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari menu..."
              style={{ padding: '8px 12px', borderRadius: '12px', border: '1px solid #e4e4e7', fontSize: '13px' }}
            />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(9.375rem, 100%), 1fr))', gap: '10px' }}>
              {filteredMenu.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={editingLocked || !item.available || !item.defaultVariantId}
                  onClick={() => updateQty(item.id, 1)}
                  style={{
                    textAlign: 'left',
                    padding: '12px',
                    borderRadius: '14px',
                    border: '1px solid #e4e4e7',
                    background: item.available ? '#fafaf9' : '#f4f4f5',
                    cursor: item.available ? 'pointer' : 'not-allowed',
                    opacity: item.available ? 1 : 0.6,
                  }}
                >
                  <div style={{ fontSize: '11px', color: '#71717a' }}>{item.category}</div>
                  <div style={{ fontSize: '13px', fontWeight: 600, color: '#18181b', marginTop: '2px' }}>{item.name}</div>
                  <div style={{ fontSize: '12px', fontWeight: 700, marginTop: '6px' }}>{formatIdr(item.priceIdr)}</div>
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '14px', borderRadius: '16px', background: '#fafaf9', border: '1px solid #e4e4e7' }}>
            <div style={{ fontSize: '14px', fontWeight: 700 }}>Keranjang Kasir</div>
            <select
              aria-label="Jenis pesanan atau meja"
              disabled={editingLocked}
              value={selectedTableId}
              onChange={(e) => setSelectedTableId(e.target.value)}
              style={{ padding: '8px', borderRadius: '10px', border: '1px solid #e4e4e7', background: '#ffffff', fontSize: '13px' }}
            >
              <option value="TAKEAWAY">Takeaway / Bawa Pulang</option>
              {tables.filter(t => ['AVAILABLE', 'OCCUPIED'].includes(t.status)).map((t) => (
                <option key={t.id} value={t.id}>
                  Meja {t.code} {t.area ? `(${t.area})` : ''}
                </option>
              ))}
            </select>
            {scanTableCode && <button type="button" disabled={editingLocked} className="cafe-secondary-action" onClick={() => void selectScannedTable()}>Pindai QR meja</button>}
            <input
              type="text"
              aria-label="Nama pelanggan"
              maxLength={60}
              disabled={editingLocked}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Nama pelanggan (opsional)"
              style={{ padding: '8px 10px', borderRadius: '10px', border: '1px solid #e4e4e7', background: '#ffffff', fontSize: '13px' }}
            />
            {cartLines.length === 0 ? (
              <div style={{ fontSize: '12px', color: '#71717a', padding: '12px 0' }}>Pilih menu untuk memulai pesanan.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {cartLines.map(({ item, qty, lineTotal }) => (
                  <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px' }}>
                    <span>{qty}× {item.name}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>{formatIdr(lineTotal)}</span>
                      <button type="button" disabled={editingLocked} aria-label={`Kurangi ${item.name}`} onClick={() => updateQty(item.id, -1)} style={{ padding: '2px 7px', borderRadius: '6px', border: '1px solid #d4d4d8', cursor: 'pointer' }}>-</button>
                      <button type="button" disabled={editingLocked || qty >= 99} aria-label={`Tambah ${item.name}`} onClick={() => updateQty(item.id, 1)} style={{ padding: '2px 7px', borderRadius: '6px', border: '1px solid #d4d4d8', cursor: 'pointer' }}>+</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ borderTop: '1px dashed #d4d4d8', paddingTop: '10px', display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: '14px' }}>
              <span>Estimasi total</span>
              <span>{formatIdr(cartTotal)}</span>
            </div>
            <button
              type="button"
              disabled={busy || (cartLines.length === 0 && !pendingOrder.current)}
              onClick={() => void submitRealPosOrder()}
              style={{
                padding: '10px 14px',
                borderRadius: '999px',
                border: 'none',
                background: '#18181b',
                color: '#ffffff',
                fontSize: '13px',
                fontWeight: 600,
                cursor: submitting || cartLines.length === 0 ? 'not-allowed' : 'pointer',
                opacity: submitting || cartLines.length === 0 ? 0.5 : 1,
              }}
            >
              {submitting ? 'Memproses…' : pendingOrder.current ? 'Lanjutkan pesanan' : 'Buat pesanan'}
            </button>
          </div>
        </div>
      )}

      {!loading && activeTab === 'dapur' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(13.75rem, 100%), 1fr))', gap: '12px' }}>
          {orderUnits.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#71717a' }}>Belum ada antrean unit di dapur.</div>
          ) : (
            orderUnits.map((unit) => (
              <div key={unit.id} data-order-unit={unit.id} style={{ padding: '14px', borderRadius: '14px', border: '1px solid #e4e4e7', background: '#fafaf9', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700 }}>{unit.itemName}</div>
                <div style={{ fontSize: '12px', color: '#71717a' }}>Status: {unit.fulfillmentStatus}</div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {unit.fulfillmentStatus === 'QUEUED' && (
                    <button type="button" disabled={busy} onClick={() => void transitionUnit(unit.id, 'PREPARING')} style={{ padding: '6px 10px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', cursor: 'pointer' }}>
                      Siapkan
                    </button>
                  )}
                  {unit.fulfillmentStatus === 'PREPARING' && (
                    <button type="button" disabled={busy} onClick={() => void transitionUnit(unit.id, 'READY')} style={{ padding: '6px 10px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', cursor: 'pointer' }}>
                      Siap Saji
                    </button>
                  )}
                  {unit.fulfillmentStatus === 'READY' && unit.orderMode && (
                    <button type="button" disabled={busy} onClick={() => void transitionUnit(unit.id, unit.orderMode === 'TAKEAWAY' ? 'PICKED_UP' : 'DELIVERED')} style={{ padding: '6px 10px', borderRadius: '999px', border: '1px solid #18181b', background: '#fff', color: '#18181b', fontSize: '12px', cursor: 'pointer' }}>
                      {unit.orderMode === 'TAKEAWAY' ? 'Diambil' : 'Diantar'}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {!loading && activeTab === 'meja' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(9.375rem, 100%), 1fr))', gap: '10px' }}>
          {tables.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={editingLocked || !['AVAILABLE', 'OCCUPIED'].includes(t.status)}
              onClick={() => {
                setSelectedTableId(t.id);
                setActiveTab('kasir');
              }}
              style={{
                padding: '12px',
                borderRadius: '14px',
                border: '1px solid #e4e4e7',
                background: t.status === 'OCCUPIED' ? '#fef3c7' : '#fafaf9',
                textAlign: 'left',
                cursor: 'pointer',
              }}
            >
              <div style={{ fontSize: '14px', fontWeight: 700 }}>Meja {t.code}</div>
              <div style={{ fontSize: '11px', color: '#71717a' }}>{t.area || 'Utama'} {t.seats ? `· ${t.seats} kursi` : ''}</div>
              <div style={{ fontSize: '11px', fontWeight: 600, marginTop: '6px' }}>{t.status === 'OCCUPIED' ? 'Terisi' : 'Tersedia'}</div>
            </button>
          ))}
        </div>
      )}

      {!loading && activeTab === 'tagihan' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(15rem, 100%), 1fr))', gap: '12px' }}>
          {bills.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#71717a' }}>Tidak ada tagihan terbuka.</div>
          ) : (
            bills.map((bill) => (
              <div key={bill.id} style={{ padding: '14px', borderRadius: '14px', border: '1px solid #e4e4e7', background: '#fafaf9', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700 }}>{bill.customerName || 'Tamu'} · {bill.tableCode || 'Takeaway'}</div>
                <div style={{ fontSize: '12px', color: '#71717a' }}>Sisa: {formatIdr(bill.balanceIdr)} ({bill.lifecycle})</div>
                {bill.balanceIdr > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void payBillCash(bill)}
                    style={{ marginTop: '4px', padding: '6px 12px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}
                  >
                    Terima Tunai & Cetak Struk
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
