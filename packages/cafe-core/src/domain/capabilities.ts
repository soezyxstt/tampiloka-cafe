/** Package gates are separate from authentication. The bundled runtime is a demo. */
export type Surface = 'customer' | 'staff';

export class CapabilityError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 403) {
    super(message);
    this.name = 'CapabilityError';
    this.code = code;
    this.status = status;
  }
}

export function supervisesOperations(role: unknown) {
  return role === 'OWNER' || role === 'MANAGER';
}

const operationalWrites = new Set([
  'CREATE_QUOTE', 'SUBMIT_ORDER_REQUEST', 'ACCEPT_ORDER_REQUEST', 'REJECT_ORDER_REQUEST',
  'TRANSITION_UNITS', 'SPLIT_BILL', 'MERGE_BILLS', 'CANCEL_UNIT_OR_REFUND',
  'RECORD_PAYMENT', 'SETTLE_OR_CANCEL_ATTEMPT', 'TABLE_OR_VISIT_ACTION',
  'FLOOR_PLAN_ACTION', 'WAITLIST_ACTION', 'SERVICE_REQUEST_ACTION',
]);

export function assertCommandAllowed(
  command: string,
  payload: Record<string, unknown>,
  context: { modules: readonly string[]; surface: Surface; demo: boolean },
): void {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CapabilityError('INVALID_REQUEST', 'Data permintaan harus berupa objek.', 400);
  }
  const has = (name: string) => context.modules.includes(name);
  const requireAny = (...names: string[]) => {
    if (!names.some(has)) throw new CapabilityError('MODULE_DISABLED', 'Fitur ini tidak aktif dalam paket kafe ini.');
  };
  const staff = () => {
    if (context.surface !== 'staff') throw new CapabilityError('STAFF_SURFACE_REQUIRED', 'Tindakan ini tersedia di ruang staf.');
  };

  const departureException = command === 'TABLE_OR_VISIT_ACTION' && payload.action === 'DEPART_VISIT_EXCEPTION';
  // Rejecting a pending request and cancelling/refunding a unit are supervisory
  // decisions, not day-to-day operational writes: command-rbac grants them to
  // owner/admin/manager (reject also to cashier), so the read-only supervision
  // gate must not contradict that matrix.
  if (context.surface === 'staff' && supervisesOperations(payload.actorRole) && operationalWrites.has(command)
      && !(command === 'WAITLIST_ACTION' && payload.action === 'GET_STATUS')
      && command !== 'REJECT_ORDER_REQUEST' && command !== 'CANCEL_UNIT_OR_REFUND') {
    throw new CapabilityError('READ_ONLY_ROLE', 'Bagian operasional ini hanya dapat dilihat oleh pemilik dan manajer.');
  }
  if (command === 'MENU_STOCK_ACTION' && context.surface === 'staff' && !supervisesOperations(payload.actorRole)) {
    if (!['CASHIER', 'BAR', 'KITCHEN'].includes(String(payload.actorRole)) || payload.action !== 'TOGGLE_SOLD_OUT') {
      throw new CapabilityError('ROLE_REQUIRED', 'Perubahan katalog ini memerlukan akses pemilik atau manajer.');
    }
  }

  switch (command) {
    case 'CREATE_PRESENCE_CHALLENGE':
    case 'VERIFY_PRESENCE':
      requireAny('ordering');
      break;
    case 'CREATE_QUOTE':
    case 'SUBMIT_ORDER_REQUEST':
      requireAny(context.surface === 'staff' ? 'cashier' : 'ordering');
      if (payload.manualDiscountIdr !== undefined && Number(payload.manualDiscountIdr) !== 0) {
        staff();
        requireAny('cashier');
      }
      if (payload.promoCode) requireAny('marketing');
      if (payload.memberId) requireAny('loyalty');
      break;
    case 'ACCEPT_ORDER_REQUEST':
    case 'REJECT_ORDER_REQUEST':
      staff();
      requireAny('ordering', 'cashier');
      break;
    case 'TRANSITION_UNITS':
      staff();
      // Small packages still need to finish orders even without a dedicated kitchen screen.
      requireAny('kitchen', 'ordering', 'cashier');
      break;
    case 'SPLIT_BILL':
    case 'MERGE_BILLS':
    case 'CANCEL_UNIT_OR_REFUND':
    case 'CASH_SHIFT_ACTION':
      staff();
      requireAny('cashier');
      break;
    case 'RECORD_PAYMENT':
      if (payload.method === 'QRIS' || payload.method === 'VIRTUAL_ACCOUNT') {
        requireAny('payments');
        if (!payload.createExternalAttemptOnly) staff();
      } else if (payload.method === 'CASH' || payload.method === 'MANUAL_TRANSFER') {
        staff();
        requireAny('cashier');
      } else if (payload.method === 'EXTERNAL_COUNTER') {
        staff();
        requireAny('ordering');
        if (has('cashier') || has('payments')) throw new CapabilityError('MODULE_DISABLED', 'Catat pembayaran melalui modul pembayaran yang aktif.');
      } else {
        throw new CapabilityError('INVALID_PAYMENT_METHOD', 'Metode pembayaran tidak valid.', 422);
      }
      break;
    case 'SETTLE_OR_CANCEL_ATTEMPT':
      requireAny('payments');
      if (!context.demo) throw new CapabilityError('LIVE_ADAPTER_REQUIRED', 'Konfirmasi pembayaran memerlukan penyedia pembayaran yang terverifikasi.', 503);
      break;
    case 'TABLE_OR_VISIT_ACTION':
      staff();
      if (departureException && !supervisesOperations(payload.actorRole)) {
        throw new CapabilityError('MANAGER_REQUIRED', 'Pulang dengan masalah terbuka harus disahkan manajer atau pemilik.');
      }
      // Minimal ordering and POS packages still finish visits without a floor plan.
      if (payload.action === 'DEPART_VISIT' || payload.action === 'DEPART_VISIT_EXCEPTION') requireAny('tables', 'cashier', 'ordering');
      else requireAny('tables');
      break;
    case 'FLOOR_PLAN_ACTION':
      staff();
      requireAny('tables');
      break;
    case 'WAITLIST_ACTION':
      requireAny('tables');
      if (payload.action !== 'CREATE' && payload.action !== 'GET_STATUS') staff();
      break;
    case 'SERVICE_REQUEST_ACTION':
      requireAny('tables');
      if (payload.action !== 'CREATE' && payload.action !== 'JOIN') staff();
      break;
    case 'MENU_STOCK_ACTION':
      staff();
      requireAny('catalog', 'cashier');
      break;
    case 'SETTINGS_PROMO_FEEDBACK_ACTION':
      if (payload.action === 'TOGGLE_FAVORITE') {
        requireAny('loyalty');
      } else if (payload.action === 'SUBMIT_FEEDBACK') {
        requireAny('marketing');
      } else if (payload.action === 'CREATE_PROMO' || payload.action === 'REPLY_FEEDBACK') {
        staff();
        requireAny('marketing');
      } else if (payload.action === 'UPDATE_OUTLET_POLICY') {
        staff();
        requireAny('ordering', 'cashier', 'tables', 'marketing');
      } else {
        throw new CapabilityError('UNKNOWN_ACTION', 'Tindakan pengaturan tidak dikenal.', 400);
      }
      break;
    case 'RESET_DEMO_DATA':
      staff();
      if (!context.demo) throw new CapabilityError('DEMO_ONLY', 'Reset hanya tersedia untuk data demo.');
      break;
    case 'AUTH_FIREBASE_USER':
      throw new CapabilityError('LIVE_ADAPTER_REQUIRED', 'Sambungkan autentikasi server sebelum memakai akun nyata.', 503);
    default:
      throw new CapabilityError('UNKNOWN_COMMAND', 'Tindakan tidak dikenal.', 400);
  }
}

/** Remove disabled modules from a demo snapshot, including direct API responses. */
export function filterSnapshotByModules<T extends Record<string, unknown>>(snapshot: T, modules: readonly string[]): T {
  const filtered = { ...snapshot };
  const has = (name: string) => modules.includes(name);
  const omitData = (fields: string[]) => {
    for (const field of fields) (filtered as Record<string, unknown>)[field] = [];
  };
  if (!has('catalog') && !has('cashier')) omitData(['catalog', 'categories', 'stockPools', 'stockMovements']);
  if (!has('ordering') && !has('cashier')) {
    omitData(['quotes', 'orderRequests', 'orders', 'orderUnits', 'bills']);
    if (!has('tables')) omitData(['visits', 'participants', 'joinCodes']);
  }
  if (!has('payments')) (filtered as Record<string, unknown>).paymentAccount = null;
  if (!has('tables')) omitData(['rooms', 'layoutVersions', 'serviceRequests', 'waitlistEntries']);
  // QR table identity remains available for catalog and ordering without a floor-plan package.
  if (!has('loyalty')) omitData(['members', 'rewardEntitlements']);
  if (!has('marketing')) omitData(['promotionRules', 'feedbackEntries']);
  if (!has('cashier') && !has('dashboard')) omitData(['cashShifts', 'cashMovements', 'reconciliationCases']);
  if (!has('cashier') && !has('ordering') && !has('tables') && !has('marketing')) {
    omitData(['staffRoles', 'staffAssurances', 'auditEvents', 'importBatches']);
  }
  return filtered;
}
