import { useCallback, useEffect, useMemo, useState } from 'react';

export interface CafeMenuItem {
  id: string;
  name: string;
  category?: string;
  priceIdr: number;
  available?: boolean;
}

export interface CafeTable {
  id: string;
  code: string;
  area?: string;
  seats?: number;
  status?: 'AVAILABLE' | 'OCCUPIED' | string;
}

export interface CafeOrder {
  id: string;
  tableCode?: string;
  customerName?: string;
  status: 'NEW' | 'PREPARING' | 'READY' | 'SERVED' | string;
  totalIdr: number;
  items: Array<{ name: string; quantity: number; priceIdr: number }>;
  createdAt?: string;
}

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
  apiBaseUrl: string;
  accessToken?: string | null;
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
 * Full-featured, framework-agnostic Cafe POS / KDS / Table Workspace (`@tampiloka/cafe-workspace`).
 * Zero `next/*` dependencies — runs identically on Web (`app.tampiloka.site`) and Native (`tampiloka-app`).
 */
export function CafeWorkspace({
  organizationName,
  outletSlug,
  outletName,
  apiBaseUrl,
  accessToken,
  roleLabel = 'Kasir',
  onPrintReceipt,
  onNotify,
}: CafeWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<'kasir' | 'dapur' | 'meja'>('kasir');
  const [menuItems, setMenuItems] = useState<CafeMenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [orders, setOrders] = useState<CafeOrder[]>([]);
  const [resolvedOutletName, setResolvedOutletName] = useState(outletName);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);

  // POS cart state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTableCode, setSelectedTableCode] = useState<string>('TAKEAWAY');
  const [customerName, setCustomerName] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);

  const authHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (accessToken) h.authorization = `Bearer ${accessToken}`;
    return h;
  }, [accessToken]);

  const fetchSnapshot = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const url = `${apiBaseUrl.replace(/\/$/, '')}/api/snapshot?surface=staff&outlet=${encodeURIComponent(outletSlug)}`;
      const res = await fetch(url, { headers: authHeaders() });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(errBody?.error?.message || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        data?: {
          outlet?: { name?: string };
          menuItems?: Array<{ id: string; name: string; categoryName?: string; priceIdr?: number; available?: boolean }>;
          tables?: Array<{ id: string; code?: string; name?: string; area?: string; seats?: number; status?: string }>;
          orders?: Array<{
            id: string;
            tableCode?: string;
            customerName?: string;
            status?: string;
            totalIdr?: number;
            items?: Array<{ name?: string; itemName?: string; quantity?: number; priceIdr?: number }>;
            createdAt?: string;
          }>;
        };
      };
      if (json.data?.outlet?.name) setResolvedOutletName(json.data.outlet.name);
      setMenuItems(
        (json.data?.menuItems ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          category: m.categoryName ?? 'Menu',
          priceIdr: Number(m.priceIdr ?? 0),
          available: m.available !== false,
        }))
      );
      setTables(
        (json.data?.tables ?? []).map((t) => ({
          id: t.id,
          code: t.code || t.name || t.id,
          area: t.area,
          seats: t.seats,
          status: t.status ?? 'AVAILABLE',
        }))
      );
      setOrders(
        (json.data?.orders ?? []).map((o) => ({
          id: o.id,
          tableCode: o.tableCode,
          customerName: o.customerName,
          status: o.status ?? 'NEW',
          totalIdr: Number(o.totalIdr ?? 0),
          items: (o.items ?? []).map((i) => ({
            name: i.name || i.itemName || 'Item',
            quantity: Number(i.quantity ?? 1),
            priceIdr: Number(i.priceIdr ?? 0),
          })),
          createdAt: o.createdAt,
        }))
      );
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Gagal memuat snapshot Cafe');
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, outletSlug, authHeaders]);

  useEffect(() => {
    void fetchSnapshot();
  }, [fetchSnapshot]);

  const filteredMenu = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return menuItems;
    return menuItems.filter(
      (m) => m.name.toLowerCase().includes(q) || (m.category ?? '').toLowerCase().includes(q)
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

  async function submitPosOrder() {
    if (cartLines.length === 0) return;
    setSubmitting(true);
    setApiError(null);
    try {
      const res = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/snapshot`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          surface: 'staff',
          command: 'POS_CREATE_ORDER',
          payload: {
            outletId: outletSlug,
            tableCode: selectedTableCode,
            customerName: customerName.trim() || 'Tamu Kasir',
            items: cartLines.map((l) => ({
              menuItemId: l.item.id,
              quantity: l.qty,
            })),
          },
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message || `Gagal membuat pesanan (HTTP ${res.status})`);
      }
      const orderId = `POS-${Date.now().toString(36).toUpperCase()}`;
      if (onPrintReceipt) {
        await onPrintReceipt({
          title: `Struk ${resolvedOutletName}`,
          orderId,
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
          title: `Pesanan Baru (${selectedTableCode})`,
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

  async function advanceOrderStatus(orderId: string, nextStatus: string) {
    setApiError(null);
    try {
      const res = await fetch(`${apiBaseUrl.replace(/\/$/, '')}/api/snapshot`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          surface: 'staff',
          command: 'KITCHEN_UPDATE_ORDER_STATUS',
          payload: { outletId: outletSlug, orderId, status: nextStatus },
        }),
      });
      if (!res.ok) {
        throw new Error(`Gagal memperbarui status dapur (HTTP ${res.status})`);
      }
      await fetchSnapshot();
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Gagal memperbarui status');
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

      <div style={{ display: 'flex', gap: '8px' }}>
        {(['kasir', 'dapur', 'meja'] as const).map((tab) => (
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
            {tab === 'kasir' ? `Kasir (${menuItems.length})` : tab === 'dapur' ? `Dapur (${orders.length})` : `Meja (${tables.length})`}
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
              value={selectedTableCode}
              onChange={(e) => setSelectedTableCode(e.target.value)}
              style={{ padding: '8px', borderRadius: '10px', border: '1px solid #e4e4e7', background: '#ffffff', fontSize: '13px' }}
            >
              <option value="TAKEAWAY">Takeaway / Bawa Pulang</option>
              {tables.map((t) => (
                <option key={t.id} value={t.code}>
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
                    <span>
                      {qty}× {item.name}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>{formatIdr(lineTotal)}</span>
                      <button type="button" onClick={() => updateQty(item.id, -1)} style={{ padding: '2px 7px', borderRadius: '6px', border: '1px solid #d4d4d8', cursor: 'pointer' }}>
                        -
                      </button>
                      <button type="button" onClick={() => updateQty(item.id, 1)} style={{ padding: '2px 7px', borderRadius: '6px', border: '1px solid #d4d4d8', cursor: 'pointer' }}>
                        +
                      </button>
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
              onClick={() => void submitPosOrder()}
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '12px' }}>
          {orders.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#71717a' }}>Belum ada antrean pesanan di dapur.</div>
          ) : (
            orders.map((order) => (
              <div key={order.id} style={{ padding: '14px', borderRadius: '14px', border: '1px solid #e4e4e7', background: '#fafaf9', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: 700 }}>
                  <span>{order.tableCode || 'Takeaway'} · {order.customerName || 'Tamu'}</span>
                  <span>{order.status}</span>
                </div>
                <ul style={{ margin: 0, paddingLeft: '16px', fontSize: '12px' }}>
                  {order.items.map((i, idx) => (
                    <li key={idx}>
                      {i.quantity}× {i.name}
                    </li>
                  ))}
                </ul>
                <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                  {order.status === 'NEW' && (
                    <button type="button" onClick={() => void advanceOrderStatus(order.id, 'PREPARING')} style={{ padding: '6px 10px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', cursor: 'pointer' }}>
                      Mulai Siapkan
                    </button>
                  )}
                  {order.status === 'PREPARING' && (
                    <button type="button" onClick={() => void advanceOrderStatus(order.id, 'READY')} style={{ padding: '6px 10px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', cursor: 'pointer' }}>
                      Siap Saji
                    </button>
                  )}
                  {order.status === 'READY' && (
                    <button type="button" onClick={() => void advanceOrderStatus(order.id, 'SERVED')} style={{ padding: '6px 10px', borderRadius: '999px', border: '1px solid #18181b', background: '#fff', color: '#18181b', fontSize: '12px', cursor: 'pointer' }}>
                      Tandai Selesai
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
                setSelectedTableCode(t.code);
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
    </section>
  );
}
