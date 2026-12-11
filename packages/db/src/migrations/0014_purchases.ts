import type { Migration } from "../migrate.js";

/** Achats : comment la marchandise a été payée (espèces, Wave, Orange Money, à crédit) et le montant réglé. */
export const migration0014: Migration = {
  version: 14,
  name: "purchases",
  sql: `
ALTER TABLE receipt ADD COLUMN payment_method TEXT;
ALTER TABLE receipt ADD COLUMN paid_amount INTEGER;
CREATE INDEX ix_receipt_received ON receipt(received_at);
`,
};
