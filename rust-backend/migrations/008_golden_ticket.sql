-- 008_golden_ticket.sql: Simple manual Golden Ticket checklist (no booth / no gacha)

ALTER TABLE residents
  ADD COLUMN IF NOT EXISTS golden_ticket BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS golden_ticket_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS golden_ticket_by TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_residents_qr_token ON residents (qr_token);
CREATE INDEX IF NOT EXISTS idx_residents_golden_ticket ON residents (id) WHERE golden_ticket = TRUE;
