CREATE TABLE attendance_evidence_integrity (
  evidence_id text PRIMARY KEY REFERENCES attendance_evidence(id) ON DELETE CASCADE,
  sha256 text NOT NULL CONSTRAINT attendance_evidence_sha256_format CHECK (sha256 ~ '^[0-9a-f]{64}$')
);
