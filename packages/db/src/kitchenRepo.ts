import type { RepoDeps } from "./cashRepo.js";

export type KitchenStatus = "new" | "preparing" | "ready" | "served" | "cancelled";

export interface KitchenTicket {
  orderId: string;
  number: string;
  callNumber: number | null;
  channel: string;
  serviceType: string;
  status: KitchenStatus;
  createdAt: string;
  startedAt: string | null;
  readyAt: string | null;
  pickupAt: string | null;
  note: string | null;
  customerName: string | null;
  customerPhone: string | null;
  lines: { id: string; parentId: string | null; kind: string; itemId: string; name: string; qty: number }[];
}

const NEXT: Record<KitchenStatus, KitchenStatus[]> = {
  new: ["preparing", "ready", "cancelled"],
  preparing: ["ready", "new", "cancelled"],
  ready: ["served", "preparing"],
  served: ["ready"], // rappel (recall) après une erreur
  cancelled: [],
};

export class KitchenError extends Error {
  constructor(message: string) {
    super(`KITCHEN_TRANSITION: ${message}`);
  }
}

/** Tickets de cuisine : un par commande, du plus ancien au plus récent ; le « bump » les fait avancer. */
export class KitchenRepo {
  constructor(private readonly d: RepoDeps) {}

  create(orderId: string): void {
    const now = this.d.now();
    this.d.db.run("INSERT OR IGNORE INTO kitchen_ticket (order_id, status, created_at, updated_at) VALUES (?, 'new', ?, ?)", [orderId, now, now]);
  }

  setStatus(orderId: string, to: KitchenStatus): void {
    const cur = this.d.db.get<{ status: KitchenStatus }>("SELECT status FROM kitchen_ticket WHERE order_id = ?", [orderId]);
    if (!cur) throw new KitchenError(`ticket inconnu : ${orderId}`);
    if (cur.status === to) return;
    if (!NEXT[cur.status].includes(to)) throw new KitchenError(`${cur.status} → ${to} interdit`);
    const now = this.d.now();
    const col = to === "preparing" ? "started_at" : to === "ready" ? "ready_at" : to === "served" ? "served_at" : null;
    this.d.db.run(`UPDATE kitchen_ticket SET status = ?, updated_at = ?${col ? `, ${col} = COALESCE(${col}, ?)` : ""} WHERE order_id = ?`, col ? [to, now, now, orderId] : [to, now, orderId]);
  }

  /** Ruptures en cours (les plus récentes d'abord). */
  activeOutages(): { id: string; kind: "item" | "stock"; targetId: string; note: string | null; reportedBy: string; reportedAt: string }[] {
    return this.d.db
      .all<{ id: string; kind: "item" | "stock"; target_id: string; note: string | null; reported_by: string; reported_at: string }>("SELECT id, kind, target_id, note, reported_by, reported_at FROM kitchen_outage WHERE cleared_at IS NULL ORDER BY reported_at DESC, rowid DESC")
      .map((r) => ({ id: r.id, kind: r.kind, targetId: r.target_id, note: r.note, reportedBy: r.reported_by, reportedAt: r.reported_at }));
  }

  /** Déclare une rupture (sans effet si déjà déclarée). */
  reportOutage(kind: "item" | "stock", targetId: string, note: string | null, userId: string): string {
    const have = this.d.db.get<{ id: string }>("SELECT id FROM kitchen_outage WHERE kind = ? AND target_id = ? AND cleared_at IS NULL", [kind, targetId]);
    if (have) return have.id;
    const id = this.d.newId();
    this.d.db.run("INSERT INTO kitchen_outage (id, kind, target_id, note, reported_by, reported_at) VALUES (?, ?, ?, ?, ?, ?)", [id, kind, targetId, note?.trim() || null, userId, this.d.now()]);
    return id;
  }

  /** Réactive : le produit ou l'ingrédient est de nouveau disponible. */
  clearOutage(id: string, userId: string): boolean {
    return this.d.db.run("UPDATE kitchen_outage SET cleared_at = ?, cleared_by = ? WHERE id = ? AND cleared_at IS NULL", [this.d.now(), userId, id]).changes > 0;
  }

  /** Avance au statut suivant (bump) : nouveau → en préparation → prêt → remis. */
  bump(orderId: string): KitchenStatus {
    const cur = this.d.db.get<{ status: KitchenStatus }>("SELECT status FROM kitchen_ticket WHERE order_id = ?", [orderId]);
    if (!cur) throw new KitchenError(`ticket inconnu : ${orderId}`);
    const next: KitchenStatus = cur.status === "new" ? "preparing" : cur.status === "preparing" ? "ready" : cur.status === "ready" ? "served" : cur.status;
    this.setStatus(orderId, next);
    return next;
  }

  /** Tickets à afficher : nouveaux, en préparation, prêts (et les remis des `servedMinutes` dernières minutes pour le rappel). */
  board(opts: { servedMinutes?: number } = {}): KitchenTicket[] {
    const since = new Date(new Date(this.d.now()).getTime() - (opts.servedMinutes ?? 15) * 60_000).toISOString();
    const rows = this.d.db.all<{
      order_id: string; status: KitchenStatus; created_at: string; started_at: string | null; ready_at: string | null; number: string; call_number: number | null;
      channel: string; service_type: string; pickup_at: string | null; note: string | null; cname: string | null; cphone: string | null;
    }>(
      `SELECT k.order_id, k.status, k.created_at, k.started_at, k.ready_at, o.number, o.call_number, o.channel, o.service_type, o.pickup_at, o.note,
              c.name AS cname, c.phone AS cphone
       FROM kitchen_ticket k JOIN sales_order o ON o.id = k.order_id LEFT JOIN customer c ON c.id = o.customer_id
       WHERE k.status IN ('new','preparing','ready') OR (k.status = 'served' AND k.served_at >= ?)
       ORDER BY k.created_at, k.rowid`,
      [since],
    );
    return rows.map((r) => ({
      orderId: r.order_id,
      number: r.number,
      callNumber: r.call_number,
      channel: r.channel,
      serviceType: r.service_type,
      status: r.status,
      createdAt: r.created_at,
      startedAt: r.started_at,
      readyAt: r.ready_at,
      pickupAt: r.pickup_at,
      note: r.note,
      customerName: r.cname,
      customerPhone: r.cphone,
      lines: this.d.db
        .all<{ id: string; parent_line_id: string | null; kind: string; item_id: string; name: string; qty: number }>(
          "SELECT id, parent_line_id, kind, item_id, name, qty FROM order_line WHERE order_id = ? ORDER BY rowid",
          [r.order_id],
        )
        .map((l) => ({ id: l.id, parentId: l.parent_line_id, kind: l.kind, itemId: l.item_id, name: l.name, qty: l.qty })),
    }));
  }
}
