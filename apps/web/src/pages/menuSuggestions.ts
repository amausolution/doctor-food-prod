import type { CatalogItem, ItemType, ModifierGroup } from "@fastfood/core";

/** Suggestions pour l'éditeur d'articles : tailles, groupes d'options et suppléments adaptés au type d'article (plat, boisson…). */
export const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

export interface SizePreset {
  name: string;
  /** Écart de prix proposé par rapport au prix de base (FCFA). */
  delta: number;
}
export interface GroupPreset {
  key: string;
  label: string;
  group: Omit<ModifierGroup, "id">;
}
export interface SupplementPreset {
  name: string;
  price: number;
}
export type Kind = "drink" | "dish" | "side" | "other";

const DRINK_WORDS = /\b(coca|fanta|sprite|pepsi|jus|eau|bissap|gingembre|bouye|the|cafe|soda|biere|boisson|limonade|sirop|lait|yaourt|smoothie|energy|red bull|malta|orangina|schweppes)\b/;
const DISH_WORDS = /\b(burger|hamburger|cheeseburger|sandwich|tacos|chawarma|shawarma|poulet|steak|viande|brochette|pizza|panini|hot ?dog|wrap|grill|dibi|kebab|menu)\b/;
const SIDE_WORDS = /\b(frite|frites|potatoes|nuggets|beignet|salade|riz|attieke|alloco|accompagnement)\b/;

/** Devine ce qu'est l'article d'après son nom, sa catégorie et sa famille. */
export function guessKind(o: { name: string; categoryName?: string; family?: CatalogItem["family"]; type?: ItemType }): Kind {
  const n = norm(`${o.name} ${o.categoryName ?? ""}`);
  if (o.family === "drink" || o.type === "resold" || DRINK_WORDS.test(n)) return "drink";
  if (o.family === "side" || SIDE_WORDS.test(n)) return "side";
  if (DISH_WORDS.test(n) || o.family === "food") return "dish";
  return "other";
}

export const SIZES: Record<Kind, SizePreset[]> = {
  drink: [
    { name: "33 cl", delta: 0 },
    { name: "50 cl", delta: 200 },
    { name: "1 L", delta: 500 },
    { name: "1,5 L", delta: 700 },
  ],
  dish: [
    { name: "Simple", delta: 0 },
    { name: "Double", delta: 1000 },
  ],
  side: [
    { name: "Petite", delta: 0 },
    { name: "Moyenne", delta: 300 },
    { name: "Grande", delta: 600 },
  ],
  other: [
    { name: "Petite", delta: 0 },
    { name: "Grande", delta: 500 },
  ],
};

const REMOVE = (name: string) => ({ name, kind: "remove" as const, priceDelta: 0 });
const ADD = (name: string, priceDelta = 0) => ({ name, kind: "add" as const, priceDelta });

export const GROUPS: Record<Kind, GroupPreset[]> = {
  dish: [
    { key: "retraits", label: "À enlever (sans oignon, sans sauce…)", group: { name: "À enlever", min: 0, max: 3, options: [REMOVE("oignon"), REMOVE("salade"), REMOVE("tomate"), REMOVE("cornichon"), REMOVE("sauce")].map((o, i) => ({ ...o, id: `o${i}` })) } },
    { key: "cuisson", label: "Cuisson (saignant, à point, bien cuit)", group: { name: "Cuisson", min: 1, max: 1, options: [ADD("saignant"), ADD("à point"), ADD("bien cuit")].map((o, i) => ({ ...o, id: `o${i}` })) } },
    { key: "sauces", label: "Sauces (mayonnaise, ketchup, piquante)", group: { name: "Sauces", min: 0, max: 2, options: [ADD("mayonnaise"), ADD("ketchup"), ADD("moutarde"), ADD("sauce piquante", 100)].map((o, i) => ({ ...o, id: `o${i}` })) } },
  ],
  side: [
    { key: "sauces", label: "Sauces (mayonnaise, ketchup, piquante)", group: { name: "Sauces", min: 0, max: 2, options: [ADD("mayonnaise"), ADD("ketchup"), ADD("sauce piquante", 100)].map((o, i) => ({ ...o, id: `o${i}` })) } },
    { key: "sel", label: "Assaisonnement (sans sel)", group: { name: "Assaisonnement", min: 0, max: 1, options: [REMOVE("sel")].map((o, i) => ({ ...o, id: `o${i}` })) } },
  ],
  drink: [
    { key: "glacons", label: "Glaçons (avec / sans)", group: { name: "Glaçons", min: 0, max: 1, options: [REMOVE("sans glaçons"), ADD("beaucoup de glaçons")].map((o, i) => ({ ...o, id: `o${i}` })) } },
    { key: "sucre", label: "Sucre (sans sucre)", group: { name: "Sucre", min: 0, max: 1, options: [REMOVE("sans sucre"), ADD("peu de sucre")].map((o, i) => ({ ...o, id: `o${i}` })) } },
  ],
  other: [{ key: "retraits", label: "À enlever (sans…)", group: { name: "À enlever", min: 0, max: 2, options: [REMOVE("oignon"), REMOVE("sauce")].map((o, i) => ({ ...o, id: `o${i}` })) } }],
};

export const SUPPLEMENTS: SupplementPreset[] = [
  { name: "Sauce piquante", price: 100 },
  { name: "Supplément fromage", price: 300 },
  { name: "Supplément viande (steak)", price: 1500 },
  { name: "Supplément œuf", price: 200 },
  { name: "Supplément bacon", price: 400 },
  { name: "Supplément oignons caramélisés", price: 150 },
  { name: "Supplément frites", price: 500 },
];
