import { divRound } from "./money.js";

/** Stock par événements (voir specs/06a-stock-base.md) : jamais écrasé, identique partout après fusion. */
export type StockEventKind =
  | "receipt"
  | "sale"
  | "sale_restock"
  | "sale_waste"
  | "waste"
  | "adjustment"
  | "transfer_out"
  | "transfer_in";

export const WASTE_REASONS = ["expired", "breakage", "prep_error", "suspected_theft", "gift", "staff_meal", "kitchen_use", "other"] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

export interface StockEvent {
  id: string;
  kind: StockEventKind;
  itemId: string;
  locationId: string;
  /** Variation signée en unités de base. */
  qty: number;
  /** Valeur en FCFA de l'entrée (réception) ; sinon valorisé au coût moyen pondéré. */
  value?: number | undefined;
  reason?: string | undefined;
  ref?: string | undefined;
  lot?: string | undefined;
  dlc?: string | undefined;
  hlc: string;
  at: string;
  actorId: string;
}

export class StockError extends Error {}

export function validateStockEvent(e: StockEvent): void {
  if (!Number.isSafeInteger(e.qty) || e.qty === 0) throw new StockError(`Quantité invalide (entier non nul) : ${e.qty}`);
  const positive = e.kind === "receipt" || e.kind === "sale_restock" || e.kind === "transfer_in";
  const negative = e.kind === "sale" || e.kind === "sale_waste" || e.kind === "waste" || e.kind === "transfer_out";
  if (positive && e.qty < 0) throw new StockError(`${e.kind} doit être positif`);
  if (negative && e.qty > 0) throw new StockError(`${e.kind} doit être négatif`);
  if (e.value !== undefined && (!Number.isSafeInteger(e.value) || e.value < 0)) throw new StockError("Valeur invalide");
  if (e.kind === "receipt" && e.value === undefined) throw new StockError("Une réception doit porter sa valeur (prix payé)");
  if ((e.kind === "waste" || e.kind === "adjustment") && !(e.reason ?? "").trim()) throw new StockError("Motif obligatoire");
  if (e.kind === "waste" && !WASTE_REASONS.includes((e.reason ?? "") as WasteReason)) throw new StockError(`Motif de perte inconnu : ${e.reason}`);
}

/** Quantité en stock par article (tous emplacements) et par emplacement. Commutatif : l'ordre n'importe pas. */
export function onHand(events: readonly StockEvent[]): { byItem: Map<string, number>; byLocation: Map<string, number> } {
  const byItem = new Map<string, number>();
  const byLocation = new Map<string, number>();
  for (const e of events) {
    byItem.set(e.itemId, (byItem.get(e.itemId) ?? 0) + e.qty);
    const k = `${e.itemId}|${e.locationId}`;
    byLocation.set(k, (byLocation.get(k) ?? 0) + e.qty);
  }
  return { byItem, byLocation };
}

export interface ItemValuation {
  qty: number;
  value: number;
  /** Coût moyen pondéré par unité de base (peut être fractionnaire) — pour affichage uniquement. */
  cmp: number;
}

/**
 * Valorisation au coût moyen pondéré : rejoue les événements dans l'ordre causal (HLC puis id),
 * donc identique sur tous les postes après fusion. Les quantités, elles, ne dépendent pas de l'ordre.
 * Les transferts entre emplacements ne changent pas la valeur de l'article.
 */
export function valuation(events: readonly StockEvent[]): Map<string, ItemValuation> {
  const sorted = [...events].sort((a, b) => (a.hlc < b.hlc ? -1 : a.hlc > b.hlc ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const st = new Map<string, { qty: number; value: number }>();
  for (const e of sorted) {
    if (e.kind === "transfer_in" || e.kind === "transfer_out") continue;
    const s = st.get(e.itemId) ?? { qty: 0, value: 0 };
    if (e.qty > 0) {
      const v = e.value ?? (s.qty > 0 ? divRound(s.value * e.qty, s.qty) : 0);
      s.qty += e.qty;
      s.value += v;
    } else {
      const out = -e.qty;
      const cost = s.qty > 0 ? Math.min(s.value, divRound(s.value * out, s.qty)) : 0;
      s.qty -= out;
      s.value -= cost;
      if (s.qty === 0) s.value = 0; // stock vide : plus de valeur résiduelle
    }
    st.set(e.itemId, s);
  }
  const out = new Map<string, ItemValuation>();
  for (const [id, s] of st) out.set(id, { qty: s.qty, value: s.value, cmp: s.qty > 0 ? s.value / s.qty : 0 });
  return out;
}

export interface StockCheck {
  itemId: string;
  needed: number;
  available: number;
  /** Quantité manquante si le stock théorique est insuffisant. */
  shortfall: number;
  block: boolean;
}

/**
 * Contrôle avant vente : par défaut AVERTIT sans bloquer (stock négatif toléré, corrigé à l'inventaire) ;
 * bloque seulement les articles marqués `blockWhenOut`.
 */
export function checkSaleStock(
  needs: ReadonlyMap<string, number>,
  available: ReadonlyMap<string, number>,
  blockWhenOut: ReadonlySet<string> = new Set(),
): StockCheck[] {
  const out: StockCheck[] = [];
  for (const [itemId, needed] of needs) {
    const have = available.get(itemId) ?? 0;
    if (have < needed) out.push({ itemId, needed, available: have, shortfall: needed - have, block: blockWhenOut.has(itemId) });
  }
  return out;
}

export interface CountVariance {
  itemId: string;
  theoretical: number;
  counted: number;
  /** Écart de quantité (compté − théorique). */
  delta: number;
  /** Écart valorisé au coût moyen pondéré, en FCFA (signé). */
  value: number;
  needsJustification: boolean;
}

export function countVariance(
  itemId: string,
  theoretical: number,
  counted: number,
  val: ItemValuation | undefined,
  justificationThreshold: number,
): CountVariance {
  if (!Number.isSafeInteger(counted) || counted < 0) throw new StockError("Quantité comptée invalide");
  const delta = counted - theoretical;
  const sign = delta < 0 ? -1 : 1;
  const value = val && val.qty > 0 ? sign * divRound(val.value * Math.abs(delta), val.qty) : 0;
  return { itemId, theoretical, counted, delta, value, needsJustification: Math.abs(value) > justificationThreshold };
}


/**
 * Lots et dates limites (DLC). Un lot vient d'une réception qui porte une DLC ; tout le reste (ventes, sorties, pertes) en consomme.
 * Règle de sécurité : la consommation courante ne touche JAMAIS un lot périmé tant qu'il reste du bon stock (premier périmé, premier sorti,
 * lots valides seulement) ; seule la perte « périmé » vide les lots périmés. Le stock sans DLC forme un lot « sans date ».
 */
export interface StockLot {
  itemId: string;
  lot: string | null;
  dlc: string | null;
  received: number;
  remaining: number;
  expired: boolean;
  /** Jours avant la DLC (négatif : périmé depuis). null : pas de date. */
  daysLeft: number | null;
}

const DAY = 86_400_000;
const dayOf = (iso: string) => Date.parse(iso.slice(0, 10) + "T00:00:00Z");

export function computeLots(events: readonly StockEvent[], today: string): StockLot[] {
  const t = dayOf(today);
  const byItem = new Map<string, StockEvent[]>();
  for (const e of events) (byItem.get(e.itemId) ?? byItem.set(e.itemId, []).get(e.itemId)!).push(e);
  const out: StockLot[] = [];
  for (const [itemId, evs] of byItem) {
    const lots: StockLot[] = [];
    const undated: StockLot = { itemId, lot: null, dlc: null, received: 0, remaining: 0, expired: false, daysLeft: null };
    let normal = 0; // sorties courantes (ventes, sorties cuisine, casse…)
    let expiredOut = 0; // pertes « périmé »
    for (const e of evs) {
      if (e.qty > 0) {
        if (e.dlc) lots.push({ itemId, lot: e.lot ?? null, dlc: e.dlc, received: e.qty, remaining: e.qty, expired: dayOf(e.dlc) < t, daysLeft: Math.round((dayOf(e.dlc) - t) / DAY) });
        else {
          undated.received += e.qty;
          undated.remaining += e.qty;
        }
      } else if (e.kind === "waste" && e.reason === "expired") expiredOut += -e.qty;
      else normal += -e.qty;
    }
    lots.sort((a, b) => (a.dlc! < b.dlc! ? -1 : a.dlc! > b.dlc! ? 1 : 0));
    const take = (pool: StockLot[], n: number) => {
      for (const l of pool) {
        const k = Math.min(l.remaining, n);
        l.remaining -= k;
        n -= k;
        if (n === 0) break;
      }
      return n;
    };
    expiredOut = take(lots.filter((l) => l.expired), expiredOut); // reste éventuel : perte « périmé » sur du bon stock
    if (expiredOut > 0) normal += expiredOut;
    // sorties courantes : lots valides (DLC la plus proche d'abord), puis sans date ; le périmé en dernier recours seulement
    let rest = take(lots.filter((l) => !l.expired), normal);
    rest = take([undated], rest);
    rest = take(lots.filter((l) => l.expired), rest);
    if (rest > 0) undated.remaining -= rest; // stock négatif toléré (corrigé à l'inventaire)
    out.push(...lots.filter((l) => l.remaining > 0), ...(undated.received > 0 || undated.remaining !== 0 ? [undated] : []));
  }
  return out;
}

/** Quantités périmées par article (à jeter, à ne jamais utiliser). */
export function expiredByItem(lots: readonly StockLot[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lots) if (l.expired && l.remaining > 0) m.set(l.itemId, (m.get(l.itemId) ?? 0) + l.remaining);
  return m;
}
