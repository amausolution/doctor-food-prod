import { normalizeReference, reconcileMobile, type StatementRow } from "@fastfood/core";
import { appendAudit, type RepoDeps } from "./cashRepo.js";

export interface ReconcileSummary {
  matched: number;
  mismatched: number;
  stillUnmatchedPayments: number;
  unmatchedStatementLines: number;
}

export interface ReconciliationReportRow {
  provider: string;
  status: string;
  count: number;
  amount: number;
}

/** Rapprochement des paiements mobile money saisis en caisse avec les relevés des opérateurs (Wave, Orange Money…). */
export class MobileMoneyRepo {
  constructor(private readonly d: RepoDeps) {}

  /** Importe un relevé ; les références déjà importées sont ignorées (réimport sans risque). */
  importStatement(provider: string, rows: readonly StatementRow[], actorId: string): { imported: number; ignored: number; batchId: string } {
    return this.d.db.transaction(() => {
      const batchId = this.d.newId();
      const at = this.d.now();
      let imported = 0;
      for (const r of rows) {
        const n = this.d.db.run(
          `INSERT OR IGNORE INTO mobile_statement_line (id, provider, reference, reference_norm, amount, paid_at, batch_id, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [this.d.newId(), provider, r.reference, normalizeReference(r.reference), r.amount, r.paidAt, batchId, at],
        ).changes;
        imported += n;
      }
      appendAudit(this.d, { actorId, action: "mobile.statement.import", entity: "mobile_statement", entityId: batchId, payload: { provider, imported, ignored: rows.length - imported } });
      return { imported, ignored: rows.length - imported, batchId };
    });
  }

  /** Rapproche tous les paiements non soldés. Idempotent : peut être relancé après chaque import. */
  reconcile(actorId: string): ReconcileSummary {
    return this.d.db.transaction(() => {
      const payments = this.d.db.all<{ id: string; provider: string; reference: string; amount: number; reconciliation_status: string }>(
        "SELECT id, provider, reference, amount, reconciliation_status FROM payment WHERE method = 'mobile_money' AND reconciliation_status IN ('to_reconcile','disputed')",
      );
      const lines = this.d.db.all<{ id: string; provider: string; reference: string; amount: number }>(
        "SELECT id, provider, reference, amount FROM mobile_statement_line WHERE matched_payment_id IS NULL",
      );
      const res = reconcileMobile(payments, lines);
      for (const m of res.matched) {
        this.d.db.run("UPDATE payment SET reconciliation_status = 'reconciled' WHERE id = ?", [m.paymentId]);
        this.d.db.run("UPDATE mobile_statement_line SET matched_payment_id = ? WHERE id = ?", [m.paymentId, m.lineId]);
        this.enqueue("payment.reconciled", m.paymentId, { paymentId: m.paymentId, status: "reconciled" });
      }
      const alreadyDisputed = new Set(payments.filter((p) => p.reconciliation_status === "disputed").map((p) => p.id));
      for (const m of res.mismatched) {
        if (alreadyDisputed.has(m.paymentId)) continue; // litige déjà signalé : pas de doublon d'opération
        this.d.db.run("UPDATE payment SET reconciliation_status = 'disputed' WHERE id = ?", [m.paymentId]);
        this.enqueue("payment.disputed", m.paymentId, { paymentId: m.paymentId, status: "disputed", expected: m.expected, actual: m.actual });
      }
      appendAudit(this.d, {
        actorId,
        action: "mobile.reconcile",
        entity: "mobile_statement",
        entityId: "all",
        payload: { matched: res.matched.length, mismatched: res.mismatched.length },
      });
      return {
        matched: res.matched.length,
        mismatched: res.mismatched.length,
        stillUnmatchedPayments: res.unmatchedPayments.length,
        unmatchedStatementLines: res.unmatchedLines.length,
      };
    });
  }

  /** Paiements restés sans correspondance depuis plus de `hours` heures (à investiguer par le manager). */
  overdue(hours: number): { paymentId: string; provider: string; reference: string; amount: number; at: string }[] {
    const limit = new Date(new Date(this.d.now()).getTime() - hours * 3_600_000).toISOString();
    return this.d.db
      .all<{ id: string; provider: string; reference: string; amount: number; at: string }>(
        "SELECT id, provider, reference, amount, at FROM payment WHERE method = 'mobile_money' AND reconciliation_status = 'to_reconcile' AND at <= ? ORDER BY at",
        [limit],
      )
      .map((r) => ({ paymentId: r.id, provider: r.provider, reference: r.reference, amount: r.amount, at: r.at }));
  }

  report(): ReconciliationReportRow[] {
    return this.d.db.all<ReconciliationReportRow>(
      `SELECT provider, reconciliation_status AS status, COUNT(*) AS count, SUM(amount) AS amount FROM payment
       WHERE method = 'mobile_money' GROUP BY provider, reconciliation_status ORDER BY provider, reconciliation_status`,
    );
  }

  private enqueue(opType: string, entityId: string, payload: unknown): void {
    const at = this.d.now();
    this.d.db.run(
      "INSERT INTO outbox (id, op_type, entity, entity_id, payload, idempotency_key, created_at, hlc) VALUES (?, ?, 'payment', ?, ?, ?, ?, ?)",
      [this.d.newId(), opType, entityId, JSON.stringify(payload), `${opType}:${entityId}`, at, this.d.stamp ? this.d.stamp() : null],
    );
  }
}
