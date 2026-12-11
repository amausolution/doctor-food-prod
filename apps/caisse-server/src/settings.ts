import type { VatConfig } from "@fastfood/core";
import type { SqlDriver } from "@fastfood/db";

export interface Settings {
  /** `logo` : image (data URL) téléversée par le gérant ; vide = logo Dr. Food par défaut. */
  establishment: { name: string; address: string; phone: string; ninea: string; rccm: string; logo?: string };
  receiptFooter: string;
  /** 32 (58 mm), 42 ou 48 (80 mm) colonnes. */
  receiptWidth: 32 | 42 | 48;
  vat: VatConfig;
  timeZone: string;
  businessDayCutoff: string;
  /** Arrondi des espèces au multiple de ce pas (1 = pas d'arrondi). */
  cashRoundingStep: number;
  /** Remise au-dessus de ce pourcentage du total : un manager doit valider (100 = jamais). */
  discountApprovalPercent: number;
  /** Mobile money au-dessus de ce montant : un manager doit valider (0 = jamais). */
  mobileApprovalThreshold: number;
  /** Écart de caisse au-delà duquel une justification est obligatoire. */
  varianceThreshold: number;
  /** « Sans oignon » réduit-il la consommation de stock ? */
  /** Répartition du fond de caisse habituel (coupure → nombre) ; sert au bouton « Reprendre le fond habituel ». */
  usualOpening: Record<string, number>;
  /** Imprimante thermique (nom Windows) ; le tiroir-caisse est branché sur l'imprimante. */
  printer: { name: string; codePage: 0 | 2 | 16 | 19 | "ascii"; drawerPin: 0 | 1; /** Modèle de ticket : classique, avec logo (« brand ») ou compact. */ style: "classic" | "brand" | "compact" | "call" | "frame"; /** Espace entre le logo et le texte, en points d'impression (0 à 40). */ logoGap: number; /** Taille du logo, en % de la largeur du papier (30 à 100). */ logoSize: number };
  /** `idleMinutes` : verrouillage du poste caisse ; `pwaIdleDays` : durée d'une connexion de la PWA (le gérant reste connecté sur son téléphone). */
  operators: { pinMaxAttempts: number; pinLockSeconds: number; idleMinutes: number; pwaIdleDays: number };
}

export const DEFAULT_SETTINGS: Settings = {
  establishment: { name: "Dr. Food", address: "", phone: "", ninea: "", rccm: "" },
  receiptFooter: "Merci ! Dr. Food, votre ordonnance gourmande",
  receiptWidth: 32,
  vat: { mode: "optional", defaultRateBp: 1800, priceMode: "TTC" },
  timeZone: "Africa/Dakar",
  businessDayCutoff: "05:00",
  cashRoundingStep: 5,
  discountApprovalPercent: 10,
  mobileApprovalThreshold: 0,
  varianceThreshold: 500,
  usualOpening: { "5000": 2, "2000": 3, "1000": 5, "500": 4, "200": 5, "100": 10 },
  printer: { name: "", codePage: 19, drawerPin: 0, style: "classic", logoGap: 4, logoSize: 100 },
  operators: { pinMaxAttempts: 5, pinLockSeconds: 60, idleMinutes: 30, pwaIdleDays: 30 },
};

export class SettingsError extends Error {}

/** Réglages de l'établissement : une ligne JSON dans la table `config`. */
export class SettingsStore {
  constructor(
    private readonly db: SqlDriver,
    private readonly now: () => string,
  ) {}

  /** Relu à chaque appel : un réglage modifié par l'autre application (PWA ou poste caisse, même base) s'applique aussitôt. */
  get(): Settings {
    const r = this.db.get<{ value: string }>("SELECT value FROM config WHERE key = 'settings'");
    return merge(DEFAULT_SETTINGS, r ? (JSON.parse(r.value) as Partial<Settings>) : {});
  }

  update(patch: Partial<Settings>, actor: string): Settings {
    const next = merge(this.get(), patch);
    validate(next);
    this.db.run(
      `INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('settings', ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      [JSON.stringify(next), this.now(), actor],
    );
    return next;
  }
}

function merge(base: Settings, patch: Partial<Settings>): Settings {
  return {
    ...base,
    ...patch,
    establishment: { ...base.establishment, ...patch.establishment },
    vat: { ...base.vat, ...patch.vat },
    printer: { ...base.printer, ...patch.printer },
    operators: { ...base.operators, ...patch.operators },
  };
}

function validate(s: Settings): void {
  if (!s.establishment.name.trim()) throw new SettingsError("Le nom de l'établissement est obligatoire");
  const logo = s.establishment.logo;
  if (logo && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo) || logo.length > 200_000)) throw new SettingsError("Logo invalide : image PNG, JPG ou WebP de 150 Ko au maximum");
  if (!["disabled", "optional", "mandatory"].includes(s.vat.mode)) throw new SettingsError("Mode de TVA inconnu");
  if (!Number.isInteger(s.vat.defaultRateBp) || s.vat.defaultRateBp < 0 || s.vat.defaultRateBp > 10000) throw new SettingsError("Taux de TVA invalide");
  if (!["TTC", "HT"].includes(s.vat.priceMode)) throw new SettingsError("Prix TTC ou HT");
  if (![32, 42, 48].includes(s.receiptWidth)) throw new SettingsError("Largeur de ticket : 32, 42 ou 48 colonnes");
  if (!/^\d{2}:\d{2}$/.test(s.businessDayCutoff)) throw new SettingsError("Heure de coupure invalide (HH:mm)");
  if (!Number.isInteger(s.cashRoundingStep) || s.cashRoundingStep < 1 || s.cashRoundingStep > 100) throw new SettingsError("Pas d'arrondi invalide");
  if (!Number.isInteger(s.mobileApprovalThreshold) || s.mobileApprovalThreshold < 0) throw new SettingsError("Seuil mobile money invalide");
  if (!Number.isInteger(s.discountApprovalPercent) || s.discountApprovalPercent < 0 || s.discountApprovalPercent > 100) throw new SettingsError("Seuil de remise invalide (0 à 100 %)");
  if (!Number.isInteger(s.varianceThreshold) || s.varianceThreshold < 0) throw new SettingsError("Seuil d'écart invalide");
  for (const [d, n] of Object.entries(s.usualOpening)) if (!Number.isInteger(Number(d)) || Number(d) <= 0 || !Number.isInteger(n) || n < 0) throw new SettingsError("Fond habituel invalide");
  if (![0, 2, 16, 19, "ascii"].includes(s.printer.codePage)) throw new SettingsError("Table de caractères inconnue");
  if (!["classic", "brand", "compact", "call", "frame"].includes(s.printer.style)) throw new SettingsError("Modèle de ticket inconnu");
  if (!Number.isInteger(s.printer.logoGap) || s.printer.logoGap < 0 || s.printer.logoGap > 40) throw new SettingsError("Espace sous le logo : 0 à 40 points");
  if (!Number.isInteger(s.printer.logoSize) || s.printer.logoSize < 30 || s.printer.logoSize > 100) throw new SettingsError("Taille du logo : 30 à 100 %");
  if (![0, 1].includes(s.printer.drawerPin)) throw new SettingsError("Broche de tiroir inconnue");
  if (!Number.isInteger(s.operators.pwaIdleDays) || s.operators.pwaIdleDays < 1 || s.operators.pwaIdleDays > 365) throw new SettingsError("Durée de connexion de la PWA : 1 à 365 jours");
  if (typeof s.printer.name !== "string" || s.printer.name.length > 200) throw new SettingsError("Nom d'imprimante invalide");
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone: s.timeZone });
  } catch {
    throw new SettingsError("Fuseau horaire inconnu");
  }
}
