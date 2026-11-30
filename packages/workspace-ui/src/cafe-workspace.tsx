import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createCafeApiClient,
  type CafeBillSummary,
  type CafeMenuItem,
  type CafeOrderUnit,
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
}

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

  const [activeTab, setActiveTab] = useState<'kasir' | 'dapur' | 'meja' | 'tagihan'>('kasir');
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
    setLoading(true);
    setApiError(null);
    try {
      const snap = await client.getStaffSnapshot();
      setResolvedOutletName(snap.outletName);
      setMenuItems(snap.menuItems);
      setTables(snap.tables);
      setOrderUnits(snap.orderUnits);
      setBills(snap.bills);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Gagal memuat snapshot Cafe');
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void fetchSnapshot();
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
      if (next <= 0) {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      }
      return { ...prev, [itemId]: next };
    });
  }

  async function submitRealPosOrder() {
    if (cartLines.length === 0) return;
    setSubmitting(true);
    setApiError(null);
    try {
      const mode = selectedTableId === 'TAKEAWAY' ? 'TAKEAWAY' : 'DINE_IN';
      const principalId = `pos_staff_${outletSlug}`;
      const quoteRes = await client.createQuote({
        principalId,
        mode,
        tableId: mode === 'DINE_IN' ? selectedTableId : undefined,
        items: cartLines.map((l) => ({
          menuItemId: l.item.id,
          variantId: l.item.defaultVariantId,
          modifierOptionIds: l.item.defaultModifierOptionIds,
          note: '',
          quantity: l.qty,
        })),
      });
      const quoteId = quoteRes.result.quoteId;
      if (!quoteId) throw new Error('Quote ID tidak dikembalikan oleh backend Cafe');

      const submitRes = await client.submitOrderRequest({
        quoteId,
        principalId,
        customerName: customerName.trim() || 'Tamu Kasir',
        mode,
        tableId: mode === 'DINE_IN' ? selectedTableId : undefined,
        presenceVerified: true,
        idempotencyKey: `pos_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
      const orderRequestId = submitRes.result.orderRequestId;
      if (orderRequestId) {
        await client.acceptOrderRequest({ orderRequestId });
      }

      if (onPrintReceipt) {
        await onPrintReceipt({
          title: `Struk ${resolvedOutletName}`,
          orderId: orderRequestId || quoteId,
          outletName: resolvedOutletName,
          lines: cartLines.map((l) => ({
            label: `${l.qty}x ${l.item.name}`,
            amountIdr: l.lineTotal,
          })),
          totalIdr: cartTotal,
        });
      }
      if (onNotify) {
        await onNotify({
          title: `Pesanan Baru (${mode})`,
          body: `${cartLines.length} menu · ${formatIdr(cartTotal)}`,
        });
      }
      setCart({});
      setCustomerName('');
      await fetchSnapshot();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Gagal mengirim pesanan');
    } finally {
      setSubmitting(false);
    }
  }

  async function transitionUnit(
    unitId: string,
    targetStatus: 'PREPARING' | 'READY' | 'DELIVERED' | 'PICKED_UP'
  ) {
    setApiError(null);
    try {
      await client.transitionOrderUnits({ unitIds: [unitId], targetStatus });
      await fetchSnapshot();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Gagal memperbarui status dapur');
    }
  }

  async function payBillCash(bill: CafeBillSummary) {
    setApiError(null);
    try {
      await client.recordBillPayment({
        billId: bill.id,
        amountIdr: bill.balanceIdr,
        method: 'CASH',
        idempotencyKey: `pay_${bill.id}_${Date.now()}`,
      });
      if (onPrintReceipt) {
        await onPrintReceipt({
          title: `Struk Lunas ${resolvedOutletName}`,
          orderId: bill.id,
          outletName: resolvedOutletName,
          lines: [{ label: `Pembayaran Tunai (${bill.customerName || 'Tamu'})`, amountIdr: bill.balanceIdr }],
          totalIdr: bill.balanceIdr,
        });
      }
      await fetchSnapshot();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Gagal mencatat pembayaran');
    }
  }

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
            {roleLabel}
          </span>
        </div>
      </header>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {(['kasir', 'dapur', 'meja', 'tagihan'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            style={{
              padding: '8px 14px',
              borderRadius: '999px',
              border: '1px solid #e4e4e7',
              background: activeTab === tab ? '#18181b' : '#ffffff',
              color: activeTab === tab ? '#ffffff' : '#18181b',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer',
              textTransform: 'capitalize',
            }}
          >
            {tab === 'kasir'
              ? `Kasir (${menuItems.length})`
              : tab === 'dapur'
                ? `Dapur (${orderUnits.length})`
                : tab === 'meja'
                  ? `Meja (${tables.length})`
                  : `Tagihan (${bills.length})`}
          </button>
        ))}
      </div>

      {apiError && (
        <div style={{ padding: '12px', borderRadius: '12px', background: '#fef2f2', border: '1px solid #fecaca', fontSize: '13px', color: '#991b1b' }}>
          {apiError}
        </div>
      )}

      {loading && <div style={{ fontSize: '13px', color: '#71717a' }}>Menyinkronkan data outlet...</div>}

      {!loading && activeTab === 'kasir' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(260px, 1fr)', gap: '16px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari menu..."
              style={{ padding: '8px 12px', borderRadius: '12px', border: '1px solid #e4e4e7', fontSize: '13px' }}
            />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' }}>
              {filteredMenu.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={!item.available}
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
              value={selectedTableId}
              onChange={(e) => setSelectedTableId(e.target.value)}
              style={{ padding: '8px', borderRadius: '10px', border: '1px solid #e4e4e7', background: '#ffffff', fontSize: '13px' }}
            >
              <option value="TAKEAWAY">Takeaway / Bawa Pulang</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  Meja {t.code} {t.area ? `(${t.area})` : ''}
                </option>
              ))}
            </select>
            <input
              type="text"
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
                      <button type="button" onClick={() => updateQty(item.id, -1)} style={{ padding: '2px 7px', borderRadius: '6px', border: '1px solid #d4d4d8', cursor: 'pointer' }}>-</button>
                      <button type="button" onClick={() => updateQty(item.id, 1)} style={{ padding: '2px 7px', borderRadius: '6px', border: '1px solid #d4d4d8', cursor: 'pointer' }}>+</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ borderTop: '1px dashed #d4d4d8', paddingTop: '10px', display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: '14px' }}>
              <span>Total</span>
              <span>{formatIdr(cartTotal)}</span>
            </div>
            <button
              type="button"
              disabled={submitting || cartLines.length === 0}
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
              {submitting ? 'Memproses...' : 'Buat Pesanan & Cetak Struk'}
            </button>
          </div>
        </div>
      )}

      {!loading && activeTab === 'dapur' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' }}>
          {orderUnits.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#71717a' }}>Belum ada antrean unit di dapur.</div>
          ) : (
            orderUnits.map((unit) => (
              <div key={unit.id} style={{ padding: '14px', borderRadius: '14px', border: '1px solid #e4e4e7', background: '#fafaf9', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700 }}>{unit.itemName}</div>
                <div style={{ fontSize: '12px', color: '#71717a' }}>Status: {unit.fulfillmentStatus}</div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {unit.fulfillmentStatus === 'QUEUED' && (
                    <button type="button" onClick={() => void transitionUnit(unit.id, 'PREPARING')} style={{ padding: '6px 10px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', cursor: 'pointer' }}>
                      Siapkan
                    </button>
                  )}
                  {unit.fulfillmentStatus === 'PREPARING' && (
                    <button type="button" onClick={() => void transitionUnit(unit.id, 'READY')} style={{ padding: '6px 10px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', cursor: 'pointer' }}>
                      Siap Saji
                    </button>
                  )}
                  {unit.fulfillmentStatus === 'READY' && (
                    <button type="button" onClick={() => void transitionUnit(unit.id, 'DELIVERED')} style={{ padding: '6px 10px', borderRadius: '999px', border: '1px solid #18181b', background: '#fff', color: '#18181b', fontSize: '12px', cursor: 'pointer' }}>
                      Diantar
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {!loading && activeTab === 'meja' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' }}>
          {tables.map((t) => (
            <button
              key={t.id}
              type="button"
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '12px' }}>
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
