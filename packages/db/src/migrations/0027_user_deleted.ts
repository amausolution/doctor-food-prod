import type { Migration } from "../migrate.js";

/**
 * Compte supprimé par l'administrateur : la ligne reste (ventes, caisses et historique y renvoient) mais elle disparaît de l'équipe,
 * ne peut plus se connecter et la suppression se propage au serveur comme une modification (le plus récent gagne).
 */
export const migration0027: Migration = {
  version: 27,
  name: "user_deleted",
  sql: `
ALTER TABLE app_user ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER IF EXISTS trg_app_user_touch_update;
CREATE TRIGGER trg_app_user_touch_update AFTER UPDATE OF display_name, role, pin_hash, access, active, deleted ON app_user WHEN NEW.updated_at IS OLD.updated_at
BEGIN UPDATE app_user SET updated_at = CASE
  WHEN OLD.updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ','now') >= strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+1 seconds') THEN strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ELSE strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+1 seconds') END
WHERE id = NEW.id; END;
`,
};
