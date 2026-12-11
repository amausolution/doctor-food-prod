import type { Migration } from "../migrate.js";

/** Comptes fournisseurs : acomptes et paiements. Le solde = ce qui reste dû sur les achats − ce qui a été payé ou avancé. */
export const migration0022: Migration = {
  version: 22,
  name: "supplier_payments",
  sql: `
CREATE TABLE supplier_payment (
  id TEXT PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES supplier(id),
  kind TEXT NOT NULL CHECK (kind IN ('advance','payment')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','wave','orange_money')),
  reference TEXT,
  note TEXT,
  movement_id TEXT,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL
) STRICT;
CREATE INDEX ix_supplier_payment_supplier ON supplier_payment(supplier_id, at);
`,
};
