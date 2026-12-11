import { describe, expect, it } from "vitest";
import {
  applyCashEvent,
  assertCanSell,
  buildZReport,
  CashError,
  replayCashEvents,
  type Approver,
  type CashEvent,
} from "./index.js";

const mgr: Approver = { userId: "u-mgr", role: "manager" };
const cashier: Approver = { userId: "u-c1", role: "cashier" };
const opened: CashEvent = {
  type: "opened",
  sessionId: "s1",
  drawerId: "d1",
  operatorId: "u-c1",
  at: "2026-03-10T08:00:00Z",
  openingFloat: 20000,
  openingCount: { 10000: 1, 5000: 1, 1000: 5 },
};

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof CashError ? e.code : "OTHER";
  }
  return undefined;
}

describe("session de caisse — ouverture", () => {
  it("aucune vente sans session ouverte", () => {
    expect(code(() => assertCanSell(null))).toBe("SESSION_NOT_OPEN");
    expect(
      code(() =>
        applyCashEvent(null, { type: "sale", orderId: "o1", at: "x", total: 1000, payments: [{ method: "cash", amount: 1000 }] }),
      ),
    ).toBe("SESSION_NOT_OPEN");
  });
  it("refuse un comptage incohérent avec le fond de caisse", () => {
    expect(code(() => applyCashEvent(null, { ...opened, openingFloat: 21000 } as CashEvent))).toBe("COUNT_MISMATCH");
  });
  it("refuse d'ouvrir une seconde session sur le même état ouvert", () => {
    const s = applyCashEvent(null, opened);
    expect(code(() => applyCashEvent(s, opened))).toBe("SESSION_ALREADY_OPEN");
  });
});

describe("session de caisse — ventes", () => {
  const s0 = applyCashEvent(null, opened);
  it("espèces avec arrondi : paiements = total + arrondi", () => {
    const s = applyCashEvent(s0, {
      type: "sale",
      orderId: "o1",
      at: "t",
      total: 1703,
      roundingAdjustment: 2,
      payments: [{ method: "cash", amount: 1705, tendered: 2000 }],
    });
    expect(s.cashSales).toBe(1705);
    expect(s.cashRoundingAdjustment).toBe(2);
    expect(s.salesTotal).toBe(1703);
  });
  it("refuse un total différent de la somme des paiements", () => {
    expect(
      code(() =>
        applyCashEvent(s0, { type: "sale", orderId: "o1", at: "t", total: 2000, payments: [{ method: "cash", amount: 1900 }] }),
      ),
    ).toBe("PAYMENT_MISMATCH");
  });
  it("mobile money : opérateur et référence obligatoires, référence unique", () => {
    expect(
      code(() =>
        applyCashEvent(s0, { type: "sale", orderId: "o1", at: "t", total: 1000, payments: [{ method: "mobile_money", amount: 1000, provider: "wave" }] }),
      ),
    ).toBe("INVALID_PAYMENT");
    const s1 = applyCashEvent(s0, {
      type: "sale",
      orderId: "o1",
      at: "t",
      total: 1000,
      payments: [{ method: "mobile_money", amount: 1000, provider: "wave", reference: "TX123" }],
    });
    expect(
      code(() =>
        applyCashEvent(s1, { type: "sale", orderId: "o2", at: "t", total: 500, payments: [{ method: "mobile_money", amount: 500, provider: "wave", reference: "TX123" }] }),
      ),
    ).toBe("DUPLICATE_REFERENCE");
  });
  it("paiement mixte espèces + mobile money", () => {
    const s = applyCashEvent(s0, {
      type: "sale",
      orderId: "o1",
      at: "t",
      total: 3000,
      payments: [
        { method: "cash", amount: 1000, tendered: 1000 },
        { method: "mobile_money", amount: 2000, provider: "orange_money", reference: "OM9" },
      ],
    });
    expect(s.cashSales).toBe(1000);
    expect(s.mobileByProvider).toEqual({ orange_money: 2000 });
  });
});

describe("session de caisse — mouvements et No sale", () => {
  const s0 = applyCashEvent(null, opened);
  it("exige un motif ; plus d'approbation préalable (le manager valide ensuite)", () => {
    const base = { type: "movement", id: "m1", kind: "out", amount: 1000, at: "t" } as const;
    expect(code(() => applyCashEvent(s0, { ...base, reason: " ", approvedBy: mgr }))).toBe("REASON_REQUIRED");
    expect(applyCashEvent(s0, { ...base, reason: "dépannage", approvedBy: cashier }).cashOut).toBe(1000);
    expect(applyCashEvent(s0, { ...base, reason: "dépannage", approvedBy: mgr }).cashOut).toBe(1000);
  });
  it("refuse une sortie supérieure aux espèces en caisse", () => {
    expect(
      code(() => applyCashEvent(s0, { type: "movement", id: "m", kind: "out", amount: 999999, reason: "x", at: "t", approvedBy: mgr })),
    ).toBe("INVALID_AMOUNT");
  });
  it("No sale compté dans le Z, avec motif et approbation", () => {
    expect(code(() => applyCashEvent(s0, { type: "no_sale", reason: "", at: "t", approvedBy: mgr }))).toBe("REASON_REQUIRED");
    expect(applyCashEvent(s0, { type: "no_sale", reason: "monnaie", at: "t", approvedBy: mgr }).noSaleCount).toBe(1);
  });
});

describe("session de caisse — clôture et Z", () => {
  it("refuse la clôture avec des commandes en attente", () => {
    let s = applyCashEvent(null, opened);
    s = applyCashEvent(s, { type: "order_pending", orderId: "tel-1" });
    expect(code(() => applyCashEvent(s, { type: "closed", at: "t", countedCash: 20000 }))).toBe("PENDING_ORDERS");
    s = applyCashEvent(s, { type: "order_settled", orderId: "tel-1" });
    expect(applyCashEvent(s, { type: "closed", at: "t", countedCash: 20000 }).status).toBe("closed");
  });
  it("écart au-delà du seuil : justification obligatoire", () => {
    const s = applyCashEvent(null, opened);
    expect(code(() => applyCashEvent(s, { type: "closed", at: "t", countedCash: 19000 }))).toBe("VARIANCE_REASON_REQUIRED");
    const ok = applyCashEvent(s, { type: "closed", at: "t", countedCash: 19000, varianceReason: "monnaie rendue en trop" });
    expect(ok.variance).toBe(-1000);
    expect(applyCashEvent(s, { type: "closed", at: "t", countedCash: 19800 }).variance).toBe(-200);
  });
  it("Z concilie ventes, mouvements, fond et écart au franc près", () => {
    const events: CashEvent[] = [
      opened,
      { type: "sale", orderId: "o1", at: "t", total: 1703, roundingAdjustment: 2, payments: [{ method: "cash", amount: 1705, tendered: 2000 }] },
      { type: "sale", orderId: "o2", at: "t", total: 3000, payments: [{ method: "mobile_money", amount: 3000, provider: "wave", reference: "W1" }] },
      { type: "movement", id: "m1", kind: "out", amount: 5000, reason: "dépôt coffre", at: "t", approvedBy: mgr },
      { type: "no_sale", reason: "monnaie", at: "t", approvedBy: mgr },
      { type: "closed", at: "t2", countedCash: 16705, closingCount: { 10000: 1, 5000: 1, 1000: 1, 500: 1, 200: 1, 5: 1 } },
      { type: "closure_validated", at: "t3", approvedBy: mgr },
    ];
    const z = buildZReport(replayCashEvents(events)!);
    expect(z.expectedCash).toBe(20000 + 1705 - 5000);
    expect(z.countedCash).toBe(16705);
    expect(z.variance).toBe(0);
    expect(z.salesTotal).toBe(4703);
    expect(z.cashSales + z.mobileTotal - z.cashRoundingAdjustment).toBe(z.salesTotal);
    expect(z.noSaleCount).toBe(1);
    expect(z.mobileByProvider).toEqual({ wave: 3000 });
  });
  it("le Z n'existe qu'après clôture et aucune vente après clôture", () => {
    const s = applyCashEvent(null, opened);
    expect(code(() => buildZReport(s))).toBe("SESSION_NOT_OPEN");
    const closed = applyCashEvent(s, { type: "closed", at: "t", countedCash: 20000 });
    expect(
      code(() => applyCashEvent(closed, { type: "sale", orderId: "o", at: "t", total: 1000, payments: [{ method: "cash", amount: 1000 }] })),
    ).toBe("SESSION_NOT_OPEN");
  });

  it("la fermeture se fait en deux temps : le caissier ferme, un manager valide ; sans validation, pas de Z", () => {
    const s = applyCashEvent(null, opened);
    const closed = applyCashEvent(s, { type: "closed", at: "t", countedCash: 20000 });
    expect(closed).toMatchObject({ status: "closed" });
    expect(closed.closedApprovedBy).toBeUndefined();
    expect(code(() => buildZReport(closed))).toBe("APPROVAL_REQUIRED");
    // plus aucune écriture sur une caisse fermée, validée ou non
    expect(code(() => applyCashEvent(closed, { type: "movement", id: "m", kind: "out", amount: 100, reason: "x", at: "t", approvedBy: mgr }))).toBe("SESSION_NOT_OPEN");
    // le caissier ne valide pas ; une caisse ouverte ne se valide pas
    expect(code(() => applyCashEvent(closed, { type: "closure_validated", at: "t", approvedBy: { userId: "c", role: "cashier" } }))).toBe("APPROVAL_REQUIRED");
    expect(code(() => applyCashEvent(s, { type: "closure_validated", at: "t", approvedBy: mgr }))).toBe("SESSION_NOT_OPEN");
    const validated = applyCashEvent(closed, { type: "closure_validated", at: "t9", approvedBy: mgr });
    expect(validated).toMatchObject({ closedApprovedBy: "u-mgr", validatedAt: "t9" });
    expect(buildZReport(validated).approvedBy).toBe("u-mgr");
    // valider une seconde fois (poste + PWA en même temps) est sans effet : la première validation reste
    const again = applyCashEvent(validated, { type: "closure_validated", at: "t10", approvedBy: { userId: "autre", role: "manager" } });
    expect(again).toBe(validated);
  });
});
