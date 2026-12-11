import { describe, expect, it } from "vitest";
import {
  checkSaleStock,
  computeVat,
  consumptionForCart,
  countVariance,
  flattenRecipe,
  formatQuantity,
  indexCatalog,
  itemAvailability,
  onHand,
  parseQuantity,
  PricingError,
  priceCart,
  QuantityError,
  rawQuantity,
  recipeCost,
  RecipeError,
  resolveDefaults,
  StockError,
  STD_UNITS,
  validateCatalog,
  validateStockEvent,
  valuation,
  visibleCategories,
  withinWindows,
  type Catalog,
  type PricingContext,
  type StockEvent,
} from "./index.js";
import { demoCatalog, demoRecipes, demoVat } from "./fixtures.js";

let id = 0;
const ctx = (over: Partial<PricingContext> = {}): PricingContext => ({ channel: "counter", vat: demoVat, newId: () => `l${++id}`, ...over });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof PricingError ? e.code : (e as Error).message;
  }
};

describe("unités et quantités", () => {
  it("convertit en unités de base entières", () => {
    expect(parseQuantity("1,5", STD_UNITS.kg!)).toBe(1500);
    expect(parseQuantity("25", STD_UNITS.kg!)).toBe(25000);
    expect(parseQuantity("33", STD_UNITS.cl!)).toBe(330);
    expect(parseQuantity("2", { base: "pc", factor: 24 })).toBe(48); // 2 cartons de 24
    expect(parseQuantity("0.25", STD_UNITS.l!)).toBe(250);
  });
  it("refuse ce qui ne tombe pas juste", () => {
    expect(() => parseQuantity("0,5", STD_UNITS.g!)).toThrow(QuantityError);
    expect(() => parseQuantity("abc", STD_UNITS.g!)).toThrow(QuantityError);
    expect(() => parseQuantity("1,2345", STD_UNITS.kg!)).toThrow(QuantityError);
  });
  it("affiche lisiblement", () => {
    expect(formatQuantity(1500, "g")).toBe("1,5 kg");
    expect(formatQuantity(750, "g")).toBe("750 g");
    expect(formatQuantity(2000, "ml")).toBe("2 L");
    expect(formatQuantity(24, "pc")).toBe("24");
  });
});

describe("recettes", () => {
  it("applique le rendement (70 % → 143 g crus pour 100 g utiles)", () => {
    expect(rawQuantity(100, 70)).toBe(143);
    expect(rawQuantity(100)).toBe(100);
    expect(() => rawQuantity(100, 0)).toThrow(RecipeError);
  });
  it("aplatit les sous-recettes et marque les ingrédients clés", () => {
    const f = flattenRecipe(demoRecipes, "r-burger", 2);
    expect(Object.fromEntries(f.needs)).toEqual({ bread: 2, patty: 286, onion: 20, mayo: 40 }); // sauce : 200 ml / 10 portions = 20 par burger
    expect([...f.critical.keys()].sort()).toEqual(["bread", "patty"]);
  });
  it("refuse les recettes circulaires", () => {
    const loop = new Map(demoRecipes);
    loop.set("a", { id: "a", lines: [{ subRecipeId: "b", qty: 1 }] });
    loop.set("b", { id: "b", lines: [{ subRecipeId: "a", qty: 1 }] });
    expect(() => flattenRecipe(loop, "a")).toThrow(/circulaires/);
  });
  it("calcule le coût de revient au coût moyen pondéré", () => {
    const needs = flattenRecipe(demoRecipes, "r-burger").needs;
    const val = new Map([
      ["bread", { qty: 100, value: 10000 }], // 100 FCFA / pain
      ["patty", { qty: 10000, value: 35000 }], // 3,5 FCFA / g
      ["onion", { qty: 5000, value: 2500 }],
      ["mayo", { qty: 10000, value: 8000 }],
    ]);
    // pain 100 + steak 143×3,5=500,5→501 + oignon 5 + mayo 20×0,8=16
    expect(recipeCost(needs, (i) => val.get(i))).toBe(100 + 501 + 5 + 16);
  });
});

describe("stock par événements", () => {
  const ev = (o: Partial<StockEvent> & Pick<StockEvent, "id" | "kind" | "itemId" | "qty" | "hlc">): StockEvent => ({
    locationId: "main",
    at: "2026-03-10T08:00:00Z",
    actorId: "u",
    ...o,
  });
  const events: StockEvent[] = [
    ev({ id: "1", kind: "receipt", itemId: "patty", qty: 10000, value: 35000, hlc: "001" }),
    ev({ id: "2", kind: "sale", itemId: "patty", qty: -2000, hlc: "002", ref: "o1" }),
    ev({ id: "3", kind: "receipt", itemId: "patty", qty: 10000, value: 40000, hlc: "003" }),
    ev({ id: "4", kind: "sale", itemId: "patty", qty: -1500, hlc: "004", ref: "o2" }),
    ev({ id: "5", kind: "waste", itemId: "patty", qty: -500, hlc: "005", reason: "expired" }),
  ];
  it("la quantité ne dépend pas de l'ordre de réception des événements", () => {
    const a = onHand(events).byItem.get("patty");
    const b = onHand([...events].reverse()).byItem.get("patty");
    const c = onHand([events[3]!, events[0]!, events[4]!, events[2]!, events[1]!]).byItem.get("patty");
    expect([a, b, c]).toEqual([16000, 16000, 16000]);
  });
  it("la valorisation (CMP) est identique quel que soit l'ordre d'arrivée", () => {
    const v1 = valuation(events).get("patty")!;
    const v2 = valuation([...events].reverse()).get("patty")!;
    expect(v1).toEqual(v2);
    // 1) +10000 g / 35000 ; 2) −2000 g → −7000 ; 3) +10000 g / 40000 ; 4) cmp = 68000/18000 : −1500 → −5667 ; 5) −500 → ≈ −1888
    expect(v1.qty).toBe(16000);
    expect(v1.value).toBe(68000 - 5667 - Math.round(((68000 - 5667) * 500) / 16500));
  });
  it("valide les événements", () => {
    const base = events[0]!;
    expect(() => validateStockEvent({ ...base, qty: 0 })).toThrow(StockError);
    expect(() => validateStockEvent({ ...base, qty: -5 })).toThrow(/positif/);
    expect(() => validateStockEvent({ ...base, value: undefined })).toThrow(/valeur/);
    expect(() => validateStockEvent(events[4]!)).not.toThrow();
    expect(() => validateStockEvent({ ...events[4]!, reason: "inconnu" })).toThrow(/Motif/);
    expect(() => validateStockEvent({ ...events[4]!, reason: "" })).toThrow(/Motif/);
  });
  it("avertit sans bloquer quand le stock est insuffisant, sauf article marqué", () => {
    const needs = new Map([["bread", 5], ["patty", 100]]);
    const avail = new Map([["bread", 2], ["patty", 5000]]);
    expect(checkSaleStock(needs, avail)).toEqual([{ itemId: "bread", needed: 5, available: 2, shortfall: 3, block: false }]);
    expect(checkSaleStock(needs, avail, new Set(["bread"]))[0]!.block).toBe(true);
  });
  it("valorise l'écart d'inventaire et exige une justification au-delà du seuil", () => {
    const val = valuation(events).get("patty")!;
    const small = countVariance("patty", 16000, 15900, val, 1000);
    expect(small.delta).toBe(-100);
    expect(small.needsJustification).toBe(false);
    const big = countVariance("patty", 16000, 12000, val, 1000);
    expect(big.value).toBeLessThan(-1000);
    expect(big.needsJustification).toBe(true);
    expect(countVariance("patty", 16000, 16000, val, 1000).value).toBe(0);
  });
});

describe("catalogue : validation, héritage, visibilité", () => {
  it("le jeu de démonstration est valide", () => {
    expect(validateCatalog(demoCatalog(), { recipes: demoRecipes, vatMode: "optional" }).filter((i) => i.severity === "error")).toEqual([]);
  });
  it("détecte les erreurs courantes", () => {
    const c = demoCatalog();
    c.items.push(
      { id: "x", name: "Sans catégorie", type: "resold", family: "drink", categoryId: "nope", price: 100.5, channels: ["counter"], status: "active" },
      { id: "m", name: "Menu vide", type: "menu", family: "menu", categoryId: "c-menus", price: 100, channels: ["counter"], status: "active", slots: [] },
      { id: "p", name: "Plat sans recette", type: "prepared", family: "food", categoryId: "c-burgers", price: 100, channels: ["counter"], status: "active" },
    );
    c.categories.push({ id: "deep", name: "Trop profond", parentId: "c-burgers", sort: 9 }, { id: "deeper", name: "Encore", parentId: "deep", sort: 9 });
    const msgs = validateCatalog(c, { recipes: demoRecipes }).map((i) => `${i.severity}:${i.message}`);
    expect(msgs.some((m) => m.includes("sans catégorie valide"))).toBe(true);
    expect(msgs.some((m) => m.includes("prix FCFA entier"))).toBe(true);
    expect(msgs.some((m) => m.includes("sans composition"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("warning:") && m.includes("sans recette"))).toBe(true);
    expect(msgs.some((m) => m.includes("3 niveaux maximum"))).toBe(true);
  });
  it("TVA obligatoire : refuse les articles sans taux", () => {
    const issues = validateCatalog(demoCatalog(), { vatMode: "mandatory" });
    expect(issues.filter((i) => i.message.includes("sans taux de TVA")).length).toBeGreaterThan(0);
    const c = demoCatalog();
    c.categories[0]!.defaults = { vatRateBp: 1800 };
    c.categories.forEach((x) => (x.defaults = { ...x.defaults, vatRateBp: 1800 }));
    expect(validateCatalog(c, { vatMode: "mandatory" }).filter((i) => i.message.includes("sans taux"))).toEqual([]);
  });
  it("hérite poste de préparation et TVA de la catégorie, avec dérogation", () => {
    const c = demoCatalog();
    c.categories.find((x) => x.id === "c-food")!.defaults = { vatRateBp: 1800 };
    const idx = indexCatalog(c);
    expect(resolveDefaults(idx.items.get("burger")!, idx)).toEqual({ vatRateBp: 1800, exempt: false, prepStation: "grill" });
    const burger = { ...idx.items.get("burger")!, prepStation: "plancha", vat: { rateBp: 0 } };
    expect(resolveDefaults(burger, idx)).toMatchObject({ vatRateBp: 0, prepStation: "plancha" });
  });
  it("masque les catégories vides ou archivées", () => {
    const c = demoCatalog();
    c.items.find((i) => i.id === "cheese")!.status = "archived";
    expect(visibleCategories(c).map((x) => x.id)).not.toContain("c-sup");
    expect(visibleCategories(demoCatalog()).map((x) => x.id)).toContain("c-burgers");
  });
});

describe("prix d'une commande", () => {
  const cat = demoCatalog();
  it("plat + modificateurs + suppléments, TVA par ligne", () => {
    const { lines, total } = priceCart(
      cat,
      [{ itemId: "burger", qty: 2, modifiers: [{ groupId: "g-retraits", optionId: "no-onion" }, { groupId: "g-retraits", optionId: "extra-sauce" }], supplements: [{ itemId: "cheese", qty: 2 }] }],
      ctx(),
    );
    // 2×1700 + sauce 2×100 + fromage 2×2×300
    expect(total).toBe(3400 + 200 + 1200);
    expect(lines.map((l) => [l.kind, l.name, l.lineTotal])).toEqual([
      ["item", "Hamburger", 3400],
      ["modifier", "Sans oignon", 0],
      ["modifier", "Sauce en plus", 200],
      ["supplement", "Fromage", 1200],
    ]);
    expect(lines[0]!.vatAmount).toBe(computeVat(3400, 1800, "TTC").vat);
    expect(lines.every((l) => l.parentId === null || l.parentId === lines[0]!.id)).toBe(true);
  });
  it("variante obligatoire quand l'article en a", () => {
    expect(code(() => priceCart(cat, [{ itemId: "fries", qty: 1 }], ctx()))).toBe("VARIANT_REQUIRED");
    expect(priceCart(cat, [{ itemId: "fries", qty: 1, variantId: "l" }], ctx()).total).toBe(800);
    expect(code(() => priceCart(cat, [{ itemId: "fries", qty: 1, variantId: "xl" }], ctx()))).toBe("VARIANT_UNKNOWN");
  });
  it("respecte min/max des groupes d'options et refuse les options inconnues", () => {
    const strict: Catalog = demoCatalog();
    strict.items.find((i) => i.id === "burger")!.modifierGroups![0]!.min = 1;
    expect(code(() => priceCart(strict, [{ itemId: "burger", qty: 1 }], ctx()))).toBe("MODIFIER_COUNT");
    expect(code(() => priceCart(cat, [{ itemId: "burger", qty: 1, modifiers: [{ groupId: "g-retraits", optionId: "zzz" }] }], ctx()))).toBe("MODIFIER_INVALID");
    expect(
      code(() => priceCart(cat, [{ itemId: "burger", qty: 1, modifiers: [{ groupId: "g-retraits", optionId: "no-onion" }, { groupId: "g-retraits", optionId: "no-onion" }] }], ctx())),
    ).toBe("MODIFIER_INVALID");
  });
  it("limite et contrôle les suppléments ; un supplément épuisé ne bloque pas le plat", () => {
    expect(code(() => priceCart(cat, [{ itemId: "burger", qty: 1, supplements: [{ itemId: "cheese", qty: 4 }] }], ctx()))).toBe("SUPPLEMENT_QUANTITY");
    expect(code(() => priceCart(cat, [{ itemId: "fries", qty: 1, variantId: "s", supplements: [{ itemId: "cheese", qty: 1 }] }], ctx()))).toBe("SUPPLEMENT_NOT_ALLOWED");
    expect(code(() => priceCart(cat, [{ itemId: "cheese", qty: 1 }], ctx()))).toBe("NOT_SELLABLE_ALONE");
    const out = demoCatalog();
    out.items.find((i) => i.id === "cheese")!.status = "out_of_stock";
    expect(code(() => priceCart(out, [{ itemId: "burger", qty: 1, supplements: [{ itemId: "cheese", qty: 1 }] }], ctx()))).toBe("SUPPLEMENT_UNAVAILABLE");
    expect(priceCart(out, [{ itemId: "burger", qty: 1 }], ctx()).total).toBe(1700); // le plat reste vendable
  });
  it("menu : prix réparti sur les composants (1 478 + 522 = 2 000), TVA par composant", () => {
    const { lines, total } = priceCart(cat, [{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "coca" }] }], ctx());
    expect(total).toBe(2000);
    const comps = lines.filter((l) => l.kind === "menu_component");
    expect(comps.map((c) => [c.name, c.allocatedShare])).toEqual([["Hamburger", 1478], ["Coca-Cola 33cl", 522]]);
    expect(comps.reduce((s, c) => s + (c.allocatedShare ?? 0), 0)).toBe(2000);
    expect(comps[0]!.vatAmount).toBe(computeVat(1478, 1800, "TTC").vat);
    expect(comps.reduce((s, c) => s + c.lineTotal, 0)).toBe(0); // pas de double comptage
    expect(lines[0]!.lineTotal).toBe(2000);
  });
  it("menu : choix obligatoire par composition, supplément de menu et fromage inclus gratuit", () => {
    expect(code(() => priceCart(cat, [{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }] }], ctx()))).toBe("MENU_CHOICE_INVALID");
    expect(code(() => priceCart(cat, [{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "fries" }, { slotId: "drink", itemId: "coca" }] }], ctx()))).toBe("MENU_CHOICE_INVALID");
    const withCheese = priceCart(cat, [{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "fanta" }], supplements: [{ itemId: "cheese", qty: 1 }] }], ctx());
    expect(withCheese.total).toBe(2000 + 300); // règle du menu : fromage payant
    const incl = demoCatalog();
    incl.items.find((i) => i.id === "menu-burger")!.allowedSupplements![0]!.includedInMenu = true;
    expect(priceCart(incl, [{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "fanta" }], supplements: [{ itemId: "cheese", qty: 1 }] }], ctx()).total).toBe(2000);
  });
  it("surcharge de choix ajoutée au prix du menu et répartie", () => {
    const c = demoCatalog();
    c.items.find((i) => i.id === "menu-burger")!.slots![1]!.options[1]!.surcharge = 150;
    const { total, lines } = priceCart(c, [{ itemId: "menu-burger", qty: 2, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "fanta" }] }], ctx());
    expect(total).toBe((2000 + 150) * 2);
    expect(lines.filter((l) => l.kind === "menu_component").reduce((s, l) => s + (l.allocatedShare ?? 0), 0)).toBe(4300);
  });
  it("TVA désactivée / prix HT / canal non autorisé / quantité invalide", () => {
    const off = priceCart(cat, [{ itemId: "burger", qty: 1 }], ctx({ vat: { ...demoVat, mode: "disabled" } }));
    expect(off.lines[0]).toMatchObject({ vatAmount: 0, vatRateBp: 0, lineTotal: 1700 });
    const ht = priceCart(cat, [{ itemId: "burger", qty: 1 }], ctx({ vat: { ...demoVat, priceMode: "HT" } }));
    expect(ht.total).toBe(1700 + 306); // 18 % ajoutés
    const noPhone = demoCatalog();
    noPhone.items.find((i) => i.id === "burger")!.channels = ["counter"];
    expect(code(() => priceCart(noPhone, [{ itemId: "burger", qty: 1 }], ctx({ channel: "phone" })))).toBe("CHANNEL_NOT_ALLOWED");
    expect(code(() => priceCart(cat, [{ itemId: "burger", qty: 0 }], ctx()))).toBe("INVALID_QUANTITY");
    expect(code(() => priceCart(cat, [{ itemId: "ghost", qty: 1 }], ctx()))).toBe("ITEM_UNKNOWN");
  });
  it("TVA obligatoire : refuse un article sans taux", () => {
    expect(code(() => priceCart(cat, [{ itemId: "burger", qty: 1 }], ctx({ vat: { ...demoVat, mode: "mandatory" } })))).toMatch(/sans taux/);
  });
  it("prix par canal et article masqué/archivé/en rupture", () => {
    const c = demoCatalog();
    c.items.find((i) => i.id === "coca")!.channelPrices = { delivery: 700 };
    expect(priceCart(c, [{ itemId: "coca", qty: 1 }], ctx({ channel: "delivery" })).total).toBe(700);
    expect(priceCart(c, [{ itemId: "coca", qty: 1 }], ctx()).total).toBe(600);
    c.items.find((i) => i.id === "coca")!.status = "out_of_stock";
    expect(code(() => priceCart(c, [{ itemId: "coca", qty: 1 }], ctx()))).toBe("ITEM_UNAVAILABLE");
  });
});

describe("consommation de stock d'une commande", () => {
  const cat = demoCatalog();
  const rc = { recipes: demoRecipes };
  const obj = (m: Map<string, number>) => Object.fromEntries([...m].sort());
  it("recette + modificateur « en plus » + supplément (par plat)", () => {
    const m = consumptionForCart(cat, [{ itemId: "burger", qty: 2, modifiers: [{ groupId: "g-retraits", optionId: "extra-sauce" }], supplements: [{ itemId: "cheese", qty: 2 }] }], rc);
    expect(obj(m)).toEqual({ bread: 2, "cheese-slice": 4, mayo: 80, onion: 20, patty: 286 }); // mayo : 2×20 (recette) + 2×20 (en plus)
  });
  it("« sans oignon » : consomme quand même la recette entière (un retrait ne change jamais le stock)", () => {
    const cart = [{ itemId: "burger", qty: 1, modifiers: [{ groupId: "g-retraits", optionId: "no-onion" }] }];
    expect(consumptionForCart(cat, cart, rc).get("onion")).toBe(10);
  });
  it("variante → sa propre recette ; produit revendu → stock direct", () => {
    const m = consumptionForCart(cat, [{ itemId: "fries", qty: 2, variantId: "l" }, { itemId: "coca", qty: 3 }], rc);
    expect(obj(m)).toEqual({ "cola-can": 3, fries: 500 });
  });
  it("menu : chaque composant déduit son propre stock", () => {
    const m = consumptionForCart(cat, [{ itemId: "menu-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "burger" }, { slotId: "drink", itemId: "fanta" }] }], rc);
    expect(obj(m)).toEqual({ bread: 1, "fanta-can": 1, mayo: 20, onion: 10, patty: 143 });
  });
});

describe("disponibilité", () => {
  const cat = demoCatalog();
  const base = { channel: "counter" as const, at: new Date("2026-03-10T12:00:00Z"), timeZone: "Africa/Dakar", recipes: demoRecipes };
  const stock = (o: Record<string, number>) => new Map(Object.entries(o));
  const full = stock({ bread: 50, patty: 5000, onion: 500, mayo: 5000, fries: 5000, "cola-can": 10, "fanta-can": 10, "cheese-slice": 20 });
  it("disponible avec stock suffisant", () => {
    expect(itemAvailability(cat, "burger", { ...base, onHand: full })).toEqual({ available: true, reasons: [] });
  });
  it("devient indisponible quand un ingrédient clé manque (pain à 0)", () => {
    const r = itemAvailability(cat, "burger", { ...base, onHand: new Map([...full, ["bread", 0]]) });
    expect(r).toEqual({ available: false, reasons: ["stock:bread"] });
    expect(itemAvailability(cat, "menu-burger", { ...base, onHand: new Map([...full, ["bread", 0]]) }).reasons).toEqual(["slot:main"]);
  });
  it("un ingrédient non clé (oignon) ne bloque pas ; un supplément épuisé est indépendant", () => {
    const noOnion = new Map([...full, ["onion", 0]]);
    expect(itemAvailability(cat, "burger", { ...base, onHand: noOnion }).available).toBe(true);
    const noCheese = new Map([...full, ["cheese-slice", 0]]);
    expect(itemAvailability(cat, "burger", { ...base, onHand: noCheese }).available).toBe(true);
    expect(itemAvailability(cat, "cheese", { ...base, onHand: noCheese }).available).toBe(false);
  });
  it("une boisson revendue dépend de son stock ; menu OK s'il reste un choix possible", () => {
    const noCoca = new Map([...full, ["cola-can", 0]]);
    expect(itemAvailability(cat, "coca", { ...base, onHand: noCoca }).available).toBe(false);
    expect(itemAvailability(cat, "menu-burger", { ...base, onHand: noCoca }).available).toBe(true); // Fanta reste
    const noDrinks = new Map([...full, ["cola-can", 0], ["fanta-can", 0]]);
    expect(itemAvailability(cat, "menu-burger", { ...base, onHand: noDrinks }).reasons).toEqual(["slot:drink"]);
  });
  it("rupture manuelle, archivage et canal", () => {
    const c = demoCatalog();
    c.items.find((i) => i.id === "fanta")!.status = "out_of_stock";
    expect(itemAvailability(c, "fanta", { ...base, onHand: full }).reasons).toEqual(["manual_out"]);
    expect(itemAvailability(c, "burger", { ...base, channel: "phone", onHand: full }).available).toBe(true);
  });
  it("plages horaires, y compris service de nuit", () => {
    const lunch = [{ days: [1, 2, 3, 4, 5], from: "11:00", to: "15:00" }];
    expect(withinWindows(lunch, new Date("2026-03-10T12:00:00Z"), "Africa/Dakar")).toBe(true); // mardi 12h
    expect(withinWindows(lunch, new Date("2026-03-10T16:00:00Z"), "Africa/Dakar")).toBe(false);
    expect(withinWindows(lunch, new Date("2026-03-08T12:00:00Z"), "Africa/Dakar")).toBe(false); // dimanche
    const night = [{ days: [5], from: "22:00", to: "03:00" }]; // vendredi soir
    expect(withinWindows(night, new Date("2026-03-14T01:00:00Z"), "Africa/Dakar")).toBe(true); // samedi 01h = nuit de vendredi
    expect(withinWindows(night, new Date("2026-03-13T23:00:00Z"), "Africa/Dakar")).toBe(true);
    expect(withinWindows(night, new Date("2026-03-14T04:00:00Z"), "Africa/Dakar")).toBe(false);
    const c = demoCatalog();
    c.items.find((i) => i.id === "burger")!.availability = lunch;
    expect(itemAvailability(c, "burger", { ...base, at: new Date("2026-03-10T20:00:00Z"), onHand: full }).reasons).toEqual(["schedule"]);
  });
});
