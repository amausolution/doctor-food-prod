import type { RepoDeps } from "./cashRepo.js";

export class DeliveryError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "BAD_STATE" | "UNPAID" | "RIDER_UNKNOWN",
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

export interface Rider {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
}

export type DeliveryStatus = "to_dispatch" | "out" | "delivered";

export interface DeliveryOrder {
  orderId: string;
  number: string;
  callNumber: number | null;
  total: number;
  /** Déjà encaissée (payée d'avance) ou à encaisser auprès du livreur / du client. */
  paid: boolean;
  status: DeliveryStatus;
  createdAt: string;
  pickupAt: string | null;
  note: string | null;
  customerName: string | null;
  customerPhone: string | null;
  address: string | null;
  riderId: string | null;
  riderName: string | null;
  dispatchedAt: string | null;
  kitchenStatus: string | null;
  lines: { name: string; qty: number }[];
}

interface Row {
  id: string;
  number: string;
  call_number: number | null;
  total: number;
  status: string;
  delivery_status: DeliveryStatus | null;
  created_at: string;
  pickup_at: string | null;
  note: string | null;
  cname: string | null;
  cphone: string | null;
  caddr: string | null;
  rider_id: string | null;
  rname: string | null;
  dispatched_at: string | null;
  kstatus: string | null;
}

/** Livreurs et tournées : qui est parti avec quelle commande, et quel argent doit revenir. */
export class DeliveryRepo {
  constructor(private readonly d: RepoDeps) {}

  riders(includeInactive = false): Rider[] {
    return this.d.db
      .all<{ id: string; name: string; phone: string | null; active: number }>(`SELECT id, name, phone, active FROM rider ${includeInactive ? "" : "WHERE active = 1"} ORDER BY name`)
      .map((r) => ({ id: r.id, name: r.name, phone: r.phone, active: r.active === 1 }));
  }

  addRider(name: string, phone?: string): Rider {
    const n = name.trim();
    if (!n) throw new DeliveryError("RIDER_UNKNOWN", "Nom du livreur obligatoire");
    const id = this.d.newId();
    this.d.db.run("INSERT INTO rider (id, name, phone, created_at) VALUES (?, ?, ?, ?)", [id, n, phone?.trim() || null, this.d.now()]);
    return { id, name: n, phone: phone?.trim() || null, active: true };
  }

  setRiderActive(id: string, active: boolean): void {
    if (this.d.db.run("UPDATE rider SET active = ? WHERE id = ?", [active ? 1 : 0, id]).changes === 0) throw new DeliveryError("RIDER_UNKNOWN", "Livreur introuvable");
  }

  /** Livraisons en cours (à partir, en route) et celles livrées aujourd'hui (`deliveredSince`). */
  board(opts: { deliveredSince?: string } = {}): DeliveryOrder[] {
    const rows = this.d.db.all<Row>(
      `SELECT o.id, o.number, o.call_number, o.total, o.status, COALESCE(o.delivery_status, 'to_dispatch') AS delivery_status, o.created_at, o.pickup_at, o.note,
              c.name AS cname, c.phone AS cphone, c.address AS caddr, o.rider_id, r.name AS rname, o.dispatched_at, k.status AS kstatus
       FROM sales_order o
       LEFT JOIN customer c ON c.id = o.customer_id
       LEFT JOIN rider r ON r.id = o.rider_id
       LEFT JOIN kitchen_ticket k ON k.order_id = o.id
       WHERE o.service_type = 'delivery' AND o.status IN ('paid','pending_payment')
         AND (COALESCE(o.delivery_status, 'to_dispatch') <> 'delivered' OR o.delivered_at >= ?)
       ORDER BY o.created_at`,
      [opts.deliveredSince ?? "9999"],
    );
    return rows.map((r) => ({
      orderId: r.id,
      number: r.number,
      callNumber: r.call_number,
      total: r.total,
      paid: r.status === "paid",
      status: r.delivery_status!,
      createdAt: r.created_at,
      pickupAt: r.pickup_at,
      note: r.note,
      customerName: r.cname,
      customerPhone: r.cphone,
      address: r.caddr,
      riderId: r.rider_id,
      riderName: r.rname,
      dispatchedAt: r.dispatched_at,
      kitchenStatus: r.kstatus,
      lines: this.d.db.all<{ name: string; qty: number }>("SELECT name, qty FROM order_line WHERE order_id = ? AND parent_line_id IS NULL ORDER BY rowid", [r.id]),
    }));
  }

  /** Argent encore dehors : commandes parties avec un livreur et pas encore encaissées. */
  cashOutstanding(): { riderId: string; riderName: string; count: number; amount: number }[] {
    return this.d.db
      .all<{ rider_id: string; name: string; n: number; amount: number }>(
        `SELECT o.rider_id, r.name, COUNT(*) AS n, SUM(o.total) AS amount FROM sales_order o JOIN rider r ON r.id = o.rider_id
         WHERE o.delivery_status = 'out' AND o.status = 'pending_payment' GROUP BY o.rider_id, r.name ORDER BY r.name`,
      )
      .map((r) => ({ riderId: r.rider_id, riderName: r.name, count: r.n, amount: r.amount }));
  }

  private order(orderId: string) {
    const o = this.d.db.get<{ id: string; status: string; service_type: string; delivery_status: DeliveryStatus | null }>("SELECT id, status, service_type, delivery_status FROM sales_order WHERE id = ?", [orderId]);
    if (!o) throw new DeliveryError("NOT_FOUND", "Commande introuvable");
    if (o.service_type !== "delivery") throw new DeliveryError("BAD_STATE", "Cette commande n'est pas une livraison");
    if (o.status === "cancelled") throw new DeliveryError("BAD_STATE", "Commande annulée");
    return { ...o, delivery_status: o.delivery_status ?? ("to_dispatch" as DeliveryStatus) };
  }

  dispatch(orderId: string, riderId: string): void {
    this.d.db.transaction(() => {
      const o = this.order(orderId);
      if (o.delivery_status !== "to_dispatch") throw new DeliveryError("BAD_STATE", o.delivery_status === "out" ? "Déjà partie avec un livreur" : "Déjà livrée");
      if (!this.d.db.get("SELECT id FROM rider WHERE id = ? AND active = 1", [riderId])) throw new DeliveryError("RIDER_UNKNOWN", "Livreur inconnu ou inactif");
      this.d.db.run("UPDATE sales_order SET delivery_status = 'out', rider_id = ?, dispatched_at = ? WHERE id = ?", [riderId, this.d.now(), orderId]);
    });
  }

  /** Le livreur revient (ou la livraison est faite) : la commande doit être payée. */
  complete(orderId: string): void {
    this.d.db.transaction(() => {
      const o = this.order(orderId);
      if (o.delivery_status === "delivered") throw new DeliveryError("BAD_STATE", "Déjà livrée");
      if (o.status !== "paid") throw new DeliveryError("UNPAID", "Encaissez la commande avant de la marquer livrée");
      this.d.db.run("UPDATE sales_order SET delivery_status = 'delivered', delivered_at = ? WHERE id = ?", [this.d.now(), orderId]);
    });
  }

  /** Le livreur est revenu sans livrer : la commande repart à « à partir » (annulation = procédure habituelle avec manager). */
  recall(orderId: string): void {
    this.d.db.transaction(() => {
      const o = this.order(orderId);
      if (o.delivery_status !== "out") throw new DeliveryError("BAD_STATE", "Cette commande n'est pas en route");
      this.d.db.run("UPDATE sales_order SET delivery_status = 'to_dispatch', rider_id = NULL, dispatched_at = NULL WHERE id = ?", [orderId]);
    });
  }
}
