'use client';

import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DemoPaymentControls } from './demo-payment-controls';
import { Button, DialogModal } from './ui-primitives';
import { cafeConfig, hasStaffModules, isModuleEnabled, THEMES } from '../../src/config/cafe';
import { useCafeLanguage } from '../../lib/language';
import { localizeSampleMenu } from '../../src/catalog/sample-menu';
import { localizeSystemMessage } from '../../lib/system-messages';
import { createSnapshotRefreshGate } from '../../lib/snapshot-refresh-gate';

const CustomerApp = lazy(() => import('./customer-app').then((mod) => ({ default: mod.CustomerApp })));
const StaffApp = lazy(() => import('./staff-app').then((mod) => ({ default: mod.StaffApp })));

const FETCH_TIMEOUT_MS = 15_000;

const TIME_FORMATTERS: Record<'id' | 'en', Intl.DateTimeFormat> = {
  id: new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: cafeConfig.timezone }),
  en: new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', timeZone: cafeConfig.timezone }),
};

function snapshotFingerprint(data: any): string {
  if (!data || typeof data !== 'object') return '';
  if (typeof data.version === 'string' || typeof data.version === 'number') {
    return `v:${data.version}`;
  }
  try {
    const { serverTime: _ignored, ...stable } = data;
    return JSON.stringify(stable);
  } catch {
    return String(Date.now());
  }
}

export type WorkspaceView = 'pelanggan' | 'staf';
type CustomerContext = { tableId: string; principalId: string };

export function KafeWorkspace({ initialSnapshot, initialView = 'pelanggan', initialTableId, initialBillId, onViewChange, demoStaffId }: { initialSnapshot: any; initialView?: WorkspaceView; initialTableId?: string; initialBillId?: string; onViewChange?: (view: WorkspaceView) => void; demoStaffId?: string }) {
  const { language, t } = useCafeLanguage();
  const [snapshot, setSnapshot] = useState<any>(initialSnapshot);
  const customerSnapshot = useMemo(() => localizeSampleMenu(snapshot, language), [snapshot, language]);
  const [activeView, setActiveView] = useState<WorkspaceView>(isModuleEnabled('catalog') ? initialView : 'staf');
  const [busy, setBusy] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [paymentToolsOpen, setPaymentToolsOpen] = useState(false);
  const [lastUpdated, setLastUpdated] = useState('');
  const [customerTableId, setCustomerTableId] = useState(initialTableId || initialSnapshot?.tables?.[0]?.id || '');
  const context = useRef<CustomerContext>({ tableId: customerTableId, principalId: '' });
  const commandPending = useRef(false);
  const flushPeerRefresh = useRef<(() => void) | undefined>(undefined);
  const latestRequest = useRef(0);
  const lastSnapshotFingerprint = useRef(snapshotFingerprint(initialSnapshot));
  const staticCatalog = initialSnapshot?.runtime?.mode === 'catalog';

  useEffect(() => {
    if (!initialSnapshot?.runtime?.demo) return;
    const theme = new URLSearchParams(window.location.search).get('theme');
    if (theme && Object.hasOwn(THEMES, theme)) document.documentElement.dataset.theme = theme;
    return () => { document.documentElement.dataset.theme = cafeConfig.theme; };
  }, [initialSnapshot?.runtime?.demo]);

  const loadSnapshot = useCallback(async (view: WorkspaceView, silent = false) => {
    if (staticCatalog) return;
    const request = ++latestRequest.current;
    if (!silent) setBusy(true);
    const params = new URLSearchParams({ surface: view === 'staf' ? 'staff' : 'customer', table: context.current.tableId, principal: context.current.principalId });
    try {
      const response = await fetch(`/api/v1/snapshot?${params}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) throw new Error(localizeSystemMessage(json?.error?.message || t('Gagal memuat data.', 'Could not load data.'), language));
      if (request === latestRequest.current && json?.data) {
        const nextFingerprint = snapshotFingerprint(json.data);
        if (nextFingerprint !== lastSnapshotFingerprint.current) {
          lastSnapshotFingerprint.current = nextFingerprint;
          setSnapshot(json.data);
        }
        setConnectionError('');
        setLastUpdated(`${t('Diperbarui', 'Updated')} ${TIME_FORMATTERS[language === 'en' ? 'en' : 'id'].format(new Date())}`);
      }
    } catch (error) {
      if (request === latestRequest.current) {
        setConnectionError(error instanceof Error ? error.message : t('Koneksi terputus. Data terakhir tetap tersedia.', 'Connection lost. The latest data is still available.'));
      }
    } finally {
      if (!silent) setBusy(false);
    }
  }, [staticCatalog, language, t]);

  const refreshSnapshot = useCallback(async () => { await loadSnapshot(activeView); }, [activeView, loadSnapshot]);
  const onContextChange = useCallback((tableId: string, principalId: string) => {
    if (context.current.tableId === tableId && context.current.principalId === principalId) return;
    context.current = { tableId, principalId };
    setCustomerTableId(tableId);
    if (!commandPending.current) void loadSnapshot('pelanggan', true);
  }, [loadSnapshot]);

  useEffect(() => {
    if (staticCatalog) return;
    const timer = setInterval(() => {
      if (!document.hidden && !commandPending.current) void loadSnapshot(activeView, true);
    }, 8000);
    const onVisibility = () => {
      if (!document.hidden && !commandPending.current) void loadSnapshot(activeView, true);
    };
    const online = () => { void loadSnapshot(activeView, true); };
    const offline = () => setConnectionError(t('Koneksi terputus. Keranjang Anda tetap tersimpan.', 'Connection lost. Your cart is still saved.'));
    const gate = createSnapshotRefreshGate(() => commandPending.current, () => { void loadSnapshot(activeView, true); });
    const dataChanged = () => gate.changed();
    const flush = () => gate.flush();
    flushPeerRefresh.current = flush;
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('cafe:data-changed', dataChanged);
    document.addEventListener('visibilitychange', onVisibility);
    // A peer may have committed after the initial snapshot but before this listener mounted.
    dataChanged();
    return () => {
      if (flushPeerRefresh.current === flush) flushPeerRefresh.current = undefined;
      clearInterval(timer);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('cafe:data-changed', dataChanged);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activeView, loadSnapshot, staticCatalog, t]);

  const switchView = async (view: WorkspaceView) => {
    if ((view === 'staf' && !hasStaffModules()) || (view === 'pelanggan' && !isModuleEnabled('catalog'))) return;
    await loadSnapshot(view);
    setActiveView(view);
    onViewChange?.(view);
  };

  const executeCommand = async (command: string, payload: any) => {
    if (commandPending.current) throw new Error(t('Permintaan sebelumnya masih diproses.', 'The previous request is still being processed.'));
    commandPending.current = true;
    ++latestRequest.current; // An older poll must never overwrite a command response.
    setBusy(true);
    try {
      const response = await fetch('/api/v1/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        body: JSON.stringify({ command, payload, surface: activeView === 'staf' ? 'staff' : 'customer', tableId: context.current.tableId, principalId: context.current.principalId }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) throw new Error(localizeSystemMessage(json?.error?.message || t('Permintaan gagal diproses.', 'Request failed.'), language));
      if (json?.data?.snapshot) {
        lastSnapshotFingerprint.current = snapshotFingerprint(json.data.snapshot);
        setSnapshot(json.data.snapshot);
      }
      setConnectionError('');
      return json?.data;
    } catch (error) {
      // Command validation belongs to the form that initiated it. Network
      // health is reported by snapshot refresh, avoiding duplicate page banners.
      throw error;
    } finally {
      commandPending.current = false;
      flushPeerRefresh.current?.();
      setBusy(false);
    }
  };

  const localDemoNavigation = snapshot?.runtime?.demo && snapshot?.runtime?.mode !== 'browser-demo' && !demoStaffId;
  const venuePath = `${encodeURIComponent(cafeConfig.venue.tenantSlug)}/${encodeURIComponent(cafeConfig.venue.outletSlug)}`;
  const tableToken = snapshot?.tables?.find((table: any) => table.id === customerTableId)?.qrToken || snapshot?.tables?.[0]?.qrToken;
  const localeQuery = new URLSearchParams({ lang: language }).toString();
  const customerHref = `${tableToken ? `/t/${venuePath}/m/${encodeURIComponent(tableToken)}` : '/'}?${localeQuery}`;
  const staffHref = `/staff/${venuePath}?${localeQuery}`;

  return <div className="min-h-screen flex flex-col bg-[var(--background)] text-[var(--foreground)]">
    {localDemoNavigation && <nav className="cafe-local-demo-nav" aria-label={t('Tampilan kafe', 'Cafe views')}>
      {isModuleEnabled('catalog') && <a href={customerHref} aria-current={activeView === 'pelanggan' ? 'page' : undefined}>{t('Pelanggan', 'Customer')}</a>}
      {hasStaffModules() && <a href={staffHref} aria-current={activeView === 'staf' ? 'page' : undefined}>{t('Staf', 'Staff')}</a>}
      {activeView === 'staf' && isModuleEnabled('payments') && <Button variant="secondary" onClick={() => setPaymentToolsOpen(true)}>{t('Simulasi pembayaran', 'Payment simulation')}</Button>}
    </nav>}
    {localDemoNavigation && <DialogModal open={paymentToolsOpen} onClose={() => setPaymentToolsOpen(false)} title={t('Simulasi pembayaran', 'Payment simulation')}>

      <DemoPaymentControls snapshot={snapshot} busy={busy} onCommand={executeCommand} />
    </DialogModal>}
    {connectionError && <div className="connection-notice" role="status"><span>{connectionError}</span><button type="button" disabled={busy} className="font-semibold underline" onClick={refreshSnapshot}>{t('Coba lagi', 'Try again')}</button><button type="button" aria-label={t('Tutup pemberitahuan', 'Dismiss notification')} onClick={() => setConnectionError('')}>×</button></div>}
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center text-sm text-[var(--muted-foreground)]">{t('Memuat ruang kerja…', 'Loading workspace…')}</div>}>
      {activeView === 'pelanggan' && isModuleEnabled('catalog') ? <CustomerApp snapshot={customerSnapshot} initialTableId={initialTableId} initialBillId={initialBillId} onContextChange={onContextChange} onOpenStaffPortal={!snapshot?.runtime?.demo && hasStaffModules() ? () => { window.location.assign(staffHref); } : undefined} onCommand={executeCommand} busy={busy} onRefresh={refreshSnapshot} /> : <StaffApp snapshot={snapshot} activeStaff={demoStaffId} explorationManaged={Boolean(demoStaffId)} onCommand={executeCommand} onRefresh={refreshSnapshot} lastUpdated={lastUpdated} busy={busy} initialSignedIn={Boolean(demoStaffId)} onBackToCustomer={!snapshot?.runtime?.demo && isModuleEnabled('catalog') ? () => { void switchView('pelanggan'); } : undefined} />}
    </Suspense>
  </div>;
}

