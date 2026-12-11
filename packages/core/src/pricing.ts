import type { CatalogItem, Catalog, CatalogIndex, Channel, ModifierOption, TimeWindow } from "./catalog.js";
import { indexCatalog, resolveDefaults } from "./catalog.js";
import { allocateProportional, fcfa } from "./money.js";
import type { Recipe } from "./recipe.js";
import { flattenRecipe } from "./recipe.js";
import { computeVat, resolveVat, type VatConfig } from "./vat.js";

/** Calcul des lignes de commande, de la consommation de stock et de la disponibilité. */
export type PricingErrorCode =
  | "ITEM_UNKNOWN"
  | "ITEM_UNAVAILABLE"
  | "CHANNEL_NOT_ALLOWED"
  | "INVALID_QUANTITY"
  | "VARIANT_REQUIRED"
  | "VARIANT_UNKNOWN"
  | "MODIFIER_INVALID"
  | "MODIFIER_COUNT"
  | "SUPPLEMENT_NOT_ALLOWED"
  | "SUPPLEMENT_QUANTITY"
  | "SUPPLEMENT_UNAVAILABLE"
  | "MENU_CHOICE_INVALID"
  | "NOT_SELLABLE_ALONE";

export class PricingError extends Error {
  constructor(
    public readonly code: PricingErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

export interface CartModifier {
  groupId: string;
  optionId: string;
}
export interface CartSupplement {
  itemId: string;
  qty: number;
}
export interface CartMenuChoice {
  slotId: string;
  itemId: string;
  variantId?: string;
  modifiers?: CartModifier[];
}
export interface CartLine {
  itemId: string;
  qty: number;
  variantId?: string;
  modifiers?: CartModifier[];
  supplements?: CartSupplement[];
  menuChoices?: CartMenuChoice[];
}

export type LineKind = "item" | "modifier" | "supplement" | "menu_component";
export interface PricedLine {
  id: string;
  parentId: string | null;
  kind: LineKind;
  itemId: string;
  name: string;
  qty: number;
  unitPrice: number;
  /** Montant à payer (TTC) pour cette ligne ; 0 pour un composant de menu (voir allocatedShare). */
  lineTotal: number;
  vatRateBp: number;
  vatAmount: number;
  /** Composant de menu : part du prix du menu attribuée à ce composant (TTC), pour le CA par produit. */
  allocatedShare?: number;
}

export interface PricingContext {
  channel: Channel;
  vat: VatConfig;
  isAdmin?: boolean;
  newId: () => string;
}

function sellable(idx: CatalogIndex, id: string): CatalogItem {
  const it = idx.items.get(id);
  if (!it) throw new PricingError("ITEM_UNKNOWN", `Article inconnu : ${id}`);
  return it;
}

function unitPriceOf(it: CatalogItem, variantId: string | undefined, channel: Channel): number {
  if (it.variants && it.variants.length > 0) {
    if (!variantId) throw new PricingError("VARIANT_REQUIRED", `« ${it.name} » : choisir une taille/variante`);
    const v = it.variants.find((x) => x.id === variantId);
    if (!v) throw new PricingError("VARIANT_UNKNOWN", `Variante inconnue : ${variantId}`);
    return v.price;
  }
  if (variantId) throw new PricingError("VARIANT_UNKNOWN", `« ${it.name} » n'a pas de variantes`);
  return it.channelPrices?.[channel] ?? it.price;
}

function checkSellable(it: CatalogItem, channel: Channel): void {
  if (it.status === "archived" || it.status === "hidden") throw new PricingError("ITEM_UNAVAILABLE", `« ${it.name} » n'est plus au menu`);
  if (it.status === "out_of_stock") throw new PricingError("ITEM_UNAVAILABLE", `« ${it.name} » est en rupture`);
  if (!it.channels.includes(channel)) throw new PricingError("CHANNEL_NOT_ALLOWED", `« ${it.name} » n'est pas vendu sur ce canal`);
}

function resolveModifiers(it: CatalogItem, selected: readonly { groupId: string; optionId: string }[] | undefined): ModifierOption[] {
  const sel = selected ?? [];
  const out: ModifierOption[] = [];
  const groups = it.modifierGroups ?? [];
  for (const s of sel) {
    const g = groups.find((x) => x.id === s.groupId);
    const o = g?.options.find((x) => x.id === s.optionId);
    if (!g || !o) throw new PricingError("MODIFIER_INVALID", `Option inconnue (${s.groupId}/${s.optionId}) pour « ${it.name} »`);
    out.push(o);
  }
  for (const g of groups) {
    const picks = sel.filter((s) => s.groupId === g.id);
    if (new Set(picks.map((p) => p.optionId)).size !== picks.length) {
      throw new PricingError("MODIFIER_INVALID", `Option choisie deux fois dans « ${g.name} »`);
    }
    if (picks.length < g.min || picks.length > g.max) {
      throw new PricingError("MODIFIER_COUNT", `« ${g.name} » : choisir entre ${g.min} et ${g.max} option(s) (${picks.length} choisie(s))`);
    }
  }
  return out;
}

interface Amounts {
  payable: number;
  vat: number;
  rateBp: number;
}
function amountsFor(it: CatalogItem, idx: CatalogIndex, amount: number, ctx: PricingContext): Amounts {
  const d = resolveDefaults(it, idx);
  const r = resolveVat(ctx.vat, { rateBp: d.vatRateBp, exempt: d.exempt }, { isAdmin: ctx.isAdmin === true });
  const v = computeVat(amount, r.rateBp, ctx.vat.priceMode, r.applied);
  return { payable: v.ttc, vat: v.vat, rateBp: r.rateBp };
}

export function priceCart(catalog: Catalog, cart: readonly CartLine[], ctx: PricingContext): { lines: PricedLine[]; total: number } {
  const idx = indexCatalog(catalog);
  const lines: PricedLine[] = [];

  const addModifiers = (parent: PricedLine, it: CatalogItem, mods: CartModifier[] | undefined, qty: number, parentIt: CatalogItem) => {
    for (const o of resolveModifiers(it, mods)) {
      const a = amountsFor(parentIt, idx, o.priceDelta * qty, ctx);
      lines.push({
        id: ctx.newId(),
        parentId: parent.id,
        kind: "modifier",
        itemId: it.id,
        // « Sans salade » / « Avec moutarde » : le libellé suit le type d'option et le nom du groupe (Sans… / Avec…)
        name: o.kind === "remove" ? `Sans ${o.name}` : it.modifierGroups?.some((g) => g.name.startsWith("Avec") && g.options.includes(o)) ? `Avec ${o.name}` : o.name,
        qty,
        unitPrice: o.priceDelta,
        lineTotal: a.payable,
        vatRateBp: a.rateBp,
        vatAmount: a.vat,
      });
    }
  };

  const addSupplements = (parent: PricedLine, it: CatalogItem, variantId: string | undefined, sups: CartSupplement[] | undefined, qty: number, inMenu: boolean) => {
    const seen = new Set<string>();
    for (const s of sups ?? []) {
      if (seen.has(s.itemId)) throw new PricingError("SUPPLEMENT_QUANTITY", "Supplément répété : regrouper les quantités");
      seen.add(s.itemId);
      if (!Number.isInteger(s.qty) || s.qty < 1) throw new PricingError("SUPPLEMENT_QUANTITY", "Quantité de supplément invalide");
      const rule = it.allowedSupplements?.find((r) => r.itemId === s.itemId);
      const sup = idx.items.get(s.itemId);
      if (!rule || !sup || sup.type !== "supplement") throw new PricingError("SUPPLEMENT_NOT_ALLOWED", `Supplément non autorisé pour « ${it.name} »`);
      if (s.qty > rule.maxQty) throw new PricingError("SUPPLEMENT_QUANTITY", `« ${sup.name} » : maximum ${rule.maxQty} par plat`);
      if (sup.status !== "active") throw new PricingError("SUPPLEMENT_UNAVAILABLE", `« ${sup.name} » est indisponible`);
      const unit = inMenu && rule.includedInMenu ? 0 : (variantId ? rule.priceByVariant?.[variantId] : undefined) ?? sup.price;
      const total = unit * s.qty * qty;
      const a = amountsFor(sup, idx, total, ctx);
      lines.push({
        id: ctx.newId(),
        parentId: parent.id,
        kind: "supplement",
        itemId: sup.id,
        name: sup.name,
        qty: s.qty * qty,
        unitPrice: unit,
        lineTotal: a.payable,
        vatRateBp: a.rateBp,
        vatAmount: a.vat,
      });
    }
  };

  for (const cl of cart) {
    const it = sellable(idx, cl.itemId);
    if (!Number.isInteger(cl.qty) || cl.qty < 1) throw new PricingError("INVALID_QUANTITY", `Quantité invalide pour « ${it.name} »`);
    if (it.type === "supplement") throw new PricingError("NOT_SELLABLE_ALONE", `« ${it.name} » se vend avec un plat`);
    checkSellable(it, ctx.channel);
    const base = unitPriceOf(it, cl.variantId, ctx.channel);
    fcfa(base);

    if (it.type !== "menu") {
      if (cl.menuChoices?.length) throw new PricingError("MENU_CHOICE_INVALID", `« ${it.name} » n'est pas un menu`);
      const a = amountsFor(it, idx, base * cl.qty, ctx);
      const line: PricedLine = { id: ctx.newId(), parentId: null, kind: "item", itemId: it.id, name: it.name, qty: cl.qty, unitPrice: base, lineTotal: a.payable, vatRateBp: a.rateBp, vatAmount: a.vat };
      lines.push(line);
      addModifiers(line, it, cl.modifiers, cl.qty, it);
      addSupplements(line, it, cl.variantId, cl.supplements, cl.qty, false);
      continue;
    }

    // ── Menu : un choix par composition, prix réparti sur les composants ──
    const slots = it.slots ?? [];
    const choices = cl.menuChoices ?? [];
    if (choices.length !== slots.length || new Set(choices.map((c) => c.slotId)).size !== slots.length) {
      throw new PricingError("MENU_CHOICE_INVALID", `« ${it.name} » : un choix par composition est requis`);
    }
    let surcharge = 0;
    const comps = slots.map((slot) => {
      const ch = choices.find((c) => c.slotId === slot.id);
      const opt = slot.options.find((o) => o.itemId === ch?.itemId);
      if (!ch || !opt) throw new PricingError("MENU_CHOICE_INVALID", `« ${it.name} » : choix invalide pour « ${slot.name} »`);
      const comp = sellable(idx, opt.itemId);
      checkSellable(comp, ctx.channel);
      surcharge += opt.surcharge;
      return { ch, comp, standalone: unitPriceOf(comp, ch.variantId, ctx.channel) };
    });
    const menuUnit = base + surcharge;
    const weights = comps.map((c) => c.standalone * cl.qty);
    const shares =
      weights.every((w) => w === 0)
        ? weights.map((_, i) => (i === 0 ? menuUnit * cl.qty : 0))
        : allocateProportional(menuUnit * cl.qty, weights);
    const parent: PricedLine = { id: ctx.newId(), parentId: null, kind: "item", itemId: it.id, name: it.name, qty: cl.qty, unitPrice: menuUnit, lineTotal: 0, vatRateBp: 0, vatAmount: 0 };
    lines.push(parent);
    let menuPayable = 0;
    comps.forEach((c, i) => {
      const a = amountsFor(c.comp, idx, shares[i] ?? 0, ctx);
      menuPayable += a.payable;
      const cLine: PricedLine = {
        id: ctx.newId(),
        parentId: parent.id,
        kind: "menu_component",
        itemId: c.comp.id,
        name: c.comp.name,
        qty: cl.qty,
        unitPrice: c.standalone,
        lineTotal: 0,
        vatRateBp: a.rateBp,
        vatAmount: a.vat,
        allocatedShare: a.payable,
      };
      lines.push(cLine);
      addModifiers(cLine, c.comp, c.ch.modifiers, cl.qty, c.comp);
    });
    parent.lineTotal = menuPayable;
    addSupplements(parent, it, cl.variantId, cl.supplements, cl.qty, true);
  }
  const total = lines.reduce((s, l) => s + l.lineTotal, 0);
  return { lines, total };
}

// ───────────────────────── Consommation de stock ─────────────────────────

export interface ConsumptionContext {
  recipes: ReadonlyMap<string, Recipe>;
}

function addTo(map: Map<string, number>, id: string, qty: number): void {
  map.set(id, (map.get(id) ?? 0) + qty);
}

function itemNeeds(it: CatalogItem, variantId: string | undefined, qty: number, ctx: ConsumptionContext, into: Map<string, number>): void {
  const v = it.variants?.find((x) => x.id === variantId);
  if (it.type === "resold") {
    const sid = v?.stockItemId ?? it.stockItemId;
    if (sid) addTo(into, sid, qty);
  } else if (it.type === "prepared" || it.type === "supplement") {
    const rid = v?.recipeId ?? it.recipeId;
    if (rid) for (const [id, q] of flattenRecipe(ctx.recipes, rid, qty).needs) addTo(into, id, q);
    else if (it.type === "supplement" && it.stockItemId) addTo(into, it.stockItemId, qty);
  }
}

/** Seuls les « ajouts » consomment du stock en plus ; un retrait (« sans oignon ») ne change jamais le stock : la recette est consommée en entier. */
function modifierNeeds(it: CatalogItem, mods: CartModifier[] | undefined, qty: number, into: Map<string, number>): void {
  for (const o of resolveModifiers(it, mods)) {
    if (o.kind !== "add") continue;
    for (const s of o.stock ?? []) addTo(into, s.stockItemId, s.qty * qty);
  }
}

/** Stock à sortir pour un panier (agrégé par article de stock, en unités de base). */
export function consumptionForCart(catalog: Catalog, cart: readonly CartLine[], ctx: ConsumptionContext): Map<string, number> {
  const idx = indexCatalog(catalog);
  const needs = new Map<string, number>();
  for (const cl of cart) {
    const it = sellable(idx, cl.itemId);
    if (it.type === "menu") {
      for (const ch of cl.menuChoices ?? []) {
        const comp = sellable(idx, ch.itemId);
        itemNeeds(comp, ch.variantId, cl.qty, ctx, needs);
        modifierNeeds(comp, ch.modifiers, cl.qty, needs);
      }
    } else {
      itemNeeds(it, cl.variantId, cl.qty, ctx, needs);
      modifierNeeds(it, cl.modifiers, cl.qty, needs);
    }
    for (const s of cl.supplements ?? []) itemNeeds(sellable(idx, s.itemId), undefined, s.qty * cl.qty, ctx, needs);
  }
  return needs;
}

// ───────────────────────── Disponibilité ─────────────────────────

export interface AvailabilityContext {
  channel: Channel;
  at: Date;
  timeZone: string;
  /** Stock total par article de stock. */
  onHand: ReadonlyMap<string, number>;
  recipes: ReadonlyMap<string, Recipe>;
  /** Produits déclarés en rupture par la cuisine. */
  outItems?: ReadonlySet<string>;
}
export interface Availability {
  available: boolean;
  reasons: string[];
}

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localDayMinutes(at: Date, timeZone: string): { dow: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { dow: DOW[get("weekday")] ?? 0, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function withinWindows(windows: readonly TimeWindow[] | undefined, at: Date, timeZone: string): boolean {
  if (!windows || windows.length === 0) return true;
  const { dow, minutes } = localDayMinutes(at, timeZone);
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  return windows.some((w) => {
    const from = toMin(w.from);
    const to = toMin(w.to);
    if (from <= to) return w.days.includes(dow) && minutes >= from && minutes < to;
    return (w.days.includes(dow) && minutes >= from) || (w.days.includes((dow + 6) % 7) && minutes < to); // service de nuit
  });
}

export function itemAvailability(catalog: Catalog, itemId: string, ctx: AvailabilityContext, depth = 0): Availability {
  const idx = indexCatalog(catalog);
  const it = idx.items.get(itemId);
  if (!it) return { available: false, reasons: ["unknown"] };
  const reasons: string[] = [];
  if (it.status === "archived") reasons.push("archived");
  if (it.status === "hidden") reasons.push("hidden");
  if (it.status === "out_of_stock") reasons.push("manual_out");
  if (ctx.outItems?.has(itemId)) reasons.push("kitchen_out");
  if (!it.channels.includes(ctx.channel)) reasons.push("channel");
  if (!withinWindows(it.availability, ctx.at, ctx.timeZone)) reasons.push("schedule");
  if (depth < 3) {
    if (it.type === "menu") {
      for (const slot of it.slots ?? []) {
        if (!slot.options.some((o) => itemAvailability(catalog, o.itemId, ctx, depth + 1).available)) reasons.push(`slot:${slot.id}`);
      }
    } else if (it.type === "prepared" && (it.recipeId || (it.variants ?? []).length)) {
      const recipeIds = it.recipeId ? [it.recipeId] : (it.variants ?? []).flatMap((v) => (v.recipeId ? [v.recipeId] : []));
      // Disponible si AU MOINS une variante est faisable.
      const feasible = recipeIds.length === 0 || recipeIds.some((rid) => {
        const crit = flattenRecipe(ctx.recipes, rid, 1).critical;
        return [...crit].every(([sid, need]) => (ctx.onHand.get(sid) ?? 0) >= need);
      });
      if (!feasible) {
        const rid = recipeIds[0]!;
        for (const [sid, need] of flattenRecipe(ctx.recipes, rid, 1).critical) if ((ctx.onHand.get(sid) ?? 0) < need) reasons.push(`stock:${sid}`);
      }
    } else if (it.type === "resold" || it.type === "supplement") {
      const sids = it.stockItemId ? [it.stockItemId] : (it.variants ?? []).flatMap((v) => (v.stockItemId ? [v.stockItemId] : []));
      if (sids.length > 0 && !sids.some((sid) => (ctx.onHand.get(sid) ?? 0) >= 1)) reasons.push(`stock:${sids[0]}`);
    }
  }
  return { available: reasons.length === 0, reasons };
}
