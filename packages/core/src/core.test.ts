import { describe, expect, it } from "vitest";
import {
  allocatePackPrice,
  allocateProportional,
  businessDayOf,
  changeDue,
  computeVat,
  countTotal,
  divRound,
  formatFcfa,
  fcfa,
  packSavings,
  resolveVat,
  roundCash,
  VatError,
  type VatConfig,
} from "./index.js";

describe("money", () => {
  it("refuse les décimaux", () => {
    expect(() => fcfa(12.5)).toThrow();
    expect(() => fcfa(Number.NaN)).toThrow();
  });
  it("formate en FCFA", () => {
    expect(formatFcfa(12500)).toBe("12 500 FCFA");
    expect(formatFcfa(-300)).toBe("-300 FCFA");
    expect(formatFcfa(0)).toBe("0 FCFA");
  });
  it("arrondit half-up", () => {
    expect(divRound(5, 2)).toBe(3);
    expect(divRound(4, 3)).toBe(1);
    expect(divRound(-5, 2)).toBe(-3);
  });
  it("répartit au plus fort reste avec somme exacte", () => {
    for (const total of [0, 1, 99, 2000, 12345]) {
      const shares = allocateProportional(total, [1700, 600, 333]);
      expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
});

describe("pack (exemple de référence : Hamburger 1700 + Coca 600 vendu 2000)", () => {
  const comps = [
    { id: "hamburger", unitPrice: 1700, qty: 1 },
    { id: "coca", unitPrice: 600, qty: 1 },
  ];
  it("calcule l'économie", () => {
    const s = packSavings(2000, comps);
    expect(s.separate).toBe(2300);
    expect(s.savings).toBe(300);
    expect(Math.round(s.percent)).toBe(13);
  });
  it("répartit 1478 + 522 = 2000", () => {
    const shares = allocatePackPrice(2000, comps);
    expect(shares).toEqual([
      { id: "hamburger", share: 1478 },
      { id: "coca", share: 522 },
    ]);
    expect(shares.reduce((a, s) => a + s.share, 0)).toBe(2000);
  });
  it("gère les quantités (somme exacte)", () => {
    const shares = allocatePackPrice(5000, [
      { id: "a", unitPrice: 1700, qty: 2 },
      { id: "b", unitPrice: 600, qty: 2 },
      { id: "c", unitPrice: 250, qty: 1 },
    ]);
    expect(shares.reduce((a, s) => a + s.share, 0)).toBe(5000);
  });
  it("refuse un pack vide ou une quantité invalide", () => {
    expect(() => allocatePackPrice(1000, [])).toThrow();
    expect(() => allocatePackPrice(1000, [{ id: "x", unitPrice: 500, qty: 0 }])).toThrow();
  });
});

describe("TVA", () => {
  const base: VatConfig = { mode: "optional", defaultRateBp: 1800, priceMode: "TTC" };
  it("TTC 2300 à 18 % : TVA 351, HT 1949", () => {
    expect(computeVat(2300, 1800, "TTC")).toEqual({ ht: 1949, vat: 351, ttc: 2300 });
  });
  it("HT 1000 à 18 % : TVA 180, TTC 1180", () => {
    expect(computeVat(1000, 1800, "HT")).toEqual({ ht: 1000, vat: 180, ttc: 1180 });
  });
  it("mode désactivé : aucune TVA", () => {
    const r = resolveVat({ ...base, mode: "disabled" }, { rateBp: 1800 });
    expect(r).toEqual({ applied: false, rateBp: 0 });
    expect(computeVat(2300, r.rateBp, "TTC", r.applied).vat).toBe(0);
  });
  it("mode optionnel : taux par défaut si l'article n'en a pas", () => {
    expect(resolveVat(base, {})).toEqual({ applied: true, rateBp: 1800 });
    expect(resolveVat(base, { exempt: true })).toEqual({ applied: true, rateBp: 0 });
  });
  it("mode obligatoire : refuse l'article sans taux et l'exonération sans Admin", () => {
    const cfg: VatConfig = { ...base, mode: "mandatory" };
    expect(() => resolveVat(cfg, {})).toThrow(VatError);
    expect(() => resolveVat(cfg, { exempt: true })).toThrow(VatError);
    expect(resolveVat(cfg, { exempt: true }, { isAdmin: true })).toEqual({ applied: true, rateBp: 0 });
    expect(resolveVat(cfg, { rateBp: 1800 })).toEqual({ applied: true, rateBp: 1800 });
  });
  it("HT + TVA = TTC pour tous les montants de 1 à 5000 (TTC)", () => {
    for (let a = 1; a <= 5000; a++) {
      const r = computeVat(a, 1800, "TTC");
      expect(r.ht + r.vat).toBe(r.ttc);
    }
  });
});

describe("espèces", () => {
  it("arrondit au pas de 5 ou 25 avec écart tracé", () => {
    expect(roundCash(1702, 5)).toEqual({ rounded: 1700, adjustment: -2 });
    expect(roundCash(1703, 5)).toEqual({ rounded: 1705, adjustment: 2 });
    expect(roundCash(1712, 25)).toEqual({ rounded: 1700, adjustment: -12 });
  });
  it("rendu monnaie", () => {
    expect(changeDue(5000, 2300)).toBe(2700);
    expect(() => changeDue(1000, 2300)).toThrow();
  });
  it("compte par coupures", () => {
    expect(countTotal({ 10000: 2, 500: 3, 100: 4 })).toBe(21900);
  });
});

describe("journée commerciale", () => {
  it("un service après minuit reste sur le jour d'ouverture (coupure 05:00)", () => {
    expect(businessDayOf(new Date("2026-03-10T00:30:00Z"), "05:00")).toBe("2026-03-09");
    expect(businessDayOf(new Date("2026-03-10T04:59:00Z"), "05:00")).toBe("2026-03-09");
    expect(businessDayOf(new Date("2026-03-10T05:00:00Z"), "05:00")).toBe("2026-03-10");
    expect(businessDayOf(new Date("2026-03-10T23:59:00Z"), "05:00")).toBe("2026-03-10");
  });
  it("respecte le fuseau fourni", () => {
    // Africa/Abidjan = UTC+0 ; Europe/Paris en mars = UTC+1 : 04:30Z -> 05:30 local
    expect(businessDayOf(new Date("2026-01-10T04:30:00Z"), "05:00", "Europe/Paris")).toBe("2026-01-10");
    expect(businessDayOf(new Date("2026-01-10T04:30:00Z"), "05:00", "Africa/Dakar")).toBe("2026-01-09");
  });
});

import { uuidv7 } from "./index.js";
describe("uuidv7", () => {
  it("format valide et ordre chronologique", () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_500);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});
