import {
  consumptionForCart,
  CashError,
  priceCart,
  type Approver,
  type CartLine,
  type Channel,
  type PaymentInput,
  type PricedLine,
  type StockCheck,
  type VatConfig,
} from "@fastfood/core";
import type { CashRepo, OrderInput, SaleResult } from "./cashRepo.js";
import type { CatalogRepo } from "./catalogRepo.js";
import type { SqlDriver } from "./driver.js";
import type { KitchenRepo } from "./kitchenRepo.js";
import type { StockRepo } from "./stockRepo.js";

export class PosError extends Error {
  constructor(
    public readonly code: "STOCK_BLOCKED" | "TOTAL_MISMATCH" | "ITEM_OUT" | "ITEM_EXPIRED",
    message: string,
    public readonly checks: StockCheck[] = [],
  ) {
    super(`${code}: ${message}`);
  }
}

export interface PosDeps {
  db: SqlDriver;
  cash: CashRepo;
  catalog: CatalogRepo;
  stock: StockRepo;
  /** Si fourni, chaque commande crée un ticket de cuisine. */
  kitchen?: KitchenRepo;
  vat: () => VatConfig;
  newId: () => string;
  /** Réglage : « sans oignon » réduit-il la consommation ? */
}

export interface OrderContext {
  sessionId: string;
  actorId: string;
  channel: Channel;
  serviceType: OrderInput["serviceType"];
  businessDay: string;
  isAdmin?: boolean;
  /** Commande téléphonique. */
  customerId?: string;
  pickupAt?: string;
  note?: string;
  /** Remise accordée sur la commande (montant FCFA déjà calculé), motif et autorisation. */
  discount?: { amount: number; reason: string; by: string };
}

export interface PlacedOrder {
  orderId: string;
  total: number;
  lines: PricedLine[];
  /** Articles dont le stock théorique est insuffisant (vente non bloquée sauf article marqué). */
  warnings: StockCheck[];
}

const orderChannel = (c: Channel): OrderInput["channel"] => (c === "phone" ? "phone" : "counter");

/**
 * Assemble caisse + catalogue + stock : une vente (ou commande téléphonique) calcule les lignes,
 * encaisse, numérote et sort le stock dans UNE seule transaction — tout ou rien.
 */
export class PosService {
  constructor(private readonly p: PosDeps) {}

  private prepare(cart: readonly CartLine[], ctx: OrderContext, orderId: string) {
    const catalog = this.p.catalog.load();
    const recipes = this.p.catalog.loadRecipes();
    const priced = priceCart(catalog, cart, { channel: ctx.channel, vat: this.p.vat(), newId: this.p.newId, ...(ctx.isAdmin ? { isAdmin: true } : {}) });
    const needs = consumptionForCart(catalog, cart, { recipes });
    // rupture signalée par la cuisine : le produit (ou un ingrédient dont il a besoin) ne se vend plus
    const outs = this.p.kitchen?.activeOutages() ?? [];
    if (outs.length) {
      const outItems = new Set(outs.filter((o) => o.kind === "item").map((o) => o.targetId));
      const outStock = new Set(outs.filter((o) => o.kind === "stock").map((o) => o.targetId));
      const ids = new Set<string>();
      for (const l of cart) {
        ids.add(l.itemId);
        for (const c of l.menuChoices ?? []) ids.add(c.itemId);
        for (const s of l.supplements ?? []) ids.add(s.itemId);
      }
      const nameOf = (id: string) => catalog.items.find((i) => i.id === id)?.name ?? id;
      const badItems = [...ids].filter((id) => outItems.has(id)).map(nameOf);
      const badStock = [...needs.keys()].filter((id) => outStock.has(id)).map((id) => this.p.stock.itemName(id));
      if (badItems.length || badStock.length) throw new PosError("ITEM_OUT", `En rupture (signalé par la cuisine) : ${[...badItems, ...badStock].join(", ")}`);
    }
    // ingrédient périmé : on ne vend jamais ce qui obligerait à l'utiliser
    const expired = this.p.stock.expiredBlocking(needs);
    if (expired.length) throw new PosError("ITEM_EXPIRED", `Ingrédient périmé, à jeter : ${expired.join(", ")}`);
    const checks = this.p.stock.checkSale(needs);
    const blocked = checks.filter((c) => c.block);
    if (blocked.length) throw new PosError("STOCK_BLOCKED", `Stock insuffisant : ${blocked.map((b) => b.itemId).join(", ")}`, blocked);
    const discount = ctx.discount?.amount ?? 0;
    if (ctx.discount) {
      if (!Number.isInteger(discount) || discount <= 0 || discount >= priced.total) throw new PosError("TOTAL_MISMATCH", `Remise invalide (${discount} FCFA sur ${priced.total} FCFA)`);
      if (!ctx.discount.reason.trim()) throw new PosError("TOTAL_MISMATCH", "Motif de la remise obligatoire");
    }
    const order: OrderInput = {
      channel: orderChannel(ctx.channel),
      serviceType: ctx.serviceType,
      sellerId: ctx.actorId,
      total: priced.total - discount,
      ...(ctx.discount ? { discount, discountReason: ctx.discount.reason.trim(), discountBy: ctx.discount.by } : {}),
      businessDay: ctx.businessDay,
      ...(ctx.customerId ? { customerId: ctx.customerId } : {}),
      ...(ctx.pickupAt ? { pickupAt: ctx.pickupAt } : {}),
      ...(ctx.note ? { note: ctx.note } : {}),
      lines: priced.lines.map((l) => ({
        id: l.id,
        itemId: l.itemId,
        name: l.name,
        qty: l.qty,
        unitPrice: l.unitPrice,
        lineTotal: l.lineTotal,
        vatRateBp: l.vatRateBp,
        vatAmount: l.vatAmount,
        kind: l.kind,
        ...(l.parentId ? { parentLineId: l.parentId } : {}),
        ...(l.allocatedShare !== undefined ? { allocatedShare: l.allocatedShare } : {}),
      })),
    };
    return { priced, needs, checks, order, orderId };
  }

  /** Vente directe (comptoir ou téléphone payé tout de suite). */
  sell(cart: readonly CartLine[], ctx: OrderContext, payments: PaymentInput[], extra: { roundingAdjustment?: number; approvedBy?: Approver } = {}): PlacedOrder & SaleResult {
    return this.p.db.transaction(() => {
      const orderId = this.p.newId();
      const { priced, needs, checks, order } = this.prepare(cart, ctx, orderId);
      const sale = this.p.cash.recordSale(
        ctx.sessionId,
        { newOrderId: orderId, order, payments, ...(extra.roundingAdjustment ? { roundingAdjustment: extra.roundingAdjustment } : {}), ...(extra.approvedBy ? { approvedBy: extra.approvedBy } : {}) },
        ctx.actorId,
      );
      this.p.stock.consumeForOrder(orderId, needs, ctx.actorId);
      this.p.kitchen?.create(orderId);
      return { ...sale, orderId, total: order.total, lines: priced.lines, warnings: checks };
    });
  }

  /** Commande téléphonique : part en cuisine tout de suite, payable plus tard. Le stock sort dès la prise de commande. */
  placePendingOrder(cart: readonly CartLine[], ctx: OrderContext): PlacedOrder {
    return this.p.db.transaction(() => {
      const orderId = this.p.newId();
      const { priced, needs, checks, order } = this.prepare(cart, ctx, orderId);
      this.p.cash.createPendingOrder(ctx.sessionId, order, ctx.actorId, orderId);
      this.p.stock.consumeForOrder(orderId, needs, ctx.actorId);
      this.p.kitchen?.create(orderId);
      return { orderId, total: order.total, lines: priced.lines, warnings: checks };
    });
  }

  /** Encaissement d'une commande en attente (le stock est déjà sorti). */
  payPendingOrder(orderId: string, ctx: Pick<OrderContext, "sessionId" | "actorId">, payments: PaymentInput[], extra: { roundingAdjustment?: number; approvedBy?: Approver } = {}): SaleResult {
    const row = this.p.db.get<{ total: number; channel: OrderInput["channel"]; service_type: OrderInput["serviceType"]; business_day: string }>(
      "SELECT total, channel, service_type, business_day FROM sales_order WHERE id = ?",
      [orderId],
    );
    if (!row) throw new CashError("PAYMENT_MISMATCH", "Commande introuvable");
    return this.p.cash.recordSale(
      ctx.sessionId,
      {
        orderId,
        order: { channel: row.channel, serviceType: row.service_type, total: row.total, businessDay: row.business_day, lines: [] },
        payments,
        ...(extra.roundingAdjustment ? { roundingAdjustment: extra.roundingAdjustment } : {}),
        ...(extra.approvedBy ? { approvedBy: extra.approvedBy } : {}),
      },
      ctx.actorId,
    );
  }

  /** Remboursement d'un ticket payé (total ou par ligne) : écriture d'avoir + stock (remis en rayon, perdu ou inchangé). */
  refund(orderId: string, ctx: Pick<OrderContext, "sessionId">, input: { reason: string; disposition: "restock" | "waste" | "none"; approvedBy: Approver; lines?: { lineId: string; qty: number }[] }) {
    return this.p.db.transaction(() => {
      const r = this.p.cash.refundOrder(ctx.sessionId, orderId, input);
      if (input.disposition !== "none") {
        const earlier = (this.p.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM refund WHERE order_id = ? AND id <> ?", [orderId, r.refundId])?.n ?? 0) > 0;
        if (!r.partial && !earlier) this.p.stock.reverseOrder(orderId, input.disposition, input.approvedBy.userId, input.reason);
        else this.p.stock.reverseUnits(orderId, r.refundId, this.refundNeeds(r.lines), input.disposition, input.approvedBy.userId, input.reason);
      }
      return r;
    });
  }

  /** Consommation théorique des lignes remboursées (menu : ses composants ; sinon l'article et ses suppléments). Les variantes ne sont pas rejouées : la remise en stock est plafonnée par ce qui est sorti. */
  private refundNeeds(lines: { lineId: string; qty: number }[]): Map<string, number> {
    const catalog = this.p.catalog.load();
    const recipes = this.p.catalog.loadRecipes();
    const cart: CartLine[] = [];
    for (const l of lines) {
      const top = this.p.db.get<{ item_id: string }>("SELECT item_id FROM order_line WHERE id = ?", [l.lineId]);
      if (!top) continue;
      const kids = this.p.db.all<{ item_id: string; kind: string; qty: number }>("SELECT item_id, kind, qty FROM order_line WHERE parent_line_id = ?", [l.lineId]);
      const isMenu = catalog.items.find((i) => i.id === top.item_id)?.type === "menu";
      const topQty = this.p.db.get<{ qty: number }>("SELECT qty FROM order_line WHERE id = ?", [l.lineId])!.qty;
      cart.push({
        itemId: top.item_id,
        qty: l.qty,
        ...(isMenu ? { menuChoices: kids.filter((k) => k.kind === "menu_component").map((k) => ({ itemId: k.item_id })) } : {}),
        supplements: kids.filter((k) => k.kind === "supplement").map((k) => ({ itemId: k.item_id, qty: Math.max(1, Math.round(k.qty / topQty)) })),
      } as CartLine);
    }
    return consumptionForCart(catalog, cart, { recipes });
  }

  /** Annulation (manager + motif) : le stock revient en rayon ou part en perte. */
  cancelPendingOrder(orderId: string, ctx: Pick<OrderContext, "sessionId">, reason: string, approvedBy: Approver, disposition: "restock" | "waste"): void {
    this.p.db.transaction(() => {
      this.p.cash.cancelPendingOrder(ctx.sessionId, orderId, reason, approvedBy);
      this.p.stock.reverseOrder(orderId, disposition, approvedBy.userId, reason);
      this.p.kitchen?.setStatus(orderId, "cancelled");
    });
  }
}
