ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS qr_token TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS face_enc BYTEA;

CREATE TABLE IF NOT EXISTS petugas (
  id UUID PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  nama TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS kunjungan (
  id UUID PRIMARY KEY,
  warga_id UUID NOT NULL REFERENCES residents(id) ON DELETE CASCADE,
  petugas_id UUID REFERENCES petugas(id) ON DELETE SET NULL,
  waktu_masuk TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL CHECK (status IN ('diterima', 'ditolak')),
  catatan TEXT
);

CREATE INDEX IF NOT EXISTS idx_kunjungan_warga_id ON kunjungan (warga_id, waktu_masuk DESC);
CREATE INDEX IF NOT EXISTS idx_residents_qr_token ON residents (qr_token);
