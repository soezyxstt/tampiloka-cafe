import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AttendancePrincipal } from './contracts.ts';

const LIFETIME_MS = 60_000;

export function createEvidenceLinks(secret: string, clock = Date.now) {
  if (Buffer.byteLength(secret) < 32) throw new Error('Attendance evidence signing key is too short');

  function sign(principal: AttendancePrincipal, outletId: string, id: string, expires: string) {
    return createHmac('sha256', secret).update(JSON.stringify([
      'attendance-evidence-v1', principal.tenantId, outletId, principal.staffId, id, expires,
    ])).digest();
  }

  return {
    issue(principal: AttendancePrincipal, outletId: string, id: string): string {
      const expires = String(clock() + LIFETIME_MS);
      const signature = sign(principal, outletId, id, expires).toString('base64url');
      return `?${new URLSearchParams({ resource: 'evidence', outletId, id, expires, signature })}`;
    },

    verify(principal: AttendancePrincipal, outletId: string, id: string, params: URLSearchParams): boolean {
      const expires = params.get('expires');
      const signature = params.get('signature');
      if (!expires || !/^\d{13}$/.test(expires) || !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature)) {
        return false;
      }
      const now = clock();
      const expiration = Number(expires);
      if (expiration <= now || expiration > now + LIFETIME_MS) return false;
      return timingSafeEqual(sign(principal, outletId, id, expires), Buffer.from(signature, 'base64url'));
    },
  };
}

export type EvidenceLinks = ReturnType<typeof createEvidenceLinks>;
