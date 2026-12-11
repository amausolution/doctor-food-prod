import type { Migration } from "../migrate.js";

/**
 * Fermeture en deux temps : le caissier ferme (comptage figé), un manager valide ensuite.
 * La session fermée reste immuable, sauf l'ajout, une seule fois, de la validation (qui, quand).
 */
export const migration0012: Migration = {
  version: 12,
  name: "closure_validation",
  sql: `
ALTER TABLE cash_session ADD COLUMN closing_validated_at TEXT;

DROP TRIGGER trg_session_closed_is_final;
-- les sessions déjà fermées avant cette version étaient validées à la fermeture
UPDATE cash_session SET closing_validated_at = closed_at WHERE status = 'closed' AND closing_validated_at IS NULL;

CREATE TRIGGER trg_session_closed_is_final BEFORE UPDATE ON cash_session
WHEN OLD.status = 'closed' AND NOT (
  OLD.closing_validated_at IS NULL AND NEW.closing_validated_at IS NOT NULL AND NEW.closing_approved_by IS NOT NULL
  AND NEW.status IS OLD.status AND NEW.closed_at IS OLD.closed_at AND NEW.counted_cash IS OLD.counted_cash
  AND NEW.expected_cash IS OLD.expected_cash AND NEW.variance IS OLD.variance AND NEW.variance_reason IS OLD.variance_reason
  AND NEW.closing_count IS OLD.closing_count AND NEW.opening_float IS OLD.opening_float AND NEW.operator_id IS OLD.operator_id
)
BEGIN SELECT RAISE(ABORT, 'SESSION_CLOSED_IMMUTABLE'); END;
`,
};
