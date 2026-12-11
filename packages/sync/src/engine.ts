import type { SqlDriver } from "@fastfood/db";
import type { HlcClock } from "./hlc.js";
import type { PushResponse, RemoteOp, SyncTransport, WireOp } from "./transport.js";

export const MAX_BATCH = 500;

export interface EngineOptions {
  deviceId: string;
  db: SqlDriver;
  transport: SyncTransport;
  clock?: HlcClock;
  /** ms epoch */
  now?: () => number;
  batchSize?: number;
  pullPageSize?: number;
  /** Écart d'horloge (ms) au-delà duquel on alerte le manager. */
  driftAlertMs?: number;
  /** Jitter ajouté au backoff (0..1) ; 0 en test. */
  jitter?: () => number;
  /** Appelé pour chaque opération distante reçue, dans la transaction d'application. */
  onRemote?: (op: RemoteOp) => void;
  /** Avancement de la réception : position atteinte et dernier numéro connu du serveur (barre de progression). */
  onProgress?: (cursor: number, latest: number) => void;
}

export interface SyncStatus {
  pending: number;
  dead: number;
  oldestPendingAt: string | null;
  lastError: string | null;
  clockDriftMs: number | null;
  driftAlert: boolean;
  cursor: number;
}

export interface SyncSummary {
  pushed: number;
  duplicates: number;
  rejected: number;
  retried: number;
  pulled: number;
  error?: string;
}

/** Attente exponentielle plafonnée : 2^n secondes, max 5 min. */
export function backoffMs(attempts: number, jitter = 0): number {
  const base = Math.min(1000 * 2 ** Math.max(0, attempts), 300_000);
  return Math.round(base * (1 + 0.2 * jitter));
}

export class SyncEngine {
  private readonly db: SqlDriver;
  private readonly now: () => number;
  private readonly batchSize: number;
  private readonly pullPage: number;
  private readonly driftAlertMs: number;
  private readonly jitter: () => number;
  private driftMs: number | null = null;
  private lastError: string | null = null;

  constructor(private readonly o: EngineOptions) {
    this.db = o.db;
    this.now = o.now ?? Date.now;
    this.batchSize = Math.min(o.batchSize ?? MAX_BATCH, MAX_BATCH);
    this.pullPage = o.pullPageSize ?? 200;
    this.driftAlertMs = o.driftAlertMs ?? 120_000;
    this.jitter = o.jitter ?? (() => 0);
  }

  status(): SyncStatus {
    const p = this.db.get<{ n: number; oldest: string | null }>(
      "SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM outbox WHERE sent_at IS NULL AND dead = 0",
    )!;
    const dead = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE dead = 1")!.n;
    return {
      pending: p.n,
      dead,
      oldestPendingAt: p.oldest,
      lastError: this.lastError,
      clockDriftMs: this.driftMs,
      driftAlert: this.driftMs !== null && Math.abs(this.driftMs) > this.driftAlertMs,
      cursor: this.cursor(),
    };
  }

  /** Envoie tout ce qui est dû (lots ≤ 500), puis récupère les changements des autres postes. */
  async sync(): Promise<SyncSummary> {
    const s: SyncSummary = { pushed: 0, duplicates: 0, rejected: 0, retried: 0, pulled: 0 };
    try {
      await this.pushAll(s);
      await this.pullAll(s);
      this.lastError = null;
    } catch (e) {
      this.lastError = (e as Error).message;
      s.error = this.lastError;
    }
    return s;
  }

  private dueBatch(): (WireOp & { id: string; attempts: number })[] {
    const nowIso = new Date(this.now()).toISOString();
    return this.db
      .all<{ id: string; idempotency_key: string; op_type: string; entity: string; entity_id: string; payload: string; hlc: string | null; created_at: string; attempts: number }>(
        `SELECT id, idempotency_key, op_type, entity, entity_id, payload, hlc, created_at, attempts FROM outbox
         WHERE sent_at IS NULL AND dead = 0 AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY created_at, rowid LIMIT ?`,
        [nowIso, this.batchSize],
      )
      .map((r) => ({
        id: r.id,
        attempts: r.attempts,
        idempotencyKey: r.idempotency_key,
        opType: r.op_type,
        entity: r.entity,
        entityId: r.entity_id,
        payload: r.payload,
        hlc: r.hlc,
        createdAt: r.created_at,
      }));
  }

  private async pushAll(sum: SyncSummary): Promise<void> {
    let lastFirst: string | null = null;
    for (;;) {
      const batch = this.dueBatch();
      if (batch.length === 0) return;
      // Garde-fou : si le lot n'a pas avancé (écriture locale impossible), on s'arrête au lieu de boucler.
      if (batch[0]!.id === lastFirst) throw new Error("SYNC_NO_PROGRESS: l'outbox n'avance pas");
      lastFirst = batch[0]!.id;
      let res: PushResponse;
      try {
        res = await this.o.transport.push({
          deviceId: this.o.deviceId,
          ops: batch.map(({ id: _i, attempts: _a, ...wire }) => wire),
        });
      } catch (e) {
        // Réseau indisponible ou réponse perdue : tout le lot sera rejoué (idempotent côté serveur).
        for (const op of batch) this.fail(op.id, op.attempts, (e as Error).message);
        throw e;
      }
      this.noteServerTime(res.serverTime);
      const byKey = new Map(res.results.map((r) => [r.idempotencyKey, r]));
      const at = new Date(this.now()).toISOString();
      this.db.transaction(() => {
        for (const op of batch) {
          const r = byKey.get(op.idempotencyKey);
          if (!r || r.status === "retry") {
            this.fail(op.id, op.attempts, r?.error ?? "réponse incomplète");
            sum.retried++;
          } else if (r.status === "rejected") {
            this.db.run("UPDATE outbox SET dead = 1, last_error = ? WHERE id = ?", [r.error ?? "rejetée", op.id]);
            sum.rejected++;
          } else {
            this.db.run("UPDATE outbox SET sent_at = ?, last_error = NULL WHERE id = ?", [at, op.id]);
            if (r.status === "duplicate") sum.duplicates++;
            else sum.pushed++;
          }
        }
      });
      // Si tout le lot est en attente de réessai, inutile de reboucler.
      if (batch.every((op) => (byKey.get(op.idempotencyKey)?.status ?? "retry") === "retry")) return;
    }
  }

  private fail(id: string, attempts: number, error: string): void {
    const next = new Date(this.now() + backoffMs(attempts, this.jitter())).toISOString();
    this.db.run("UPDATE outbox SET attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?", [next, error, id]);
  }

  private cursor(): number {
    const r = this.db.get<{ value: string }>("SELECT value FROM sync_cursor WHERE name = 'server'");
    return r ? Number(r.value) : 0;
  }

  private async pullAll(sum: SyncSummary): Promise<void> {
    for (;;) {
      const cursor = this.cursor();
      const res = await this.o.transport.pull({ deviceId: this.o.deviceId, cursor, limit: this.pullPage });
      this.noteServerTime(res.serverTime);
      this.db.transaction(() => {
        for (const op of res.ops) {
          if (op.originDevice === this.o.deviceId) continue; // nos propres opérations
          if (this.o.clock && op.hlc) this.o.clock.receive(op.hlc);
          const n = this.db.run(
            `INSERT OR IGNORE INTO remote_event (server_seq, origin_device, op_type, entity, entity_id, payload, hlc, idempotency_key, applied_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [op.serverSeq, op.originDevice, op.opType, op.entity, op.entityId, op.payload, op.hlc, op.idempotencyKey, new Date(this.now()).toISOString()],
          ).changes;
          if (n === 1) {
            this.o.onRemote?.(op);
            sum.pulled++;
          }
        }
        this.db.run(
          "INSERT INTO sync_cursor (name, value, updated_at) VALUES ('server', ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
          [String(res.nextCursor), new Date(this.now()).toISOString()],
        );
      });
      this.o.onProgress?.(res.nextCursor, Math.max(res.latestSeq ?? res.nextCursor, res.nextCursor));
      if (!res.hasMore) return;
    }
  }

  private noteServerTime(serverTime: number): void {
    this.driftMs = this.now() - serverTime;
  }
}
