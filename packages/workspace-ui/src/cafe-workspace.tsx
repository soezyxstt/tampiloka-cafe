import { useEffect, useState } from 'react';

export interface CafeWorkspaceProps {
  organizationName: string;
  outletSlug: string;
  outletName: string;
  apiBaseUrl: string;
  accessToken?: string | null;
  roleLabel?: string;
  onPrintReceipt?: (payload: { title: string; summary: string }) => Promise<void> | void;
  onNotify?: (payload: { title: string; body: string }) => Promise<void> | void;
}

interface CafeSnapshotSummary {
  outletName: string;
  openOrdersCount: number;
  activeTablesCount: number;
  menuItemsCount: number;
}

/**
 * Framework-agnostic Cafe Workspace module (`@tampiloka/cafe-workspace`).
 * Zero `next/*` coupling — embeddable identically in Web portals and `tampiloka-app` (Capacitor / Tauri).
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
  const [activeView, setActiveView] = useState<'kasir' | 'dapur' | 'meja'>('kasir');
  const [summary, setSummary] = useState<CafeSnapshotSummary | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setStatus('loading');
      setErrorMessage(null);
      try {
        const headers: Record<string, string> = {};
        if (accessToken) headers.authorization = `Bearer ${accessToken}`;
        const url = `${apiBaseUrl.replace(/\/$/, '')}/api/snapshot?surface=staff&outlet=${encodeURIComponent(outletSlug)}`;
        const res = await fetch(url, { headers });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          data?: {
            outlet?: { name?: string };
            orders?: unknown[];
            tables?: unknown[];
            menuItems?: unknown[];
          };
        };
        if (cancelled) return;
        setSummary({
          outletName: json.data?.outlet?.name || outletName,
          openOrdersCount: Array.isArray(json.data?.orders) ? json.data.orders.length : 0,
          activeTablesCount: Array.isArray(json.data?.tables) ? json.data.tables.length : 0,
          menuItemsCount: Array.isArray(json.data?.menuItems) ? json.data.menuItems.length : 0,
        });
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setStatus('error');
        setErrorMessage(err instanceof Error ? err.message : 'Gagal terhubung ke API Cafe');
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, outletSlug, outletName, accessToken]);

  return (
    <section
      data-tampiloka-module="cafe-workspace"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '20px',
        borderRadius: '16px',
        border: '1px solid #e4e4e7',
        background: '#ffffff',
      }}
    >
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
        <div>
          <div style={{ fontSize: '12px', color: '#71717a' }}>{organizationName} · Cafe POS</div>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#18181b' }}>
            {summary?.outletName ?? outletName}
          </h2>
        </div>
        <span
          style={{
            fontSize: '12px',
            fontWeight: 600,
            padding: '4px 10px',
            borderRadius: '999px',
            background: '#f4f4f5',
            color: '#27272a',
          }}
        >
          {roleLabel}
        </span>
      </header>

      <div style={{ display: 'flex', gap: '8px' }}>
        {(['kasir', 'dapur', 'meja'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveView(tab)}
            style={{
              padding: '8px 14px',
              borderRadius: '999px',
              border: '1px solid #e4e4e7',
              background: activeView === tab ? '#18181b' : '#ffffff',
              color: activeView === tab ? '#ffffff' : '#18181b',
              fontSize: '13px',
              fontWeight: 600,
              cursor: 'pointer',
              textTransform: 'capitalize',
            }}
          >
            {tab}
          </button>
        ))}
      </div>

      {status === 'loading' && (
        <div style={{ fontSize: '13px', color: '#71717a' }}>Menyinkronkan data outlet...</div>
      )}

      {status === 'error' && (
        <div
          style={{
            padding: '12px',
            borderRadius: '12px',
            background: '#fefce8',
            border: '1px solid #fde047',
            fontSize: '13px',
            color: '#854d0e',
          }}
        >
          Mode offline / API belum aktif ({errorMessage}). Endpoint: <code>{apiBaseUrl}</code>
        </div>
      )}

      {summary && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '12px' }}>
          <div style={{ padding: '12px', borderRadius: '12px', background: '#fafaf9', border: '1px solid #e4e4e7' }}>
            <div style={{ fontSize: '11px', color: '#71717a' }}>Pesanan</div>
            <div style={{ fontSize: '20px', fontWeight: 700 }}>{summary.openOrdersCount}</div>
          </div>
          <div style={{ padding: '12px', borderRadius: '12px', background: '#fafaf9', border: '1px solid #e4e4e7' }}>
            <div style={{ fontSize: '11px', color: '#71717a' }}>Meja</div>
            <div style={{ fontSize: '20px', fontWeight: 700 }}>{summary.activeTablesCount}</div>
          </div>
          <div style={{ padding: '12px', borderRadius: '12px', background: '#fafaf9', border: '1px solid #e4e4e7' }}>
            <div style={{ fontSize: '11px', color: '#71717a' }}>Menu</div>
            <div style={{ fontSize: '20px', fontWeight: 700 }}>{summary.menuItemsCount}</div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {onPrintReceipt && (
          <button
            type="button"
            onClick={() =>
              void onPrintReceipt({
                title: `Tes Struk ${outletName}`,
                summary: `${organizationName} — ${outletName} (${activeView})`,
              })
            }
            style={{
              padding: '8px 14px',
              borderRadius: '999px',
              border: '1px solid #18181b',
              background: '#ffffff',
              color: '#18181b',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Tes Cetak Struk (Native Bridge)
          </button>
        )}
        {onNotify && (
          <button
            type="button"
            onClick={() =>
              void onNotify({
                title: `${organizationName} (${outletName})`,
                body: `Notifikasi uji dari modul ${activeView}.`,
              })
            }
            style={{
              padding: '8px 14px',
              borderRadius: '999px',
              border: '1px solid #e4e4e7',
              background: '#f4f4f5',
              color: '#18181b',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Tes Notifikasi
          </button>
        )}
      </div>
    </section>
  );
}
