'use client';

import { canChooseCustomerTable } from '../../src/domain/customer-tables';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useCafeLanguage } from '../../lib/language';
import { reportDemoTourResult } from '../../lib/demo-tour-result';
import { localizeSystemMessage } from '../../lib/system-messages';
import { localizeSampleName } from '../../src/catalog/sample-menu';
import QRCode from 'qrcode';
import { toast } from 'sonner';
import Image from 'next/image';
import styles from './customer-app.module.css';
import { groupBillUnits, billOwnerName, billLocation } from './bill-display';
import { printBillReceipt } from './receipt-print';
import { cafeConfig, isModuleEnabled } from '../../src/config/cafe';
import { BrandMark } from './brand';
import { summarizeOrderBilling } from '../../src/domain/order-billing';
import { MotionPanel, MotionItem, RevealText } from '../ui/motion';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import {
  Button,
  ChoiceStrip,
  FilterToggle,
  Input,
  Textarea,
  Label,
  SelectField,
  AnimatedSegmentedControl,
  ImageCarousel,
  ThumbnailImageSlider,
  StatusLabel,
  QuantityControl,
  PaymentBreakdown,
  EmptyState,
  InlineError,
  InlineNotice,
  DialogModal,
  Money,
  formatIdr,
  formatOutletChargePolicy,
} from './ui-primitives';
import {
  ShoppingCart,
  Heart,
  User,
  MapPin,
  Wifi,
  Copy,
  Check,
  CheckCircle2,
  Utensils,
  Bell,
  Star,
  QrCode,
  Share2,
  Clock,
  Receipt,
  Award,
  ChevronRight,
  ChevronDown,
  ArrowLeft,
  Lock,
  Coffee,
  Plus,
  Pencil,
  X,
  Download,
  Printer,
  RefreshCw,
  BookOpenText,
  ShoppingBag,
  ClipboardList,
  Search,
  Tag,
} from 'lucide-react';


export interface CartLineDraft {
  cartLineId: string;
  menuItemId: string;
  variantId: string;
  itemName: string;
  variantName: string;
  unitPriceIdr: number;
  modifierOptionIds: string[];
  modifierNames: string[];
  note: string;
  quantity: number;
}

export type CustomerScreenView =
  | 'menu'
  | 'keranjang'
  | 'promo'
  | 'pesanan'
  | 'pembayaran'
  | 'bantuan'
  | 'wifi'
  | 'member'
  | 'antrean';

export function CustomerApp({
  snapshot,
  onCommand,
  busy,
  onOpenStaffPortal,
  onRefresh,
  initialTableId,
  initialBillId,
  onContextChange,
}: {
  snapshot: any;
  onCommand: (command: string, payload: any) => Promise<any>;
  busy: boolean;
  onOpenStaffPortal?: () => void;
  onRefresh?: () => Promise<void>;
  initialTableId?: string;
  initialBillId?: string;
  onContextChange?: (tableId: string, principalId: string) => void;
}) {
  const { t, language } = useCafeLanguage();
  const sampleName = (id: string, name: string) => localizeSampleName(id, name, language, Boolean(snapshot?.runtime?.demo));
  const paymentLabel = (state: string) => ({ SETTLED: t('Lunas', 'Paid'), PARTIALLY_PAID: t('Dibayar sebagian', 'Partially paid'), REFUND_DUE: t('Menunggu pengembalian', 'Refund pending'), NO_BILL: t('Menunggu tagihan', 'Awaiting bill') }[state] || t('Belum dibayar', 'Unpaid'));
  const paymentMethodLabel = (method: string) => ({ CASH: t('Tunai', 'Cash'), QRIS: 'QRIS', VIRTUAL_ACCOUNT: 'Virtual account', MANUAL_TRANSFER: t('Transfer', 'Bank transfer'), EXTERNAL_COUNTER: t('Kasir eksternal', 'External cashier') }[method] || method);
  const shouldReduceMotion = useReducedMotion();
  const canOrder = isModuleEnabled('ordering');
  const canPayOnline = isModuleEnabled('payments');
  const canUseTables = isModuleEnabled('tables');
  const canUseLoyalty = isModuleEnabled('loyalty');
  const canUsePromos = isModuleEnabled('marketing');
  const storageKey = `cafe:${cafeConfig.venue.tenantSlug}:${cafeConfig.venue.outletSlug}`;
  const [customerPrincipalId, setCustomerPrincipalId] = useState('');
  const screenEnabled = (screen: CustomerScreenView) => {
    if (['keranjang', 'pesanan', 'pembayaran'].includes(screen)) return canOrder;
    if (screen === 'promo') return canOrder && canUsePromos;
    if (['bantuan', 'antrean'].includes(screen)) return canUseTables;
    if (screen === 'member') return canUseLoyalty || canUsePromos;
    return true;
  };

  // Navigation & Drawer state
  const [screenHistory, setScreenHistory] = useState<CustomerScreenView[]>(initialBillId && canOrder ? ['menu', 'pembayaran'] : ['menu']);
  const activeScreen = screenHistory[screenHistory.length - 1];
  const previousScreen = screenHistory[screenHistory.length - 2];
  const setActiveScreen = (screen: CustomerScreenView) => setScreenHistory(history => {
    if (screen === 'menu') return ['menu'];
    return history[history.length - 1] === screen ? history : [...history, screen];
  });
  const goBack = () => setScreenHistory(history => history.length > 1 ? history.slice(0, -1) : history);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState<boolean>(false);
  const [tableModalOpen, setTableModalOpen] = useState<boolean>(false);

  // Table & Order Mode context
  const [orderMode, setOrderMode] = useState<'DINE_IN' | 'TAKEAWAY'>('DINE_IN');
  const [selectedTableId, setSelectedTableId] = useState<string>(initialTableId || snapshot?.tables?.find(canChooseCustomerTable)?.id || '');

  // Menu Filtering (Shadcn SelectField Category + Search + Favorites filter)
  const [activeCategoryId, setActiveCategoryId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchExpanded, setSearchExpanded] = useState<boolean>(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [onlyFavorites, setOnlyFavorites] = useState<boolean>(false);
  const [onlyAvailable, setOnlyAvailable] = useState<boolean>(false);

  useEffect(() => {
    if (searchExpanded) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchExpanded]);

  // Item configuration modal + Multi-photo carousel index
  const [configuringItem, setConfiguringItem] = useState<any | null>(null);
  const [activePhotoIndex, setActivePhotoIndex] = useState<number>(0);
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [selectedModOptionIds, setSelectedModOptionIds] = useState<string[]>([]);
  const [itemNote, setItemNote] = useState<string>('');
  const [itemQuantity, setItemQuantity] = useState<number>(1);
  const [modalError, setModalError] = useState<string>('');

  // Cart state
  const [cart, setCart] = useState<CartLineDraft[]>([]);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [cartLoaded, setCartLoaded] = useState(false);
  const [localFavoriteIds, setLocalFavoriteIds] = useState<string[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareQr, setShareQr] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [paymentQrImage, setPaymentQrImage] = useState({ payload: '', url: '' });
  const [confirmOrderOpen, setConfirmOrderOpen] = useState(false);
  const [lastSubmittedRequestId, setLastSubmittedRequestId] = useState<string>();


  // Customer identity & OTP state (C03 / C04)
  const [identityMode, setIdentityMode] = useState<'GUEST' | 'MEMBER'>('GUEST');
  const [guestName, setGuestName] = useState<string>('');
  const [memberContact, setMemberContact] = useState<string>('');
  const [otpInput, setOtpInput] = useState<string>('');
  const [loggedInMemberId, setLoggedInMemberId] = useState<string>('');
  const [otpStatusMessage, setOtpStatusMessage] = useState<string>('');

  // Presence check state (C05 / B07)
  const [presenceVerified, setPresenceVerified] = useState<boolean>(false);
  const [presenceStatusText, setPresenceStatusText] = useState<string>(
    ''
  );
  const [joinCodeInput, setJoinCodeInput] = useState<string>('');

  // Promo & Quote state (C06)
  const [promoCodeInput, setPromoCodeInput] = useState<string>('');
  const [activeQuote, setActiveQuote] = useState<any | null>(null);
  const [checkoutError, setCheckoutError] = useState<string>('');

  // Payment screen state (C08 / C09)
  const [selectedBillId, setSelectedBillId] = useState<string>(initialBillId || '');
  const paymentSubmissionRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'QRIS' | 'VIRTUAL_ACCOUNT'>(
    'QRIS'
  );
  const [paymentFeedback, setPaymentFeedback] = useState<string>('');
  const [receiptFeedback, setReceiptFeedback] = useState<{ billId: string; message: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>('');
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Table Help / Service Request state (C10)
  const [helpType, setHelpType] = useState<
    'CALL_WAITER' | 'REQUEST_BILL' | 'CUTLERY_NAPKIN' | 'PACK_LEFTOVER' | 'ORDER_ISSUE'
  >('CALL_WAITER');
  const [helpNotes, setHelpNotes] = useState<string>('');
  const [helpFeedback, setHelpFeedback] = useState<string>('');

  // Feedback / Review state (C11)
  const [overallRating, setOverallRating] = useState<number>(5);
  const [tasteRating, setTasteRating] = useState<number>(5);
  const [serviceRating, setServiceRating] = useState<number>(5);
  const [commentText, setCommentText] = useState<string>('');
  const [reviewSubmittedMsg, setReviewSubmittedMsg] = useState<string>('');

  // Waitlist state (C13)
  const [waitlistName, setWaitlistName] = useState<string>('');
  const [waitlistPartySize, setWaitlistPartySize] = useState<number>(2);
  const [waitlistArea, setWaitlistArea] = useState<string>('Ruang Utama (Indoor)');
  const [waitlistPhone, setWaitlistPhone] = useState<string>('');
  const [waitlistNotes, setWaitlistNotes] = useState<string>('');
  const [waitlistError, setWaitlistError] = useState('');
  const [waitlistTicket, setWaitlistTicket] = useState<any | null>(null);
  const rememberWaitlist = (ticket: any) => { setWaitlistTicket(ticket); try { if (ticket) localStorage.setItem(`${storageKey}:waitlist`, JSON.stringify(ticket)); else localStorage.removeItem(`${storageKey}:waitlist`); } catch { /* The current tab can still track its queue without storage. */ } };
  const refreshWaitlist = async () => {
    if (!waitlistTicket?.privateToken || busy) return;
    setWaitlistError('');
    try { const response = await onCommand('WAITLIST_ACTION', { action: 'GET_STATUS', privateToken: waitlistTicket.privateToken }); rememberWaitlist({ ...waitlistTicket, ...(response?.result || response) }); }
    catch (caught) { setWaitlistError(caught instanceof Error ? caught.message : t('Antrean belum dapat diperbarui.', 'Could not update the waitlist.')); }
  };

  const selectedTable = useMemo(() => {
    return (
      snapshot?.tables?.find((t: any) => t.id === selectedTableId) ||
      { id: '', label: '', areaName: '' }
    );
  }, [snapshot, selectedTableId]);

  const hasTableQrContext = Boolean(initialTableId && selectedTableId === initialTableId && orderMode === 'DINE_IN' && selectedTable.qrToken);

  const demoMembers = useMemo<any[]>(() => {
    const list = snapshot?.demoMembers || snapshot?.members || [];
    return Array.isArray(list) ? list : [];
  }, [snapshot]);

  const demoRewards = useMemo<any[]>(() => {
    const list = snapshot?.demoRewards || snapshot?.rewardEntitlements || [];
    return Array.isArray(list) ? list : [];
  }, [snapshot]);

  const currentMember = useMemo(() => {
    return demoMembers.find((m: any) => m.id === loggedInMemberId) || null;
  }, [demoMembers, loggedInMemberId]);

  const effectiveIdentityMode = canUseLoyalty ? identityMode : 'GUEST';
  const activeMemberId = effectiveIdentityMode === 'MEMBER' && currentMember ? currentMember.id : undefined;

  const memberRewards = useMemo(() => {
    if (!currentMember) return [];
    return demoRewards.filter((r: any) => r.memberId === currentMember.id && r.state === 'AVAILABLE');
  }, [demoRewards, currentMember]);

  const signInDemoMember = (member: any) => {
    setLoggedInMemberId(member.id);
    setIdentityMode('MEMBER');
    setGuestName(member.displayName || '');
    setActiveQuote(null);
    setCheckoutError('');
    toast.success(t(`Masuk sebagai ${member.displayName}.`, `Signed in as ${member.displayName}.`));
  };

  const signOutDemoMember = () => {
    setLoggedInMemberId('');
    setIdentityMode('GUEST');
    setActiveQuote(null);
    setPromoCodeInput('');
    setCheckoutError('');
    toast.success(t('Keluar dari akun member.', 'Signed out of member account.'));
  };

  const favoriteIds = useMemo(() => {
    return new Set<string>([...((currentMember?.favoriteMenuIdsJson as string[]) || []), ...localFavoriteIds]);
  }, [currentMember, localFavoriteIds]);

  // Hydrate browser-owned storage after SSR. The initial server and client render
  // must agree; the cart stays unwritable until this one-time synchronization ends.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(`${storageKey}:cart`) || '{}');
      if (Array.isArray(stored.cart)) setCart(stored.cart.filter((line: CartLineDraft) => line && Number.isInteger(line.quantity) && line.quantity > 0 && line.quantity <= 20 && typeof line.menuItemId === 'string' && typeof line.variantId === 'string' && typeof line.cartLineId === 'string' && typeof line.itemName === 'string' && typeof line.variantName === 'string' && typeof line.note === 'string' && Number.isFinite(line.unitPriceIdr) && line.unitPriceIdr >= 0 && Array.isArray(line.modifierOptionIds) && line.modifierOptionIds.every((id) => typeof id === 'string') && Array.isArray(line.modifierNames) && line.modifierNames.every((name) => typeof name === 'string')));
      if (typeof stored.name === 'string') setGuestName(stored.name);
      if (canUseLoyalty && typeof stored.memberId === 'string' && stored.memberId) {
        setLoggedInMemberId(stored.memberId);
        setIdentityMode('MEMBER');
      }
      if (Array.isArray(stored.favorites)) setLocalFavoriteIds(stored.favorites.filter((id: unknown) => typeof id === 'string'));
    } catch { /* A damaged local cart starts empty. */ }
    try {
      const ticket = JSON.parse(localStorage.getItem(`${storageKey}:waitlist`) || 'null');
      if (ticket && typeof ticket.privateToken === 'string' && typeof ticket.id === 'string') setWaitlistTicket(ticket);
    } catch { /* Ignore a malformed local queue ticket. */ }
    let principal = '';
    try { principal = localStorage.getItem(`${storageKey}:guest`) || ''; } catch { /* Private storage. */ }
    if (!/^guest_[a-z0-9-]+$/i.test(principal)) principal = `guest_${crypto.randomUUID()}`;
    setCustomerPrincipalId(principal);
    try { localStorage.setItem(`${storageKey}:guest`, principal); } catch { /* In-memory session still works. */ }
    setCartLoaded(true);
  }, [storageKey, canUseLoyalty]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (customerPrincipalId) onContextChange?.(selectedTableId, customerPrincipalId);
  }, [selectedTableId, customerPrincipalId, onContextChange]);

  useEffect(() => {
    if (cartLoaded) {
      try { localStorage.setItem(`${storageKey}:cart`, JSON.stringify({ cart, name: guestName, memberId: canUseLoyalty ? loggedInMemberId : '', favorites: localFavoriteIds })); } catch { /* Storage may be unavailable in private browsing. */ }
    }
  }, [cart, guestName, loggedInMemberId, localFavoriteIds, cartLoaded, storageKey, canUseLoyalty]);

  useEffect(() => {
    if (!shareOpen) return;
    let active = true;
    const path = selectedTable.qrToken ? `/t/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}/m/${encodeURIComponent(selectedTable.qrToken)}` : '/';
    const url = new URL(path, window.location.origin).toString();
    QRCode.toDataURL(url, { width: 320, margin: 2, color: { dark: '#000000', light: '#ffffff' } })
      .then((image) => { if (active) { setShareUrl(url); setShareQr(image); } })
      .catch(() => { if (active) setShareQr(''); });
    return () => { active = false; };
  }, [shareOpen, selectedTable.qrToken, snapshot?.outlet?.slug]);

  const { currentVisit, customerOrders, customerRequests, pendingRequests, customerBills } = useMemo(() => {
    const participants = snapshot?.participants || [];
    const tableMatches = (record: any) => orderMode === 'TAKEAWAY'
      ? record.mode === 'TAKEAWAY' && Boolean(customerPrincipalId) && (record.principalId === customerPrincipalId || participants.some((participant: any) => participant.principalId === customerPrincipalId && (participant.id === record.participantId || (record.visitId && participant.visitId === record.visitId))))
      : record.tableId === selectedTableId || record.tableLabel === selectedTable.label || record.tableLabelSnapshot === selectedTable.label;
    const visit = (snapshot?.visits || []).find((entry: any) => entry.status === 'OPEN' && (entry.primaryTableId === selectedTableId || entry.tableLabelsJson?.includes(selectedTable.label)));
    const orders = (snapshot?.orders || []).filter((order: any) => tableMatches(order) || (order.mode === orderMode && order.visitId === visit?.id));
    const requests = (snapshot?.orderRequests || []).filter(tableMatches);
    const pending = requests.filter((request: any) => request.state === 'REQUESTED');
    const orderVisitIds = new Set(orders.map((order: any) => order.visitId).filter(Boolean));
    const bills = (snapshot?.bills || []).filter((bill: any) => bill.lifecycle !== 'VOID' && (tableMatches(bill) || (bill.visitId && orderVisitIds.has(bill.visitId))));
    return {
      currentVisit: visit,
      customerOrders: orders,
      customerRequests: requests,
      pendingRequests: pending,
      customerBills: bills,
    };
  }, [orderMode, customerPrincipalId, selectedTableId, selectedTable.label, snapshot?.participants, snapshot?.visits, snapshot?.orders, snapshot?.orderRequests, snapshot?.bills]);
  const lastSubmittedOrderId = customerRequests.find((request: any) => request.id === lastSubmittedRequestId)?.acceptedOrderId;
  const hasOrderInVisit = currentVisit && customerPrincipalId && customerRequests.some((request: any) =>
    request.principalId === customerPrincipalId && request.visitId === currentVisit.id);
  const canOrderAtOccupiedTable = selectedTable.physicalState === 'OCCUPIED' && !selectedTable.heldForWaitlist &&
    (hasTableQrContext || hasOrderInVisit);
  const tableUnavailable = orderMode === 'DINE_IN' && !canChooseCustomerTable(selectedTable) && !canOrderAtOccupiedTable;
  const tableUnavailableMessage = t('Pilih meja yang tersedia atau ubah layanan ke bawa pulang.', 'Choose an available table or switch to takeaway.');

  useEffect(() => () => {
    if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
  }, []);

  const categoriesWithCounts = useMemo(() => {
    const catalog = snapshot?.catalog || [];
    const cats = (snapshot?.categories || []).map((c: any) => ({
      id: c.id,
      name: c.name,
      count: catalog.filter((item: any) => item.categoryId === c.id).length,
    }));
    return [{ id: 'ALL', name: 'Semua Kategori', count: catalog.length }, ...cats];
  }, [snapshot]);

  const filteredCatalog = useMemo(() => {
    const catalog = snapshot?.catalog || [];
    return catalog.filter((item: any) => {
      if (activeCategoryId !== 'ALL' && item.categoryId !== activeCategoryId) {
        return false;
      }
      if (onlyFavorites && !favoriteIds.has(item.id)) {
        return false;
      }
      if (onlyAvailable && !item.isAvailable) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const inName = item.name.toLowerCase().includes(q);
        const inDesc = (item.description || '').toLowerCase().includes(q);
        const inTags = Array.isArray(item.tagsJson)
          ? item.tagsJson.some((t: string) => t.toLowerCase().includes(q))
          : false;
        return inName || inDesc || inTags;
      }
      return true;
    });
  }, [snapshot, activeCategoryId, onlyFavorites, onlyAvailable, favoriteIds, searchQuery]);

  // Cart live pricing calculation (respecting configurable outlet tax & service charge)
  const cartSummary = useMemo(() => {
    const subtotal = cart.reduce((sum, c) => sum + c.unitPriceIdr * c.quantity, 0);
    const totalQty = cart.reduce((sum, c) => sum + c.quantity, 0);
    const taxInclusive = Boolean(snapshot?.outlet?.taxInclusiveDisplay);
    const serviceBps = taxInclusive ? 0 : (snapshot?.outlet?.serviceChargeBps ?? 500);
    const taxBps = taxInclusive ? 0 : (snapshot?.outlet?.taxBps ?? 1000);
    const serviceInTaxBase = snapshot?.outlet?.serviceInTaxBase ?? true;

    const serviceIdr = Math.round((subtotal * serviceBps) / 10000);
    const taxBase = serviceInTaxBase ? subtotal + serviceIdr : subtotal;
    const taxIdr = Math.round((taxBase * taxBps) / 10000);
    return {
      totalQty,
      subtotalIdr: subtotal,
      discountIdr: 0,
      serviceIdr,
      taxIdr,
      totalIdr: subtotal + serviceIdr + taxIdr,
      serviceChargeBps: serviceBps,
      taxBps,
      taxInclusiveDisplay: taxInclusive,
    };
  }, [cart, snapshot]);

  // Active table orders & bills for quick status banner
  const activeOrdersCount = customerRequests.filter((r: any) => r.state === 'REQUESTED').length + customerOrders.filter((order: any) => (snapshot?.orderUnits || []).some((unit: any) => unit.orderId === order.id && !['CANCELLED', 'DELIVERED', 'PICKED_UP', 'SERVED'].includes(unit.fulfillmentStatus))).length;
  const unpaidBills = customerBills.filter((bill: any) => bill.lifecycle !== 'VOID' && bill.balanceIdr > 0);

  const updateCart = (next: CartLineDraft[]) => {
    setCart(next);
    setActiveQuote(null);
  };

  const browsingWholeMenu = activeCategoryId === 'ALL' && !searchQuery.trim() && !onlyAvailable && !onlyFavorites;

  const openItemModal = (item: any) => {
    const defaultVar = item.variants?.find((v: any) => v.isDefault) || item.variants?.[0];
    setEditingLineId(null);
    setConfiguringItem(item);
    setActivePhotoIndex(0);
    setSelectedVariantId(defaultVar?.id || '');
    setSelectedModOptionIds([]);
    setItemNote('');
    setItemQuantity(1);
    setModalError('');
  };

  const handleQuickAddOrConfigure = (item: any) => openItemModal(item);

  const editCartLine = (line: CartLineDraft) => {
    const item = snapshot?.catalog?.find((entry: any) => entry.id === line.menuItemId);
    if (!item) return;
    openItemModal(item);
    setEditingLineId(line.cartLineId);
    setSelectedVariantId(line.variantId);
    setSelectedModOptionIds(line.modifierOptionIds);
    setItemNote(line.note);
    setItemQuantity(line.quantity);
  };

  const handleConfirmModalAdd = () => {
    if (!configuringItem) return;
    if (tableUnavailable) { setModalError(t('Meja ini belum siap menerima pesanan. Minta bantuan pelayan.','This table is not ready for orders. Ask staff for help.')); return; }
    if (!configuringItem.isAvailable) { setModalError(t("Menu sedang habis.", "This item is sold out.")); return; }
    const variant = configuringItem.variants?.find((v: any) => v.id === selectedVariantId);
    if (!variant) {
      setModalError(t("Pilih salah satu varian ukuran/sajian terlebih dahulu.", "Choose a size or serving option first."));
      return;
    }
    if (variant.availableToSell < itemQuantity) {
      setModalError(
        language === 'id' ? `Stok varian ${variant.name} hanya tersisa ${variant.availableToSell} porsi.` : `Only ${variant.availableToSell} servings of ${variant.name} remain.`
      );
      return;
    }

    const groups = configuringItem.modifierGroups || [];
    const allOptions = groups.flatMap((g: any) => g.options || []);
    const chosenOptions = allOptions.filter((o: any) => selectedModOptionIds.includes(o.id));

    for (const grp of groups) {
      const countInGrp = chosenOptions.filter((o: any) => o.groupId === grp.id).length;
      if (grp.required && countInGrp < grp.minSelect) {
        setModalError(language === 'id' ? `Pilihan wajib "${grp.name}" harus dipilih minimal ${grp.minSelect}.` : `Choose at least ${grp.minSelect} option(s) for "${grp.name}".`);
        return;
      }
      if (countInGrp > grp.maxSelect) {
        setModalError(language === 'id' ? `Pilihan "${grp.name}" maksimal ${grp.maxSelect} opsi.` : `Choose at most ${grp.maxSelect} option(s) for "${grp.name}".`);
        return;
      }
    }

    const modPrice = chosenOptions.reduce((s: number, o: any) => s + o.priceIdr, 0);
    const unitPriceIdr = variant.priceIdr + modPrice;

    updateCart([
      ...cart.filter((line) => line.cartLineId !== editingLineId),
      {
        cartLineId: editingLineId || `cl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        menuItemId: configuringItem.id,
        variantId: variant.id,
        itemName: configuringItem.name,
        variantName: variant.name,
        unitPriceIdr,
        modifierOptionIds: chosenOptions.map((o: any) => o.id),
        modifierNames: chosenOptions.map((o: any) => o.name),
        note: itemNote.trim().slice(0, 200),
        quantity: itemQuantity,
      },
    ]);

    setConfiguringItem(null);
    if (snapshot?.runtime?.demo) reportDemoTourResult('customer-add');
  };

  const handleVerifyOtp = () => {
    setOtpStatusMessage(t("Masuk sebagai member belum tersedia. Lanjutkan sebagai tamu dengan nama pemesan.", "Member sign-in is unavailable. Continue as a guest with your name."));
  };

  const handleCheckGpsPresence = async () => {
    setCheckoutError('');
    if (!navigator.geolocation) { setCheckoutError(t("Lokasi tidak tersedia di perangkat ini. Minta kode meja kepada staf.", "Location is unavailable on this device. Ask staff for a table code.")); return; }
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        const res = await onCommand('VERIFY_PRESENCE', {
          principalId: activeMemberId || customerPrincipalId,
          lat: position.coords.latitude, lng: position.coords.longitude, accuracyMeters: position.coords.accuracy,
        });
        const check = res?.result || res;
        setPresenceVerified(Boolean(check?.eligible));
        setPresenceStatusText(localizeSystemMessage(check?.message || '', language));
        if (!check?.eligible) setCheckoutError(localizeSystemMessage(check?.message || t("Lokasi belum terverifikasi.", "Location has not been verified."), language));
      } catch (err: any) { setCheckoutError(err.message); }
    }, () => setCheckoutError(t("Lokasi belum dapat dibaca. Coba lagi atau minta kode meja kepada staf.", "Could not read your location. Try again or ask staff for a table code.")), { enableHighAccuracy: true, timeout: 10000 });
  };

  const handleUseJoinCode = async () => {
    setCheckoutError('');
    try {
      const res = await onCommand('VERIFY_PRESENCE', {
        principalId: activeMemberId || customerPrincipalId,
        joinCode: joinCodeInput,
      });
      const check = res?.result || res;
      setPresenceVerified(Boolean(check?.eligible));
      setPresenceStatusText(localizeSystemMessage(check?.message || '', language));
      if (!check?.eligible) {
        setCheckoutError(localizeSystemMessage(check?.message || t("Kode gabung tidak valid.", "The join code is invalid."), language));
      }
    } catch (err: any) {
      setCheckoutError(err.message);
    }
  };

  const activeDiscountIdr = activeQuote?.discountIdr ?? 0;
  const appliedPromoCode = activeDiscountIdr > 0 && activeQuote?.promoCode ? String(activeQuote.promoCode).toUpperCase() : '';

  const handleRequestQuote = async (overridePromoCode?: string) => {
    setCheckoutError('');
    const codeToApply =
      typeof overridePromoCode === 'string' ? overridePromoCode.trim() : promoCodeInput.trim();
    try {
      const res = await onCommand('CREATE_QUOTE', {
        principalId: activeMemberId || customerPrincipalId,
        memberId: activeMemberId,
        mode: orderMode,
        tableId: orderMode === 'DINE_IN' ? selectedTableId : undefined,
        promoCode: canUsePromos ? codeToApply || undefined : undefined,
        items: cart.map((c) => ({
          menuItemId: c.menuItemId,
          variantId: c.variantId,
          modifierOptionIds: c.modifierOptionIds,
          note: c.note,
          quantity: c.quantity,
        })),
      });
      const quote = res?.result || res;
      setActiveQuote(quote);
      if (typeof overridePromoCode === 'string') {
        setPromoCodeInput(quote?.promoCode || codeToApply);
      }
      return quote;
    } catch (err: any) {
      setCheckoutError(err.message);
      return null;
    }
  };

  const handleReviewOrder = async () => {
    const effectiveName = activeMemberId && currentMember?.displayName ? currentMember.displayName : guestName.trim();
    if (tableUnavailable) { setCheckoutError(t('Meja belum siap. Minta bantuan pelayan.', 'This table is not ready. Ask staff for help.')); return; }
    if (effectiveIdentityMode === 'MEMBER' && !activeMemberId) { setCheckoutError(t('Pilih akun member demo atau lanjutkan sebagai tamu.', 'Choose a demo member account or continue as a guest.')); return; }
    if (effectiveName.length < 2) { setCheckoutError(t("Isi nama pemesan, minimal 2 karakter.", "Enter an order name with at least 2 characters.")); return; }
    if (orderMode === 'DINE_IN' && !hasTableQrContext && !presenceVerified) { setCheckoutError(t("Periksa lokasi atau masukkan kode meja dari staf sebelum mengirim pesanan.", "Check your location or enter a staff-provided table code before ordering.")); return; }
    const quote = await handleRequestQuote(appliedPromoCode);
    if (quote) {
      setConfirmOrderOpen(true);
      if (snapshot?.runtime?.demo) reportDemoTourResult('customer-review');
    }
  };

  const handleSubmitOrderRequest = async () => {
    setCheckoutError('');
    const effectiveName = activeMemberId && currentMember?.displayName ? currentMember.displayName : guestName.trim();
    if (effectiveIdentityMode === 'MEMBER' && !activeMemberId) { setCheckoutError(t("Pilih akun member demo atau lanjutkan sebagai tamu.", "Choose a demo member account or continue as a guest.")); return; }
    if (effectiveName.length < 2) {
      setCheckoutError(
        t("Isi nama pemesan, minimal 2 karakter.", "Enter an order name with at least 2 characters.")
      );
      return;
    }
    if (orderMode === 'DINE_IN' && !hasTableQrContext && !presenceVerified) {
      setCheckoutError(t("Periksa lokasi atau masukkan kode meja dari staf sebelum mengirim pesanan.", "Check your location or enter a staff-provided table code before ordering."));
      return;
    }

    try {
      const quoteToUse = activeQuote;
      if (!quoteToUse || Date.parse(quoteToUse.expiresAt) <= Date.now()) {
        const renewed = await handleRequestQuote(appliedPromoCode);
        if (renewed) setCheckoutError(t("Ringkasan harga telah diperbarui. Periksa total sebelum mengirim pesanan kembali.", "The price summary has been updated. Check the total before resubmitting your order."));
        return;
      }

      const idemKey = `idem_${quoteToUse.quoteId}`;
      const subRes = await onCommand('SUBMIT_ORDER_REQUEST', {
        quoteId: quoteToUse.quoteId,
        principalId: activeMemberId || customerPrincipalId,
        memberId: activeMemberId,
        customerName: effectiveName,
        mode: orderMode,
        tableId: orderMode === 'DINE_IN' ? selectedTableId : undefined,
        presenceVerified,
        tableQrToken: hasTableQrContext ? selectedTable.qrToken : undefined,
        idempotencyKey: idemKey,
      });

      const outcome = subRes?.result || subRes;
      toast.success(
        outcome?.orderId
          ? t("Pesanan diterima.", "Order accepted.")
          : t("Menunggu konfirmasi kasir.", "Awaiting staff confirmation.")
      );
      if (outcome?.billId) {
        setSelectedBillId(outcome.billId);
      }
      updateCart([]);
      setConfirmOrderOpen(false);
      setScreenHistory(['menu', 'pesanan']);
      if (snapshot?.runtime?.demo) {
        setLastSubmittedRequestId(outcome?.orderRequestId);
        reportDemoTourResult('customer-submit');
      }
    } catch (err: any) {
      setCheckoutError(err.message);
    }
  };

  const handleCopyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
      setCopiedKey(key);
      copyFeedbackTimer.current = setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      setCopiedKey('');
    }
  };

  const getBillShareUrl = (bill: any) => {
    const url = new URL(
      `/t/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}/m/${encodeURIComponent(selectedTable.qrToken)}`,
      window.location.origin
    );
    url.searchParams.set('bill', bill.shareToken);
    return url.toString();
  };

  const selectedBill = customerBills.find((bill: any) => bill.id === selectedBillId) || customerBills.find((bill: any) => bill.balanceIdr > 0) || customerBills[0] || null;
  const selectedBillVisit = selectedBill ? (snapshot?.visits || []).find((visit: any) => visit.id === selectedBill.visitId) : null;
  const selectedBillIsTakeaway = selectedBillVisit?.mode === 'TAKEAWAY';
  const selectedBillTimestamp = selectedBill?.createdAt || selectedBill?.receipts?.[0]?.receivedAt || snapshot?.serverTime;
  const selectedBillDateLabel = selectedBillTimestamp ? new Date(selectedBillTimestamp).toLocaleString(language === 'id' ? 'id-ID' : 'en-GB', { timeZone: cafeConfig.timezone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const pendingAttempt = (selectedBill?.attempts || []).find((attempt: any) => ['PENDING', 'CREATING', 'UNKNOWN'].includes(attempt.status));
  const paymentInstructions = pendingAttempt?.instructionsJson || {};
  const paymentIsDemo = Boolean(paymentInstructions.isDemo || snapshot?.paymentAccount?.isDemo);
  const paymentQrPayload = paymentInstructions.qrPayload || '';
  const paymentQr = paymentQrImage.payload === paymentQrPayload ? paymentQrImage.url : '';
  useEffect(() => {
    let active = true;
    if (paymentQrPayload) QRCode.toDataURL(paymentQrPayload, { width: 320, margin: 2 })
      .then((url) => { if (active) setPaymentQrImage({ payload: paymentQrPayload, url }); })
      .catch(() => { if (active) setPaymentQrImage({ payload: paymentQrPayload, url: '' }); });
    return () => { active = false; };
  }, [paymentQrPayload]);

  const navigateFromDrawer = (screen: CustomerScreenView) => {
    setActiveScreen(screen);
    setProfileDrawerOpen(false);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Each screen is a separate task. Start at its heading when switching tabs,
  // including when the previous screen was scrolled beneath the sticky header.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeScreen]);


  const configuringPhotos: string[] = useMemo(() => {
    if (!configuringItem) return [];
    if (Array.isArray(configuringItem.photos) && configuringItem.photos.length > 0) {
      return configuringItem.photos;
    }
    return configuringItem.photoUrl ? [configuringItem.photoUrl] : [];
  }, [configuringItem]);

  const hideBottomNav = activeScreen === 'keranjang' || activeScreen === 'promo';
  const cartPreviewVisible = canOrder && activeScreen === 'menu' && cart.length > 0;
  const checkoutBarVisible = canOrder && activeScreen === 'keranjang' && cart.length > 0;
  const cartPreviewRef = useRef<HTMLDivElement>(null);
  const checkoutBarRef = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const element = cartPreviewVisible ? cartPreviewRef.current : checkoutBarVisible ? checkoutBarRef.current : null;
    const demo = element?.closest<HTMLElement>('.demo-session');
    if (!element || !demo) {
      document.documentElement.style.removeProperty('--demo-language-cart-offset');
      return;
    }
    const measure = () => document.documentElement.style.setProperty('--demo-language-cart-offset', `${Math.ceil(element.getBoundingClientRect().height) + 12}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--demo-language-cart-offset'); };
  }, [cartPreviewVisible, checkoutBarVisible]);

  const hasOrderNotice = canOrder && (activeOrdersCount > 0 || unpaidBills.length > 0 || pendingRequests.length > 0);
  const finalTotalIdr = activeQuote?.totalIdr ?? cartSummary.totalIdr;
  const preDiscountTotalIdr = activeDiscountIdr > 0 ? cartSummary.totalIdr : finalTotalIdr;

  const subScreenTitle: Record<Exclude<CustomerScreenView, 'menu'>, string> = {
    keranjang: t('Keranjang', 'Cart'),
    promo: 'Promo',
    pesanan: t('Pesanan', 'Orders'),
    pembayaran: t('Pembayaran', 'Payment'),
    bantuan: t('Panggil pelayan', 'Call staff'),
    wifi: t('Info kedai', 'Cafe info'),
    member: 'Member',
    antrean: t('Antrean meja', 'Table waitlist'),
  };

  return (
    <div
      data-ui="cafe-customer"
      data-no-bottom-nav={hideBottomNav ? 'true' : undefined}
      className={`${styles.customer} min-h-screen bg-[var(--background)] text-[var(--foreground)] flex flex-col`}
    >
      {/* ===================================================================== */}
      {/* STICKY MOBILE-FIRST CUSTOMER HEADER                                   */}
      {/* ===================================================================== */}
      <a className="skip-link" href="#customer-content">{t("Lewati ke menu", "Skip to menu")}</a>
      <header data-ui="customer-header" className="sticky top-0 z-30 bg-[var(--surface)] border-b border-[var(--border)]">
        {activeScreen === 'menu' ? (
        <div className="max-w-[1080px] mx-auto px-4 py-2 flex items-center justify-between gap-2">
          {/* Left: Outlet & Table Context */}
          <div className="flex items-center gap-2 min-w-0">
            <BrandMark className="hidden min-[370px]:inline-flex" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-heading text-[20px] leading-[24px] font-bold text-[var(--foreground)] truncate">
                  {cafeConfig.brand.name}
                </span>
              </div>

              {/* Interactive Table / Order Mode Selector */}
              {canOrder || snapshot?.tables?.length > 0 ? <button
                type="button"
                data-demo-target="customer-service"
                onClick={() => setTableModalOpen(true)}
                className="mt-0.5 inline-flex items-center gap-1 text-[13px] leading-[18px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer max-w-full"
              >
                <MapPin className="w-3.5 h-3.5 text-[var(--primary-ink)] shrink-0" />
                <span className="truncate">
                  {orderMode === 'DINE_IN'
                    ? selectedTable.id ? `${t('Meja', 'Table')} ${selectedTable.label} (${selectedTable.areaName})` : t('Pilih meja', 'Choose a table')
                    : t("Bawa pulang", "Takeaway")}
                </span>
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              </button> : <p className="text-xs mt-1 text-[var(--muted-foreground)]">{cafeConfig.venue.address}</p>}
            </div>
          </div>

          {/* Right: Clean Unboxed Action Icons (Favorites Heart, Shopping Cart, Profile/Services) */}
          <div className="flex items-center gap-1 shrink-0 -mr-1">
            {/* 1. Love / Favorites Icon Button (No card wrapper) */}
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => setOnlyFavorites(!onlyFavorites)}
              aria-label={t("Filter menu favorit", "Filter favorite items")}
              aria-pressed={onlyFavorites}
              className={`relative w-12 h-12 hidden sm:flex items-center justify-center transition-colors cursor-pointer ${
                onlyFavorites
                  ? 'text-[var(--status-danger-fg)]'
                  : 'text-[var(--foreground)] hover:text-[var(--primary-ink)]'
              }`}
            >
              <Heart className={`w-5 h-5 ${onlyFavorites ? 'fill-[var(--status-danger-fg)]' : ''}`} />
              <AnimatePresence mode="popLayout">
                {favoriteIds.size > 0 && (
                  <motion.span
                    key={favoriteIds.size}
                    initial={{ scale: 0.6, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.6, opacity: 0 }}
                    className="absolute top-0.5 right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--foreground)] text-[var(--background)] text-[12px] leading-none font-bold flex items-center justify-center tabular-nums"
                  >
                    {favoriteIds.size}
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>

            {/* Cart is absent in catalog-only packages. */}
            {canOrder && <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => setActiveScreen('keranjang')}
              aria-label={`${t('Keranjang belanja', 'Shopping cart')} (${cartSummary.totalQty} ${t('item', 'items')})`}
              className="relative w-12 h-12 hidden sm:flex items-center justify-center text-[var(--foreground)] hover:text-[var(--primary-ink)] transition-colors cursor-pointer"
            >
              <ShoppingCart className="w-5 h-5" />
              <AnimatePresence mode="popLayout">
                {cartSummary.totalQty > 0 && (
                  <motion.span
                    key={cartSummary.totalQty}
                    initial={{ scale: 0.6, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.6, opacity: 0 }}
                    className="absolute top-0.5 right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--primary)] text-[var(--primary-foreground)] text-[12px] leading-none font-bold flex items-center justify-center tabular-nums"
                  >
                    {cartSummary.totalQty}
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>}

            {/* 3. Profile, Orders, Payment & Table Services Icon Button (No card wrapper) */}
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={() => setProfileDrawerOpen(true)}
              aria-label={t("Menu profil, pesanan, dan layanan meja", "Profile, orders and table service menu")}
              className={`relative w-12 h-12 flex items-center justify-center transition-colors cursor-pointer ${
                profileDrawerOpen
                  ? 'text-[var(--primary-ink)]'
                  : 'text-[var(--foreground)] hover:text-[var(--primary-ink)]'
              }`}
            >
              <User className="w-5 h-5" />
            </motion.button>
          </div>
        </div>
        ) : (
        <div className="max-w-[1080px] mx-auto px-3 sm:px-6 min-h-[52px] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <motion.button
              type="button"
              whileTap={{ scale: 0.9 }}
              onClick={goBack}
              aria-label={previousScreen === 'menu' ? t("Kembali ke menu utama", "Back to main menu") : t('Kembali', 'Back')}
              className="w-11 h-11 -ml-1.5 flex items-center justify-center border-0 bg-transparent text-[var(--foreground)] hover:text-[var(--primary-ink)] cursor-pointer shrink-0 transition-colors"
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </motion.button>
            <h1 className="font-heading text-[18px] leading-[24px] font-bold text-[var(--foreground)] truncate">
              {subScreenTitle[activeScreen]}
            </h1>
          </div>

          <div className="flex items-center gap-0.5 shrink-0 -mr-1">
            {activeScreen === 'keranjang' && (
              <button
                type="button"
                aria-label={t("+ Tambah menu", "+ Add items")}
                title={t("Tambah menu", "Add items")}
                onClick={() => setActiveScreen('menu')}
                className="w-11 h-11 flex items-center justify-center border-0 bg-transparent text-[var(--foreground)] hover:text-[var(--primary-ink)] cursor-pointer transition-colors"
              >
                <Plus className="w-5 h-5" aria-hidden="true" />
              </button>
            )}
            {activeScreen === 'pesanan' && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("Perbarui", "Refresh")}
                  title={t("Perbarui", "Refresh")}
                  onClick={() => onRefresh?.()}
                  className="w-11 h-11 flex items-center justify-center border-0 bg-transparent text-[var(--foreground)] hover:text-[var(--primary-ink)] disabled:opacity-40 cursor-pointer transition-colors"
                >
                  <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={t("Lihat tagihan dan pembayaran", "View bill and payment")}
                  title={t("Lihat tagihan dan pembayaran", "View bill and payment")}
                  onClick={() => setActiveScreen('pembayaran')}
                  className="w-11 h-11 flex items-center justify-center border-0 bg-transparent text-[var(--primary-ink)] hover:opacity-80 cursor-pointer transition-colors"
                >
                  <Receipt className="w-4 h-4" aria-hidden="true" />
                </button>
              </>
            )}
            {activeScreen === 'antrean' && waitlistTicket && (
              <button
                type="button"
                disabled={busy}
                aria-label={t("Perbarui antrean", "Refresh waitlist")}
                title={t("Perbarui antrean", "Refresh waitlist")}
                onClick={refreshWaitlist}
                className="w-11 h-11 flex items-center justify-center border-0 bg-transparent text-[var(--foreground)] hover:text-[var(--primary-ink)] disabled:opacity-40 cursor-pointer transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        )}
      </header>

      {/* ===================================================================== */}
      {/* MAIN MOBILE-FIRST CONTENT CONTAINER (ANIMATED VIEWS, LESS CARDS)      */}
      {/* ===================================================================== */}
      <main id="customer-content" className="flex-1 w-full max-w-[1080px] mx-auto px-4 sm:px-6 pt-3 pb-28 min-w-0">
        <AnimatePresence mode="wait" initial={false}>
          {/* ================================================================= */}
          {/* SCREEN 1: MENU PELANGGAN (C01, C02, C14)                          */}
          {/* ================================================================= */}
          {activeScreen === 'menu' && (
            <MotionPanel
              key="screen-menu"
              className="space-y-2.5"
            >
              {snapshot?.outlet?.availabilityNote && <p className="text-xs text-[var(--muted-foreground)]">{snapshot.outlet.availabilityNote}</p>}
              {tableUnavailable && <InlineNotice tone="warning"><div className="space-y-2"><p>{tableUnavailableMessage}</p><Button variant="secondary" size="sm" disabled={!selectedTableId} onClick={() => setActiveScreen('bantuan')}>{t('Panggil pelayan','Call staff')}</Button></div></InlineNotice>}

              <div className={styles.menuToolbar} data-demo-target="cafe-menu-filters">
                {/* Inline Awaiting/Order Status + Animated Expanding Search Icon */}
                <div className={styles.statusSearchRow}>
                  {hasOrderNotice ? (
                    <button type="button" onClick={() => setActiveScreen('pesanan')} className={styles.orderNotice}>
                      <span className="flex items-center gap-2.5 min-w-0">
                        <ClipboardList className="h-4 w-4 text-[var(--primary-ink)] shrink-0" aria-hidden="true" />
                        <span className="font-semibold text-[13px] truncate">
                          {pendingRequests.length
                            ? t("Menunggu konfirmasi kasir", "Awaiting staff confirmation")
                            : unpaidBills.some((bill: any) => bill.hasActiveExternalAttempt)
                            ? t("Pembayaran dalam proses", "Payment in progress")
                            : unpaidBills.length
                            ? `${t("Sisa tagihan", "Balance due")} ${formatIdr(unpaidBills.reduce((sum: number, bill: any) => sum + bill.balanceIdr, 0))}`
                            : activeOrdersCount
                            ? t("Pesanan diproses", "Order in progress")
                            : t("Pesanan ditolak · lihat alasan", "Order rejected · view reason")}
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                    </button>
                  ) : (
                    <div className="flex-1 min-w-0">
                      <h1 className="font-heading font-bold text-[18px] leading-[24px] truncate">
                        <RevealText key={onlyFavorites ? 'fav' : activeCategoryId}>
                          {onlyFavorites
                            ? t('Favorit', 'Favorites')
                            : categoriesWithCounts.find((category: any) => category.id === activeCategoryId)?.name?.replace('Semua Kategori', t('Semua menu', 'All items')) || 'Menu'}
                        </RevealText>
                      </h1>
                    </div>
                  )}

                  <button
                    type="button"
                    aria-label={t('Cari menu', 'Search menu')}
                    aria-expanded={searchExpanded || Boolean(searchQuery)}
                    onClick={() => setSearchExpanded(true)}
                    className={styles.searchIconBtn}
                  >
                    <Search className="w-4 h-4" aria-hidden="true" />
                  </button>

                  <AnimatePresence>
                    {(searchExpanded || Boolean(searchQuery)) && (
                      <motion.div
                        key="expanding-search"
                        initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scaleX: 0.2 }}
                        animate={{ opacity: 1, scaleX: 1 }}
                        exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scaleX: 0.2 }}
                        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                        className={styles.searchExpandedWrap}
                      >
                        <label htmlFor="search-menu-input" className="sr-only">
                          {t('Cari menu', 'Search menu')}
                        </label>
                        <Search className="w-4 h-4 text-[var(--muted-foreground)] absolute left-3 pointer-events-none" aria-hidden="true" />
                        <input
                          ref={searchInputRef}
                          id="search-menu-input"
                          type="search"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          onBlur={() => {
                            if (!searchQuery.trim()) setSearchExpanded(false);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setSearchQuery('');
                              setSearchExpanded(false);
                              searchInputRef.current?.blur();
                            }
                          }}
                          placeholder={t('Cari menu…', 'Search menu…')}
                          className={styles.searchExpandedInput}
                        />
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setSearchQuery('');
                            setSearchExpanded(false);
                            searchInputRef.current?.blur();
                          }}
                          aria-label={t('Tutup pencarian', 'Close search')}
                          className={styles.searchCloseBtn}
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                <ChoiceStrip items={categoriesWithCounts.map((category:any)=>({ id:category.id, label:category.id==='ALL'?t('Semua', 'All'):category.name }))} value={activeCategoryId} onChange={setActiveCategoryId} ariaLabel={t("Kategori menu", "Menu categories")} variant="underline" />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                {hasOrderNotice ? (
                  <h1 className="font-heading font-semibold text-[16px] leading-[22px]">
                    <RevealText key={onlyFavorites ? 'fav' : activeCategoryId}>
                      {onlyFavorites
                        ? t('Favorit', 'Favorites')
                        : categoriesWithCounts.find((category: any) => category.id === activeCategoryId)?.name?.replace('Semua Kategori', t('Semua menu', 'All items')) || 'Menu'}
                    </RevealText>
                  </h1>
                ) : (
                  <span className="text-[13px] text-[var(--muted-foreground)] tabular-nums">
                    {filteredCatalog.length} {t('menu', 'items')}
                  </span>
                )}
                <div className="flex flex-wrap items-center gap-1">
                  <FilterToggle pressed={onlyFavorites} onPressedChange={setOnlyFavorites} className="sm:hidden">{t("Favorit", "Favorites")}</FilterToggle>
                  <FilterToggle pressed={onlyAvailable} onPressedChange={setOnlyAvailable}>{t("Tersedia saja", "Available only")}</FilterToggle>
                </div>
              </div>

              {filteredCatalog.length === 0 ? (
                <EmptyState title={t("Menu tidak ditemukan", "No menu items found")} description={t("Coba kata kunci lain atau pilih kategori yang berbeda.", "Try another search or category.")} actionLabel={t("Reset pencarian", "Reset search")} onAction={() => { setSearchQuery(''); setSearchExpanded(false); setActiveCategoryId('ALL'); setOnlyFavorites(false); setOnlyAvailable(false); }} />
              ) : (
                <div className={styles.menuGrid} role="list" aria-label="Menu"><AnimatePresence initial={false} mode="popLayout">
                  {filteredCatalog.map((item: any, itemIndex: number) => {
                    const variant = item.variants?.find((entry: any) => entry.isDefault) || item.variants?.[0];
                    const photos = item.photos?.length ? item.photos : item.photoUrl ? [item.photoUrl] : [];
                    const quantity = cart.filter((line) => line.menuItemId === item.id).reduce((total, line) => total + line.quantity, 0);
                    const favorite = favoriteIds.has(item.id);
                    return <MotionItem order={itemIndex} key={item.id} role="listitem" data-demo-target="cafe-dish" data-orderable={item.isAvailable || undefined} className={`${styles.menuCard} ${browsingWholeMenu && itemIndex === 0 && photos[0] && item.isAvailable ? styles.openingDish : ''} ${!item.isAvailable ? styles.soldOut : ''}`}>
                      <div className={styles.menuImage}>
                        {photos[0] ? <Image src={photos[0]} alt="" width={280} height={210} unoptimized loading={itemIndex < 4 ? 'eager' : 'lazy'} /> : <Coffee aria-hidden="true" className="w-8 h-8 text-[var(--primary-ink)] m-auto" />}
                        {canOrder && (
                          <div className={styles.quickAddSlot}>
                            <button
                              type="button"
                              data-demo-target="cafe-add-dish"
                              aria-label={`${t('Tambah', 'Add')} ${item.name}${quantity > 0 ? ` (${quantity})` : ''}`}
                              disabled={!item.isAvailable || busy || tableUnavailable}
                              onClick={() => handleQuickAddOrConfigure(item)}
                              className={styles.quickAddBtn}
                            >
                              {quantity > 0 ? <span>{quantity}</span> : <Plus className="w-4 h-4" aria-hidden="true" />}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className={styles.menuCardBody}>
                        <button type="button" onClick={() => openItemModal(item)} aria-label={`${t('Lihat', 'View')} ${item.name}`} className={styles.dishTitle}>{item.name}</button>
                        {item.description && <p className={styles.menuDescription}>{item.description}</p>}
                        <div className={styles.dishMetaRow}>
                          <div className="flex flex-col min-w-0">
                            <Money amount={item.minPriceIdr || variant?.priceIdr || 0} className={styles.dishPrice} />
                            {!item.isAvailable && <span className={styles.soldOutText}>{t("Habis", "Sold out")}</span>}
                          </div>
                          <button type="button" onClick={() => setLocalFavoriteIds((ids) => favorite ? ids.filter((id) => id !== item.id) : [...ids, item.id])} aria-label={`${favorite ? t('Hapus', 'Remove') : t('Simpan', 'Save')} ${item.name} ${favorite ? t('dari', 'from') : t('ke', 'to')} ${t('favorit', 'favorites')}`} aria-pressed={favorite} className={styles.favorite}><Heart className={`w-4 h-4 ${favorite ? 'fill-[var(--primary-ink)] text-[var(--primary-ink)]' : ''}`} /></button>
                        </div>
                      </div>
                    </MotionItem>;
                  })}
                </AnimatePresence></div>
              )}
              <p className="text-center text-xs text-[var(--muted-foreground)] pt-2">{formatOutletChargePolicy(snapshot?.outlet, language)}</p>
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 2: KERANJANG, IDENTITAS, LOKASI & PROMO (C03–C06)          */}
          {/* ================================================================= */}
          {screenEnabled('keranjang') && activeScreen === 'keranjang' && (
            <MotionPanel
              key="screen-keranjang"
              className="space-y-4"
            >
              {tableUnavailable && <InlineNotice tone="warning"><div className="space-y-2"><p>{tableUnavailableMessage}</p><Button variant="secondary" size="sm" disabled={!selectedTableId} onClick={() => setActiveScreen('bantuan')}>{t('Panggil pelayan','Call staff')}</Button></div></InlineNotice>}
              {cart.length === 0 ? (
                <EmptyState
                  title={t("Keranjang masih kosong", "Your cart is empty")}
                  actionLabel={t("Lihat menu", "View menu")}
                  onAction={() => setActiveScreen('menu')}
                />
              ) : (
                <div className="space-y-4">
                  <button type="button" onClick={() => setTableModalOpen(true)} className={`${styles.contextStrip} text-left cursor-pointer`}>
                    <span className="text-[var(--muted-foreground)]">{t('Jenis pesanan', 'Order type')}</span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
                      <span>{orderMode === 'DINE_IN' ? (selectedTable.id ? `${t('Makan di tempat', 'Dine in')} · ${t('Meja', 'Table')} ${selectedTable.label}` : t('Makan di tempat', 'Dine in')) : t('Bawa pulang', 'Takeaway')}</span>
                      <CheckCircle2 className="w-4 h-4 text-[var(--status-success-fg)] shrink-0" aria-hidden="true" />
                    </span>
                  </button>

                  {/* 1. Daftar Item Keranjang (Borderless minimal -/+ controls) */}
                  <section className={styles.sectionSurface}>
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                      <h2 className="font-heading text-[15px] font-semibold">
                        {t('Pesanan', 'Items')} ({cartSummary.totalQty})
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveScreen('menu')}
                        className="text-[13px] font-semibold text-[var(--primary-ink)] hover:underline cursor-pointer"
                      >
                        + {t('Tambah', 'Add')}
                      </button>
                    </div>
                    <div className="divide-y divide-[var(--border)]">
                      {cart.map((line, idx) => (
                        <motion.div
                          key={line.cartLineId}
                          layout="position"
                          className="py-3 first:pt-3 last:pb-1 flex items-start justify-between gap-2"
                        >
                          <div className="space-y-0.5 min-w-0 flex-1">
                            <p className="font-semibold text-[14px] leading-[20px] text-[var(--foreground)]">
                              {sampleName(line.menuItemId, line.itemName)}
                            </p>
                            <p className="text-[12px] leading-[17px] text-[var(--muted-foreground)]">
                              {sampleName(line.variantId, line.variantName)}
                              {line.modifierNames.length > 0
                                ? ` · ${line.modifierNames.join(', ')}`
                                : ''}
                            </p>
                            {line.note && (
                              <p className="text-[12px] text-[var(--muted-foreground)] italic">
                                &ldquo;{line.note}&rdquo;
                              </p>
                            )}
                            <div className="flex items-center gap-3 pt-1.5">
                              <Money amount={line.unitPriceIdr * line.quantity} className="font-bold text-[14px] text-[var(--foreground)]" />
                              <button
                                type="button"
                                className="text-[12px] font-semibold text-[var(--primary-ink)] inline-flex items-center gap-1 hover:underline cursor-pointer"
                                onClick={() => editCartLine(line)}
                              >
                                <Pencil className="h-3 w-3" aria-hidden="true" />
                                {t("Ubah", "Edit")}
                              </button>
                            </div>
                          </div>

                          <QuantityControl
                            variant="minimal"
                            value={line.quantity}
                            itemLabel={line.itemName}
                            onChange={(nextQty) => {
                              if (nextQty <= 0) {
                                updateCart(cart.filter((_, i) => i !== idx));
                              } else {
                                const copy = [...cart];
                                copy[idx] = { ...line, quantity: nextQty };
                                updateCart(copy);
                              }
                            }}
                          />
                        </motion.div>
                      ))}
                    </div>
                  </section>

                  {/* 2. Grab/Gojek-style Promo Trigger Row */}
                  {canUsePromos && (
                    <button
                      type="button"
                      onClick={() => {
                        setCheckoutError('');
                        setPromoCodeInput(appliedPromoCode);
                        setActiveScreen('promo');
                      }}
                      className={styles.promoTriggerRow}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Tag className="w-4 h-4 text-[var(--primary-ink)] shrink-0" aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block font-semibold text-[14px] text-[var(--foreground)] truncate">
                            {appliedPromoCode
                              ? `Promo · ${appliedPromoCode}`
                              : 'Promo'}
                          </span>
                          {activeDiscountIdr > 0 && (
                            <span className="block text-[12px] font-semibold text-[var(--status-success-fg)] tabular-nums">
                              {t('Hemat', 'Saved')} {formatIdr(activeDiscountIdr)}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 shrink-0 text-[13px] font-semibold text-[var(--primary-ink)]">
                        <span>{activeDiscountIdr > 0 ? t('Ubah', 'Change') : t('Pilih promo', 'Use promo')}</span>
                        <ChevronRight className="w-4 h-4 text-[var(--muted-foreground)]" aria-hidden="true" />
                      </span>
                    </button>
                  )}

                  {/* 3. Identitas Pemesan */}
                  <section className={`${styles.sectionSurface} space-y-3`}>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-heading text-[15px] font-semibold">{t("Nama pemesan", "Order name")}</h2>
                      {canUseLoyalty && <AnimatedSegmentedControl
                        options={[
                          { value: 'GUEST', label: t('Tamu', 'Guest') },
                          { value: 'MEMBER', label: 'Member' },
                        ]}
                        value={effectiveIdentityMode}
                        onChange={(mode) => { setIdentityMode(mode); setActiveQuote(null); }}
                        ariaLabel={t("Mode identitas pemesan", "Order identity")}
                        layoutId="customer-identity-mode"
                      />}
                    </div>

                    {effectiveIdentityMode === 'GUEST' ? (
                      <div
                        className="space-y-1"
                        data-demo-tour-prompt={
                          guestName.trim().length < 2
                            ? t('Isi nama pemesan', 'Enter your name')
                            : undefined
                        }
                      >
                        <Label htmlFor="guest-name-input" className="sr-only">
                          {t("Nama", "Name")}
                        </Label>
                        <Input
                          id="guest-name-input"
                          value={guestName}
                          onChange={(e) => { setGuestName(e.target.value); setActiveQuote(null); }}
                          placeholder={t("Masukkan nama Anda", "Enter your name")}
                        />
                      </div>
                    ) : currentMember ? (
                      <div className="flex items-center justify-between gap-3 py-1">
                        <div className="min-w-0">
                          <p className="font-semibold text-[14px] text-[var(--foreground)] truncate">
                            {currentMember.displayName}
                          </p>
                          <p className="text-[12px] text-[var(--muted-foreground)] tabular-nums">
                            {currentMember.qualifiedVisitsCount ?? 0}/5 {t('stempel loyalitas', 'loyalty stamps')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={signOutDemoMember}
                          className="text-[12px] font-semibold text-[var(--primary-ink)] hover:underline cursor-pointer shrink-0"
                        >
                          {t('Keluar', 'Sign out')}
                        </button>
                      </div>
                    ) : snapshot?.runtime?.demo && demoMembers.length > 0 ? (
                      <div className="space-y-2">
                        <p className="text-[12px] text-[var(--muted-foreground)]">
                          {t('Pilih akun member contoh untuk mencoba login & promo khusus member:', 'Choose a sample member account to try sign-in & member-only promos:')}
                        </p>
                        <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                          {demoMembers.map((m: any) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => signInDemoMember(m)}
                              className="w-full py-2.5 px-1 flex items-center justify-between gap-2 text-left hover:bg-[var(--accent-surface)]/60 transition-colors cursor-pointer"
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-[14px] text-[var(--foreground)] truncate">{m.displayName}</p>
                                <p className="text-[12px] text-[var(--muted-foreground)] tabular-nums">
                                  {m.qualifiedVisitsCount ?? 0}/5 {t('stempel', 'stamps')}
                                </p>
                              </div>
                              <span className="text-[13px] font-semibold text-[var(--primary-ink)] shrink-0">
                                {t('Masuk', 'Sign in')}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <InlineNotice tone="info">
                        <div className="space-y-2">
                          <p>{t("Masuk sebagai member belum tersedia. Anda tetap bisa melanjutkan sebagai tamu.", "Member sign-in is unavailable. You can continue as a guest.")}</p>
                          <Button variant="secondary" size="sm" onClick={() => { setIdentityMode('GUEST'); setActiveQuote(null); }}>{t("Lanjut sebagai tamu", "Continue as guest")}</Button>
                        </div>
                      </InlineNotice>
                    )}
                  </section>

                  {/* 4. Verifikasi Kehadiran Meja (when required) */}
                  {orderMode === 'DINE_IN' && !hasTableQrContext && (
                    <section className={`${styles.sectionSurface} space-y-3`}>
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="font-heading text-[15px] font-semibold">
                          {t("Verifikasi meja", "Verify table")}
                        </h2>
                        <StatusLabel
                          label={presenceVerified ? t('Terverifikasi', 'Verified') : t('Belum terverifikasi', 'Not verified')}
                          tone={presenceVerified ? 'success' : 'warning'}
                        />
                      </div>
                      <p className="text-[13px] text-[var(--muted-foreground)]">
                        {t("Izinkan lokasi atau masukkan kode meja dari staf.", "Allow location access or enter the table code from staff.")}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleCheckGpsPresence()}
                        >
                          <MapPin className="w-4 h-4" />
                          <span>{t("Cek lokasi", "Check location")}</span>
                        </Button>
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <Input
                            aria-label={t("Kode gabung meja dari staf", "Table join code from staff")}
                            value={joinCodeInput}
                            onChange={(e) => setJoinCodeInput(e.target.value)}
                            placeholder={t("Kode meja", "Table code")}
                            className="uppercase tabular-nums"
                          />
                          <Button
                            variant="secondary"
                            disabled={busy}
                            onClick={handleUseJoinCode}
                          >
                            {t("Terapkan", "Apply")}
                          </Button>
                        </div>
                      </div>
                      {presenceStatusText && (
                        <p className="text-[12px] text-[var(--muted-foreground)]">
                          {presenceStatusText}
                        </p>
                      )}
                    </section>
                  )}

                  {/* 5. Rincian Biaya */}
                  <section className={`${styles.sectionSurface} space-y-3`}>
                    <h2 className="font-heading text-[15px] font-semibold">
                      {t("Rincian pembayaran", "Payment details")}
                    </h2>
                    <PaymentBreakdown
                      subtotalIdr={activeQuote?.subtotalIdr ?? cartSummary.subtotalIdr}
                      discountIdr={activeQuote?.discountIdr ?? cartSummary.discountIdr}
                      serviceIdr={activeQuote?.serviceIdr ?? cartSummary.serviceIdr}
                      taxIdr={activeQuote?.taxIdr ?? cartSummary.taxIdr}
                      totalIdr={finalTotalIdr}
                      serviceChargeBps={cartSummary.serviceChargeBps}
                      taxBps={cartSummary.taxBps}
                      taxInclusiveDisplay={cartSummary.taxInclusiveDisplay}
                    />
                    {activeQuote && (
                      <p className="pt-2 border-t border-[var(--border)] text-[12px] text-[var(--muted-foreground)]">
                        {t('Harga berlaku hingga', 'Price valid until')}{' '}
                        {new Date(activeQuote.expiresAt).toLocaleTimeString('id-ID', {
                          timeZone: cafeConfig.timezone,
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </p>
                    )}
                  </section>

                  {effectiveIdentityMode === 'MEMBER' && !activeMemberId && (
                    <p role="status" className="text-sm text-[var(--status-warning-fg)]">
                      {snapshot?.runtime?.demo && demoMembers.length > 0
                        ? t('Pilih akun member demo atau lanjut sebagai tamu untuk memesan.', 'Choose a demo member account or continue as guest to order.')
                        : t('Pilih Lanjut sebagai tamu untuk memesan.', 'Choose Continue as guest to order.')}
                    </p>
                  )}
                  {tableUnavailable && <p role="status" className="text-sm text-[var(--status-warning-fg)]">{tableUnavailableMessage}</p>}
                  <InlineError message={checkoutError} />
                </div>
              )}
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 2B: HALAMAN PROMO (Grab/Gojek-style voucher & manual code) */}
          {/* ================================================================= */}
          {screenEnabled('promo') && activeScreen === 'promo' && (
            <MotionPanel
              key="screen-promo"
              className="space-y-4"
            >
              <section className={`${styles.sectionSurface} space-y-3`}>
                <Label htmlFor="promo-code-input" className="text-[14px] font-semibold">
                  {t('Punya kode promo?', 'Have a promo code?')}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="promo-code-input"
                    value={promoCodeInput}
                    onChange={(e) => { setPromoCodeInput(e.target.value); setCheckoutError(''); }}
                    placeholder={t("Masukkan kode promo", "Enter promo code")}
                    className="uppercase"
                  />
                  <Button
                    variant="primary"
                    disabled={busy || !promoCodeInput.trim()}
                    onClick={async () => {
                      const quote = await handleRequestQuote(promoCodeInput.trim());
                      if (quote) {
                        toast.success(t('Promo diterapkan.', 'Promo applied.'));
                        goBack();
                      }
                    }}
                  >
                    {t("Pakai", "Apply")}
                  </Button>
                </div>
                <InlineError message={checkoutError} />
                {activeDiscountIdr > 0 && (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)] text-[13px]">
                    <span className="text-[var(--status-success-fg)] font-semibold">
                      {t('Promo aktif:', 'Active promo:')} {appliedPromoCode || promoCodeInput.trim().toUpperCase()} (-{formatIdr(activeDiscountIdr)})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPromoCodeInput('');
                        setActiveQuote(null);
                        setCheckoutError('');
                        toast.success(t('Promo dihapus.', 'Promo removed.'));
                      }}
                      className="text-[12px] font-semibold text-[var(--status-danger-fg)] hover:underline cursor-pointer"
                    >
                      {t('Hapus', 'Remove')}
                    </button>
                  </div>
                )}
              </section>

              <section className="space-y-2.5">
                <h2 className="font-heading text-[15px] font-semibold">
                  {t('Promo tersedia', 'Available promos')}
                </h2>
                {(snapshot?.promotionRules || []).length === 0 ? (
                  <EmptyState
                    title={t('Belum ada promo tersedia', 'No promos available')}
                    description={t('Masukkan kode promo secara manual jika Anda memilikinya.', 'Enter a promo code above if you have one.')}
                  />
                ) : (
                  <div className="space-y-2">
                    {(snapshot?.promotionRules || []).map((p: any) => {
                      const isApplied = Boolean(appliedPromoCode) && appliedPromoCode === String(p.code || '').toUpperCase();
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            const quote = await handleRequestQuote(p.code);
                            if (quote) {
                              toast.success(t(`Promo ${p.code} diterapkan.`, `Promo ${p.code} applied.`));
                              goBack();
                            }
                          }}
                          className={`${styles.sectionSurface} w-full text-left flex items-center justify-between gap-3 cursor-pointer hover:border-[var(--primary-ink)] transition-colors ${isApplied ? 'border-[var(--primary-ink)] bg-[var(--accent-surface)]' : ''}`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <Tag className="w-3.5 h-3.5 text-[var(--primary-ink)] shrink-0" aria-hidden="true" />
                              <span className="font-bold text-[14px] text-[var(--foreground)]">{p.code}</span>
                            </div>
                            <p className="text-[13px] text-[var(--muted-foreground)]">{p.name}</p>
                          </div>
                          <span className={`shrink-0 text-[13px] font-semibold ${isApplied ? 'text-[var(--status-success-fg)]' : 'text-[var(--primary-ink)]'}`}>
                            {isApplied ? t('Dipakai', 'Applied') : t('Pakai', 'Apply')}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 3: STATUS PESANAN 3 SUMBU (C07 · Clean Mobile-First)       */}
          {/* ================================================================= */}
          {screenEnabled('pesanan') && activeScreen === 'pesanan' && (
            <MotionPanel
              key="screen-pesanan"
              className="space-y-4"
            >

              {customerOrders.length === 0 && customerRequests.length === 0 && <EmptyState title={t("Belum ada pesanan", "No orders yet")} actionLabel={t("Lihat menu", "View menu")} onAction={() => setActiveScreen('menu')} />}
              {customerRequests.filter((request: any) => ['EXPIRED', 'REJECTED', 'CANCELLED'].includes(request.state)).map((request: any) => <InlineNotice key={request.id} tone="warning"><div className="space-y-2"><p className="font-semibold">{request.state === 'EXPIRED' ? t('Pesanan kedaluwarsa', 'Order expired') : t('Pesanan dibatalkan', 'Order cancelled')}</p><p>{request.reason || request.rejectionReason || t('Pesanan belum diterima. Silakan pilih menu lagi atau hubungi staf.', 'The order was not accepted. Choose items again or contact staff.')}</p><Button variant="secondary" size="sm" onClick={() => setActiveScreen('menu')}>{t("Pilih menu lagi", "Choose more items")}</Button></div></InlineNotice>)}
              {/* Pending Order Requests waiting for staff */}
              {customerRequests.filter((r: any) => r.state === 'REQUESTED').length >
                0 && (
                <section className={`${styles.sectionSurface} space-y-2.5`}>
                  <h2 className="font-heading text-[15px] font-semibold">
                    {t("Menunggu konfirmasi kasir", "Awaiting staff confirmation")}
                  </h2>
                  <div className="divide-y divide-[var(--border)]">
                    {customerRequests
                      .filter((r: any) => r.state === 'REQUESTED')
                      .map((req: any) => {
                        const matchedQuote = (snapshot?.quotes || []).find(
                          (q: any) => q.id === req.quoteId
                        );
                        return (
                          <div key={req.id} className="py-3 first:pt-1 last:pb-1 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="min-w-0 break-words font-semibold text-[14px] text-[var(--foreground)]">
                                {t('Meja', 'Table')} {req.tableLabel} · {req.customerName}
                              </span>
                              <StatusLabel label={t("Menunggu konfirmasi", "Awaiting confirmation")} tone="warning" />
                            </div>
                            <p className="text-[13px] text-[var(--muted-foreground)]">
                              {t('Estimasi:', 'Estimate:')}{' '}
                              <Money
                                amount={matchedQuote?.totalIdr ?? req.totalIdr ?? 0}
                                className="font-semibold text-[var(--foreground)]"
                              />{' '}
                              · {t('Diajukan pukul', 'Submitted at')}{' '}
                              {new Date(req.createdAt).toLocaleTimeString(language === 'id' ? 'id-ID' : 'en', {
                            timeZone: cafeConfig.timezone,
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </p>
                          </div>
                        );
                      })}
                  </div>
                </section>
              )}

              {/* Accepted Orders with 3 Distinct Status Axes (Consistent Surface Cards) */}
              {customerOrders.length > 0 && <section className="space-y-3">
                <div className="space-y-3">
                  {customerOrders.map((ord: any) => {
                    const units = (snapshot?.orderUnits || []).filter(
                      (u: any) => u.orderId === ord.id
                    );
                    const billing = summarizeOrderBilling(ord.id, snapshot?.bills || []);

                    return (
                      <article key={ord.id} data-order-id={ord.id}
                        data-demo-fulfillment={ord.id === lastSubmittedOrderId
                          ? (units.length > 0 && units.every((unit: any) => ['DELIVERED', 'PICKED_UP', 'SERVED', 'CANCELLED'].includes(unit.fulfillmentStatus))
                            && units.some((unit: any) => unit.fulfillmentStatus !== 'CANCELLED') ? 'complete' : 'active') : undefined} className={`${styles.sectionSurface} space-y-3`}>
                        <div className={styles.orderHeaderBand}>
                          <div>
                            <p className="font-heading font-semibold text-[15px]">
                              {ord.customerName}
                            </p>
                            <p className="text-[12px] text-[var(--muted-foreground)]">
                              {ord.mode === 'DINE_IN'
                                ? t(`Meja ${ord.tableLabelSnapshot || ord.tableLabel}`, `Table ${ord.tableLabelSnapshot || ord.tableLabel}`)
                                : (ord.pickupNumber || ord.tableLabelSnapshot || ord.tableLabel)
                                  ? `${t('Bawa pulang', 'Takeaway')} · ${ord.pickupNumber || ord.tableLabelSnapshot || ord.tableLabel}`
                                  : t('Bawa pulang', 'Takeaway')}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusLabel label={t("Diterima Staf", "Accepted")} tone="active" />
                            <StatusLabel
                              label={paymentLabel(billing.paymentState)}
                              tone={billing.paymentState === 'SETTLED' ? 'success' : billing.paymentState === 'REFUND_DUE' ? 'danger' : 'warning'}
                            />
                          </div>
                        </div>

                        {billing.relatedBills.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]"><span>{billing.hasMergedBill ? t('Termasuk dalam tagihan gabungan', 'Included in a combined bill') : billing.relatedBills.length > 1 ? `${t('Dibagi menjadi', 'Split into')} ${billing.relatedBills.length} ${t('tagihan', 'bills')}` : t('Tagihan pesanan ini', 'Bill for this order')}</span><div className="flex flex-wrap items-center gap-2">{billing.hasPendingPayment && <StatusLabel label={t("Pembayaran dalam proses", "Payment in progress")} tone="info" />}{billing.relatedBills.map(bill => <Button key={bill.id} data-demo-target={ord.id === lastSubmittedOrderId ? "customer-order-bill" : undefined} variant={bill.balanceIdr > 0 ? "primary" : "secondary"} size="sm" onClick={() => { setSelectedBillId(bill.id); setActiveScreen('pembayaran'); }}>{bill.balanceIdr > 0 ? `${t('Bayar', 'Pay')} · ${formatIdr(bill.balanceIdr)}` : t('Lunas · lihat struk', 'Paid · view receipt')}</Button>)}</div></div>}

                        {/* Fulfillment per Unit (Open Hairline Rows) */}
                        <div className="divide-y divide-[var(--border)]">
                          {units.map((u: any) => (
                            <div
                              key={u.id}
                              className={styles.orderUnit}
                            >
                              <div className={styles.orderUnitDetails}>
                                <span className="font-medium text-[var(--foreground)]">
                                  1× {sampleName(u.menuItemId, u.itemNameSnapshot || u.itemName)}
                                </span>{' '}
                                <span className="text-[var(--muted-foreground)]">
                                  ({sampleName(u.variantId, u.variantNameSnapshot || u.variantName)})
                                </span>
                                <p className="text-[12px] text-[var(--muted-foreground)]">
                                  {t('Stasiun:', 'Station:')}{' '}
                                  {u.stationCode === 'BAR'
                                    ? t('Bar & Kopi', 'Bar & Coffee')
                                    : u.stationCode === 'PASTRY'
                                    ? t('Pastry & Roti', 'Pastry & Bread')
                                    : t('Dapur Utama', 'Main kitchen')}
                                  {u.note ? t(` · Catatan: "${u.note}"`, ` · Note: "${u.note}"`) : ''}
                                </p>
                              </div>

                              <StatusLabel
                                className={styles.orderUnitStatus}
                                label={
                                  ['SERVED', 'DELIVERED', 'PICKED_UP'].includes(u.fulfillmentStatus)
                                    ? (u.fulfillmentStatus === 'PICKED_UP' ? t('Sudah diambil', 'Picked up') : t('Disajikan', 'Served'))
                                    : u.fulfillmentStatus === 'READY'
                                    ? t('Siap Diambil/Antar', 'Ready for pickup or serving')
                                    : u.fulfillmentStatus === 'PREPARING'
                                    ? t('Dibuat', 'Preparing')
                                    : u.fulfillmentStatus === 'QUEUED'
                                    ? t('Dalam antrean', 'Queued')
                                    : u.fulfillmentStatus === 'CANCELLED' ? t('Dibatalkan', 'Cancelled') : t('Menunggu pembayaran', 'Awaiting payment')
                                }
                                tone={
                                  ['SERVED', 'DELIVERED', 'PICKED_UP'].includes(u.fulfillmentStatus) ||
                                  u.fulfillmentStatus === 'READY'
                                    ? 'success'
                                    : u.fulfillmentStatus === 'PREPARING' ||
                                      u.fulfillmentStatus === 'QUEUED'
                                    ? 'info'
                                    : 'warning'
                                }
                              />
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>}
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 4: PEMBAYARAN TAGIHAN & STRUK DIGITAL (C08, C09)           */}
          {/* ================================================================= */}
          {screenEnabled('pembayaran') && activeScreen === 'pembayaran' && (
            <MotionPanel
              key="screen-pembayaran"
              className="space-y-4"
            >
              {customerBills.length > 1 && (
                <SelectField
                  aria-label={t("Pilih tagihan meja", "Choose a table bill")}
                  value={selectedBill?.id || ''}
                  onChange={(e) => setSelectedBillId(e.target.value)}
                  wrapperClassName="w-full"
                >
                  {customerBills.map((b: any) => (
                    <option key={b.id} value={b.id}>
                      {billLocation(b, snapshot.visits || [], t)} · {t("Sisa", "Remaining")} {formatIdr(b.balanceIdr)} · {billOwnerName(b)}
                    </option>
                  ))}
                </SelectField>
              )}

              {customerBills.length > 1 && <InlineNotice tone="info" className="text-sm"><div className="space-y-1" aria-label={t("Ringkasan seluruh tagihan", "Summary of all bills")}><p className="font-semibold">{customerBills.length} {t('tagihan dalam kunjungan Anda', 'bills during your visit')} · {t("Sisa:", "Outstanding:")} <Money amount={customerBills.reduce((sum: number, bill: any) => sum + Math.max(0, bill.balanceIdr), 0)} /></p><p>{t("Pesanan tambahan dan tagihan yang dipisah perlu dibayar masing-masing. Pilih tagihan yang ingin Anda bayar.", "Additional orders and split bills must be paid separately. Select the bill you want to pay.")}</p></div></InlineNotice>}

              {!selectedBill && <EmptyState title={t("Belum ada tagihan", "No bills yet")} description={t("Tagihan akan muncul setelah pesanan diterima.", "A bill will appear once an order is accepted.")} actionLabel={customerOrders.length || pendingRequests.length ? t("Lihat pesanan","View orders") : t("Lihat menu","View menu")} onAction={() => setActiveScreen(customerOrders.length || pendingRequests.length ? "pesanan" : "menu")} />}
              {selectedBill && (
                <div className="space-y-5" data-customer-bill-id={selectedBill.id}
                  data-demo-payment-state={selectedBill.paymentState}>
                  {/* Single Highlighted Order-Type Callout Strip (ESB-inspired) */}
                  <div className={styles.contextStrip}>
                    <span className="text-[var(--muted-foreground)]">{t("Jenis pesanan", "Order type")}</span>
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)]">
                      <span>{selectedBillIsTakeaway ? t("Bawa pulang", "Takeaway") : t("Makan di tempat", "Dine in")}</span>
                      <CheckCircle2 className="w-4 h-4 text-[var(--status-success-fg)] shrink-0" aria-hidden="true" />
                    </span>
                  </div>

                  {/* Quiet Full-Bleed Metadata Band (Date & Bill Number · No Card Box) */}
                  <div className={styles.metaBand}>
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-[12px] text-[var(--muted-foreground)]">{t("Tanggal", "Date")}</p>
                      <p className="font-medium text-[var(--foreground)] tabular-nums">{selectedBillDateLabel || '—'}</p>
                    </div>
                    <div className={`${styles.metaRight} min-w-0 grid gap-0.5`}>
                      <p className="text-[12px] text-[var(--muted-foreground)]">{t("No. tagihan", "Bill number")}</p>
                      <div className="inline-flex items-center gap-1 max-w-full">
                        <button
                          type="button"
                          onClick={() => handleCopyText(`bill_${selectedBill.id}`, selectedBill.id)}
                          aria-label={t("Salin nomor tagihan", "Copy bill number")}
                          className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -my-2 -ml-2 text-[var(--primary-ink)] hover:opacity-80 cursor-pointer shrink-0"
                        >
                          {copiedKey === `bill_${selectedBill.id}` ? <Check className="w-3.5 h-3.5 text-[var(--status-success-fg)]" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                        </button>
                        <span className="font-semibold text-[var(--foreground)] tabular-nums break-all">{selectedBill.id}</span>
                      </div>
                    </div>
                  </div>

                  {/* Outlet & Table Info (Direct on Canvas with Line Icons) */}
                  <div className={styles.infoList}>
                    <div className={styles.infoRow}>
                      <Utensils className={styles.infoIcon} aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-[12px] text-[var(--muted-foreground)]">{t("Lokasi kedai", "Outlet location")}</p>
                        <p className="font-semibold text-[15px] text-[var(--foreground)]">{snapshot?.outlet?.name || cafeConfig.brand.name}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className={styles.infoRow}>
                        <MapPin className={styles.infoIcon} aria-hidden="true" />
                        <div className="min-w-0">
                          <p className="text-[12px] text-[var(--muted-foreground)]">{selectedBillIsTakeaway ? t("Pengambilan & pemesan", "Pickup & guest") : t("Meja & pemesan", "Table & guest")}</p>
                          <p className="font-semibold text-[15px] text-[var(--foreground)] break-words">
                            {billLocation(selectedBill, snapshot.visits || [], t)} · {billOwnerName(selectedBill)}
                          </p>
                        </div>
                      </div>
                      {orderMode === 'DINE_IN' && selectedTable.qrToken && selectedBill.shareToken && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={copiedKey === `share_${selectedBill.id}` ? t("Tersalin", "Copied") : t("Salin tautan", "Copy link")}
                          title={copiedKey === `share_${selectedBill.id}` ? t("Tersalin", "Copied") : t("Salin tautan", "Copy link")}
                          onClick={() =>
                            handleCopyText(
                              `share_${selectedBill.id}`,
                              getBillShareUrl(selectedBill)
                            )
                          }
                        >
                          {copiedKey === `share_${selectedBill.id}` ? (
                            <Check className="w-4 h-4 text-[var(--status-success-fg)]" aria-hidden="true" />
                          ) : (
                            <Share2 className="w-4 h-4 text-[var(--primary-ink)]" aria-hidden="true" />
                          )}
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Ordered Items (Flat Open List on Canvas · ESB Style) */}
                  <section className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                      <h2 className="font-heading text-[16px] font-semibold">
                        {t("Menu dipesan", "Ordered items")}
                      </h2>
                      <StatusLabel
                        label={pendingAttempt ? `${t("Menunggu","Awaiting")} ${pendingAttempt.method === "VIRTUAL_ACCOUNT" ? "VA" : pendingAttempt.method}` : paymentLabel(selectedBill.paymentState)}
                        tone={pendingAttempt ? 'info' : selectedBill.paymentState === 'SETTLED' ? 'success' : selectedBill.paymentState === 'REFUND_DUE' ? 'danger' : 'warning'}
                      />
                    </div>

                    <div className="space-y-3">
                      {groupBillUnits(selectedBill.allocatedUnits || []).map(group => (
                        <div key={group.unit.id} className="flex items-start justify-between gap-3 text-[14px] leading-[20px]">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="font-bold text-[var(--foreground)] tabular-nums shrink-0">{group.quantity}×</span>
                            <div className="min-w-0 space-y-0.5">
                              <p className="font-medium text-[var(--foreground)]">
                                {sampleName(group.unit.menuItemId, group.unit.itemNameSnapshot || group.unit.itemName)}
                                {group.unit.fulfillmentStatus === 'CANCELLED' && ` · ${t('Dibatalkan', 'Cancelled')}`}
                              </p>
                              <p className="text-[12px] text-[var(--muted-foreground)]">
                                {sampleName(group.unit.variantId, group.unit.variantNameSnapshot || group.unit.variantName)}
                                {group.unit.modifiersSummary ? ` · ${group.unit.modifiersSummary}` : ''}
                              </p>
                              {group.unit.note && <p className="text-[12px] text-[var(--muted-foreground)]">{group.unit.note}</p>}
                            </div>
                          </div>
                          <Money amount={group.grossIdr} className="font-medium text-[var(--foreground)] shrink-0" />
                        </div>
                      ))}
                    </div>
                  </section>

                  {/* Flat Totals Breakdown (No Boxed Card · Hairline Separated) */}
                  <section className="pt-4 border-t border-[var(--border)] space-y-4">
                    <PaymentBreakdown
                      subtotalIdr={selectedBill.subtotalIdr}
                      discountIdr={selectedBill.discountIdr}
                      serviceIdr={selectedBill.serviceIdr}
                      taxIdr={selectedBill.taxIdr}
                      totalIdr={selectedBill.originalTotalIdr ?? selectedBill.totalIdr ?? 0}
                      creditAdjustmentsIdr={selectedBill.creditAdjustmentsIdr}
                      verifiedReceiptsIdr={selectedBill.verifiedReceiptsIdr}
                      refundedIdr={selectedBill.refundedIdr}
                      balanceIdr={selectedBill.balanceIdr}
                      serviceChargeBps={snapshot?.outlet?.serviceChargeBps ?? 500}
                      taxBps={snapshot?.outlet?.taxBps ?? 1000}
                      taxInclusiveDisplay={Boolean(snapshot?.outlet?.taxInclusiveDisplay)}
                    />

                    {!canPayOnline && selectedBill.balanceIdr > 0 && (
                      <InlineNotice tone="info">
                        <p className="font-semibold">{t("Bayar di kasir", "Pay at the counter")}</p>
                        <p className="mt-0.5">{t("Sebutkan nama atau nomor meja.", "Give your name or table number.")}</p>
                      </InlineNotice>
                    )}

                    {canPayOnline && selectedBill.balanceIdr > 0 && (
                      <div className="pt-4 border-t border-[var(--border)] space-y-4">
                        {!pendingAttempt ? (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <AnimatedSegmentedControl options={[{ value: 'QRIS', label: 'QRIS' }, { value: 'VIRTUAL_ACCOUNT', label: t('Transfer bank', 'Bank transfer') }]} value={selectedPaymentMethod} onChange={setSelectedPaymentMethod} ariaLabel={t("Metode pembayaran", "Payment method")} layoutId="payment-method-selector" />
                              <div className="inline-flex items-center gap-2 text-sm">
                                <QrCode className="w-4 h-4 text-[var(--primary-ink)] shrink-0" aria-hidden="true" />
                                <span className="text-[var(--muted-foreground)]">{selectedPaymentMethod === 'QRIS' ? 'QRIS' : 'Virtual Account'}</span>
                                <Money amount={selectedBill.balanceIdr} className="font-bold text-[16px] text-[var(--primary-ink)]" />
                              </div>
                            </div>
                            <Button data-demo-target="customer-create-payment" variant="primary" size="lg" className="w-full" disabled={busy} onClick={async () => {
                              setPaymentFeedback('');
                              try {
                                const fingerprint = `${selectedBill.id}:${selectedBill.version}:${selectedPaymentMethod}:${selectedBill.balanceIdr}`;
                                if (paymentSubmissionRef.current?.fingerprint !== fingerprint) paymentSubmissionRef.current = { fingerprint, key: `customer_payment_${crypto.randomUUID()}` };
                                await onCommand('RECORD_PAYMENT', { billId: selectedBill.id, method: selectedPaymentMethod, amountIdr: selectedBill.balanceIdr, actorName: guestName || 'Pelanggan', createExternalAttemptOnly: true, idempotencyKey: paymentSubmissionRef.current.key });
                                paymentSubmissionRef.current = null;
                                if (snapshot?.runtime?.demo) reportDemoTourResult('customer-create-payment', selectedBill.id);
                              } catch (error: any) { setPaymentFeedback(error.message); }
                            }}>{busy ? t('Memuat…', 'Loading…') : selectedPaymentMethod === 'QRIS' ? t('Buat QRIS', 'Create QRIS') : t('Buat Virtual Account', 'Create virtual account')}</Button>
                          </>
                        ) : (
                          <section data-demo-target="customer-pending-payment" data-demo-tour-key={selectedBill.id} className="py-4 text-center space-y-4">
                            <div className="space-y-1">
                              <h3 className="font-heading text-lg font-semibold">{pendingAttempt.method === 'QRIS' ? 'QRIS' : 'Virtual Account'}</h3>
                              <p className="text-sm text-[var(--muted-foreground)]">{snapshot?.outlet?.name}</p>
                              <Money amount={pendingAttempt.expectedAmountIdr} className="block text-3xl font-bold text-[var(--primary-ink)]" />
                            </div>
                            {pendingAttempt.method === 'QRIS' && paymentQr ? (
                              <div className={styles.qrFrame}>
                                <Image src={paymentQr} width={280} height={280} unoptimized alt={paymentIsDemo ? t('Kode QR tidak dapat dibayar', 'QR code, cannot be paid') : t('Kode QRIS pembayaran', 'QRIS payment code')} className="w-full max-w-[260px] aspect-square mx-auto" />
                              </div>
                            ) : (
                              <div className="rounded-[var(--radius-control)] bg-[var(--surface-muted)] px-4 py-4 font-mono text-lg break-all">{paymentInstructions.vaNumber || t('Menyiapkan instruksi…', 'Preparing instructions…')}</div>
                            )}
                            <p className="text-sm text-[var(--muted-foreground)]">{paymentIsDemo ? t('Kode ini tidak dapat dibayar.', 'This code cannot be paid.') : t('Pindai dengan mobile banking atau e-wallet.', 'Scan with mobile banking or an e-wallet.')}</p>
                            <div><StatusLabel label={t("Menunggu pembayaran", "Awaiting payment")} tone="warning" /></div>
                            {pendingAttempt.expiresAt && <p className="text-xs text-[var(--muted-foreground)]">{t('Berlaku sampai', 'Valid until')} {new Date(pendingAttempt.expiresAt).toLocaleTimeString(language === 'id' ? 'id-ID' : 'en-US', { timeZone: cafeConfig.timezone, hour: '2-digit', minute: '2-digit' })}</p>}
                            <div className="flex flex-wrap justify-center items-center gap-2">
                              <Button variant="primary" disabled={busy} onClick={async () => { try { await onRefresh?.(); setPaymentFeedback(''); toast.success(t('Status diperbarui.', 'Status updated.')); } catch (error: any) { setPaymentFeedback(error.message); } }}>{t("Cek status", "Check status")}</Button>
                              {paymentQr && pendingAttempt.method === 'QRIS' && <a href={paymentQr} download={`QRIS-${selectedBill.id}.png`} aria-label={t("Unduh", "Download")} title={t("Unduh", "Download")} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[var(--radius-control)] text-[var(--foreground)] hover:bg-[var(--accent-surface)] transition-colors"><Download className="h-4 w-4" aria-hidden="true" /></a>}
                            </div>
                          </section>
                        )}
                        <InlineError message={paymentFeedback} />
                        {cafeConfig.payment.mode === 'both' && <p className="text-sm text-[var(--muted-foreground)]">{pendingAttempt ? t('Ingin ganti metode? Minta staf membatalkan instruksi aktif sebelum membayar di kasir.', 'To change methods, ask staff to cancel the active instructions before paying at the counter.') : t('Anda juga bisa membayar langsung di kasir.', 'You can also pay at the counter.')}</p>}
                      </div>
                    )}
                  </section>

                  {/* Digital Receipt & Print (Flat Dashed-Ruled Section · No Redundant Card) */}
                  {(selectedBill.verifiedReceiptsIdr > 0 ||
                    selectedBill.paymentState === 'SETTLED') && (
                    <section className="pt-4 border-t border-dashed border-[var(--border-strong)] space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p data-demo-target="customer-receipt" className="font-heading font-semibold text-[16px]">
                            {t("Struk Digital", "Digital receipt")}
                          </p>
                          <p className="text-[12px] text-[var(--muted-foreground)]">
                            {snapshot?.outlet?.address}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t('Cetak / Simpan struk', 'Print / Save receipt')}
                          title={t('Cetak / Simpan struk', 'Print / Save receipt')}
                          onClick={() => { setReceiptFeedback(null); try { printBillReceipt(selectedBill,snapshot,language,cafeConfig.timezone); } catch(error) { setReceiptFeedback({ billId: selectedBill.id, message: error instanceof Error ? error.message : t('Struk belum dapat dicetak.','Could not print receipt.') }); } }}
                        >
                          <Printer className="w-4 h-4 text-[var(--primary-ink)]" aria-hidden="true" />
                        </Button>
                      </div>
                      <InlineError message={receiptFeedback && receiptFeedback.billId === selectedBill.id ? receiptFeedback.message : ''} />
                      {(selectedBill.receipts || []).length > 0 && (
                        <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
                          {(selectedBill.receipts || []).map((receipt: any) => (
                            <div key={receipt.id} className="py-2.5 flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
                              <div className="space-y-0.5 min-w-0">
                                <p className="font-medium text-[var(--foreground)]">{paymentMethodLabel(receipt.method)}</p>
                                <p className="text-[12px] text-[var(--muted-foreground)] tabular-nums">
                                  {new Date(receipt.receivedAt || receipt.createdAt).toLocaleString(language === "id" ? "id-ID" : "en-GB",{timeZone:cafeConfig.timezone})}
                                </p>
                                {receipt.referenceCode && <p className="text-[12px] break-all text-[var(--muted-foreground)]">{t("Referensi:", "Reference:")} {receipt.referenceCode}</p>}
                              </div>
                              <Money amount={receipt.amountIdr} className="font-semibold text-[var(--foreground)] shrink-0" />
                            </div>
                          ))}
                        </div>
                      )}
                      {selectedBill.refundedIdr > 0 && <p className="text-sm">{t("Sudah dikembalikan:", "Refunded:")} <Money amount={selectedBill.refundedIdr} /></p>}
                      {selectedBill.balanceIdr < 0 && <InlineNotice tone="warning">{t("Pengembalian", "Refund")} <Money amount={-selectedBill.balanceIdr} /> {t("sedang menunggu penyelesaian staf.", "is awaiting staff completion.")}</InlineNotice>}
                    </section>
                  )}
                </div>
              )}
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 5: BANTUAN MEJA / PANGGIL STAF (C10 · Mobile-First)        */}
          {/* ================================================================= */}
          {screenEnabled('bantuan') && activeScreen === 'bantuan' && (
            <MotionPanel
              key="screen-bantuan"
              className="space-y-4"
            >
              <section className={`${styles.sectionSurface} space-y-4`}>
                <h2 className="font-heading text-[15px] font-semibold">
                  {selectedTable.id ? t(`Permintaan untuk Meja ${selectedTable.label}`, `Request for table ${selectedTable.label}`) : t('Pilih meja untuk menghubungi pelayan.', 'Choose a table to call staff.')}
                </h2>
                <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                  {[
                    { code: 'CALL_WAITER', label: t("Panggil pelayan", "Call staff") },
                    { code: 'REQUEST_BILL', label: t('Minta tagihan', 'Request bill') },
                    { code: 'CUTLERY_NAPKIN', label: t('Alat makan', 'Cutlery & napkins') },
                    { code: 'PACK_LEFTOVER', label: t('Bungkus makanan', 'Pack leftovers') },
                    { code: 'ORDER_ISSUE', label: t('Kendala pesanan', 'Order issue') },
                  ].map((opt) => {
                    const active = helpType === opt.code;
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        onClick={() => setHelpType(opt.code as any)}
                        className={`w-full py-3 px-2 flex items-center justify-between text-left text-[14px] transition-colors cursor-pointer ${
                          active
                            ? 'text-[var(--primary-ink)] font-semibold bg-[var(--accent-surface)]/70'
                            : 'text-[var(--foreground)] hover:bg-[var(--surface-muted)]/60 font-medium'
                        }`}
                      >
                        <span>{opt.label}</span>
                        {active && <Check className="w-4 h-4 text-[var(--primary-ink)]" />}
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="help-notes-input">{t("Catatan tambahan (opsional)", "Additional notes (optional)")}</Label>
                  <Textarea
                    id="help-notes-input"
                    rows={2}
                    value={helpNotes}
                    onChange={(e) => setHelpNotes(e.target.value)}
                    placeholder={t("Contoh: Minta 2 sendok makan dan air hangat", "Example: Request 2 spoons and warm water")}
                  />
                </div>

                <InlineError message={helpFeedback} />

                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  disabled={busy || !selectedTable.id}
                  onClick={async () => {
                    setHelpFeedback('');
                    try {
                    const res = await onCommand('SERVICE_REQUEST_ACTION', {
                      action: 'CREATE',
                      visitId: currentVisit?.id,
                      tableLabel: selectedTable.label,
                      customerName: guestName || 'Pelanggan',
                      type: helpType,
                      notes: helpNotes,
                    });
                    const out = res?.result || res;
                    toast.success(localizeSystemMessage(out?.message || t('Permintaan bantuan terkirim ke staf.', 'Your request was sent to staff.'), language));
                    setHelpNotes('');
                    } catch (error: any) { setHelpFeedback(error.message); }
                  }}
                >
                  <Bell className="w-4 h-4" />
                  <span>{t("Kirim permintaan", "Send request")}</span>
                </Button>
              </section>
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 6: WI-FI GRATIS & INFO OUTLET (C12 · Mobile-First)         */}
          {/* ================================================================= */}
          {activeScreen === 'wifi' && (
            <MotionPanel
              key="screen-wifi"
              className="space-y-4"
            >
              {snapshot?.wifiNetworks?.length > 0 && <section className={`${styles.sectionSurface} space-y-2`}>
                <h2 className="font-heading text-[15px] font-semibold">Wi-Fi</h2>
                <div className="divide-y divide-[var(--border)]">
                  {(snapshot?.wifiNetworks || []).map((w: any) => (
                    <div
                      key={w.id}
                      className="py-3 first:pt-1 last:pb-1 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[14px]">{w.label}</span>
                          <StatusLabel label={w.area} tone="info" />
                        </div>
                        <p className="text-[13px] text-[var(--muted-foreground)]">
                          SSID: <strong className="text-[var(--foreground)]">{w.ssid}</strong> ·{' '}
                          {t('Sandi:', 'Password:')}{' '}
                          <strong className="text-[var(--foreground)] tabular-nums">
                            {w.encryptedPassword}
                          </strong>
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={copiedKey === w.id ? t("Sandi Disalin", "Password copied") : t("Salin Sandi", "Copy password")}
                        title={copiedKey === w.id ? t("Sandi Disalin", "Password copied") : t("Salin Sandi", "Copy password")}
                        onClick={() => handleCopyText(w.id, w.encryptedPassword)}
                      >
                        {copiedKey === w.id ? (
                          <Check className="w-4 h-4 text-[var(--status-success-fg)]" aria-hidden="true" />
                        ) : (
                          <Copy className="w-4 h-4 text-[var(--primary-ink)]" aria-hidden="true" />
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
              </section>}

              <section className={`${styles.sectionSurface} space-y-2 text-[14px]`}>
                <h2 className="font-heading text-[15px] font-semibold">{t("Jam buka dan fasilitas", "Hours and facilities")}</h2>
                <div className="divide-y divide-[var(--border)]">
                  <div className="py-2.5 flex justify-between gap-4">
                    <span className="text-[var(--muted-foreground)]">{t("Alamat", "Address")}</span>
                    <span className="font-medium text-right">{snapshot?.outlet?.address}</span>
                  </div>
                  <div className="py-2.5 flex justify-between gap-4">
                    <span className="text-[var(--muted-foreground)]">{t("Jam operasional", "Opening hours")}</span>
                    <span className="font-medium text-right">
                      {snapshot?.outlet?.openHoursText}
                    </span>
                  </div>
                  <div className="py-2.5 flex justify-between gap-4">
                    <span className="text-[var(--muted-foreground)]">{t("Fasilitas", "Facilities")}</span>
                    <span className="font-medium text-right">
                      {snapshot?.outlet?.facilitiesText}
                    </span>
                  </div>
                  <div className="py-2.5 last:pb-1 flex justify-between gap-4">
                    <span className="text-[var(--muted-foreground)]">{t("Ketentuan biaya", "Charges")}</span>
                    <span className="font-medium text-right">
                      {formatOutletChargePolicy(snapshot?.outlet, language)}
                    </span>
                  </div>
                </div>
              </section>
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 7: MEMBER, STEMPEL LOYALITAS & ULASAN (C11 · Mobile-First) */}
          {/* ================================================================= */}
          {screenEnabled('member') && activeScreen === 'member' && (
            <MotionPanel
              key="screen-member"
              className="space-y-4"
            >
              {currentMember ? (
                <section className={`${styles.sectionSurface} space-y-3`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="font-heading text-[16px] font-bold text-[var(--foreground)]">
                          {currentMember.displayName}
                        </h2>
                        <StatusLabel label={t('Member aktif', 'Active member')} tone="success" />
                      </div>
                      <p className="text-[12px] text-[var(--muted-foreground)]">
                        {t('Akun demo · favorit dan promo member aktif otomatis', 'Demo account · favorites and member promos active')}
                      </p>
                    </div>
                    <Button variant="secondary" size="sm" onClick={signOutDemoMember}>
                      {t('Keluar', 'Sign out')}
                    </Button>
                  </div>

                  {/* Loyalty stamp progress */}
                  <div className="pt-3 border-t border-[var(--border)] space-y-2">
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="font-semibold text-[var(--foreground)]">{t('Stempel loyalitas', 'Loyalty stamps')}</span>
                      <span className="font-bold text-[var(--primary-ink)] tabular-nums">
                        {currentMember.qualifiedVisitsCount ?? 0} / 5
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-2" aria-label={t('Progres stempel loyalitas', 'Loyalty stamp progress')}>
                      {[1, 2, 3, 4, 5].map((slot) => {
                        const earned = (currentMember.qualifiedVisitsCount ?? 0) >= slot;
                        return (
                          <div
                            key={slot}
                            className={`h-10 rounded-[var(--radius-control)] flex items-center justify-center border text-[13px] font-bold tabular-nums ${
                              earned
                                ? 'bg-[var(--primary)] border-[var(--primary)] text-[var(--primary-foreground)]'
                                : 'bg-[var(--surface-muted)] border-[var(--border)] text-[var(--muted-foreground)]'
                            }`}
                          >
                            {earned ? <Check className="w-4 h-4" aria-hidden="true" /> : slot}
                          </div>
                        );
                      })}
                    </div>
                    {(currentMember.qualifiedVisitsCount ?? 0) >= 4 && (
                      <p className="text-[12px] font-medium text-[var(--status-success-fg)]">
                        {t('Kunjungan ke-5 siap! Gunakan kode MEMBERKE5 di Keranjang → Promo untuk diskon 20%.', '5th visit unlocked! Use code MEMBERKE5 in Cart → Promo for 20% off.')}
                      </p>
                    )}
                  </div>

                  {memberRewards.length > 0 && (
                    <div className="pt-3 border-t border-[var(--border)] space-y-2">
                      <p className="font-semibold text-[13px] text-[var(--foreground)]">
                        {t('Hadiah tersedia', 'Available rewards')}
                      </p>
                      <div className="space-y-1.5">
                        {memberRewards.map((reward: any) => (
                          <div
                            key={reward.id}
                            className="flex items-center gap-2.5 p-2.5 rounded-[var(--radius-control)] bg-[var(--accent-surface)] border border-[var(--border)] text-[13px]"
                          >
                            <Award className="w-4 h-4 text-[var(--primary-ink)] shrink-0" aria-hidden="true" />
                            <span className="font-medium text-[var(--foreground)]">{reward.title}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              ) : snapshot?.runtime?.demo && demoMembers.length > 0 ? (
                <section className={`${styles.sectionSurface} space-y-3`}>
                  <div className="space-y-1">
                    <h2 className="font-heading text-[15px] font-semibold">
                      {t('Masuk Member (Demo)', 'Member Sign-in (Demo)')}
                    </h2>
                    <p className="text-[13px] text-[var(--muted-foreground)]">
                      {t('Pilih akun member contoh tanpa OTP untuk mencoba stempel loyalitas, hadiah, dan promo khusus member.', 'Choose a sample member account without OTP to try loyalty stamps, rewards, and member-only promos.')}
                    </p>
                  </div>
                  <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                    {demoMembers.map((m: any) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => signInDemoMember(m)}
                        className="w-full py-3 px-1 flex items-center justify-between gap-3 text-left hover:bg-[var(--accent-surface)]/60 transition-colors cursor-pointer"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="font-semibold text-[14px] text-[var(--foreground)] truncate">{m.displayName}</p>
                          <p className="text-[12px] text-[var(--muted-foreground)] tabular-nums">
                            {m.qualifiedVisitsCount ?? 0}/5 {t('stempel', 'stamps')}
                            {(m.qualifiedVisitsCount ?? 0) >= 4 ? ` · ${t('Siap promo MEMBERKE5', 'Eligible for MEMBERKE5')}` : ''}
                          </p>
                        </div>
                        <span className="shrink-0 text-[13px] font-semibold text-[var(--primary-ink)]">
                          {t('Masuk', 'Sign in')}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : (
                <InlineNotice tone="info">
                  <p>{t("Masuk sebagai member belum tersedia. Anda tetap bisa melanjutkan sebagai tamu.", "Member sign-in is unavailable. You can continue as a guest.")}</p>
                </InlineNotice>
              )}

              <section className={`${styles.sectionSurface} space-y-3`}>
                <h2 className="font-heading text-[15px] font-semibold">{t("Ulasan", "Reviews")}</h2>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { label: t('Kepuasan', 'Satisfaction'), val: overallRating, set: setOverallRating },
                    { label: t('Rasa Menu', 'Food & drink'), val: tasteRating, set: setTasteRating },
                    { label: t('Layanan', 'Service'), val: serviceRating, set: setServiceRating },
                  ].map((r) => (
                    <div key={r.label} className="space-y-1">
                      <Label>{r.label}</Label>
                      <SelectField
                        aria-label={r.label}
                        value={r.val}
                        onChange={(e) => r.set(Number(e.target.value))}
                      >
                        {[5, 4, 3, 2, 1].map((n) => (
                          <option key={n} value={n}>
                            {n} {t('bintang', 'stars')}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                  ))}
                </div>
                <Textarea
                  rows={2}
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder={t("Tulis ulasan", "Write a review")}
                />
                <InlineError message={reviewSubmittedMsg} />
                <Button
                  variant="primary"
                  className="w-full"
                  disabled={busy}
                  onClick={async () => {
                    setReviewSubmittedMsg('');
                    if (!currentVisit || !guestName.trim()) { setReviewSubmittedMsg(t('Isi nama pemesan terlebih dahulu.', 'Enter the order name first.')); return; }
                    try {
                    await onCommand('SETTINGS_PROMO_FEEDBACK_ACTION', {
                      action: 'SUBMIT_FEEDBACK',
                      feedbackData: {
                        visitId: currentVisit?.id,
                        participantId: (snapshot?.participants || []).find((person: any) => person.visitId === currentVisit?.id && person.customerName === guestName)?.id,
                        memberId: loggedInMemberId,
                        customerName: guestName,
                        overallRating,
                        tasteRating,
                        serviceRating,
                        speedRating: 5,
                        cleanlinessRating: 5,
                        comment: commentText,
                      },
                    });
                    setCommentText('');
                    toast.success(t('Ulasan terkirim. Terima kasih.', 'Review submitted. Thank you.'));
                    } catch (error: any) { setReviewSubmittedMsg(error.message); }
                  }}
                >
                  <Star className="w-4 h-4" />
                  <span>{t("Kirim ulasan", "Submit review")}</span>
                </Button>
              </section>
            </MotionPanel>
          )}

          {/* ================================================================= */}
          {/* SCREEN 8: ANTREAN MEJA / WAITLIST (C13 · Mobile-First)            */}
          {/* ================================================================= */}
          {screenEnabled('antrean') && activeScreen === 'antrean' && (
            <MotionPanel
              key="screen-antrean"
              className="space-y-4"
            >
              <section className={`${styles.sectionSurface} space-y-3`}>
                <h2 className="font-heading text-[15px] font-semibold">{t("Ambil antrean", "Join waitlist")}</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label htmlFor="waitlist-guest-name">{t("Nama tamu", "Guest name")}</Label>
                    <Input
                      id="waitlist-guest-name" maxLength={60}
                      value={waitlistName}
                      onChange={(e) => setWaitlistName(e.target.value)}
                      placeholder={t("Nama Anda", "Your name")}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="waitlist-party-size">{t("Jumlah orang", "Party size")}</Label>
                    <Input
                      id="waitlist-party-size" step={1}
                      type="number"
                      min={1}
                      max={20}
                      value={waitlistPartySize}
                      onChange={(e) => setWaitlistPartySize(Number(e.target.value))}
                    />
                  </div>
                </div>
                <InlineError message={waitlistError} />
                <Button
                  variant="primary"
                  className="w-full"
                  disabled={busy || (waitlistName || guestName).trim().length < 2 || !Number.isInteger(waitlistPartySize) || waitlistPartySize < 1 || waitlistPartySize > 20}
                  onClick={async () => {
                    setWaitlistError('');
                    try {
                    const res = await onCommand('WAITLIST_ACTION', {
                      action: 'CREATE',
                      actorName: waitlistName || guestName || 'Pelanggan',
                      customerName: waitlistName || guestName,
                      partySize: waitlistPartySize,
                      preferredArea: waitlistArea,
                      contactPhone: waitlistPhone,
                      notes: waitlistNotes,
                    });
                    const out = res?.result || res;
                    toast.success(t(`Nomor antrean ${out?.publicSequence}.`, `Waitlist number ${out?.publicSequence}.`));
                    rememberWaitlist({ ...out, customerName: (waitlistName || guestName).trim(), partySize: waitlistPartySize });
                    if (!guestName.trim()) setGuestName(waitlistName.trim());
                    setWaitlistName('');
                    } catch (error: any) { setWaitlistError(error.message); }
                  }}
                >
                  {t("Ambil antrean", "Join waitlist")}
                </Button>
              </section>

              <section className={`${styles.sectionSurface} space-y-3`} aria-label={t("Antrean Anda", "Your place in line")}>
                <h2 className="font-heading text-[15px] font-semibold">{t("Antrean Anda", "Your place in line")}</h2>
                {waitlistTicket ? <article data-waitlist-id={waitlistTicket.id} className="space-y-3">
                  <div className={styles.contextStrip}>
                    <span className="font-semibold text-[var(--foreground)]">{t('Antrean', 'Waitlist')} #{waitlistTicket.publicSequence}</span>
                    <StatusLabel label={({ WAITING: t('Menunggu', 'Waiting'), CALLED: t('Dipanggil', 'Called'), SEATED: t('Sudah Duduk', 'Seated'), COMPLETED: t('Kunjungan selesai', 'Visit completed'), CANCELLED: t('Dibatalkan', 'Cancelled'), EXPIRED: t('Kedaluwarsa', 'Expired') } as Record<string, string>)[waitlistTicket.status] || waitlistTicket.status} tone={waitlistTicket.status === 'CALLED' ? 'warning' : ['SEATED', 'COMPLETED'].includes(waitlistTicket.status) ? 'success' : 'info'} />
                  </div>
                  <p className="text-sm">{waitlistTicket.customerName} · {waitlistTicket.partySize} {t('orang', 'people')}</p>
                  {waitlistTicket.status === 'WAITING' && <p className="text-sm text-[var(--muted-foreground)]">{waitlistTicket.holdExpired ? t('Waktu panggilan sebelumnya habis. Hubungi staf untuk pemanggilan ulang.', 'The previous call expired. Ask staff to call you again.') : t('Silakan tunggu sampai staf menyiapkan meja. Perbarui antrean untuk melihat panggilan terbaru.', 'Please wait while staff prepare a table. Refresh the waitlist for the latest call.')}</p>}
                  {waitlistTicket.status === 'CALLED' && <p className="text-sm">{t('Temui staf untuk menuju Meja', 'Meet staff to go to table')} {waitlistTicket.heldTableLabel}.{waitlistTicket.holdExpiresAt ? ` ${t('Meja ditahan hingga', 'Table held until')} ${new Date(waitlistTicket.holdExpiresAt).toLocaleTimeString(language === 'id' ? 'id-ID' : 'en-US', { timeZone: cafeConfig.timezone, hour: '2-digit', minute: '2-digit' })}.` : ''}</p>}
                  {waitlistTicket.status === 'SEATED' && <div className="space-y-2">{(snapshot?.tables || []).some((table: any) => table.id === waitlistTicket.tableId && table.qrToken) && <Button onClick={() => { const table = snapshot.tables.find((entry: any) => entry.id === waitlistTicket.tableId); window.location.assign(`/t/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}/m/${encodeURIComponent(table.qrToken)}`); }}>{t("Buka menu meja", "Open table menu")}</Button>}</div>}
                  {waitlistError && <Button variant="ghost" size="sm" onClick={() => { rememberWaitlist(null); setWaitlistError(''); }}>{t("Hapus antrean tersimpan", "Remove saved waitlist entry")}</Button>}
                </article> : <p className="text-sm text-[var(--muted-foreground)]">{t("Belum ada antrean.", "No waitlist entry yet.")}</p>}
              </section>
            </MotionPanel>
          )}
        </AnimatePresence>

        {/* Realistic Merchant Footer (only on Menu to keep sub-screens uncluttered) */}
        {activeScreen === 'menu' && (
          <footer className="mt-8 pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3 text-[12px] text-[var(--muted-foreground)]">
            <div>
              <span className="font-semibold text-[var(--foreground)]">
                {cafeConfig.brand.name}
              </span>{' '}
              · {cafeConfig.venue.address}
            </div>
            <div className={styles.footerTools}>
              <Button variant="ghost" onClick={() => setActiveScreen('wifi')}>
                <MapPin aria-hidden="true" size={16} />{t("Info kedai", "Cafe info")}
              </Button>
              {canUseTables && <Button variant="ghost" onClick={() => setActiveScreen('bantuan')}>
                <Bell aria-hidden="true" size={16} />{t("Panggil pelayan", "Call staff")}
              </Button>}
              {onOpenStaffPortal && !snapshot?.runtime?.demo && <Button variant="ghost" onClick={onOpenStaffPortal}>
                <Lock aria-hidden="true" size={16} />{t("Ruang staf dan kasir", "Staff and cashier")}
              </Button>}
            </div>
          </footer>
        )}
      </main>

      {/* ===================================================================== */}
      {/* ANIMATED STICKY BOTTOM CART BAR ON MENU VIEW (MOBILE-FIRST)           */}
      {/* ===================================================================== */}
      <AnimatePresence>
        {cartPreviewVisible && (
          <motion.div
            ref={cartPreviewRef}
            data-ui="customer-cart-bar"
            initial={shouldReduceMotion ? { opacity: 0 } : { y: 48, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={shouldReduceMotion ? { opacity: 0 } : { y: 48, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="fixed bottom-[calc(64px+env(safe-area-inset-bottom,0px))] inset-x-0 z-20 px-4 py-2 pointer-events-none"
          >
            <button
              type="button"
              data-demo-target="customer-cart"
              onClick={() => setActiveScreen('keranjang')}
              className="w-full max-w-[640px] mx-auto flex items-center justify-between gap-3 min-h-[48px] bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] rounded-full px-5 py-2.5 shadow-lg pointer-events-auto transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2 text-[14px] font-semibold">
                <ShoppingCart className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{t("Keranjang", "Cart")}</span>
                <span className="opacity-85 tabular-nums">· {cartSummary.totalQty} {t("item", "items")}</span>
              </span>
              <Money amount={cartSummary.totalIdr} className="text-[15px] font-bold text-[var(--primary-foreground)]" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ===================================================================== */}
      {/* STICKY BOTTOM CHECKOUT BAR ON CART VIEW (REPLACES BOTTOM NAV)         */}
      {/* ===================================================================== */}
      {checkoutBarVisible && (
        <div ref={checkoutBarRef} data-ui="customer-checkout-bar" className={styles.checkoutBar}>
          <div className={styles.checkoutBarInner}>
            <div className="min-w-0 flex flex-col">
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="text-[12px] font-medium text-[var(--muted-foreground)]">
                  {t('Total', 'Total')}
                </span>
                {activeDiscountIdr > 0 && preDiscountTotalIdr > finalTotalIdr && (
                  <Money
                    amount={preDiscountTotalIdr}
                    className="text-[12px] text-[var(--muted-foreground)] line-through"
                  />
                )}
              </div>
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <Money
                  amount={finalTotalIdr}
                  className="text-[17px] leading-[22px] font-bold text-[var(--foreground)]"
                />
                {activeDiscountIdr > 0 && (
                  <span className="text-[12px] font-semibold text-[var(--status-success-fg)] tabular-nums">
                    -{formatIdr(activeDiscountIdr)}
                  </span>
                )}
              </div>
            </div>

            <Button
              variant="primary"
              size="lg"
              className="shrink-0 px-6 min-h-[46px]"
              disabled={busy || tableUnavailable || (effectiveIdentityMode === 'MEMBER' && !activeMemberId)}
              data-demo-target="customer-review"
              onClick={handleReviewOrder}
            >
              {t('Pesan', 'Order')}
            </Button>
          </div>
        </div>
      )}

      {!hideBottomNav && (
        <nav className={styles.bottomNav} aria-label={t("Navigasi pelanggan", "Customer navigation")}>
          {([{ screen: 'menu', label: 'Menu', icon: BookOpenText }, { screen: 'keranjang', label: t("Keranjang", "Cart"), icon: ShoppingBag }, { screen: 'pesanan', label: t("Pesanan", "Orders"), icon: ClipboardList }, { screen: 'bantuan', label: t("Pelayan", "Staff"), icon: Bell }] as const).filter(item => screenEnabled(item.screen)).map(({ screen, label, icon: Icon }) => <button key={screen} type="button" data-demo-screen={screen} aria-current={(activeScreen === screen || (activeScreen === 'pembayaran' && screen === 'pesanan')) ? 'page' : undefined} onClick={() => setActiveScreen(screen)} className={(activeScreen === screen || (activeScreen === 'pembayaran' && screen === 'pesanan')) ? styles.navActive : ''}><Icon className="w-5 h-5" strokeWidth={1.8} /><span>{label}</span></button>)}
          <button type="button" onClick={() => setShareOpen(true)}><Share2 className="w-5 h-5" strokeWidth={1.8} /><span>{t("Bagikan menu", "Share menu")}</span></button>
        </nav>
      )}
      <DialogModal open={shareOpen} onClose={() => setShareOpen(false)} title={t("Bagikan menu", "Share menu")}>
        <div className="text-center space-y-4">
          {shareQr && <Image src={shareQr} width={320} height={320} unoptimized alt={t('Kode QR tautan menu', 'Menu link QR code')} className="w-64 h-64 mx-auto" />}

          <Button className="w-full" disabled={!shareUrl} onClick={() => handleCopyText('menu-share', shareUrl)}><Copy className="w-4 h-4" />{copiedKey === 'menu-share' ? t("Tersalin", "Copied") : t("Salin tautan", "Copy link")}</Button>
        </div>
      </DialogModal>
      <DialogModal open={confirmOrderOpen} onClose={() => setConfirmOrderOpen(false)} title={t("Cek & Kirim Pesanan", "Submit order?")}>
        <div className="space-y-5">

          <div className="flex justify-between font-semibold"><span>{cartSummary.totalQty} item</span><Money amount={activeQuote?.totalIdr ?? cartSummary.totalIdr} /></div>
          <InlineError message={checkoutError} />
          {tableUnavailable && <p role="status" className="text-sm text-[var(--status-warning-fg)]">{tableUnavailableMessage}</p>}
          <div className="flex gap-3"><Button variant="secondary" className="flex-1" onClick={() => setConfirmOrderOpen(false)}>{t("Kembali", "Back")}</Button><Button data-demo-target="customer-submit" className="flex-1" disabled={busy || !cart.length || tableUnavailable} onClick={handleSubmitOrderRequest}>{busy ? 'Mengirim…' : t("Kirim pesanan", "Submit order")}</Button></div>
        </div>
      </DialogModal>

      {/* ===================================================================== */}
      {/* MODAL 1: PROFILE, ORDERS, PAYMENT & TABLE SERVICES MENU (Less Cards)  */}
      {/* ===================================================================== */}
      <DialogModal
        open={profileDrawerOpen}
        onClose={() => setProfileDrawerOpen(false)}
        title={t("Lainnya", "More")}
      >
        <div className="space-y-2">
          {/* Customer Identity Header (Unboxed with Hairline Bottom Divider) */}
          <div className="pb-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
            <div>
              <p className="font-heading font-semibold text-[15px]">{currentMember?.displayName || guestName || t("Pelanggan baru", "New customer")}</p>
              <p className="text-[12px] text-[var(--muted-foreground)]">
                {orderMode === 'DINE_IN'
                  ? selectedTable.id ? `Meja ${selectedTable.label} · ${selectedTable.areaName}` : cafeConfig.venue.address
                  : t("Bawa pulang", "Takeaway")}
              </p>
            </div>
            {canUseLoyalty && <StatusLabel label={currentMember ? `${currentMember.qualifiedVisitsCount ?? 0}/5 ${t('stempel', 'stamps')}` : t('Tamu', 'Guest')} tone={currentMember ? 'active' : 'neutral'} />}
          </div>

          {/* Clean Hairline Tap Rows (No outer box border!) */}
          <div className="divide-y divide-[var(--border)]">
            {[
              {
                id: 'pesanan' as CustomerScreenView,
                label: t("Pesanan", "Orders"),
                desc: t("Status pesanan", "Order status"),
                badge: activeOrdersCount > 0 ? `${activeOrdersCount} ${t('Aktif', 'active')}` : undefined,
                icon: Utensils,
              },
              {
                id: 'pembayaran' as CustomerScreenView,
                label: t("Pembayaran", "Payment"),
                desc: t("QRIS dan struk", "QRIS and receipt"),
                badge:
                  unpaidBills.length > 0
                    ? formatIdr(unpaidBills[0].balanceIdr)
                    : customerBills.some((bill: any) => bill.paymentState === "SETTLED") ? t("Lunas / Struk", "Paid / receipt") : undefined,
                icon: Receipt,
              },
              {
                id: 'keranjang' as CustomerScreenView,
                label: t("Keranjang", "Cart"),
                desc: t("Ubah pesanan", "Edit order"),
                badge: `${cartSummary.totalQty} item`,
                icon: ShoppingCart,
              },
              {
                id: 'bantuan' as CustomerScreenView,
                label: t("Panggil pelayan", "Call staff"),
                desc: t("Bantuan meja", "Table assistance"),
                icon: Bell,
              },
              {
                id: 'member' as CustomerScreenView,
                label: 'Member',
                desc: t("Voucher & ulasan", "Vouchers & reviews"),
                icon: Award,
              },
              {
                id: 'wifi' as CustomerScreenView,
                label: t("Info kedai", "Cafe info"),
                desc: t("Info outlet", "Outlet information"),
                icon: Wifi,
              },
              {
                id: 'antrean' as CustomerScreenView,
                label: t("Antrean meja", "Table waitlist"),
                desc: t("Daftar antrean", "Waitlist"),
                icon: Clock,
              },
            ].filter(item => screenEnabled(item.id)).map((item) => {
              const Icon = item.icon;
              return (
                <motion.button
                  key={item.id}
                  type="button"
                  whileTap={{ scale: 0.99 }}
                  onClick={() => navigateFromDrawer(item.id)}
                  className="w-full py-2.5 px-1 flex items-center justify-between gap-2.5 text-left hover:bg-[var(--accent-surface)]/50 transition-colors cursor-pointer rounded-[6px]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Icon className="w-4 h-4 text-[var(--primary-ink)] shrink-0" />
                    <div className="min-w-0">
                      <p className="font-semibold text-[14px] leading-[19px] text-[var(--foreground)]">
                        {item.label}
                      </p>

                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.badge && (
                      <span className="px-2 py-0.5 rounded-[6px] bg-[var(--accent-surface)] text-[var(--primary-ink)] text-[12px] font-semibold tabular-nums">
                        {item.badge}
                      </span>
                    )}
                    <ChevronRight className="w-4 h-4 text-[var(--muted-foreground)]" />
                  </div>
                </motion.button>
              );
            })}
          </div>

          {/* Subtle Staff / Cashier Portal Link at the bottom */}
          {onOpenStaffPortal && !snapshot?.runtime?.demo && (
            <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between gap-2">
              <span className="text-[12px] text-[var(--muted-foreground)]">
                {t("Staf kedai", "Cafe staff")}
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setProfileDrawerOpen(false);
                  onOpenStaffPortal();
                }}
              >
                <Lock className="w-3.5 h-3.5" />
                <span>{t("Portal staf", "Staff portal")}</span>
              </Button>
            </div>
          )}
        </div>
      </DialogModal>

      {/* ===================================================================== */}
      {/* MODAL 2: PILIH MEJA ATAU MODE PESANAN (DINE-IN / TAKEAWAY)            */}
      {/* ===================================================================== */}
      <DialogModal
        open={tableModalOpen}
        onClose={() => setTableModalOpen(false)}
        title={t("Meja & layanan", "Table and service")}
      >
        <div className="space-y-4">
          {canOrder && <div className="space-y-1.5">
            <Label>{t("Pilih jenis layanan", "Choose service")}</Label>
            <AnimatedSegmentedControl
              options={[
                { value: 'DINE_IN', label: t("Makan di tempat", "Dine in") },
                { value: 'TAKEAWAY', label: t("Bawa pulang", "Takeaway") },
              ]}
              value={orderMode}
              onChange={(mode) => { setOrderMode(mode); setActiveQuote(null); setPresenceVerified(false); }}
              ariaLabel={t("Mode layanan pesanan", "Order service mode")}
              layoutId="order-mode-segmented"
              className="w-full grid grid-cols-2"
            />
          </div>}

          {orderMode === 'DINE_IN' && (
            <div className="space-y-1.5">
              <Label htmlFor="modal-select-table">{t("Pilih meja", "Choose a table")}</Label>
              <SelectField
                id="modal-select-table"
                value={selectedTable.physicalState === 'OUT_OF_SERVICE' ? '' : selectedTable.id}
                onChange={(e) => { setSelectedTableId(e.target.value); setActiveQuote(null); setPresenceVerified(false); }}
              >
                <option value="" disabled>{t("Pilih meja", "Choose a table")}</option>
                {(snapshot?.tables || [])
                  .filter((t: any) => t.physicalState !== 'OUT_OF_SERVICE')
                  .map((table: any) => (
                    <option key={table.id} value={table.id} disabled={!canChooseCustomerTable(table)}>
                      {t('Meja', 'Table')} {table.label} · {table.areaName} ({table.capacity} {t('kursi', 'seats')}){!canChooseCustomerTable(table) && ` · ${t('Tidak tersedia', 'Unavailable')}`}
                    </option>
                  ))}
              </SelectField>
            </div>
          )}

          {tableUnavailable && canOrder && <p role="status" className="text-sm text-[var(--status-warning-fg)]">{tableUnavailableMessage}</p>}
          <Button
            variant="primary"
            className="w-full"
            data-demo-target="customer-service-save"
            onClick={() => setTableModalOpen(false)}
            disabled={tableUnavailable}
          >
            {t("Simpan pilihan", "Save selection")}
          </Button>
        </div>
      </DialogModal>

      {/* ===================================================================== */}
      {/* MODAL 3: MULTI-PHOTO ITEM GALLERY (SLIDING CAROUSEL) & CUSTOMIZATION  */}
      {/* ===================================================================== */}
      <DialogModal
        open={Boolean(configuringItem)}
        onClose={() => setConfiguringItem(null)}
        title={configuringItem?.name || t('Detail Menu', 'Menu details')}
      >
        {configuringItem && (
          <div className="space-y-4">
            {/* Reusable Animated Image Carousel with Directional Slide & Swipe */}
            {configuringPhotos.length > 0 && (
              <ImageCarousel
                photos={configuringPhotos}
                altPrefix={configuringItem.name}
                activeIndex={activePhotoIndex}
                onIndexChange={setActivePhotoIndex}
              />
            )}

            <p className="text-[14px] text-[var(--muted-foreground)]">
              {configuringItem.description}
            </p>

            {/* Variants Selection (Clean Hairline Rows) */}
            <div className="space-y-1.5" data-demo-tour-prompt={!(configuringItem.variants || []).some((v: any) => v.id === selectedVariantId && v.availableToSell >= itemQuantity)
              ? t("Pilih varian yang tersedia", "Choose an available size") : undefined}>
              <p className="font-semibold text-[14px]">{t("Varian", "Variant")}</p>
              <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                {(configuringItem.variants || []).map((v: any) => {
                  const disabled = v.availableToSell <= 0;
                  const active = selectedVariantId === v.id;
                  return (
                    <label
                      key={v.id}
                      className={`flex items-center justify-between py-2.5 px-2 cursor-pointer transition-colors ${
                        active ? 'bg-[var(--accent-surface)]/70 font-semibold' : ''
                      } ${disabled ? 'opacity-50 pointer-events-none' : ''}`}
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          type="radio"
                          name="variant-select"
                          checked={active}
                          disabled={disabled}
                          onChange={() => setSelectedVariantId(v.id)}
                          className="w-4 h-4 accent-[var(--primary-ink)]"
                        />
                        <span className="text-[14px]">{v.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {disabled && <StatusLabel label="Habis" tone="danger" />}
                        <Money amount={v.priceIdr} className="font-semibold text-[14px]" />
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Modifier Groups (Clean Hairline Rows) */}
            {(configuringItem.modifierGroups || []).map((grp: any) => (
              <div key={grp.id} className="space-y-1.5 pt-2" data-demo-tour-prompt={grp.required && (grp.options || []).filter((option: any) => selectedModOptionIds.includes(option.id)).length < grp.minSelect
                ? t(`Pilih ${grp.name.replace(/\s*\(Wajib\)/i, '')}`, `Choose ${grp.name}`) : undefined}>
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-[14px]">{grp.name.replace(/\s*\(Wajib\)/i, '')}</p>
                  <span className="text-[12px] text-[var(--muted-foreground)]">
                    {grp.required
                      ? language === 'id' ? `Wajib (Pilih ${grp.minSelect})` : `Required (Choose ${grp.minSelect})`
                      : language === 'id' ? `Opsional (Maks ${grp.maxSelect})` : `Optional (Max ${grp.maxSelect})`}
                  </span>
                </div>
                <div className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
                  {(grp.options || []).map((opt: any) => {
                    const isRadio = grp.maxSelect === 1 && grp.required;
                    const checked = selectedModOptionIds.includes(opt.id);
                    return (
                      <label
                        key={opt.id}
                        className={`flex items-center justify-between py-2.5 px-2 cursor-pointer transition-colors ${
                          checked ? 'bg-[var(--accent-surface)]/70 font-medium' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <input
                            type={isRadio ? 'radio' : 'checkbox'}
                            name={`modgrp-${grp.id}`}
                            checked={checked}
                            onChange={() => {
                              if (isRadio) {
                                const otherGroupIds = (grp.options || []).map((o: any) => o.id);
                                setSelectedModOptionIds([
                                  ...selectedModOptionIds.filter(
                                    (id) => !otherGroupIds.includes(id)
                                  ),
                                  opt.id,
                                ]);
                              } else if (checked) {
                                setSelectedModOptionIds(
                                  selectedModOptionIds.filter((id) => id !== opt.id)
                                );
                              } else {
                                setSelectedModOptionIds([...selectedModOptionIds, opt.id]);
                              }
                            }}
                            className="w-4 h-4 accent-[var(--primary-ink)]"
                          />
                          <span className="text-[14px]">{opt.name}</span>
                        </div>
                        {opt.priceIdr > 0 && (
                          <Money
                            amount={opt.priceIdr}
                            signed
                            className="text-[13px] text-[var(--muted-foreground)]"
                          />
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}

            {/* Ordering controls stay out of catalog-only detail sheets. */}
            {canOrder && <><div className="space-y-1.5 pt-2">
              <Label htmlFor="item-note-input">{t("Catatan (opsional)", "Notes (optional)")}</Label>
              <Input
                id="item-note-input"
                maxLength={200}
                value={itemNote}
                onChange={(e) => setItemNote(e.target.value)}
                placeholder={t("Contoh: Es dipisah, disajikan hangat", "Example: Ice on the side, serve warm")}
              />
            </div>

            <InlineError message={tableUnavailable ? t('Meja ini belum siap menerima pesanan. Minta bantuan pelayan.', 'This table is not ready for orders. Ask staff for help.') : modalError} />

            {(configuringItem.modifierGroups || []).some((group: any) => group.required && (group.options || []).filter((option: any) => selectedModOptionIds.includes(option.id)).length < group.minSelect) && <p className="text-sm text-[var(--status-warning-fg)]">{t('Lengkapi pilihan wajib untuk menambahkan menu.','Complete required options to add this item.')}</p>}
            {/* Modal Footer: Quantity + Add to Cart */}
            <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between gap-3">
              <QuantityControl
                variant="minimal"
                value={itemQuantity}
                min={1}
                max={20}
                itemLabel={configuringItem.name}
                onChange={setItemQuantity}
              />
              <Button variant="primary" className="flex-1" disabled={tableUnavailable || !configuringItem.isAvailable || !(configuringItem.variants || []).some((v: any) => v.id === selectedVariantId && v.availableToSell >= itemQuantity) || (configuringItem.modifierGroups || []).some((group: any) => { const count = (group.options || []).filter((option: any) => selectedModOptionIds.includes(option.id)).length; return count < (group.required ? group.minSelect : 0) || count > group.maxSelect; })} data-demo-target="customer-add" onClick={handleConfirmModalAdd}>
                {!configuringItem.isAvailable ? t('Stok habis', 'Sold out') : editingLineId ? t('Simpan perubahan', 'Save changes') : t('Tambah ke keranjang', 'Add to cart')}
              </Button>
            </div></>}
            {!canOrder && <p className="text-sm text-[var(--muted-foreground)] border-t border-[var(--border)] pt-4">{t("Untuk memesan menu ini, sampaikan pilihan Anda kepada staf di kasir.", "To order this item, tell the staff at the counter.")}</p>}
          </div>
        )}
      </DialogModal>
    </div>
  );
}

