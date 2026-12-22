-- 009_booth_role_and_golden_attribution.sql: Add 'booth' role with strict RBAC and Golden Ticket attribution columns

ALTER TABLE petugas
  ADD COLUMN IF NOT EXISTS booth_name TEXT NULL;

ALTER TABLE petugas
  DROP CONSTRAINT IF EXISTS petugas_role_check;

ALTER TABLE petugas
  ADD CONSTRAINT petugas_role_check CHECK (role IN ('petugas', 'admin', 'booth'));

ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS golden_ticket_by_id UUID NULL REFERENCES petugas(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS golden_ticket_by_name TEXT NULL,
  ADD COLUMN IF NOT EXISTS golden_ticket_by_role TEXT NULL,
  ADD COLUMN IF NOT EXISTS golden_ticket_booth_name TEXT NULL;
