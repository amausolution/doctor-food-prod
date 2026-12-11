import { beforeEach, describe, expect, it } from "vitest";
import { renderReceipt, type Approver } from "@fastfood/core";
import { CustomerError, KitchenError } from "./index.js";
import { makeWorld, stockUp, type World } from "./testing/kit.js";

const mgr: Approver = { userId: "u-mgr", role: "manager" };
let w: World;
beforeEach(() => {
  w = makeWorld();
  stockUp(w);
});
const base = (s: string) => ({ sessionId: s, actorId: "dev1-cashier", channel: "counter" as const, serviceType: "takeaway" as const, businessDay: "2026-03-10" });
const cash = (n: number, t = n) => [{ method: "cash" as const, amount: n, tendered: t }];

describe("clients de la commande téléphonique", () => {
  it("normalise le numéro, ne crée pas de doublon et retrouve le client sous toutes les écritures", () => {
    const a = w.customers.upsert({ phone: "77 123 45 67", name: "Fatou Ndiaye", address: "Mermoz" }, "u");
    expect(a.phone).toBe("+221771234567");
    const b = w.customers.upsert({ phone: "+221771234567", notes: "sans piment" }, "u");
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ name: "Fatou Ndiaye", address: "Mermoz", notes: "sans piment" });
    for (const x of ["771234567", "00221 77 123 45 67", "(77) 123 45 67"]) expect(w.customers.findByPhone(x)?.id).toBe(a.id);
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM customer")!.n).toBe(1);
  });
  it("refuse un numéro invalide et un client bloqué", () => {
    expect(() => w.customers.upsert({ phone: "12 345" }, "u")).toThrow(CustomerError);
    const c = w.customers.upsert({ phone: "78 000 00 01" }, "u");
    w.customers.setBlocked(c.id, true, "u-mgr");
    expect(() => w.customers.upsert({ phone: "78 000 00 01" }, "u")).toThrow(/bloqué/);
    w.customers.setBlocked(c.id, false, "u-mgr");
    expect(w.customers.upsert({ phone: "78 000 00 01" }, "u").blocked).toBe(false);
    expect(() => w.customers.setBlocked("inconnu", true, "u")).toThrow(CustomerError);
  });
  it("cherche au fil de la frappe par fragment de numéro ou par nom", () => {
    w.customers.upsert({ phone: "77 123 45 67", name: "Fatou Ndiaye" }, "u");
    w.customers.upsert({ phone: "76 555 12 12", name: "Moussa Diop" }, "u");
    expect(w.customers.search("123 45").map((c) => c.name)).toEqual(["Fatou Ndiaye"]);
    expect(w.customers.search("moussa").map((c) => c.name)).toEqual(["Moussa Diop"]);
    expect(w.customers.search("7")).toEqual([]);
    expect(w.customers.search("zzz")).toEqual([]);
  });
  it("garde l'historique des commandes et compte les annulations", () => {
    const s = w.openSession();
    const c = w.customers.upsert({ phone: "77 123 45 67", name: "Fatou" }, "u");
    const o = w.pos.placePendingOrder([{ itemId: "burger", qty: 1 }], { ...base(s), channel: "phone", serviceType: "delivery", customerId: c.id, pickupAt: "2026-03-10T13:00:00Z", note: "sonner 2 fois" });
    w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "injoignable", mgr, "restock");
    w.pos.sell([{ itemId: "coca", qty: 1 }], { ...base(s), channel: "phone", customerId: c.id }, cash(600));
    expect(w.customers.history(c.id).map((h) => h.status).sort()).toEqual(["cancelled", "paid"]);
    expect(w.customers.cancelledCount(c.id)).toBe(1);
    expect(w.db.get<{ pickup_at: string; note: string }>("SELECT pickup_at, note FROM sales_order WHERE id = ?", [o.orderId])).toEqual({ pickup_at: "2026-03-10T13:00:00Z", note: "sonner 2 fois" });
  });
});

describe("cuisine", () => {
  it("une vente crée un ticket « nouveau » qui avance de bump en bump", () => {
    const s = w.openSession();
    const r = w.pos.sell([{ itemId: "burger", qty: 2 }], base(s), cash(3400));
    expect(w.kitchen.board().map((t) => [t.number, t.status])).toEqual([[r.ticketNumber, "new"]]);
    expect(w.kitchen.bump(r.orderId)).toBe("preparing");
    expect(w.kitchen.bump(r.orderId)).toBe("ready");
    expect(w.kitchen.bump(r.orderId)).toBe("served");
    expect(w.kitchen.bump(r.orderId)).toBe("served"); // déjà remis : sans effet
    const t = w.kitchen.board()[0]!;
    expect(t.status).toBe("served");
    expect(t.startedAt).not.toBeNull();
    expect(t.readyAt).not.toBeNull();
    expect(t.lines.find((l) => l.kind === "item")).toMatchObject({ name: "Hamburger", qty: 2 });
  });
  it("les tickets sont dans l'ordre d'arrivée ; les remis disparaissent après le délai de rappel", () => {
    const s = w.openSession();
    const a = w.pos.sell([{ itemId: "coca", qty: 1 }], base(s), cash(600));
    const b = w.pos.sell([{ itemId: "fanta", qty: 1 }], base(s), cash(600));
    expect(w.kitchen.board().map((t) => t.orderId)).toEqual([a.orderId, b.orderId]);
    w.kitchen.setStatus(a.orderId, "ready");
    w.kitchen.setStatus(a.orderId, "served");
    expect(w.kitchen.board().length).toBe(2);
    w.time.ms += 16 * 60_000;
    expect(w.kitchen.board().map((t) => t.orderId)).toEqual([b.orderId]);
    expect(w.kitchen.board({ servedMinutes: 60 }).length).toBe(2); // rappel possible dans la fenêtre voulue
    w.kitchen.setStatus(a.orderId, "ready"); // rappel d'un ticket remis par erreur
  });
  it("refuse les passages interdits et les tickets inconnus", () => {
    const s = w.openSession();
    const r = w.pos.sell([{ itemId: "coca", qty: 1 }], base(s), cash(600));
    expect(() => w.kitchen.setStatus(r.orderId, "served")).toThrow(KitchenError);
    expect(() => w.kitchen.bump("inconnu")).toThrow(KitchenError);
  });
  it("une commande téléphonique annulée quitte l'écran de cuisine", () => {
    const s = w.openSession();
    const c = w.customers.upsert({ phone: "77 123 45 67", name: "Fatou" }, "u");
    const o = w.pos.placePendingOrder([{ itemId: "burger", qty: 1 }], { ...base(s), channel: "phone", serviceType: "delivery", customerId: c.id, pickupAt: "2026-03-10T13:00:00Z" });
    const t = w.kitchen.board()[0]!;
    expect(t).toMatchObject({ channel: "phone", customerName: "Fatou", customerPhone: "+221771234567", pickupAt: "2026-03-10T13:00:00Z" });
    w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "client injoignable", mgr, "restock");
    expect(w.kitchen.board()).toEqual([]);
    expect(() => w.kitchen.setStatus(o.orderId, "preparing")).toThrow(KitchenError);
  });
});

describe("rapports et tickets", () => {
  function sales() {
    const s = w.openSession();
    const a = w.pos.sell([{ itemId: "burger", qty: 2, supplements: [{ itemId: "cheese", qty: 1 }] }], base(s), cash(4000, 5000));
    const b = w.pos.sell([{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "coca" }] }], base(s), [{ method: "mobile_money", amount: 2000, provider: "wave", reference: "W1" }]);
    const c = w.pos.placePendingOrder([{ itemId: "coca", qty: 1 }], { ...base(s), channel: "phone" });
    w.pos.cancelPendingOrder(c.orderId, { sessionId: s }, "injoignable", mgr, "restock");
    return { s, a, b, c };
  }
  it("résume la journée : tickets, total, moyens de paiement, canaux, heures, meilleures ventes", () => {
    sales();
    const d = w.reports.daySummary("2026-03-10");
    expect(d).toMatchObject({ tickets: 2, total: 6000, average: 3000, cancelled: 1 });
    expect(d.byMethod.map((m) => [m.provider ?? m.method, m.amount])).toEqual([["cash", 4000], ["wave", 2000]]);
    expect(d.byChannel).toEqual([{ channel: "counter", tickets: 2, total: 6000 }]);
    expect(d.byHour.reduce((n, h) => n + h.total, 0)).toBe(6000);
    // 2 hamburgers vendus seuls + 1 dans le menu = 3 ; le Coca du menu compte aussi
    const burger = d.topItems.find((i) => i.itemId === "burger")!;
    expect(burger.qty).toBe(3);
    expect(burger.revenue).toBe(2 * 1700 + 1478);
    expect(d.topItems.find((i) => i.itemId === "coca")).toMatchObject({ qty: 1, revenue: 522 });
    expect(d.topSupplements).toEqual([{ itemId: "cheese", name: "Fromage", qty: 2, revenue: 600 }]); // 1 fromage × 2 burgers
    expect(d.vatCollected).toBeGreaterThan(0);
  });
  it("les totaux du rapport égalent ceux du Z de la session", () => {
    const { s } = sales();
    const z = w.cash.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 20000 + 4000 }, "dev1-cashier");
    const d = w.reports.daySummary("2026-03-10");
    expect(d.total).toBe(z.z.salesTotal);
    expect(d.tickets).toBe(z.z.salesCount);
    expect(z.z.cashSales + z.z.mobileTotal).toBe(d.total);
    const list = w.reports.zReports();
    expect(list.map((r) => [r.number, r.businessDay])).toEqual([[1, "2026-03-10"]]);
    expect(w.reports.zData(1, "Chez Test")).toMatchObject({ number: 1, operator: "dev1-cashier", salesTotal: 6000, countedCash: 24000, variance: 0 });
    expect(w.reports.zData(99, "x")).toBeUndefined();
  });
  it("liste les tickets du jour avec leur moyen de paiement et le statut", () => {
    const { a, b, c } = sales();
    const list = w.reports.tickets("2026-03-10");
    expect(list.map((t) => t.orderId)).toEqual([c.orderId, b.orderId, a.orderId]); // du plus récent au plus ancien
    expect(list.map((t) => [t.status, t.methods, t.total])).toEqual([["cancelled", [], 600], ["paid", ["wave"], 2000], ["paid", ["cash"], 4000]]);
    expect(w.reports.days()).toEqual(["2026-03-10"]);
  });
  it("restitue un ticket complet, identique à celui de la vente, pour la réimpression", () => {
    const { a, b } = sales();
    const r = w.reports.receipt(a.orderId)!;
    expect(r).toMatchObject({ ticketNumber: a.ticketNumber, total: 4000, vatApplied: true });
    expect(r.payments).toEqual([{ method: "cash", provider: null, reference: null, amount: 4000, tendered: 5000, change: 1000 }]);
    const text = renderReceipt({ ...r, establishment: { name: "Chez Test" }, timeZone: "Africa/Dakar" }, 32).join("\n");
    expect(text).toContain(`Ticket ${a.ticketNumber}`);
    expect(text).toMatch(/2 x Hamburger\s+3 400/);
    expect(text).toMatch(/\+ Fromage\s+600/);
    expect(text).toMatch(/Rendu\s+1 000/);
    const menu = renderReceipt({ ...w.reports.receipt(b.orderId)!, establishment: { name: "x" }, timeZone: "UTC" }, 32).join("\n");
    expect(menu).toMatch(/1 x Menu Burger\s+2 000/);
    expect(menu).toContain("- Coca-Cola 33cl");
    expect(menu).toMatch(/Wave\s+2 000/);
    expect(w.reports.receipt("inconnu")).toBeUndefined();
  });
  it("le stock se liste avec quantités, valeur et alerte de seuil", () => {
    const items = w.stock.listItems();
    const bread = items.find((i) => i.id === "bread")!;
    expect(bread).toMatchObject({ qty: 100, value: 10000, below: false, minQty: 20 });
    w.stock.waste({ itemId: "bread", qty: 90, reason: "breakage", actorId: "u" });
    expect(w.stock.listItems().find((i) => i.id === "bread")).toMatchObject({ qty: 10, below: true });
    expect(items.find((i) => i.id === "cola-can")).toMatchObject({ baseUnit: "pc", purchaseUnitName: "carton", purchaseUnitFactor: 24 });
  });
});
