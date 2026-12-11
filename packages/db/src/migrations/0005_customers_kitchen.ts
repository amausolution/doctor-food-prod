import type { Migration } from "../migrate.js";

/** Clients (commande téléphonique), champs de commande, tickets de cuisine. */
export const migration0005: Migration = {
  version: 5,
  name: "customers_kitchen",
  sql: `
CREATE TABLE customer (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  name TEXT,
  address TEXT,
  notes TEXT,
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

ALTER TABLE sales_order ADD COLUMN customer_id TEXT REFERENCES customer(id);
ALTER TABLE sales_order ADD COLUMN pickup_at TEXT;
ALTER TABLE sales_order ADD COLUMN note TEXT;
CREATE INDEX ix_order_customer ON sales_order(customer_id);

CREATE TABLE kitchen_ticket (
  order_id TEXT PRIMARY KEY REFERENCES sales_order(id),
  status TEXT NOT NULL CHECK (status IN ('new','preparing','ready','served','cancelled')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  ready_at TEXT,
  served_at TEXT,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_kitchen_status ON kitchen_ticket(status, created_at);
`,
};
