import { describe, expect, it } from "vitest";
import {
  centered,
  DRAWER_PULSE,
  encodeCp858,
  encodeFor,
  renderDeliverySlip,
  escposReceipt,
  renderReceipt,
  ticketBlocks,
  renderZ,
  row,
  ticketMoney,
  wrap,
  type ReceiptData,
} from "./index.js";

const base: ReceiptData = {
  establishment: { name: "Chez Awa Fast-Food", address: "Rue 10, Médina, Dakar", phone: "33 800 00 00", ninea: "123456789", rccm: "SN-DKR-2026-B-1234" },
  ticketNumber: "C1-000042",
  callNumber: 7,
  at: "2026-03-10T12:34:00Z",
  timeZone: "Africa/Dakar",
  operator: "Awa",
  channel: "counter",
  serviceType: "takeaway",
  lines: [
    { id: "a", kind: "item", name: "Hamburger", qty: 2, unitPrice: 1700, lineTotal: 3400, vatRateBp: 1800, vatAmount: 519 },
    { id: "b", parentId: "a", kind: "modifier", name: "Sauce en plus", qty: 2, unitPrice: 100, lineTotal: 200, vatRateBp: 1800, vatAmount: 31 },
    { id: "c", parentId: "a", kind: "modifier", name: "Sans oignon", qty: 2, unitPrice: 0, lineTotal: 0, vatRateBp: 1800, vatAmount: 0 },
    { id: "d", parentId: "a", kind: "supplement", name: "Fromage", qty: 2, unitPrice: 300, lineTotal: 600, vatRateBp: 1800, vatAmount: 92 },
  ],
  total: 4200,
  vatApplied: true,
  payments: [{ method: "cash", amount: 4200, tendered: 5000, change: 800 }],
};

describe("mise en forme du ticket", () => {
  it("formate les montants avec des espaces simples", () => {
    expect(ticketMoney(12500)).toBe("12 500");
    expect(ticketMoney(0)).toBe("0");
    expect(ticketMoney(-300)).toBe("-300");
    expect(ticketMoney(1234567)).toBe("1 234 567");
  });
  it("centre et coupe", () => {
    expect(centered("ABC", 9)).toBe("   ABC");
    expect(centered("ABCDEFGHIJ", 5)).toBe("ABCDE");
  });
  it("passe à la ligne aux espaces et coupe les mots trop longs", () => {
    expect(wrap("un deux trois quatre", 9)).toEqual(["un deux", "trois", "quatre"]);
    expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrap("", 5)).toEqual([""]);
  });
  it("aligne le montant à droite sans jamais l'écraser", () => {
    expect(row("Total", "4 200", 20)).toEqual(["Total          4 200"]);
    const r = row("Menu poulet braisé avec attiéké et piment", "12 500", 24);
    expect(r.every((l) => l.length <= 24)).toBe(true);
    expect(r.at(-1)!.endsWith("12 500")).toBe(true);
    expect(r.length).toBeGreaterThan(1);
  });
});

describe("ticket client", () => {
  it.each([32, 42, 48])("tient dans %i colonnes", (w) => {
    const lines = renderReceipt(base, w);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(w);
  });
  it.each([32, 42, 48])("nom d'article très long : retrait suspendu, montant à droite, %i colonnes", (w) => {
    const long = { ...base, lines: [{ ...base.lines[0]!, name: "Grand sandwich poulet braisé spécial maison avec sauce" }] };
    const lines = renderReceipt(long, w);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(w);
    const i = lines.findIndex((l) => l.startsWith("2 x "));
    expect(lines[i + 1]!.startsWith("    ")).toBe(true);
    const k = lines.findIndex((l, j) => j >= i && l.endsWith("3 400"));
    expect(k).toBeGreaterThan(i);
    expect(lines[k]!.length).toBe(w);
    expect(lines.find((l) => l.startsWith("TOTAL FCFA"))!.length).toBe(w);
  });
  it("contient les mentions légales, le total, la TVA et le rendu", () => {
    const text = renderReceipt(base, 32).join("\n");
    expect(text).toContain("NINEA 123456789");
    expect(text).toContain("RCCM SN-DKR-2026-B-1234");
    expect(text).toContain("Ticket C1-000042");
    expect(text).toContain("N° 7");
    expect(text).toContain("10/03/2026 12:34");
    expect(text).toMatch(/2 x Hamburger\s+3 400/);
    expect(text).toMatch(/\+ Sauce en plus\s+200/);
    expect(text).toMatch(/- Sans oignon/);
    expect(text).toMatch(/TOTAL FCFA\s+4 200/);
    expect(text).toMatch(/TVA 18 %\s+642/); // 519 + 31 + 92
    expect(text).toMatch(/HT 18 %\s+3 558/);
    expect(text).toMatch(/Espèces\s+4 200/);
    expect(text).toMatch(/Rendu\s+800/);
  });
  it("n'imprime aucune ligne de TVA quand elle est désactivée", () => {
    const text = renderReceipt({ ...base, vatApplied: false }, 32).join("\n");
    expect(text).not.toContain("TVA");
    expect(text).not.toContain("HT ");
  });
  it("utilise le fuseau du restaurant, pas celui de l'ordinateur", () => {
    expect(renderReceipt({ ...base, at: "2026-01-10T23:30:00Z", timeZone: "Europe/Paris" }, 32).join("\n")).toContain("11/01/2026 00:30");
    expect(renderReceipt({ ...base, at: "2026-01-10T23:30:00Z" }, 32).join("\n")).toContain("10/01/2026 23:30");
  });
  it("affiche le mobile money avec sa référence, sans rendu", () => {
    const text = renderReceipt({ ...base, payments: [{ method: "mobile_money", provider: "wave", reference: "TX123", amount: 4200 }] }, 32).join("\n");
    expect(text).toMatch(/Wave\s+4 200/);
    expect(text).toContain("Réf. TX123");
    expect(text).not.toContain("Rendu");
  });
  it("répartit un menu sur ses composants sans double comptage et garde la TVA par composant", () => {
    const menu: ReceiptData = {
      ...base,
      lines: [
        { id: "m", kind: "item", name: "Menu Burger", qty: 1, unitPrice: 2000, lineTotal: 2000, vatRateBp: 0, vatAmount: 0 },
        { id: "m1", parentId: "m", kind: "menu_component", name: "Hamburger", qty: 1, unitPrice: 1700, lineTotal: 0, vatRateBp: 1800, vatAmount: 225, allocatedShare: 1478 },
        { id: "m2", parentId: "m", kind: "menu_component", name: "Coca-Cola 33cl", qty: 1, unitPrice: 600, lineTotal: 0, vatRateBp: 1800, vatAmount: 80, allocatedShare: 522 },
      ],
      total: 2000,
      payments: [{ method: "cash", amount: 2000, tendered: 2000 }],
    };
    const text = renderReceipt(menu, 32).join("\n");
    expect(text).toMatch(/1 x Menu Burger\s+2 000/);
    expect(text).toContain("- Hamburger");
    expect(text).toMatch(/TVA 18 %\s+305/);
    expect(text).toMatch(/HT 18 %\s+1 695/);
    expect(text).not.toContain("Rendu"); // remis = dû
  });
  it("mentionne arrondi, client de commande téléphonique et duplicata", () => {
    const t = renderReceipt({ ...base, channel: "phone", serviceType: "delivery", customer: { name: "Fatou Ndiaye", phone: "77 123 45 67", address: "Mermoz, près de la pharmacie" }, roundingAdjustment: 2, total: 4198, duplicate: true }, 32).join("\n");
    expect(t).toContain("*** DUPLICATA ***");
    expect(t).toContain("Livraison (tél.)");
    expect(t).toContain("Fatou Ndiaye");
    expect(t).toMatch(/Arrondi\s+2/);
    expect(t).toMatch(/TOTAL FCFA\s+4 200/);
  });
});

describe("Z de caisse", () => {
  it("résume la session au franc près", () => {
    const lines = renderZ({
      establishment: { name: "Chez Awa" }, number: 12, businessDay: "2026-03-10", operator: "Awa", openedAt: "2026-03-10T08:00:00Z", closedAt: "2026-03-10T20:00:00Z", timeZone: "Africa/Dakar",
      openingFloat: 20000, salesCount: 38, salesTotal: 152300, cashSales: 90300, cashIn: 0, cashOut: 5000, cashRoundingAdjustment: 0, expectedCash: 105300, countedCash: 105000, variance: -300,
      varianceReason: "monnaie rendue en trop", mobileByProvider: { wave: 40000, orange_money: 22000 }, noSaleCount: 2,
    }, 32).join("\n");
    expect(lines).toContain("Z DE CAISSE N° 12");
    expect(lines).toMatch(/Wave\s+40 000/);
    expect(lines).toMatch(/Orange Money\s+22 000/);
    expect(lines).toMatch(/ÉCART\s+-300/);
    expect(lines).toContain("Motif : monnaie rendue en trop");
  });
});

describe("ESC/POS", () => {
  it("encode les accents français en CP858", () => {
    expect(Array.from(encodeCp858("é è à ç ù ê ô î É €"))).toEqual([0x82, 0x20, 0x8a, 0x20, 0x85, 0x20, 0x87, 0x20, 0x97, 0x20, 0x88, 0x20, 0x93, 0x20, 0x8c, 0x20, 0x90, 0x20, 0xd5]);
    expect(Array.from(encodeCp858("a’b—c…"))).toEqual(Array.from(new TextEncoder().encode("a'b-c...")));
    expect(Array.from(encodeCp858("日"))).toEqual([0x3f]); // vraiment introuvable
  });
  it("produit init, page de code, texte, avance, coupe", () => {
    const b = escposReceipt(["Bonjour", "é"]);
    // init, sortie du mode chinois (FS .), jeu USA (ESC R 0), table CP858, centrage
    expect(Array.from(b.slice(0, 13))).toEqual([0x1b, 0x40, 0x1c, 0x2e, 0x1b, 0x52, 0x00, 0x1b, 0x74, 0x13, 0x1b, 0x61, 0x01]);
    expect(Array.from(b.slice(-4))).toEqual([0x1d, 0x56, 0x42, 0x10]);
    const text = Array.from(b).map((x) => String.fromCharCode(x)).join("");
    expect(text).toContain("Bonjour ");
    expect(b.includes(0x82)).toBe(true);
  });
  it("ajoute l'impulsion du tiroir avant la coupe, sur demande seulement", () => {
    const sans = escposReceipt(["x"]);
    const avec = escposReceipt(["x"], { openDrawer: true });
    expect(avec.length - sans.length).toBe(DRAWER_PULSE.length);
    expect(Array.from(DRAWER_PULSE)).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa]);
    expect(Array.from(avec.slice(avec.length - 4 - 5, avec.length - 4))).toEqual(Array.from(DRAWER_PULSE));
    expect(Array.from(escposReceipt(["x"], { cut: false }).slice(-1))).not.toEqual([0x10]);
  });
});

import { formatSnPhone, normalizeSnPhone } from "./index.js";
describe("numéros de téléphone sénégalais", () => {
  it("normalise les écritures courantes", () => {
    for (const x of ["77 123 45 67", "771234567", "+221 77 123 45 67", "00221771234567", "221-77-123-45-67", "(77) 123.45.67"]) expect(normalizeSnPhone(x)).toBe("+221771234567");
    expect(normalizeSnPhone("33 821 12 12")).toBe("+221338211212");
    expect(normalizeSnPhone("70 000 00 00")).toBe("+221700000000");
  });
  it("refuse ce qui n'est pas un numéro sénégalais", () => {
    for (const x of ["", "123", "12 345 67 89", "+33 6 12 34 56 78", "77 123 45", "77 123 45 678", "abc"]) expect(normalizeSnPhone(x)).toBeNull();
  });
  it("affiche lisiblement", () => {
    expect(formatSnPhone("+221771234567")).toBe("77 123 45 67");
    expect(formatSnPhone("autre")).toBe("autre");
  });
});

describe("réglages d'imprimante (Xprinter et compatibles)", () => {
  const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  it("choisit la table de caractères et la broche du tiroir", () => {
    const pre = (n: string) => "1b401c2e1b5200" + "1b74" + n + "1b6101";
    const pad = "20".repeat(31);
    expect(hex(escposReceipt(["é"], { codePage: 2, cut: false, feed: 0 }))).toBe(pre("02") + "82" + pad + "0a");
    expect(hex(escposReceipt(["é"], { codePage: 0, cut: false, feed: 0 }))).toBe(pre("00") + "82" + pad + "0a");
    expect(hex(escposReceipt(["é"], { codePage: 16, cut: false, feed: 0 }))).toBe(pre("10") + "e9" + pad + "0a");
    expect(hex(escposReceipt([], { openDrawer: true, drawerPin: 1, cut: false, feed: 0 }))).toBe(pre("13") + "1b7001" + "19fa");
  });
  it("chaque table a ses propres codes ; un caractère absent perd son accent au lieu de devenir « ? »", () => {
    expect(Array.from(encodeFor("€", 19))).toEqual([0xd5]);
    expect(Array.from(encodeFor("€", 2))).toEqual([0x45, 0x55, 0x52]); // CP850 : pas d’euro → « EUR »
    expect(Array.from(encodeFor("È", 0))).toEqual([0x45]); // CP437 n'a pas « È »
    expect(Array.from(encodeFor("é à ç", 16))).toEqual([0xe9, 0x20, 0xe0, 0x20, 0xe7]);
    expect(Array.from(encodeFor("Écart œuf", 19))).toEqual([0x90, ...Array.from(new TextEncoder().encode("cart oeuf"))]);
  });
  it("mode sans accents : aucun octet au-dessus de 0x7f et pas de changement de table", () => {
    const b = escposReceipt(["Crème brûlée à 5 € — œuf"], { codePage: "ascii" });
    expect(hex(b.slice(0, 7))).toBe("1b401c2e1b5200");
    expect([...b].every((x) => x < 0x80)).toBe(true);
    expect(new TextDecoder().decode(b)).toContain("Creme brulee a 5 EUR - oeuf");
  });
});

describe("modèles « Numéro d'appel » et « Cadre »", () => {
  const dash = "-".repeat(20);
  const lines = ["Dr. Food", dash, "Ticket T-1      N° 12", "TOTAL FCFA   5 000"];
  const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");
  it("call : le numéro d'appel est imprimé en 4× avant le reste", () => {
    const b = escposReceipt(lines, { style: "call" });
    const at = text(b).indexOf("\x1d\x21\x33");
    expect(at).toBeGreaterThan(0);
    expect(text(b).indexOf("N° 12".slice(0, 1))).toBeGreaterThan(-1);
    expect(at).toBeLessThan(text(b).indexOf("Dr. Food"));
    expect(text(escposReceipt(["x"], { style: "call" }))).not.toContain("\x1d\x21\x33"); // sans numéro : rien de spécial
  });
  it("frame : filets « = » autour de l'en-tête et du TOTAL", () => {
    const t = text(escposReceipt(lines, { style: "frame" }));
    expect(t.split("=".repeat(20)).length - 1).toBe(4);
  });
});

describe("aperçu des modèles de ticket", () => {
  const lines = renderReceipt(base, 32);
  it("classique : seul le TOTAL est en gras", () => {
    const b = ticketBlocks(lines, "classic");
    expect(b.filter((x) => x.weight !== "normal").map((x) => x.weight)).toEqual(["bold"]);
  });
  it("marque : logo, en-tête en grand et TOTAL en grand", () => {
    const b = ticketBlocks(lines, "brand");
    expect(b[0]!.logo).toBe(true);
    expect(b.filter((x) => x.weight === "big").length).toBeGreaterThan(1);
  });
  it("appel : numéro en très grand en tête ; cadre : filets", () => {
    expect(ticketBlocks(lines, "call")[0]).toMatchObject({ text: "N° 7", weight: "huge" });
    expect(ticketBlocks(lines, "frame").filter((x) => x.rule).length).toBeGreaterThanOrEqual(3);
  });
});

describe("bon de livraison", () => {
  const d = { establishment: { name: "Dr. Food", phone: "33 800 00 00" }, ticketNumber: "C1-000012", callNumber: 12, at: "2026-12-15T12:00:00Z", timeZone: "Africa/Dakar", operator: "Awa", channel: "phone" as const, serviceType: "delivery" as const, customer: { name: "Mamadou Diop", phone: "77 123 45 67", address: "Médina, rue 6" }, lines: [{ id: "l1", name: "Burger", qty: 2, unitPrice: 2500, lineTotal: 5000, vatRateBp: 0, vatAmount: 0, kind: "item" as const }], total: 5000, vatApplied: false, payments: [], rider: "Ousmane", note: "Repère : pharmacie", paid: false };
  it("un seul ticket : client, adresse, repère, livreur, total à payer au livreur ; payé d'avance : « DEJA PAYEE »", () => {
    const t = renderDeliverySlip(d as never, 32).join("\n");
    for (const x of ["LIVRAISON", "Livreur : Ousmane", "Tel : 77 123 45 67", "Médina, rue 6", "Repère : pharmacie", "TOTAL FCFA", "5 000", "A PAYER AU LIVREUR"]) expect(t).toContain(x);
    expect(t).not.toContain("Signature");
    expect(renderDeliverySlip({ ...d, paid: true } as never, 32).join("\n")).toContain("DEJA PAYEE");
  });
});
