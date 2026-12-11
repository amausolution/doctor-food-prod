/** Quantités de stock : toujours des entiers dans la plus petite unité (g, ml, pièce). Jamais de flottants. */
export type BaseUnit = "g" | "ml" | "pc";
export interface UnitDef {
  base: BaseUnit;
  /** Nombre d'unités de base dans cette unité (kg → 1000 g ; carton de 24 → 24 pc). */
  factor: number;
}

export const STD_UNITS: Readonly<Record<string, UnitDef>> = {
  g: { base: "g", factor: 1 },
  kg: { base: "g", factor: 1000 },
  ml: { base: "ml", factor: 1 },
  cl: { base: "ml", factor: 10 },
  l: { base: "ml", factor: 1000 },
  pc: { base: "pc", factor: 1 },
};

export class QuantityError extends Error {}

/** « 1,5 » en kg → 1500 g. Refuse ce qui ne tombe pas sur un nombre entier d'unités de base. */
export function parseQuantity(text: string, unit: UnitDef): number {
  const m = /^\s*(\d+)(?:[.,](\d+))?\s*$/.exec(text);
  if (!m) throw new QuantityError(`Quantité illisible : « ${text} »`);
  if (!Number.isSafeInteger(unit.factor) || unit.factor <= 0) throw new QuantityError("Facteur d'unité invalide");
  const frac = m[2] ?? "";
  const scale = 10 ** frac.length;
  const scaled = (Number(m[1]) * scale + Number(frac === "" ? "0" : frac)) * unit.factor;
  if (scaled % scale !== 0) throw new QuantityError(`« ${text} » ne correspond pas à un nombre entier d'unités de base`);
  const base = scaled / scale;
  if (!Number.isSafeInteger(base)) throw new QuantityError("Quantité trop grande");
  return base;
}

export function formatQuantity(base: number, unit: BaseUnit): string {
  if (!Number.isSafeInteger(base)) throw new QuantityError("Quantité non entière");
  const sign = base < 0 ? "-" : "";
  const a = Math.abs(base);
  if (unit === "pc") return `${sign}${a}`;
  const small = unit === "g" ? "g" : "ml";
  const big = unit === "g" ? "kg" : "L";
  if (a < 1000) return `${sign}${a} ${small}`;
  const q = Math.floor(a / 1000);
  const r = a % 1000;
  const dec = r === 0 ? "" : `,${String(r).padStart(3, "0").replace(/0+$/, "")}`;
  return `${sign}${q}${dec} ${big}`;
}
