import { fcfa, MoneyError } from "./money.js";

/** Référence normalisée : majuscules, sans espaces ni tirets (« tx 12-ab » → « TX12AB »). */
export function normalizeReference(ref: string): string {
  return ref.toUpperCase().replace(/[\s\-_.]/g, "");
}

/**
 * Lit un montant FCFA issu d'un relevé : « 12 500 », « 12.500 », « 12,500 », « 12500,00 ».
 * Refuse les vraies décimales (« 12,50 ») : le FCFA n'en a pas.
 */
export function parseFcfaAmount(raw: string): number {
  let s = raw.trim().replace(/ | |\s/g, "").replace(/(FCFA|XOF|CFA|F)$/i, "");
  const dec = /[.,](\d{1,2})$/.exec(s);
  if (dec && dec[1] !== undefined && /^0+$/.test(dec[1])) s = s.slice(0, s.length - dec[0].length);
  else if (dec && dec[1] !== undefined && dec[1].length !== 3) throw new MoneyError(`Montant non entier : ${raw}`);
  s = s.replace(/[.,]/g, "");
  if (!/^-?\d+$/.test(s)) throw new MoneyError(`Montant illisible : ${raw}`);
  return fcfa(Number(s));
}

export interface StatementRow {
  reference: string;
  amount: number;
  paidAt: string | null;
}

export class StatementParseError extends Error {}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

/** Importe un relevé d'opérateur (CSV) : colonnes indiquées par leur nom d'en-tête. */
export function parseStatementCsv(
  text: string,
  cols: { reference: string; amount: string; date?: string },
  delimiter = ";",
): StatementRow[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) throw new StatementParseError("Relevé vide");
  const header = parseCsvLine(lines[0]!, delimiter).map((h) => h.toLowerCase());
  const idx = (name: string) => header.indexOf(name.toLowerCase());
  const iRef = idx(cols.reference);
  const iAmt = idx(cols.amount);
  const iDate = cols.date ? idx(cols.date) : -1;
  if (iRef < 0 || iAmt < 0) throw new StatementParseError(`Colonnes introuvables : ${cols.reference} / ${cols.amount}`);
  const rows: StatementRow[] = [];
  lines.slice(1).forEach((line, n) => {
    const f = parseCsvLine(line, delimiter);
    const reference = (f[iRef] ?? "").trim();
    if (!reference) throw new StatementParseError(`Ligne ${n + 2} : référence vide`);
    try {
      rows.push({ reference, amount: parseFcfaAmount(f[iAmt] ?? ""), paidAt: iDate >= 0 ? (f[iDate] ?? null) || null : null });
    } catch (e) {
      throw new StatementParseError(`Ligne ${n + 2} : ${(e as Error).message}`);
    }
  });
  return rows;
}

export interface PaymentToMatch {
  id: string;
  provider: string;
  reference: string;
  amount: number;
}
export interface StatementLine {
  id: string;
  provider: string;
  reference: string;
  amount: number;
}
export interface ReconcileResult {
  matched: { paymentId: string; lineId: string }[];
  /** Même référence, montant différent : litige. */
  mismatched: { paymentId: string; lineId: string; expected: number; actual: number }[];
  /** Paiements saisis à la caisse mais absents du relevé. */
  unmatchedPayments: string[];
  /** Lignes du relevé sans paiement correspondant en caisse. */
  unmatchedLines: string[];
}

/** Rapproche paiements de caisse et relevé : par opérateur + référence normalisée, puis montant. */
export function reconcileMobile(payments: readonly PaymentToMatch[], lines: readonly StatementLine[]): ReconcileResult {
  const key = (p: string, r: string) => `${p}::${normalizeReference(r)}`;
  const byKey = new Map<string, StatementLine>();
  for (const l of lines) byKey.set(key(l.provider, l.reference), l);
  const used = new Set<string>();
  const out: ReconcileResult = { matched: [], mismatched: [], unmatchedPayments: [], unmatchedLines: [] };
  for (const p of payments) {
    const l = byKey.get(key(p.provider, p.reference));
    if (!l || used.has(l.id)) {
      out.unmatchedPayments.push(p.id);
      continue;
    }
    used.add(l.id);
    if (l.amount === p.amount) out.matched.push({ paymentId: p.id, lineId: l.id });
    else out.mismatched.push({ paymentId: p.id, lineId: l.id, expected: p.amount, actual: l.amount });
  }
  out.unmatchedLines = lines.filter((l) => !used.has(l.id)).map((l) => l.id);
  return out;
}

/** Préfixe des références générées quand le caissier n'en saisit pas (référence facultative). */
export const NO_REFERENCE_PREFIX = "SANS-REF-";
export const hasRealReference = (ref?: string | null): ref is string => Boolean(ref) && !ref!.startsWith(NO_REFERENCE_PREFIX);
