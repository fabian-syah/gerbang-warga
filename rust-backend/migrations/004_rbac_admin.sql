ALTER TABLE petugas
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'petugas'
  CHECK (role IN ('petugas', 'admin'));
