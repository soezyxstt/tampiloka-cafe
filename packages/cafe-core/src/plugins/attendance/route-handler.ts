import { createHash, timingSafeEqual } from 'node:crypto';
import type { createAttendanceRuntime } from './runtime.ts';
type Runtime = ReturnType<typeof createAttendanceRuntime>;
export function createAttendanceRoute(getRuntime: () => Promise<Runtime | null>) {
  return async (request: Request) => {
    try {
      const runtime = await getRuntime();
      if (runtime) return await runtime.handle(request);
    } catch {
      return Response.json({ error: 'ATTENDANCE_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return Response.json({ error: 'ATTENDANCE_NOT_CONFIGURED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  };
}

export function createAttendanceRetentionRoute(
  getRuntime: () => Promise<Pick<Runtime, 'retain'> | null>,
  getToken: () => string | undefined,
) {
  const respond = (body: object, status: number) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return async (request: Request) => {
    const configured = getToken();
    const received = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
    if (request.method !== 'POST') return respond({ error: 'METHOD_NOT_ALLOWED' }, 405);
    if (!configured || Buffer.byteLength(configured) < 32) return respond({ error: 'RETENTION_NOT_CONFIGURED' }, 503);
    if (!received || !timingSafeEqual(digest(configured), digest(received))) return respond({ error: 'UNAUTHORIZED' }, 401);
    try {
      const runtime = await getRuntime();
      if (!runtime) return respond({ error: 'RETENTION_NOT_CONFIGURED' }, 503);
      const result = await runtime.retain();
      return respond(result, result.failed ? 503 : 200);
    } catch {
      return respond({ error: 'RETENTION_UNAVAILABLE' }, 503);
    }
  };
}
