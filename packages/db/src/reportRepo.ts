import type { ReceiptData, ReceiptLine, ReceiptPayment, ZData } from "@fastfood/core";
import { localDayMinutes } from "@fastfood/core";
import type { RepoDeps } from "./cashRepo.js";

export interface DaySummary {
  businessDay: string;
  tickets: number;
  total: number;
  average: number;
  vatCollected: number;
  cancelled: number;
  /** Remises accordées sur les tickets payés du jour. */
  discounts: number;
  /** Remboursements enregistrés ce jour (avoirs) et chiffre d'affaires net = total − remboursements. */
  refunds: { count: number; amount: number };
  net: number;
  byMethod: { method: string; provider: string | null; count: number; amount: number }[];
  byChannel: { channel: string; tickets: number; total: number }[];
  byHour: { hour: number; tickets: number; total: number }[];
  topItems: { itemId: string; name: string; qty: number; revenue: number }[];
  topSupplements: { itemId: string; name: string; qty: number; revenue: number }[];
}

export interface TicketListItem {
  orderId: string;
  number: string;
  callNumber: number | null;
  at: string;
  total: number;
  status: string;
  channel: string;
  methods: string[];
  customerName: string | null;
}

/** Rapports de vente : tout est recalculé depuis les ventes enregistrées (jamais de total stocké à part). */
export class ReportRepo {
  constructor(private readonly d: RepoDeps & { timeZone: string }) {}

  private get db() {
    return this.d.db;
  }

  daySummary(businessDay: string): DaySummary {
    const t = this.db.get<{ n: number; total: number | null }>("SELECT COUNT(*) AS n, SUM(total + rounding_adjustment) AS total FROM sales_order WHERE business_day = ? AND status = 'paid'", [businessDay])!;
    const tickets = t.n;
    const total = t.total ?? 0;
    const orders = this.db.all<{ created_at: string; total: number; channel: string }>(
      "SELECT created_at, total + rounding_adjustment AS total, channel FROM sales_order WHERE business_day = ? AND status = 'paid'",
      [businessDay],
    );
    const hours = new Map<number, { tickets: number; total: number }>();
    for (const o of orders) {
      const h = Math.floor(localDayMinutes(new Date(o.created_at), this.d.timeZone).minutes / 60);
      const cur = hours.get(h) ?? { tickets: 0, total: 0 };
      hours.set(h, { tickets: cur.tickets + 1, total: cur.total + o.total });
    }
    const items = new Map<string, { itemId: string; name: string; qty: number; revenue: number }>();
    const add = (rows: { item_id: string; name: string; qty: number; revenue: number | null }[]) => {
      for (const r of rows) {
        const cur = items.get(r.item_id) ?? { itemId: r.item_id, name: r.name, qty: 0, revenue: 0 };
        items.set(r.item_id, { ...cur, qty: cur.qty + r.qty, revenue: cur.revenue + (r.revenue ?? 0) });
      }
    };
    const base = "FROM order_line l JOIN sales_order o ON o.id = l.order_id WHERE o.business_day = ? AND o.status = 'paid'";
    add(this.db.all(`SELECT l.item_id, MIN(l.name) AS name, SUM(l.qty) AS qty, SUM(l.line_total) AS revenue ${base} AND l.kind = 'item'
                     AND NOT EXISTS (SELECT 1 FROM order_line c WHERE c.parent_line_id = l.id AND c.kind = 'menu_component') GROUP BY l.item_id`, [businessDay]));
    add(this.db.all(`SELECT l.item_id, MIN(l.name) AS name, SUM(l.qty) AS qty, SUM(l.allocated_share) AS revenue ${base} AND l.kind = 'menu_component' GROUP BY l.item_id`, [businessDay]));
    const sups = this.db.all<{ item_id: string; name: string; qty: number; revenue: number | null }>(
      `SELECT l.item_id, MIN(l.name) AS name, SUM(l.qty) AS qty, SUM(l.line_total) AS revenue ${base} AND l.kind = 'supplement' GROUP BY l.item_id ORDER BY qty DESC LIMIT 10`,
      [businessDay],
    );
    return {
      businessDay,
      tickets,
      total,
      average: tickets === 0 ? 0 : Math.round(total / tickets),
      // TVA collectée : lignes des tickets payés non remboursés, réduites au prorata de la remise éventuelle
      vatCollected:
        this.db.get<{ v: number | null }>(
          `SELECT SUM(ROUND(t.vat * 1.0 * o.total / (o.total + o.discount) * MAX(0, 1.0 - COALESCE(rf.a, 0) * 1.0 / MAX(o.total, 1)))) AS v
           FROM (SELECT order_id, SUM(vat_amount) AS vat FROM order_line GROUP BY order_id) t JOIN sales_order o ON o.id = t.order_id
           LEFT JOIN (SELECT order_id, SUM(amount) AS a FROM refund GROUP BY order_id) rf ON rf.order_id = o.id
           WHERE o.business_day = ? AND o.status = 'paid'`,
          [businessDay],
        )?.v ?? 0,
      discounts: this.db.get<{ d: number | null }>("SELECT SUM(discount) AS d FROM sales_order WHERE business_day = ? AND status = 'paid'", [businessDay])?.d ?? 0,
      refunds: (() => {
        const r = this.db.get<{ n: number; a: number | null }>("SELECT COUNT(*) AS n, SUM(amount) AS a FROM refund WHERE business_day = ?", [businessDay])!;
        return { count: r.n, amount: r.a ?? 0 };
      })(),
      net: total - (this.db.get<{ a: number | null }>("SELECT SUM(amount) AS a FROM refund WHERE business_day = ?", [businessDay])?.a ?? 0),
      cancelled: this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order WHERE business_day = ? AND status = 'cancelled'", [businessDay])!.n,
      byMethod: this.db.all<{ method: string; provider: string | null; count: number; amount: number }>(
        `SELECT p.method, p.provider, COUNT(*) AS count, SUM(p.amount) AS amount FROM payment p JOIN sales_order o ON o.id = p.order_id
         WHERE o.business_day = ? AND o.status = 'paid' GROUP BY p.method, p.provider ORDER BY amount DESC`,
        [businessDay],
      ),
      byChannel: this.db.all<{ channel: string; tickets: number; total: number }>(
        "SELECT channel, COUNT(*) AS tickets, SUM(total + rounding_adjustment) AS total FROM sales_order WHERE business_day = ? AND status = 'paid' GROUP BY channel ORDER BY total DESC",
        [businessDay],
      ),
      byHour: [...hours].sort((a, b) => a[0] - b[0]).map(([hour, v]) => ({ hour, ...v })),
      topItems: [...items.values()].sort((a, b) => b.qty - a.qty).slice(0, 10),
      topSupplements: sups.map((s) => ({ itemId: s.item_id, name: s.name, qty: s.qty, revenue: s.revenue ?? 0 })),
    };
  }

  /** Cumul de plusieurs journées (7 jours, mois…) au même format que `daySummary`. */
  rangeSummary(days: string[]): DaySummary {
    const list = days.map((d) => this.daySummary(d));
    const sum = (f: (x: DaySummary) => number) => list.reduce((n, x) => n + f(x), 0);
    const merge = <T extends object>(key: string, pick: (x: DaySummary) => T[], id: (r: T) => string, add: (a: T, b: T) => T): T[] => {
      const m = new Map<string, T>();
      for (const x of list) for (const r of pick(x)) m.set(id(r), m.has(id(r)) ? add(m.get(id(r))!, r) : { ...r });
      void key;
      return [...m.values()];
    };
    const tickets = sum((x) => x.tickets);
    const total = sum((x) => x.total);
    return {
      businessDay: days.length > 1 ? `${days[0]} → ${days[days.length - 1]}` : (days[0] ?? ""),
      tickets,
      total,
      average: tickets === 0 ? 0 : Math.round(total / tickets),
      vatCollected: sum((x) => x.vatCollected),
      cancelled: sum((x) => x.cancelled),
      discounts: sum((x) => x.discounts),
      refunds: { count: sum((x) => x.refunds.count), amount: sum((x) => x.refunds.amount) },
      net: sum((x) => x.net),
      byMethod: merge("m", (x) => x.byMethod, (r) => `${r.method}/${r.provider}`, (a, b) => ({ ...a, count: a.count + b.count, amount: a.amount + b.amount })).sort((a, b) => b.amount - a.amount),
      byChannel: merge("c", (x) => x.byChannel, (r) => r.channel, (a, b) => ({ ...a, tickets: a.tickets + b.tickets, total: a.total + b.total })).sort((a, b) => b.total - a.total),
      byHour: merge("h", (x) => x.byHour, (r) => String(r.hour), (a, b) => ({ ...a, tickets: a.tickets + b.tickets, total: a.total + b.total })).sort((a, b) => a.hour - b.hour),
      topItems: merge("i", (x) => x.topItems, (r) => r.itemId, (a, b) => ({ ...a, qty: a.qty + b.qty, revenue: a.revenue + b.revenue })).sort((a, b) => b.qty - a.qty).slice(0, 10),
      topSupplements: merge("s", (x) => x.topSupplements, (r) => r.itemId, (a, b) => ({ ...a, qty: a.qty + b.qty, revenue: a.revenue + b.revenue })).sort((a, b) => b.qty - a.qty).slice(0, 10),
    };
  }

  /** Ingrédients les plus consommés par les ventes des journées données, et nombre de mouvements de stock par nature. */
  stockUsage(days: string[]): { usage: { itemId: string; name: string; unit: string; qty: number }[]; movements: { kind: string; count: number }[] } {
    if (!days.length) return { usage: [], movements: [] };
    const marks = days.map(() => "?").join(",");
    const usage = this.db
      .all<{ item_id: string; name: string | null; base_unit: string | null; q: number | null }>(
        `SELECT e.item_id, i.name, i.base_unit, SUM(CASE e.kind WHEN 'sale' THEN ABS(e.qty) ELSE -ABS(e.qty) END) AS q
         FROM stock_event e JOIN sales_order o ON o.id = e.ref LEFT JOIN stock_item i ON i.id = e.item_id
         WHERE e.kind IN ('sale','sale_restock') AND o.business_day IN (${marks}) AND COALESCE(i.kind, 'ingredient') = 'ingredient'
         GROUP BY e.item_id ORDER BY q DESC LIMIT 8`,
        days,
      )
      .filter((r) => (r.q ?? 0) > 0)
      .map((r) => ({ itemId: r.item_id, name: r.name ?? r.item_id, unit: r.base_unit ?? "", qty: Math.round((r.q ?? 0) * 100) / 100 }));
    const sorted = [...days].sort();
    const movements = this.db
      .all<{ kind: string; n: number }>("SELECT kind, COUNT(*) AS n FROM stock_event WHERE substr(at, 1, 10) >= ? AND substr(at, 1, 10) <= ? GROUP BY kind ORDER BY n DESC", [sorted[0]!, sorted[sorted.length - 1]!])
      .map((r) => ({ kind: r.kind, count: r.n }));
    return { usage, movements };
  }

  /** Jours qui ont au moins une vente (du plus récent au plus ancien). */
  days(limit = 31): string[] {
    return this.db.all<{ business_day: string }>("SELECT DISTINCT business_day FROM sales_order ORDER BY business_day DESC LIMIT ?", [limit]).map((r) => r.business_day);
  }

  tickets(businessDay: string): TicketListItem[] {
    return this.db
      .all<{ id: string; number: string; call_number: number | null; created_at: string; total: number; status: string; channel: string; cname: string | null; methods: string | null }>(
        `SELECT o.id, o.number, o.call_number, o.created_at, o.total + o.rounding_adjustment AS total, o.status, o.channel, c.name AS cname,
                (SELECT GROUP_CONCAT(DISTINCT COALESCE(p.provider, p.method)) FROM payment p WHERE p.order_id = o.id) AS methods
         FROM sales_order o LEFT JOIN customer c ON c.id = o.customer_id WHERE o.business_day = ? ORDER BY o.created_at DESC, o.rowid DESC`,
        [businessDay],
      )
      .map((r) => ({ orderId: r.id, number: r.number, callNumber: r.call_number, at: r.created_at, total: r.total, status: r.status, channel: r.channel, methods: r.methods ? r.methods.split(",") : [], customerName: r.cname }));
  }

  /** Données d'un ticket pour l'imprimer ou le réimprimer (sans les infos de l'établissement, ajoutées par l'appelant). */
  receipt(orderId: string): Omit<ReceiptData, "establishment" | "timeZone" | "footer"> | undefined {
    const o = this.db.get<{
      id: string; number: string; call_number: number | null; created_at: string; total: number; rounding_adjustment: number; discount: number; channel: ReceiptData["channel"];
      service_type: ReceiptData["serviceType"]; session_id: string; cname: string | null; cphone: string | null; caddr: string | null;
    }>(
      `SELECT o.id, o.number, o.call_number, o.created_at, o.total, o.rounding_adjustment, o.discount, o.channel, o.service_type, o.session_id,
              c.name AS cname, c.phone AS cphone, c.address AS caddr
       FROM sales_order o LEFT JOIN customer c ON c.id = o.customer_id WHERE o.id = ?`,
      [orderId],
    );
    if (!o) return undefined;
    const op = this.db.get<{ display_name: string }>("SELECT COALESCE(sel.display_name, u.display_name) AS display_name FROM sales_order so JOIN cash_session s ON s.id = so.session_id JOIN app_user u ON u.id = s.operator_id LEFT JOIN app_user sel ON sel.id = so.seller_id WHERE so.id = ?", [orderId]);
    const lines: ReceiptLine[] = this.db
      .all<{ id: string; parent_line_id: string | null; kind: ReceiptLine["kind"]; name: string; qty: number; unit_price: number; line_total: number; vat_rate_bp: number; vat_amount: number; allocated_share: number | null }>(
        "SELECT id, parent_line_id, kind, name, qty, unit_price, line_total, vat_rate_bp, vat_amount, allocated_share FROM order_line WHERE order_id = ? ORDER BY rowid",
        [orderId],
      )
      .map((l) => ({ id: l.id, parentId: l.parent_line_id, kind: l.kind, name: l.name, qty: l.qty, unitPrice: l.unit_price, lineTotal: l.line_total, vatRateBp: l.vat_rate_bp, vatAmount: l.vat_amount, allocatedShare: l.allocated_share }));
    const payments: ReceiptPayment[] = this.db
      .all<{ method: ReceiptPayment["method"]; provider: string | null; reference: string | null; amount: number; tendered: number | null; change_given: number }>(
        "SELECT method, provider, reference, amount, tendered, change_given FROM payment WHERE order_id = ? ORDER BY rowid",
        [orderId],
      )
      .map((p) => ({ method: p.method, provider: p.provider, reference: p.reference, amount: p.amount, tendered: p.tendered, change: p.change_given }));
    return {
      ticketNumber: o.number,
      callNumber: o.call_number,
      at: o.created_at,
      operator: op?.display_name ?? "",
      channel: o.channel,
      serviceType: o.service_type,
      customer: o.cphone ? { name: o.cname, phone: o.cphone, address: o.caddr } : null,
      lines,
      total: o.total,
      roundingAdjustment: o.rounding_adjustment,
      ...(o.discount > 0 ? { discount: o.discount } : {}),
      vatApplied: lines.some((l) => l.vatRateBp > 0 || l.vatAmount > 0),
      payments,
    };
  }

  zReports(limit = 31): { number: number; businessDay: string; sessionId: string; payload: Record<string, unknown>; createdAt: string }[] {
    return this.db
      .all<{ number: number; business_day: string; session_id: string; payload: string; created_at: string }>("SELECT number, business_day, session_id, payload, created_at FROM z_report ORDER BY number DESC LIMIT ?", [limit])
      .map((r) => ({ number: r.number, businessDay: r.business_day, sessionId: r.session_id, payload: JSON.parse(r.payload) as Record<string, unknown>, createdAt: r.created_at }));
  }

  /** Z complet prêt à imprimer (le nom de l'opérateur est ajouté). */
  zData(number: number, establishmentName: string): ZData | undefined {
    const r = this.db.get<{ number: number; business_day: string; payload: string }>("SELECT number, business_day, payload FROM z_report WHERE number = ?", [number]);
    if (!r) return undefined;
    const p = JSON.parse(r.payload) as Omit<ZData, "establishment" | "number" | "businessDay" | "operator" | "timeZone" | "approvedBy"> & { operatorId: string; approvedBy?: string };
    const approver = p.approvedBy ? this.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [p.approvedBy]) : undefined;
    const op = this.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [p.operatorId]);
    return { ...p, establishment: { name: establishmentName }, number: r.number, businessDay: r.business_day, operator: op?.display_name ?? "", timeZone: this.d.timeZone, ...(approver ? { approvedBy: approver.display_name } : {}) };
  }
}
