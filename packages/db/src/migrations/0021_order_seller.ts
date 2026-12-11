import type { Migration } from "../migrate.js";

/** Qui a réellement vendu : un gérant peut vendre sur la caisse ouverte par un caissier. Vide = ancien ticket (le vendeur est alors le caissier de la session). */
export const migration0021: Migration = {
  version: 21,
  name: "order_seller",
  sql: `ALTER TABLE sales_order ADD COLUMN seller_id TEXT REFERENCES app_user(id);`,
};
