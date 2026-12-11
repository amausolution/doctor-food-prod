import { allocateProportional, fcfa, MoneyError } from "./money.js";

/** Voir fastfood/specs/05b-menu-avance.md (packs). */
export interface PackComponent {
  id: string;
  unitPrice: number;
  qty: number;
}

export interface PackShare {
  id: string;
  /** Part du prix du pack pour la ligne entière (qty comprise). */
  share: number;
}

export function packSeparateTotal(components: readonly PackComponent[]): number {
  return components.reduce((s, c) => s + c.unitPrice * c.qty, 0);
}

export function packSavings(packPrice: number, components: readonly PackComponent[]) {
  const separate = packSeparateTotal(components);
  const savings = separate - packPrice;
  const percent = separate === 0 ? 0 : (savings / separate) * 100;
  return { separate, savings, percent };
}

/** Répartit le prix du pack au prorata des prix individuels (plus fort reste). */
export function allocatePackPrice(packPrice: number, components: readonly PackComponent[]): PackShare[] {
  fcfa(packPrice);
  if (components.length === 0) throw new MoneyError("Un pack doit contenir au moins un composant");
  for (const c of components) {
    if (!Number.isSafeInteger(c.qty) || c.qty <= 0) throw new MoneyError(`Quantité invalide : ${c.id}`);
    fcfa(c.unitPrice);
  }
  const weights = components.map((c) => c.unitPrice * c.qty);
  const shares = allocateProportional(packPrice, weights);
  return components.map((c, i) => ({ id: c.id, share: shares[i] ?? 0 }));
}
