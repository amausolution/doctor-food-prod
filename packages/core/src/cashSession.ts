import { countTotal } from "./cash.js";
import { fcfa } from "./money.js";
import { normalizeReference } from "./mobileMoney.js";

/**
 * Machine à états de la session de caisse (voir fastfood/specs/02-caisse.md).
 * Logique pure : aucun accès disque ni horloge. L'état est reconstruit en rejouant des événements.
 *
 * Règles garanties ici :
 *  - aucune vente sans session ouverte ;
 *  - clôture refusée s'il reste des commandes en attente de paiement ;
 *  - écart de caisse au-delà du seuil : justification obligatoire ;
 *  - mouvements de caisse et « No sale » : motif + approbation manager/admin ;
 *  - références mobile money uniques dans la session.
 */

export type Role = "admin" | "manager" | "cashier" | "kitchen" | "accountant";
export interface Approver {
  userId: string;
  role: Role;
}
export type PaymentMethod = "cash" | "mobile_money";

export interface PaymentInput {
  method: PaymentMethod;
  /** Montant imputé sur la commande (net du rendu monnaie). */
  amount: number;
  /** Mobile money : opérateur (wave, orange_money…) et référence de transaction. */
  provider?: string;
  reference?: string;
  /** Espèces : montant remis par le client (>= amount). */
  tendered?: number;
}

export type CashEvent =
  | {
      type: "opened";
      sessionId: string;
      drawerId: string;
      operatorId: string;
      at: string;
      openingFloat: number;
      openingCount?: Record<number, number>;
    }
  | { type: "order_pending"; orderId: string }
  | { type: "order_settled"; orderId: string }
  | {
      type: "sale";
      orderId: string;
      at: string;
      /** Total exact de la commande. */
      total: number;
      payments: PaymentInput[];
      /** Remise accordée (déjà déduite de `total`) : information et totaux de fin de journée. */
      discount?: number;
      /** Écart d'arrondi espèces : somme des paiements = total + roundingAdjustment. */
      roundingAdjustment?: number;
      /** Obligatoire si un paiement mobile money non vérifié dépasse le seuil. */
      approvedBy?: Approver;
    }
  | {
      type: "movement";
      id: string;
      kind: "in" | "out";
      amount: number;
      reason: string;
      at: string;
      /** Qui enregistre le mouvement (le caissier ; un manager valide ensuite les sorties). */
      approvedBy: Approver;
    }
  | {
      type: "refund";
      refundId: string;
      orderId: string;
      at: string;
      /** Montants rendus, par moyen de paiement d'origine. */
      payments: { method: PaymentMethod; provider?: string; amount: number }[];
      reason: string;
      approvedBy: Approver;
    }
  | { type: "no_sale"; reason: string; at: string; approvedBy: Approver }
  | {
      type: "closed";
      at: string;
      countedCash: number;
      closingCount?: Record<number, number>;
      varianceReason?: string;
    }
  /** Chaque fermeture est validée par un manager, sur le poste caisse (PIN) ou depuis la PWA : sans cela, pas de Z. */
  | { type: "closure_validated"; at: string; approvedBy: Approver }
  /** Un manager refuse la fermeture (écart contesté) : le caissier doit recompter. */
  | { type: "closure_refused"; at: string; reason: string; approvedBy: Approver }
  /** Nouveau comptage après un refus : remplace le comptage figé (l'ancien reste dans le journal). */
  | { type: "closure_recounted"; at: string; countedCash: number; closingCount?: Record<number, number>; varianceReason?: string };

export interface CashSessionState {
  sessionId: string;
  drawerId: string;
  operatorId: string;
  status: "open" | "closed";
  openedAt: string;
  openingFloat: number;
  salesCount: number;
  salesTotal: number;
  cashSales: number;
  cashRoundingAdjustment: number;
  cashIn: number;
  cashOut: number;
  mobileByProvider: Record<string, number>;
  mobileReferences: string[];
  /** Remises accordées à la caisse (déjà déduites de `salesTotal`). */
  discountsTotal: number;
  /** Remboursements de tickets payés (la vente reste comptée dans `salesTotal` ; le net = ventes − remboursements). */
  refundsCount: number;
  refundsTotal: number;
  cashRefunds: number;
  mobileRefundsByProvider: Record<string, number>;
  noSaleCount: number;
  pendingOrderIds: string[];
  closedAt?: string;
  countedCash?: number;
  expectedCash?: number;
  variance?: number;
  varianceReason?: string;
  /** Manager qui a validé la fermeture, et quand (absent tant que la fermeture est « à valider »). */
  closedApprovedBy?: string;
  validatedAt?: string;
  /** Motif du refus de fermeture tant que le recomptage n'a pas eu lieu. */
  closureRefusedReason?: string;
  recounts?: number;
}

export type CashErrorCode =
  | "SESSION_ALREADY_OPEN"
  | "SESSION_NOT_OPEN"
  | "INVALID_AMOUNT"
  | "COUNT_MISMATCH"
  | "PENDING_ORDERS"
  | "VARIANCE_REASON_REQUIRED"
  | "APPROVAL_REQUIRED"
  | "NOT_FOUND"
  | "ALREADY_DECIDED"
  | "REASON_REQUIRED"
  | "PAYMENT_MISMATCH"
  | "DUPLICATE_REFERENCE"
  | "INVALID_PAYMENT"
  | "RECOUNT_REQUIRED";

export class CashError extends Error {
  constructor(
    public readonly code: CashErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
  }
}

export interface CashOptions {
  /** Écart (en valeur absolue) au-delà duquel une justification est obligatoire. */
  varianceThreshold: number;
  /** Mobile money : au-delà de ce montant, un manager doit valider (0 = jamais, par défaut). */
  mobileApprovalThreshold: number;
}
export const DEFAULT_CASH_OPTIONS: CashOptions = { varianceThreshold: 500, mobileApprovalThreshold: 0 };

export function assertCanSell(state: CashSessionState | null): asserts state is CashSessionState {
  if (!state || state.status !== "open") {
    throw new CashError("SESSION_NOT_OPEN", "Aucune vente sans session de caisse ouverte");
  }
}

function requireOpen(state: CashSessionState | null): CashSessionState {
  assertCanSell(state);
  return state;
}

function requireApprover(a: Approver | undefined): void {
  if (!a || (a.role !== "manager" && a.role !== "admin")) {
    throw new CashError("APPROVAL_REQUIRED", "Approbation d'un manager ou admin requise");
  }
}

function requireReason(r: string | undefined): string {
  const v = (r ?? "").trim();
  if (!v) throw new CashError("REASON_REQUIRED", "Motif obligatoire");
  return v;
}

function positive(n: number, label: string): number {
  try {
    fcfa(n);
  } catch {
    throw new CashError("INVALID_AMOUNT", `${label} : entier FCFA requis`);
  }
  if (n <= 0) throw new CashError("INVALID_AMOUNT", `${label} : montant > 0 requis`);
  return n;
}

export function applyCashEvent(
  state: CashSessionState | null,
  e: CashEvent,
  opts: CashOptions = DEFAULT_CASH_OPTIONS,
): CashSessionState {
  switch (e.type) {
    case "opened": {
      if (state && state.status === "open") {
        throw new CashError("SESSION_ALREADY_OPEN", "Une session est déjà ouverte");
      }
      try {
        fcfa(e.openingFloat);
      } catch {
        throw new CashError("INVALID_AMOUNT", "Fond de caisse : entier FCFA requis");
      }
      if (e.openingFloat < 0) throw new CashError("INVALID_AMOUNT", "Fond de caisse négatif");
      if (e.openingCount && countTotal(e.openingCount) !== e.openingFloat) {
        throw new CashError("COUNT_MISMATCH", "Le comptage par coupures ne correspond pas au fond de caisse");
      }
      return {
        sessionId: e.sessionId,
        drawerId: e.drawerId,
        operatorId: e.operatorId,
        status: "open",
        openedAt: e.at,
        openingFloat: e.openingFloat,
        salesCount: 0,
        salesTotal: 0,
        cashSales: 0,
        cashRoundingAdjustment: 0,
        cashIn: 0,
        cashOut: 0,
        mobileByProvider: {},
        mobileReferences: [],
        discountsTotal: 0,
        refundsCount: 0,
        refundsTotal: 0,
        cashRefunds: 0,
        mobileRefundsByProvider: {},
        noSaleCount: 0,
        pendingOrderIds: [],
      };
    }
    case "order_pending": {
      const s = requireOpen(state);
      if (s.pendingOrderIds.includes(e.orderId)) return s;
      return { ...s, pendingOrderIds: [...s.pendingOrderIds, e.orderId] };
    }
    case "order_settled": {
      const s = requireOpen(state);
      return { ...s, pendingOrderIds: s.pendingOrderIds.filter((id) => id !== e.orderId) };
    }
    case "sale": {
      const s = requireOpen(state);
      positive(e.total, "Total");
      if (e.payments.length === 0) throw new CashError("INVALID_PAYMENT", "Au moins un paiement requis");
      const rounding = e.roundingAdjustment ?? 0;
      fcfa(rounding);
      let paid = 0;
      let cash = 0;
      const mobile: Record<string, number> = { ...s.mobileByProvider };
      const refs = [...s.mobileReferences];
      for (const p of e.payments) {
        positive(p.amount, "Paiement");
        paid += p.amount;
        if (p.method === "cash") {
          cash += p.amount;
          if (p.tendered !== undefined && p.tendered < p.amount) {
            throw new CashError("INVALID_PAYMENT", "Montant remis inférieur au montant dû");
          }
        } else {
          const provider = (p.provider ?? "").trim();
          const reference = (p.reference ?? "").trim();
          if (!provider || !reference) {
            throw new CashError("INVALID_PAYMENT", "Mobile money : opérateur et référence obligatoires");
          }
          // seuil à 0 = aucune validation manager pour le mobile money
          if (opts.mobileApprovalThreshold > 0 && p.amount > opts.mobileApprovalThreshold) requireApprover(e.approvedBy);
          const key = `${provider}:${normalizeReference(reference)}`;
          if (refs.includes(key)) {
            throw new CashError("DUPLICATE_REFERENCE", `Référence déjà utilisée : ${key}`);
          }
          refs.push(key);
          mobile[provider] = (mobile[provider] ?? 0) + p.amount;
        }
      }
      if (rounding !== 0 && cash === 0) {
        throw new CashError("INVALID_PAYMENT", "Arrondi autorisé uniquement avec un paiement en espèces");
      }
      if (paid !== e.total + rounding) {
        throw new CashError("PAYMENT_MISMATCH", `Paiements (${paid}) ≠ total (${e.total}) + arrondi (${rounding})`);
      }
      return {
        ...s,
        salesCount: s.salesCount + 1,
        salesTotal: s.salesTotal + e.total,
        cashSales: s.cashSales + cash,
        cashRoundingAdjustment: s.cashRoundingAdjustment + rounding,
        mobileByProvider: mobile,
        mobileReferences: refs,
        discountsTotal: s.discountsTotal + (e.discount ?? 0),
        pendingOrderIds: s.pendingOrderIds.filter((id) => id !== e.orderId),
      };
    }
    case "movement": {
      const s = requireOpen(state);
      positive(e.amount, "Mouvement");
      requireReason(e.reason);
      // pas d'approbation préalable : la sortie s'enregistre, le manager la valide ou la rejette ensuite
      if (e.kind === "out" && expectedCash(s) - e.amount < 0) {
        throw new CashError("INVALID_AMOUNT", "Sortie supérieure aux espèces théoriquement en caisse");
      }
      return e.kind === "in" ? { ...s, cashIn: s.cashIn + e.amount } : { ...s, cashOut: s.cashOut + e.amount };
    }
    case "refund": {
      const s = requireOpen(state);
      requireReason(e.reason);
      requireApprover(e.approvedBy);
      if (e.payments.length === 0) throw new CashError("INVALID_PAYMENT", "Remboursement sans montant");
      let cash = 0;
      let total = 0;
      const mobile: Record<string, number> = { ...s.mobileRefundsByProvider };
      for (const p of e.payments) {
        positive(p.amount, "Remboursement");
        total += p.amount;
        if (p.method === "cash") cash += p.amount;
        else {
          const provider = (p.provider ?? "").trim();
          if (!provider) throw new CashError("INVALID_PAYMENT", "Remboursement mobile money : opérateur obligatoire");
          mobile[provider] = (mobile[provider] ?? 0) + p.amount;
        }
      }
      if (expectedCash(s) - cash < 0) throw new CashError("INVALID_AMOUNT", "Espèces insuffisantes dans le tiroir pour ce remboursement");
      return { ...s, refundsCount: s.refundsCount + 1, refundsTotal: s.refundsTotal + total, cashRefunds: s.cashRefunds + cash, mobileRefundsByProvider: mobile };
    }
    case "no_sale": {
      const s = requireOpen(state);
      requireReason(e.reason);
      requireApprover(e.approvedBy);
      return { ...s, noSaleCount: s.noSaleCount + 1 };
    }
    case "closure_validated": {
      if (!state || state.status !== "closed") throw new CashError("SESSION_NOT_OPEN", "Seule une caisse fermée peut être validée");
      if (state.closedApprovedBy) return state; // déjà validée (poste caisse et PWA en même temps) : sans effet
      if (state.closureRefusedReason) throw new CashError("RECOUNT_REQUIRED", "Fermeture refusée : le caissier doit d'abord recompter la caisse");
      requireApprover(e.approvedBy);
      return { ...state, closedApprovedBy: e.approvedBy.userId, validatedAt: e.at };
    }
    case "closure_refused": {
      if (!state || state.status !== "closed") throw new CashError("SESSION_NOT_OPEN", "Seule une caisse fermée peut être refusée");
      if (state.closedApprovedBy) throw new CashError("SESSION_NOT_OPEN", "Fermeture déjà validée");
      requireReason(e.reason);
      requireApprover(e.approvedBy);
      return { ...state, closureRefusedReason: e.reason.trim() };
    }
    case "closure_recounted": {
      if (!state || state.status !== "closed" || state.expectedCash === undefined) throw new CashError("SESSION_NOT_OPEN", "Seule une caisse fermée peut être recomptée");
      if (state.closedApprovedBy) throw new CashError("SESSION_NOT_OPEN", "Fermeture déjà validée");
      try {
        fcfa(e.countedCash);
      } catch {
        throw new CashError("INVALID_AMOUNT", "Espèces comptées : entier FCFA requis");
      }
      if (e.countedCash < 0) throw new CashError("INVALID_AMOUNT", "Espèces comptées négatives");
      if (e.closingCount && countTotal(e.closingCount) !== e.countedCash) throw new CashError("COUNT_MISMATCH", "Le comptage par coupures ne correspond pas au total compté");
      const variance = e.countedCash - state.expectedCash;
      const reason = (e.varianceReason ?? "").trim();
      if (Math.abs(variance) > opts.varianceThreshold && !reason) throw new CashError("VARIANCE_REASON_REQUIRED", `Écart de ${variance} FCFA : justification obligatoire`);
      const { closureRefusedReason: _drop, varianceReason: _old, ...rest } = state;
      return { ...rest, countedCash: e.countedCash, variance, ...(reason ? { varianceReason: reason } : {}), recounts: (state.recounts ?? 0) + 1 };
    }
    case "closed": {
      const s = requireOpen(state);
      if (s.pendingOrderIds.length > 0) {
        throw new CashError("PENDING_ORDERS", `${s.pendingOrderIds.length} commande(s) en attente de paiement`);
      }
      try {
        fcfa(e.countedCash);
      } catch {
        throw new CashError("INVALID_AMOUNT", "Espèces comptées : entier FCFA requis");
      }
      if (e.countedCash < 0) throw new CashError("INVALID_AMOUNT", "Espèces comptées négatives");
      if (e.closingCount && countTotal(e.closingCount) !== e.countedCash) {
        throw new CashError("COUNT_MISMATCH", "Le comptage par coupures ne correspond pas au total compté");
      }
      const expected = expectedCash(s);
      const variance = e.countedCash - expected;
      const reason = (e.varianceReason ?? "").trim();
      if (Math.abs(variance) > opts.varianceThreshold && !reason) {
        throw new CashError("VARIANCE_REASON_REQUIRED", `Écart de ${variance} FCFA : justification obligatoire`);
      }
      return {
        ...s,
        status: "closed",
        closedAt: e.at,
        countedCash: e.countedCash,
        expectedCash: expected,
        variance,
        ...(reason ? { varianceReason: reason } : {}),
      };
    }
  }
}

/** Espèces théoriquement en caisse : fond + ventes espèces + entrées − sorties − remboursements en espèces. */
export function expectedCash(s: CashSessionState): number {
  return s.openingFloat + s.cashSales + s.cashIn - s.cashOut - s.cashRefunds;
}

export function replayCashEvents(events: readonly CashEvent[], opts?: CashOptions): CashSessionState | null {
  let state: CashSessionState | null = null;
  for (const e of events) state = applyCashEvent(state, e, opts);
  return state;
}

export interface ZReport {
  sessionId: string;
  drawerId: string;
  operatorId: string;
  openedAt: string;
  closedAt: string;
  openingFloat: number;
  salesCount: number;
  salesTotal: number;
  cashSales: number;
  cashRoundingAdjustment: number;
  cashIn: number;
  cashOut: number;
  expectedCash: number;
  countedCash: number;
  variance: number;
  varianceReason?: string;
  /** Manager qui a validé la fermeture (identifiant). */
  approvedBy?: string;
  mobileByProvider: Record<string, number>;
  mobileTotal: number;
  discountsTotal: number;
  refundsCount: number;
  refundsTotal: number;
  cashRefunds: number;
  mobileRefundsByProvider: Record<string, number>;
  noSaleCount: number;
}

export function buildZReport(s: CashSessionState): ZReport {
  if (s.status !== "closed" || s.closedAt === undefined || s.countedCash === undefined) {
    throw new CashError("SESSION_NOT_OPEN", "Le Z n'existe qu'après la clôture");
  }
  if (!s.closedApprovedBy) throw new CashError("APPROVAL_REQUIRED", "Le Z n'existe qu'après la validation de la fermeture par un manager");
  const mobileTotal = Object.values(s.mobileByProvider).reduce((a, b) => a + b, 0);
  return {
    sessionId: s.sessionId,
    drawerId: s.drawerId,
    operatorId: s.operatorId,
    openedAt: s.openedAt,
    closedAt: s.closedAt,
    openingFloat: s.openingFloat,
    salesCount: s.salesCount,
    salesTotal: s.salesTotal,
    cashSales: s.cashSales,
    cashRoundingAdjustment: s.cashRoundingAdjustment,
    cashIn: s.cashIn,
    cashOut: s.cashOut,
    expectedCash: s.expectedCash ?? expectedCash(s),
    countedCash: s.countedCash,
    variance: s.variance ?? 0,
    ...(s.varianceReason ? { varianceReason: s.varianceReason } : {}),
    ...(s.closedApprovedBy ? { approvedBy: s.closedApprovedBy } : {}),
    mobileByProvider: s.mobileByProvider,
    mobileTotal,
    discountsTotal: s.discountsTotal,
    refundsCount: s.refundsCount,
    refundsTotal: s.refundsTotal,
    cashRefunds: s.cashRefunds,
    mobileRefundsByProvider: s.mobileRefundsByProvider,
    noSaleCount: s.noSaleCount,
  };
}
