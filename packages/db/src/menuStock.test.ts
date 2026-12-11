import { beforeEach, describe, expect, it } from "vitest";
import { CashError, demoCatalog, demoRecipes, type Approver } from "@fastfood/core";
import { CatalogError, PosError, verifyAuditChain, verifyTicketChain } from "./index.js";
import { makeWorld, sha, stockUp, type World } from "./testing/kit.js";

const mgr: Approver = { userId: "u-mgr", role: "manager" };
let w: World;
beforeEach(() => {
  w = makeWorld();
});
const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
};
const sell = (cart: Parameters<World["pos"]["sell"]>[0], session: string, pay?: Parameters<World["pos"]["sell"]>[2]) =>
  w.pos.sell(cart, { sessionId: session, actorId: "dev1-cashier", channel: "counter", serviceType: "takeaway", businessDay: "2026-03-10" }, pay ?? [{ method: "cash", amount: 1700, tendered: 2000 }]);
const stockOf = (id: string) => w.stock.onHandAt(id);

describe("catalogue persistant", () => {
  it("enregistre, recharge et versionne", () => {
    const c = w.catalog.load();
    expect(c.items.map((i) => i.id).sort()).toEqual(["burger", "cheese", "coca", "fanta", "fries", "menu-burger"]);
    expect(c.version).toBeGreaterThan(0);
    const burger = c.items.find((i) => i.id === "burger")!;
    expect(burger.modifierGroups![0]!.options).toHaveLength(2);
    expect(burger.recipeId).toBe("r-burger");
  });
  it("refuse un article invalide (sans catégorie, prix décimal, menu vide)", () => {
    expect((err(() => w.catalog.saveItem({ id: "x", name: "X", type: "resold", family: "drink", categoryId: "ghost", price: 100, channels: ["counter"], status: "active" }, "u-mgr")) as Error).message).toMatch(/CATALOG_INVALID|FOREIGN/);
    const bad = err(() => w.catalog.saveItem({ id: "x2", name: "X2", type: "menu", family: "menu", categoryId: "c-menus", price: 100, channels: ["counter"], status: "active", slots: [] }, "u-mgr"));
    expect(bad).toBeInstanceOf(CatalogError);
    expect(w.catalog.load().items.find((i) => i.id === "x2")).toBeUndefined();
  });
  it("refuse une recette circulaire", () => {
    w.catalog.saveRecipe({ id: "a", lines: [{ stockItemId: "mayo", qty: 5 }] }, "u-mgr");
    w.catalog.saveRecipe({ id: "b", lines: [{ subRecipeId: "a", qty: 1 }] }, "u-mgr");
    expect(() => w.catalog.saveRecipe({ id: "a", lines: [{ subRecipeId: "b", qty: 1 }] }, "u-mgr")).toThrow(/circulaires/);
  });
  it("garde l'historique des prix et le journal avant/après", () => {
    const burger = w.catalog.load().items.find((i) => i.id === "burger")!;
    w.catalog.saveItem({ ...burger, price: 1800 }, "u-mgr");
    w.catalog.saveItem({ ...burger, price: 1800, name: "Hamburger XL" }, "u-mgr");
    expect(w.catalog.priceHistory("burger").map((p) => p.price)).toEqual([1700, 1800]);
    const log = w.catalog.changeLog("burger");
    expect(log).toHaveLength(3);
    expect((log[1]!.before as { price: number }).price).toBe(1700);
    expect((log[1]!.after as { price: number }).price).toBe(1800);
    expect(() => w.db.run("DELETE FROM catalog_item WHERE id = 'burger'")).toThrow(/ARCHIVE_INSTEAD/);
    expect(() => w.db.run("UPDATE price_history SET price = 1")).toThrow(/IMMUTABLE/);
  });
  it("un ticket garde le prix du moment après un changement de prix", () => {
    stockUp(w);
    const s = w.openSession();
    const r1 = sell([{ itemId: "burger", qty: 1 }], s);
    const burger = w.catalog.load().items.find((i) => i.id === "burger")!;
    w.catalog.saveItem({ ...burger, price: 2500 }, "u-mgr");
    expect(w.db.get<{ unit_price: number }>("SELECT unit_price FROM order_line WHERE order_id = ?", [r1.orderId])!.unit_price).toBe(1700);
    expect(r1.total).toBe(1700);
  });
  it("rupture manuelle en un geste ; l'article n'est plus vendable puis revient", () => {
    stockUp(w);
    const s = w.openSession();
    w.catalog.setStatus("coca", "out_of_stock", "dev1-cashier");
    expect((err(() => sell([{ itemId: "coca", qty: 1 }], s, [{ method: "cash", amount: 600 }])) as Error).message).toMatch(/ITEM_UNAVAILABLE/);
    w.catalog.setStatus("coca", "active", "dev1-cashier");
    expect(sell([{ itemId: "coca", qty: 1 }], s, [{ method: "cash", amount: 600 }]).total).toBe(600);
  });
});

describe("stock : réceptions, pertes, valorisation", () => {
  it("la réception augmente le stock et fixe le coût moyen pondéré", () => {
    stockUp(w);
    expect(stockOf("patty")).toBe(10000);
    w.stock.receive({ actorId: "u-mgr", lines: [{ itemId: "patty", qty: 10000, totalCost: 40000, lot: "L2", dlc: "2026-04-01" }] });
    const v = w.stock.valuation().get("patty")!;
    expect(v).toMatchObject({ qty: 20000, value: 75000 });
    expect(v.cmp).toBeCloseTo(3.75, 5);
    expect(() => w.stock.receive({ actorId: "u-mgr", lines: [{ itemId: "patty", qty: 1, totalCost: 1, dlc: "01/04/2026" }] })).toThrow(/DLC/);
    expect(() => w.stock.receive({ actorId: "u-mgr", lines: [] })).toThrow(/sans ligne/);
    expect(() => w.stock.receive({ actorId: "u-mgr", lines: [{ itemId: "fantome", qty: 1, totalCost: 1 }] })).toThrow(/inconnu/);
  });
  it("une perte exige un motif connu et sort le stock", () => {
    stockUp(w);
    w.stock.waste({ itemId: "bread", qty: 5, reason: "expired", actorId: "dev1-cashier" });
    expect(stockOf("bread")).toBe(95);
    expect(() => w.stock.waste({ itemId: "bread", qty: 0, reason: "expired", actorId: "x" })).toThrow();
  });
  it("les événements de stock sont immuables", () => {
    stockUp(w);
    expect(() => w.db.run("UPDATE stock_event SET qty = 1")).toThrow(/IMMUTABLE/);
    expect(() => w.db.run("DELETE FROM stock_event")).toThrow(/IMMUTABLE/);
  });
  it("alerte de base : articles sous le minimum", () => {
    expect(w.stock.belowMinimum().map((x) => x.itemId).sort()).toEqual(["bread", "patty"]);
    stockUp(w);
    expect(w.stock.belowMinimum()).toEqual([]);
    w.stock.waste({ itemId: "bread", qty: 90, reason: "breakage", actorId: "u" });
    expect(w.stock.belowMinimum().map((x) => x.itemId)).toEqual(["bread"]);
  });
});

describe("vente = encaissement + ticket + stock, en une transaction", () => {
  it("un burger avec option et supplément décompte exactement le stock prévu", () => {
    stockUp(w);
    const s = w.openSession();
    const r = sell(
      [{ itemId: "burger", qty: 2, modifiers: [{ groupId: "g-retraits", optionId: "extra-sauce" }], supplements: [{ itemId: "cheese", qty: 1 }] }],
      s,
      [{ method: "cash", amount: 4200, tendered: 5000 }],
    );
    expect(r).toMatchObject({ total: 3400 + 200 + 600, ticketNumber: "DEV1-000001", openDrawer: true, changeDue: 800 });
    expect(stockOf("bread")).toBe(98);
    expect(stockOf("patty")).toBe(10000 - 286);
    expect(stockOf("cheese-slice")).toBe(98); // 1 tranche × 2 burgers
    expect(stockOf("mayo")).toBe(10000 - 40 - 40); // recette + « sauce en plus »
    expect(r.warnings).toEqual([]);
    const lines = w.db.all<{ kind: string; name: string; line_total: number }>("SELECT kind, name, line_total FROM order_line WHERE order_id = ? ORDER BY rowid", [r.orderId]);
    expect(lines.map((l) => l.kind)).toEqual(["item", "modifier", "supplement"]);
    expect(lines.reduce((a, l) => a + l.line_total, 0)).toBe(r.total);
    expect(verifyTicketChain(w.db, sha, "dev1")).toEqual({ ok: true, count: 1 });
    expect(verifyAuditChain(w.db, sha)).toEqual({ ok: true });
  });

  it("menu : chaque composant déduit son stock, prix réparti 1 478 + 522", () => {
    stockUp(w);
    const s = w.openSession();
    const r = sell([{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "coca" }] }], s, [{ method: "cash", amount: 2000, tendered: 2000 }]);
    expect(r.total).toBe(2000);
    expect(stockOf("cola-can")).toBe(47);
    expect(stockOf("bread")).toBe(99);
    const comps = w.db.all<{ name: string; allocated_share: number; line_total: number }>("SELECT name, allocated_share, line_total FROM order_line WHERE kind = 'menu_component' AND order_id = ? ORDER BY rowid", [r.orderId]);
    expect(comps.map((c) => [c.name, c.allocated_share])).toEqual([["Hamburger", 1478], ["Coca-Cola 33cl", 522]]);
    expect(comps.every((c) => c.line_total === 0)).toBe(true);
    expect(w.db.get<{ t: number }>("SELECT SUM(line_total) AS t FROM order_line WHERE order_id = ?", [r.orderId])!.t).toBe(2000);
  });

  it("stock insuffisant : avertit sans bloquer ; le stock devient négatif et reste corrigeable", () => {
    const s = w.openSession(); // aucun stock reçu
    const r = sell([{ itemId: "coca", qty: 1 }], s, [{ method: "cash", amount: 600 }]);
    expect(r.warnings).toEqual([{ itemId: "cola-can", needed: 1, available: 0, shortfall: 1, block: false }]);
    expect(stockOf("cola-can")).toBe(-1);
  });

  it("article marqué « bloquer en rupture » : la vente est refusée et rien n'est écrit", () => {
    stockUp(w);
    w.stock.saveItem({ id: "cola-can", name: "Coca 33cl", kind: "resold", baseUnit: "pc", blockWhenOut: true });
    const s = w.openSession();
    const err1 = err(() => sell([{ itemId: "coca", qty: 49 }], s, [{ method: "cash", amount: 600 * 49 }]));
    expect(err1).toBeInstanceOf(PosError);
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order")!.n).toBe(0);
    expect(stockOf("cola-can")).toBe(48);
  });

  it("paiement insuffisant ou référence en double : ni commande, ni numéro, ni sortie de stock", () => {
    stockUp(w);
    const s = w.openSession();
    sell([{ itemId: "coca", qty: 1 }], s, [{ method: "mobile_money", amount: 600, provider: "wave", reference: "W1" }]);
    const before = { orders: w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order")!.n, cola: stockOf("cola-can") };
    expect(err(() => sell([{ itemId: "coca", qty: 1 }], s, [{ method: "mobile_money", amount: 600, provider: "wave", reference: "w 1" }]))).toBeInstanceOf(CashError);
    expect(err(() => sell([{ itemId: "coca", qty: 1 }], s, [{ method: "cash", amount: 500 }]))).toBeInstanceOf(CashError);
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order")!.n).toBe(before.orders);
    expect(stockOf("cola-can")).toBe(before.cola);
    expect(sell([{ itemId: "coca", qty: 1 }], s, [{ method: "cash", amount: 600 }]).ticketNumber).toBe("DEV1-000002"); // aucun numéro perdu
  });

  it("la disponibilité reflète le stock en temps réel (pain à 0 → burger indisponible)", () => {
    stockUp(w);
    const avail = (id: string) => {
      const c = w.catalog.load();
      return itemAvail(c, id);
    };
    function itemAvail(c: ReturnType<World["catalog"]["load"]>, id: string) {
      return itemAvailability(c, id, { channel: "counter", at: new Date("2026-03-10T12:00:00Z"), timeZone: "Africa/Dakar", onHand: w.stock.onHandByItem(), recipes: w.catalog.loadRecipes() });
    }
    expect(avail("burger").available).toBe(true);
    w.stock.waste({ itemId: "bread", qty: 100, reason: "expired", actorId: "u" });
    expect(avail("burger")).toEqual({ available: false, reasons: ["stock:bread"] });
    expect(avail("menu-burger").available).toBe(false);
    expect(avail("coca").available).toBe(true);
    w.stock.receive({ actorId: "u-mgr", lines: [{ itemId: "bread", qty: 10, totalCost: 1000 }] });
    expect(avail("burger").available).toBe(true);
  });
});

import { itemAvailability } from "@fastfood/core";

describe("commande téléphonique et annulation", () => {
  const phone = { channel: "phone" as const, serviceType: "delivery" as const, businessDay: "2026-03-10" };
  it("le stock sort à la prise de commande ; le paiement n'en sort pas une seconde fois", () => {
    stockUp(w);
    const s = w.openSession();
    const o = w.pos.placePendingOrder([{ itemId: "burger", qty: 1 }, { itemId: "fries", qty: 1, variantId: "l" }], { sessionId: s, actorId: "dev1-cashier", ...phone });
    expect(o.total).toBe(2500);
    expect(stockOf("bread")).toBe(99);
    expect(stockOf("fries")).toBe(20000 - 250);
    const paid = w.pos.payPendingOrder(o.orderId, { sessionId: s, actorId: "dev1-cashier" }, [{ method: "cash", amount: 2500, tendered: 3000 }]);
    expect(paid).toMatchObject({ openDrawer: true, changeDue: 500 });
    expect(stockOf("bread")).toBe(99);
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM stock_event WHERE kind = 'sale' AND item_id = 'bread'")!.n).toBe(1);
  });
  it("annulation avec remise en rayon : le stock revient exactement", () => {
    stockUp(w);
    const s = w.openSession();
    const o = w.pos.placePendingOrder([{ itemId: "burger", qty: 2 }], { sessionId: s, actorId: "dev1-cashier", ...phone });
    expect(stockOf("patty")).toBe(10000 - 286);
    w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "client injoignable", mgr, "restock");
    expect(stockOf("patty")).toBe(10000);
    expect(stockOf("bread")).toBe(100);
    expect(w.stock.valuation().get("patty")!.value).toBe(35000);
  });
  it("annulation avec perte : le stock reste sorti et la perte est tracée", () => {
    stockUp(w);
    const s = w.openSession();
    const o = w.pos.placePendingOrder([{ itemId: "burger", qty: 1 }], { sessionId: s, actorId: "dev1-cashier", ...phone });
    w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "prep_error", mgr, "waste");
    expect(stockOf("bread")).toBe(99);
    expect(w.db.all<{ reason: string }>("SELECT reason FROM stock_event WHERE kind = 'waste' AND ref = ?", [o.orderId]).map((r) => r.reason).sort()).toEqual(["prep_error", "prep_error", "prep_error", "prep_error"]);
  });
  it("annuler deux fois ne remet pas le stock deux fois ; il faut un manager", () => {
    stockUp(w);
    const s = w.openSession();
    const o = w.pos.placePendingOrder([{ itemId: "burger", qty: 1 }], { sessionId: s, actorId: "dev1-cashier", ...phone });
    expect(err(() => w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "x", { userId: "c", role: "cashier" }, "restock"))).toBeInstanceOf(CashError);
    expect(stockOf("bread")).toBe(99);
    w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "client injoignable", mgr, "restock");
    expect(err(() => w.pos.cancelPendingOrder(o.orderId, { sessionId: s }, "client injoignable", mgr, "restock"))).toBeDefined();
    expect(stockOf("bread")).toBe(100);
  });
});

describe("inventaire", () => {
  it("corrige l'écart par un événement, après validation manager et justification au-delà du seuil", () => {
    stockUp(w);
    const s = w.openSession();
    sell([{ itemId: "burger", qty: 3 }], s, [{ method: "cash", amount: 5100 }]);
    expect(stockOf("patty")).toBe(10000 - 429);
    const c = w.stock.startCount("cuisine", "dev1-cashier");
    w.stock.recordCount(c, "patty", 9000); // théorique 9571 → écart −571 g
    w.stock.recordCount(c, "bread", 97); // théorique 97 → conforme
    w.stock.recordCount(c, "onion", 4900); // théorique 4970 → −70
    expect(() => w.stock.validateCount(c, { userId: "x", role: "cashier" })).toThrow(/manager/);
    expect(() => w.stock.validateCount(c, mgr, { threshold: 5000 })).not.toThrow();
    expect(stockOf("patty")).toBe(9000);
    expect(stockOf("onion")).toBe(4900);
    expect(stockOf("bread")).toBe(97);
    expect(w.db.all("SELECT id FROM stock_event WHERE kind = 'adjustment'")).toHaveLength(2); // le pain, conforme, ne génère aucun ajustement
  });
  it("exige une justification si l'écart dépasse le seuil", () => {
    stockUp(w);
    const c = w.stock.startCount("cuisine", "u");
    w.stock.recordCount(c, "patty", 4000); // −6000 g ≈ −21 000 FCFA
    expect(() => w.stock.validateCount(c, mgr, { threshold: 2000 })).toThrow(/Justification obligatoire/);
    const r = w.stock.validateCount(c, mgr, { threshold: 2000, justifications: { patty: "carton tombé, jeté" } });
    expect(r.adjustments).toBe(1);
    expect(r.totalValue).toBe(-21000);
    expect(stockOf("patty")).toBe(4000);
    expect(w.db.get<{ reason: string }>("SELECT reason FROM stock_event WHERE kind = 'adjustment'")!.reason).toBe("carton tombé, jeté");
  });
  it("une vente pendant le comptage n'est pas écrasée ; un inventaire validé est figé", () => {
    stockUp(w);
    const s = w.openSession();
    const c = w.stock.startCount("boissons", "u");
    w.stock.recordCount(c, "cola-can", 45); // théorique 48 → −3 (casse non déclarée)
    sell([{ itemId: "coca", qty: 2 }], s, [{ method: "cash", amount: 1200 }]); // vente APRÈS le comptage
    w.stock.validateCount(c, mgr, { threshold: 100000 });
    expect(stockOf("cola-can")).toBe(48 - 3 - 2); // −3 d'ajustement, −2 de vente : rien d'écrasé
    expect(() => w.stock.recordCount(c, "fanta-can", 1)).toThrow(/INVENTORY_VALIDATED_IMMUTABLE/);
    expect(() => w.db.run("UPDATE inventory_count SET scope = 'x'")).toThrow(/INVENTORY_VALIDATED_IMMUTABLE/);
  });
});
