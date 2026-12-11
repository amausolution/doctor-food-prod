import { divRound, fcfa } from "./money.js";

/** Voir fastfood/specs/14-tva.md */
export type VatMode = "disabled" | "optional" | "mandatory";
export type PriceMode = "TTC" | "HT";

export interface VatConfig {
  mode: VatMode;
  /** Taux par défaut en points de base (1800 = 18 %). */
  defaultRateBp: number;
  priceMode: PriceMode;
}

export interface VatItem {
  /** Taux propre à l'article/catégorie (pb) ; null/undefined = non défini. */
  rateBp?: number | null;
  /** Article marqué exonéré (taux 0). */
  exempt?: boolean;
}

export class VatError extends Error {}

export interface VatResolution {
  applied: boolean;
  rateBp: number;
}

export function resolveVat(
  cfg: VatConfig,
  item: VatItem,
  opts: { isAdmin?: boolean } = {},
): VatResolution {
  if (cfg.mode === "disabled") return { applied: false, rateBp: 0 };
  if (item.exempt) {
    if (cfg.mode === "mandatory" && !opts.isAdmin) {
      throw new VatError("Exonération interdite en mode obligatoire sans droit Admin");
    }
    return { applied: true, rateBp: 0 };
  }
  if (item.rateBp == null) {
    if (cfg.mode === "mandatory") {
      throw new VatError("Article sans taux de TVA défini : vente refusée en mode obligatoire");
    }
    return { applied: true, rateBp: cfg.defaultRateBp };
  }
  return { applied: true, rateBp: item.rateBp };
}

export interface VatAmounts {
  ht: number;
  vat: number;
  ttc: number;
}

/** Calcule HT / TVA / TTC d'un montant saisi, en entiers FCFA (half-up). */
export function computeVat(amount: number, rateBp: number, priceMode: PriceMode, applied = true): VatAmounts {
  fcfa(amount);
  if (!applied || rateBp === 0) return { ht: amount, vat: 0, ttc: amount };
  if (priceMode === "TTC") {
    const vat = divRound(amount * rateBp, 10000 + rateBp);
    return { ht: amount - vat, vat, ttc: amount };
  }
  const vat = divRound(amount * rateBp, 10000);
  return { ht: amount, vat, ttc: amount + vat };
}
