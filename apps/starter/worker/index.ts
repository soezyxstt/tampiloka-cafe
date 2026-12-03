import { cafeConfig, hasStaffModules, isModuleEnabled } from '@tampiloka/cafe-core/src/config/cafe.ts';
import { getStaffPortalUrl } from '@tampiloka/cafe-core/src/config/staff-portal.ts';
import { verifyWorkerDatabaseOwner, withWorkerDatabase } from '@tampiloka/cafe-core/src/db/workers.ts';
import { GET as readiness } from '@tampiloka/cafe-core/routes/api/deployment.ts';
import { GET as readMedia, POST as uploadMedia, DELETE as deleteMedia } from '@tampiloka/cafe-core/routes/api/media.ts';
import { POST as createQuote } from '@tampiloka/cafe-core/routes/api/quotes.ts';
import { POST as submitOrder } from '@tampiloka/cafe-core/routes/api/order-requests.ts';
import { POST as paymentWebhook } from '@tampiloka/cafe-core/routes/api/webhooks-payment.ts';
import { handleSnapshotGet, handleSnapshotPost } from '@tampiloka/cafe-core/src/http/snapshot-handler.ts';

type Handler = (request: Request) => Promise<Response>;

const api: Record<string, Partial<Record<string, Handler>>> = {
  '/api/v1/deployment': { GET: workerReadiness },
  '/api/v1/snapshot': { GET: handleSnapshotGet, POST: handleSnapshotPost },
  '/api/v1/media': { GET: readMedia, POST: uploadMedia, DELETE: deleteMedia },
  '/api/v1/quotes': { POST: createQuote },
  '/api/v1/order-requests': { POST: submitOrder },
};

const noStore = { 'cache-control': 'no-store' };
async function workerReadiness() {
  try {
    if (await verifyWorkerDatabaseOwner()) return await readiness();
  } catch { /* The DB can be uninitialized or temporarily unavailable. */ }
  return Response.json({ ready: false }, { status: 503, headers: noStore });
}
const escapedCharacters: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: unknown) => String(value).replace(/[&<>"']/g, character => escapedCharacters[character]);

function page(title: string, content: string) {
  return new Response(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><body><main><h1>${escape(title)}</h1>${content}</main></body></html>`, {
    headers: { ...noStore, 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' },
  });
}

async function menu(request: Request, tableToken?: string) {
  const url = new URL('/api/v1/snapshot', request.url);
  const snapshotResponse = await handleSnapshotGet(new Request(url));
  if (!snapshotResponse.ok) return snapshotResponse;
  const { data } = await snapshotResponse.json() as {
    data: { catalog: { name: string; minPriceIdr: number; isAvailable: boolean }[]; tables: { qrToken: string }[] };
  };
  if (tableToken && !data.tables.some(table => table.qrToken === tableToken)) return new Response(null, { status: 404 });
  const price = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });
  return page(cafeConfig.venue.name, `<ul>${data.catalog.map(item => `<li>${escape(item.name)} · ${escape(price.format(item.minPriceIdr))}${item.isAvailable ? '' : ' · Habis'}</li>`).join('')}</ul>`);
}

export default {
  async fetch(request: Request, env: { CAFE_ASSETS?: { fetch(request: Request): Promise<Response> } }): Promise<Response> {
    const { pathname } = new URL(request.url);
    const path = pathname.replace(/\/$/, '') || '/';
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const accept = api[path] ?? (/^\/api\/v1\/webhooks\/payments\/[^/]+\/[^/]+$/.test(path) ? { POST: paymentWebhook } : undefined);
    const staffPath = `/staff/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}`;
    const tablePath = `/t/${cafeConfig.venue.tenantSlug}/${cafeConfig.venue.outletSlug}/m/`;
    const tableToken = path.startsWith(tablePath) ? path.slice(tablePath.length) : undefined;
    const publicMenu = (path === '/menu' || tableToken) && isModuleEnabled('catalog');
    if (process.env.CAFE_RUNTIME_MODE !== 'production' || process.env.CAFE_DEMO_DB !== '0' ||
        process.env.DATABASE_PROVIDER !== 'turso' || process.env.OBJECT_STORAGE_PROVIDER !== 's3') {
      return Response.json({ error: 'CAFE_WORKER_NOT_CONFIGURED' }, { status: 503, headers: noStore });
    }
    try {
      let response: Response;
      if (accept) {
        const handler = accept[method];
        if (!handler) return new Response(null, { status: 405, headers: { allow: Object.keys(accept).join(', ') } });
        response = path === '/api/v1/media' || handler === paymentWebhook
          ? await handler(request)
          : await withWorkerDatabase(() => handler(request));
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
        return new Response(null, { status: 404 });
      }
      return request.method === 'HEAD' ? new Response(null, response) : response;
    } catch {
      return Response.json({ error: 'CAFE_WORKER_UNAVAILABLE' }, { status: 503, headers: noStore });
    }
  },
};
