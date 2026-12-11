import { createRequire } from "node:module";
import type { SqlDriver, SqlValue } from "./driver.js";

// Vite ne connaît pas encore `node:sqlite` : on le charge via require pour éviter sa résolution.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/**
 * Adaptateur node:sqlite (Node ≥ 22.13) : base fichier (mode WAL, clés étrangères) ou mémoire.
 * Utilisé par la caisse locale et les tests. Ne pas importer côté navigateur.
 */
export function openNodeSqlite(path = ":memory:"): SqlDriver & { close(): void } {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  let depth = 0;
  const driver: SqlDriver & { close(): void } = {
    exec: (sql) => db.exec(sql),
    run: (sql, params = []) => ({ changes: Number(db.prepare(sql).run(...(params as SqlValue[])).changes) }),
    all: <T>(sql: string, params: readonly SqlValue[] = []) =>
      db.prepare(sql).all(...(params as SqlValue[])).map((r) => ({ ...(r as object) }) as T),
    get: <T>(sql: string, params: readonly SqlValue[] = []) => {
      const r = db.prepare(sql).get(...(params as SqlValue[]));
      return r === undefined ? undefined : ({ ...(r as object) } as T);
    },
    transaction<T>(fn: () => T): T {
      const name = `sp_${depth}`;
      db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${name}`);
      depth++;
      try {
        const out = fn();
        depth--;
        db.exec(depth === 0 ? "COMMIT" : `RELEASE ${name}`);
        return out;
      } catch (e) {
        depth--;
        db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`);
        throw e;
      }
    },
    close: () => db.close(),
  };
  return driver;
}
