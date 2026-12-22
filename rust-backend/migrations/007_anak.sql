-- 007_anak.sql: Support child registration (/anak) without KTP/NIK and parent/guardian consent

ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'dewasa',
  ADD COLUMN IF NOT EXISTS age_years SMALLINT,
  ADD COLUMN IF NOT EXISTS guardian_name_enc BYTEA,
  ADD COLUMN IF NOT EXISTS consent_guardian_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS face_thumb_enc BYTEA;

ALTER TABLE residents
  ALTER COLUMN nik_hash DROP NOT NULL,
  ALTER COLUMN nik_enc DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'residents_kind_check'
  ) THEN
    ALTER TABLE residents
      ADD CONSTRAINT residents_kind_check CHECK (kind IN ('dewasa', 'anak'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'residents_nik_required_for_dewasa'
  ) THEN
    ALTER TABLE residents
      ADD CONSTRAINT residents_nik_required_for_dewasa CHECK (kind = 'anak' OR nik_hash IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'residents_age_range_check'
  ) THEN
    ALTER TABLE residents
      ADD CONSTRAINT residents_age_range_check CHECK (age_years IS NULL OR (age_years >= 1 AND age_years <= 17));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_residents_kind ON residents (kind);
