ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS registered_by UUID REFERENCES petugas(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_residents_registered_by ON residents (registered_by);
