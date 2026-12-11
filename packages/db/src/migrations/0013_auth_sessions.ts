import type { Migration } from "../migrate.js";

/** Connexions des utilisateurs : conservées en base (le jeton n'est jamais stocké, seulement son empreinte) pour rester connecté après un redémarrage. */
export const migration0013: Migration = {
  version: 13,
  name: "auth_sessions",
  sql: `
CREATE TABLE auth_session (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id),
  mode TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  device TEXT
) STRICT;
CREATE INDEX ix_auth_session_user ON auth_session(user_id);
`,
};
