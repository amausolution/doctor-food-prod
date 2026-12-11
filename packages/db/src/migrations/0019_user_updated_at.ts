import type { Migration } from "../migrate.js";

/**
 * Comptes synchronisés dans les deux sens (poste ↔ serveur) : on garde la date de dernière modification de chaque compte,
 * posée automatiquement à chaque création ou modification faite sur ce poste. Le plus récent des deux côtés gagne.
 */
export const migration0019: Migration = {
  version: 19,
  name: "user_updated_at",
  sql: `
ALTER TABLE app_user ADD COLUMN updated_at TEXT;
UPDATE app_user SET updated_at = created_at;
CREATE TRIGGER trg_app_user_touch_insert AFTER INSERT ON app_user WHEN NEW.updated_at IS NULL
BEGIN UPDATE app_user SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id; END;
CREATE TRIGGER trg_app_user_touch_update AFTER UPDATE OF display_name, role, pin_hash, access, active ON app_user WHEN NEW.updated_at IS OLD.updated_at
BEGIN UPDATE app_user SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id; END;
`,
};
