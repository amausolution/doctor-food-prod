import { normalizeSnPhone } from "@fastfood/core";
import { appendAudit, type RepoDeps } from "./cashRepo.js";

export interface Customer {
  id: string;
  phone: string;
  name: string | null;
  address: string | null;
  notes: string | null;
  blocked: boolean;
}

export class CustomerError extends Error {
  constructor(
    public readonly code: "INVALID_PHONE" | "CUSTOMER_BLOCKED" | "NOT_FOUND",
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

interface Row {
  id: string;
  phone: string;
  name: string | null;
  address: string | null;
  notes: string | null;
  blocked: number;
}
const map = (r: Row): Customer => ({ id: r.id, phone: r.phone, name: r.name, address: r.address, notes: r.notes, blocked: r.blocked === 1 });

/** Clients de la commande téléphonique : recherche par numéro, création à la volée, blocage (anti-abus). */
export class CustomerRepo {
  constructor(private readonly d: RepoDeps) {}

  findByPhone(input: string): Customer | undefined {
    const phone = normalizeSnPhone(input);
    if (!phone) return undefined;
    const r = this.d.db.get<Row>("SELECT id, phone, name, address, notes, blocked FROM customer WHERE phone = ?", [phone]);
    return r ? map(r) : undefined;
  }

  /** Recherche au fil de la frappe : par fragment de numéro ou de nom. */
  search(q: string, limit = 8): Customer[] {
    const digits = q.replace(/\D/g, "");
    const rows = digits.length >= 3
      ? this.d.db.all<Row>("SELECT id, phone, name, address, notes, blocked FROM customer WHERE phone LIKE ? ORDER BY updated_at DESC LIMIT ?", [`%${digits}%`, limit])
      : q.trim().length >= 2
        ? this.d.db.all<Row>("SELECT id, phone, name, address, notes, blocked FROM customer WHERE name LIKE ? ORDER BY updated_at DESC LIMIT ?", [`%${q.trim()}%`, limit])
        : [];
    return rows.map(map);
  }

  /** Crée le client s'il est inconnu, sinon met à jour les champs fournis. Refuse un client bloqué. */
  upsert(input: { phone: string; name?: string; address?: string; notes?: string }, actorId: string): Customer {
    const phone = normalizeSnPhone(input.phone);
    if (!phone) throw new CustomerError("INVALID_PHONE", "Numéro sénégalais invalide (ex. 77 123 45 67)");
    return this.d.db.transaction(() => {
      const now = this.d.now();
      const cur = this.d.db.get<Row>("SELECT id, phone, name, address, notes, blocked FROM customer WHERE phone = ?", [phone]);
      if (cur?.blocked === 1) throw new CustomerError("CUSTOMER_BLOCKED", "Ce client est bloqué");
      if (!cur) {
        const id = this.d.newId();
        this.d.db.run("INSERT INTO customer (id, phone, name, address, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, phone, input.name?.trim() || null, input.address?.trim() || null, input.notes?.trim() || null, now, now]);
        appendAudit(this.d, { actorId, action: "customer.create", entity: "customer", entityId: id });
        return this.findByPhone(phone)!;
      }
      this.d.db.run("UPDATE customer SET name = ?, address = ?, notes = ?, updated_at = ? WHERE id = ?", [
        input.name?.trim() || cur.name,
        input.address?.trim() || cur.address,
        input.notes?.trim() || cur.notes,
        now,
        cur.id,
      ]);
      return this.findByPhone(phone)!;
    });
  }

  setBlocked(id: string, blocked: boolean, actorId: string): void {
    const n = this.d.db.run("UPDATE customer SET blocked = ?, updated_at = ? WHERE id = ?", [blocked ? 1 : 0, this.d.now(), id]).changes;
    if (n !== 1) throw new CustomerError("NOT_FOUND", "Client introuvable");
    appendAudit(this.d, { actorId, action: blocked ? "customer.block" : "customer.unblock", entity: "customer", entityId: id });
  }

  /** Commandes déjà passées par ce client (la dernière sert à « recommander en un geste »). */
  history(customerId: string, limit = 5): { orderId: string; number: string; total: number; at: string; status: string }[] {
    return this.d.db
      .all<{ id: string; number: string; total: number; created_at: string; status: string }>(
        "SELECT id, number, total, created_at, status FROM sales_order WHERE customer_id = ? ORDER BY created_at DESC LIMIT ?",
        [customerId, limit],
      )
      .map((r) => ({ orderId: r.id, number: r.number, total: r.total, at: r.created_at, status: r.status }));
  }

  /** Commandes jamais retirées (annulées) : alimente la liste de surveillance anti-abus. */
  cancelledCount(customerId: string): number {
    return this.d.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order WHERE customer_id = ? AND status = 'cancelled'", [customerId])?.n ?? 0;
  }
}
