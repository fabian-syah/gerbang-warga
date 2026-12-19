ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS ktp_enc BYTEA,
  ADD COLUMN IF NOT EXISTS edited_after_ocr BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS edited_fields TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS liveness_challenge TEXT;

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY,
  actor_id UUID REFERENCES petugas(id) ON DELETE SET NULL,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);
