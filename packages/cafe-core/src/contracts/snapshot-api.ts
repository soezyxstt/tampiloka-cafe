import { z } from 'zod';
import { CapabilityError } from '../domain/capabilities.ts';

export const OrderModeSchema = z.enum(['DINE_IN', 'TAKEAWAY']);

export const QuoteItemSchema = z.object({
  menuItemId: z.string().min(1),
  variantId: z.string().min(1),
  modifierOptionIds: z.array(z.string()).default([]),
  note: z.string().max(240).default(''),
  quantity: z.number().int().min(1).max(99),
});

export const CreateQuotePayloadSchema = z.object({
  principalId: z.string().min(1).max(120),
  mode: OrderModeSchema,
  tableId: z.string().min(1).optional(),
  memberId: z.string().min(1).optional(),
  promoCode: z.string().max(64).optional(),
  manualDiscountIdr: z.number().int().min(0).optional(),
  items: z.array(QuoteItemSchema).min(1).max(50),
});

export const VerifyPresencePayloadSchema = z.object({
  principalId: z.string().min(1).max(120),
  nonce: z.string().min(1).max(160).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  accuracyMeters: z.number().finite().nonnegative().max(10_000).optional(),
  joinCode: z.string().trim().min(1).max(64).optional(),
  staffOverrideBy: z.string().trim().min(1).max(120).optional(),
});

export const SubmitOrderRequestPayloadSchema = z.object({
  quoteId: z.string().min(1),
  principalId: z.string().min(1).max(120),
  memberId: z.string().min(1).optional(),
  customerName: z.string().trim().min(2).max(60),
  mode: OrderModeSchema,
  tableId: z.string().min(1).optional(),
  presenceVerified: z.boolean().default(false),
  tableQrToken: z.string().optional(),
  idempotencyKey: z.string().min(1).max(160),
});

export const AcceptOrderRequestPayloadSchema = z.object({
  orderRequestId: z.string().min(1),
  actorName: z.string().min(1).optional(),
  actorRole: z.string().min(1).optional(),
  paymentPolicyOverride: z.enum(['PREPAY', 'PAY_LATER']).optional(),
});

export const TransitionUnitsPayloadSchema = z.object({
  unitIds: z.array(z.string().min(1)).min(1).max(200),
  targetStatus: z.enum(['PREPARING', 'READY', 'DELIVERED', 'PICKED_UP']),
  actorName: z.string().min(1).optional(),
  actorRole: z.string().min(1).optional(),
});

export const RecordPaymentPayloadSchema = z.object({
  billId: z.string().min(1),
  method: z.enum(['CASH', 'QRIS', 'VIRTUAL_ACCOUNT', 'MANUAL_TRANSFER', 'EXTERNAL_COUNTER']),
  amountIdr: z.number().int().positive(),
  tenderedIdr: z.number().int().nonnegative().optional(),
  referenceCode: z.string().max(120).optional(),
  idempotencyKey: z.string().min(1).max(160).optional(),
  actorName: z.string().min(1).optional(),
  createExternalAttemptOnly: z.boolean().optional(),
});

const COMMAND_SCHEMAS: Record<string, z.ZodTypeAny> = {
  VERIFY_PRESENCE: VerifyPresencePayloadSchema,
  CREATE_QUOTE: CreateQuotePayloadSchema,
  SUBMIT_ORDER_REQUEST: SubmitOrderRequestPayloadSchema,
  ACCEPT_ORDER_REQUEST: AcceptOrderRequestPayloadSchema,
  TRANSITION_UNITS: TransitionUnitsPayloadSchema,
  RECORD_PAYMENT: RecordPaymentPayloadSchema,
};

export function validateCommandPayload<T = Record<string, unknown>>(
  command: string,
  payload: Record<string, unknown>,
): T {
  const schema = COMMAND_SCHEMAS[command];
  if (!schema) return payload as T;
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new CapabilityError(
      'VALIDATION_ERROR',
      `Payload perintah ${command} tidak valid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      400,
    );
  }
  return { ...payload, ...(parsed.data as Record<string, unknown>) } as T;
}
