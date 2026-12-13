import { cafeConfig, hasStaffModules, isModuleEnabled } from '@tampiloka/cafe-core/src/config/cafe.ts';
import { getStaffPortalUrl } from '@tampiloka/cafe-core/src/config/staff-portal.ts';
import { verifyWorkerDatabaseOwner, withWorkerDatabase } from '@tampiloka/cafe-core/src/db/workers.ts';
import { GET as readiness } from '@tampiloka/cafe-core/routes/api/deployment.ts';
import { workerMediaHandlers } from '@tampiloka/cafe-core/routes/api/media.ts';
import { POST as createQuote } from '@tampiloka/cafe-core/routes/api/quotes.ts';
import { POST as submitOrder } from '@tampiloka/cafe-core/routes/api/order-requests.ts';
import { POST as paymentWebhook } from '@tampiloka/cafe-core/routes/api/webhooks-payment.ts';
import { getPublicCatalogSnapshot } from '@tampiloka/cafe-core/src/db/service.ts';
import { formatHttpErrorResponse, handleSnapshotGet, handleSnapshotPost } from '@tampiloka/cafe-core/src/http/snapshot-handler.ts';

type Handler = (request: Request) => Promise<Response>;

const api: Record<string, Partial<Record<string, Handler>>> = {
  '/api/v1/deployment': { GET: workerReadiness },
  '/api/v1/snapshot': { GET: handleSnapshotGet, POST: handleSnapshotPost },
  '/api/v1/media': workerMediaHandlers,
  '/api/v1/quotes': { POST: createQuote },
  '/api/v1/order-requests': { POST: submitOrder },
};

const noStore = { 'cache-control': 'no-store' };
const publicMenuCache = { 'cache-control': 'public, max-age=30, stale-while-revalidate=60' };
const IDR_FORMATTER = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0,
});

interface WorkerEnv {
  CAFE_ASSETS?: { fetch(request: Request): Promise<Response> };
  CAFE_WORKSPACE_ORIGINS?: string;
}

function allowedOrigin(request: Request, env?: WorkerEnv): string | null {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  const raw = env?.CAFE_WORKSPACE_ORIGINS ?? process.env.CAFE_WORKSPACE_ORIGINS ?? '';
  const configured = raw.split(',').map((value) => value.trim()).filter(Boolean);
  return configured.includes(origin) ? origin : null;
}

function withCors(request: Request, response: Response, env?: WorkerEnv): Response {
  const headers = new Headers(response.headers);
  headers.append('Vary', 'Origin');
  if (!headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'private, no-store');
  } else if (headers.get('Cache-Control') === 'no-store') {
    headers.set('Cache-Control', 'private, no-store');
  }
  const origin = allowedOrigin(request, env);
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function handleCorsPreflight(request: Request, allowedMethods: string[], env?: WorkerEnv): Response {
  if (!allowedOrigin(request, env)) {
    return withCors(request, new Response(null, { status: 403 }), env);
  }
  const methods = [...new Set([...allowedMethods, 'OPTIONS'])].join(', ');
  return withCors(request, new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Methods': methods,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Tampiloka-Outlet-Id, X-Tampiloka-Service-Id',
      'Access-Control-Max-Age': '600',
    },
  }), env);
}

async function workerReadiness() {
  try {
    if (await verifyWorkerDatabaseOwner()) return await readiness();
  } catch { /* The DB can be uninitialized or temporarily unavailable. */ }
  return Response.json({ ready: false }, { status: 503, headers: noStore });
}
const escapedCharacters: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, character => escapedCharacters[character]);

function page(title: string, content: string, cacheHeaders: Record<string, string> = noStore) {
  return new Response(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><body><main><h1>${escape(title)}</h1>${content}</main></body></html>`, {
    headers: { ...cacheHeaders, 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

async function menu(request: Request, tableToken?: string) {
  try {
    const data = await getPublicCatalogSnapshot();
    if (tableToken && !data.tables.some(table => table.qrToken === tableToken)) return new Response(null, { status: 404, headers: noStore });
    const isPersonalized = Boolean(request.headers.get('authorization') || request.headers.get('cookie'));
    return page(
      cafeConfig.venue.name,
      `<ul>${data.catalog.map(item => `<li>${escape(item.name)} · ${escape(IDR_FORMATTER.format(item.minPriceIdr))}${item.isAvailable ? '' : ' · Habis'}</li>`).join('')}</ul>`,
      isPersonalized ? noStore : publicMenuCache,
    );
  } catch (error) {
    return formatHttpErrorResponse(error, crypto.randomUUID(), {
      code: 'CATALOG_UNAVAILABLE',
      message: 'Gagal memuat katalog kafe.',
      status: 503,
    });
  }
}

export const cafeBackend = {
  async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
    const { pathname } = new URL(request.url);
    const path = pathname.replace(/\/+$/, '') || '/';
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const accept = api[path] ?? (/^\/api\/v1\/webhooks\/payments\/[^/]+\/[^/]+$/.test(path) ? { POST: paymentWebhook } : undefined);
    const staffPath = `/staff/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}`;
    const tablePath = `/t/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}/m/`;
    let tableToken: string | undefined;
    if (path.startsWith(tablePath)) {
      const rawToken = path.slice(tablePath.length);
      if (rawToken && !rawToken.includes('/')) {
        try {
          tableToken = decodeURIComponent(rawToken);
        } catch {
          return new Response(null, { status: 400, headers: noStore });
        }
      }
    }
    const publicMenu = (path === '/menu' || Boolean(tableToken)) && isModuleEnabled('catalog');
    if (process.env.CAFE_RUNTIME_MODE !== 'production' || process.env.CAFE_DEMO_DB !== '0' ||
        process.env.DATABASE_PROVIDER !== 'turso' || process.env.OBJECT_STORAGE_PROVIDER !== 's3') {
      return Response.json({ error: 'CAFE_WORKER_NOT_CONFIGURED' }, { status: 503, headers: noStore });
    }
    try {
      let response: Response;
      if (accept) {
        if (request.method === 'OPTIONS') {
          return handleCorsPreflight(request, Object.keys(accept), env);
        }
        const handler = accept[method];
        if (!handler) {
          return withCors(request, new Response(null, { status: 405, headers: { allow: [...Object.keys(accept), 'OPTIONS'].join(', ') } }), env);
        }
        response = path === '/api/v1/media' || handler === paymentWebhook
          ? await handler(request)
          : await withWorkerDatabase(() => handler(request));
        response = withCors(request, response, env);
      } else if (path === '/api/attendance') {
        response = Response.json({ error: 'ATTENDANCE_NOT_CONFIGURED' }, { status: 503, headers: noStore });
      } else if (path === '/api/internal/attendance-retention' && method === 'POST') {
        response = Response.json({ error: 'RETENTION_NOT_CONFIGURED' }, { status: 503, headers: noStore });
      } else if (method === 'GET' && path === staffPath && hasStaffModules()) {
        const portal = getStaffPortalUrl();
        response = portal
          ? page(cafeConfig.venue.name, `<p>Masuk dengan akun yang memiliki akses ke outlet ini.</p><a href="${escape(portal)}" referrerpolicy="no-referrer">Buka kasir di Portal Tampiloka</a>`)
          : new Response(null, { status: 503, headers: noStore });
      } else if (method === 'GET' && publicMenu) {
        response = await withWorkerDatabase(() => menu(request, tableToken));
      } else if (method === 'GET' && /^\/(?:brand|images)\//.test(path) && env.CAFE_ASSETS) {
        response = await env.CAFE_ASSETS.fetch(request);
      } else {
        return new Response(null, { status: 404, headers: noStore });
      }
      return request.method === 'HEAD'
        ? new Response(null, { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) })
        : response;
    } catch {
      return Response.json({ error: 'CAFE_WORKER_UNAVAILABLE' }, { status: 503, headers: noStore });
    }
  },
};
