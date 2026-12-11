import type { Migration } from "../migrate.js";

/**
 * Numérotation des tickets (continue, sans trou, par poste), numéro d'appel (chevalet) par journée,
 * chaîne de hachage des tickets émis, relevés mobile money pour le rapprochement.
 */
export const migration0003: Migration = {
  version: 3,
  name: "tickets_reconciliation",
  sql: `
CREATE TABLE ticket_sequence (
  device_id TEXT PRIMARY KEY REFERENCES device(id),
  prefix TEXT NOT NULL UNIQUE CHECK (length(prefix) BETWEEN 1 AND 8),
  last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
) STRICT;
-- La séquence ne peut qu'avancer de 1 : pas de trou, pas de retour en arrière.
CREATE TRIGGER trg_ticket_seq_step BEFORE UPDATE ON ticket_sequence
WHEN NEW.last_seq <> OLD.last_seq + 1 OR NEW.prefix <> OLD.prefix OR NEW.device_id <> OLD.device_id
BEGIN SELECT RAISE(ABORT, 'SEQUENCE_MUST_INCREMENT_BY_ONE'); END;
CREATE TRIGGER trg_ticket_seq_no_delete BEFORE DELETE ON ticket_sequence BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;

CREATE TABLE call_number_counter (
  device_id TEXT NOT NULL REFERENCES device(id),
  business_day TEXT NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, business_day)
) STRICT;

ALTER TABLE sales_order ADD COLUMN device_id TEXT REFERENCES device(id);
ALTER TABLE sales_order ADD COLUMN seq INTEGER;
ALTER TABLE sales_order ADD COLUMN call_number INTEGER;
CREATE UNIQUE INDEX ux_order_device_seq ON sales_order(device_id, seq) WHERE device_id IS NOT NULL;

CREATE TABLE fiscal_ticket (
  device_id TEXT NOT NULL REFERENCES device(id),
  chain_seq INTEGER NOT NULL CHECK (chain_seq > 0),
  number TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL UNIQUE REFERENCES sales_order(id),
  total INTEGER NOT NULL CHECK (total >= 0),
  issued_at TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (device_id, chain_seq)
) STRICT;
CREATE TRIGGER trg_fiscal_no_update BEFORE UPDATE ON fiscal_ticket BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_fiscal_no_delete BEFORE DELETE ON fiscal_ticket BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;

CREATE TABLE mobile_statement_line (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  reference TEXT NOT NULL,
  reference_norm TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  paid_at TEXT,
  batch_id TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  matched_payment_id TEXT UNIQUE REFERENCES payment(id),
  UNIQUE (provider, reference_norm)
) STRICT;
CREATE TRIGGER trg_stmt_immutable BEFORE UPDATE ON mobile_statement_line
WHEN NEW.amount IS NOT OLD.amount OR NEW.reference_norm IS NOT OLD.reference_norm OR NEW.provider IS NOT OLD.provider
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_stmt_no_delete BEFORE DELETE ON mobile_statement_line BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
`,
};
