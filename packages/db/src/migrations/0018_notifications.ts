import type { Migration } from "../migrate.js";

/** Boîte de notifications du gérant : ruptures, ouverture et fermeture de caisse… Le journal ne s'efface ni ne se modifie. */
export const migration0018: Migration = {
  version: 18,
  name: "notifications",
  sql: `
CREATE TABLE notification (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','alert')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_notification_at ON notification(created_at);
CREATE TRIGGER trg_notification_immutable_u BEFORE UPDATE ON notification BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_notification_immutable_d BEFORE DELETE ON notification BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
`,
};
