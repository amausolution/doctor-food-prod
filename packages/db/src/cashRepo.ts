import {
  applyCashEvent,
  buildZReport,
  CashError,
  replayCashEvents,
  type Approver,
  type CashEvent,
  type CashOptions,
  type CashSessionState,
  type PaymentInput,
  type ZReport,
  DEFAULT_CASH_OPTIONS,
  NO_REFERENCE_PREFIX,
  normalizeReference,
} from "@fastfood/core";
import type { SqlDriver } from "./driver.js";

export interface RepoDeps {
  db: SqlDriver;
  /** Empreinte déterministe (ex. SHA-256 hexadécimal) pour la chaîne d'audit. */
  hash: (input: string) => string;
  now: () => string;
  newId: () => string;
  /** Horodatage HLC attaché aux opérations de l'outbox (ordre causal entre postes). */
  stamp?: () => string;
  options?: CashOptions;
}

export interface OrderLineInput {
  id?: string;
  itemId: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  vatRateBp?: number;
  vatAmount?: number;
  parentLineId?: string;
  kind?: "item" | "modifier" | "supplement" | "menu_component";
  allocatedShare?: number;
}

export interface OrderInput {
  channel: "counter" | "phone" | "kiosk" | "web" | "delivery_partner";
  serviceType: "dine_in" | "takeaway" | "delivery" | "drive";
  total: number;
  businessDay: string;
  lines: OrderLineInput[];
  /** Commande téléphonique : client, heure de retrait/livraison promise, remarque. */
  customerId?: string;
  pickupAt?: string;
  note?: string;
  /** Remise accordée (déjà déduite de `total`), son motif et qui l'a autorisée. */
  discount?: number;
  discountReason?: string;
  discountBy?: string;
  /** Utilisateur qui a réellement vendu (peut différer du caissier qui a ouvert la session). */
  sellerId?: string;
}

export interface SaleResult {
  orderId: string;
  /** Numéro de ticket fiscal (continu, sans trou, préfixe du poste), ex. « C1-000042 ». */
  ticketNumber: string;
  /** Numéro d'appel (chevalet), remis à 1 à chaque journée commerciale. */
  callNumber: number;
  /** Vrai si au moins un paiement en espèces : la caisse doit ouvrir le tiroir. */
  openDrawer: boolean;
  changeDue: number;
}

const GENESIS = "GENESIS";

export class CashRepo {
  constructor(private readonly d: RepoDeps) {}

  private get db() {
    return this.d.db;
  }
  private get opts() {
    return this.d.options ?? DEFAULT_CASH_OPTIONS;
  }

  /** Provisionne la séquence de tickets d'un poste (préfixe unique, ex. « C1 »). Idempotent. */
  ensureTicketSequence(deviceId: string, prefix: string): void {
    this.db.run("INSERT OR IGNORE INTO ticket_sequence (device_id, prefix, last_seq) VALUES (?, ?, 0)", [deviceId, prefix]);
    const row = this.db.get<{ prefix: string }>("SELECT prefix FROM ticket_sequence WHERE device_id = ?", [deviceId]);
    if (row?.prefix !== prefix) throw new Error(`Préfixe de poste déjà défini (${row?.prefix}) : ${prefix} refusé`);
  }

  /** Alloue le numéro suivant dans la transaction courante : si la transaction échoue, le numéro n'est pas consommé. */
  private allocateNumbers(deviceId: string, businessDay: string): { number: string; seq: number; callNumber: number } {
    const row = this.db.get<{ prefix: string; last_seq: number }>("SELECT prefix, last_seq FROM ticket_sequence WHERE device_id = ?", [deviceId]);
    if (!row) throw new Error(`TICKET_SEQUENCE_MISSING: aucun préfixe pour le poste ${deviceId}`);
    const seq = row.last_seq + 1;
    this.db.run("UPDATE ticket_sequence SET last_seq = ? WHERE device_id = ?", [seq, deviceId]);
    this.db.run(
      `INSERT INTO call_number_counter (device_id, business_day, last_value) VALUES (?, ?, 1)
       ON CONFLICT(device_id, business_day) DO UPDATE SET last_value = last_value + 1`,
      [deviceId, businessDay],
    );
    const counter = this.db.get<{ last_value: number }>("SELECT last_value FROM call_number_counter WHERE device_id = ? AND business_day = ?", [
      deviceId,
      businessDay,
    ])!.last_value;
    return { number: `${row.prefix}-${String(seq).padStart(6, "0")}`, seq, callNumber: ((counter - 1) % 999) + 1 };
  }

  /** Reconstruit l'état d'une session en rejouant son journal d'événements. */
  loadState(sessionId: string): CashSessionState | null {
    const rows = this.db.all<{ payload: string }>("SELECT payload FROM cash_event WHERE session_id = ? ORDER BY seq", [sessionId]);
    return replayCashEvents(rows.map((r) => JSON.parse(r.payload) as CashEvent), this.opts);
  }

  openSession(input: {
    deviceId: string;
    drawerId: string;
    operatorId: string;
    openingFloat: number;
    openingCount?: Record<number, number>;
    note?: string;
    businessDay: string;
  }): string {
    return this.db.transaction(() => {
      const busyDrawer = this.db.get("SELECT id FROM cash_session WHERE drawer_id = ? AND status = 'open'", [input.drawerId]);
      const busyOperator = this.db.get("SELECT id FROM cash_session WHERE operator_id = ? AND status = 'open'", [input.operatorId]);
      if (busyDrawer || busyOperator) {
        throw new CashError("SESSION_ALREADY_OPEN", "Tiroir ou opérateur déjà associé à une session ouverte");
      }
      const sessionId = this.d.newId();
      const at = this.d.now();
      const event: CashEvent = {
        type: "opened",
        sessionId,
        drawerId: input.drawerId,
        operatorId: input.operatorId,
        at,
        openingFloat: input.openingFloat,
        ...(input.openingCount ? { openingCount: input.openingCount } : {}),
      };
      applyCashEvent(null, event, this.opts); // valide les règles métier
      this.db.run(
        `INSERT INTO cash_session (id, device_id, drawer_id, operator_id, business_day, opened_at, opening_float, opening_count, opening_note, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
        [sessionId, input.deviceId, input.drawerId, input.operatorId, input.businessDay, at, input.openingFloat, JSON.stringify(input.openingCount ?? {}), input.note?.trim() || null],
      );
      this.record(sessionId, event, input.operatorId, "cash_session.open");
      this.drawerEvent(sessionId, "open_count", at, null, null, null);
      return sessionId;
    });
  }

  createPendingOrder(sessionId: string, order: OrderInput, actorId: string, orderIdOverride?: string): string {
    return this.db.transaction(() => {
      const orderId = orderIdOverride ?? this.d.newId();
      this.step(sessionId, { type: "order_pending", orderId });
      this.insertOrder(sessionId, orderId, order, "pending_payment", 0);
      this.record(sessionId, { type: "order_pending", orderId }, actorId, "order.pending");
      return orderId;
    });
  }

  cancelPendingOrder(sessionId: string, orderId: string, reason: string, approvedBy: Approver): void {
    this.db.transaction(() => {
      if (!reason.trim()) throw new CashError("REASON_REQUIRED", "Motif obligatoire");
      if (approvedBy.role !== "manager" && approvedBy.role !== "admin") {
        throw new CashError("APPROVAL_REQUIRED", "Approbation d'un manager ou admin requise");
      }
      const event: CashEvent = { type: "order_settled", orderId };
      this.step(sessionId, event);
      const n = this.db.run("UPDATE sales_order SET status = 'cancelled' WHERE id = ? AND status = 'pending_payment'", [orderId]).changes;
      if (n !== 1) throw new CashError("INVALID_PAYMENT", "Commande introuvable ou non en attente");
      this.record(sessionId, event, approvedBy.userId, "order.cancel", { orderId, reason });
    });
  }

  recordSale(
    sessionId: string,
    input: {
      /** Commande en attente à encaisser. */
      orderId?: string;
      /** Identifiant imposé pour une NOUVELLE commande (ex. pour lier le stock avant l'encaissement). */
      newOrderId?: string;
      order: OrderInput;
      payments: PaymentInput[];
      roundingAdjustment?: number;
      /** Obligatoire pour un mobile money non vérifié au-dessus du seuil. */
      approvedBy?: Approver;
    },
    actorId: string,
  ): SaleResult {
    return this.db.transaction(() => {
      const at = this.d.now();
      const orderId = input.orderId ?? input.newOrderId ?? this.d.newId();
      // Référence facultative : sans référence, on enregistre un repère interne unique (la ligne reste « à rapprocher » à la main).
      const payments: PaymentInput[] = input.payments.map((p) =>
        p.method !== "mobile_money" ? p : { ...p, reference: p.reference?.trim() ? normalizeReference(p.reference) : `${NO_REFERENCE_PREFIX}${this.d.newId()}` },
      );
      // la remise d'une commande en attente est celle enregistrée à sa prise
      const discount = input.orderId ? (this.db.get<{ discount: number }>("SELECT discount FROM sales_order WHERE id = ?", [orderId])?.discount ?? 0) : (input.order.discount ?? 0);
      const event: CashEvent = {
        type: "sale",
        orderId,
        at,
        total: input.order.total,
        payments,
        ...(discount > 0 ? { discount } : {}),
        ...(input.roundingAdjustment ? { roundingAdjustment: input.roundingAdjustment } : {}),
        ...(input.approvedBy ? { approvedBy: input.approvedBy } : {}),
      };
      this.step(sessionId, event);
      let ticket: { number: string; callNumber: number };
      if (input.orderId) {
        const existing = this.db.get<{ total: number; status: string; number: string; call_number: number | null }>(
          "SELECT total, status, number, call_number FROM sales_order WHERE id = ?",
          [orderId],
        );
        if (!existing || existing.status !== "pending_payment" || existing.total !== input.order.total) {
          throw new CashError("PAYMENT_MISMATCH", "Commande en attente introuvable ou total différent");
        }
        this.db.run("UPDATE sales_order SET status = 'paid', rounding_adjustment = ? WHERE id = ?", [input.roundingAdjustment ?? 0, orderId]);
        ticket = { number: existing.number, callNumber: existing.call_number ?? 0 };
      } else {
        ticket = this.insertOrder(sessionId, orderId, input.order, "paid", input.roundingAdjustment ?? 0);
      }
      let changeDue = 0;
      let hasCash = false;
      for (const p of payments) {
        const change = p.method === "cash" && p.tendered !== undefined ? p.tendered - p.amount : 0;
        if (p.method === "cash") {
          hasCash = true;
          changeDue += change;
        }
        this.db.run(
          `INSERT INTO payment (id, order_id, session_id, method, provider, reference, amount, tendered, change_given, reconciliation_status, at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            this.d.newId(),
            orderId,
            sessionId,
            p.method,
            p.provider ?? null,
            p.reference ?? null,
            p.amount,
            p.tendered ?? null,
            change,
            p.method === "mobile_money" ? "to_reconcile" : "none",
            at,
          ],
        );
      }
      if (hasCash) this.drawerEvent(sessionId, "sale", at, orderId, null, null);
      this.issueFiscalTicket(sessionId, orderId, ticket.number, input.order.total, payments, at);
      this.record(sessionId, event, actorId, "sale.paid", { ticket: ticket.number });
      return { orderId, ticketNumber: ticket.number, callNumber: ticket.callNumber, openDrawer: hasCash, changeDue };
    });
  }

  /**
   * Remboursement d'un ticket payé (avoir) : l'argent repart par les moyens de paiement d'origine.
   * L'espèce sort du tiroir ; le mobile money est à renvoyer à la main depuis l'application de l'opérateur.
   */
  refundOrder(
    sessionId: string,
    orderId: string,
    input: { reason: string; disposition: "restock" | "waste" | "none"; approvedBy: Approver; lines?: { lineId: string; qty: number }[] },
  ): {
    refundId: string;
    number: string;
    amount: number;
    partial: boolean;
    lines: { lineId: string; qty: number; amount: number }[];
    payments: { method: "cash" | "mobile_money"; provider: string | null; amount: number }[];
  } {
    return this.db.transaction(() => {
      const order = this.db.get<{ id: string; status: string; number: string; device_id: string; total: number }>("SELECT id, status, number, device_id, total FROM sales_order WHERE id = ?", [orderId]);
      if (!order) throw new CashError("INVALID_PAYMENT", "Ticket introuvable");
      if (order.status !== "paid") throw new CashError("INVALID_PAYMENT", "Seul un ticket payé peut être remboursé");
      const pays = this.db.all<{ method: "cash" | "mobile_money"; provider: string | null; amount: number }>("SELECT method, provider, amount FROM payment WHERE order_id = ? ORDER BY rowid", [orderId]);
      const paid = pays.reduce((n, p) => n + p.amount, 0);
      const prior = this.db.all<{ amount: number; payments: string }>("SELECT amount, payments FROM refund WHERE order_id = ?", [orderId]);
      const refunded = prior.reduce((n, r) => n + r.amount, 0);
      const remaining = paid - refunded;
      if (remaining <= 0) throw new CashError("INVALID_PAYMENT", "Ce ticket a déjà été remboursé");

      // lignes principales (avec leurs options) et ce qui en a déjà été remboursé
      const all = this.db.all<{ id: string; parent_line_id: string | null; qty: number; line_total: number }>("SELECT id, parent_line_id, qty, line_total FROM order_line WHERE order_id = ? ORDER BY rowid", [orderId]);
      const tops = all.filter((l) => !l.parent_line_id).map((l) => ({ id: l.id, qty: l.qty, gross: l.line_total + all.filter((c) => c.parent_line_id === l.id).reduce((n, c) => n + c.line_total, 0) }));
      const done = new Map(this.db.all<{ line_id: string; q: number }>("SELECT rl.line_id, SUM(rl.qty) AS q FROM refund_line rl JOIN refund r ON r.id = rl.refund_id WHERE r.order_id = ? GROUP BY rl.line_id", [orderId]).map((r) => [r.line_id, r.q]));
      const grossAll = tops.reduce((n, l) => n + l.gross, 0);

      const chosen: { lineId: string; qty: number; amount: number }[] = [];
      let amount = remaining;
      let partial = false;
      if (input.lines && input.lines.length > 0) {
        const seen = new Set<string>();
        for (const sel of input.lines) {
          const t = tops.find((l) => l.id === sel.lineId);
          if (!t) throw new CashError("INVALID_PAYMENT", "Ligne inconnue pour ce ticket");
          if (seen.has(sel.lineId)) throw new CashError("INVALID_PAYMENT", "Ligne en double");
          seen.add(sel.lineId);
          const left = t.qty - (done.get(t.id) ?? 0);
          if (!Number.isInteger(sel.qty) || sel.qty < 1 || sel.qty > left) throw new CashError("INVALID_AMOUNT", `Quantité à rembourser invalide (reste ${left})`);
          chosen.push({ lineId: t.id, qty: sel.qty, amount: grossAll > 0 ? Math.round(((t.gross * sel.qty) / t.qty) * (paid / grossAll)) : 0 });
        }
        const finishes = tops.every((t) => t.qty - (done.get(t.id) ?? 0) === (chosen.find((c) => c.lineId === t.id)?.qty ?? 0));
        amount = finishes ? remaining : Math.min(remaining, chosen.reduce((n, c) => n + c.amount, 0));
        partial = !finishes;
        if (amount <= 0) throw new CashError("INVALID_AMOUNT", "Montant à rembourser nul");
      } else {
        // sans sélection : tout ce qui reste
        for (const t of tops) {
          const left = t.qty - (done.get(t.id) ?? 0);
          if (left > 0) chosen.push({ lineId: t.id, qty: left, amount: Math.round(((t.gross * left) / t.qty) * (grossAll > 0 ? paid / grossAll : 1)) });
        }
      }

      // répartition par moyen de paiement d'origine, au prorata de ce qui reste dans chacun
      const key = (m: string, pr: string | null) => `${m}|${pr ?? ""}`;
      const left = new Map<string, { method: "cash" | "mobile_money"; provider: string | null; amount: number }>();
      for (const p of pays) {
        const k = key(p.method, p.provider);
        left.set(k, { method: p.method, provider: p.provider, amount: (left.get(k)?.amount ?? 0) + p.amount });
      }
      for (const r of prior) for (const p of JSON.parse(r.payments) as { method: string; provider: string | null; amount: number }[]) {
        const e = left.get(key(p.method, p.provider));
        if (e) e.amount -= p.amount;
      }
      const buckets = [...left.values()].filter((b) => b.amount > 0);
      const shares = buckets.map((b) => ({ ...b, give: Math.floor((amount * b.amount) / remaining), frac: ((amount * b.amount) / remaining) % 1 }));
      let rest = amount - shares.reduce((n, x) => n + x.give, 0);
      for (const x of [...shares].sort((a, b) => b.frac - a.frac)) {
        if (rest <= 0) break;
        if (x.give < x.amount) (x.give++, rest--);
      }
      const payments = shares.filter((x) => x.give > 0).map((x) => ({ method: x.method, provider: x.provider, amount: x.give }));

      const refundId = this.d.newId();
      const at = this.d.now();
      const prefix = this.db.get<{ prefix: string }>("SELECT prefix FROM ticket_sequence WHERE device_id = ?", [order.device_id])?.prefix ?? "AV";
      const n = (this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM refund r JOIN sales_order o ON o.id = r.order_id WHERE o.device_id = ?", [order.device_id])?.n ?? 0) + 1;
      const number = `AV-${prefix}-${String(n).padStart(6, "0")}`;
      const event: CashEvent = {
        type: "refund",
        refundId,
        orderId,
        at,
        payments: payments.map((p) => ({ method: p.method, ...(p.provider ? { provider: p.provider } : {}), amount: p.amount })),
        reason: input.reason,
        approvedBy: input.approvedBy,
      };
      this.step(sessionId, event);
      const day = this.db.get<{ business_day: string }>("SELECT business_day FROM cash_session WHERE id = ?", [sessionId])!.business_day;
      this.db.run(
        "INSERT INTO refund (id, order_id, session_id, number, amount, payments, reason, disposition, approved_by, business_day, at, partial) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [refundId, orderId, sessionId, number, amount, JSON.stringify(payments), input.reason.trim(), input.disposition, input.approvedBy.userId, day, at, partial ? 1 : 0],
      );
      for (const c of chosen) this.db.run("INSERT INTO refund_line (refund_id, line_id, qty, amount) VALUES (?, ?, ?, ?)", [refundId, c.lineId, c.qty, c.amount]);
      if (payments.some((p) => p.method === "cash")) this.drawerEvent(sessionId, "movement", at, orderId, `Remboursement ${order.number}`, input.approvedBy.userId);
      this.record(sessionId, event, input.approvedBy.userId, "sale.refund", { ticket: order.number, refund: number, amount, partial });
      return { refundId, number, amount, partial, lines: chosen, payments };
    });
  }

  /**
   * Entrée ou sortie d'espèces : enregistrée aussitôt (l'argent a bougé), jamais bloquée par une validation.
   * Une entrée n'est pas à valider. Une sortie l'est par un manager ensuite, sauf si c'est un manager qui l'enregistre.
   */
  addMovement(sessionId: string, m: { kind: "in" | "out"; amount: number; reason: string; by: Approver }): string {
    return this.db.transaction(() => {
      const id = this.d.newId();
      const at = this.d.now();
      const event: CashEvent = { type: "movement", id, kind: m.kind, amount: m.amount, reason: m.reason, at, approvedBy: m.by };
      this.step(sessionId, event);
      this.db.run("INSERT INTO cash_movement (id, session_id, kind, amount, reason, approved_by, at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
        id,
        sessionId,
        m.kind,
        m.amount,
        m.reason.trim(),
        m.by.userId,
        at,
      ]);
      if (m.kind === "out" && (m.by.role === "manager" || m.by.role === "admin")) this.db.run("INSERT INTO movement_review (movement_id, decision, by_user, reason, at) VALUES (?, 'validated', ?, NULL, ?)", [id, m.by.userId, at]);
      this.drawerEvent(sessionId, "movement", at, null, m.reason.trim(), m.by.userId);
      this.record(sessionId, event, m.by.userId, "cash.movement");
      return id;
    });
  }

  /** Sorties d'espèces en attente de décision du manager (les plus anciennes d'abord). */
  pendingMovements(): { id: string; sessionId: string; amount: number; reason: string; at: string; by: string; byName: string | null }[] {
    return this.db
      .all<{ id: string; session_id: string; amount: number; reason: string; at: string; approved_by: string; name: string | null }>(
        "SELECT m.id, m.session_id, m.amount, m.reason, m.at, m.approved_by, u.display_name AS name FROM cash_movement m LEFT JOIN app_user u ON u.id = m.approved_by WHERE m.kind = 'out' AND NOT EXISTS (SELECT 1 FROM movement_review r WHERE r.movement_id = m.id) ORDER BY m.at, m.rowid",
      )
      .map((r) => ({ id: r.id, sessionId: r.session_id, amount: r.amount, reason: r.reason, at: r.at, by: r.approved_by, byName: r.name }));
  }

  /** Le manager valide ou rejette une sortie. Le rejet demande un motif ; l'argent reste compté sorti du tiroir (il a bien été retiré), mais la dépense est signalée. */
  reviewMovement(id: string, decision: "validated" | "rejected", approver: Approver, reason?: string): void {
    this.db.transaction(() => {
      if (approver.role !== "manager" && approver.role !== "admin") throw new CashError("APPROVAL_REQUIRED", "Approbation d'un manager ou admin requise");
      const m = this.db.get<{ kind: string; session_id: string; amount: number; reason: string }>("SELECT kind, session_id, amount, reason FROM cash_movement WHERE id = ?", [id]);
      if (!m || m.kind !== "out") throw new CashError("NOT_FOUND", "Sortie d'espèces inconnue");
      if (this.db.get("SELECT 1 FROM movement_review WHERE movement_id = ?", [id])) throw new CashError("ALREADY_DECIDED", "Cette sortie a déjà été traitée");
      if (decision === "rejected" && !(reason ?? "").trim()) throw new CashError("REASON_REQUIRED", "Motif du rejet obligatoire");
      this.db.run("INSERT INTO movement_review (movement_id, decision, by_user, reason, at) VALUES (?, ?, ?, ?, ?)", [id, decision, approver.userId, reason?.trim() ?? null, this.d.now()]);
      appendAudit(this.d, { actorId: approver.userId, action: decision === "validated" ? "cash.movement_validated" : "cash.movement_rejected", entity: "cash_movement", entityId: id, payload: { amount: m.amount, ...(reason ? { reason: reason.trim() } : {}) } });
    });
  }

  /** Décision du manager pour une sortie, si elle a été prise. */
  movementReview(id: string): { decision: "validated" | "rejected"; by: string | null; reason: string | null; at: string } | null {
    const r = this.db.get<{ decision: "validated" | "rejected"; name: string | null; reason: string | null; at: string }>("SELECT r.decision, u.display_name AS name, r.reason, r.at FROM movement_review r LEFT JOIN app_user u ON u.id = r.by_user WHERE r.movement_id = ?", [id]);
    return r ? { decision: r.decision, by: r.name, reason: r.reason, at: r.at } : null;
  }

  noSale(sessionId: string, reason: string, approvedBy: Approver): void {
    this.db.transaction(() => {
      const at = this.d.now();
      const event: CashEvent = { type: "no_sale", reason, at, approvedBy };
      this.step(sessionId, event);
      this.drawerEvent(sessionId, "no_sale", at, null, reason.trim(), approvedBy.userId);
      this.record(sessionId, event, approvedBy.userId, "cash.no_sale", { reason });
    });
  }

  /**
   * Fermeture par le caissier : le comptage est figé, l'écart calculé, la caisse n'accepte plus rien.
   * La fermeture reste « à valider » : le Z (et son numéro) n'existe qu'après la validation d'un manager.
   */
  closeSession(
    sessionId: string,
    input: { countedCash: number; closingCount?: Record<number, number>; varianceReason?: string },
    actorId: string,
  ): { state: CashSessionState } {
    return this.db.transaction(() => {
      const at = this.d.now();
      const event: CashEvent = {
        type: "closed",
        at,
        countedCash: input.countedCash,
        ...(input.closingCount ? { closingCount: input.closingCount } : {}),
        ...(input.varianceReason ? { varianceReason: input.varianceReason } : {}),
      };
      const next = this.step(sessionId, event);
      this.db.run(
        `UPDATE cash_session SET status = 'closed', closed_at = ?, expected_cash = ?, counted_cash = ?, variance = ?, variance_reason = ?, closing_count = ?
         WHERE id = ?`,
        [at, next.expectedCash ?? 0, next.countedCash ?? 0, next.variance ?? 0, next.varianceReason ?? null, JSON.stringify(input.closingCount ?? {}), sessionId],
      );
      this.drawerEvent(sessionId, "close_count", at, null, null, null);
      this.record(sessionId, event, actorId, "cash_session.close");
      return { state: next };
    });
  }

  /** Validation de la fermeture par un manager (poste caisse ou PWA) : crée le Z définitif. Sans effet si déjà validée. */
  validateClosure(sessionId: string, approvedBy: Approver): { z: ZReport; zNumber: number; alreadyValidated: boolean } {
    return this.db.transaction(() => {
      const already = this.db.get<{ number: number; payload: string }>("SELECT number, payload FROM z_report WHERE session_id = ?", [sessionId]);
      if (already) return { z: JSON.parse(already.payload) as ZReport, zNumber: already.number, alreadyValidated: true };
      const at = this.d.now();
      const event: CashEvent = { type: "closure_validated", at, approvedBy };
      const next = this.step(sessionId, event);
      const z = buildZReport(next);
      const row = this.db.get<{ business_day: string }>("SELECT business_day FROM cash_session WHERE id = ?", [sessionId]);
      const zNumber = (this.db.get<{ n: number | null }>("SELECT MAX(number) AS n FROM z_report")?.n ?? 0) + 1;
      this.db.run("UPDATE cash_session SET closing_approved_by = ?, closing_validated_at = ? WHERE id = ?", [approvedBy.userId, at, sessionId]);
      this.db.run("INSERT INTO z_report (id, session_id, number, business_day, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
        this.d.newId(),
        sessionId,
        zNumber,
        row?.business_day ?? "",
        JSON.stringify(z),
        at,
      ]);
      this.record(sessionId, event, approvedBy.userId, "cash_session.close_validated", { zNumber });
      return { z, zNumber, alreadyValidated: false };
    });
  }

  /** Un manager refuse la fermeture (motif obligatoire) : elle reste « à valider » mais ne peut plus l'être avant un recomptage. */
  refuseClosure(sessionId: string, reason: string, approvedBy: Approver): void {
    this.db.transaction(() => {
      const at = this.d.now();
      const event: CashEvent = { type: "closure_refused", at, reason, approvedBy };
      this.step(sessionId, event);
      this.db.run("UPDATE cash_session SET closing_refused_reason = ? WHERE id = ?", [reason.trim(), sessionId]);
      const st = this.loadState(sessionId)!;
      this.db.run("INSERT INTO closing_review (id, session_id, kind, by_user, reason, counted_cash, variance, at) VALUES (?, ?, 'refused', ?, ?, ?, ?, ?)", [this.d.newId(), sessionId, approvedBy.userId, reason.trim(), st.countedCash ?? null, st.variance ?? null, at]);
      this.record(sessionId, event, approvedBy.userId, "cash_session.close_refused", { reason: reason.trim() });
    });
  }

  /** Nouveau comptage après un refus. L'ancien comptage reste dans le journal ; l'écart est recalculé sur le même « attendu ». */
  recountClosure(sessionId: string, input: { countedCash: number; closingCount?: Record<number, number>; varianceReason?: string }, actorId: string): { state: CashSessionState } {
    return this.db.transaction(() => {
      const at = this.d.now();
      const event: CashEvent = { type: "closure_recounted", at, countedCash: input.countedCash, ...(input.closingCount ? { closingCount: input.closingCount } : {}), ...(input.varianceReason ? { varianceReason: input.varianceReason } : {}) };
      const next = this.step(sessionId, event);
      this.db.run("UPDATE cash_session SET counted_cash = ?, variance = ?, variance_reason = ?, closing_count = ?, closing_refused_reason = NULL WHERE id = ?", [next.countedCash ?? 0, next.variance ?? 0, next.varianceReason ?? null, JSON.stringify(input.closingCount ?? {}), sessionId]);
      this.db.run("INSERT INTO closing_review (id, session_id, kind, by_user, reason, counted_cash, variance, at) VALUES (?, ?, 'recounted', ?, ?, ?, ?, ?)", [this.d.newId(), sessionId, actorId, input.varianceReason ?? null, next.countedCash ?? 0, next.variance ?? 0, at]);
      this.record(sessionId, event, actorId, "cash_session.recount");
      return { state: next };
    });
  }

  /** Fermeture et validation d'un coup (un manager qui ferme sa propre caisse). */
  closeAndValidate(
    sessionId: string,
    input: { countedCash: number; closingCount?: Record<number, number>; varianceReason?: string; approvedBy: Approver },
    actorId: string,
  ): { z: ZReport; zNumber: number } {
    return this.db.transaction(() => {
      this.closeSession(sessionId, input, actorId);
      const { z, zNumber } = this.validateClosure(sessionId, input.approvedBy);
      return { z, zNumber };
    });
  }

  /** Fermetures en attente de validation d'un manager (les plus anciennes d'abord). */
  pendingClosures(): {
    sessionId: string;
    businessDay: string;
    operatorId: string;
    operator: string;
    openedAt: string;
    closedAt: string;
    openingFloat: number;
    expectedCash: number;
    countedCash: number;
    variance: number;
    varianceReason: string | null;
    openingNote: string | null;
    closingCount: Record<number, number>;
    refusedReason: string | null;
  }[] {
    return this.db
      .all<{ id: string; business_day: string; operator_id: string; name: string; opened_at: string; closed_at: string; opening_float: number; expected_cash: number; counted_cash: number; variance: number; variance_reason: string | null; opening_note: string | null; closing_count: string; closing_refused_reason: string | null }>(
        `SELECT s.id, s.business_day, s.operator_id, u.display_name AS name, s.opened_at, s.closed_at, s.opening_float, s.expected_cash, s.counted_cash, s.variance, s.variance_reason, s.opening_note, s.closing_count, s.closing_refused_reason
         FROM cash_session s JOIN app_user u ON u.id = s.operator_id
         WHERE s.status = 'closed' AND s.closing_validated_at IS NULL ORDER BY s.closed_at`,
      )
      .map((r) => ({ sessionId: r.id, businessDay: r.business_day, operatorId: r.operator_id, operator: r.name, openedAt: r.opened_at, closedAt: r.closed_at, openingFloat: r.opening_float, expectedCash: r.expected_cash, countedCash: r.counted_cash, variance: r.variance, varianceReason: r.variance_reason, openingNote: r.opening_note, closingCount: JSON.parse(r.closing_count) as Record<number, number>, refusedReason: r.closing_refused_reason }));
  }

  /** Émet le ticket fiscal : numéro continu + chaînage de hachage avec le ticket précédent du poste. */
  private issueFiscalTicket(sessionId: string, orderId: string, number: string, total: number, payments: PaymentInput[], at: string): void {
    const deviceId = this.db.get<{ device_id: string }>("SELECT device_id FROM cash_session WHERE id = ?", [sessionId])!.device_id;
    const last = this.db.get<{ chain_seq: number; hash: string }>(
      "SELECT chain_seq, hash FROM fiscal_ticket WHERE device_id = ? ORDER BY chain_seq DESC LIMIT 1",
      [deviceId],
    );
    const chainSeq = (last?.chain_seq ?? 0) + 1;
    const prev = last?.hash ?? GENESIS;
    const hash = this.d.hash(ticketBody({ deviceId, chainSeq, number, total, issuedAt: at, prev, payments: paymentDigest(payments) }));
    this.db.run(
      "INSERT INTO fiscal_ticket (device_id, chain_seq, number, order_id, total, issued_at, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [deviceId, chainSeq, number, orderId, total, at, prev, hash],
    );
  }

  /** Valide l'événement contre l'état actuel (règles métier du noyau) et renvoie le nouvel état. */
  private step(sessionId: string, event: CashEvent): CashSessionState {
    const state = this.loadState(sessionId);
    return applyCashEvent(state, event, this.opts);
  }

  private insertOrder(
    sessionId: string,
    orderId: string,
    o: OrderInput,
    status: "pending_payment" | "paid",
    rounding: number,
  ): { number: string; callNumber: number } {
    const dev = this.db.get<{ device_id: string }>("SELECT device_id FROM cash_session WHERE id = ?", [sessionId]);
    if (!dev) throw new CashError("SESSION_NOT_OPEN", "Session introuvable");
    const n = this.allocateNumbers(dev.device_id, o.businessDay);
    this.db.run(
      `INSERT INTO sales_order (id, session_id, number, channel, service_type, status, total, rounding_adjustment, business_day, created_at, device_id, seq, call_number, customer_id, pickup_at, note, discount, discount_reason, discount_by, seller_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderId, sessionId, n.number, o.channel, o.serviceType, status, o.total, rounding, o.businessDay, this.d.now(), dev.device_id, n.seq, n.callNumber, o.customerId ?? null, o.pickupAt ?? null, o.note ?? null, o.discount ?? 0, o.discountReason ?? null, o.discountBy ?? null, o.sellerId ?? null],
    );
    for (const l of o.lines) {
      this.db.run(
        `INSERT INTO order_line (id, order_id, item_id, name, qty, unit_price, line_total, vat_rate_bp, vat_amount, parent_line_id, kind, allocated_share)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [l.id ?? this.d.newId(), orderId, l.itemId, l.name, l.qty, l.unitPrice, l.lineTotal, l.vatRateBp ?? 0, l.vatAmount ?? 0, l.parentLineId ?? null, l.kind ?? "item", l.allocatedShare ?? null],
      );
    }
    return { number: n.number, callNumber: n.callNumber };
  }

  private drawerEvent(sessionId: string, kind: string, at: string, orderId: string | null, reason: string | null, approvedBy: string | null): void {
    this.db.run("INSERT INTO drawer_event (id, session_id, kind, order_id, reason, approved_by, at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      this.d.newId(),
      sessionId,
      kind,
      orderId,
      reason,
      approvedBy,
      at,
    ]);
  }

  /** Journal d'événements + audit chaîné + outbox (synchronisation idempotente). */
  private record(sessionId: string, event: CashEvent, actorId: string, action: string, extra: Record<string, unknown> = {}): void {
    const at = this.d.now();
    const payload = JSON.stringify(event);
    this.db.run("INSERT INTO cash_event (session_id, type, payload, at) VALUES (?, ?, ?, ?)", [sessionId, event.type, payload, at]);
    const seq = this.db.get<{ seq: number }>("SELECT MAX(seq) AS seq FROM cash_event WHERE session_id = ?", [sessionId])!.seq;
    this.db.run(
      `INSERT INTO outbox (id, op_type, entity, entity_id, payload, idempotency_key, created_at, hlc) VALUES (?, 'cash_event', 'cash_session', ?, ?, ?, ?, ?)`,
      [this.d.newId(), sessionId, payload, `${sessionId}:${seq}`, at, this.d.stamp ? this.d.stamp() : null],
    );
    appendAudit(this.d, { actorId, action, entity: "cash_session", entityId: sessionId, payload: { type: event.type, ...extra } });
  }
}

export function appendAudit(
  d: Pick<RepoDeps, "db" | "hash" | "now" | "newId">,
  e: { actorId: string | null; action: string; entity: string; entityId: string; payload?: unknown },
): void {
  const last = d.db.get<{ hash: string }>("SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1");
  const prev = last?.hash ?? GENESIS;
  const id = d.newId();
  const at = d.now();
  const payload = JSON.stringify(e.payload ?? {});
  const hash = d.hash(auditBody({ id, at, actor_id: e.actorId, action: e.action, entity: e.entity, entity_id: e.entityId, payload, prev_hash: prev }));
  d.db.run(
    "INSERT INTO audit_log (id, at, actor_id, action, entity, entity_id, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, at, e.actorId, e.action, e.entity, e.entityId, payload, prev, hash],
  );
}

function auditBody(r: { id: string; at: string; actor_id: string | null; action: string; entity: string; entity_id: string; payload: string; prev_hash: string }): string {
  return [r.id, r.at, r.actor_id ?? "", r.action, r.entity, r.entity_id, r.payload, r.prev_hash].join("|");
}

/** Vérifie l'intégrité de la chaîne d'audit. */
export function verifyAuditChain(db: SqlDriver, hash: (s: string) => string): { ok: true } | { ok: false; brokenAtSeq: number } {
  const rows = db.all<{ seq: number; id: string; at: string; actor_id: string | null; action: string; entity: string; entity_id: string; payload: string; prev_hash: string; hash: string }>(
    "SELECT * FROM audit_log ORDER BY seq",
  );
  let prev = GENESIS;
  for (const r of rows) {
    if (r.prev_hash !== prev || hash(auditBody(r)) !== r.hash) return { ok: false, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  return { ok: true };
}

function paymentDigest(payments: PaymentInput[]): string {
  return payments.map((p) => `${p.method}:${p.provider ?? ""}:${p.reference ?? ""}:${p.amount}`).join(",");
}

function ticketBody(t: { deviceId: string; chainSeq: number; number: string; total: number; issuedAt: string; prev: string; payments: string }): string {
  return [t.deviceId, t.chainSeq, t.number, t.total, t.issuedAt, t.payments, t.prev].join("|");
}

/** Vérifie la chaîne de hachage des tickets émis par un poste (détecte toute modification ou suppression). */
export function verifyTicketChain(
  db: SqlDriver,
  hash: (s: string) => string,
  deviceId: string,
): { ok: true; count: number } | { ok: false; brokenAtChainSeq: number } {
  const rows = db.all<{ chain_seq: number; number: string; order_id: string; total: number; issued_at: string; prev_hash: string; hash: string }>(
    "SELECT chain_seq, number, order_id, total, issued_at, prev_hash, hash FROM fiscal_ticket WHERE device_id = ? ORDER BY chain_seq",
    [deviceId],
  );
  let prev = GENESIS;
  let expectedSeq = 1;
  for (const r of rows) {
    const pays = db.all<{ method: string; provider: string | null; reference: string | null; amount: number }>(
      "SELECT method, provider, reference, amount FROM payment WHERE order_id = ? ORDER BY rowid",
      [r.order_id],
    );
    const digest = pays.map((p) => `${p.method}:${p.provider ?? ""}:${p.reference ?? ""}:${p.amount}`).join(",");
    const body = ticketBody({ deviceId, chainSeq: r.chain_seq, number: r.number, total: r.total, issuedAt: r.issued_at, prev, payments: digest });
    if (r.chain_seq !== expectedSeq || r.prev_hash !== prev || hash(body) !== r.hash) return { ok: false, brokenAtChainSeq: r.chain_seq };
    prev = r.hash;
    expectedSeq++;
  }
  return { ok: true, count: rows.length };
}

/** Numéros de ticket manquants dans la séquence d'un poste (doit être vide : les annulés restent enregistrés). */
export function findTicketNumberGaps(db: SqlDriver, deviceId: string): number[] {
  const max = db.get<{ last_seq: number }>("SELECT last_seq FROM ticket_sequence WHERE device_id = ?", [deviceId])?.last_seq ?? 0;
  const present = new Set(db.all<{ seq: number }>("SELECT seq FROM sales_order WHERE device_id = ?", [deviceId]).map((r) => r.seq));
  const gaps: number[] = [];
  for (let i = 1; i <= max; i++) if (!present.has(i)) gaps.push(i);
  return gaps;
}
