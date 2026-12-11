import { describe, expect, it } from "vitest";
import {
  applyCashEvent,
  CashError,
  normalizeReference,
  parseFcfaAmount,
  parseStatementCsv,
  reconcileMobile,
  StatementParseError,
  type Approver,
} from "./index.js";

describe("références et montants de relevé", () => {
  it("normalise les références", () => {
    expect(normalizeReference(" tx 12-ab_3 ")).toBe("TX12AB3");
  });
  it("lit les montants FCFA courants", () => {
    const cases: [string, number][] = [
      ["12 500", 12500],
      ["12.500", 12500],
      ["12,500", 12500],
      ["12500,00", 12500],
      ["12 500 FCFA", 12500],
      ["2 000 F", 2000],
      ["1.250.000", 1250000],
      ["12.00", 12],
    ];
    for (const [raw, n] of cases) expect(parseFcfaAmount(raw)).toBe(n);
  });
  it("refuse les décimales réelles et le texte", () => {
    expect(() => parseFcfaAmount("12,50")).toThrow();
    expect(() => parseFcfaAmount("12,5")).toThrow();
    expect(() => parseFcfaAmount("abc")).toThrow();
    expect(() => parseFcfaAmount("")).toThrow();
  });
});

describe("import CSV d'un relevé", () => {
  const csv = 'Date;Reference;Montant\n2026-03-10 12:01;"TX 1";3 000\n2026-03-10 12:09;TX2;"2 500,00"\n';
  it("lit les colonnes par nom, avec guillemets", () => {
    expect(parseStatementCsv(csv, { reference: "Reference", amount: "Montant", date: "Date" })).toEqual([
      { reference: "TX 1", amount: 3000, paidAt: "2026-03-10 12:01" },
      { reference: "TX2", amount: 2500, paidAt: "2026-03-10 12:09" },
    ]);
  });
  it("signale colonne absente, référence vide et montant invalide avec le numéro de ligne", () => {
    expect(() => parseStatementCsv(csv, { reference: "Ref", amount: "Montant" })).toThrow(StatementParseError);
    expect(() => parseStatementCsv("Reference;Montant\n;100\n", { reference: "Reference", amount: "Montant" })).toThrow(/Ligne 2/);
    expect(() => parseStatementCsv("Reference;Montant\nA;10\nB;1,5\n", { reference: "Reference", amount: "Montant" })).toThrow(/Ligne 3/);
  });
});

describe("rapprochement", () => {
  const pays = [
    { id: "p1", provider: "wave", reference: "TX1", amount: 3000 },
    { id: "p2", provider: "wave", reference: "TX2", amount: 2000 },
    { id: "p3", provider: "orange_money", reference: "TX1", amount: 500 },
    { id: "p4", provider: "wave", reference: "TX4", amount: 900 },
  ];
  const lines = [
    { id: "l1", provider: "wave", reference: "tx 1", amount: 3000 },
    { id: "l2", provider: "wave", reference: "TX2", amount: 2500 },
    { id: "l9", provider: "wave", reference: "TX9", amount: 700 },
  ];
  it("sépare concordances, litiges, paiements introuvables et lignes orphelines", () => {
    expect(reconcileMobile(pays, lines)).toEqual({
      matched: [{ paymentId: "p1", lineId: "l1" }],
      mismatched: [{ paymentId: "p2", lineId: "l2", expected: 2000, actual: 2500 }],
      unmatchedPayments: ["p3", "p4"], // p3 : même référence mais autre opérateur
      unmatchedLines: ["l9"],
    });
  });
});

describe("mobile money non vérifié au-dessus du seuil", () => {
  const mgr: Approver = { userId: "m", role: "manager" };
  const withThreshold = { varianceThreshold: 500, mobileApprovalThreshold: 50_000 };
  const s0 = applyCashEvent(null, { type: "opened", sessionId: "s", drawerId: "d", operatorId: "o", at: "t", openingFloat: 0 }, withThreshold);
  const big = (extra: object = {}) =>
    applyCashEvent(s0, {
      type: "sale",
      orderId: "o1",
      at: "t",
      total: 60000,
      payments: [{ method: "mobile_money", amount: 60000, provider: "wave", reference: "BIG" }],
      ...extra,
    } as never, withThreshold);
  it("par défaut (seuil 0) aucun montant mobile money ne demande un manager", () => {
    const open = applyCashEvent(null, { type: "opened", sessionId: "s", drawerId: "d", operatorId: "o", at: "t", openingFloat: 0 });
    expect(applyCashEvent(open, { type: "sale", orderId: "o1", at: "t", total: 900000, payments: [{ method: "mobile_money", amount: 900000, provider: "wave" , reference: "X1" }] }).salesTotal).toBe(900000);
  });
  it("exige un manager au-dessus du seuil, pas en dessous", () => {
    expect(() => big()).toThrow(CashError);
    expect(big({ approvedBy: mgr }).salesTotal).toBe(60000);
    expect(
      applyCashEvent(s0, { type: "sale", orderId: "o2", at: "t", total: 50000, payments: [{ method: "mobile_money", amount: 50000, provider: "wave", reference: "OK" }] }, withThreshold).salesTotal,
    ).toBe(50000);
  });
  it("détecte la même référence écrite différemment", () => {
    const s1 = applyCashEvent(s0, { type: "sale", orderId: "o1", at: "t", total: 100, payments: [{ method: "mobile_money", amount: 100, provider: "wave", reference: "tx 1" }] });
    expect(() =>
      applyCashEvent(s1, { type: "sale", orderId: "o2", at: "t", total: 100, payments: [{ method: "mobile_money", amount: 100, provider: "wave", reference: "TX-1" }] }),
    ).toThrow(/DUPLICATE_REFERENCE/);
  });
});
