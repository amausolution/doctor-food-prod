/**
 * Ticket de caisse pour imprimante thermique 58 mm (32 colonnes) ou 80 mm (42/48 colonnes).
 * Fonctions pures : texte en entrée → lignes et octets ESC/POS en sortie (voir specs/12-paiements-fcfa.md).
 */
import { hasRealReference } from "./mobileMoney.js";

export interface ReceiptLine {
  id: string;
  parentId?: string | null;
  kind: "item" | "modifier" | "supplement" | "menu_component";
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  vatRateBp: number;
  vatAmount: number;
  allocatedShare?: number | null;
}

export interface ReceiptPayment {
  method: "cash" | "mobile_money";
  provider?: string | null;
  reference?: string | null;
  amount: number;
  tendered?: number | null;
  change?: number | null;
}

export interface ReceiptData {
  establishment: { name: string; address?: string; phone?: string; ninea?: string; rccm?: string };
  ticketNumber: string;
  callNumber?: number | null;
  /** Instant en ISO 8601 UTC. */
  at: string;
  timeZone: string;
  operator: string;
  channel: "counter" | "phone" | "kiosk" | "web" | "delivery_partner";
  serviceType: "dine_in" | "takeaway" | "delivery" | "drive";
  customer?: { name?: string | null; phone?: string | null; address?: string | null } | null;
  lines: ReceiptLine[];
  total: number;
  roundingAdjustment?: number;
  /** Remise accordée (déjà déduite de `total`). */
  discount?: number;
  /** Faux si la TVA est désactivée : aucune ligne de TVA n'est imprimée. */
  vatApplied: boolean;
  payments: ReceiptPayment[];
  footer?: string;
  /** Duplicata : mention « DUPLICATA » en tête. */
  duplicate?: boolean;
}

const SERVICE_LABEL: Record<ReceiptData["serviceType"], string> = {
  dine_in: "Sur place",
  takeaway: "À emporter",
  delivery: "Livraison",
  drive: "Drive",
};
const PROVIDER_LABEL: Record<string, string> = { wave: "Wave", orange_money: "Orange Money", free_money: "Free Money" };

/** « 12 500 » avec espaces simples (les imprimantes thermiques n'affichent pas l'espace insécable). */
export function ticketMoney(n: number): string {
  const sign = n < 0 ? "-" : "";
  return sign + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function centered(text: string, width: number): string {
  const t = text.length > width ? text.slice(0, width) : text;
  return " ".repeat(Math.floor((width - t.length) / 2)) + t;
}

/** Coupe un texte en lignes de `width` caractères au plus, aux espaces quand c'est possible. */
export function wrap(text: string, width: number): string[] {
  if (width < 1) throw new Error("Largeur invalide");
  const out: string[] = [];
  for (const para of text.split("\n")) {
    const start = out.length;
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (word.length > width) {
        if (line) out.push(line);
        for (let i = 0; i < word.length; i += width) out.push(word.slice(i, i + width));
        line = "";
        continue;
      }
      if (line === "") line = word;
      else if (line.length + 1 + word.length <= width) line += " " + word;
      else {
        out.push(line);
        line = word;
      }
    }
    if (line !== "" || out.length === start) out.push(line); // pas de ligne vide parasite après un mot coupé
  }
  return out;
}

/** Texte à gauche, montant à droite ; le texte long passe à la ligne suivante sans jamais écraser le montant. */
export function row(left: string, right: string, width: number): string[] {
  const free = width - right.length - 1;
  const parts = wrap(left, Math.max(1, free));
  const last = parts.length - 1;
  return parts.map((p, i) => (i === last ? p + " ".repeat(Math.max(1, width - p.length - right.length)) + right : p));
}

/** Ligne d'article : quantité en colonne fixe, nom à retrait suspendu, montant aligné à droite. */
export function itemRow(qty: number, name: string, amount: string, width: number): string[] {
  const prefix = `${qty} x `;
  const indent = " ".repeat(prefix.length);
  const free = Math.max(1, width - prefix.length - amount.length - 1);
  const parts = wrap(name, free);
  const last = parts.length - 1;
  return parts.map((p, i) => {
    const head = i === 0 ? prefix : indent;
    return i === last ? head + p + " ".repeat(Math.max(1, width - head.length - p.length - amount.length)) + amount : head + p;
  });
}

function localDateTime(iso: string, timeZone: string): string {
  const f = new Intl.DateTimeFormat("fr-FR", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return f.format(new Date(iso)).replace(",", "");
}

export function renderReceipt(d: ReceiptData, width = 32): string[] {
  const dash = "-".repeat(width);
  const out: string[] = [];
  if (d.duplicate) out.push(centered("*** DUPLICATA ***", width));
  out.push(...wrap(d.establishment.name, width).map((l) => centered(l, width)));
  for (const f of [d.establishment.address, d.establishment.phone ? `Tel ${d.establishment.phone}` : undefined]) {
    if (f) out.push(...wrap(f, width).map((l) => centered(l, width)));
  }
  // NINEA et RCCM sur des lignes séparées : un numéro ne doit jamais être coupé de son libellé.
  for (const id of [d.establishment.ninea ? `NINEA ${d.establishment.ninea}` : "", d.establishment.rccm ? `RCCM ${d.establishment.rccm}` : ""]) {
    if (id) out.push(...wrap(id, width).map((l) => centered(l, width)));
  }
  out.push(dash);
  out.push(...row(`Ticket ${d.ticketNumber}`, d.callNumber ? `N° ${d.callNumber}` : "", width));
  out.push(...row(localDateTime(d.at, d.timeZone), `${SERVICE_LABEL[d.serviceType]}${d.channel === "phone" ? " (tél.)" : ""}`, width));
  if (d.operator) out.push(...wrap(`Caissier : ${d.operator}`, width));
  if (d.customer && (d.customer.name || d.customer.phone || d.customer.address)) {
    for (const c of [d.customer.name, d.customer.phone, d.customer.address]) if (c) out.push(...wrap(c, width));
  }
  out.push(dash);

  const children = new Map<string, ReceiptLine[]>();
  for (const l of d.lines) if (l.parentId) children.set(l.parentId, [...(children.get(l.parentId) ?? []), l]);
  for (const l of d.lines.filter((x) => !x.parentId)) {
    out.push(...itemRow(l.qty, l.name, ticketMoney(l.lineTotal), width));
    for (const c of children.get(l.id) ?? []) {
      if (c.kind === "menu_component") out.push(...wrap(`  - ${c.name}`, width));
      else out.push(...row(`  ${c.kind === "supplement" ? "+" : c.lineTotal > 0 ? "+" : "-"} ${c.name}`, c.lineTotal > 0 ? ticketMoney(c.lineTotal) : "", width));
      for (const g of children.get(c.id) ?? []) out.push(...row(`    ${g.lineTotal > 0 ? "+" : "-"} ${g.name}`, g.lineTotal > 0 ? ticketMoney(g.lineTotal) : "", width));
    }
  }
  out.push(dash);
  if (d.discount) {
    out.push(...row("Sous-total", ticketMoney(d.total + d.discount), width));
    out.push(...row("Remise", `- ${ticketMoney(d.discount)}`, width));
  }
  if (d.roundingAdjustment) out.push(...row("Arrondi", ticketMoney(d.roundingAdjustment), width));
  out.push(...row("TOTAL FCFA", ticketMoney(d.total + (d.roundingAdjustment ?? 0)), width));

  if (d.vatApplied) {
    const byRate = new Map<number, { ttc: number; vat: number }>();
    for (const l of d.lines) {
      const payable = l.kind === "menu_component" ? (l.allocatedShare ?? 0) : l.lineTotal;
      if (payable === 0 && l.vatAmount === 0) continue;
      const cur = byRate.get(l.vatRateBp) ?? { ttc: 0, vat: 0 };
      byRate.set(l.vatRateBp, { ttc: cur.ttc + payable, vat: cur.vat + l.vatAmount });
    }
    if (d.discount && byRate.size > 0) {
      // la remise réduit la base taxable au prorata ; le dernier taux absorbe l'arrondi pour retomber exactement sur le total
      const gross = [...byRate.values()].reduce((n, v) => n + v.ttc, 0);
      const rates = [...byRate.keys()].sort((a, b) => a - b);
      let ttcLeft = d.total;
      rates.forEach((bp, i) => {
        const v = byRate.get(bp)!;
        const ttc = i === rates.length - 1 ? ttcLeft : Math.round((v.ttc * d.total) / gross);
        ttcLeft -= ttc;
        byRate.set(bp, { ttc, vat: Math.round((v.vat * ttc) / (v.ttc || 1)) });
      });
    }
    if (byRate.size > 0) {
      out.push(dash);
      for (const [bp, v] of [...byRate].sort((a, b) => a[0] - b[0])) {
        out.push(...row(`HT ${bp / 100} %`, ticketMoney(v.ttc - v.vat), width));
        out.push(...row(`TVA ${bp / 100} %`, ticketMoney(v.vat), width));
      }
    }
  }

  out.push(dash);
  for (const p of d.payments) {
    const label = p.method === "cash" ? "Espèces" : (PROVIDER_LABEL[p.provider ?? ""] ?? p.provider ?? "Mobile money");
    out.push(...row(label, ticketMoney(p.amount), width));
    if (p.method === "mobile_money" && hasRealReference(p.reference)) out.push(`  Réf. ${p.reference}`);
    if (p.method === "cash" && p.tendered && p.tendered > p.amount) {
      out.push(...row("  Remis", ticketMoney(p.tendered), width));
      out.push(...row("  Rendu", ticketMoney(p.change ?? p.tendered - p.amount), width));
    }
  }
  out.push(dash);
  out.push(...wrap(d.footer ?? "Merci de votre visite !", width).map((l) => centered(l, width)));
  return out;
}

/**
 * Ticket de livraison (un seul papier) : imprimé au départ, le livreur s'en sert pour trouver le client (nom, téléphone,
 * adresse, repère), encaisse le montant indiqué, puis le remet au client.
 */
export function renderDeliverySlip(d: ReceiptData & { rider: string; note?: string | null; paid: boolean; duplicate?: boolean }, width = 32): string[] {
  const dash = "-".repeat(width);
  const out: string[] = [];
  if (d.duplicate) out.push(centered("*** DUPLICATA ***", width));
  out.push(...wrap(d.establishment.name, width).map((l) => centered(l, width)));
  if (d.establishment.phone) out.push(centered(`Tel ${d.establishment.phone}`, width));
  out.push(centered("LIVRAISON", width));
  out.push(dash);
  out.push(...row(`Ticket ${d.ticketNumber}`, d.callNumber ? `N° ${d.callNumber}` : "", width));
  out.push(...wrap(localDateTime(d.at, d.timeZone), width));
  out.push(...wrap(`Livreur : ${d.rider}`, width));
  out.push(dash);
  if (d.customer?.name) out.push(...wrap(d.customer.name, width));
  if (d.customer?.phone) out.push(...wrap(`Tel : ${d.customer.phone}`, width));
  if (d.customer?.address) out.push(...wrap(d.customer.address, width));
  if (d.note) out.push(...wrap(d.note, width));
  out.push(dash);
  const children = new Map<string, ReceiptLine[]>();
  for (const l of d.lines) if (l.parentId) children.set(l.parentId, [...(children.get(l.parentId) ?? []), l]);
  for (const l of d.lines.filter((x) => !x.parentId)) {
    out.push(...itemRow(l.qty, l.name, ticketMoney(l.lineTotal), width));
    for (const c of children.get(l.id) ?? []) out.push(...wrap(`  ${c.kind === "menu_component" ? "-" : c.kind === "supplement" || c.lineTotal > 0 ? "+" : "-"} ${c.name}`, width));
  }
  out.push(dash);
  const total = d.total + (d.roundingAdjustment ?? 0);
  out.push(...row("TOTAL FCFA", ticketMoney(total), width));
  out.push(d.paid ? centered("DEJA PAYEE", width) : centered("A PAYER AU LIVREUR", width));
  out.push(dash);
  out.push(...wrap(d.footer ?? "Merci de votre commande !", width).map((l) => centered(l, width)));
  return out;
}

export interface RefundData {
  establishment: ReceiptData["establishment"];
  timeZone: string;
  /** Numéro du ticket d'origine. */
  ticketNumber: string;
  refundNumber: string;
  at: string;
  operator: string;
  approvedBy: string;
  reason: string;
  lines: { name: string; qty: number; lineTotal: number }[];
  payments: { method: "cash" | "mobile_money"; provider?: string | null; amount: number }[];
  total: number;
}

/** Ticket de remboursement (avoir) : à remettre au client avec les espèces, ou à conserver pour un remboursement mobile money. */
export function renderRefund(d: RefundData, width = 32): string[] {
  const dash = "-".repeat(width);
  const out: string[] = [];
  out.push(...wrap(d.establishment.name, width).map((l) => centered(l, width)));
  for (const id of [d.establishment.ninea ? `NINEA ${d.establishment.ninea}` : "", d.establishment.rccm ? `RCCM ${d.establishment.rccm}` : ""]) if (id) out.push(...wrap(id, width).map((l) => centered(l, width)));
  out.push(dash, centered("REMBOURSEMENT", width), dash);
  out.push(...row(`Avoir ${d.refundNumber}`, "", width), ...row(`Ticket ${d.ticketNumber}`, "", width), localDateTime(d.at, d.timeZone));
  out.push(...row("Opérateur", d.operator, width), ...row("Autorisé par", d.approvedBy, width), dash);
  for (const l of d.lines) out.push(...itemRow(l.qty, l.name, ticketMoney(l.lineTotal), width));
  out.push(dash, ...row("TOTAL REMBOURSÉ", ticketMoney(d.total), width), dash);
  for (const p of d.payments) out.push(...row(p.method === "cash" ? "Espèces rendues" : `${PROVIDER_LABEL[p.provider ?? ""] ?? p.provider ?? "Mobile money"} (à renvoyer)`, ticketMoney(p.amount), width));
  out.push(dash, ...wrap(`Motif : ${d.reason}`, width), dash);
  return out;
}

export interface ZData {
  /** « X » : point en cours de service ; « P » : fiche de fermeture provisoire (en attente de validation, sans numéro de Z) ; « Z » : Z définitif. */
  kind?: "X" | "P" | "Z";
  establishment: { name: string };
  number: number;
  businessDay: string;
  operator: string;
  openedAt: string;
  closedAt: string;
  timeZone: string;
  openingFloat: number;
  salesCount: number;
  salesTotal: number;
  cashSales: number;
  cashIn: number;
  cashOut: number;
  cashRoundingAdjustment: number;
  expectedCash: number;
  countedCash: number;
  variance: number;
  varianceReason?: string;
  mobileByProvider: Record<string, number>;
  noSaleCount: number;
  /** Ventes par vendeur (affiché seulement s'il y a plusieurs vendeurs). */
  sellers?: { name: string; count: number; total: number }[];
  /** Nom du manager qui a validé la fermeture. */
  approvedBy?: string;
  discountsTotal?: number;
  refundsCount?: number;
  refundsTotal?: number;
  cashRefunds?: number;
  mobileRefundsByProvider?: Record<string, number>;
}

export function renderZ(z: ZData, width = 32): string[] {
  const dash = "-".repeat(width);
  const out: string[] = [];
  out.push(...wrap(z.establishment.name, width).map((l) => centered(l, width)));
  const isX = z.kind === "X";
  const isP = z.kind === "P";
  out.push(centered(isX ? "X DE CAISSE" : isP ? "FERMETURE DE CAISSE" : `Z DE CAISSE N° ${z.number}`, width));
  if (isX) out.push(centered("(point en cours, sans clôture)", width));
  if (isP) out.push(centered("NON VALIDÉE : en attente", width), centered("de la validation d'un manager", width));
  out.push(dash);
  out.push(...row("Journée", z.businessDay, width), ...row("Opérateur", z.operator, width));
  out.push(...row("Ouverture", localDateTime(z.openedAt, z.timeZone), width), ...row(isX ? "Édité le" : "Clôture", localDateTime(z.closedAt, z.timeZone), width), dash);
  out.push(...row("Tickets", String(z.salesCount), width), ...row("Chiffre d'affaires", ticketMoney(z.salesTotal), width), dash);
  out.push(...row("Ventes espèces", ticketMoney(z.cashSales), width));
  for (const [p, v] of Object.entries(z.mobileByProvider)) out.push(...row(PROVIDER_LABEL[p] ?? p, ticketMoney(v), width));
  if (z.cashRoundingAdjustment) out.push(...row("Arrondis espèces", ticketMoney(z.cashRoundingAdjustment), width));
  if (z.discountsTotal) out.push(...row("Remises accordées", ticketMoney(z.discountsTotal), width));
  if (z.refundsCount) {
    out.push(dash, ...row(`Remboursements (${z.refundsCount})`, `- ${ticketMoney(z.refundsTotal ?? 0)}`, width));
    if (z.cashRefunds) out.push(...row("  dont espèces", ticketMoney(z.cashRefunds), width));
    for (const [p, v] of Object.entries(z.mobileRefundsByProvider ?? {})) out.push(...row(`  dont ${PROVIDER_LABEL[p] ?? p}`, ticketMoney(v), width));
    out.push(...row("Ventes nettes", ticketMoney(z.salesTotal - (z.refundsTotal ?? 0)), width));
  }
  out.push(dash, ...row("Fond de caisse", ticketMoney(z.openingFloat), width), ...row("Entrées", ticketMoney(z.cashIn), width), ...row("Sorties", ticketMoney(z.cashOut), width));
  if (z.cashRefunds) out.push(...row("Remb. espèces", ticketMoney(z.cashRefunds), width));
  out.push(...row(isX ? "Espèces en tiroir (théorique)" : "Espèces attendues", ticketMoney(z.expectedCash), width));
  if (!isX) {
    out.push(...row("Espèces comptées", ticketMoney(z.countedCash), width));
    out.push(...row("ÉCART", ticketMoney(z.variance), width));
    if (z.varianceReason) out.push(...wrap(`Motif : ${z.varianceReason}`, width));
  }
  out.push(...row("Ouvertures tiroir (no sale)", String(z.noSaleCount), width), dash);
  if (z.sellers && z.sellers.length > 1) {
    out.push("VENTES PAR VENDEUR");
    for (const s of z.sellers) out.push(...row(`${s.name} (${s.count})`, ticketMoney(s.total), width));
    out.push(dash);
  }
  if (!isX && z.approvedBy) out.push(...row("Fermeture validée par", z.approvedBy, width), dash);
  return out;
}

// ───────────────────────── ESC/POS ─────────────────────────

const CP858: Record<string, number> = {
  "Ç": 0x80, "ü": 0x81, "é": 0x82, "â": 0x83, "ä": 0x84, "à": 0x85, "å": 0x86, "ç": 0x87, "ê": 0x88, "ë": 0x89, "è": 0x8a, "ï": 0x8b, "î": 0x8c, "ì": 0x8d,
  "Ä": 0x8e, "Å": 0x8f, "É": 0x90, "æ": 0x91, "Æ": 0x92, "ô": 0x93, "ö": 0x94, "ò": 0x95, "û": 0x96, "ù": 0x97, "ÿ": 0x98, "Ö": 0x99, "Ü": 0x9a, "ø": 0x9b,
  "£": 0x9c, "Ø": 0x9d, "×": 0x9e, "á": 0xa0, "í": 0xa1, "ó": 0xa2, "ú": 0xa3, "ñ": 0xa4, "Ñ": 0xa5, "ª": 0xa6, "º": 0xa7, "¿": 0xa8, "®": 0xa9, "¬": 0xaa,
  "½": 0xab, "¼": 0xac, "¡": 0xad, "«": 0xae, "»": 0xaf, "Á": 0xb5, "Â": 0xb6, "À": 0xb7, "©": 0xb8, "¢": 0xbd, "¥": 0xbe, "ã": 0xc6, "Ã": 0xc7, "€": 0xd5,
  "Ê": 0xd2, "Ë": 0xd3, "È": 0xd4, "Í": 0xd6, "Î": 0xd7, "Ï": 0xd8, "Ó": 0xe0, "ß": 0xe1, "Ô": 0xe2, "Ò": 0xe3, "õ": 0xe4, "Õ": 0xe5, "Ú": 0xe9, "Û": 0xea,
  "Ù": 0xeb, "ý": 0xec, "Ý": 0xed, "°": 0xf8, "·": 0xfa, "²": 0xfd,
};
const SUBSTITUTES: Record<string, string> = { "’": "'", "‘": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "...", " ": " ", " ": " " };

/** CP850 = CP858 sauf « € » (0xD5 y est « ı ») ; CP437 n'a pas les majuscules accentuées françaises (À, È, Ê, Ô…). */
const CP850: Record<string, number> = Object.fromEntries(Object.entries(CP858).filter(([c]) => c !== "€"));
const CP437: Record<string, number> = Object.fromEntries(Object.entries(CP858).filter(([, b]) => b < 0xb5 && b !== 0x9d && b !== 0x9b && b !== 0x9e && b !== 0xa9 && b !== 0xb8).concat([["¢", 0x9b], ["¥", 0x9d], ["ß", 0xe1], ["°", 0xf8], ["·", 0xfa], ["²", 0xfd]]));
/** Windows-1252 (ESC t 16 sur la plupart des Xprinter / Epson) : Latin-1 + « € » en 0x80, « œ » en 0x9C. */
const WPC1252 = (c: string): number | undefined => {
  const code = c.codePointAt(0)!;
  if (code >= 0xa0 && code <= 0xff) return code;
  return ({ "€": 0x80, "œ": 0x9c, "Œ": 0x8c, "Ÿ": 0x9f, "Š": 0x8a, "š": 0x9a, "Ž": 0x8e, "ž": 0x9e } as Record<string, number>)[c];
};

export type CodePage = 0 | 2 | 16 | 19 | "ascii";

/** Un caractère absent de la table : on retire son accent (« Ô » → « O », « œ » → « oe ») plutôt que d'imprimer « ? ». */
function fallback(c: string, enc: (c: string) => number | undefined): number[] {
  const plain = stripAccents(c);
  const out: number[] = [];
  for (const x of plain) {
    const code = x.codePointAt(0)!;
    out.push(code < 0x80 ? code : (enc(x) ?? 0x3f));
  }
  return out;
}

/** Encode du texte pour la table de caractères choisie sur l'imprimante (ESC t n). */
export function encodeFor(text: string, page: CodePage = 19): Uint8Array {
  const enc = page === 16 ? WPC1252 : page === 2 ? (c: string) => CP850[c] : page === 0 ? (c: string) => CP437[c] : page === "ascii" ? () => undefined : (c: string) => CP858[c];
  const bytes: number[] = [];
  for (const raw of text) {
    const ch = SUBSTITUTES[raw] ?? raw;
    for (const c of ch) {
      const code = c.codePointAt(0)!;
      if (code < 0x80) bytes.push(code);
      else {
        const b = enc(c);
        if (b !== undefined) bytes.push(b);
        else bytes.push(...fallback(c, enc));
      }
    }
  }
  return Uint8Array.from(bytes);
}

/** Encode du texte en CP858 (jeu de caractères Europe de l'Ouest des imprimantes ESC/POS). */
export function encodeCp858(text: string): Uint8Array {
  return encodeFor(text, 19);
}

export interface EscPosOptions {
  /** Coupe partielle en fin de ticket (défaut oui). */
  cut?: boolean;
  /** Impulsion d'ouverture du tiroir branché sur l'imprimante (ESC p). */
  openDrawer?: boolean;
  /** Lignes vides avant la coupe. */
  feed?: number;
  /**
   * Table de caractères de l'imprimante (ESC t n) : 19 = CP858 (défaut), 2 = CP850, 16 = Windows-1252, 0 = CP437 ;
   * « ascii » = accents retirés (marche sur toutes les imprimantes).
   */
  codePage?: CodePage;
  /** Broche du tiroir : 0 (la plupart) ou 1. */
  drawerPin?: 0 | 1;
  /**
   * Modèle de ticket : « classic » (texte, TOTAL en gras), « brand » (logo en tête si fourni, nom de l'établissement et TOTAL en grand),
   * « compact » (moins de papier : une seule ligne blanche avant la coupe, TOTAL en gras),
   * « call » (numéro d'appel en très grand en tête, pour appeler le client), « frame » (en-tête et TOTAL encadrés de filets).
   */
  style?: "classic" | "brand" | "compact" | "call" | "frame";
  /** Logo déjà converti en image ESC/POS (voir `rasterLogo` côté serveur), imprimé en tête avec le style « brand ». */
  logo?: Uint8Array;
}

/** « é » → « e » : pour les imprimantes dont la table de caractères est inconnue. */
export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/œ/g, "oe").replace(/Œ/g, "OE").replace(/€/g, "EUR");
}

export const drawerPulse = (pin: 0 | 1 = 0): Uint8Array => Uint8Array.from([0x1b, 0x70, pin, 0x19, 0xfa]);

/** Impulsion d'ouverture du tiroir-caisse : ESC p 0 (broche 2) 25 (50 ms) 250 (500 ms). */
export const DRAWER_PULSE = Uint8Array.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

/** Un bloc d'aperçu à l'écran : reproduit la mise en forme que `escposReceipt` envoie à l'imprimante. */
export interface TicketBlock {
  text: string;
  /** « normal », « bold » (gras), « big » (gras, double hauteur), « huge » (numéro d'appel, 4×). */
  weight: "normal" | "bold" | "big" | "huge";
  center?: boolean;
  /** Ligne vide ou filet décoratif (modèle « cadre »). */
  rule?: boolean;
  /** Emplacement du logo (modèle « marque »). */
  logo?: boolean;
}

/** Même logique que `escposReceipt`, mais renvoie des blocs affichables (aperçu « Voir le ticket » et réglages d'imprimante). */
export function ticketBlocks(lines: readonly string[], style: "classic" | "brand" | "compact" | "call" | "frame" = "classic", withLogo = true): TicketBlock[] {
  const out: TicketBlock[] = [];
  if (style === "brand" && withLogo) out.push({ text: "", weight: "normal", logo: true });
  if (style === "call") {
    const m = lines.map((l) => /N° (\d+)\s*$/.exec(l)).find(Boolean);
    if (m) out.push({ text: `N° ${m[1]}`, weight: "huge", center: true });
  }
  const firstDash = lines.find((l) => /^-{8,}$/.test(l.trim()));
  const rule = firstDash ? firstDash.trim().length : 32;
  const filet = () => out.push({ text: "=".repeat(rule), weight: "normal", rule: true });
  let inHeader = style === "brand";
  if (style === "frame") filet();
  for (const l of lines) {
    const isDash = /^-{8,}$/.test(l.trim());
    if (isDash) inHeader = false;
    const isTotal = l.startsWith("TOTAL FCFA") || l.includes("A PAYER AU LIVREUR") || l.includes("DEJA PAYEE");
    if (style === "frame" && isTotal) filet();
    const weight = isTotal ? (style === "brand" ? "big" : "bold") : inHeader && l.trim() !== "" && !l.includes("DUPLICATA") ? "big" : "normal";
    out.push({ text: l, weight });
    if (style === "frame" && (isTotal || (isDash && firstDash === l))) filet();
  }
  return out;
}

export function escposReceipt(lines: readonly string[], opts: EscPosOptions = {}): Uint8Array {
  const page = opts.codePage ?? 19;
  const style = opts.style ?? "classic";
  // ESC @ (init), puis ESC t n (table de caractères) sauf en mode sans accents
  // FS . : quitte le mode chinois (activé d'usine sur beaucoup d'imprimantes asiatiques : les accents y sortent en idéogrammes) ;
  // ESC R 0 : jeu international « USA » (le jeu « France » remplace @ [ \\ ] { } par d'autres signes)
  const parts: Uint8Array[] = [Uint8Array.from(page === "ascii" ? [0x1b, 0x40, 0x1c, 0x2e, 0x1b, 0x52, 0x00] : [0x1b, 0x40, 0x1c, 0x2e, 0x1b, 0x52, 0x00, 0x1b, 0x74, page])];
  const encode = (t: string) => encodeFor(page === "ascii" ? stripAccents(t) : t, page);
  // tout le ticket est centré sur le papier (ESC a 1) : un ticket de 32 colonnes sur du papier de 80 mm ne reste plus collé à gauche
  parts.push(Uint8Array.from([0x1b, 0x61, 0x01]));
  if (style === "brand" && opts.logo) parts.push(opts.logo);
  if (style === "call") {
    // numéro d'appel (ligne « Ticket … N° 12 ») : imprimé centré en très grand (4×) avant le reste
    const m = lines.map((l) => /N° (\d+)\s*$/.exec(l)).find(Boolean);
    if (m) {
      const n = encode(`N° ${m[1]}`);
      parts.push(Uint8Array.from([0x1b, 0x45, 0x01, 0x1d, 0x21, 0x33]), n, Uint8Array.from([0x0a, 0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00, 0x0a]));
    }
  }
  const firstDash = lines.find((l) => /^-{8,}$/.test(l.trim()));
  const rule = firstDash ? firstDash.trim().length : 32;
  const big = Uint8Array.from([0x1b, 0x45, 0x01, 0x1d, 0x21, 0x01]); // gras + double hauteur
  const bold = Uint8Array.from([0x1b, 0x45, 0x01]);
  const plain = Uint8Array.from([0x1b, 0x45, 0x00, 0x1d, 0x21, 0x00]);
  const filet = () => parts.push(encode("=".repeat(rule)), Uint8Array.from([0x0a]));
  let inHeader = style === "brand"; // le nom de l'établissement (avant le premier trait) est imprimé en grand
  if (style === "frame") filet();
  for (const l of lines) {
    const isDash = /^-{8,}$/.test(l.trim());
    if (isDash) inHeader = false;
    const isTotal = l.startsWith("TOTAL FCFA") || l.includes("A PAYER AU LIVREUR") || l.includes("DEJA PAYEE");
    if (style === "frame" && isTotal) filet();
    const emphasis = isTotal ? (style === "brand" ? big : bold) : inHeader && l.trim() !== "" && !l.includes("DUPLICATA") ? big : null;
    if (emphasis) parts.push(emphasis);
    // chaque ligne garde la largeur du ticket (espaces en fin) : centrées une à une, les colonnes restent alignées
    parts.push(encode(l.length < rule ? l.padEnd(rule) : l), Uint8Array.from([0x0a]));
    if (emphasis) parts.push(plain);
    if (style === "frame" && (isTotal || isDash && firstDash === l)) filet();
  }
  // Marge avant la coupe : la lame est plusieurs millimètres au-dessus de la tête d'impression,
  // il faut avancer assez pour que la dernière ligne passe la lame.
  parts.push(Uint8Array.from(new Array(opts.feed ?? (style === "compact" ? 3 : 4)).fill(0x0a)));
  if (opts.openDrawer) parts.push(drawerPulse(opts.drawerPin ?? 0));
  // GS V 66 n : avance jusqu'à la position de coupe (+ n points) puis coupe partielle,
  // pour ne jamais couper le bas du ticket.
  if (opts.cut !== false) parts.push(Uint8Array.from([0x1d, 0x56, 0x42, 0x10]));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
