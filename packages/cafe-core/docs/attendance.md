# Attendance plugin

Cafe/Resto and Operations can opt into the server-only attendance API. The Cafe server factory stays disabled until `ATTENDANCE_ENABLED=1`. A configured Cafe checks the staff token and the Core entitlement, active organization, outlet, membership, service, and geofence on each request. Location and selfie evidence record what the device submitted. They do not prove physical presence or identity.

## Cafe with Tampiloka Identity

- Use the Node Cafe runtime with PostgreSQL, the existing migrations below, and a private S3-compatible evidence bucket. Set `TAMPILOKA_IDENTITY_URL`, `TAMPILOKA_ORG_ID`, `TAMPILOKA_SERVICE_INSTANCE_ID`, `TAMPILOKA_OUTLET_ID`, and `TAMPILOKA_INTROSPECTION_API_KEY` to bind the deployment to its Core scope.
- Enable `selfie-attendance` and set the geofence for the bound outlet in Core. Configure `ATTENDANCE_ALLOWED_ORIGINS` as a comma-separated list of exact portal and native WebView origins. A cross-site write requires an origin in that list and a verified OAuth access token. The request supplies neither the tenant binding nor the staff ID.
- Configure `ATTENDANCE_S3_ENDPOINT`, `ATTENDANCE_S3_REGION`, `ATTENDANCE_S3_BUCKET`, `ATTENDANCE_S3_ACCESS_KEY_ID`, `ATTENDANCE_S3_SECRET_ACCESS_KEY`, optional `ATTENDANCE_S3_SESSION_TOKEN`, `ATTENDANCE_RETENTION_SECONDS`, and the separate `ATTENDANCE_EVIDENCE_SIGNING_KEY` of at least 32 bytes through the confirmed Tampiloka Infisical environment. Schedule evidence retention as described below.
- The outlet uses the Cafe timezone, `ATTENDANCE_BUSINESS_CUTOFF` (default `00:00`), and `ATTENDANCE_MAX_ACCURACY_METERS` (default 50, capped at the geofence radius). Location fixes expire after 60 seconds. `ATTENDANCE_TENANT_SLUG` and `ATTENDANCE_OUTLET_SLUG` can override the Cafe route slugs to match Core.
- Manager, cashier, kitchen, and staff can record and view their own attendance. Owner and admin review requires an active Core membership and the `attendance:evidence:review` permission in the bound outlet and service. Core authorizes that permission for scoped owner/admin assignments. Both filtered and unfiltered reports use those bounds. Evidence links are signed for the authenticated reviewer and expire after 60 seconds. Refresh the report to renew an expired link.

Set a dedicated `ATTENDANCE_RETENTION_TOKEN` on the Cafe server through Infisical. Configure the same secret for the **Cafe attendance retention** workflow and set `ATTENDANCE_RETENTION_URL` to the bound Cafe's HTTPS `/api/internal/attendance-retention` endpoint. The workflow calls every five minutes. Failed deletions remain scheduled in PostgreSQL and the next run retries them. Each configured Cafe job scans only its bound tenant and outlet. Schedule additional hosts with their own URL and token.

## Other hosts

Apply migrations `0001_attendance.sql` through `0005_evidence_sha256.sql` in order using the deployment's PostgreSQL migration system. The checksum table is part of the server migrations. Restrict database roles and enforce append-only audit privileges for events and corrections. A custom host can compose the runtime with trusted server adapters for real session verification, current outlet membership, supervisor permissions and policy.

```ts
import { db } from '@/src/db/index';
import { createAttendanceRuntime } from '@/src/plugins/attendance/runtime';
import { realSessionAdapter, loadTrustedOutletPolicy, resolveTrustedUniqueOutlet } from '@/src/server/attendance-adapters';
import { createS3EvidenceStore } from '@/src/plugins/attendance/storage/index.mjs';
export function configureAttendance() {
 return createAttendanceRuntime({
  database: db,
  store: createS3EvidenceStore({ endpoint: process.env.ATTENDANCE_S3_ENDPOINT!, region: process.env.ATTENDANCE_S3_REGION!, bucket: process.env.ATTENDANCE_S3_BUCKET!, accessKeyId: process.env.ATTENDANCE_S3_ACCESS_KEY_ID!, secretAccessKey: process.env.ATTENDANCE_S3_SECRET_ACCESS_KEY!, sessionToken: process.env.ATTENDANCE_S3_SESSION_TOKEN, retentionSeconds: Number(process.env.ATTENDANCE_RETENTION_SECONDS) }),
  principal: realSessionAdapter, policy: loadTrustedOutletPolicy,
  resolveOutlet: resolveTrustedUniqueOutlet,
  allowedOrigins: ['https://your-cafe.example'],
});
}
```

The route and a trusted scheduled job use the same lazy accessor per server instance:

```ts
import { getAttendanceRuntime } from '@/src/plugins/attendance/accessor';
const runtime = await getAttendanceRuntime();
if (!runtime) throw new Error('Attendance is not configured');
await runtime.retain();
```

Attendance requires PostgreSQL or the explicitly selected local PGlite demo database; generated Turso and D1 selections are rejected at initialization. Private S3 evidence is configured separately above: the generated UploadThing selection is not inherited. Schedule retention frequently enough to drain the backlog: each run processes at most 25 newly expired items and 25 due retries or tombstones; retries and tombstones are revisited after at least a minute, indefinitely, to reconcile late writes. Monitor backlog and failures.

Do not expose the maintenance call as an unauthenticated HTTP endpoint. Keep provider credentials server-side and configure private bucket access and backups. Every failed physical deletion is recorded for a subsequent job retry; deleted metadata records the actor or retention job and time. Pending reservations permit cleanup after an interrupted upload. Monitor retries and provider lifecycle rules, including backups. See [storage](attendance-storage.md) for operational constraints.

All mutations require an exact configured `Origin`. The Cafe Identity integration permits cross-site writes using a verified Bearer access token. Authenticate every request. `POST /api/attendance?resource=evidence&outletId=...` accepts raw JPEG, PNG or WebP bytes (maximum 5 MiB) and returns an opaque `evidenceKey`. Images are decoded and re-encoded, stripping metadata. With Cafe Identity, `GET` requires an authorized outlet owner or admin and their signed report link. Custom host adapters can allow the evidence owner to read a photo. Evidence removal is scoped to the subject or an authorized outlet supervisor. The server retains scoped reference metadata. Uploads are valid for claim for ten minutes by default. A claim and attendance event commit atomically. Each evidence item belongs to one event.

`POST /api/attendance` accepts JSON `action: "record"`, `outletId`, `kind: "IN" | "OUT"`, `idempotencyKey` (16–128 letters, digits, `_` or `-`), `evidenceKey`, and `location: { latitude, longitude, accuracyMeters, capturedAt }`. The server determines identity, attendance time and outlet policy. Retain the idempotency key and identical payload for a retry. Location and evidence are revalidated before replay, so delayed retries can fail. Retain the exact command until a committed event or terminal finalization confirms the outcome; a null status alone is not terminal. `action: "correct"` takes `outletId`, `eventId`, ISO `correctedAt` and a reason, and appends a supervisor correction without changing the original. The correction does not recalculate reports or implement payroll.

`runtime.test.ts` is an executable PGlite and private filesystem composition example using injected test-only authentication; never deploy that adapter. Production requires real PostgreSQL concurrency testing, a real auth adapter, private S3 provider validation, operational retention and privacy policy, and full Cafe regression before use.

Local PostgreSQL and optional S3 transport verification instructions and limits are in [attendance-storage.md](attendance-storage.md). Apply migrations once in order with version tracking; direct replay of 0001/0002 is not supported.

To exercise the actual Core entitlement and geofence contract, set `ATTENDANCE_TEST_CORE_ROOT` to a built Phase 2 Core checkout and run `pnpm --filter @tampiloka/cafe-core test:attendance`. That fixture creates its own Core database and verifies an enabled outlet, a disabled override, missing geofence, and owner/admin scope across outlets and tenants.

## Staff interface

The dedicated route `/staff/<tenant-slug>/<outlet-slug>/attendance` discovers access through the server's trusted `resolveOutlet` adapter. The canonical outlet ID from that response is used for all attendance requests. Missing, ambiguous, mismatched or unauthorized mappings fail closed. Capture and supervisor review are independent; a supervisor need not be an employee. The public demo has no attendance link. The host must supply production authentication, trusted outlet mapping, membership, origin and policy; demo PINs are not identity. See [the UI contract](attendance-ui-contract.md).

The interface requests one location fix and opens the front camera only on request; tracks stop on close, capture and unmount. It retains the exact pending command and operation ID in session storage for reconciliation, including location and an opaque evidence reference, but not image bytes. Clear session storage according to the host's shared-device privacy policy. If a retry is uncertain or its evidence or location expires, recovery sends the exact pending payload to terminal finalization. A committed result is shown as saved; a durable cancellation clears the capture and requires a new photo and location. An unavailable or ambiguous finalization retains the pending payload; a null status lookup does not prove that an earlier request cannot still commit. Optional biometric checks fail closed without a provider.

The repository-only isolated browser fixture runs with `pnpm --filter @tampiloka/cafe-core test:attendance:browser`. Set `ATTENDANCE_TEST_CHROMIUM_EXECUTABLE` to run an installed Chromium-family browser with its sandbox enabled. The serial entry also runs the bilingual message and loading matrix. It mounts the real route handler and runtime on loopback using PGlite, private temporary filesystem storage, signed test-only cookies and a trusted test mapping. It does not test production authentication, PostgreSQL, S3 or deployment. The fixture is not imported by production code.

Canceled operation receipts must remain durable indefinitely while a delayed record request can be replayed. Evidence retention does not remove them; protect these receipts against deletion and alteration alongside the immutable audit. The associated evidence reservation prevents reuse under a different key.
