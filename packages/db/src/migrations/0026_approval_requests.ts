import type { Migration } from "../migrate.js";

/**
 * Validations à distance : une action sensible du caissier (annulation, remise, tiroir sans vente…) attend la décision du gérant
 * depuis la PWA. Une demande acceptée sert une seule fois, pour la même action exactement (empreinte du contenu), par le même caissier.
 */
export const migration0026: Migration = {
  version: 26,
  name: "approval_requests",
  sql: `
CREATE TABLE approval_request (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  label TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '[]',
  requested_by TEXT NOT NULL REFERENCES app_user(id),
  requested_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','refused','cancelled','used')),
  decided_by TEXT REFERENCES app_user(id),
  decided_by_name TEXT,
  decided_at TEXT,
  decision_note TEXT,
  used_at TEXT
) STRICT;
CREATE INDEX ix_approval_request_status ON approval_request(status, requested_at);
`,
};
