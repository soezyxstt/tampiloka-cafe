import { CapabilityError } from '../domain/capabilities.ts';
import type { CafeStaffRole } from './tampiloka-identity.ts';

/**
 * Explicit command-level RBAC matrix for Cafe staff operations.
 * Ensures Kitchen cannot record payments or alter menu prices,
 * and Cashier cannot modify outlet settings or pricing.
 */
export const STAFF_COMMAND_ROLES: Record<string, readonly CafeStaffRole[]> = {
  // Ordering & POS intake
  CREATE_QUOTE: ['owner', 'admin', 'manager', 'cashier', 'staff'],
  SUBMIT_ORDER_REQUEST: ['owner', 'admin', 'manager', 'cashier', 'staff'],
  ACCEPT_ORDER_REQUEST: ['owner', 'admin', 'manager', 'cashier', 'staff'],
  REJECT_ORDER_REQUEST: ['owner', 'admin', 'manager', 'cashier'],

  // Kitchen fulfillment transitions
  TRANSITION_UNITS: ['owner', 'admin', 'manager', 'kitchen', 'cashier'],

  // Billing, cash shift & payments
  SPLIT_BILL: ['owner', 'admin', 'manager', 'cashier'],
  MERGE_BILLS: ['owner', 'admin', 'manager', 'cashier'],
  RECORD_PAYMENT: ['owner', 'admin', 'manager', 'cashier'],
  SETTLE_OR_CANCEL_ATTEMPT: ['owner', 'admin', 'manager', 'cashier'],
  CASH_SHIFT_ACTION: ['owner', 'admin', 'manager', 'cashier'],

  // Floor / Table / Service operations
  TABLE_OR_VISIT_ACTION: ['owner', 'admin', 'manager', 'cashier', 'staff'],
  WAITLIST_ACTION: ['owner', 'admin', 'manager', 'cashier', 'staff'],
  SERVICE_REQUEST_ACTION: ['owner', 'admin', 'manager', 'cashier', 'staff'],

  // High-privilege management actions (prices, refunds, floor plan, settings)
  CANCEL_UNIT_OR_REFUND: ['owner', 'admin', 'manager'],
  MENU_STOCK_ACTION: ['owner', 'admin', 'manager'],
  FLOOR_PLAN_ACTION: ['owner', 'admin', 'manager'],
  SETTINGS_PROMO_FEEDBACK_ACTION: ['owner', 'admin', 'manager'],
};

export function getAllowedRolesForStaffCommand(command: string): CafeStaffRole[] {
  const roles = STAFF_COMMAND_ROLES[command];
  return roles ? [...roles] : ['owner', 'admin'];
}

export function assertStaffCommandAuthorized(command: string, role: CafeStaffRole): void {
  const allowed = STAFF_COMMAND_ROLES[command];
  if (!allowed) {
    throw new CapabilityError(
      'STAFF_COMMAND_FORBIDDEN',
      `Perintah ${command} tidak diizinkan untuk peran ${role}.`,
      403,
    );
  }
  if (!allowed.includes(role)) {
    throw new CapabilityError(
      'STAFF_ROLE_FORBIDDEN',
      `Peran ${role} tidak memiliki izin untuk menjalankan ${command}.`,
      403,
    );
  }
}
