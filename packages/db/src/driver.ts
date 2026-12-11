/**
 * Interface minimale d'accès SQL. Implémentations : node:sqlite (tests/outils Node),
 * Tauri/rusqlite (caisse), sql.js/OPFS ou IndexedDB-adapter (PWA) plus tard.
 */
export type SqlValue = string | number | null;

export interface SqlDriver {
  exec(sql: string): void;
  run(sql: string, params?: readonly SqlValue[]): { changes: number };
  all<T = Record<string, SqlValue>>(sql: string, params?: readonly SqlValue[]): T[];
  get<T = Record<string, SqlValue>>(sql: string, params?: readonly SqlValue[]): T | undefined;
  /** Exécute `fn` dans une transaction (imbrication = savepoint). Annule tout si `fn` lève. */
  transaction<T>(fn: () => T): T;
}
