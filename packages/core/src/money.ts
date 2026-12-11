/**
 * Montants en FCFA (XOF) : entiers uniquement, jamais de flottants.
 * Règle d'arrondi unique : « moitié vers le haut » (half-up) sur les entiers.
 */
export type Fcfa = number & { readonly __brand: "Fcfa" };

export class MoneyError extends Error {}

export function fcfa(n: number): Fcfa {
  if (!Number.isSafeInteger(n)) {
    throw new MoneyError(`Montant FCFA invalide (entier requis) : ${n}`);
  }
  return n as Fcfa;
}

/** Division entière arrondie half-up (pour a >= 0, b > 0). */
export function divRound(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b <= 0) {
    throw new MoneyError(`divRound invalide : ${a} / ${b}`);
  }
  if (a < 0) return -divRound(-a, b);
  return Math.floor((2 * a + b) / (2 * b));
}

/** Formate « 12 500 FCFA » avec espace insécable. */
export function formatFcfa(amount: number): string {
  const n = fcfa(amount);
  const sign = n < 0 ? "-" : "";
  const digits = String(Math.abs(n));
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${grouped} FCFA`;
}

/**
 * Répartit `total` au prorata de `weights` en entiers (méthode du plus fort reste).
 * La somme des parts est EXACTEMENT égale à `total`. Départage déterministe par index.
 */
export function allocateProportional(total: number, weights: readonly number[]): number[] {
  fcfa(total);
  if (weights.length === 0) throw new MoneyError("Aucune pondération");
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
    throw new MoneyError("Pondérations : entiers positifs ou nuls requis");
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) throw new MoneyError("Somme des pondérations nulle");
  const sign = total < 0 ? -1 : 1;
  const t = Math.abs(total);
  const floors = weights.map((w) => Math.floor((t * w) / sum));
  // Restes exacts en entiers (évite les erreurs de flottants) : (t*w) mod sum
  const rems = weights.map((w) => (t * w) % sum);
  let left = t - floors.reduce((a, b) => a + b, 0);
  const order = rems
    .map((r, i) => ({ r, i }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  const out = [...floors];
  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left -= 1;
  }
  return out.map((v) => v * sign);
}
