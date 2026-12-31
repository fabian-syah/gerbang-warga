-- 012_qr_expiry_undian_geo.sql
-- Idempotent migration for:
-- 1) Dynamic QR expiry (qr_issued_at, qr_expires_at)
-- 2) Separate lottery sequences for Anak (A-XXXX) and Dewasa (D-XXXX) + allow duplicate nomor_undian
-- 3) Mandatory registration geolocation (reg_latitude, reg_longitude, reg_accuracy, reg_location_label)

ALTER TABLE residents ADD COLUMN IF NOT EXISTS qr_issued_at TIMESTAMPTZ;
ALTER TABLE residents ADD COLUMN IF NOT EXISTS qr_expires_at TIMESTAMPTZ;

ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_latitude DOUBLE PRECISION;
ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_longitude DOUBLE PRECISION;
ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_accuracy DOUBLE PRECISION;
ALTER TABLE residents ADD COLUMN IF NOT EXISTS reg_location_label TEXT;

-- Backfill existing records so QR checks remain consistent
UPDATE residents
SET
    qr_issued_at = COALESCE(qr_issued_at, created_at),
    qr_expires_at = COALESCE(qr_expires_at, created_at + INTERVAL '24 hours')
WHERE qr_expires_at IS NULL;

-- Drop strict UNIQUE constraint/index on kunjungan.nomor_undian so duplicates are allowed
DROP INDEX IF EXISTS idx_kunjungan_nomor_undian_unique;
CREATE INDEX IF NOT EXISTS idx_kunjungan_nomor_undian
    ON kunjungan (nomor_undian)
    WHERE nomor_undian IS NOT NULL AND nomor_undian <> '';

-- Separate sequences for Anak (A-XXXX) and Dewasa (D-XXXX)
CREATE SEQUENCE IF NOT EXISTS nomor_undian_anak_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS nomor_undian_dewasa_seq START WITH 1 INCREMENT BY 1;
CREATE SEQUENCE IF NOT EXISTS nomor_undian_seq START WITH 1 INCREMENT BY 1;
