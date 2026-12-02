import { handleSnapshotGet, handleSnapshotPost } from '../../src/http/snapshot-handler.ts';

export const dynamic = 'force-dynamic';

function allowedOrigin(request: Request): string | null {
  const origin = request.headers.get('origin');
  if (!origin) return null;
  const configured = (process.env.CAFE_WORKSPACE_ORIGINS ?? '').split(',').map(value => value.trim());
  return configured.includes(origin) ? origin : null;
}

function withCors(request: Request, response: Response): Response {
  response.headers.append('Vary', 'Origin');
  response.headers.set('Cache-Control', 'private, no-store');
  const origin = allowedOrigin(request);
  if (origin) response.headers.set('Access-Control-Allow-Origin', origin);
  return response;
}

export function OPTIONS(request: Request): Response {
  if (!allowedOrigin(request)) return withCors(request, new Response(null, { status: 403 }));
  return withCors(request, new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Tampiloka-Outlet-Id, X-Tampiloka-Service-Id',
      'Access-Control-Max-Age': '600',
    },
  }));
}

export async function GET(request: Request): Promise<Response> {
  return withCors(request, await handleSnapshotGet(request));
}

export async function POST(request: Request): Promise<Response> {
  return withCors(request, await handleSnapshotPost(request));
}
