import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttendanceInitializer } from './registration.ts';
import { createAttendanceRetentionRoute } from './route-handler.ts';
import { configureAttendance } from './server-config.ts';

test('retention requires a dedicated credential and signals failed deletions for retry', async () => {
  const key = 'local-retention-test-token-at-least-32-bytes';
  let attempts = 0;
  const handler = createAttendanceRetentionRoute(async () => ({
    async retain() {
      attempts += 1;
      return { deleted: attempts === 1 ? 0 : 1, failed: attempts === 1 ? 1 : 0 };
    },
  }), () => key);
  const request = (token: string) => new Request('https://cafe.test/api/internal/attendance-retention', {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
  });
  assert.equal((await handler(request('wrong-token'))).status, 401);
  assert.equal(attempts, 0);
  assert.equal((await handler(request(key))).status, 503);
  assert.equal((await handler(request(key))).status, 200);
});

test('server configuration is disabled by default and initializes lazily per instance', async () => {
 assert.equal(configureAttendance(), null);
 let calls = 0;
 const runtime = { handle: async () => new Response() } as never;
 const factory = async () => { calls++; return runtime; };
 const first = createAttendanceInitializer(factory), second = createAttendanceInitializer(factory);
 assert.equal(calls, 0);
 assert.deepEqual(await Promise.all([first(), first()]), [runtime, runtime]);
 assert.equal(calls, 1); await second(); assert.equal(calls, 2);
 let tries = 0;
 const retry = createAttendanceInitializer(() => { if (++tries === 1) throw Error('configuration'); return null; });
 await assert.rejects(retry()); assert.equal(await retry(), null); assert.equal(tries, 2);
});

test('route uses disabled and configured factories', async () => {
 const { createAttendanceRoute } = await import('./route-handler.ts');
 const request = new Request('https://cafe.test/api/attendance');
 const disabled = createAttendanceRoute(createAttendanceInitializer(() => null));
 assert.equal((await (await disabled(request)).json()).error, 'ATTENDANCE_NOT_CONFIGURED');
 const configured = createAttendanceRoute(createAttendanceInitializer(() => ({ handle: async () => Response.json({ host: true }) } as never)));
 assert.deepEqual(await (await configured(request)).json(), { host: true });
});
