import type { Migration } from "../migrate.js";

/** Synchronisation : horodatage HLC, file morte, curseur de lecture, événements distants reçus. */
export const migration0002: Migration = {
  version: 2,
  name: "sync",
  sql: `
ALTER TABLE outbox ADD COLUMN hlc TEXT;
ALTER TABLE outbox ADD COLUMN last_error TEXT;
ALTER TABLE outbox ADD COLUMN dead INTEGER NOT NULL DEFAULT 0 CHECK (dead IN (0,1));

CREATE TABLE sync_cursor (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE remote_event (
  server_seq INTEGER PRIMARY KEY,
  origin_device TEXT NOT NULL,
  op_type TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  hlc TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  applied_at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_remote_event_entity ON remote_event(entity, entity_id);
`,
};
