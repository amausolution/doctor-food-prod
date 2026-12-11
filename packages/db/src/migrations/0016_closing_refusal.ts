import type { Migration } from "../migrate.js";

/**
 * Refus d'une fermeture par un manager et recomptage par le caissier, tant que la fermeture n'est pas validée.
 * Rien n'est effacé : chaque refus et chaque nouveau comptage reste dans `closing_review` (et dans le journal des événements).
 */
export const migration0016: Migration = {
  version: 16,
  name: "closing_refusal",
  sql: `
ALTER TABLE cash_session ADD COLUMN closing_refused_reason TEXT;

CREATE TABLE closing_review (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES cash_session(id),
  kind TEXT NOT NULL CHECK (kind IN ('refused','recounted')),
  by_user TEXT NOT NULL REFERENCES app_user(id),
  reason TEXT,
  counted_cash INTEGER,
  variance INTEGER,
  at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_closing_review_session ON closing_review(session_id, at);
CREATE TRIGGER trg_closing_review_no_update BEFORE UPDATE ON closing_review BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_closing_review_no_delete BEFORE DELETE ON closing_review BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;

DROP TRIGGER trg_session_closed_is_final;
CREATE TRIGGER trg_session_closed_is_final BEFORE UPDATE ON cash_session
WHEN OLD.status = 'closed' AND NOT (
  -- validation par un manager (une seule fois)
  (OLD.closing_validated_at IS NULL AND NEW.closing_validated_at IS NOT NULL AND NEW.closing_approved_by IS NOT NULL
   AND NEW.status IS OLD.status AND NEW.closed_at IS OLD.closed_at AND NEW.counted_cash IS OLD.counted_cash
   AND NEW.expected_cash IS OLD.expected_cash AND NEW.variance IS OLD.variance AND NEW.variance_reason IS OLD.variance_reason
   AND NEW.closing_count IS OLD.closing_count AND NEW.opening_float IS OLD.opening_float AND NEW.operator_id IS OLD.operator_id
   AND NEW.closing_refused_reason IS NULL)
  OR
  -- refus : seul le motif est posé (comptage et écart intacts)
  (OLD.closing_validated_at IS NULL AND NEW.closing_validated_at IS NULL AND NEW.closing_approved_by IS OLD.closing_approved_by
   AND OLD.closing_refused_reason IS NULL AND NEW.closing_refused_reason IS NOT NULL
   AND NEW.status IS OLD.status AND NEW.closed_at IS OLD.closed_at AND NEW.expected_cash IS OLD.expected_cash
   AND NEW.counted_cash IS OLD.counted_cash AND NEW.variance IS OLD.variance AND NEW.variance_reason IS OLD.variance_reason AND NEW.closing_count IS OLD.closing_count
   AND NEW.opening_float IS OLD.opening_float AND NEW.operator_id IS OLD.operator_id)
  OR
  -- recomptage : seulement après un refus ; le motif de refus est levé, le fond, l'attendu et l'opérateur ne bougent jamais
  (OLD.closing_validated_at IS NULL AND NEW.closing_validated_at IS NULL AND NEW.closing_approved_by IS OLD.closing_approved_by
   AND OLD.closing_refused_reason IS NOT NULL AND NEW.closing_refused_reason IS NULL
   AND NEW.status IS OLD.status AND NEW.closed_at IS OLD.closed_at AND NEW.expected_cash IS OLD.expected_cash
   AND NEW.opening_float IS OLD.opening_float AND NEW.operator_id IS OLD.operator_id)
)
BEGIN SELECT RAISE(ABORT, 'SESSION_CLOSED_IMMUTABLE'); END;
`,
};
