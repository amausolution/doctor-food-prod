import type { CatalogItem, Category, MenuSlot, ModifierGroup, Recipe, Variant } from "@fastfood/core";
import type { StockItem } from "@fastfood/db";

/**
 * Menu de démonstration « fast-food sénégalais » : les 20 produits des maquettes Dr. Food, complétés par ce qu'on trouve
 * couramment à Dakar (sandwichs, pizzas, dibi et grillades, pastels, jus locaux, café Touba, menus, suppléments).
 * Les PRIX SONT DES REPÈRES : à ajuster dans Gestion → Menu avant l'ouverture.
 */

// ───────────── stock : ingrédients et produits revendus ─────────────
const ing = (id: string, name: string, baseUnit: StockItem["baseUnit"], minQty?: number): StockItem => ({ id, name, kind: "ingredient", baseUnit, ...(minQty ? { minQty } : {}) });

export const MENU_STOCK: StockItem[] = [
  ing("bread", "Pain burger", "pc", 20),
  ing("baguette", "Baguette (sandwichs)", "pc", 30),
  ing("tortilla", "Pain chawarma / galette", "pc", 20),
  ing("patty", "Steak de bœuf haché", "g", 3000),
  ing("chicken", "Poulet (blanc, cuisses)", "g", 4000),
  ing("fried-chicken", "Poulet pané (pièces)", "pc", 20),
  ing("wings", "Ailes de poulet", "pc", 30),
  ing("nuggets", "Nuggets surgelés", "pc", 40),
  ing("mutton", "Mouton pour dibi", "g", 3000),
  ing("beef-skewer", "Brochette de bœuf (pièce)", "pc", 30),
  ing("chicken-skewer", "Brochette de poulet (pièce)", "pc", 30),
  ing("merguez", "Merguez (pièce)", "pc", 30),
  ing("tuna", "Thon en boîte", "g", 1500),
  ing("egg", "Œuf", "pc", 30),
  ing("potato", "Pommes de terre / frites", "g", 5000),
  ing("plantain", "Banane plantain (alloco)", "g", 2000),
  ing("salad", "Salade composée", "g", 1500),
  ing("onion", "Oignon", "g", 3000),
  ing("mayo", "Mayonnaise", "ml", 3000),
  ing("ketchup", "Ketchup", "ml", 2000),
  ing("mustard", "Moutarde", "ml", 1500),
  ing("sauce-mix", "Sauces (algérienne, samouraï, blanche)", "ml", 2000),
  ing("tomato", "Tomate fraîche", "g", 2000),
  ing("pickles", "Cornichons", "g", 1000),
  ing("ice", "Glaçons", "g"),
  ing("hot-sauce", "Sauce piquante", "ml", 1000),
  ing("cheese-slice", "Tranche de fromage", "pc", 20),
  ing("mozzarella", "Mozzarella", "g", 3000),
  ing("tomato-sauce", "Sauce tomate", "ml", 3000),
  ing("dough", "Pâte à pizza", "g", 4000),
  ing("chicken-ham", "Jambon de poulet", "g", 1500),
  ing("fataya", "Pâte à fataya (pièces)", "pc", 20),
  ing("pastel", "Pastel au poisson (pièce)", "pc", 40),
  ing("bissap", "Bissap (sirop)", "ml", 3000),
  ing("ginger", "Gingembre (jus)", "ml", 3000),
  ing("bouye", "Bouye / pain de singe (pulpe)", "ml", 2000),
  ing("tamarind", "Jus de tamarin", "ml", 2000),
  ing("orange", "Orange (pressée)", "pc", 30),
  ing("touba", "Café Touba (moulu)", "g", 500),
  ing("tea", "Thé vert / menthe", "g", 300),
  ing("thiakry", "Thiakry (portion préparée)", "pc", 10),
  ing("ice-cream", "Glace (boule)", "pc", 20),
  ing("fruit-salad", "Salade de fruits (portion)", "pc", 10),
  ing("beignet", "Beignets (pièce)", "pc", 40),
  { id: "soda-can", name: "Soda 33 cl", kind: "resold", baseUnit: "pc", minQty: 24, purchaseUnitName: "carton", purchaseUnitFactor: 24 },
  { id: "water", name: "Eau 50 cl", kind: "resold", baseUnit: "pc", minQty: 24, purchaseUnitName: "pack", purchaseUnitFactor: 12 },
];

/** Première réception de marchandises : quantité (unité de base) et coût total payé en FCFA. */
export const MENU_FIRST_RECEIPT: { itemId: string; qty: number; totalCost: number }[] = [
  { itemId: "bread", qty: 120, totalCost: 12000 },
  { itemId: "baguette", qty: 100, totalCost: 7500 },
  { itemId: "tortilla", qty: 100, totalCost: 10000 },
  { itemId: "patty", qty: 12000, totalCost: 42000 },
  { itemId: "chicken", qty: 20000, totalCost: 44000 },
  { itemId: "fried-chicken", qty: 80, totalCost: 24000 },
  { itemId: "wings", qty: 120, totalCost: 24000 },
  { itemId: "nuggets", qty: 160, totalCost: 16000 },
  { itemId: "mutton", qty: 15000, totalCost: 75000 },
  { itemId: "beef-skewer", qty: 80, totalCost: 24000 },
  { itemId: "chicken-skewer", qty: 80, totalCost: 20000 },
  { itemId: "merguez", qty: 80, totalCost: 16000 },
  { itemId: "tuna", qty: 4000, totalCost: 12000 },
  { itemId: "egg", qty: 120, totalCost: 14400 },
  { itemId: "potato", qty: 30000, totalCost: 21000 },
  { itemId: "plantain", qty: 10000, totalCost: 8000 },
  { itemId: "salad", qty: 6000, totalCost: 6000 },
  { itemId: "onion", qty: 8000, totalCost: 4000 },
  { itemId: "mayo", qty: 8000, totalCost: 6400 },
  { itemId: "ketchup", qty: 5000, totalCost: 4000 },
  { itemId: "mustard", qty: 3000, totalCost: 3000 },
  { itemId: "sauce-mix", qty: 5000, totalCost: 6000 },
  { itemId: "tomato", qty: 5000, totalCost: 4000 },
  { itemId: "pickles", qty: 2000, totalCost: 3000 },
  { itemId: "hot-sauce", qty: 2000, totalCost: 2000 },
  { itemId: "cheese-slice", qty: 120, totalCost: 8400 },
  { itemId: "mozzarella", qty: 8000, totalCost: 32000 },
  { itemId: "tomato-sauce", qty: 8000, totalCost: 8000 },
  { itemId: "dough", qty: 12000, totalCost: 9600 },
  { itemId: "chicken-ham", qty: 3000, totalCost: 12000 },
  { itemId: "fataya", qty: 160, totalCost: 16000 },
  { itemId: "pastel", qty: 160, totalCost: 16000 },
  { itemId: "bissap", qty: 20000, totalCost: 10000 },
  { itemId: "ginger", qty: 20000, totalCost: 10000 },
  { itemId: "bouye", qty: 10000, totalCost: 12000 },
  { itemId: "tamarind", qty: 10000, totalCost: 8000 },
  { itemId: "orange", qty: 80, totalCost: 8000 },
  { itemId: "touba", qty: 1500, totalCost: 6000 },
  { itemId: "tea", qty: 800, totalCost: 3200 },
  { itemId: "thiakry", qty: 40, totalCost: 16000 },
  { itemId: "ice-cream", qty: 120, totalCost: 18000 },
  { itemId: "fruit-salad", qty: 30, totalCost: 15000 },
  { itemId: "beignet", qty: 120, totalCost: 6000 },
  { itemId: "soda-can", qty: 96, totalCost: 28800 },
  { itemId: "water", qty: 96, totalCost: 14400 },
];

// ───────────── catalogue ─────────────
type Line = [stockItemId: string, qty: number, critical?: boolean];
const CH = ["counter", "phone", "delivery"] as const;

const CATS: { key: string; name: string; family: CatalogItem["family"]; station: string }[] = [
  { key: "burgers", name: "Burgers", family: "food", station: "grill" },
  { key: "sandwichs", name: "Sandwichs", family: "food", station: "assemblage" },
  { key: "chawarma", name: "Chawarma & Fataya", family: "food", station: "grill" },
  { key: "pizzas", name: "Pizzas", family: "food", station: "four" },
  { key: "poulet", name: "Poulet", family: "food", station: "grill" },
  { key: "grillades", name: "Dibi & grillades", family: "food", station: "grill" },
  { key: "accomp", name: "Accompagnements", family: "side", station: "friture" },
  { key: "boissons", name: "Boissons", family: "drink", station: "boissons" },
  { key: "desserts", name: "Desserts", family: "dessert", station: "dessert" },
  { key: "menus", name: "Menus", family: "menu", station: "" },
];

/**
 * Ingrédients « de garniture » : ce que le client peut retirer (« sans salade ») ou demander en plus (« avec moutarde »).
 * `stock` : consommation par portion (le retrait n'économise le stock que si le réglage « retrait = moins de stock » est actif).
 */
const GARNISH: Record<string, { label: string; stock?: [string, number] }> = {
  oignon: { label: "oignon", stock: ["onion", 10] },
  salade: { label: "salade", stock: ["salad", 20] },
  tomate: { label: "tomate", stock: ["tomato", 30] },
  cornichon: { label: "cornichons", stock: ["pickles", 10] },
  mayo: { label: "mayonnaise", stock: ["mayo", 15] },
  ketchup: { label: "ketchup", stock: ["ketchup", 10] },
  moutarde: { label: "moutarde", stock: ["mustard", 5] },
  piment: { label: "piment", stock: ["hot-sauce", 5] },
  fromage: { label: "fromage", stock: ["cheese-slice", 1] },
  algerienne: { label: "sauce algérienne", stock: ["sauce-mix", 15] },
  samourai: { label: "sauce samouraï", stock: ["sauce-mix", 15] },
  blanche: { label: "sauce blanche", stock: ["sauce-mix", 15] },
  glacons: { label: "glaçons", stock: ["ice", 60] },
  sucre: { label: "sucre" },
};
const SAUCE_EXTRAS = ["ketchup", "moutarde", "algerienne", "samourai", "blanche", "piment"];

interface Prep {
  id: string;
  name: string;
  price: number;
  cat: string;
  /** Composants de base (non retirables) : [ingrédient en stock, quantité, libellé affiché, ingrédient clé ?]. */
  core: [stock: string, qty: number, label: string, critical?: boolean][];
  /** Garniture comprise : le client peut dire « sans … ». */
  garnish?: string[];
  /** Extras possibles : « avec … » (gratuits ou payants selon GARNISH/prix). */
  extras?: string[];
  supp?: string[];
}

/** Produits préparés avec leur composition détaillée. Les 20 premiers noms sont ceux des maquettes. */
const PREPARED: Prep[] = [
  // Burgers
  { id: "bc", name: "Burger classique", price: 2500, cat: "burgers", core: [["bread", 1, "pain burger", true], ["patty", 100, "steak de bœuf 100 g", true]], garnish: ["oignon", "salade", "tomate", "cornichon", "mayo", "ketchup"], extras: ["moutarde", "piment", "algerienne"], supp: ["s-fromage", "s-oeuf", "s-viande", "s-piquante"] },
  { id: "cb", name: "Cheeseburger", price: 3000, cat: "burgers", core: [["bread", 1, "pain burger", true], ["patty", 100, "steak de bœuf 100 g", true]], garnish: ["fromage", "oignon", "salade", "tomate", "cornichon", "mayo", "ketchup"], extras: ["moutarde", "piment", "algerienne"], supp: ["s-fromage", "s-oeuf", "s-viande", "s-piquante"] },
  { id: "db", name: "Double bœuf", price: 4500, cat: "burgers", core: [["bread", 1, "pain burger", true], ["patty", 200, "2 steaks de bœuf", true], ["cheese-slice", 2, "2 tranches de fromage"]], garnish: ["oignon", "cornichon", "mayo", "ketchup"], extras: ["moutarde", "piment", "algerienne"], supp: ["s-fromage", "s-oeuf", "s-piquante"] },
  { id: "bp", name: "Burger poulet croustillant", price: 3000, cat: "burgers", core: [["bread", 1, "pain burger", true], ["fried-chicken", 1, "poulet pané croustillant", true]], garnish: ["salade", "tomate", "mayo"], extras: ["ketchup", "piment", "algerienne", "samourai"], supp: ["s-fromage", "s-oeuf", "s-piquante"] },
  // Sandwichs (baguette)
  { id: "sw-dibi", name: "Sandwich dibi", price: 2000, cat: "sandwichs", core: [["baguette", 1, "baguette", true], ["mutton", 120, "dibi (mouton grillé)", true]], garnish: ["oignon", "moutarde", "piment"], extras: ["mayo", "ketchup", "tomate"], supp: ["s-oeuf", "s-piquante"] },
  { id: "sw-yassa", name: "Sandwich poulet yassa", price: 2000, cat: "sandwichs", core: [["baguette", 1, "baguette", true], ["chicken", 100, "poulet mariné", true], ["onion", 40, "oignons yassa"]], garnish: ["piment", "moutarde"], extras: ["mayo", "salade", "cornichon"], supp: ["s-fromage", "s-piquante"] },
  { id: "sw-thon", name: "Sandwich thon mayonnaise", price: 1500, cat: "sandwichs", core: [["baguette", 1, "baguette", true], ["tuna", 60, "thon", true]], garnish: ["mayo", "salade", "tomate", "oignon", "cornichon"], extras: ["piment", "moutarde", "ketchup"], supp: ["s-oeuf"] },
  { id: "sw-merguez", name: "Sandwich merguez", price: 1500, cat: "sandwichs", core: [["baguette", 1, "baguette", true], ["merguez", 2, "2 merguez", true]], garnish: ["oignon", "moutarde", "piment"], extras: ["mayo", "ketchup", "algerienne"], supp: ["s-fromage", "s-piquante"] },
  { id: "sw-omelette", name: "Sandwich omelette", price: 1000, cat: "sandwichs", core: [["baguette", 1, "baguette", true], ["egg", 2, "omelette (2 œufs)", true]], garnish: ["oignon", "tomate", "mayo", "piment"], extras: ["ketchup", "moutarde"], supp: ["s-fromage", "s-piquante"] },
  // Chawarma, fataya, pastels, tacos
  { id: "cp", name: "Chawarma poulet", price: 2000, cat: "chawarma", core: [["tortilla", 1, "pain chawarma", true], ["chicken", 100, "poulet effiloché", true]], garnish: ["salade", "tomate", "oignon", "cornichon", "blanche", "piment"], extras: ["ketchup", "moutarde", "algerienne"], supp: ["s-fromage", "s-piquante"] },
  { id: "cv", name: "Chawarma viande", price: 2500, cat: "chawarma", core: [["tortilla", 1, "pain chawarma", true], ["patty", 100, "viande de bœuf", true]], garnish: ["salade", "tomate", "oignon", "cornichon", "blanche", "piment"], extras: ["ketchup", "moutarde", "algerienne"], supp: ["s-fromage", "s-piquante"] },
  { id: "fa", name: "Fataya (x4)", price: 1000, cat: "chawarma", core: [["fataya", 4, "4 fataya (viande ou poisson)", true]], extras: ["piment", "ketchup"] },
  { id: "pa", name: "Pastels poisson (x4)", price: 1000, cat: "chawarma", core: [["pastel", 4, "4 pastels au poisson", true]], extras: ["piment", "ketchup"] },
  { id: "tm", name: "Tacos mixte", price: 3500, cat: "chawarma", core: [["tortilla", 1, "galette", true], ["chicken", 60, "poulet"], ["patty", 60, "viande de bœuf"], ["potato", 60, "frites dedans"]], garnish: ["fromage", "oignon", "mayo", "piment"], extras: ["ketchup", "moutarde", "algerienne", "samourai"], supp: ["s-fromage", "s-piquante"] },
  { id: "tp", name: "Tacos poulet", price: 3000, cat: "chawarma", core: [["tortilla", 1, "galette", true], ["chicken", 120, "poulet", true], ["potato", 60, "frites dedans"]], garnish: ["fromage", "oignon", "mayo", "piment"], extras: ["ketchup", "moutarde", "algerienne", "samourai"], supp: ["s-fromage", "s-piquante"] },
  // Poulet
  { id: "pb", name: "Poulet braisé ¼", price: 2500, cat: "poulet", core: [["chicken", 300, "¼ de poulet braisé", true]], garnish: ["oignon", "moutarde", "piment"], extras: ["mayo", "ketchup"] },
  { id: "ai", name: "Ailes de poulet (x6)", price: 3000, cat: "poulet", core: [["wings", 6, "6 ailes de poulet", true]], extras: SAUCE_EXTRAS },
  { id: "nu", name: "Nuggets (x8)", price: 2500, cat: "poulet", core: [["nuggets", 8, "8 nuggets", true]], extras: SAUCE_EXTRAS },
  { id: "pf", name: "Poulet frit croustillant (2 pièces)", price: 2500, cat: "poulet", core: [["fried-chicken", 2, "2 pièces de poulet pané", true]], extras: SAUCE_EXTRAS },
  // Dibi & grillades
  { id: "di250", name: "Dibi 250 g", price: 3000, cat: "grillades", core: [["mutton", 250, "dibi de mouton 250 g", true]], garnish: ["oignon", "moutarde", "piment"], extras: ["mayo"], supp: ["s-piquante"] },
  { id: "di500", name: "Dibi 500 g", price: 5500, cat: "grillades", core: [["mutton", 500, "dibi de mouton 500 g", true]], garnish: ["oignon", "moutarde", "piment"], extras: ["mayo"], supp: ["s-piquante"] },
  { id: "bq-b", name: "Brochettes de bœuf (x3)", price: 2000, cat: "grillades", core: [["beef-skewer", 3, "3 brochettes de bœuf", true]], garnish: ["oignon", "moutarde", "piment"], supp: ["s-piquante"] },
  { id: "bq-p", name: "Brochettes de poulet (x3)", price: 2000, cat: "grillades", core: [["chicken-skewer", 3, "3 brochettes de poulet", true]], garnish: ["oignon", "moutarde", "piment"], supp: ["s-piquante"] },
  { id: "mg", name: "Merguez grillées (x2)", price: 1500, cat: "grillades", core: [["merguez", 2, "2 merguez", true]], garnish: ["oignon", "moutarde", "piment"], supp: ["s-piquante"] },
  // Accompagnements
  { id: "fr", name: "Frites", price: 1000, cat: "accomp", core: [["potato", 200, "pommes de terre frites", true]], extras: ["ketchup", "mayo", "piment"] },
  { id: "al", name: "Alloco", price: 1000, cat: "accomp", core: [["plantain", 150, "banane plantain frite", true]], garnish: ["oignon", "piment"], extras: ["ketchup"] },
  { id: "sa", name: "Salade", price: 1500, cat: "accomp", core: [["salad", 100, "salade verte", true]], garnish: ["tomate", "oignon", "cornichon"], extras: ["mayo", "moutarde"] },
  // Boissons préparées
  { id: "bi", name: "Bissap", price: 500, cat: "boissons", core: [["bissap", 330, "hibiscus (bissap) 33 cl"]], garnish: ["glacons", "sucre"] },
  { id: "gi", name: "Gingembre", price: 500, cat: "boissons", core: [["ginger", 330, "jus de gingembre 33 cl"]], garnish: ["glacons", "sucre"] },
  { id: "bo", name: "Bouye (pain de singe)", price: 600, cat: "boissons", core: [["bouye", 330, "bouye (baobab) 33 cl"]], garnish: ["glacons", "sucre"] },
  { id: "ta", name: "Jus de tamarin", price: 500, cat: "boissons", core: [["tamarind", 330, "tamarin 33 cl"]], garnish: ["glacons", "sucre"] },
  { id: "or", name: "Jus d'orange pressé", price: 800, cat: "boissons", core: [["orange", 2, "2 oranges pressées", true]], garnish: ["glacons"] },
  { id: "ct", name: "Café Touba", price: 300, cat: "boissons", core: [["touba", 8, "café Touba (clou de girofle, poivre de Guinée)"]], garnish: ["sucre"] },
  { id: "te", name: "Thé à la menthe", price: 300, cat: "boissons", core: [["tea", 4, "thé vert, menthe"]], garnish: ["sucre"] },
  // Desserts
  { id: "th", name: "Thiakry", price: 1000, cat: "desserts", core: [["thiakry", 1, "thiakry (couscous de mil, lait caillé, sucre)", true]] },
  { id: "gl", name: "Glace 2 boules", price: 1500, cat: "desserts", core: [["ice-cream", 2, "2 boules de glace", true]] },
  { id: "sf", name: "Salade de fruits", price: 1200, cat: "desserts", core: [["fruit-salad", 1, "salade de fruits frais", true]] },
  { id: "bg", name: "Beignets (x4)", price: 500, cat: "desserts", core: [["beignet", 4, "4 beignets", true]] },
];

/** Produits revendus tels quels (stock direct). */
const RESOLD: { id: string; name: string; price: number; cat: string; stock: string }[] = [
  { id: "so", name: "Soda 33 cl", price: 700, cat: "boissons", stock: "soda-can" },
  { id: "ea", name: "Eau 50 cl", price: 300, cat: "boissons", stock: "water" },
];

/** Pizzas à deux tailles (prix par taille, recette par taille). */
const PIZZAS: { id: string; name: string; m: number; g: number; topping: Line[] }[] = [
  { id: "pz-marg", name: "Pizza Margherita", m: 3000, g: 5000, topping: [["mozzarella", 120]] },
  { id: "pz-reine", name: "Pizza Reine", m: 4000, g: 6000, topping: [["mozzarella", 120], ["chicken-ham", 60]] },
  { id: "pz-poulet", name: "Pizza poulet", m: 4500, g: 6500, topping: [["mozzarella", 120], ["chicken", 80]] },
  { id: "pz-4f", name: "Pizza 4 fromages", m: 5000, g: 7000, topping: [["mozzarella", 200], ["cheese-slice", 2]] },
];

/** Suppléments (articles à part entière, avec leur stock). */
const SUPPS: { id: string; name: string; price: number; lines: [string, number][] }[] = [
  { id: "s-fromage", name: "Supplément fromage", price: 300, lines: [["cheese-slice", 1]] },
  { id: "s-oeuf", name: "Supplément œuf", price: 200, lines: [["egg", 1]] },
  { id: "s-viande", name: "Supplément viande (steak)", price: 1500, lines: [["patty", 100]] },
  { id: "s-piquante", name: "Sauce piquante", price: 100, lines: [["hot-sauce", 10]] },
];

/** Groupe « Sans … » : un choix par ingrédient de garniture retirable. */
const retraits = (garnish: string[]): ModifierGroup => ({
  id: "g-retraits",
  name: "Sans…",
  min: 0,
  max: garnish.length,
  options: garnish.map((k) => {
    const g = GARNISH[k]!;
    return { id: `no-${k}`, name: g.label, kind: "remove" as const, priceDelta: 0, ...(g.stock ? { stock: [{ stockItemId: g.stock[0], qty: g.stock[1] }] } : {}) };
  }),
});
/** Groupe « Avec … » : sauces et extras gratuits demandés par le client. */
const extras = (list: string[]): ModifierGroup => ({
  id: "g-extras",
  name: "Avec…",
  min: 0,
  max: list.length,
  options: list.map((k) => {
    const g = GARNISH[k]!;
    return { id: `with-${k}`, name: g.label, kind: "add" as const, priceDelta: 0, ...(g.stock ? { stock: [{ stockItemId: g.stock[0], qty: g.stock[1] }] } : {}) };
  }),
});

const opt = (id: string, name: string, items: [string, number][]): MenuSlot => ({ id, name, options: items.map(([itemId, surcharge]) => ({ itemId, surcharge })) });
const DRINKS: [string, number][] = [["so", 0], ["bi", 0], ["gi", 0], ["bo", 0], ["ea", 0]];

/** Menus (combos) : un choix par emplacement, prix inférieur à la somme des éléments. */
const MENUS: { id: string; name: string; price: number; slots: MenuSlot[] }[] = [
  { id: "m-burger", name: "Menu Burger", price: 3500, slots: [opt("main", "Burger", [["bc", 0], ["cb", 500], ["bp", 500]]), opt("side", "Accompagnement", [["fr", 0], ["al", 0]]), opt("drink", "Boisson", DRINKS)] },
  { id: "m-chawarma", name: "Menu Chawarma", price: 3000, slots: [opt("main", "Chawarma", [["cp", 0], ["cv", 500]]), opt("side", "Accompagnement", [["fr", 0], ["al", 0]]), opt("drink", "Boisson", DRINKS)] },
  { id: "m-poulet", name: "Menu Poulet braisé", price: 4000, slots: [opt("main", "Plat", [["pb", 0]]), opt("side", "Accompagnement", [["fr", 0], ["al", 0], ["sa", 0]]), opt("drink", "Boisson", DRINKS)] },
  { id: "m-dibi", name: "Menu Dibi", price: 4000, slots: [opt("main", "Plat", [["di250", 0]]), opt("side", "Accompagnement", [["fr", 0], ["al", 0]]), opt("drink", "Boisson", DRINKS)] },
  { id: "m-enfant", name: "Menu enfant", price: 2500, slots: [opt("main", "Plat", [["nu", 0], ["bc", 0]]), opt("side", "Accompagnement", [["fr", 0]]), opt("drink", "Boisson", [["so", 0], ["ea", 0], ["bi", 0]])] },
];

export function menuCatalog(): { categories: Category[]; items: CatalogItem[]; recipes: Recipe[] } {
  const categories: Category[] = [
    ...CATS.map((c, i) => ({ id: `c-${c.key}`, name: c.name, parentId: null, sort: i + 1 })),
    { id: "c-supp", name: "Suppléments", parentId: null, sort: CATS.length + 1 },
  ];
  const cat = (key: string) => CATS.find((c) => c.key === key)!;
  const recipes: Recipe[] = [];
  const base = (id: string, name: string, price: number, catKey: string) => ({
    id,
    name,
    price,
    categoryId: `c-${catKey}`,
    family: cat(catKey).family,
    channels: [...CH],
    status: "active" as const,
    ...(cat(catKey).station ? { prepStation: cat(catKey).station } : {}),
  });
  const toLines = (lines: readonly Line[]) => lines.map(([stockItemId, qty, critical]) => ({ stockItemId, qty, ...(critical ? { critical: true as const } : {}) }));

  const supplements: CatalogItem[] = SUPPS.map((s) => ({
    id: s.id,
    name: s.name,
    type: "supplement",
    family: "supplement",
    categoryId: "c-supp",
    price: s.price,
    channels: [...CH],
    status: "active",
    stockItemId: s.lines[0]![0],
  }));

  const prepared: CatalogItem[] = PREPARED.map((p) => {
    // Le piment n'est jamais mis d'office : il se demande (« Avec piment »). Le reste de la garniture est mis, et se retire (« Sans … »).
    const garnish = (p.garnish ?? []).filter((k) => k !== "piment");
    const extraKeys = [...new Set([...(p.extras ?? []), ...((p.garnish ?? []).includes("piment") ? ["piment"] : [])])];
    const lines: Line[] = [...p.core.map(([id, q, , c]): Line => (c ? [id, q, true] : [id, q])), ...garnish.flatMap((k): Line[] => (GARNISH[k]?.stock ? [[GARNISH[k]!.stock![0], GARNISH[k]!.stock![1]]] : []))];
    recipes.push({ id: `r-${p.id}`, lines: toLines(lines) });
    const groups = [...(garnish.length ? [retraits(garnish)] : []), ...(extraKeys.length ? [extras(extraKeys)] : [])];
    return {
      ...base(p.id, p.name, p.price, p.cat),
      type: "prepared" as const,
      recipeId: `r-${p.id}`,
      composition: [...p.core.map(([, , label]) => label), ...garnish.map((k) => GARNISH[k]!.label)],
      ...(groups.length ? { modifierGroups: groups } : {}),
      ...(p.supp?.length ? { allowedSupplements: p.supp.map((itemId) => ({ itemId, maxQty: itemId === "s-fromage" ? 3 : 2 })) } : {}),
    };
  });

  const resold: CatalogItem[] = RESOLD.map((r) => ({ ...base(r.id, r.name, r.price, r.cat), type: "resold" as const, stockItemId: r.stock }));

  const pizzas: CatalogItem[] = PIZZAS.map((z) => {
    const variants: Variant[] = (
      [
        ["m", "Moyenne", z.m, 1],
        ["g", "Grande", z.g, 1.6],
      ] as const
    ).map(([vid, vname, price, k]) => {
      const lines: Line[] = [["dough", Math.round(220 * k), true], ["tomato-sauce", Math.round(60 * k)], ...z.topping.map(([id, q, c]): Line => [id, Math.round(q * k), c ?? true])];
      recipes.push({ id: `r-${z.id}-${vid}`, lines: toLines(lines) });
      return { id: vid, name: vname, price, recipeId: `r-${z.id}-${vid}` };
    });
    const label = (id: string) => (MENU_STOCK.find((i) => i.id === id)?.name ?? id).toLowerCase();
    return { ...base(z.id, z.name, z.m, "pizzas"), type: "prepared" as const, composition: ["pâte à pizza", "sauce tomate", ...z.topping.map(([id]) => label(id))], variants, allowedSupplements: [{ itemId: "s-fromage", maxQty: 3 }, { itemId: "s-piquante", maxQty: 2 }] };
  });

  const menus: CatalogItem[] = MENUS.map((m) => ({ ...base(m.id, m.name, m.price, "menus"), type: "menu" as const, family: "menu" as const, composition: m.slots.map((sl) => `${sl.name} au choix`), slots: m.slots, allowedSupplements: [{ itemId: "s-fromage", maxQty: 2 }, { itemId: "s-piquante", maxQty: 2 }] }));

  // Ordre d'enregistrement : les menus référencent les articles, les articles référencent les suppléments.
  return { categories, items: [...supplements, ...prepared, ...resold, ...pizzas, ...menus], recipes };
}
