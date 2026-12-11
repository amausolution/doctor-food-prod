import type { PullRequest, PullResponse, PushRequest, PushResponse, RemoteOp, SyncTransport } from "../transport.js";

/**
 * Serveur simulé pour les tests : unicité par clé d'idempotence, numéro de séquence global,
 * pannes réseau, réponses perdues (l'opération est enregistrée mais le client ne le sait pas).
 */
export class FakeServer implements SyncTransport {
  readonly ops: RemoteOp[] = [];
  private readonly keys = new Set<string>();
  seq = 0;
  serverTime = () => Date.now();
  /** Nombre d'appels à faire échouer avant l'appel (réseau coupé). */
  failBefore = 0;
  /** Nombre de réponses push à « perdre » après enregistrement. */
  loseResponse = 0;
  /** Clés à rejeter définitivement / à demander de réessayer. */
  rejectKeys = new Set<string>();
  retryKeys = new Set<string>();
  pullFailures = 0;

  async push(req: PushRequest): Promise<PushResponse> {
    if (this.failBefore > 0) {
      this.failBefore--;
      throw new Error("réseau indisponible");
    }
    const results: PushResponse["results"] = [];
    for (const op of req.ops) {
      if (this.rejectKeys.has(op.idempotencyKey)) {
        results.push({ idempotencyKey: op.idempotencyKey, status: "rejected", error: "refusée par le serveur" });
      } else if (this.retryKeys.has(op.idempotencyKey)) {
        results.push({ idempotencyKey: op.idempotencyKey, status: "retry", error: "occupé" });
      } else if (this.keys.has(op.idempotencyKey)) {
        results.push({ idempotencyKey: op.idempotencyKey, status: "duplicate" });
      } else {
        this.keys.add(op.idempotencyKey);
        this.ops.push({ ...op, serverSeq: ++this.seq, originDevice: req.deviceId });
        results.push({ idempotencyKey: op.idempotencyKey, status: "accepted" });
      }
    }
    if (this.loseResponse > 0) {
      this.loseResponse--;
      throw new Error("réponse perdue");
    }
    return { serverTime: this.serverTime(), results };
  }

  async pull(req: PullRequest): Promise<PullResponse> {
    if (this.pullFailures > 0) {
      this.pullFailures--;
      throw new Error("réseau indisponible (pull)");
    }
    const page = this.ops.filter((o) => o.serverSeq > req.cursor).slice(0, req.limit);
    const last = page.at(-1)?.serverSeq ?? req.cursor;
    return { serverTime: this.serverTime(), ops: page, nextCursor: last, hasMore: this.ops.some((o) => o.serverSeq > last) };
  }
}
