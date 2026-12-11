import type { Migration } from "../migrate.js";

/** Livreurs et suivi des livraisons (commande téléphone livrée par un livreur). */
export const migration0007: Migration = {
  version: 7,
  name: "deliveries",
  sql: `
CREATE TABLE rider (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL
) STRICT;

-- NULL tant que ce n'est pas une livraison ; to_dispatch → out → delivered
ALTER TABLE sales_order ADD COLUMN delivery_status TEXT CHECK (delivery_status IN ('to_dispatch','out','delivered'));
ALTER TABLE sales_order ADD COLUMN rider_id TEXT REFERENCES rider(id);
ALTER TABLE sales_order ADD COLUMN dispatched_at TEXT;
ALTER TABLE sales_order ADD COLUMN delivered_at TEXT;
CREATE INDEX ix_order_delivery ON sales_order(delivery_status) WHERE delivery_status IS NOT NULL;
`,
};
