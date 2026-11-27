'use client';
import { useCafeLanguage } from '../../lib/language';
import { reportDemoTourResult } from '../../lib/demo-tour-result';

import { useState } from 'react';
import { toast } from 'sonner';
import { localizeSampleName } from '../../src/catalog/sample-menu';
import { Button, DialogModal, InlineError, Input, Label, Money, StatusLabel, Surface } from './ui-primitives';
import { isModuleEnabled } from '../../src/config/cafe';

/** Confirm a receipt from a separate cash register without opening a POS drawer. */
function ExternalCounterPayments({ snapshot, busy, onCommand }: { snapshot: any; busy: boolean; onCommand: (command: string, payload: any) => Promise<any> }) {
  const { t: tr } = useCafeLanguage();
  const [billId, setBillId] = useState('');
  const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  if (isModuleEnabled('cashier') || isModuleEnabled('payments') || !isModuleEnabled('ordering')) return null;
  const bills = (snapshot?.bills || []).filter((bill: any) => bill.lifecycle !== 'VOID' && bill.balanceIdr > 0);
  const selected = bills.find((bill: any) => bill.id === billId);
  const locked = busy || pending;
  return <Surface variant="ruled" className="space-y-3" aria-label={tr("Pembayaran kasir eksternal", "External counter payment")}>
    <div><h2 className="font-heading text-lg font-semibold">{tr("Pembayaran di kasir", "Payment at the counter")}</h2><p className="mt-1 text-sm text-[var(--muted-foreground)]">{tr("Kasir menangani uang melalui sistemnya sendiri. Konfirmasikan penerimaan di sini agar status pelanggan dan kunjungan ikut diperbarui.", "The cashier handles payment in their own system. Confirm receipt here to update the customer and visit status.")}</p></div>
    {!bills.length && <p className="text-sm text-[var(--muted-foreground)]">{tr("Tidak ada tagihan yang menunggu pembayaran kasir.", "No bills are awaiting counter payment.")}</p>}
    <div className="operation-list">{bills.map((bill: any) => <article key={bill.id} data-bill-id={bill.id} className="py-3 flex flex-wrap justify-between items-center gap-3"><div><p className="font-semibold text-sm">{bill.ownerLabel} · {bill.tableLabel}</p><p className="mt-1 text-sm">{tr("Sisa", "Remaining")} <Money amount={bill.balanceIdr} /></p></div><Button data-demo-target="counter-open" data-demo-tour-key={bill.id} variant="secondary" size="sm" disabled={locked} onClick={() => { setBillId(bill.id); setReference(''); setConfirmed(false); setError(''); setKey(`counter_${crypto.randomUUID()}`); }}>{tr("Konfirmasi pembayaran kasir", "Confirm counter payment")}</Button></article>)}</div>
    <DialogModal open={Boolean(selected)} onClose={() => { if (!locked) setBillId(''); }} title={tr("Konfirmasi pembayaran kasir", "Confirm counter payment")}>
      {selected && <form className="space-y-4" onSubmit={async event => {
        event.preventDefault(); if (locked || !confirmed || reference.trim().length < 3) return;
        setPending(true); setError('');
        try { await onCommand('RECORD_PAYMENT', { billId: selected.id, method: 'EXTERNAL_COUNTER', amountIdr: selected.balanceIdr, referenceCode: reference.trim(), idempotencyKey: key }); setBillId(''); if (snapshot.runtime?.demo) reportDemoTourResult('counter-confirm', selected.id); }
        catch (caught) { setError(caught instanceof Error ? caught.message : tr("Pembayaran belum tercatat.", "Payment was not recorded.")); }
        finally { setPending(false); }
      }}>
        <p className="text-sm">{selected.ownerLabel} · {tr('Konfirmasi pembayaran', 'Confirm payment of')} <Money amount={selected.balanceIdr} className="font-semibold" /> {tr('yang telah diterima kasir.', 'received by the cashier.')}</p>
        <div className="space-y-1.5"><Label htmlFor="external-counter-reference">{tr("Referensi pembayaran kasir", "Counter payment reference")}</Label><Input id="external-counter-reference" required minLength={3} maxLength={120} value={reference} onChange={event => setReference(event.target.value)} placeholder={tr("Nomor struk atau referensi kasir", "Receipt number or cashier reference")} /></div>
        <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--primary-ink)]" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{tr("Pembayaran sudah diterima dan diverifikasi oleh kasir.", "Payment has been received and verified by the cashier.")}</label>
        <InlineError message={error} />
        <div className="flex justify-end gap-2"><Button variant="secondary" type="button" disabled={locked} onClick={() => setBillId('')}>{tr("Kembali", "Back")}</Button><Button data-demo-target="counter-confirm" data-demo-tour-key={selected.id} type="submit" disabled={locked || !confirmed || reference.trim().length < 3}>{tr("Catat pembayaran kasir", "Record counter payment")}</Button></div>
      </form>}
    </DialogModal>
  </Surface>;
}

/** A small ordering package can complete an order without a dedicated kitchen display. */
export function OrderInbox({ snapshot, busy, onCommand }: { snapshot: any; busy: boolean; onCommand: (command: string, payload: any) => Promise<any> }) {
  const { t: tr, language } = useCafeLanguage();
  const itemName = (unit: any) => localizeSampleName(unit.menuItemId, unit.itemNameSnapshot || unit.itemName, language, Boolean(snapshot?.runtime?.demo));
  const [error, setError] = useState('');
  const orders = (snapshot?.orders || []).map((order: any) => ({ ...order, units: (snapshot?.orderUnits || []).filter((unit: any) => unit.orderId === order.id && !['CANCELLED', 'DELIVERED', 'PICKED_UP', 'SERVED'].includes(unit.fulfillmentStatus)) })).filter((order: any) => order.units.length);
  return <><Surface variant="plain" className="space-y-3"><h2 className="font-heading text-lg font-semibold">{tr('Pesanan diterima', 'Accepted orders')} ({orders.length})</h2><InlineError message={error} />{!orders.length && <p className="text-sm text-[var(--muted-foreground)]">{tr("Belum ada pesanan aktif.", "No active orders.")}</p>}<div className="operation-list">{orders.map((order: any) => { const billId = (snapshot?.bills || []).find((bill: any) => bill.lifecycle !== 'VOID' && bill.allocatedUnits?.some((unit: any) => unit.orderId === order.id))?.id; return <Surface as="div" variant="task" key={order.id} data-order-id={order.id} className="flex flex-wrap items-start justify-between gap-4"><div><p className="font-heading font-bold text-base">{order.mode === 'TAKEAWAY' ? tr("Bawa pulang", "Takeaway") : tr(`Meja ${order.tableLabel || order.tableLabelSnapshot || ''}`, `Table ${order.tableLabel || order.tableLabelSnapshot || ''}`)} · {order.customerName}</p><p className="text-sm text-[var(--muted-foreground)] mt-1">{Array.from(order.units.reduce((summary: Map<string, number>, unit: any) => { const name = itemName(unit); summary.set(name, (summary.get(name) || 0) + 1); return summary; }, new Map<string, number>()) as Map<string, number>).map(([name, quantity]) => `${quantity}× ${name}`).join(', ')}</p><details className="mt-1 text-sm"><summary className="min-h-10 cursor-pointer py-2 font-semibold text-[var(--primary-ink)]">{tr('Rincian pesanan', 'Order details')}</summary><div className="space-y-2 pb-2">{order.units.map((unit: any) => <p key={unit.id}><span className="font-semibold">{itemName(unit)}</span>{unit.variantNameSnapshot ? ` · ${localizeSampleName(unit.variantId, unit.variantNameSnapshot, language, Boolean(snapshot?.runtime?.demo))}` : ''}{unit.modifiersSummary ? ` · ${unit.modifiersSummary}` : ''}{unit.note && <span className="block">{tr('Catatan:', 'Note:')} {unit.note}</span>}</p>)}</div></details>{order.units.some((unit: any) => unit.fulfillmentStatus === 'HELD_FOR_PAYMENT') && <StatusLabel label={tr("Menunggu pembayaran", "Awaiting payment")} tone="warning" />}</div><Button data-demo-target={order.units.some((unit: any) => unit.fulfillmentStatus === 'HELD_FOR_PAYMENT') ? undefined : "cashier-serve"} data-demo-tour-key={billId ?? order.id} size="sm" variant="secondary" disabled={busy || order.units.some((unit: any) => unit.fulfillmentStatus === 'HELD_FOR_PAYMENT')} onClick={async () => { setError(''); try { await onCommand('TRANSITION_UNITS', { unitIds: order.units.map((unit: any) => unit.id), targetStatus: order.mode === 'TAKEAWAY' ? 'PICKED_UP' : 'DELIVERED' }); if (snapshot.runtime?.demo) reportDemoTourResult('cashier-serve', billId ?? order.id); toast.success(order.mode === 'TAKEAWAY' ? tr('Pesanan sudah diambil.', 'Order collected.') : tr('Pesanan sudah disajikan.', 'Order served.')); } catch (caught) { setError(caught instanceof Error ? caught.message : tr("Gagal memperbarui pesanan.", "Could not update the order.")); } }}>{order.mode === 'TAKEAWAY' ? tr('Sudah diambil', 'Collected') : tr('Sudah disajikan', 'Served')}</Button></Surface>; })}</div></Surface><ExternalCounterPayments snapshot={snapshot} busy={busy} onCommand={onCommand} /></>;
}
