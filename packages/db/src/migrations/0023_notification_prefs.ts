import type { Migration } from "../migrate.js";

/** Notifications : chaque gérant ou admin vide ou supprime les siennes, sans toucher à celles des autres. */
export const migration0023: Migration = {
  version: 23,
  name: "notification_prefs",
  sql: `
CREATE TABLE notification_pref (
  user_id TEXT PRIMARY KEY,
  cleared_at TEXT,
  dismissed TEXT NOT NULL DEFAULT '[]'
) STRICT;
`,
};
