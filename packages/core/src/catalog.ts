import type { Recipe } from "./recipe.js";
import type { VatMode } from "./vat.js";

/** Catalogue de vente (voir specs/05a-menu-base.md). Les packs sont en Phase 2 (05b). */
export type ItemType = "prepared" | "resold" | "menu" | "supplement" | "service";
export type Family = "food" | "drink" | "dessert" | "side" | "menu" | "supplement" | "service";
export type Channel = "counter" | "phone" | "delivery";
export type ItemStatus = "active" | "hidden" | "out_of_stock" | "archived";

export interface Category {
  id: string;
  name: string;
  parentId: string | null;
  sort: number;
  archived?: boolean;
  /** Réglages hérités par les articles (TVA, poste de préparation), avec dérogation possible. */
  defaults?: { vatRateBp?: number | null; prepStation?: string };
}
export interface ModifierOption {
  id: string;
  name: string;
  kind: "add" | "remove";
  priceDelta: number;
  /** « add » : stock consommé en plus. « remove » : sans effet sur le stock (la recette est consommée en entier). */
  stock?: { stockItemId: string; qty: number }[];
}
export interface ModifierGroup {
  id: string;
  name: string;
  min: number;
  max: number;
  options: ModifierOption[];
}
export interface Variant {
  id: string;
  name: string;
  price: number;
  recipeId?: string;
  stockItemId?: string;
}
export interface SupplementRule {
  itemId: string;
  maxQty: number;
  includedInMenu?: boolean;
  /** Prix différent selon la variante/taille du plat. */
  priceByVariant?: Record<string, number>;
}
export interface MenuSlot {
  id: string;
  name: string;
  options: { itemId: string; surcharge: number }[];
}
export interface TimeWindow {
  /** 0 = dimanche … 6 = samedi */
  days: number[];
  from: string;
  to: string;
}
export interface CatalogItem {
  id: string;
  name: string;
  type: ItemType;
  family: Family;
  categoryId: string;
  /** Prix de base en FCFA entiers (TVA incluse ou non selon la configuration). */
  price: number;
  channelPrices?: Partial<Record<Channel, number>>;
  channels: Channel[];
  status: ItemStatus;
  /** Supprimé par le gérant : archivé et retiré de tous les écrans (les tickets déjà vendus gardent son nom). */
  deleted?: boolean;
  vat?: { rateBp?: number | null; exempt?: boolean };
  prepStation?: string;
  tags?: string[];
  allergens?: string[];
  shortCode?: string;
  barcode?: string;
  /** Composition affichée au caissier et au client (« pain, steak, oignon, salade… »). Les retraits possibles sont les options « Sans… ». */
  composition?: string[];
  recipeId?: string;
  stockItemId?: string;
  variants?: Variant[];
  modifierGroups?: ModifierGroup[];
  allowedSupplements?: SupplementRule[];
  slots?: MenuSlot[];
  availability?: TimeWindow[];
  /** Si vrai : bloque la vente quand le stock théorique est insuffisant (sinon simple avertissement). */
  blockWhenOut?: boolean;
}
export interface Catalog {
  version: number;
  categories: Category[];
  items: CatalogItem[];
}

export interface CatalogIndex {
  categories: Map<string, Category>;
  items: Map<string, CatalogItem>;
}
export function indexCatalog(c: Catalog): CatalogIndex {
  return { categories: new Map(c.categories.map((x) => [x.id, x])), items: new Map(c.items.map((x) => [x.id, x])) };
}

/** TVA et poste de préparation d'un article : valeur propre, sinon héritée de la catégorie (et de ses parents). */
export function resolveDefaults(item: CatalogItem, idx: CatalogIndex): { vatRateBp: number | null; exempt: boolean; prepStation: string | undefined } {
  let vatRateBp: number | null = item.vat?.rateBp ?? null;
  let prep: string | undefined = item.prepStation;
  let cat = idx.categories.get(item.categoryId);
  for (let depth = 0; cat && depth < 5; depth++) {
    if (vatRateBp === null && cat.defaults?.vatRateBp != null) vatRateBp = cat.defaults.vatRateBp;
    if (prep === undefined && cat.defaults?.prepStation !== undefined) prep = cat.defaults.prepStation;
    cat = cat.parentId ? idx.categories.get(cat.parentId) : undefined;
  }
  return { vatRateBp, exempt: item.vat?.exempt === true, prepStation: prep };
}

export interface CatalogIssue {
  severity: "error" | "warning";
  itemId?: string;
  message: string;
}

const isMoney = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function validateCatalog(c: Catalog, opts: { vatMode?: VatMode; recipes?: ReadonlyMap<string, Recipe> } = {}): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const err = (message: string, itemId?: string) => issues.push({ severity: "error", message, ...(itemId ? { itemId } : {}) });
  const warn = (message: string, itemId?: string) => issues.push({ severity: "warning", message, ...(itemId ? { itemId } : {}) });
  const idx = indexCatalog(c);

  const seenCat = new Set<string>();
  for (const cat of c.categories) {
    if (seenCat.has(cat.id)) err(`Catégorie en double : ${cat.id}`);
    seenCat.add(cat.id);
    let depth = 1;
    let cur: Category | undefined = cat;
    const path = new Set<string>([cat.id]);
    while (cur?.parentId) {
      const parent: Category | undefined = idx.categories.get(cur.parentId);
      if (!parent) {
        err(`Catégorie parente introuvable pour ${cat.id}`);
        break;
      }
      if (path.has(parent.id)) {
        err(`Cycle dans les catégories : ${cat.id}`);
        break;
      }
      path.add(parent.id);
      depth++;
      cur = parent;
    }
    if (depth > 3) err(`Catégorie « ${cat.name} » : 3 niveaux maximum`);
  }

  const seenItem = new Set<string>();
  for (const it of c.items) {
    if (seenItem.has(it.id)) err(`Article en double : ${it.id}`, it.id);
    seenItem.add(it.id);
    if (!idx.categories.has(it.categoryId)) err(`Article « ${it.name} » sans catégorie valide`, it.id);
    if (!isMoney(it.price)) err(`Article « ${it.name} » : prix FCFA entier ≥ 0 requis`, it.id);
    for (const [ch, p] of Object.entries(it.channelPrices ?? {})) if (!isMoney(p)) err(`Prix du canal ${ch} invalide`, it.id);
    if (it.channels.length === 0 && it.status === "active") warn(`Article « ${it.name} » vendu sur aucun canal`, it.id);
    if (it.type === "supplement" && it.family !== "supplement") err(`Supplément « ${it.name} » : famille « supplement » requise`, it.id);
    if (it.type === "menu" && it.family !== "menu") err(`Menu « ${it.name} » : famille « menu » requise`, it.id);

    const variantIds = new Set<string>();
    for (const v of it.variants ?? []) {
      if (variantIds.has(v.id)) err(`Variante en double ${v.id}`, it.id);
      variantIds.add(v.id);
      if (!isMoney(v.price)) err(`Variante « ${v.name} » : prix invalide`, it.id);
    }
    if (it.type === "prepared") {
      const vs = it.variants ?? [];
      const hasRecipe = it.recipeId !== undefined || (vs.length > 0 && vs.every((v) => v.recipeId));
      if (!hasRecipe) warn(`Plat « ${it.name} » sans recette : aucun stock ne sera décompté`, it.id);
      for (const rid of [it.recipeId, ...(it.variants ?? []).map((v) => v.recipeId)]) {
        if (rid && opts.recipes && !opts.recipes.has(rid)) err(`Recette introuvable : ${rid}`, it.id);
      }
    }
    const vsr = it.variants ?? [];
    if (it.type === "resold" && it.stockItemId === undefined && !(vsr.length > 0 && vsr.every((v) => v.stockItemId))) {
      warn(`Produit revendu « ${it.name} » sans article de stock`, it.id);
    }
    if (it.type === "menu") {
      if (!it.slots || it.slots.length === 0) err(`Menu « ${it.name} » sans composition`, it.id);
      for (const s of it.slots ?? []) {
        if (s.options.length === 0) err(`Menu « ${it.name} » : choix « ${s.name} » vide`, it.id);
        for (const o of s.options) {
          const t = idx.items.get(o.itemId);
          if (!t) err(`Menu « ${it.name} » : article ${o.itemId} introuvable`, it.id);
          else if (t.type === "menu" || t.type === "supplement") err(`Menu « ${it.name} » : ${t.name} ne peut pas être un composant`, it.id);
          if (!isMoney(o.surcharge)) err(`Menu « ${it.name} » : supplément de choix invalide`, it.id);
        }
      }
    }
    for (const rule of it.allowedSupplements ?? []) {
      const t = idx.items.get(rule.itemId);
      if (!t || t.type !== "supplement") err(`« ${it.name} » : supplément ${rule.itemId} introuvable`, it.id);
      if (!Number.isInteger(rule.maxQty) || rule.maxQty < 1) err(`« ${it.name} » : quantité max de supplément invalide`, it.id);
    }
    const optIds = new Set<string>();
    for (const g of it.modifierGroups ?? []) {
      if (!Number.isInteger(g.min) || !Number.isInteger(g.max) || g.min < 0 || g.max < g.min || g.max < 1) {
        err(`Groupe « ${g.name} » : bornes min/max invalides`, it.id);
      }
      if (g.min > g.options.length) err(`Groupe « ${g.name} » : min supérieur au nombre d'options`, it.id);
      for (const o of g.options) {
        if (optIds.has(o.id)) err(`Option en double : ${o.id}`, it.id);
        optIds.add(o.id);
        if (!isMoney(o.priceDelta)) err(`Option « ${o.name} » : prix invalide`, it.id);
      }
    }
    if (opts.vatMode === "mandatory" && it.status !== "archived") {
      const d = resolveDefaults(it, idx);
      if (d.vatRateBp === null && !d.exempt) err(`Article « ${it.name} » sans taux de TVA (TVA obligatoire)`, it.id);
    }
  }
  return issues;
}

/** Sous-ensemble utile à l'affichage : les articles vendables d'une catégorie, sans catégorie vide. */
export function visibleCategories(c: Catalog): Category[] {
  const idx = indexCatalog(c);
  const hasItems = (catId: string): boolean => {
    if (c.items.some((i) => i.categoryId === catId && i.status !== "archived" && i.status !== "hidden")) return true;
    return c.categories.some((x) => x.parentId === catId && !x.archived && hasItems(x.id));
  };
  return c.categories.filter((x) => !x.archived && idx.categories.has(x.id) && hasItems(x.id)).sort((a, b) => a.sort - b.sort);
}


/** Articles encore utilisés par d'autres (menus, suppléments, options) : on ne supprime pas un article dont un autre a besoin. */
export function itemUsedBy(items: readonly CatalogItem[], id: string): CatalogItem[] {
  const needle = `"${id}"`;
  return items.filter((i) => i.id !== id && !i.deleted && i.status !== "archived" && JSON.stringify({ ...i, id: undefined, categoryId: undefined }).includes(needle));
}
