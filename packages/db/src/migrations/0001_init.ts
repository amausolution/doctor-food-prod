import type { Migration } from "../migrate.js";

/**
 * Schéma initial : établissement, postes, utilisateurs, audit chaîné, sessions de caisse,
 * commandes, paiements, Z, outbox, configuration.
 * Montants : INTEGER (FCFA, sans décimale). Dates : TEXT ISO 8601 UTC. Identifiants : UUID v7 (TEXT).
 * Les règles critiques sont aussi appliquées par des triggers (défense en profondeur) :
 *  - aucune commande ni paiement sans session de caisse ouverte ;
 *  - une seule session ouverte par tiroir et par opérateur ;
 *  - impossible de clôturer avec des commandes en attente ;
 *  - tables d'historique immuables (audit, événements, mouvements, Z, lignes).
 */
export const migration0001: Migration = {
  version: 1,
  name: "init",
  sql: `
CREATE TABLE establishment (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ninea TEXT,
  rccm TEXT,
  timezone TEXT NOT NULL DEFAULT 'Africa/Dakar',
  currency TEXT NOT NULL DEFAULT 'XOF' CHECK (currency IN ('XOF','XAF')),
  business_day_cutoff TEXT NOT NULL DEFAULT '05:00',
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE device (
  id TEXT PRIMARY KEY,
  establishment_id TEXT NOT NULL REFERENCES establishment(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pos','kds','manager')),
  paired_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;

CREATE TABLE app_user (
  id TEXT PRIMARY KEY,
  establishment_id TEXT NOT NULL REFERENCES establishment(id),
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','cashier','kitchen','accountant')),
  pin_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
) STRICT;

CREATE TABLE cash_session (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES device(id),
  drawer_id TEXT NOT NULL,
  operator_id TEXT NOT NULL REFERENCES app_user(id),
  business_day TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  opening_float INTEGER NOT NULL CHECK (opening_float >= 0),
  opening_count TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  closed_at TEXT,
  expected_cash INTEGER,
  counted_cash INTEGER,
  variance INTEGER,
  variance_reason TEXT,
  closing_count TEXT
) STRICT;
CREATE UNIQUE INDEX ux_cash_session_open_drawer ON cash_session(drawer_id) WHERE status = 'open';
CREATE UNIQUE INDEX ux_cash_session_open_operator ON cash_session(operator_id) WHERE status = 'open';

CREATE TABLE cash_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_cash_event_session ON cash_event(session_id, seq);

CREATE TABLE cash_movement (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  kind TEXT NOT NULL CHECK (kind IN ('in','out')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  approved_by TEXT NOT NULL REFERENCES app_user(id),
  at TEXT NOT NULL
) STRICT;

CREATE TABLE drawer_event (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  kind TEXT NOT NULL CHECK (kind IN ('open_count','sale','no_sale','movement','close_count','manual_reopen')),
  order_id TEXT,
  reason TEXT,
  approved_by TEXT REFERENCES app_user(id),
  at TEXT NOT NULL
) STRICT;

CREATE TABLE sales_order (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  number TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK (channel IN ('counter','phone','kiosk','web','delivery_partner')),
  service_type TEXT NOT NULL CHECK (service_type IN ('dine_in','takeaway','delivery','drive')),
  status TEXT NOT NULL CHECK (status IN ('pending_payment','paid','cancelled')),
  total INTEGER NOT NULL CHECK (total >= 0),
  rounding_adjustment INTEGER NOT NULL DEFAULT 0,
  business_day TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_order_session ON sales_order(session_id);

CREATE TABLE order_line (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_order(id),
  item_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  line_total INTEGER NOT NULL CHECK (line_total >= 0),
  vat_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (vat_rate_bp >= 0),
  vat_amount INTEGER NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  parent_line_id TEXT REFERENCES order_line(id)
) STRICT;

CREATE TABLE payment (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_order(id),
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  method TEXT NOT NULL CHECK (method IN ('cash','mobile_money')),
  provider TEXT,
  reference TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  tendered INTEGER,
  change_given INTEGER NOT NULL DEFAULT 0 CHECK (change_given >= 0),
  reconciliation_status TEXT NOT NULL DEFAULT 'none' CHECK (reconciliation_status IN ('none','to_reconcile','reconciled','disputed')),
  at TEXT NOT NULL,
  CHECK (method <> 'mobile_money' OR (provider IS NOT NULL AND reference IS NOT NULL AND length(trim(reference)) > 0))
) STRICT;
CREATE UNIQUE INDEX ux_payment_mobile_reference ON payment(provider, reference) WHERE method = 'mobile_money';
CREATE INDEX ix_payment_session ON payment(session_id);

CREATE TABLE z_report (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE REFERENCES cash_session(id),
  number INTEGER NOT NULL UNIQUE CHECK (number > 0),
  business_day TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  op_type TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
) STRICT;
CREATE INDEX ix_outbox_pending ON outbox(sent_at, next_attempt_at);

CREATE TABLE config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT
) STRICT;

-- ───── Règles critiques en base (défense en profondeur) ─────
CREATE TRIGGER trg_order_requires_open_session BEFORE INSERT ON sales_order
WHEN (SELECT status FROM cash_session WHERE id = NEW.session_id) IS NOT 'open'
BEGIN SELECT RAISE(ABORT, 'SESSION_NOT_OPEN'); END;

CREATE TRIGGER trg_payment_requires_open_session BEFORE INSERT ON payment
WHEN (SELECT status FROM cash_session WHERE id = NEW.session_id) IS NOT 'open'
BEGIN SELECT RAISE(ABORT, 'SESSION_NOT_OPEN'); END;

CREATE TRIGGER trg_movement_requires_open_session BEFORE INSERT ON cash_movement
WHEN (SELECT status FROM cash_session WHERE id = NEW.session_id) IS NOT 'open'
BEGIN SELECT RAISE(ABORT, 'SESSION_NOT_OPEN'); END;

CREATE TRIGGER trg_session_close_no_pending BEFORE UPDATE OF status ON cash_session
WHEN NEW.status = 'closed' AND OLD.status = 'open'
  AND EXISTS (SELECT 1 FROM sales_order WHERE session_id = NEW.id AND status = 'pending_payment')
BEGIN SELECT RAISE(ABORT, 'PENDING_ORDERS'); END;

CREATE TRIGGER trg_session_closed_is_final BEFORE UPDATE ON cash_session
WHEN OLD.status = 'closed'
BEGIN SELECT RAISE(ABORT, 'SESSION_CLOSED_IMMUTABLE'); END;

CREATE TRIGGER trg_session_no_delete BEFORE DELETE ON cash_session
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;

CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_cash_event_no_update BEFORE UPDATE ON cash_event BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_cash_event_no_delete BEFORE DELETE ON cash_event BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_movement_no_update BEFORE UPDATE ON cash_movement BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_movement_no_delete BEFORE DELETE ON cash_movement BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_drawer_no_update BEFORE UPDATE ON drawer_event BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_drawer_no_delete BEFORE DELETE ON drawer_event BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_z_no_update BEFORE UPDATE ON z_report BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_z_no_delete BEFORE DELETE ON z_report BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_line_no_update BEFORE UPDATE ON order_line BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_line_no_delete BEFORE DELETE ON order_line BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;

CREATE TRIGGER trg_order_no_delete BEFORE DELETE ON sales_order BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_order_immutable_fields BEFORE UPDATE ON sales_order
WHEN NEW.total IS NOT OLD.total OR NEW.number IS NOT OLD.number OR NEW.session_id IS NOT OLD.session_id
  OR NEW.created_at IS NOT OLD.created_at OR NEW.channel IS NOT OLD.channel
BEGIN SELECT RAISE(ABORT, 'ORDER_FIELDS_IMMUTABLE'); END;
CREATE TRIGGER trg_order_paid_is_final BEFORE UPDATE OF status ON sales_order
WHEN OLD.status = 'paid' AND NEW.status <> 'paid'
BEGIN SELECT RAISE(ABORT, 'PAID_ORDER_IMMUTABLE'); END;

CREATE TRIGGER trg_payment_no_delete BEFORE DELETE ON payment BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_payment_immutable_fields BEFORE UPDATE ON payment
WHEN NEW.amount IS NOT OLD.amount OR NEW.method IS NOT OLD.method OR NEW.provider IS NOT OLD.provider
  OR NEW.reference IS NOT OLD.reference OR NEW.order_id IS NOT OLD.order_id OR NEW.session_id IS NOT OLD.session_id
  OR NEW.at IS NOT OLD.at OR NEW.tendered IS NOT OLD.tendered OR NEW.change_given IS NOT OLD.change_given
BEGIN SELECT RAISE(ABORT, 'PAYMENT_FIELDS_IMMUTABLE'); END;
`,
};
