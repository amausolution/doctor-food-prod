import type { Migration } from "../migrate.js";

/** Remises accordées à la caisse et remboursements de tickets payés (avoirs). Un ticket payé ne change jamais : le remboursement est une écriture à part. */
export const migration0010: Migration = {
  version: 10,
  name: "discounts_refunds",
  sql: `
ALTER TABLE sales_order ADD COLUMN discount INTEGER NOT NULL DEFAULT 0 CHECK (discount >= 0);
ALTER TABLE sales_order ADD COLUMN discount_reason TEXT;
ALTER TABLE sales_order ADD COLUMN discount_by TEXT;

CREATE TABLE refund (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES sales_order(id),
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  number TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  payments TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  disposition TEXT NOT NULL CHECK (disposition IN ('restock','waste','none')),
  approved_by TEXT NOT NULL REFERENCES app_user(id),
  business_day TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_refund_session ON refund(session_id);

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
