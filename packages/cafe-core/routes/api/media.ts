import { resolveObjectStorage } from '@tampiloka/storage';
import { getAllowedRolesForStaffCommand } from '../../src/auth/command-rbac.ts';
import { getIdentityConfigFromEnv, verifyStaffIdentityRequest } from '../../src/auth/tampiloka-identity.ts';
import { authorized, decodeKey, imageType, MAX_MEDIA_BYTES, readLimited, upload } from '../../src/media/media.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const response = (message: string, status: number) => Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });

type AuthorizeWrite = (request: Request) => Response | null | Promise<Response | null>;

const authorizeLegacyWrite: AuthorizeWrite = (request) =>
  authorized(request.headers.get('authorization'), process.env) ? null : response('Unauthorized', 401);

const authorizeWorkerWrite: AuthorizeWrite = async (request) => {
  const config = getIdentityConfigFromEnv();
  if (!config?.coreOutletId || !config.serviceInstanceId || !config.introspectionApiKey) {
    return response('AUTH_NOT_CONFIGURED', 503);
  }
  const allowedRoles = getAllowedRolesForStaffCommand('MENU_STOCK_ACTION');
  const auth = await verifyStaffIdentityRequest(request.headers, {
    config,
    outletId: request.headers.get('x-tampiloka-outlet-id'),
    serviceInstanceId: request.headers.get('x-tampiloka-service-id'),
    allowedRoles,
    requiredAccessTokenScope: 'tampiloka:workspaces',
    explicitDemoBypass: false,
  });
  if (!auth.ok) return response(auth.code, auth.status);
  return allowedRoles.includes(auth.role) ? null : response('STAFF_ROLE_FORBIDDEN', 403);
};

async function uploadMedia(request: Request, authorizeWrite: AuthorizeWrite) {
  try {
    const denied = await authorizeWrite(request);
    if (denied) return denied;
    const length = Number(request.headers.get('content-length') || 0);
    if (length > MAX_MEDIA_BYTES) return response('Image too large', 413);
    const bytes = await readLimited(request.body);
    if (!bytes) return response('Image too large', 413);
    const token = await upload(resolveObjectStorage(process.env), bytes, process.env);
    if (!token) return response('Only JPEG, PNG and WebP images are supported', 415);
    return Response.json({ key: token, url: `/api/v1/media?key=${encodeURIComponent(token)}` }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { console.error('Media upload failed:', error instanceof Error ? error.name : 'Error'); return response('Media service unavailable', 503); }
}

export async function GET(request: Request) {
  try {
    const key = decodeKey(new URL(request.url).searchParams.get('key'), process.env);
    if (!key) return response('Not found', 404);
    const object = await resolveObjectStorage(process.env).get(key);
    if (!object) return response('Not found', 404);
    const type = imageType(object.body);
    if (!type) return response('Not found', 404);
    return new Response(object.body as BodyInit, { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=300' } });
  } catch (error) { console.error('Media read failed:', error instanceof Error ? error.name : 'Error'); return response('Media service unavailable', 503); }
}

async function deleteMedia(request: Request, authorizeWrite: AuthorizeWrite) {
  try {
    const denied = await authorizeWrite(request);
    if (denied) return denied;
    const key = decodeKey(new URL(request.url).searchParams.get('key'), process.env);
    if (!key) return response('Not found', 404);
    await resolveObjectStorage(process.env).delete(key);
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { console.error('Media deletion failed:', error instanceof Error ? error.name : 'Error'); return response('Media service unavailable', 503); }
}

export const POST = (request: Request) => uploadMedia(request, authorizeLegacyWrite);
export const DELETE = (request: Request) => deleteMedia(request, authorizeLegacyWrite);

export const workerMediaHandlers = {
  GET,
  POST: (request: Request) => uploadMedia(request, authorizeWorkerWrite),
  DELETE: (request: Request) => deleteMedia(request, authorizeWorkerWrite),
};
