CREATE TABLE IF NOT EXISTS residents (
  id UUID PRIMARY KEY,
  nik_hash BYTEA NOT NULL UNIQUE,
  nik_enc BYTEA NOT NULL,
  nama_enc BYTEA NOT NULL,
  payload_enc BYTEA NOT NULL,
  consent_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_residents_nik_hash ON residents (nik_hash);
