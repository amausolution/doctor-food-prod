import type { Migration } from "../migrate.js";

/** Note libre saisie à l'ouverture de la caisse (ex. « manque de monnaie en pièces de 100 »). */
export const migration0009: Migration = {
  version: 9,
  name: "opening_note",
  sql: `ALTER TABLE cash_session ADD COLUMN opening_note TEXT;`,
};
