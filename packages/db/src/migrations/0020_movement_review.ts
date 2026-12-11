import type { Migration } from "../migrate.js";

/**
 * Sorties d'espèces : enregistrées tout de suite (l'argent est sorti du tiroir), puis validées ou rejetées par un manager.
 * Une entrée d'espèces n'a pas besoin de validation. Le contrôle est écrit une seule fois et ne se modifie plus.
 */
export const migration0020: Migration = {
  version: 20,
  name: "movement_review",
  sql: `
CREATE TABLE movement_review (
  movement_id TEXT PRIMARY KEY REFERENCES cash_movement(id),
  decision TEXT NOT NULL CHECK (decision IN ('validated','rejected')),
  by_user TEXT NOT NULL REFERENCES app_user(id),
  reason TEXT,
  at TEXT NOT NULL,
  CHECK (decision = 'validated' OR length(trim(coalesce(reason, ''))) > 0)
) STRICT;
CREATE TRIGGER trg_movement_review_no_update BEFORE UPDATE ON movement_review BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_movement_review_no_delete BEFORE DELETE ON movement_review BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
`,
};
