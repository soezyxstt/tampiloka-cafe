import { createQuoteForCart, makeId } from '../../src/db/service';
import { cafeConfig } from '../../src/config/cafe';
import { assertCommandAllowed } from '../../src/domain/capabilities';
import { assertTransactionRuntime } from '../../src/db/runtime';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const requestId = makeId('req');
  try {
    const mode = assertTransactionRuntime({ surface: 'customer' });
    const body = await req.json();
    assertCommandAllowed('CREATE_QUOTE', body, { modules: cafeConfig.modules, surface: 'customer', demo: mode === 'demo' });
    const quote = await createQuoteForCart({ ...body, source: 'customer' });
    return Response.json({
      data: quote,
      meta: { requestId, serverTime: new Date().toISOString() },
    });
  } catch (error: any) {
    return Response.json(
      {
        error: {
          code: error.code || 'QUOTE_VALIDATION_ERROR',
          message: error.message || 'Gagal menghitung quote.',
          retryable: false,
        },
        meta: { requestId },
      },
      { status: error.status || 422 }
    );
  }
}
