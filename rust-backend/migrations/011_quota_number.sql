-- 011_quota_number.sql: Realtime quota number per category (dewasa/anak)

ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS quota_number INTEGER;

CREATE INDEX IF NOT EXISTS idx_residents_kind_created_at
  ON residents (kind, created_at);
