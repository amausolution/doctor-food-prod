import type { Migration } from "../migrate.js";

/**
 * Droits de connexion par application : « desktop » (poste caisse) et « pwa » (cuisine, gestion).
 * Un compte ne peut se connecter qu'aux applications listées ; un compte sans droit n'entre nulle part.
 */
export const migration0006: Migration = {
  version: 6,
  name: "user_access",
  sql: `
ALTER TABLE app_user ADD COLUMN access TEXT NOT NULL DEFAULT '[]';
UPDATE app_user SET access = CASE role
  WHEN 'cashier' THEN '["desktop"]'
  WHEN 'kitchen' THEN '["pwa"]'
  WHEN 'accountant' THEN '["pwa"]'
  ELSE '["desktop","pwa"]' END;
`,
};
