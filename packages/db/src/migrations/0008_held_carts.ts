import type { Migration } from "../migrate.js";

/** Commandes « mises en attente » : brouillons repris plus tard en caisse (aucun envoi en cuisine, aucun stock sorti). */
export const migration0008: Migration = {
  version: 8,
  name: "held_carts",
  sql: `
CREATE TABLE held_cart (
  id TEXT PRIMARY KEY,
  label TEXT,
  total INTEGER NOT NULL CHECK (total >= 0),
  payload TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
`,
};
