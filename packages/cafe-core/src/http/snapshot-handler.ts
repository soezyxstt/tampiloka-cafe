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
    return jsonResponse(
      {
        error: {
          code: error.code || 'SNAPSHOT_ERROR',
          message: error.message || 'Gagal memuat data kafe.',
          retryable: (error.status || 500) >= 500,
        },
        meta: { requestId },
      },
      error.status || 500
    );
  }
}

export async function handleSnapshotPost(req: Request): Promise<Response> {
  const requestId = makeId('req');
  try {
    const body = (await req.json().catch(() => null)) as Record<string, any> | null;
    if (
      !body ||
      typeof body !== 'object' ||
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
      case 'VERIFY_PRESENCE':
        result = await verifyCustomerPresence(payload as any);
        break;
      case 'CREATE_QUOTE':
        result = await createQuoteForCart({ ...(payload as any), source: surface });
        break;
      case 'SUBMIT_ORDER_REQUEST':
        try {
          result = await submitCustomerOrderRequest(payload as any);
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
    const status =
      error.status ||
      (error.code === 'IDEMPOTENCY_CONFLICT' || error.code === 'QUOTE_CHANGED' ? 409 : 422);
    return jsonResponse(
      {
        error: {
          code: error.code || 'COMMAND_ERROR',
          message: error.message || 'Gagal menjalankan perintah.',
          retryable: false,
        },
        meta: { requestId },
      },
      status
    );
  }
}
