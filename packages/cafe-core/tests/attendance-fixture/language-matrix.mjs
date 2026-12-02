import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
const root = process.cwd();
const server = await createServer({ configFile: false, root: resolve(root, 'tests/attendance-fixture'), plugins: [react()], resolve: { alias: { '@': root } }, server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } } });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({
 headless: true,
 executablePath: process.env.ATTENDANCE_TEST_CHROMIUM_EXECUTABLE || '/usr/bin/chromium',
 chromiumSandbox: Boolean(process.env.ATTENDANCE_TEST_CHROMIUM_EXECUTABLE),
 args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const messages = {
 LOW_ACCURACY: ['Akurasi lokasi kurang baik. Ambil lokasi ulang di tempat terbuka.', 'Location accuracy is too low. Retry outdoors.'], STALE_LOCATION: ['Lokasi sudah terlalu lama. Ambil lokasi ulang.', 'Location is too old. Capture it again.'], OUTSIDE_GEOFENCE: ['Anda di luar area absensi atau akurasi lokasi kurang baik. Dekati outlet dan ambil lokasi ulang setelah pemulihan percobaan selesai.', 'You are outside the attendance area or location accuracy is too low. Move closer to the outlet and refresh your location after recovering this attempt.'], INVALID_EVIDENCE: ['Foto tidak dapat digunakan. Pulihkan percobaan ini dahulu, lalu ambil foto diri baru.', 'The photo cannot be used. Recover this attempt first, then take a new selfie.'], upload: ['Foto gagal diunggah. Periksa koneksi dan coba lagi.', 'Photo upload failed. Check your connection and try again.'], invalid: ['Foto tidak valid atau terlalu besar. Ambil ulang.', 'Photo invalid or too large. Retake it.'], unknown: ['Hasil belum diketahui. Periksa koneksi dan coba periksa lagi; jangan memulai absensi baru.', 'The result is unknown. Check your connection and retry the check; do not start a new attendance action.'], retry: ['Percobaan ulang ditolak. Status belum memastikan hasil; jangan buat absensi baru. Hubungi pengelola untuk memeriksa catatan.', 'The retry was rejected. The result is not confirmed; do not start a new attendance action. Ask an administrator to check the record.'], finalize: ['Pemulihan belum dipastikan. Data percobaan tetap disimpan; coba pulihkan lagi.', 'Recovery is not confirmed. The pending operation is retained; try recovery again.'], history: ['Riwayat tidak tersedia atau akses ditolak.', 'History is unavailable or access was denied.'], evidence: ['Foto tidak tersedia atau sudah kedaluwarsa.', 'Photo unavailable or expired.']
};
const command = { action: 'record', outletId: 'outlet', kind: 'IN', idempotencyKey: 'pending-key', evidenceKey: 'evidence-key', location: { latitude: -6, longitude: 107, accuracyMeters: 5, capturedAt: '2026-11-11T10:00:00.000Z' } };
const event = { id: 'event', staffId: 'staff', kind: 'IN', occurredAt: '2026-11-11T10:00:00Z', effectiveAt: '2026-11-11T10:00:00Z', corrections: [], correctionsTruncated: false, evidence: { readUrl: '/api/attendance?resource=evidence&id=event' } };
function gate() { let release, arrive; const wait = new Promise(r => release = r), arrived = new Promise(r => arrive = r); return { wait, arrived, release, arrive }; }
async function setup(o = {}) {
 const context = await browser.newContext({ permissions: ['camera', 'geolocation'], geolocation: { latitude: -6, longitude: 107, accuracy: 5 } });
 if (o.pending) await context.addInitScript(v => sessionStorage.setItem('attendance-pending:outlet', JSON.stringify(v)), command);
 if (o.invalid) await context.addInitScript(k => { HTMLCanvasElement.prototype.toBlob = cb => cb(k === 'large' ? new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/jpeg' }) : new Blob(['bad'], { type: 'image/png' })); }, o.invalid);
 const page = await context.newPage(), requests = [];
 await page.route('**/api/attendance**', async route => {
  const req = route.request(), url = new URL(req.url()), resource = url.searchParams.get('resource');
  const send = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (resource === 'capabilities') return send(200, { tenantId: 'tenant', outletId: 'outlet', employee: !o.supervisor, supervisor: !!o.supervisor, capabilities: { capture: !o.supervisor, review: !!o.supervisor } });
  if (resource === 'status') { if (o.stallStatus && url.searchParams.has('idempotencyKey')) { o.stallStatus.arrive(); await o.stallStatus.wait; } return send(200, { capabilities: { capture: true, review: false }, current: null, operation: null, pendingOwned: true }); }
  if (resource === 'history' || resource === 'review') return o.review403 ? send(403, { error: 'FORBIDDEN' }) : send(200, { events: o.supervisor ? [event] : [], nextCursor: null });
  if (resource === 'evidence' && req.method() === 'GET') return send(403, { error: 'FORBIDDEN' });
  if (resource === 'evidence') { if (o.stallUpload) { o.stallUpload.arrive(); await o.stallUpload.wait; } return o.uploadFailure ? send(422, { error: 'INVALID_IMAGE' }) : send(200, { evidenceKey: 'mock-evidence' }); }
  if (req.method() === 'POST') { requests.push(req.postDataJSON()); if (o.stallPost) { o.stallPost.arrive(); await o.stallPost.wait; } return send(o.status || 422, o.recordBody || { error: o.code || 'INVALID_EVIDENCE' }); }
  return send(404, {});
 });
 await page.goto(`${origin}/?lang=en`); return { context, page, requests };
}
async function capture(p) { await p.getByRole('button', { name: 'Get location' }).click(); await p.getByText('Accuracy:').waitFor(); await p.getByRole('button', { name: 'Open camera' }).click(); await p.getByRole('button', { name: 'Take photo' }).click(); await p.getByAltText('Attendance photo preview').waitFor(); }
async function bilingual(p, key) { await p.getByText(messages[key][1], { exact: true }).waitFor(); await p.getByRole('button', { name: 'Switch language to Indonesian' }).click(); await p.getByText(messages[key][0], { exact: true }).waitFor(); }
try {
 for (const code of ['LOW_ACCURACY', 'STALE_LOCATION', 'OUTSIDE_GEOFENCE', 'INVALID_EVIDENCE']) { const { page, context } = await setup({ code }); await capture(page); await page.getByRole('button', { name: 'Submit check-in' }).click(); await bilingual(page, code); assert.equal(await page.getByText(code).count(), 0); await context.close(); console.log('PASS record', code); }
 for (const options of [{ status: 408 }, { status: 200 }, { status: 200, recordBody: { id: 'unconfirmed' } }]) { const { page, context, requests } = await setup(options); await capture(page); await page.getByRole('button', { name: 'Submit check-in' }).click(); await bilingual(page, 'unknown'); assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem('attendance-pending:outlet'))), requests[0]); await context.close(); console.log('PASS uncertain initial response', JSON.stringify(options)); }
 for (const kind of ['large', 'type']) { const { page, context } = await setup({ invalid: kind }); await page.getByRole('button', { name: 'Open camera' }).click(); await page.getByRole('button', { name: 'Take photo' }).click(); await bilingual(page, 'invalid'); await context.close(); console.log('PASS invalid photo', kind); }
 { const { page, context } = await setup({ uploadFailure: true }); await capture(page); await page.getByRole('button', { name: 'Submit check-in' }).click(); await bilingual(page, 'upload'); await context.close(); console.log('PASS upload failure'); }
 for (const [key, options, button] of [['unknown', { status: 503 }, 'Check and retry'], ['retry', {}, 'Check and retry'], ['finalize', {}, 'Recover previous attempt']]) { const { page, context, requests } = await setup({ pending: true, ...options }); await page.getByRole('button', { name: button }).click(); await bilingual(page, key); assert.deepEqual(JSON.parse(await page.evaluate(() => sessionStorage.getItem('attendance-pending:outlet'))), command); assert.deepEqual(requests[0], key === 'finalize' ? { ...command, action: 'finalize' } : command); await context.close(); console.log('PASS pending', key); }
 for (const phase of ['upload', 'submit', 'reconcile', 'finalize']) {
  const hold = gate(), pending = phase === 'reconcile' || phase === 'finalize'; const options = { pending, ...(phase === 'upload' ? { stallUpload: hold, uploadFailure: true } : phase === 'reconcile' ? { stallStatus: hold } : { stallPost: hold, status: 503 }) };
  const { page, context, requests } = await setup(options); if (!pending) await capture(page); await page.getByRole('button', { name: pending ? phase === 'finalize' ? 'Recover previous attempt' : 'Check and retry' : 'Submit check-in' }).click(); await hold.arrived;
  assert.equal(await page.getByRole('button', { name: 'Processing…' }).isDisabled(), true); if (pending) assert.equal(await page.getByRole('button', { name: 'Recover previous attempt' }).isDisabled(), true);
  const before = await page.evaluate(() => sessionStorage.getItem('attendance-pending:outlet')); await page.getByRole('button', { name: 'Switch language to Indonesian' }).click(); assert.equal(await page.getByRole('button', { name: 'Memproses…' }).isDisabled(), true); assert.equal(await page.evaluate(() => sessionStorage.getItem('attendance-pending:outlet')), before); if (before) assert.deepEqual(JSON.parse(before), phase === 'submit' ? requests[0] : command);
  hold.release(); await page.getByRole('button', { name: /Periksa dan coba lagi|Kirim absensi masuk/ }).waitFor(); if (phase !== 'upload') assert.equal(requests.length, 1); await context.close(); console.log('PASS loading', phase);
 }
 for (const key of ['history', 'evidence']) { const { page, context } = await setup({ supervisor: true, review403: key === 'history' }); if (key === 'evidence') await page.getByRole('button', { name: 'View photo' }).click(); await page.getByText(messages[key][1], { exact: true }).waitFor(); assert.equal(await page.getByRole('button', { name: 'Get location' }).count(), 0); await page.getByRole('button', { name: 'Switch language to Indonesian' }).click(); if (key === 'evidence') await page.getByRole('button', { name: 'Lihat foto' }).click(); await page.getByText(messages[key][0], { exact: true }).waitFor(); assert.equal(await page.getByText('FORBIDDEN').count(), 0); await context.close(); console.log('PASS supervisor', key); }
} finally { await browser.close(); await server.close(); }
