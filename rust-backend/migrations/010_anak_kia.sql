-- 010_anak_kia.sql: Optional KIA / Kartu Pelajar photo for child registrations

ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS kia_enc BYTEA;
