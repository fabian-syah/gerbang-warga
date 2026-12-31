-- 013_riwayat_partisipasi.sql
-- Permanent participation history table (NOT truncated by daily-reset.sh at 05:00 WIB)
-- Enforces:
--   1) No consecutive-day registration (H-1 blocked)
--   2) Max 2 registrations within a rolling 7-day window (op_date - 6 days .. op_date)

CREATE TABLE IF NOT EXISTS riwayat_partisipasi (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_date DATE NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dewasa', 'anak')),
    nik_hash TEXT,
    child_key_hash TEXT,
    resident_id UUID,
    nama_display TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_riwayat_partisipasi_nik_date
    ON riwayat_partisipasi (nik_hash, event_date);

CREATE INDEX IF NOT EXISTS idx_riwayat_partisipasi_child_date
    ON riwayat_partisipasi (child_key_hash, event_date);

CREATE INDEX IF NOT EXISTS idx_riwayat_partisipasi_event_date
    ON riwayat_partisipasi (event_date);

CREATE UNIQUE INDEX IF NOT EXISTS idx_riwayat_partisipasi_nik_unique_day
    ON riwayat_partisipasi (nik_hash, event_date)
    WHERE nik_hash IS NOT NULL AND nik_hash <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_riwayat_partisipasi_child_unique_day
    ON riwayat_partisipasi (child_key_hash, event_date)
    WHERE child_key_hash IS NOT NULL AND child_key_hash <> '';
