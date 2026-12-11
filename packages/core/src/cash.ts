import { divRound, fcfa } from "./money.js";

/** Billets et pièces FCFA courants (liste modifiable côté configuration). */
export const DEFAULT_DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 250, 200, 100, 50, 25, 10, 5, 1] as const;

/** Arrondi des espèces au multiple de `step` (ex. 5 ou 25), half-up. Écart tracé. */
export function roundCash(amount: number, step: number): { rounded: number; adjustment: number } {
  fcfa(amount);
  if (!Number.isSafeInteger(step) || step <= 0) throw new Error("Pas d'arrondi invalide");
  const rounded = divRound(amount, step) * step;
  return { rounded, adjustment: rounded - amount };
}

export function changeDue(tendered: number, due: number): number {
  fcfa(tendered);
  fcfa(due);
  if (tendered < due) throw new Error("Montant remis insuffisant");
  return tendered - due;
}

/** Total d'un comptage par coupures : { 10000: 2, 500: 3 } -> 21500. */
export function countTotal(counts: Readonly<Record<number, number>>): number {
  let total = 0;
  for (const [denom, qty] of Object.entries(counts)) {
    if (!Number.isSafeInteger(qty) || qty < 0) throw new Error("Quantité de coupures invalide");
    total += Number(denom) * qty;
  }
  return fcfa(total);
}
