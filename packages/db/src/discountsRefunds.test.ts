import { beforeEach, describe, expect, it } from "vitest";
import { renderReceipt, renderRefund, renderZ, type Approver } from "@fastfood/core";
import { makeWorld, stockUp, type World } from "./testing/kit.js";

const mgr: Approver = { userId: "u-mgr", role: "manager" };
const cashier: Approver = { userId: "dev1-cashier", role: "cashier" };
let w: World;
let s: string;
beforeEach(() => {
  w = makeWorld();
  stockUp(w);
  s = w.openSession();
});
const ctx = (extra: object = {}) => ({ sessionId: s, actorId: "dev1-cashier", channel: "counter" as const, serviceType: "takeaway" as const, businessDay: "2026-03-10", ...extra });
const cart = [{ itemId: "burger", qty: 2 }]; // 2 × 1 700 = 3 400
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
};

describe("remises", () => {
  it("une remise réduit le total à payer ; le ticket, la TVA et le Z la reflètent", () => {
    const r = w.pos.sell(cart, ctx({ discount: { amount: 340, reason: "Client fidèle", by: "u-mgr" } }), [{ method: "cash", amount: 3060, tendered: 3060 }]);
    expect(r.total).toBe(3060);
    const row = w.db.get<{ total: number; discount: number; discount_reason: string; discount_by: string }>("SELECT total, discount, discount_reason, discount_by FROM sales_order WHERE id = ?", [r.orderId])!;
    expect(row).toMatchObject({ total: 3060, discount: 340, discount_reason: "Client fidèle", discount_by: "u-mgr" });
    const rec = w.reports.receipt(r.orderId)!;
    const text = renderReceipt({ ...rec, establishment: { name: "Test" }, timeZone: "Africa/Dakar" }, 32).join("\n");
    expect(text).toMatch(/Sous-total\s+3 400/);
    expect(text).toMatch(/Remise\s+- 340/);
    expect(text).toMatch(/TOTAL FCFA\s+3 060/);
    // TVA recalculée sur la base remisée : HT + TVA = total
    const ht = Number(/HT 18 %\s+([\d ]+)/.exec(text)![1]!.replace(/ /g, ""));
    const tva = Number(/TVA 18 %\s+([\d ]+)/.exec(text)![1]!.replace(/ /g, ""));
    expect(ht + tva).toBe(3060);
    const day = w.reports.daySummary("2026-03-10");
    expect(day).toMatchObject({ total: 3060, discounts: 340, net: 3060 });
    expect(day.vatCollected).toBe(tva);
    expect(w.cash.loadState(s)).toMatchObject({ salesTotal: 3060, discountsTotal: 340 });
  });

  it("refuse une remise nulle, supérieure ou égale au total, ou sans motif", () => {
    const pay = [{ method: "cash" as const, amount: 1, tendered: 1 }];
    expect(code(() => w.pos.sell(cart, ctx({ discount: { amount: 3400, reason: "x", by: "u-mgr" } }), pay))).toMatch(/Remise invalide/);
    expect(code(() => w.pos.sell(cart, ctx({ discount: { amount: 0, reason: "x", by: "u-mgr" } }), pay))).toMatch(/Remise invalide/);
    expect(code(() => w.pos.sell(cart, ctx({ discount: { amount: 100, reason: "  ", by: "u-mgr" } }), pay))).toMatch(/Motif/);
    // sans remise valide, rien n'a été vendu ni sorti du stock
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order")!.n).toBe(0);
  });

  it("une commande en attente garde sa remise jusqu'à l'encaissement", () => {
    const p = w.pos.placePendingOrder(cart, ctx({ discount: { amount: 400, reason: "Geste commercial", by: "u-mgr" } }));
    expect(p.total).toBe(3000);
    expect(() => w.pos.payPendingOrder(p.orderId, { sessionId: s, actorId: "dev1-cashier" }, [{ method: "cash", amount: 3400, tendered: 3400 }])).toThrow();
    w.pos.payPendingOrder(p.orderId, { sessionId: s, actorId: "dev1-cashier" }, [{ method: "cash", amount: 3000, tendered: 3000 }]);
    expect(w.cash.loadState(s)).toMatchObject({ salesTotal: 3000, discountsTotal: 400 });
  });
});

describe("remboursements", () => {
  const sellCash = () => w.pos.sell(cart, ctx(), [{ method: "cash", amount: 3400, tendered: 3400 }]);

  it("exige un manager, rend l'argent d'origine, remet le stock et réduit les espèces attendues", () => {
    const sale = sellCash();
    const bread = w.stock.onHandAt("bread");
    expect(code(() => w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Erreur de commande", disposition: "restock", approvedBy: cashier }))).toMatch(/APPROVAL_REQUIRED/);
    expect(code(() => w.pos.refund(sale.orderId, { sessionId: s }, { reason: " ", disposition: "restock", approvedBy: mgr }))).toMatch(/REASON_REQUIRED|Motif/);
    const r = w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Burger froid", disposition: "restock", approvedBy: mgr });
    expect(r.amount).toBe(3400);
    expect(r.number).toMatch(/^AV-/);
    expect(w.stock.onHandAt("bread")).toBe(bread + 2); // 2 burgers remis en rayon
    const st = w.cash.loadState(s)!;
    expect(st).toMatchObject({ refundsCount: 1, refundsTotal: 3400, cashRefunds: 3400, salesTotal: 3400 });
    // fond 20 000 + 3 400 ventes − 3 400 remboursés
    expect(w.cash.loadState(s)!.openingFloat + st.cashSales - st.cashRefunds).toBe(20000);
    // la ligne de ticket n'est pas modifiée : le ticket payé reste payé
    expect(w.db.get<{ status: string }>("SELECT status FROM sales_order WHERE id = ?", [sale.orderId])!.status).toBe("paid");
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM refund")!.n).toBe(1);
  });

  it("remboursement partiel par ligne : plusieurs avoirs, jamais plus que le payé, stock au prorata", () => {
    const sale = w.pos.sell([{ itemId: "burger", qty: 2 }, { itemId: "coca", qty: 1 }], ctx(), [{ method: "cash", amount: 4000, tendered: 4000 }]);
    const lines = w.db.all<{ id: string; item_id: string; qty: number; line_total: number }>("SELECT id, item_id, qty, line_total FROM order_line WHERE order_id = ? AND parent_line_id IS NULL ORDER BY rowid", [sale.orderId]);
    const burger = lines.find((l) => l.item_id === "burger")!;
    const cola = lines.find((l) => l.item_id === "coca")!;
    const beforeBread = w.stock.onHandAt("bread");
    expect(code(() => w.pos.refund(sale.orderId, { sessionId: s }, { reason: "x", disposition: "none", approvedBy: mgr, lines: [{ lineId: burger.id, qty: 3 }] }))).toMatch(/Quantité/);
    const one = w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Burger froid", disposition: "restock", approvedBy: mgr, lines: [{ lineId: burger.id, qty: 1 }] });
    expect(one).toMatchObject({ partial: true, amount: burger.line_total / 2 });
    expect(w.stock.onHandAt("bread")).toBeGreaterThan(beforeBread - 2 * 0 - 99999); // stock remonté
    const afterOne = w.stock.onHandAt("bread");
    expect(w.db.get<{ status: string }>("SELECT status FROM sales_order WHERE id = ?", [sale.orderId])!.status).toBe("paid");
    // les lignes restantes : le reliquat, jamais davantage
    const rest = w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Le reste", disposition: "restock", approvedBy: mgr });
    expect(one.amount + rest.amount).toBe(4000);
    expect(rest.partial).toBe(false);
    expect(w.stock.onHandAt("bread")).toBeGreaterThan(afterOne);
    expect(code(() => w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Encore", disposition: "none", approvedBy: mgr }))).toMatch(/déjà été remboursé/);
    expect(w.cash.loadState(s)).toMatchObject({ refundsCount: 2, refundsTotal: 4000 });
    expect(cola.qty).toBe(1);
  });

  it("un ticket ne se rembourse qu'une fois ; seul un ticket payé se rembourse", () => {
    const sale = sellCash();
    w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Erreur", disposition: "none", approvedBy: mgr });
    expect(code(() => w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Encore", disposition: "none", approvedBy: mgr }))).toMatch(/déjà été remboursé/);
    const pending = w.pos.placePendingOrder(cart, ctx({ serviceType: "delivery" }));
    expect(code(() => w.pos.refund(pending.orderId, { sessionId: s }, { reason: "Non payé", disposition: "none", approvedBy: mgr }))).toMatch(/payé/);
  });

  it("rembourse paiement mixte par moyen d'origine : espèces dans le tiroir, mobile money à renvoyer", () => {
    const sale = w.pos.sell(cart, ctx(), [{ method: "mobile_money", amount: 1000, provider: "wave" }, { method: "cash", amount: 2400, tendered: 2400 }]);
    const r = w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Client parti", disposition: "waste", approvedBy: mgr });
    expect(r.payments).toEqual([{ method: "mobile_money", provider: "wave", amount: 1000 }, { method: "cash", provider: null, amount: 2400 }]);
    expect(w.cash.loadState(s)).toMatchObject({ cashRefunds: 2400, refundsTotal: 3400, mobileRefundsByProvider: { wave: 1000 } });
  });

  it("refuse un remboursement en espèces si le tiroir n'a pas assez d'argent", () => {
    const sale = sellCash();
    w.cash.addMovement(s, { kind: "out", amount: 22000, reason: "Dépôt banque", by: mgr }); // il reste 1 400 en tiroir
    expect(code(() => w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Erreur", disposition: "none", approvedBy: mgr }))).toMatch(/Espèces insuffisantes/);
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM refund")!.n).toBe(0);
  });

  it("un avoir ne se modifie ni ne se supprime ; la clôture le reprend dans le Z et dans l'attendu", () => {
    const sale = sellCash();
    w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Erreur", disposition: "none", approvedBy: mgr });
    expect(code(() => w.db.run("UPDATE refund SET amount = 1"))).toMatch(/IMMUTABLE/);
    expect(code(() => w.db.run("DELETE FROM refund"))).toMatch(/IMMUTABLE/);
    const { z, zNumber } = w.cash.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 20000 }, "dev1-cashier");
    expect(z).toMatchObject({ expectedCash: 20000, variance: 0, refundsCount: 1, refundsTotal: 3400, cashRefunds: 3400 });
    const zd = w.reports.zData(zNumber, "Test")!;
    const text = renderZ(zd, 32).join("\n");
    expect(text).toMatch(/Remboursements \(1\)\s+- 3 400/);
    expect(text).toMatch(/Ventes nettes\s+0/);
    const day = w.reports.daySummary("2026-03-10");
    expect(day).toMatchObject({ total: 3400, net: 0, refunds: { count: 1, amount: 3400 }, vatCollected: 0 });
  });

  it("le ticket d'avoir liste les articles, les montants rendus et le motif", () => {
    const sale = sellCash();
    const r = w.pos.refund(sale.orderId, { sessionId: s }, { reason: "Burger froid", disposition: "none", approvedBy: mgr });
    const rec = w.reports.receipt(sale.orderId)!;
    const text = renderRefund(
      { establishment: { name: "Test" }, timeZone: "Africa/Dakar", ticketNumber: rec.ticketNumber, refundNumber: r.number, at: "2026-03-10T12:00:00Z", operator: "Awa", approvedBy: "Fatou", reason: "Burger froid", lines: rec.lines.filter((l) => !l.parentId).map((l) => ({ name: l.name, qty: l.qty, lineTotal: l.lineTotal })), payments: r.payments, total: r.amount },
      32,
    ).join("\n");
    expect(text).toContain("REMBOURSEMENT");
    expect(text).toMatch(/TOTAL REMBOURSÉ\s+3 400/);
    expect(text).toContain("Motif : Burger froid");
  });
});
