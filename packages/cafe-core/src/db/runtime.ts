import { CapabilityError } from '../domain/capabilities.ts';
import type { StaffAuthResult } from '../auth/tampiloka-identity.ts';

export function isProductionTransactionRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CAFE_RUNTIME_MODE === 'production';
}

/** Fail closed: demo PINs and synthetic settlements must never reach a real SQL database. */
export function assertDemoRuntime(): void {
  if (process.env.CAFE_DEMO_DB !== '1') {
    throw new CapabilityError(
      'LIVE_ADAPTER_REQUIRED',
      'Jalankan npm run demo untuk demo lokal. Layanan nyata memerlukan autentikasi staf, sesi pelanggan, dan penyedia pembayaran yang terverifikasi.',
      503,
    );
  }
}

/**
 * Separates the production transaction runtime from the demo runtime:
 * - In `CAFE_RUNTIME_MODE=production`:
 *   1. `RESET_DEMO_DATA` is strictly forbidden (403).
 *   2. Real database configuration (`DATABASE_URL` or `TURSO_DATABASE_URL`) is required.
 *   3. Staff requests MUST be authenticated via `tampiloka-core` (`mode === 'identity'`), never `demo_passthrough`.
 * - Otherwise, requires explicit `CAFE_DEMO_DB=1` via `assertDemoRuntime()`.
 */
export function assertTransactionRuntime(params: {
  surface: 'staff' | 'customer';
  command?: string;
  staffAuth?: StaffAuthResult;
  env?: NodeJS.ProcessEnv;
}): 'production' | 'demo' {
  const env = params.env ?? process.env;

  if (isProductionTransactionRuntime(env)) {
    if (params.command === 'RESET_DEMO_DATA') {
      throw new CapabilityError(
        'DEMO_COMMAND_FORBIDDEN',
        'Perintah RESET_DEMO_DATA dilarang pada runtime produksi.',
        403,
      );
    }

    const hasDb = Boolean(env.DATABASE_URL?.trim() || env.TURSO_DATABASE_URL?.trim());
    if (!hasDb) {
      throw new CapabilityError(
        'DATABASE_NOT_CONFIGURED',
        'Runtime produksi memerlukan DATABASE_URL atau TURSO_DATABASE_URL.',
        503,
      );
    }

    if (params.surface === 'staff') {
      if (!params.staffAuth || !params.staffAuth.ok || params.staffAuth.mode !== 'identity') {
        throw new CapabilityError(
          'PRODUCTION_IDENTITY_REQUIRED',
          'Transaksi staf produksi wajib menggunakan autentikasi Tampiloka Identity yang terverifikasi.',
          401,
        );
      }
    }

    return 'production';
  }

  assertDemoRuntime();
  return 'demo';
}

export function assertValidOutlet(slug: string, configuredSlug: string): void {
  if (slug !== configuredSlug) throw new CapabilityError('OUTLET_NOT_FOUND', 'Outlet tidak ditemukan.', 404);
}
