-- 008_booth_golden.sql: Multi-booth scanning & atomic golden ticket system

CREATE TABLE IF NOT EXISTS booths (
  id UUID PRIMARY KEY,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  aktif BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE petugas
  ADD COLUMN IF NOT EXISTS booth_id UUID REFERENCES booths(id) ON DELETE SET NULL;

ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS golden_status TEXT NOT NULL DEFAULT 'belum_dicek',
  ADD COLUMN IF NOT EXISTS golden_assigned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS golden_redeemed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS golden_redeemed_booth_id UUID REFERENCES booths(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS golden_redeemed_by UUID REFERENCES petugas(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'residents_golden_status_check'
  ) THEN
    ALTER TABLE residents
      ADD CONSTRAINT residents_golden_status_check
      CHECK (golden_status IN ('belum_dicek', 'tidak', 'golden'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO settings (key, value) VALUES
  ('golden_probability', '0.05'),
  ('golden_quota', '100'),
  ('golden_given', '0')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS booth_scans (
  id UUID PRIMARY KEY,
  resident_id UUID NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
  booth_id UUID REFERENCES booths(id) ON DELETE SET NULL,
  petugas_id UUID REFERENCES petugas(id) ON DELETE SET NULL,
  result TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_residents_qr_token ON residents (qr_token);
CREATE INDEX IF NOT EXISTS idx_residents_golden_status ON residents (golden_status);
CREATE INDEX IF NOT EXISTS idx_booth_scans_resident_id ON booth_scans (resident_id, at DESC);
