import type { Migration } from "../migrate.js";

/**
 * Demandes de remboursement : le caissier demande, un manager décide (au poste ou à distance depuis la PWA en ligne).
 * Le remboursement n'est enregistré qu'à la validation, sur les moyens de paiement de la vente.
 */
export const migration0024: Migration = {
  version: 24,
  name: "refund_requests",
  sql: `
CREATE TABLE refund_request (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES sales_order(id),
  reason TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN ('restock','waste','none')),
  lines TEXT,
  amount INTEGER NOT NULL,
  payments TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','refused')),
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  refund_id TEXT
) STRICT;
CREATE INDEX ix_refund_request_status ON refund_request(status, requested_at);
CREATE INDEX ix_refund_request_order ON refund_request(order_id);
`,
};
