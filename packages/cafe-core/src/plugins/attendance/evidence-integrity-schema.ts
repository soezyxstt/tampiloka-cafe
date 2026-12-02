import { sql } from 'drizzle-orm';
import { check, pgTable, text } from 'drizzle-orm/pg-core';
import { attendanceEvidence } from './schema.ts';

// The server migrates this table independently of the browser demo schema.
export const attendanceEvidenceIntegrity = pgTable('attendance_evidence_integrity', {
  evidenceId: text('evidence_id').primaryKey().references(() => attendanceEvidence.id, { onDelete: 'cascade' }),
  sha256: text('sha256').notNull(),
}, table => [
  check('attendance_evidence_sha256_format', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
]);
