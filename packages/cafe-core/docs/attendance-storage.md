# Attendance private evidence storage

Server-only private storage for the opt-in Cafe attendance plugin (including the Operations preset). The registered attendance runtime connects it to authenticated routes and exposes a server-job retention method. Do not import it into client bundles or expose storage credentials, keys, or direct object URLs.

## Backend integration contract

The direct production dependency `sharp@0.35.5` is included in `@tampiloka/template-cafe`. The adapter decodes and re-encodes JPEG, PNG, and WebP using sharp, strips metadata, and enforces pixel and byte limits; it fails closed if sharp is unavailable. No new S3 SDK is required. The registered runtime enforces scoped access and records deletion attempts; the host owns authentication, authorization policy, retention scheduling, and operational monitoring. Never pass an untrusted client-supplied evidence reference: load the reference and scope from an authorized attendance record in PostgreSQL. Scope values must be stable opaque IDs, not names or email addresses.

```ts
import { createS3EvidenceStore } from '@/src/plugins/attendance/storage/index.mjs';
const store = createS3EvidenceStore({ endpoint, region, bucket, accessKeyId, secretAccessKey, retentionSeconds: 30 * 86400 });
// After authenticating and authorizing the staff member and outlet:
const ref = await store.put({ tenantId, outletId, employeeId }, bytes);
// Persist ref in the attendance record; compensate with delete if the DB write fails.
// Later: authenticate, authorize and load BOTH scope and ref from that record.
const image = await store.read(scope, ref); // { bytes, contentType }; stream only through an authorized no-store response
await store.delete(scope, ref); // retention job or authorized deletion
```

`put` returns `{ id, contentType, size, sha256, createdAt, expiresAt }`, with a 64-character lowercase hexadecimal SHA-256 digest of the normalized bytes. The runtime rejects new uploads with a missing or malformed digest and attempts to remove their objects. Failed removals enter the retention retry queue. It commits the digest and marks the evidence ready in one transaction, then compares the digest with the actual bytes before serving evidence. Existing records without a checksum retain their attendance metadata and expiry schedule. Their images are unavailable in reports because their integrity was not established at capture. `read` and `delete` derive the key from the trusted scope and random ID. Reads fail at expiry and physical deletion is handled by the retention job. Do not log image bytes, authorization headers, credentials, or provider error bodies.

## Configuration and operations

Backend should map server-only secrets (for example `ATTENDANCE_S3_ENDPOINT`, `ATTENDANCE_S3_REGION`, `ATTENDANCE_S3_BUCKET`, `ATTENDANCE_S3_ACCESS_KEY_ID`, `ATTENDANCE_S3_SECRET_ACCESS_KEY`, optional `ATTENDANCE_S3_SESSION_TOKEN`, and `ATTENDANCE_RETENTION_SECONDS`) to constructor options. Endpoint is an HTTPS origin or base path; HTTP is permitted only for loopback development. AWS can use `https://s3.<region>.amazonaws.com`, R2 its account endpoint and region `auto`, and MinIO a private HTTPS endpoint. The adapter uses path-style requests and SigV4. Configure a private bucket, block public access, restrict IAM to this bucket/prefix, enforce TLS and encryption at rest, and configure provider lifecycle expiry as a defense in depth. Ensure endpoint, bucket, region, credentials, and retention are provisioned and validated by the server. Credentials never reach a browser. No presigned or permanent URLs are generated.

`createLocalEvidenceStore({ directory, retentionSeconds })` is for a single-process local/demo runtime only, using private files outside public/static directories; it is not a multi-instance production store. Protect its directory and backups and run the same retention job. The adapter creates files with restrictive permissions but cannot secure an unsafe parent directory or hosting configuration.

A local SeaweedFS S3 endpoint has been tested; AWS, R2, and MinIO have not been verified live. Operators must test their own endpoint, policies, clocks, deletion and recovery before production. Optional face/liveness providers are separate from this storage contract.

## Opt-in local engine and transport checks

`src/plugins/attendance/engine.integration.test.ts` exercises a real PostgreSQL connection when `ATTENDANCE_TEST_DATABASE_URL` points to a disposable local database. It creates a unique schema, applies migrations 0001–0005 in order with a test-only version table in a transaction, repeats the runner and checks existing records survive, then drops that schema. This runner is a verification fixture. Use a version-tracked deployment system for production.

For a private disposable local S3-compatible bucket, set `ATTENDANCE_TEST_S3_ENDPOINT`, `ATTENDANCE_TEST_S3_BUCKET`, `ATTENDANCE_TEST_S3_REGION`, `ATTENDANCE_TEST_S3_ACCESS_KEY`, and `ATTENDANCE_TEST_S3_SECRET_KEY` in the environment and run `pnpm --filter @tampiloka/cafe-core exec node --experimental-strip-types --test src/plugins/attendance/engine.integration.test.ts`. The opt-in test checks upload, read, delete, metadata stripping, scope isolation, anonymous denial and rejection of a wrong signing secret. When both endpoints are configured, it also exercises PostgreSQL retention with delayed network writes, a deletion failure and retry, and a backlog. Use only disposable data for these checks. Tests explicitly skip without their endpoint variables.


For a self-contained local run, use Docker, curl with SigV4 support, and the locked workspace dependencies, then run `bash packages/cafe-core/src/plugins/attendance/local-transport.sh` from the repository. It starts disposable PostgreSQL and SeaweedFS containers on loopback ports 25439 and 28333, applies five migrations through the fixture's version table and removes the containers on exit. The local transport tests do not establish hosted IAM, TLS or production scheduling.

Use a non-versioned private bucket for physical expiry. If the provider retains noncurrent versions or backups, configure provider-side lifecycle deletion for them as well.
