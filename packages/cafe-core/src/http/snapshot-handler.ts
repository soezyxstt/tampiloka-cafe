import { randomUUID } from 'node:crypto';
import { getStaticCatalogSnapshot, isStaticCatalogMode } from '../catalog/static-catalog.ts';
import { cafeConfig, hasStaffModules, isModuleEnabled } from '../config/cafe.ts';
import { assertCommandAllowed, CapabilityError } from '../domain/capabilities.ts';
import { assertTransactionRuntime, assertValidOutlet, isProductionTransactionRuntime } from '../db/runtime.ts';
import { getIdentityConfigFromEnv, verifyStaffIdentityRequest } from '../auth/tampiloka-identity.ts';
import {
  assertStaffCommandAuthorized,
  getAllowedRolesForStaffCommand,
} from '../auth/command-rbac.ts';
import { publishOrderNotice } from './publish-order-notice.ts';
import { validateCommandPayload } from '../contracts/snapshot-api.ts';

const makeId = (prefix: string) => `${prefix}_${randomUUID()}`;
const MAX_REQUEST_BODY_BYTES = 256 * 1024;
const MAX_SNAPSHOT_COMMAND_BODY_BYTES = 8 * 1024 * 1024;

export async function readJsonBodyWithLimit(
  req: Request,
  maxBytes = MAX_REQUEST_BODY_BYTES,
): Promise<Record<string, any>> {
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new CapabilityError('PAYLOAD_TOO_LARGE', 'Ukuran permintaan melebihi batas maksimum.', 413);
    }
  }
  let rawText: string;
  try {
    if (req.body && typeof req.body.getReader === 'function') {
      const reader = req.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new CapabilityError('PAYLOAD_TOO_LARGE', 'Ukuran permintaan melebihi batas maksimum.', 413);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      rawText = new TextDecoder('utf-8').decode(combined);
    } else {
      const buffer = await req.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        throw new CapabilityError('PAYLOAD_TOO_LARGE', 'Ukuran permintaan melebihi batas maksimum.', 413);
      }
      rawText = new TextDecoder('utf-8').decode(buffer);
    }
  } catch (error) {
    if (error instanceof CapabilityError) throw error;
    throw new CapabilityError('INVALID_REQUEST', 'Gagal membaca isi permintaan.', 400);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new CapabilityError('INVALID_JSON', 'Format JSON permintaan tidak valid.', 400);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CapabilityError('INVALID_REQUEST', 'Isi permintaan harus berupa objek JSON.', 400);
  }
  return parsed as Record<string, any>;
}

export function formatHttpErrorResponse(
  error: any,
  requestId: string,
  defaults: { code: string; message: string; status: number },
): Response {
  const rawStatus = Number(error?.status);
  const status =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
      ? rawStatus
      : error?.code === 'IDEMPOTENCY_CONFLICT' ||
          error?.code === 'QUOTE_CHANGED' ||
          error?.code === 'QUOTE_EXPIRED'
        ? 409
        : defaults.status;
  const isServerError = status >= 500;
  const isSafeUserError = error instanceof CapabilityError;
  const message = isServerError && !isSafeUserError
    ? defaults.message
    : (typeof error?.message === 'string' && error.message.trim() ? error.message : defaults.message);
  return jsonResponse(
    {
      error: {
        code: typeof error?.code === 'string' && error.code ? error.code : defaults.code,
        message,
        retryable: isServerError,
      },
      meta: { requestId },
    },
    status,
  );
}

function verifyBoundStaffRequest(
  headers: Headers,
  outletSlug: string,
  options: Parameters<typeof verifyStaffIdentityRequest>[1],
) {
  assertValidOutlet(outletSlug, cafeConfig.venue.outletSlug);
  const config = getIdentityConfigFromEnv();
  if (isProductionTransactionRuntime() && (!config?.coreOutletId || !config.serviceInstanceId)) {
    throw new CapabilityError('STAFF_SCOPE_NOT_CONFIGURED', 'Outlet dan layanan Tampiloka belum terikat pada backend ini.', 503);
  }
  return verifyStaffIdentityRequest(headers, { ...options, config });
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...extraHeaders,
    },
  });
}

export async function handleSnapshotGet(req: Request): Promise<Response> {
  const requestId = makeId('req');
  try {
    const { searchParams } = new URL(req.url);
    const surface = searchParams.get('surface') === 'staff' ? 'staff' : 'customer';
    if ((surface === 'customer' && !isModuleEnabled('catalog')) || (surface === 'staff' && !hasStaffModules())) {
      throw new CapabilityError('MODULE_DISABLED', 'Halaman ini tidak aktif dalam paket kafe ini.', 404);
    }
    const outletSlug = searchParams.get('outlet') || cafeConfig.venue.outletSlug;
    const coreOutletId = req.headers.get('x-tampiloka-outlet-id') || undefined;
    const serviceInstanceId = req.headers.get('x-tampiloka-service-id') || undefined;

    let staffAuth: Awaited<ReturnType<typeof verifyStaffIdentityRequest>> | undefined;
    if (surface === 'staff') {
      staffAuth = await verifyBoundStaffRequest(req.headers, outletSlug, {
        outletId: coreOutletId,
        serviceInstanceId,
      });
      if (!staffAuth.ok) {
        throw new CapabilityError(staffAuth.code, staffAuth.message, staffAuth.status);
      }
    }

    let snapshot;
    if (isStaticCatalogMode()) {
      if (outletSlug !== cafeConfig.venue.outletSlug) {
        throw new CapabilityError('OUTLET_NOT_FOUND', 'Kedai tidak ditemukan.', 404);
      }
      snapshot = getStaticCatalogSnapshot();
    } else {
      assertTransactionRuntime({ surface, staffAuth });
      const { getFullApplicationSnapshot, getSurfaceSnapshot } = await import('../db/service.ts');
      const full = await getFullApplicationSnapshot(outletSlug);
      snapshot = getSurfaceSnapshot(
        full,
        surface,
        searchParams.get('table') || undefined,
        searchParams.get('principal') || undefined
      );
    }

    return jsonResponse(
      {
        data: snapshot,
        meta: { requestId, serverTime: new Date().toISOString() },
      },
      200,
      { 'Cache-Control': 'private, no-store' }
    );
  } catch (error: any) {
    return formatHttpErrorResponse(error, requestId, {
      code: 'SNAPSHOT_ERROR',
      message: 'Gagal memuat data kafe.',
      status: 500,
    });
  }
}

export async function handleSnapshotPost(req: Request): Promise<Response> {
  const requestId = makeId('req');
  try {
    const body = await readJsonBodyWithLimit(req, MAX_SNAPSHOT_COMMAND_BODY_BYTES);
    if (
      typeof body.command !== 'string' ||
      !body.payload ||
      typeof body.payload !== 'object' ||
      Array.isArray(body.payload)
    ) {
      throw new CapabilityError('INVALID_REQUEST', 'Perintah dan data permintaan wajib diisi.', 400);
    }

    const command = body.command;
    let payload = body.payload as Record<string, any>;
    const surface = body.surface === 'staff' ? 'staff' : 'customer';
    const outletSlug: unknown =
      payload.outletSlug === undefined ? cafeConfig.venue.outletSlug : payload.outletSlug;
    if (typeof outletSlug !== 'string') {
      throw new CapabilityError('INVALID_REQUEST', 'Slug outlet harus berupa teks.', 400);
    }
    assertValidOutlet(outletSlug, cafeConfig.venue.outletSlug);
    const coreOutletId =
      req.headers.get('x-tampiloka-outlet-id') ||
      (typeof payload.coreOutletId === 'string' ? payload.coreOutletId : undefined);
    const serviceInstanceId =
      req.headers.get('x-tampiloka-service-id') ||
      (typeof payload.serviceInstanceId === 'string' ? payload.serviceInstanceId : undefined);

    let staffAuth: Awaited<ReturnType<typeof verifyStaffIdentityRequest>> | undefined;
    if (surface === 'staff') {
      const allowedRoles = getAllowedRolesForStaffCommand(command);
      staffAuth = await verifyBoundStaffRequest(req.headers, outletSlug, {
        outletId: coreOutletId,
        serviceInstanceId,
        allowedRoles,
      });
      if (!staffAuth.ok) {
        throw new CapabilityError(staffAuth.code, staffAuth.message, staffAuth.status);
      }
      assertStaffCommandAuthorized(command, staffAuth.role);
      // Derive actor identity & role strictly from verified server-side authentication
      payload = {
        ...payload,
        actorUserId: staffAuth.userId,
        actorName: staffAuth.userId,
        actorRole: staffAuth.role.toUpperCase(),
        staffId: staffAuth.userId,
      };
    }

    const runtimeMode = assertTransactionRuntime({ surface, command, staffAuth });
    payload = validateCommandPayload(command, payload);

    assertCommandAllowed(command, payload, {
      modules: cafeConfig.modules,
      surface,
      demo: runtimeMode === 'demo',
    });

    if (payload?.staffLoginMethod === 'CUSTOMER_OTP_ONLY') {
      return jsonResponse(
        {
          error: {
            code: 'STAFF_ASSURANCE_INSUFFICIENT',
            message:
              'Sesi masuk melalui OTP pelanggan belum memiliki verifikasi password/2FA staf. Silakan lakukan verifikasi ulang staf.',
            retryable: false,
          },
          meta: { requestId },
        },
        403
      );
    }

    const {
      getFullApplicationSnapshot,
      getSurfaceSnapshot,
      getOrCreateFirebaseUser,
      createPresenceChallenge,
      verifyCustomerPresence,
      createQuoteForCart,
      submitCustomerOrderRequest,
      acceptOrderRequestByStaff,
      rejectOrderRequestByStaff,
      transitionOrderUnits,
      splitBillByUnits,
      mergeOpenBills,
      recordBillPayment,
      settleOrCancelExternalPaymentAttempt,
      cancelUnitAndRefundOrCredit,
      moveOrUpdateTableAndVisit,
      manageWaitlistEntry,
      createOrUpdateServiceRequest,
      updateFloorPlanLayout,
      manageMenuAndStock,
      manageCashShift,
      updateOutletSettingsOrPromoOrFeedback,
    } = await import('../db/service.ts');

    let result: any;
    switch (command) {
      case 'CREATE_PRESENCE_CHALLENGE':
        result = await createPresenceChallenge(payload.principalId || 'guest_default');
        break;
      case 'VERIFY_PRESENCE': {
        const verifyPayload = surface === 'staff'
          ? { ...(payload as any), staffOverrideBy: payload.staffOverrideBy || (staffAuth?.ok ? staffAuth.userId : undefined) }
          : (() => {
              const { staffOverrideBy: _stripped, ...customerPayload } = payload as Record<string, any>;
              return customerPayload;
            })();
        result = await verifyCustomerPresence(verifyPayload as any);
        break;
      }
      case 'CREATE_QUOTE':
        result = await createQuoteForCart({ ...(payload as any), source: surface });
        break;
      case 'SUBMIT_ORDER_REQUEST':
        try {
          const submitPayload = surface === 'customer'
            ? { ...(payload as any), presenceVerified: false, source: 'customer' as const }
            : { ...(payload as any), source: 'staff' as const };
          result = await submitCustomerOrderRequest(submitPayload);
        } catch (error) {
          // The transaction checks committed idempotency before testing the quote's deadline.
          // Map the legacy domain error here so the published demo bundle can stay byte-identical.
          if (error instanceof Error && error.message === 'Masa berlaku quote harga telah habis. Silakan konfirmasi harga terbaru.') {
            throw new CapabilityError('QUOTE_EXPIRED', 'Harga pesanan kedaluwarsa. Buat pesanan lagi untuk memakai harga terbaru.', 409);
          }
          throw error;
        }
        break;
      case 'ACCEPT_ORDER_REQUEST':
        result = await acceptOrderRequestByStaff(payload as any);
        if (staffAuth?.ok && staffAuth.mode === 'identity' && result.state === 'ACCEPTED' && typeof result.orderId === 'string') {
          await publishOrderNotice(result.orderId);
        }
        break;
      case 'REJECT_ORDER_REQUEST':
        result = await rejectOrderRequestByStaff(payload as any);
        break;
      case 'TRANSITION_UNITS':
        result = await transitionOrderUnits(payload as any);
        break;
      case 'SPLIT_BILL':
        result = await splitBillByUnits(payload as any);
        break;
      case 'MERGE_BILLS':
        result = await mergeOpenBills(payload as any);
        break;
      case 'RECORD_PAYMENT':
        result = await recordBillPayment(payload as any);
        break;
      case 'SETTLE_OR_CANCEL_ATTEMPT':
        result = await settleOrCancelExternalPaymentAttempt(payload as any);
        break;
      case 'CANCEL_UNIT_OR_REFUND':
        result = await cancelUnitAndRefundOrCredit(payload as any);
        break;
      case 'TABLE_OR_VISIT_ACTION':
        result = await moveOrUpdateTableAndVisit(payload as any);
        break;
      case 'WAITLIST_ACTION':
        result = await manageWaitlistEntry(payload as any);
        break;
      case 'SERVICE_REQUEST_ACTION':
        result = await createOrUpdateServiceRequest(payload as any);
        break;
      case 'FLOOR_PLAN_ACTION':
        result = await updateFloorPlanLayout(payload as any);
        break;
      case 'MENU_STOCK_ACTION':
        result = await manageMenuAndStock(payload as any);
        break;
      case 'CASH_SHIFT_ACTION':
        result = await manageCashShift(payload as any);
        break;
      case 'SETTINGS_PROMO_FEEDBACK_ACTION':
        result = await updateOutletSettingsOrPromoOrFeedback(payload as any);
        break;
      case 'AUTH_FIREBASE_USER':
        result = await getOrCreateFirebaseUser(payload.uid, payload.email, payload.displayName);
        break;
      case 'RESET_DEMO_DATA': {
        const { resetDemoData } = await import('../db/seed.ts');
        result = await resetDemoData({ empty: payload.empty === true ? true : undefined });
        break;
      }
      default:
        return jsonResponse(
          {
            error: {
              code: 'UNKNOWN_COMMAND',
              message: `Command tidak dikenali: ${command}`,
              retryable: false,
            },
            meta: { requestId },
          },
          400
        );
    }

    const updatedSnapshot = getSurfaceSnapshot(
      await getFullApplicationSnapshot(outletSlug),
      surface,
      body.tableId || payload.tableId,
      body.principalId || payload.principalId
    );

    return jsonResponse({
      data: { result, snapshot: updatedSnapshot },
      meta: { requestId, serverTime: new Date().toISOString() },
    });
  } catch (error: any) {
    return formatHttpErrorResponse(error, requestId, {
      code: 'COMMAND_ERROR',
      message: 'Gagal menjalankan perintah.',
      status: 422,
    });
  }
}
