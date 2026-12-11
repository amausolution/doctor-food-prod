import { divRound } from "./money.js";

/** Fiches techniques (voir specs/06a-stock-base.md). Toutes les quantités sont en unités de base entières. */
export interface RecipeLine {
  /** Ingrédient direct… */
  stockItemId?: string;
  /** …ou sous-recette (sauce maison) : `qty` = nombre de portions de la sous-recette. */
  subRecipeId?: string;
  /** Quantité NETTE par portion (en unités de base), ou nombre de portions de sous-recette. */
  qty: number;
  /** Rendement 1..100 : 70 → il faut 143 g crus pour 100 g utiles. Défaut 100. */
  yieldPct?: number;
  /** Ingrédient clé : s'il manque, le plat devient indisponible. */
  critical?: boolean;
}
export interface Recipe {
  id: string;
  /** Portions produites par la recette (défaut 1) — utile pour une sauce préparée par lots. */
  portions?: number;
  lines: RecipeLine[];
}

export class RecipeError extends Error {}

/** Quantité brute à sortir du stock pour obtenir `net` utile, arrondie au supérieur. */
export function rawQuantity(net: number, yieldPct = 100): number {
  if (!Number.isSafeInteger(net) || net < 0) throw new RecipeError(`Quantité nette invalide : ${net}`);
  if (!Number.isInteger(yieldPct) || yieldPct < 1 || yieldPct > 100) throw new RecipeError(`Rendement invalide : ${yieldPct}`);
  return Math.floor((net * 100 + yieldPct - 1) / yieldPct);
}

export interface FlatRecipe {
  /** Besoin total par ingrédient (unités de base) pour `multiplier` portions. */
  needs: Map<string, number>;
  /** Besoin des seules lignes « clés » (disponibilité). */
  critical: Map<string, number>;
}

const MAX_DEPTH = 8;

export function flattenRecipe(recipes: ReadonlyMap<string, Recipe>, recipeId: string, multiplier = 1): FlatRecipe {
  if (!Number.isSafeInteger(multiplier) || multiplier <= 0) throw new RecipeError("Multiplicateur invalide");
  const out: FlatRecipe = { needs: new Map(), critical: new Map() };
  const walk = (id: string, mult: number, divisor: number, path: readonly string[], inheritCritical: boolean): void => {
    if (path.includes(id)) throw new RecipeError(`Sous-recettes circulaires : ${[...path, id].join(" → ")}`);
    if (path.length >= MAX_DEPTH) throw new RecipeError("Sous-recettes trop imbriquées");
    const r = recipes.get(id);
    if (!r) throw new RecipeError(`Recette introuvable : ${id}`);
    const portions = r.portions ?? 1;
    if (!Number.isInteger(portions) || portions <= 0) throw new RecipeError(`Portions invalides : ${id}`);
    for (const l of r.lines) {
      if (!Number.isSafeInteger(l.qty) || l.qty <= 0) throw new RecipeError(`Quantité invalide dans ${id}`);
      if (l.subRecipeId) {
        walk(l.subRecipeId, mult * l.qty, divisor * portions, [...path, id], inheritCritical || l.critical === true);
      } else if (l.stockItemId) {
        // Arrondi au supérieur à la feuille : on ne sous-estime jamais la consommation.
        const raw = rawQuantity(l.qty, l.yieldPct ?? 100) * mult;
        const total = Math.ceil(raw / (divisor * portions));
        out.needs.set(l.stockItemId, (out.needs.get(l.stockItemId) ?? 0) + total);
        if (l.critical || inheritCritical) out.critical.set(l.stockItemId, (out.critical.get(l.stockItemId) ?? 0) + total);
      } else {
        throw new RecipeError(`Ligne sans ingrédient ni sous-recette dans ${id}`);
      }
    }
  };
  walk(recipeId, multiplier, 1, [], false);
  return out;
}

export interface Valuation {
  qty: number;
  value: number;
}

/** Coût de revient d'une portion : somme, par ingrédient, de la valeur au coût moyen pondéré (arrondi half-up par ligne). */
export function recipeCost(needs: ReadonlyMap<string, number>, valuation: (stockItemId: string) => Valuation | undefined): number {
  let total = 0;
  for (const [id, need] of needs) {
    const v = valuation(id);
    if (!v || v.qty <= 0 || v.value <= 0) continue; // coût inconnu : non compté (signalé par l'appelant)
    total += divRound(v.value * need, v.qty);
  }
  return total;
}

export function theoreticalMargin(price: number, cost: number): { margin: number; marginPct: number } {
  const margin = price - cost;
  return { margin, marginPct: price === 0 ? 0 : (margin * 100) / price };
}
