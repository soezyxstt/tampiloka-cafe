import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CafeCommandError,
  createCafeApiClient,
  type CafeBillSummary,
  type CafeCashShift,
  type CafeDailySummary,
  type CafeMenuItem,
  type CafeOrderUnit,
  type CafeOrderRequest,
  type CafeServiceRequest,
  type CafeSnapshotData,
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

const IDR_FORMATTER = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0,
});

function formatIdr(amount: number): string {
  return IDR_FORMATTER.format(amount);
}

/** Parse staff-typed Rupiah input ("100000" / "100.000") into a safe integer, or null when invalid. */
function parseRupiahInput(value: string): number | null {
  const digits = value.replace(/[^\d]/g, '');
  if (!digits) return null;
  const parsed = Number(digits);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Single source of truth for Cafe POS / Kitchen (KDS) / Tables / Billing (`@tampiloka/cafe-workspace`).
 * Consumed by both Web (`app.tampiloka.site`) and Native (`tampiloka-app`).
 * Uses ONLY the real Cafe backend contracts (`CREATE_QUOTE`, `SUBMIT_ORDER_REQUEST`, `ACCEPT_ORDER_REQUEST`, `REJECT_ORDER_REQUEST`, `TRANSITION_UNITS`, `RECORD_PAYMENT`, `CASH_SHIFT_ACTION`, `CANCEL_UNIT_OR_REFUND`, `SETTINGS_PROMO_FEEDBACK_ACTION`).
 * Role gating here only mirrors the server matrix in `command-rbac.ts`; the server remains authoritative.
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
  // Mirrors of the server-side command RBAC matrix (`command-rbac.ts`); the server
  // re-checks every command, so these gates only hide controls that would fail.
  const actorRole = roleLabel.trim().toLowerCase();
  const canCashShift = ['owner', 'admin', 'manager', 'cashier'].includes(actorRole);
  const canOutletControl = ['owner', 'admin', 'manager'].includes(actorRole);
  const canRejectRequest = ['owner', 'admin', 'manager', 'cashier'].includes(actorRole);
  const canCancelUnit = ['owner', 'admin', 'manager'].includes(actorRole);
  const receivedSnapshot = useRef(false);
  const actionInFlight = useRef(false);
  const snapshotSeq = useRef(0);
  const pollAbort = useRef<AbortController | null>(null);
  const pendingOrder = useRef<Parameters<typeof client.submitOrderRequest>[0] | null>(null);
  const paymentKeys = useRef(new Map<string, { key: string; amount: number }>());
  const outletIdentity = `${apiBaseUrl}|${outletSlug}|${coreOutletId ?? ''}|${serviceInstanceId ?? ''}`;
  const prevOutletIdentity = useRef(outletIdentity);
  const prevOpenShiftId = useRef<string | null | undefined>(undefined);
  const [menuItems, setMenuItems] = useState<CafeMenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [orderUnits, setOrderUnits] = useState<CafeOrderUnit[]>([]);
  const [bills, setBills] = useState<CafeBillSummary[]>([]);
  const [resolvedOutletName, setResolvedOutletName] = useState(outletName);
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [cashShifts, setCashShifts] = useState<CafeCashShift[]>([]);
  const [openShift, setOpenShift] = useState<CafeCashShift | null>(null);
  const [acceptingOrders, setAcceptingOrders] = useState(true);
  const [cashVarianceThresholdIdr, setCashVarianceThresholdIdr] = useState(20000);
  const [dailySummary, setDailySummary] = useState<CafeDailySummary | null>(null);
  const [openingFloatInput, setOpeningFloatInput] = useState('0');
  const [countedCashInput, setCountedCashInput] = useState('');
  const [closeShiftReason, setCloseShiftReason] = useState('');
  const [closeShiftApprover, setCloseShiftApprover] = useState('');
  const [rejectingRequestId, setRejectingRequestId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [cancellingUnitId, setCancellingUnitId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTableId, setSelectedTableId] = useState<string>('TAKEAWAY');
  const [customerName, setCustomerName] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);

  const applySnapshot = useCallback((snap: CafeSnapshotData) => {
    setResolvedOutletName(snap.outletName);
    setMenuItems(snap.menuItems);
    setTables(snap.tables);
    setOrderUnits(snap.orderUnits);
    setBills(snap.bills);
    setCashShifts(snap.cashShifts);
    setOpenShift(snap.openShift);
    setAcceptingOrders(snap.acceptingOrders);
    setCashVarianceThresholdIdr(snap.cashVarianceApprovalThresholdIdr);
    setDailySummary(snap.dailySummary);
    setOrderRequests(snap.orderRequests.filter(order => order.state === 'REQUESTED'));
    setServiceRequests(snap.serviceRequests.filter(request => ['OPEN', 'ACKNOWLEDGED'].includes(request.state)));
    receivedSnapshot.current = true;
    setRefreshNeeded(false);
    setApiError(null);
  }, []);

  useEffect(() => {
    if (prevOutletIdentity.current === outletIdentity) return;
    prevOutletIdentity.current = outletIdentity;
    prevOpenShiftId.current = undefined;
    pollAbort.current?.abort();
    snapshotSeq.current += 1;
    receivedSnapshot.current = false;
    pendingOrder.current = null;
    paymentKeys.current.clear();
    setCart({});
    setCustomerName('');
    setSelectedTableId('TAKEAWAY');
    setSearchQuery('');
    setOpeningFloatInput('0');
    setCountedCashInput('');
    setCloseShiftReason('');
    setCloseShiftApprover('');
    setRejectingRequestId(null);
    setRejectReason('');
    setCancellingUnitId(null);
    setCancelReason('');
    setNotice(null);
    setApiError(null);
    setRefreshNeeded(false);
    setResolvedOutletName(outletName);
  }, [outletIdentity, outletName]);

  const currentOpenShiftId = openShift?.id ?? null;
  useEffect(() => {
    if (prevOpenShiftId.current === undefined) {
      prevOpenShiftId.current = currentOpenShiftId;
      return;
    }
    if (prevOpenShiftId.current !== currentOpenShiftId) {
      prevOpenShiftId.current = currentOpenShiftId;
      setCountedCashInput('');
      setCloseShiftReason('');
      setCloseShiftApprover('');
      setOpeningFloatInput('0');
    }
  }, [currentOpenShiftId]);

  const fetchSnapshot = useCallback(async () => {
    if (!receivedSnapshot.current) setLoading(true);
    pollAbort.current?.abort();
    const controller = new AbortController();
    pollAbort.current = controller;
    const seq = ++snapshotSeq.current;
    try {
      const snap = await client.getStaffSnapshot({ signal: controller.signal });
      if (seq !== snapshotSeq.current) return;
      applySnapshot(snap);
    } catch (err) {
      if (controller.signal.aborted && seq !== snapshotSeq.current) return;
      if (seq !== snapshotSeq.current) return;
      setRefreshNeeded(true);
      setApiError(err instanceof Error ? err.message : 'Gagal memuat data Cafe');
    } finally {
      if (pollAbort.current === controller) {
        pollAbort.current = null;
      }
      if (seq === snapshotSeq.current) {
        setLoading(false);
      }
    }
  }, [applySnapshot, client]);

  useEffect(() => {
    void fetchSnapshot();
    const timer = window.setInterval(() => {
      if (!document.hidden && document.visibilityState === 'visible' && !actionInFlight.current) {
        void fetchSnapshot();
      }
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      pollAbort.current?.abort();
    };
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

  async function runAction(action: () => Promise<Record<string, unknown> | void>) {
    if (actionInFlight.current) return;
    if (refreshNeeded) {
      setApiError('Koneksi terputus — muat ulang data outlet sebelum melanjutkan tindakan.');
      return;
    }
    actionInFlight.current = true;
    pollAbort.current?.abort();
    setSubmitting(true);
    setApiError(null);
    setNotice(null);
    try {
      const returnedSnapshot = await action();
      if (returnedSnapshot && typeof returnedSnapshot === 'object' && !Array.isArray(returnedSnapshot)) {
        snapshotSeq.current += 1;
        applySnapshot(client.parseSnapshot(returnedSnapshot));
      } else {
        await fetchSnapshot();
      }
      onActionConfirmed?.();
    } catch (error) {
      setApiError(error instanceof Error ? error.message : 'Operasi belum dapat dikonfirmasi.');
    } finally {
      actionInFlight.current = false;
      setSubmitting(false);
    }
  }

  function printConfirmedAsync(payload: CafeReceiptPayload, message: string) {
    setNotice(message);
    if (!onPrintReceipt) return;
    void Promise.resolve()
      .then(() => onPrintReceipt(payload))
      .catch(() => {
        setNotice(message + ' Struk belum bisa dicetak.');
      });
  }

  async function submitRealPosOrder() {
    if (cartLines.length === 0 && !pendingOrder.current) return;
    let receiptToPrint: CafeReceiptPayload | null = null;
    const linesSnapshot = cartLines.map(({ item, qty, lineTotal }) => ({
      label: `${qty}x ${item.name}`,
      amountIdr: lineTotal,
    }));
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
        if (
          error instanceof CafeCommandError &&
          error.status === 409 &&
          (error.code === 'QUOTE_EXPIRED' || error.code === 'QUOTE_CHANGED')
        ) {
          pendingOrder.current = null;
        }
        throw error;
      });
      if (!submitted.result.orderRequestId) throw new Error('Pengiriman pesanan belum dapat dikonfirmasi.');
      const accepted = await client.acceptOrderRequest({ orderRequestId: submitted.result.orderRequestId }).catch(error => {
        if (
          error instanceof CafeCommandError &&
          (error.code === 'REQUEST_EXPIRED' ||
            (error.status === 409 && (error.code === 'QUOTE_EXPIRED' || error.code === 'QUOTE_CHANGED')))
        ) {
          pendingOrder.current = null;
        }
        throw error;
      });
      if (accepted.result.state !== 'ACCEPTED' || !accepted.result.orderId) {
        throw new Error('Penerimaan pesanan belum dapat dikonfirmasi.');
      }
      pendingOrder.current = null;
      setCart({});
      setCustomerName('');
      setNotice('Pesanan diterima.');
      if (typeof accepted.result.totalIdr === 'number') {
        receiptToPrint = {
          title: `Struk ${resolvedOutletName}`,
          orderId: accepted.result.orderId,
          outletName: resolvedOutletName,
          lines: linesSnapshot,
          totalIdr: accepted.result.totalIdr,
        };
      }
      if (onNotify) void Promise.resolve(onNotify({
        title: 'Pesanan diterima', body: resolvedOutletName,
      })).catch(() => undefined);
      return accepted.snapshot;
    });
    if (receiptToPrint) {
      printConfirmedAsync(receiptToPrint, 'Pesanan diterima.');
    }
  }

  async function transitionUnit(unitId: string, targetStatus: 'PREPARING' | 'READY' | 'DELIVERED' | 'PICKED_UP') {
    await runAction(async () => {
      const { snapshot } = await client.transitionOrderUnits({ unitIds: [unitId], targetStatus });
      return snapshot;
    });
  }

  async function payBillCash(bill: CafeBillSummary) {
    let receiptToPrint: CafeReceiptPayload | null = null;
    await runAction(async () => {
      const payment = paymentKeys.current.get(bill.id) ?? { key: crypto.randomUUID(), amount: bill.balanceIdr };
      paymentKeys.current.set(bill.id, payment);
      const { result, snapshot } = await client.recordBillPayment({
        billId: bill.id, amountIdr: payment.amount, method: 'CASH', idempotencyKey: payment.key,
      });
      paymentKeys.current.delete(bill.id);
      if (result.receiptId) {
        receiptToPrint = {
          title: `Struk ${resolvedOutletName}`,
          orderId: bill.id,
          outletName: resolvedOutletName,
          lines: [{ label: 'Pembayaran tunai', amountIdr: payment.amount }],
          totalIdr: payment.amount,
        };
        setNotice('Pembayaran tercatat.');
      }
      return snapshot;
    });
    if (receiptToPrint) {
      printConfirmedAsync(receiptToPrint, 'Pembayaran tercatat.');
    }
  }

  async function openCashShift() {
    const amountIdr = parseRupiahInput(openingFloatInput || '0');
    if (amountIdr === null) {
      setApiError('Modal kas awal harus berupa Rupiah bulat dan tidak negatif.');
      return;
    }
    await runAction(async () => {
      const { snapshot } = await client.openCashShift({ amountIdr });
      setNotice('Shift kasir dibuka.');
      setOpeningFloatInput('0');
      return snapshot;
    });
  }

  const countedCashIdr = countedCashInput.trim() ? parseRupiahInput(countedCashInput) : null;
  const closeVarianceIdr = openShift && countedCashIdr !== null ? countedCashIdr - openShift.expectedCashIdr : null;
  const needsCloseApprover = closeVarianceIdr !== null && Math.abs(closeVarianceIdr) > cashVarianceThresholdIdr;

  async function closeCashShift() {
    if (!openShift || countedCashIdr === null) {
      setApiError('Masukkan nominal uang tunai fisik yang dihitung.');
      return;
    }
    if (closeVarianceIdr !== null && closeVarianceIdr !== 0 && !closeShiftReason.trim()) {
      setApiError('Selisih kas wajib disertai alasan penutupan shift.');
      return;
    }
    const approverName = closeShiftApprover.trim() || undefined;
    if (needsCloseApprover && !approverName) {
      setApiError(`Selisih kas melebihi ${formatIdr(cashVarianceThresholdIdr)} dan wajib diisi nama penyelia yang menyetujui.`);
      return;
    }
    const shiftId = openShift.id;
    const reason = closeShiftReason.trim() || undefined;
    await runAction(async () => {
      const { snapshot } = await client.closeCashShift({ shiftId, countedCashIdr, reason, approverName });
      setNotice('Shift kasir ditutup.');
      setCountedCashInput('');
      setCloseShiftReason('');
      setCloseShiftApprover('');
      return snapshot;
    });
  }

  async function toggleOutletOrders() {
    const next = !acceptingOrders;
    await runAction(async () => {
      const { snapshot } = await client.setOutletAcceptingOrders(next);
      setNotice(next ? 'Outlet menerima pesanan baru.' : 'Outlet tidak menerima pesanan baru.');
      return snapshot;
    });
  }

  async function rejectRequest(order: CafeOrderRequest) {
    const reason = rejectReason.trim() || undefined;
    await runAction(async () => {
      const { snapshot } = await client.rejectOrderRequest({ orderRequestId: order.id, reason });
      setNotice('Pesanan ditolak.');
      setRejectingRequestId(null);
      setRejectReason('');
      return snapshot;
    });
  }

  async function cancelUnit(unit: CafeOrderUnit) {
    const reason = cancelReason.trim();
    if (!reason) {
      setApiError('Alasan pembatalan item wajib diisi.');
      return;
    }
    await runAction(async () => {
      const { snapshot } = await client.cancelOrderUnit({ unitId: unit.id, reason, restockChoice: 'RESTOCK', issueRefundNow: false });
      setNotice('Item dibatalkan. Nilai item dikreditkan ke tagihan terkait.');
      setCancellingUnitId(null);
      setCancelReason('');
      return snapshot;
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

  const lastShift = cashShifts[0];
  const summary = dailySummary ?? {
    paidBillsCount: 0, totalRevenueIdr: 0, cashRevenueIdr: 0, nonCashRevenueIdr: 0,
    openBillsCount: 0, openBillsBalanceIdr: 0, activeKitchenUnits: 0,
  };

  function renderShiftPanel() {
    const inputStyle = {
      padding: '8px 10px', borderRadius: '10px', border: '1px solid #e4e4e7',
      background: '#ffffff', fontSize: '13px', minWidth: 0,
    } as const;
    const stat = (label: string, value: string) => (
      <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13px' }}>
        <span style={{ color: '#71717a' }}>{label}</span>
        <strong>{value}</strong>
      </div>
    );
    return (
      <section
        aria-label="Shift kasir dan rekap harian"
        style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: '14px', borderRadius: '16px', border: '1px solid #e4e4e7', background: '#fafaf9' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '14px' }}>Shift Kasir</strong>
          <span style={{
            fontSize: '12px', fontWeight: 700, padding: '4px 10px', borderRadius: '999px',
            background: openShift ? '#dcfce7' : '#fee2e2', color: openShift ? '#166534' : '#991b1b',
          }}>
            {openShift ? 'Shift Terbuka' : 'Shift Belum Dibuka'}
          </span>
        </div>

        {!openShift && (
          <div role="alert" style={{ padding: '10px 12px', borderRadius: '12px', background: '#fef3c7', color: '#92400e', fontSize: '13px' }}>
            Shift Belum Dibuka — pembayaran tunai tidak dapat diterima sebelum shift kasir dibuka.
            {canCashShift ? ' Buka shift di bawah ini untuk mulai menerima pembayaran tunai.' : ' Minta kasir membuka shift terlebih dahulu.'}
          </div>
        )}

        {openShift ? (
          <>
            <div style={{ display: 'grid', gap: '6px' }}>
              {stat('Modal kas awal', formatIdr(openShift.openingFloatIdr))}
              {stat('Penerimaan tunai shift ini', formatIdr(openShift.cashReceiptsIdr))}
              {stat('Kas diharapkan', formatIdr(openShift.expectedCashIdr))}
              {openShift.operatorName ? stat('Dibuka oleh', openShift.operatorName) : null}
            </div>
            {canCashShift ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderTop: '1px dashed #d4d4d8', paddingTop: '10px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px', fontWeight: 600 }}>
                  Uang tunai terhitung (Rp)
                  <input
                    type="text" inputMode="numeric" aria-label="Uang tunai terhitung saat tutup shift"
                    placeholder={String(openShift.expectedCashIdr)}
                    value={countedCashInput}
                    onChange={(e) => setCountedCashInput(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                {closeVarianceIdr !== null && (
                  <div role="status" style={{ fontSize: '13px', color: closeVarianceIdr === 0 ? '#166534' : '#991b1b' }}>
                    Selisih dari kas diharapkan: {formatIdr(closeVarianceIdr)}
                    {closeVarianceIdr === 0 ? ' (sesuai perhitungan)' : ' — alasan wajib diisi.'}
                  </div>
                )}
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px', fontWeight: 600 }}>
                  Alasan selisih / catatan tutup shift
                  <input
                    type="text" aria-label="Alasan selisih tutup shift" maxLength={240}
                    value={closeShiftReason}
                    onChange={(e) => setCloseShiftReason(e.target.value)}
                    placeholder="Wajib bila ada selisih kas"
                    style={inputStyle}
                  />
                </label>
                {needsCloseApprover && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px', fontWeight: 600 }}>
                    Nama penyelia persetujuan selisih (wajib untuk selisih &gt; {formatIdr(cashVarianceThresholdIdr)})
                    <input
                      type="text" aria-label="Nama penyelia persetujuan selisih kas" maxLength={120}
                      value={closeShiftApprover}
                      onChange={(e) => setCloseShiftApprover(e.target.value)}
                      placeholder="Masukkan nama penyelia lain"
                      style={inputStyle}
                    />
                  </label>
                )}
                <button
                  type="button" disabled={busy} onClick={() => void closeCashShift()}
                  className="cafe-secondary-action"
                  style={{ alignSelf: 'flex-start' }}
                >
                  Tutup Shift Kasir
                </button>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: '13px', color: '#71717a' }}>Penutupan shift dilakukan oleh kasir yang bertugas.</p>
            )}
          </>
        ) : (
          <>
            {!openShift && lastShift?.state === 'CLOSED' && (
              <div style={{ fontSize: '13px', color: '#71717a' }}>
                Shift terakhir ditutup
                {lastShift.countedCashIdr != null ? ` · terhitung ${formatIdr(lastShift.countedCashIdr)}` : ''}
                {lastShift.varianceIdr !== null && lastShift.varianceIdr !== undefined ? ` · selisih ${formatIdr(lastShift.varianceIdr)}` : ''}
              </div>
            )}
            {canCashShift ? (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'end' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px', fontWeight: 600 }}>
                  Modal kas awal (Rp)
                  <input
                    type="text" inputMode="numeric" aria-label="Modal kas awal shift"
                    value={openingFloatInput}
                    onChange={(e) => setOpeningFloatInput(e.target.value)}
                    style={inputStyle}
                  />
                </label>
                <button
                  type="button" disabled={busy} onClick={() => void openCashShift()}
                  style={{ padding: '8px 14px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Buka Shift Kasir
                </button>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: '13px', color: '#71717a' }}>Pembukaan shift dilakukan oleh kasir yang bertugas.</p>
            )}
          </>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', borderTop: '1px dashed #d4d4d8', paddingTop: '10px' }}>
          <span style={{ fontSize: '13px' }}>
            <strong>Kontrol Pesanan Outlet:</strong>{' '}
            {acceptingOrders ? 'Outlet menerima pesanan' : 'Outlet tidak menerima pesanan baru'}
          </span>
          {canOutletControl ? (
            <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void toggleOutletOrders()}>
              {acceptingOrders ? 'Tutup Pesanan' : 'Buka Pesanan'}
            </button>
          ) : (
            <span style={{ fontSize: '12px', color: '#71717a' }}>Hanya pemilik, admin, atau manajer yang dapat mengubah status ini.</span>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderTop: '1px dashed #d4d4d8', paddingTop: '10px' }}>
          <strong style={{ fontSize: '13px' }}>Rekap Shift / Ringkasan Harian</strong>
          {stat('Tagihan lunas', String(summary.paidBillsCount))}
          {stat('Total pendapatan diterima', formatIdr(summary.totalRevenueIdr))}
          {stat('Tunai', formatIdr(summary.cashRevenueIdr))}
          {stat('Non-tunai', formatIdr(summary.nonCashRevenueIdr))}
          {stat('Tagihan terbuka', `${summary.openBillsCount} · saldo ${formatIdr(summary.openBillsBalanceIdr)}`)}
          {stat('Unit dapur aktif', String(summary.activeKitchenUnits))}
        </div>
      </section>
    );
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
          <span
            aria-label={acceptingOrders ? 'Outlet menerima pesanan' : 'Outlet tidak menerima pesanan baru'}
            style={{
              fontSize: '12px',
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: '999px',
              border: '1px solid #e4e4e7',
              background: acceptingOrders ? '#dcfce7' : '#fee2e2',
              color: acceptingOrders ? '#166534' : '#991b1b',
            }}
          >
            {acceptingOrders ? 'Pesanan: Buka' : 'Pesanan: Tutup'}
          </span>
          <span
            aria-label={openShift ? 'Shift kasir terbuka' : 'Shift kasir belum dibuka'}
            style={{
              fontSize: '12px',
              fontWeight: 600,
              padding: '4px 10px',
              borderRadius: '999px',
              border: '1px solid #e4e4e7',
              background: openShift ? '#dcfce7' : '#fef3c7',
              color: openShift ? '#166534' : '#92400e',
            }}
          >
            {openShift ? 'Shift: Terbuka' : 'Shift: Belum Dibuka'}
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

      {refreshNeeded && (
        <div
          role="alert"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            padding: '10px 12px',
            borderRadius: '12px',
            border: '1px solid #fecaca',
            background: '#fef2f2',
            color: '#991b1b',
            fontSize: '13px',
          }}
        >
          <span>
            Koneksi terputus — tindakan kasir dinonaktifkan sementara hingga data outlet berhasil dimuat ulang.
          </span>
          <button
            type="button"
            className="cafe-secondary-action"
            onClick={() => void fetchSnapshot()}
          >
            Muat Ulang Sekarang
          </button>
        </div>
      )}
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
                const { snapshot } = await client.sendStaffCommand('SERVICE_REQUEST_ACTION', {
                  requestId: request.id, action: acknowledge ? 'ACKNOWLEDGE' : 'RESOLVE',
                });
                return snapshot;
              })}>{acknowledge ? 'Tangani' : 'Tandai selesai'}</button>
            </div>;
          })}
        </div>}
      </>}
      {!loading && activeTab === 'pesanan' && (
        <div style={{ display: 'grid', gap: 10 }}>
          {orderRequests.length === 0 && <p>Belum ada pesanan yang menunggu.</p>}
          {orderRequests.map(order => (
            <div key={order.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <span>{order.customerName} · {order.tableLabel}</span>
                <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void runAction(async () => {
                    const { snapshot } = await client.acceptOrderRequest({ orderRequestId: order.id });
                    return snapshot;
                  })}>Terima pesanan</button>
                  {canRejectRequest && rejectingRequestId !== order.id && (
                    <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => { setRejectingRequestId(order.id); setRejectReason(''); }}>
                      Tolak pesanan
                    </button>
                  )}
                </span>
              </div>
              {canRejectRequest && rejectingRequestId === order.id && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label={`Konfirmasi menolak pesanan ${order.customerName}`}>
                  <input
                    type="text" maxLength={240} autoFocus
                    aria-label={`Alasan menolak pesanan ${order.customerName}`}
                    placeholder="Alasan penolakan (opsional)"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    style={{ padding: '8px 10px', borderRadius: '10px', border: '1px solid #e4e4e7', fontSize: '13px', flex: '1 1 14rem', minWidth: 0 }}
                  />
                  <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void rejectRequest(order)}>
                    Ya, tolak pesanan
                  </button>
                  <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => { setRejectingRequestId(null); setRejectReason(''); }}>
                    Batal
                  </button>
                </div>
              )}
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
                const { snapshot } = await client.sendStaffCommand('MENU_STOCK_ACTION', {
                  action: 'TOGGLE_SOLD_OUT', menuItemId: item.id, manualSoldOut: !item.manualSoldOut,
                });
                return snapshot;
              })}>{item.manualSoldOut ? 'Buka penjualan' : 'Tandai habis'}</button>}
            </li>
          ))}
        </ul>
      )}

      {loading && <div style={{ fontSize: '13px', color: '#71717a' }}>Menyinkronkan data outlet...</div>}

      {!loading && activeTab === 'kasir' && (
        <>
        {renderShiftPanel()}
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
        </>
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
                {(unit.customerName || unit.tableLabel) && (
                  <div style={{ fontSize: '12px', color: '#71717a' }}>{unit.customerName || 'Tamu'}{unit.tableLabel ? ` · ${unit.tableLabel}` : ''}</div>
                )}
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
                {canCancelUnit && ['HELD_FOR_PAYMENT', 'QUEUED', 'PREPARING', 'READY'].includes(unit.fulfillmentStatus) && cancellingUnitId !== unit.id && (
                  <button
                    type="button" disabled={busy} className="cafe-secondary-action"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={() => { setCancellingUnitId(unit.id); setCancelReason(''); }}
                  >
                    Batalkan item
                  </button>
                )}
                {canCancelUnit && cancellingUnitId === unit.id && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} role="group" aria-label={`Konfirmasi membatalkan ${unit.itemName}`}>
                    <input
                      type="text" maxLength={240} autoFocus
                      aria-label={`Alasan membatalkan ${unit.itemName}`}
                      placeholder="Alasan pembatalan (wajib)"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      style={{ padding: '8px 10px', borderRadius: '10px', border: '1px solid #e4e4e7', fontSize: '13px', minWidth: 0 }}
                    />
                    <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => void cancelUnit(unit)}>
                        Ya, batalkan item
                      </button>
                      <button type="button" disabled={busy} className="cafe-secondary-action" onClick={() => { setCancellingUnitId(null); setCancelReason(''); }}>
                        Batal
                      </button>
                    </span>
                  </div>
                )}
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
        <>
        {renderShiftPanel()}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(15rem, 100%), 1fr))', gap: '12px' }}>
          {bills.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#71717a' }}>Tidak ada tagihan terbuka.</div>
          ) : (
            bills.map((bill) => (
              <div key={bill.id} style={{ padding: '14px', borderRadius: '14px', border: '1px solid #e4e4e7', background: '#fafaf9', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ fontSize: '13px', fontWeight: 700 }}>{bill.customerName || 'Tamu'} · {bill.tableCode || 'Takeaway'}</div>
                <div style={{ fontSize: '12px', color: '#71717a' }}>Sisa: {formatIdr(bill.balanceIdr)} ({bill.lifecycle}{bill.paymentState ? ` · ${bill.paymentState}` : ''})</div>
                {bill.balanceIdr > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={busy || !openShift}
                      title={openShift ? undefined : 'Buka shift kasir terlebih dahulu'}
                      onClick={() => void payBillCash(bill)}
                      style={{ marginTop: '4px', padding: '6px 12px', borderRadius: '999px', border: 'none', background: '#18181b', color: '#fff', fontSize: '12px', fontWeight: 600, cursor: busy || !openShift ? 'not-allowed' : 'pointer', opacity: busy || !openShift ? 0.5 : 1 }}
                    >
                      Terima Tunai & Cetak Struk
                    </button>
                    {!openShift && <div style={{ fontSize: '12px', color: '#991b1b' }}>Buka shift kasir terlebih dahulu untuk menerima pembayaran tunai.</div>}
                  </>
                )}
              </div>
            ))
          )}
        </div>
        </>
      )}
    </section>
  );
}
