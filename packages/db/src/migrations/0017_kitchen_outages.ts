import type { Migration } from "../migrate.js";

/**
 * Ruptures signalées par la cuisine : un produit (« Hamburger ») ou un ingrédient du stock (« Pain burger ») est déclaré épuisé.
 * La caisse ne peut plus le vendre tant que la cuisine ne l'a pas réactivé. Rien n'est supprimé : on garde qui, quand, et la levée.
 */
export const migration0017: Migration = {
  version: 17,
  name: "kitchen_outages",
  sql: `
CREATE TABLE kitchen_outage (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('item','stock')),
  target_id TEXT NOT NULL,
  note TEXT,
  reported_by TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  cleared_by TEXT,
  cleared_at TEXT
) STRICT;
CREATE UNIQUE INDEX ux_kitchen_outage_active ON kitchen_outage(kind, target_id) WHERE cleared_at IS NULL;
CREATE TRIGGER trg_kitchen_outage_no_delete BEFORE DELETE ON kitchen_outage BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_kitchen_outage_clear_once BEFORE UPDATE ON kitchen_outage
WHEN OLD.cleared_at IS NOT NULL OR NEW.cleared_at IS NULL OR NEW.kind IS NOT OLD.kind OR NEW.target_id IS NOT OLD.target_id OR NEW.reported_at IS NOT OLD.reported_at
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
`,
};
