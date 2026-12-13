import { createQuoteForCart, makeId } from '../../src/db/service';
import { cafeConfig } from '../../src/config/cafe';
import { assertCommandAllowed } from '../../src/domain/capabilities';
import { assertTransactionRuntime } from '../../src/db/runtime';
import { validateCommandPayload } from '../../src/contracts/snapshot-api';
import { formatHttpErrorResponse, readJsonBodyWithLimit } from '../../src/http/snapshot-handler';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const requestId = makeId('req');
  try {
    const mode = assertTransactionRuntime({ surface: 'customer' });
    const rawBody = await readJsonBodyWithLimit(req);
    const body = validateCommandPayload('CREATE_QUOTE', rawBody);
    assertCommandAllowed('CREATE_QUOTE', body, { modules: cafeConfig.modules, surface: 'customer', demo: mode === 'demo' });
    const quote = await createQuoteForCart({ ...(body as any), source: 'customer' });
    return Response.json({
      data: quote,
      meta: { requestId, serverTime: new Date().toISOString() },
    });
  } catch (error: any) {
    return formatHttpErrorResponse(error, requestId, {
      code: 'QUOTE_VALIDATION_ERROR',
      message: 'Gagal menghitung quote.',
      status: 422,
    });
  }
}
