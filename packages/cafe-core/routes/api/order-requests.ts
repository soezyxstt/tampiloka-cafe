import { submitCustomerOrderRequest, makeId } from '../../src/db/service';
import { cafeConfig } from '../../src/config/cafe';
import { assertCommandAllowed, CapabilityError } from '../../src/domain/capabilities';
import { assertTransactionRuntime } from '../../src/db/runtime';
import { validateCommandPayload } from '../../src/contracts/snapshot-api';
import { formatHttpErrorResponse, readJsonBodyWithLimit } from '../../src/http/snapshot-handler';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const requestId = makeId('req');
  try {
    const mode = assertTransactionRuntime({ surface: 'customer' });
    const rawBody = await readJsonBodyWithLimit(req);
    const idempotencyKey =
      req.headers.get('idempotency-key') || rawBody.idempotencyKey;
    if (!idempotencyKey) throw new CapabilityError('IDEMPOTENCY_KEY_REQUIRED', 'Sertakan kunci pengiriman agar percobaan ulang tidak menggandakan pesanan.', 400);
    const body = validateCommandPayload('SUBMIT_ORDER_REQUEST', { ...rawBody, idempotencyKey });
    assertCommandAllowed('SUBMIT_ORDER_REQUEST', body, { modules: cafeConfig.modules, surface: 'customer', demo: mode === 'demo' });
    const result = await submitCustomerOrderRequest({
      ...(body as any),
      presenceVerified: false,
      source: 'customer',
      idempotencyKey,
    });
    return Response.json({
      data: result,
      meta: { requestId, serverTime: new Date().toISOString() },
    });
  } catch (error: any) {
    return formatHttpErrorResponse(error, requestId, {
      code: 'ORDER_REQUEST_FAILED',
      message: 'Gagal mengirim permintaan pesanan.',
      status: 422,
    });
  }
}
