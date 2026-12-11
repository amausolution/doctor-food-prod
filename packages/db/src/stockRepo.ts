import {
  checkSaleStock,
  computeLots,
  expiredByItem,
  countVariance,
  onHand,
  StockError,
  validateStockEvent,
  valuation,
  WASTE_REASONS,
  type Approver,
  type BaseUnit,
  type ItemValuation,
  type StockCheck,
  type StockEvent,
  type StockEventKind,
  type StockLot,
  type WasteReason,
} from "@fastfood/core";
import { appendAudit, type RepoDeps } from "./cashRepo.js";

export type StockItemKind = "ingredient" | "resold" | "semi_finished" | "packaging";
export interface StockItem {
  id: string;
  name: string;
  kind: StockItemKind;
  baseUnit: BaseUnit;
  purchaseUnitName?: string;
  purchaseUnitFactor?: number;
  minQty?: number;
  targetQty?: number | null;
  blockWhenOut?: boolean;
  /** Faux : article retiré (archivé). Son historique de stock est conservé. */
  active?: boolean;
}

export type SupplierPayMethod = "cash" | "wave" | "orange_money";
export const SUPPLIER_PAY_METHODS: readonly SupplierPayMethod[] = ["cash", "wave", "orange_money"];

export interface SupplierLedgerEntry {
  type: "purchase" | "advance" | "payment";
  id: string;
  at: string;
  /** Achat : montant total ; acompte ou paiement : montant versé. */
  amount: number;
  /** Achat : part restant à payer au moment de la réception. */
  owed?: number;
  /** Achat : « soldé », « partiel » (en partie payé) ou « impayé », après imputation des paiements, du plus ancien au plus récent. */
  status?: "paid" | "partial" | "unpaid";
  remaining?: number;
  method?: string | null;
  reference?: string | null;
  note?: string | null;
  deliveryNote?: string | null;
  actor?: string | null;
  /** Solde après cette ligne. */
  balance: number;
}
export interface SupplierLedger {
  supplier: { id: string; name: string; phone: string | null; active: boolean };
  entries: SupplierLedgerEntry[];
  purchased: number;
  paid: number;
  balance: number;
  lastPurchaseAt: string | null;
  lastPaymentAt: string | null;
}
export interface SupplierAccount {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
  balance: number;
  purchased: number;
  paid: number;
  lastPurchaseAt: string | null;
  lastPaymentAt: string | null;
}

/** Ce qui reste dû à la réception : tout si « à crédit », sinon le total moins ce qui a été réglé (inconnu = réglé). */
export const owedAtReceipt = (method: string | null, paid: number | null, total: number): number => (method === "credit" ? total : Math.max(0, total - (paid ?? total)));

/** Construit le relevé : les paiements soldent d'abord les achats les plus anciens ; le surplus reste une avance (solde négatif). */
export function buildLedger(
  sup: { id: string; name: string; phone: string | null; active: number },
  purchases: { id: string; received_at: string; delivery_note: string | null; payment_method: string | null; paid_amount: number | null; total: number | null }[],
  pays: { id: string; kind: "advance" | "payment"; amount: number; method: string; reference: string | null; note: string | null; at: string; name: string | null }[],
): SupplierLedger {
  const rows: SupplierLedgerEntry[] = [
    ...purchases.map((p): SupplierLedgerEntry => ({ type: "purchase", id: p.id, at: p.received_at, amount: p.total ?? 0, owed: owedAtReceipt(p.payment_method, p.paid_amount, p.total ?? 0), method: p.payment_method, deliveryNote: p.delivery_note, balance: 0 })),
    ...pays.map((p): SupplierLedgerEntry => ({ type: p.kind, id: p.id, at: p.at, amount: p.amount, method: p.method, reference: p.reference, note: p.note, actor: p.name, balance: 0 })),
  ].sort((a, b) => a.at.localeCompare(b.at) || (a.type === "purchase" ? -1 : 1));
  let balance = 0;
  for (const r of rows) {
    balance += r.type === "purchase" ? (r.owed ?? 0) : -r.amount;
    r.balance = balance;
  }
  // imputation : les paiements couvrent d'abord les achats les plus anciens
  let credit = pays.reduce((n, p) => n + p.amount, 0);
  for (const r of rows) {
    if (r.type !== "purchase") continue;
    const owed = r.owed ?? 0;
    const used = Math.min(owed, credit);
    credit -= used;
    r.remaining = owed - used;
    r.status = owed === 0 || used === owed ? "paid" : used > 0 ? "partial" : "unpaid";
  }
  const last = (t: (e: SupplierLedgerEntry) => boolean) => [...rows].reverse().find(t)?.at ?? null;
  return {
    supplier: { id: sup.id, name: sup.name, phone: sup.phone, active: sup.active === 1 },
    entries: rows,
    purchased: rows.filter((r) => r.type === "purchase").reduce((n, r) => n + r.amount, 0),
    paid: pays.reduce((n, p) => n + p.amount, 0),
    balance,
    lastPurchaseAt: last((e) => e.type === "purchase"),
    lastPaymentAt: last((e) => e.type !== "purchase"),
  };
}

export type PurchasePayment = "cash" | "wave" | "orange_money" | "credit";
export const PURCHASE_PAYMENTS: readonly PurchasePayment[] = ["cash", "wave", "orange_money", "credit"];

export interface SupplierRow {
  id: string;
  name: string;
  phone: string | null;
  paymentTerms: PurchasePayment;
  leadDays: number;
  active: boolean;
}

export interface MovementRow {
  seq: number;
  kind: string;
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;
  value: number | null;
  reason: string | null;
  ref: string | null;
  orderNumber: string | null;
  at: string;
  actor: string | null;
}

export interface ReceiptSummary {
  id: string;
  receivedAt: string;
  supplier: string | null;
  supplierId: string | null;
  deliveryNote: string | null;
  note: string | null;
  paymentMethod: string | null;
  paidAmount: number | null;
  total: number;
  lines: number;
  actor: string | null;
}

export interface ReceiptLineInput {
  itemId: string;
  qty: number;
  totalCost: number;
  lot?: string;
  dlc?: string;
}

interface EventRow {
  id: string;
  kind: StockEventKind;
  item_id: string;
  location_id: string;
  qty: number;
  value: number | null;
  reason: string | null;
  ref: string | null;
  lot: string | null;
  dlc: string | null;
  hlc: string;
  at: string;
  actor_id: string;
}

const rowToEvent = (r: EventRow): StockEvent => ({
  id: r.id,
  kind: r.kind,
  itemId: r.item_id,
  locationId: r.location_id,
  qty: r.qty,
  ...(r.value !== null ? { value: r.value } : {}),
  ...(r.reason !== null ? { reason: r.reason } : {}),
  ...(r.ref !== null ? { ref: r.ref } : {}),
  ...(r.lot !== null ? { lot: r.lot } : {}),
  ...(r.dlc !== null ? { dlc: r.dlc } : {}),
  hlc: r.hlc,
  at: r.at,
  actorId: r.actor_id,
});

export class StockRepo {
  constructor(
    private readonly d: RepoDeps & { deviceId: string; defaultLocation?: string },
  ) {}

  private get db() {
    return this.d.db;
  }
  private get loc() {
    return this.d.defaultLocation ?? "main";
  }

  // ── Articles de stock et emplacements ──
  ensureLocation(id: string, name: string): void {
    this.db.run("INSERT OR IGNORE INTO stock_location (id, name) VALUES (?, ?)", [id, name]);
  }

  saveItem(it: StockItem): void {
    const hlc = this.d.stamp ? this.d.stamp() : this.d.now();
    this.writeItem(it, hlc);
    this.db.run(
      "INSERT INTO outbox (id, op_type, entity, entity_id, payload, idempotency_key, created_at, hlc) VALUES (?, 'stock_item', 'stock_item', ?, ?, ?, ?, ?)",
      [this.d.newId(), it.id, JSON.stringify({ value: it }), `stock_item:${it.id}:${hlc}`, this.d.now(), hlc],
    );
  }

  private writeItem(it: StockItem, hlc: string): void {
    this.db.run(
      `INSERT INTO stock_item (id, name, kind, base_unit, purchase_unit_name, purchase_unit_factor, min_qty, target_qty, block_when_out, active, hlc, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, base_unit = excluded.base_unit,
         purchase_unit_name = excluded.purchase_unit_name, purchase_unit_factor = excluded.purchase_unit_factor, min_qty = excluded.min_qty,
         target_qty = excluded.target_qty, block_when_out = excluded.block_when_out, active = excluded.active, hlc = excluded.hlc, updated_at = excluded.updated_at`,
      [it.id, it.name, it.kind, it.baseUnit, it.purchaseUnitName ?? null, it.purchaseUnitFactor ?? 1, it.minQty ?? 0, it.targetQty ?? null, it.blockWhenOut ? 1 : 0, it.active === false ? 0 : 1, hlc, this.d.now()],
    );
  }

  /** Un article de stock, même retiré. */
  getItem(id: string): StockItem | undefined {
    const r = this.db.get<{ id: string; name: string; kind: StockItemKind; base_unit: BaseUnit; purchase_unit_name: string | null; purchase_unit_factor: number; min_qty: number; target_qty: number | null; block_when_out: number; active: number }>(
      "SELECT id, name, kind, base_unit, purchase_unit_name, purchase_unit_factor, min_qty, target_qty, block_when_out, active FROM stock_item WHERE id = ?",
      [id],
    );
    if (!r) return undefined;
    return { id: r.id, name: r.name, kind: r.kind, baseUnit: r.base_unit, ...(r.purchase_unit_name ? { purchaseUnitName: r.purchase_unit_name } : {}), purchaseUnitFactor: r.purchase_unit_factor, minQty: r.min_qty, targetQty: r.target_qty, blockWhenOut: r.block_when_out === 1, active: r.active === 1 };
  }

  /** L'article a-t-il déjà un historique de mouvements ? (l'unité ne peut alors plus changer) */
  hasHistory(id: string): boolean {
    return Boolean(this.db.get("SELECT 1 FROM stock_event WHERE item_id = ? LIMIT 1", [id]));
  }

  /** Retire un article de stock (archivage : jamais supprimé, l'historique reste). Refusé s'il reste du stock. */
  archiveItem(id: string, actorId: string): void {
    this.db.transaction(() => {
      const it = this.getItem(id);
      if (!it || it.active === false) throw new StockError(`Article de stock inconnu : ${id}`);
      const left = this.onHandAt(id);
      if (left !== 0) throw new StockError(`STOCK_NOT_EMPTY: il reste ${left} ${it.baseUnit} de « ${it.name} » : déclarez une perte ou faites un inventaire d'abord`);
      this.saveItem({ ...it, active: false });
      appendAudit(this.d, { actorId, action: "stock.item_archived", entity: "stock_item", entityId: id, payload: { name: it.name } });
    });
  }

  private requireItem(id: string): void {
    if (!this.db.get("SELECT id FROM stock_item WHERE id = ? AND active = 1", [id])) throw new StockError(`Article de stock inconnu : ${id}`);
  }

  /** Articles de stock avec quantité, valeur (coût moyen pondéré) et état par rapport au seuil minimum. */
  /** Nom affichable d'un article de stock (son identifiant à défaut). */
  itemName(id: string): string {
    return this.db.get<{ name: string }>("SELECT name FROM stock_item WHERE id = ?", [id])?.name ?? id;
  }

  listItems(): (StockItem & { qty: number; value: number; below: boolean })[] {
    const have = this.onHandByItem();
    const val = this.valuation();
    return this.db
      .all<{ id: string; name: string; kind: StockItemKind; base_unit: BaseUnit; purchase_unit_name: string | null; purchase_unit_factor: number; min_qty: number; target_qty: number | null; block_when_out: number }>(
        "SELECT id, name, kind, base_unit, purchase_unit_name, purchase_unit_factor, min_qty, target_qty, block_when_out FROM stock_item WHERE active = 1 ORDER BY name",
      )
      .map((r) => {
        const qty = have.get(r.id) ?? 0;
        return {
          id: r.id, name: r.name, kind: r.kind, baseUnit: r.base_unit, ...(r.purchase_unit_name ? { purchaseUnitName: r.purchase_unit_name } : {}),
          purchaseUnitFactor: r.purchase_unit_factor, minQty: r.min_qty, targetQty: r.target_qty, blockWhenOut: r.block_when_out === 1,
          qty, value: val.get(r.id)?.value ?? 0, below: r.min_qty > 0 && qty < r.min_qty,
        };
      });
  }

  // ── Événements ──
  private insert(e: StockEvent, origin: string, enqueue: boolean): boolean {
    const n = this.db.run(
      `INSERT OR IGNORE INTO stock_event (id, kind, item_id, location_id, qty, value, reason, ref, lot, dlc, hlc, at, actor_id, origin_device, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [e.id, e.kind, e.itemId, e.locationId, e.qty, e.value ?? null, e.reason ?? null, e.ref ?? null, e.lot ?? null, e.dlc ?? null, e.hlc, e.at, e.actorId, origin, `stock:${e.id}`],
    ).changes;
    if (n === 1 && enqueue) {
      this.db.run(
        "INSERT INTO outbox (id, op_type, entity, entity_id, payload, idempotency_key, created_at, hlc) VALUES (?, 'stock_event', 'stock_item', ?, ?, ?, ?, ?)",
        [this.d.newId(), e.itemId, JSON.stringify(e), `stock:${e.id}`, this.d.now(), e.hlc],
      );
    }
    return n === 1;
  }

  /** Enregistre un événement local (validé). Un identifiant déjà connu est ignoré : rejouer ne duplique jamais. */
  record(input: Omit<StockEvent, "hlc" | "at" | "locationId" | "id"> & { id?: string; locationId?: string }): StockEvent {
    const e: StockEvent = {
      ...input,
      id: input.id ?? this.d.newId(),
      locationId: input.locationId ?? this.loc,
      hlc: this.d.stamp ? this.d.stamp() : this.d.now(),
      at: this.d.now(),
    };
    validateStockEvent(e);
    this.requireItem(e.itemId);
    this.insert(e, this.d.deviceId, true);
    return e;
  }

  /** Reçoit un événement d'un autre poste. Idempotent. À brancher sur `SyncEngine.onRemote`. */
  applyRemote(op: { opType: string; payload: string; originDevice: string; hlc?: string | null }): boolean {
    if (op.opType === "stock_item") {
      if (!op.hlc) return false;
      const it = (JSON.parse(op.payload) as { value: StockItem }).value;
      const cur = this.db.get<{ hlc: string }>("SELECT hlc FROM stock_item WHERE id = ?", [it.id]);
      if (cur && cur.hlc >= op.hlc) return false; // dernier changement gagnant
      this.writeItem(it, op.hlc);
      return true;
    }
    if (op.opType !== "stock_event") return false;
    const e = JSON.parse(op.payload) as StockEvent;
    validateStockEvent(e);
    return this.insert(e, op.originDevice, false);
  }

  events(): StockEvent[] {
    return this.db
      .all<EventRow>("SELECT id, kind, item_id, location_id, qty, value, reason, ref, lot, dlc, hlc, at, actor_id FROM stock_event ORDER BY hlc, id")
      .map(rowToEvent);
  }

  /** Stock total par article (tous emplacements). */
  onHandByItem(): Map<string, number> {
    return new Map(this.db.all<{ item_id: string; q: number }>("SELECT item_id, SUM(qty) AS q FROM stock_event GROUP BY item_id").map((r) => [r.item_id, r.q]));
  }

  onHandAt(itemId: string, locationId?: string): number {
    const r = locationId
      ? this.db.get<{ q: number | null }>("SELECT SUM(qty) AS q FROM stock_event WHERE item_id = ? AND location_id = ?", [itemId, locationId])
      : this.db.get<{ q: number | null }>("SELECT SUM(qty) AS q FROM stock_event WHERE item_id = ?", [itemId]);
    return r?.q ?? 0;
  }

  valuation(): Map<string, ItemValuation> {
    return valuation(this.events());
  }

  blockSet(): Set<string> {
    return new Set(this.db.all<{ id: string }>("SELECT id FROM stock_item WHERE block_when_out = 1").map((r) => r.id));
  }

  /** Articles dont le stock est sous le seuil minimum (alerte simple de base ; les alertes intelligentes sont en Phase 3). */
  belowMinimum(): { itemId: string; name: string; qty: number; min: number }[] {
    const have = this.onHandByItem();
    return this.db
      .all<{ id: string; name: string; min_qty: number }>("SELECT id, name, min_qty FROM stock_item WHERE active = 1 AND min_qty > 0 ORDER BY name")
      .map((r) => ({ itemId: r.id, name: r.name, qty: have.get(r.id) ?? 0, min: r.min_qty }))
      .filter((r) => r.qty < r.min);
  }

  // ── Réceptions ──
  receive(input: { supplierId?: string; deliveryNote?: string; lines: ReceiptLineInput[]; actorId: string; note?: string; paymentMethod?: PurchasePayment; paidAmount?: number }): string {
    return this.db.transaction(() => {
      if (input.lines.length === 0) throw new StockError("Réception sans ligne");
      const id = this.d.newId();
      if (input.supplierId && !this.db.get("SELECT id FROM supplier WHERE id = ?", [input.supplierId])) throw new StockError("Fournisseur inconnu");
      if (input.paymentMethod && !PURCHASE_PAYMENTS.includes(input.paymentMethod)) throw new StockError("Mode de paiement de l'achat inconnu");
      const total = input.lines.reduce((n, l) => n + l.totalCost, 0);
      // à crédit : rien n'est payé maintenant ; sinon le montant réglé est le total (ou ce qui a été saisi)
      const paid = input.paymentMethod === "credit" ? 0 : (input.paidAmount ?? (input.paymentMethod ? total : null));
      this.db.run("INSERT INTO receipt (id, supplier_id, delivery_note, received_at, actor_id, note, payment_method, paid_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        id,
        input.supplierId ?? null,
        input.deliveryNote ?? null,
        this.d.now(),
        input.actorId,
        input.note ?? null,
        input.paymentMethod ?? null,
        paid,
      ]);
      for (const l of input.lines) {
        if (!Number.isSafeInteger(l.totalCost) || l.totalCost < 0) throw new StockError("Prix de réception : entier FCFA requis");
        if (l.dlc && !/^\d{4}-\d{2}-\d{2}$/.test(l.dlc)) throw new StockError(`DLC invalide (AAAA-MM-JJ) : ${l.dlc}`);
        if (l.dlc && l.dlc < this.today()) throw new StockError(`DLC déjà dépassée (${l.dlc}) : produit périmé refusé`);
        this.db.run("INSERT INTO receipt_line (id, receipt_id, stock_item_id, qty, total_cost, lot, dlc) VALUES (?, ?, ?, ?, ?, ?, ?)", [
          this.d.newId(),
          id,
          l.itemId,
          l.qty,
          l.totalCost,
          l.lot ?? null,
          l.dlc ?? null,
        ]);
        this.record({ id: `rcpt:${id}:${l.itemId}:${l.lot ?? ""}`, kind: "receipt", itemId: l.itemId, qty: l.qty, value: l.totalCost, ref: id, lot: l.lot, dlc: l.dlc, actorId: input.actorId });
      }
      appendAudit(this.d, { actorId: input.actorId, action: "stock.receipt", entity: "receipt", entityId: id, payload: { lines: input.lines.length } });
      return id;
    });
  }

  // ── Comptes fournisseurs : acomptes et paiements ──
  /** Enregistre un acompte (avance avant livraison) ou un paiement. `movementId` : la sortie d'espèces correspondante, le cas échéant. */
  addSupplierPayment(input: { supplierId: string; kind: "advance" | "payment"; amount: number; method: SupplierPayMethod; reference?: string; note?: string; movementId?: string; actorId: string }): string {
    return this.db.transaction(() => {
      if (!this.db.get("SELECT id FROM supplier WHERE id = ?", [input.supplierId])) throw new StockError("Fournisseur inconnu");
      if (!Number.isSafeInteger(input.amount) || input.amount < 1) throw new StockError("Montant : entier FCFA supérieur à 0");
      if (!SUPPLIER_PAY_METHODS.includes(input.method)) throw new StockError("Mode de paiement inconnu");
      if (input.kind !== "advance" && input.kind !== "payment") throw new StockError("Acompte ou paiement ?");
      const id = this.d.newId();
      this.db.run("INSERT INTO supplier_payment (id, supplier_id, kind, amount, method, reference, note, movement_id, at, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        id,
        input.supplierId,
        input.kind,
        input.amount,
        input.method,
        input.reference?.trim().slice(0, 80) || null,
        input.note?.trim().slice(0, 300) || null,
        input.movementId ?? null,
        this.d.now(),
        input.actorId,
      ]);
      appendAudit(this.d, { actorId: input.actorId, action: input.kind === "advance" ? "supplier.advance" : "supplier.payment", entity: "supplier", entityId: input.supplierId, payload: { amount: input.amount, method: input.method } });
      return id;
    });
  }

  /** Relevé d'un fournisseur, du plus ancien au plus récent, avec le solde courant (positif = nous lui devons ; négatif = avance). */
  supplierLedger(supplierId: string): SupplierLedger | undefined {
    const sup = this.db.get<{ id: string; name: string; phone: string | null; active: number }>("SELECT id, name, phone, active FROM supplier WHERE id = ?", [supplierId]);
    if (!sup) return undefined;
    const raw = this.db.all<{ id: string; received_at: string; payment_method: string | null; paid_amount: number | null; total: number | null; delivery_note: string | null }>(
      "SELECT r.id, r.received_at, r.delivery_note, r.payment_method, r.paid_amount, (SELECT SUM(total_cost) FROM receipt_line WHERE receipt_id = r.id) AS total FROM receipt r WHERE r.supplier_id = ? ORDER BY r.received_at, r.rowid",
      [supplierId],
    );
    const pays = this.db.all<{ id: string; kind: "advance" | "payment"; amount: number; method: SupplierPayMethod; reference: string | null; note: string | null; at: string; name: string | null }>(
      "SELECT p.id, p.kind, p.amount, p.method, p.reference, p.note, p.at, u.display_name AS name FROM supplier_payment p LEFT JOIN app_user u ON u.id = p.actor_id WHERE p.supplier_id = ? ORDER BY p.at, p.rowid",
      [supplierId],
    );
    return buildLedger(sup, raw, pays);
  }

  /** Solde de chaque fournisseur (liste de l'écran « Fournisseurs »). */
  supplierAccounts(): SupplierAccount[] {
    return this.listSuppliers(true).map((s) => {
      const l = this.supplierLedger(s.id)!;
      return { id: s.id, name: s.name, phone: s.phone, active: s.active, balance: l.balance, purchased: l.purchased, paid: l.paid, lastPurchaseAt: l.lastPurchaseAt, lastPaymentAt: l.lastPaymentAt };
    });
  }

  // ── Fournisseurs ──
  listSuppliers(includeInactive = false): SupplierRow[] {
    return this.db
      .all<{ id: string; name: string; phone: string | null; payment_terms: PurchasePayment; lead_days: number; active: number }>(`SELECT id, name, phone, payment_terms, lead_days, active FROM supplier ${includeInactive ? "" : "WHERE active = 1"} ORDER BY name`)
      .map((r) => ({ id: r.id, name: r.name, phone: r.phone, paymentTerms: r.payment_terms, leadDays: r.lead_days, active: r.active === 1 }));
  }

  saveSupplier(input: { id?: string; name: string; phone?: string | null; paymentTerms?: PurchasePayment; leadDays?: number; active?: boolean }, actorId: string): string {
    return this.db.transaction(() => {
      const name = input.name.trim();
      if (!name) throw new StockError("Nom du fournisseur obligatoire");
      const terms = input.paymentTerms ?? "cash";
      if (!PURCHASE_PAYMENTS.includes(terms)) throw new StockError("Conditions de paiement inconnues");
      const lead = input.leadDays ?? 1;
      if (!Number.isInteger(lead) || lead < 0) throw new StockError("Délai de livraison : entier ≥ 0 attendu");
      const phone = input.phone?.trim() || null;
      const active = input.active === false ? 0 : 1;
      if (input.id) {
        if (!this.db.get("SELECT id FROM supplier WHERE id = ?", [input.id])) throw new StockError("Fournisseur inconnu");
        this.db.run("UPDATE supplier SET name = ?, phone = ?, payment_terms = ?, lead_days = ?, active = ? WHERE id = ?", [name, phone, terms, lead, active, input.id]);
        appendAudit(this.d, { actorId, action: "supplier.update", entity: "supplier", entityId: input.id, payload: { name } });
        return input.id;
      }
      const id = this.d.newId();
      this.db.run("INSERT INTO supplier (id, name, phone, payment_terms, lead_days, active) VALUES (?, ?, ?, ?, ?, ?)", [id, name, phone, terms, lead, active]);
      appendAudit(this.d, { actorId, action: "supplier.create", entity: "supplier", entityId: id, payload: { name } });
      return id;
    });
  }

  /**
   * Retire un fournisseur. Refusé tant qu'on lui doit de l'argent ou qu'il nous doit une avance.
   * Avec un historique (achats, paiements), il est seulement masqué : son relevé reste consultable. Sinon il est effacé.
   */
  removeSupplier(id: string, actorId: string): "deleted" | "archived" {
    return this.db.transaction(() => {
      const sup = this.db.get<{ name: string }>("SELECT name FROM supplier WHERE id = ?", [id]);
      if (!sup) throw new StockError("Fournisseur inconnu");
      const l = this.supplierLedger(id)!;
      if (l.balance > 0) throw new StockError(`Impossible de supprimer : il reste ${l.balance} F à payer à ce fournisseur`);
      if (l.balance < 0) throw new StockError(`Impossible de supprimer : ce fournisseur a encore une avance de ${-l.balance} F`);
      const used = l.entries.length > 0;
      if (used) this.db.run("UPDATE supplier SET active = 0 WHERE id = ?", [id]);
      else this.db.run("DELETE FROM supplier WHERE id = ?", [id]);
      appendAudit(this.d, { actorId, action: used ? "supplier.archive" : "supplier.delete", entity: "supplier", entityId: id, payload: { name: sup.name } });
      return used ? "archived" : "deleted";
    });
  }

  // ── Historique des achats ──
  listReceipts(limit = 100, supplierId?: string): ReceiptSummary[] {
    return this.receiptRows(supplierId ? "WHERE r.supplier_id = ?" : "", supplierId ? [supplierId] : [], limit);
  }

  private receiptRows(where: string, args: string[], limit: number): ReceiptSummary[] {
    return this.db
      .all<{ id: string; received_at: string; supplier_id: string | null; sname: string | null; delivery_note: string | null; note: string | null; payment_method: string | null; paid_amount: number | null; total: number | null; n: number; actor: string | null }>(
        `SELECT r.id, r.received_at, r.supplier_id, s.name AS sname, r.delivery_note, r.note, r.payment_method, r.paid_amount, u.display_name AS actor,
                (SELECT SUM(total_cost) FROM receipt_line WHERE receipt_id = r.id) AS total, (SELECT COUNT(*) FROM receipt_line WHERE receipt_id = r.id) AS n
         FROM receipt r LEFT JOIN supplier s ON s.id = r.supplier_id LEFT JOIN app_user u ON u.id = r.actor_id
         ${where} ORDER BY r.received_at DESC, r.rowid DESC LIMIT ?`,
        [...args, limit],
      )
      .map((r) => ({ id: r.id, receivedAt: r.received_at, supplier: r.sname, supplierId: r.supplier_id, deliveryNote: r.delivery_note, note: r.note, paymentMethod: r.payment_method, paidAmount: r.paid_amount, total: r.total ?? 0, lines: r.n, actor: r.actor }));
  }

  receiptDetail(id: string): (ReceiptSummary & { items: { itemId: string; name: string; unit: string; qty: number; totalCost: number; lot: string | null; dlc: string | null }[] }) | undefined {
    const head = this.listReceiptsById(id);
    if (!head) return undefined;
    const items = this.db
      .all<{ stock_item_id: string; name: string | null; base_unit: string | null; qty: number; total_cost: number; lot: string | null; dlc: string | null }>(
        `SELECT l.stock_item_id, i.name, i.base_unit, l.qty, l.total_cost, l.lot, l.dlc FROM receipt_line l LEFT JOIN stock_item i ON i.id = l.stock_item_id WHERE l.receipt_id = ? ORDER BY l.rowid`,
        [id],
      )
      .map((l) => ({ itemId: l.stock_item_id, name: l.name ?? l.stock_item_id, unit: l.base_unit ?? "", qty: l.qty, totalCost: l.total_cost, lot: l.lot, dlc: l.dlc }));
    return { ...head, items };
  }

  private listReceiptsById(id: string): ReceiptSummary | undefined {
    return this.receiptRows("WHERE r.id = ?", [id], 1)[0];
  }

  // ── Mouvements de stock (journal) ──
  movements(f: { itemId?: string; kind?: string; from?: string; to?: string; limit?: number; offset?: number } = {}): { movements: MovementRow[]; total: number } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.itemId) (where.push("e.item_id = ?"), args.push(f.itemId));
    if (f.kind) (where.push("e.kind = ?"), args.push(f.kind));
    if (f.from) (where.push("e.at >= ?"), args.push(f.from));
    if (f.to) (where.push("e.at < ?"), args.push(f.to));
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM stock_event e ${w}`, args)?.n ?? 0;
    const rows = this.db.all<{ seq: number; kind: string; item_id: string; iname: string | null; base_unit: string | null; qty: number; value: number | null; reason: string | null; ref: string | null; onum: string | null; at: string; actor: string | null }>(
      `SELECT e.seq, e.kind, e.item_id, i.name AS iname, i.base_unit, e.qty, e.value, e.reason, e.ref, o.number AS onum, e.at, u.display_name AS actor
       FROM stock_event e LEFT JOIN stock_item i ON i.id = e.item_id LEFT JOIN sales_order o ON o.id = e.ref LEFT JOIN app_user u ON u.id = e.actor_id
       ${w} ORDER BY e.seq DESC LIMIT ? OFFSET ?`,
      [...args, Math.min(f.limit ?? 100, 500), f.offset ?? 0],
    );
    return {
      total,
      movements: rows.map((r) => ({ seq: r.seq, kind: r.kind, itemId: r.item_id, itemName: r.iname ?? r.item_id, unit: r.base_unit ?? "", qty: r.qty, value: r.value, reason: r.reason, ref: r.ref, orderNumber: r.onum, at: r.at, actor: r.actor })),
    };
  }

  // ── Pertes ──
  waste(input: { itemId: string; qty: number; reason: WasteReason; actorId: string; locationId?: string }): StockEvent {
    return this.db.transaction(() => {
      if (!Number.isSafeInteger(input.qty) || input.qty <= 0) throw new StockError("Quantité perdue : entier > 0 requis");
      const e = this.record({ kind: "waste", itemId: input.itemId, qty: -input.qty, reason: input.reason, actorId: input.actorId, ...(input.locationId ? { locationId: input.locationId } : {}) });
      appendAudit(this.d, { actorId: input.actorId, action: "stock.waste", entity: "stock_item", entityId: input.itemId, payload: { qty: input.qty, reason: input.reason } });
      return e;
    });
  }

  // ── Lots, DLC, périmés ──
  today(): string {
    return this.d.now().slice(0, 10);
  }

  /** Lots restants par DLC (voir `computeLots`). */
  lots(today = this.today()): StockLot[] {
    return computeLots(this.events(), today);
  }

  /** Stock utilisable : le stock moins ce qui est périmé. */
  usableByItem(today = this.today()): Map<string, number> {
    const have = this.onHandByItem();
    for (const [id, q] of expiredByItem(this.lots(today))) have.set(id, (have.get(id) ?? 0) - q);
    return have;
  }

  /** Articles de la liste dont le besoin dépasse le stock non périmé alors qu'il y a du périmé : on n'y touche pas. */
  expiredBlocking(needs: ReadonlyMap<string, number>, today = this.today()): string[] {
    const exp = expiredByItem(this.lots(today));
    if (exp.size === 0) return [];
    const have = this.onHandByItem();
    return [...needs].filter(([id, n]) => (exp.get(id) ?? 0) > 0 && (have.get(id) ?? 0) - (exp.get(id) ?? 0) < n).map(([id]) => this.itemName(id));
  }

  /** Par article suivi en DLC : quantité valable, périmée, prochaine DLC, jours restants. */
  expiryReport(today = this.today(), soonDays = 2): { itemId: string; name: string; unit: string; usable: number; expired: number; nextDlc: string | null; daysLeft: number | null; status: "expired" | "soon" | "ok"; lots: StockLot[] }[] {
    const byItem = new Map<string, StockLot[]>();
    for (const l of this.lots(today)) (byItem.get(l.itemId) ?? byItem.set(l.itemId, []).get(l.itemId)!).push(l);
    return this.listItems()
      .map((i) => {
        const lots = byItem.get(i.id) ?? [];
        const expired = lots.filter((l) => l.expired).reduce((n, l) => n + l.remaining, 0);
        const valid = lots.filter((l) => !l.expired && l.dlc);
        const next = valid.filter((l) => l.remaining > 0)[0];
        const daysLeft = next?.daysLeft ?? null;
        const status: "expired" | "soon" | "ok" = expired > 0 ? "expired" : daysLeft !== null && daysLeft <= soonDays ? "soon" : "ok";
        return { itemId: i.id, name: i.name, unit: i.baseUnit, usable: i.qty - expired, expired, nextDlc: next?.dlc ?? null, daysLeft, status, lots: lots.filter((l) => l.dlc) };
      });
  }

  /**
   * Sortie d'ingrédient par la cuisine : prend dans les lots valides (DLC la plus proche d'abord), jamais dans un lot périmé.
   * Retourne les lots à prendre. Refuse (EXPIRED) si le périmé empêcherait de servir la quantité demandée.
   */
  kitchenTake(input: { itemId: string; qty: number; actorId: string; note?: string }): { taken: { lot: string | null; dlc: string | null; qty: number }[] } {
    return this.db.transaction(() => {
      if (!Number.isSafeInteger(input.qty) || input.qty <= 0) throw new StockError("Quantité : entier > 0 requis");
      this.requireItem(input.itemId);
      const today = this.today();
      const lots = this.lots(today).filter((l) => l.itemId === input.itemId);
      const expired = lots.filter((l) => l.expired).reduce((n, l) => n + l.remaining, 0);
      const valid = lots.filter((l) => !l.expired && l.remaining > 0).sort((a, b) => (a.dlc ?? "9999") < (b.dlc ?? "9999") ? -1 : 1);
      const validQty = valid.reduce((n, l) => n + l.remaining, 0);
      if (expired > 0 && input.qty > validQty) throw new StockError(`EXPIRED: ${this.itemName(input.itemId)} : ${expired} périmé(s) à jeter, ${Math.max(0, validQty)} utilisable(s)`);
      const taken: { lot: string | null; dlc: string | null; qty: number }[] = [];
      let need = input.qty;
      for (const l of valid) {
        if (need === 0) break;
        const k = Math.min(l.remaining, need);
        taken.push({ lot: l.lot, dlc: l.dlc, qty: k });
        need -= k;
      }
      if (need > 0) taken.push({ lot: null, dlc: null, qty: need }); // stock théorique insuffisant : toléré, corrigé à l'inventaire
      const group = this.d.newId();
      taken.forEach((t, i) => this.record({ id: `ktake:${group}:${i}`, kind: "waste", itemId: input.itemId, qty: -t.qty, reason: "kitchen_use", ref: group, ...(t.lot ? { lot: t.lot } : {}), ...(t.dlc ? { dlc: t.dlc } : {}), actorId: input.actorId }));
      appendAudit(this.d, { actorId: input.actorId, action: "stock.kitchen_take", entity: "stock_item", entityId: input.itemId, payload: { qty: input.qty, ...(input.note ? { note: input.note } : {}) } });
      return { taken };
    });
  }

  /** Jette tout le périmé d'un article (perte « périmé », tracée lot par lot). Retourne la quantité jetée. */
  discardExpired(itemId: string, actorId: string): number {
    return this.db.transaction(() => {
      this.requireItem(itemId);
      const exp = this.lots().filter((l) => l.itemId === itemId && l.expired && l.remaining > 0);
      const group = this.d.newId();
      exp.forEach((l, i) => this.record({ id: `kdisc:${group}:${i}`, kind: "waste", itemId, qty: -l.remaining, reason: "expired", ref: group, ...(l.lot ? { lot: l.lot } : {}), ...(l.dlc ? { dlc: l.dlc } : {}), actorId }));
      const n = exp.reduce((t, l) => t + l.remaining, 0);
      if (n > 0) appendAudit(this.d, { actorId, action: "stock.discard_expired", entity: "stock_item", entityId: itemId, payload: { qty: n } });
      return n;
    });
  }

  // ── Ventes ──
  /** Contrôle avant vente : avertit, et signale les articles qui bloquent la vente. */
  checkSale(needs: ReadonlyMap<string, number>): StockCheck[] {
    return checkSaleStock(needs, this.onHandByItem(), this.blockSet());
  }

  /** Sort le stock d'une commande. Identifiants déterministes : rejouer ne consomme jamais deux fois. */
  consumeForOrder(orderId: string, needs: ReadonlyMap<string, number>, actorId: string): void {
    for (const [itemId, qty] of needs) {
      if (qty <= 0) continue;
      this.record({ id: `sale:${orderId}:${itemId}`, kind: "sale", itemId, qty: -qty, ref: orderId, actorId });
    }
  }

  /** Annulation d'une commande : le stock revient (réutilisable) ou est perdu, choix tracé. Une seule fois par commande. */
  reverseOrder(orderId: string, disposition: "restock" | "waste", actorId: string, reason?: string): number {
    return this.db.transaction(() => {
      const sold = this.db.all<{ item_id: string; location_id: string; qty: number }>("SELECT item_id, location_id, qty FROM stock_event WHERE ref = ? AND kind = 'sale'", [orderId]);
      let n = 0;
      for (const s of sold) {
        const back = -s.qty; // quantité positive à remettre
        // Dans les deux cas le stock revient d'abord (annulation de la sortie)…
        this.record({ id: `rev:${orderId}:${s.item_id}`, kind: "sale_restock", itemId: s.item_id, locationId: s.location_id, qty: back, ref: orderId, reason: reason ?? disposition, actorId });
        // …puis, si la marchandise est perdue, une perte explicite est tracée (visible dans le rapport des pertes).
        if (disposition === "waste") {
          const r = WASTE_REASONS.includes((reason ?? "") as WasteReason) ? (reason as WasteReason) : "other";
          this.record({ id: `revw:${orderId}:${s.item_id}`, kind: "waste", itemId: s.item_id, locationId: s.location_id, qty: -back, ref: orderId, reason: r, actorId });
        }
        n++;
      }
      appendAudit(this.d, { actorId, action: "stock.reverse_order", entity: "order", entityId: orderId, payload: { disposition, reason: reason ?? null, items: n } });
      return n;
    });
  }

  /**
   * Remboursement partiel : remet en rayon (ou perd) la part du stock des lignes remboursées. Jamais plus que ce qui est encore sorti pour ce ticket.
   * `needs` = consommation théorique des seules lignes remboursées.
   */
  reverseUnits(orderId: string, refundId: string, needs: ReadonlyMap<string, number>, disposition: "restock" | "waste", actorId: string, reason?: string): number {
    return this.db.transaction(() => {
      const net = this.db.all<{ item_id: string; location_id: string; q: number }>("SELECT item_id, location_id, SUM(qty) AS q FROM stock_event WHERE ref = ? AND kind IN ('sale','sale_restock') GROUP BY item_id, location_id", [orderId]);
      let n = 0;
      for (const [itemId, want] of needs) {
        const row = net.find((r) => r.item_id === itemId && r.q < 0);
        if (!row) continue;
        const back = Math.min(want, -row.q);
        if (back <= 0) continue;
        this.record({ id: `rev:${refundId}:${itemId}`, kind: "sale_restock", itemId, locationId: row.location_id, qty: back, ref: orderId, reason: reason ?? disposition, actorId });
        if (disposition === "waste") {
          const r = WASTE_REASONS.includes((reason ?? "") as WasteReason) ? (reason as WasteReason) : "other";
          this.record({ id: `revw:${refundId}:${itemId}`, kind: "waste", itemId, locationId: row.location_id, qty: -back, ref: orderId, reason: r, actorId });
        }
        n++;
      }
      appendAudit(this.d, { actorId, action: "stock.reverse_units", entity: "order", entityId: orderId, payload: { refundId, disposition, items: n } });
      return n;
    });
  }

  // ── Inventaire ──
  startCount(scope: string, actorId: string): string {
    const id = this.d.newId();
    this.db.run("INSERT INTO inventory_count (id, scope, status, started_at, started_by) VALUES (?, ?, 'open', ?, ?)", [id, scope, this.d.now(), actorId]);
    return id;
  }

  /** Inventaire en cours (un seul à la fois) avec ce qui a déjà été compté. */
  openCount(): { id: string; startedAt: string; lines: { itemId: string; theoretical: number; counted: number; delta: number; value: number }[] } | null {
    const c = this.db.get<{ id: string; started_at: string }>("SELECT id, started_at FROM inventory_count WHERE status = 'open' ORDER BY started_at DESC LIMIT 1");
    if (!c) return null;
    const lines = this.db.all<{ item_id: string; theoretical: number; counted: number; delta: number; value: number }>("SELECT item_id, theoretical, counted, delta, value FROM inventory_line WHERE count_id = ?", [c.id]);
    return { id: c.id, startedAt: c.started_at, lines: lines.map((l) => ({ itemId: l.item_id, theoretical: l.theoretical, counted: l.counted, delta: l.delta, value: l.value })) };
  }

  /** Inventaires validés (les plus récents d'abord) : date, qui, nombre d'écarts et valeur. */
  countHistory(limit = 10): { id: string; at: string; by: string; adjustments: number; value: number }[] {
    return this.db
      .all<{ id: string; validated_at: string; validated_by: string }>("SELECT id, validated_at, validated_by FROM inventory_count WHERE status = 'validated' ORDER BY validated_at DESC LIMIT ?", [limit])
      .map((c) => {
        const t = this.db.get<{ n: number; v: number | null }>("SELECT COUNT(*) AS n, SUM(value) AS v FROM inventory_line WHERE count_id = ? AND delta <> 0", [c.id])!;
        return { id: c.id, at: c.validated_at, by: c.validated_by, adjustments: t.n, value: t.v ?? 0 };
      });
  }

  /** Abandonne l'inventaire en cours (rien n'a été corrigé dans le stock tant qu'il n'est pas validé). */
  discardCount(countId: string): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM inventory_line WHERE count_id = ? AND (SELECT status FROM inventory_count WHERE id = ?) = 'open'", [countId, countId]);
      this.db.run("DELETE FROM inventory_count WHERE id = ? AND status = 'open'", [countId]);
    });
  }

  /** Saisit une quantité comptée ; le théorique est figé à cet instant (les ventes suivantes ne seront pas écrasées). */
  recordCount(countId: string, itemId: string, counted: number, locationId?: string): void {
    this.requireItem(itemId);
    const loc = locationId ?? this.loc;
    const theoretical = this.onHandAt(itemId, loc);
    const v = countVariance(itemId, theoretical, counted, this.valuation().get(itemId), Number.MAX_SAFE_INTEGER);
    this.db.run(
      `INSERT INTO inventory_line (count_id, item_id, location_id, theoretical, counted, delta, value) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(count_id, item_id, location_id) DO UPDATE SET theoretical = excluded.theoretical, counted = excluded.counted, delta = excluded.delta, value = excluded.value`,
      [countId, itemId, loc, theoretical, counted, v.delta, v.value],
    );
  }

  /** Valide l'inventaire : crée des événements de correction (jamais d'édition directe). Manager obligatoire ; justification au-delà du seuil. */
  validateCount(countId: string, approver: Approver, opts: { justifications?: Record<string, string>; threshold?: number } = {}): { adjustments: number; totalValue: number } {
    return this.db.transaction(() => {
      if (approver.role !== "manager" && approver.role !== "admin") throw new StockError("Validation par un manager ou admin requise");
      const threshold = opts.threshold ?? 2000;
      const lines = this.db.all<{ item_id: string; location_id: string; delta: number; value: number }>(
        "SELECT item_id, location_id, delta, value FROM inventory_line WHERE count_id = ?",
        [countId],
      );
      const missing = lines.filter((l) => Math.abs(l.value) > threshold && !(opts.justifications?.[l.item_id] ?? "").trim()).map((l) => l.item_id);
      if (missing.length) throw new StockError(`Justification obligatoire (écart > ${threshold} FCFA) : ${missing.join(", ")}`);
      let adjustments = 0;
      let totalValue = 0;
      for (const l of lines) {
        if (l.delta === 0) continue;
        this.record({
          id: `inv:${countId}:${l.item_id}:${l.location_id}`,
          kind: "adjustment",
          itemId: l.item_id,
          locationId: l.location_id,
          qty: l.delta,
          reason: opts.justifications?.[l.item_id]?.trim() || "inventaire",
          ref: countId,
          actorId: approver.userId,
        });
        adjustments++;
        totalValue += l.value;
      }
      this.db.run("UPDATE inventory_count SET status = 'validated', validated_at = ?, validated_by = ? WHERE id = ?", [this.d.now(), approver.userId, countId]);
      appendAudit(this.d, { actorId: approver.userId, action: "stock.inventory.validate", entity: "inventory_count", entityId: countId, payload: { adjustments, totalValue } });
      return { adjustments, totalValue };
    });
  }

  /** Comparaison rapide sans base : utile aux tests de convergence. */
  snapshot(): { qty: Record<string, number>; valueByItem: Record<string, number> } {
    const evs = this.events();
    const q = onHand(evs).byItem;
    const v = valuation(evs);
    return {
      qty: Object.fromEntries([...q].sort()),
      valueByItem: Object.fromEntries([...v].map(([k, x]) => [k, x.value]).sort()),
    };
  }
}
