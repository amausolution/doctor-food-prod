import type { Migration } from "../migrate.js";

/**
 * Changement de PIN (ou de compte) fait sur ce poste : sa date de modification passe toujours APRÈS la dernière version connue
 * (au moins une seconde), même si l'horloge du PC retarde sur celle du serveur. Sinon le serveur, « plus récent », remettait l'ancien PIN
 * à la synchronisation suivante.
 */
export const migration0025: Migration = {
  version: 25,
  name: "user_touch_after_last",
  sql: `
DROP TRIGGER IF EXISTS trg_app_user_touch_update;
CREATE TRIGGER trg_app_user_touch_update AFTER UPDATE OF display_name, role, pin_hash, access, active ON app_user WHEN NEW.updated_at IS OLD.updated_at
BEGIN UPDATE app_user SET updated_at = CASE
  WHEN OLD.updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ','now') >= strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+1 seconds') THEN strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ELSE strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+1 seconds') END
WHERE id = NEW.id; END;
`,
};
