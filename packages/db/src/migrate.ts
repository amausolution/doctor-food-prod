import type { SqlDriver } from "./driver.js";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export class MigrationError extends Error {}

/** Empreinte rapide (cyrb53) pour détecter une migration modifiée après application. */
export function checksum(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Applique les migrations en attente, dans l'ordre, chacune dans sa transaction. Rejouable. */
export function migrate(db: SqlDriver, migrations: readonly Migration[], now: () => string = () => new Date().toISOString()): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT;`);
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.version === sorted[i - 1]!.version) {
      throw new MigrationError(`Version de migration en double : ${sorted[i]!.version}`);
    }
  }
  const applied = new Map(
    db.all<{ version: number; checksum: string }>("SELECT version, checksum FROM schema_migrations").map((r) => [r.version, r.checksum]),
  );
  const done: number[] = [];
  for (const m of sorted) {
    const sum = checksum(m.sql);
    const prev = applied.get(m.version);
    if (prev !== undefined) {
      if (prev !== sum) throw new MigrationError(`La migration ${m.version} (${m.name}) a été modifiée après application`);
      continue;
    }
    db.transaction(() => {
      db.exec(m.sql);
      db.run("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)", [m.version, m.name, sum, now()]);
    });
    done.push(m.version);
  }
  return done;
}
