import type { Migration } from "../migrate.js";

/** Manager qui a validé la fermeture de caisse (chaque fermeture est validée). */
export const migration0011: Migration = {
  version: 11,
  name: "closing_approval",
  sql: `ALTER TABLE cash_session ADD COLUMN closing_approved_by TEXT REFERENCES app_user(id);`,
};
