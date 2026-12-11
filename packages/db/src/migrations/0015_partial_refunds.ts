import type { Migration } from "../migrate.js";

/**
 * Remboursement partiel par ligne : un ticket peut avoir plusieurs avoirs (jamais plus que ce qui a été payé).
 * La table `refund` perd son unicité par ticket ; `refund_line` dit quelles lignes (et quelles quantités) chaque avoir rembourse.
 */
export const migration0015: Migration = {
  version: 15,
  name: "partial_refunds",
  sql: `
DROP TRIGGER trg_refund_requires_open_session;
DROP TRIGGER trg_refund_only_paid;
DROP TRIGGER trg_refund_no_update;
DROP TRIGGER trg_refund_no_delete;
ALTER TABLE refund RENAME TO refund_old;
DROP INDEX ix_refund_session;
CREATE TABLE refund (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_order(id),
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  number TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  payments TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  disposition TEXT NOT NULL CHECK (disposition IN ('restock','waste','none')),
  approved_by TEXT NOT NULL REFERENCES app_user(id),
  business_day TEXT NOT NULL,
  at TEXT NOT NULL,
  partial INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0,1))
) STRICT;
INSERT INTO refund (id, order_id, session_id, number, amount, payments, reason, disposition, approved_by, business_day, at) SELECT id, order_id, session_id, number, amount, payments, reason, disposition, approved_by, business_day, at FROM refund_old;
DROP TABLE refund_old;
CREATE INDEX ix_refund_session ON refund(session_id);
CREATE INDEX ix_refund_order ON refund(order_id);

CREATE TABLE refund_line (
  refund_id TEXT NOT NULL REFERENCES refund(id),
  line_id TEXT NOT NULL REFERENCES order_line(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (refund_id, line_id)
) STRICT;
CREATE TRIGGER trg_refund_line_no_update BEFORE UPDATE ON refund_line BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_refund_line_no_delete BEFORE DELETE ON refund_line BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;

CREATE TRIGGER trg_refund_requires_open_session BEFORE INSERT ON refund
WHEN (SELECT status FROM cash_session WHERE id = NEW.session_id) IS NOT 'open'
BEGIN SELECT RAISE(ABORT, 'SESSION_NOT_OPEN'); END;
CREATE TRIGGER trg_refund_only_paid BEFORE INSERT ON refund
WHEN (SELECT status FROM sales_order WHERE id = NEW.order_id) IS NOT 'paid'
BEGIN SELECT RAISE(ABORT, 'REFUND_ONLY_PAID'); END;
CREATE TRIGGER trg_refund_no_update BEFORE UPDATE ON refund BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_refund_no_delete BEFORE DELETE ON refund BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
`,
};
