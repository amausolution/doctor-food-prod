import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { CashError, type Approver } from "@fastfood/core";
import { CashRepo, migrate, migrations, verifyAuditChain, checksum, MigrationError, type SqlDriver } from "./index.js";
import { openNodeSqlite } from "./testing/nodeSqlite.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const mgr: Approver = { userId: "u-mgr", role: "manager" };
const cashierA: Approver = { userId: "u-c1", role: "cashier" };

let db: SqlDriver & { close(): void };
let repo: CashRepo;
let n = 0;
let clock = 0;

function setup() {
  db = openNodeSqlite();
  migrate(db, migrations);
  n = 0;
  clock = Date.parse("2026-03-10T08:00:00Z");
  db.run("INSERT INTO establishment (id, name, created_at) VALUES ('e1','Chez Test','2026-01-01T00:00:00Z')");
  db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES ('dev1','e1','Caisse 1','pos','2026-01-01T00:00:00Z')");
  for (const [id, role] of [["u-c1", "cashier"], ["u-c2", "cashier"], ["u-mgr", "manager"]] as const) {
    db.run("INSERT INTO app_user (id, establishment_id, display_name, role, created_at) VALUES (?, 'e1', ?, ?, '2026-01-01T00:00:00Z')", [id, id, role]);
  }
  repo = new CashRepo({
    db,
    hash: sha,
    newId: () => `id-${++n}`,
    now: () => new Date((clock += 1000)).toISOString(),
  });
  repo.ensureTicketSequence("dev1", "C1");
}

const order = (_label: string, total: number, extra: Partial<Parameters<CashRepo["recordSale"]>[1]["order"]> = {}) => ({
  channel: "counter" as const,
  serviceType: "takeaway" as const,
  total,
  businessDay: "2026-03-10",
  lines: [{ itemId: "burger", name: "Hamburger", qty: 1, unitPrice: total, lineTotal: total }],
  ...extra,
});

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof CashError ? e.code : String((e as Error).message);
  }
  return undefined;
}

const open = (operator = "u-c1", drawer = "drawer-1") =>
  repo.openSession({ deviceId: "dev1", drawerId: drawer, operatorId: operator, openingFloat: 20000, openingCount: { 10000: 1, 5000: 1, 1000: 5 }, businessDay: "2026-03-10" });

beforeEach(setup);

describe("migrations", () => {
  it("s'appliquent une fois et sont rejouables", () => {
    const fresh = openNodeSqlite();
    expect(migrate(fresh, migrations)).toEqual(Array.from({ length: 27 }, (_, i) => i + 1));
    expect(migrate(fresh, migrations)).toEqual([]);
  });
  it("détectent une migration modifiée après application", () => {
    const fresh = openNodeSqlite();
    migrate(fresh, migrations);
    const tampered = [{ ...migrations[0]!, sql: migrations[0]!.sql + "\n-- modif" }];
    expect(() => migrate(fresh, tampered)).toThrow(MigrationError);
    expect(checksum("a")).not.toBe(checksum("b"));
  });
  it("annulent entièrement une migration qui échoue", () => {
    const fresh = openNodeSqlite();
    expect(() => migrate(fresh, [{ version: 1, name: "bad", sql: "CREATE TABLE t(a TEXT) STRICT; INSERT INTO inexistante VALUES (1);" }])).toThrow();
    expect(fresh.all("SELECT name FROM sqlite_master WHERE name = 't'")).toEqual([]);
  });
});

describe("règles en base (défense en profondeur)", () => {
  it("refuse une commande sans session ouverte", () => {
    const s = open();
    repo.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 20000 }, "u-c1");
    expect(() =>
      db.run("INSERT INTO sales_order (id, session_id, number, channel, service_type, status, total, business_day, created_at) VALUES ('o','" + s + "','T1','counter','takeaway','paid',1000,'2026-03-10','x')"),
    ).toThrow(/SESSION_NOT_OPEN/);
  });
  it("refuse deux sessions ouvertes sur le même tiroir ou pour le même opérateur", () => {
    open("u-c1", "drawer-1");
    expect(code(() => open("u-c2", "drawer-1"))).toBe("SESSION_ALREADY_OPEN");
    expect(code(() => open("u-c1", "drawer-2"))).toBe("SESSION_ALREADY_OPEN");
    expect(() => open("u-c2", "drawer-2")).not.toThrow();
  });
  it("interdit de stocker un montant décimal", () => {
    const s = open();
    expect(() => db.run("INSERT INTO cash_movement (id, session_id, kind, amount, reason, approved_by, at) VALUES ('m', ?, 'in', 10.5, 'x', 'u-mgr', 't')", [s])).toThrow();
  });
  it("rend l'audit, le Z, les mouvements et les paiements immuables", () => {
    const s = open();
    repo.recordSale(s, { order: order("T1", 1000), payments: [{ method: "cash", amount: 1000, tendered: 1000 }] }, "u-c1");
    expect(() => db.run("UPDATE audit_log SET action = 'x'")).toThrow(/IMMUTABLE/);
    expect(() => db.run("DELETE FROM audit_log")).toThrow(/IMMUTABLE/);
    expect(() => db.run("DELETE FROM payment")).toThrow(/IMMUTABLE/);
    expect(() => db.run("UPDATE payment SET amount = 1")).toThrow(/PAYMENT_FIELDS_IMMUTABLE/);
    expect(() => db.run("UPDATE sales_order SET total = 1")).toThrow(/ORDER_FIELDS_IMMUTABLE/);
    expect(() => db.run("UPDATE sales_order SET status = 'cancelled'")).toThrow(/PAID_ORDER_IMMUTABLE/);
    expect(() => db.run("UPDATE order_line SET qty = 9")).toThrow(/IMMUTABLE/);
  });
  it("garantit l'unicité de la référence mobile money par opérateur", () => {
    const s = open();
    repo.recordSale(s, { order: order("T1", 1000), payments: [{ method: "mobile_money", amount: 1000, provider: "wave", reference: "TX1" }] }, "u-c1");
    expect(() =>
      db.run(
        "INSERT INTO payment (id, order_id, session_id, method, provider, reference, amount, at) SELECT 'dup', order_id, session_id, 'mobile_money', 'wave', 'TX1', 1, 't' FROM payment LIMIT 1",
      ),
    ).toThrow(/UNIQUE/);
  });
});

describe("session de caisse — flux complet", () => {
  it("aucune vente sans session ouverte (noyau + base)", () => {
    expect(code(() => repo.recordSale("inconnue", { order: order("T1", 1000), payments: [{ method: "cash", amount: 1000 }] }, "u-c1"))).toBe("SESSION_NOT_OPEN");
  });

  it("espèces : ouvre le tiroir et calcule le rendu ; mobile money : pas de tiroir", () => {
    const s = open();
    const cash = repo.recordSale(s, { order: order("T1", 1703), roundingAdjustment: 2, payments: [{ method: "cash", amount: 1705, tendered: 2000 }] }, "u-c1");
    expect(cash).toMatchObject({ openDrawer: true, changeDue: 295 });
    const momo = repo.recordSale(s, { order: order("T2", 3000), payments: [{ method: "mobile_money", amount: 3000, provider: "wave", reference: "W1" }] }, "u-c1");
    expect(momo.openDrawer).toBe(false);
    expect(db.all("SELECT kind FROM drawer_event WHERE kind = 'sale'")).toHaveLength(1);
    expect(db.get<{ reconciliation_status: string }>("SELECT reconciliation_status FROM payment WHERE reference = 'W1'")?.reconciliation_status).toBe("to_reconcile");
  });

  it("commande téléphonique : clôture refusée tant qu'elle est en attente, puis encaissée", () => {
    const s = open();
    const o = repo.createPendingOrder(s, order("TEL-1", 4500, { channel: "phone", serviceType: "delivery" }), "u-c1");
    expect(code(() => repo.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 20000 }, "u-c1"))).toBe("PENDING_ORDERS");
    repo.recordSale(s, { orderId: o, order: order("TEL-1", 4500, { channel: "phone" }), payments: [{ method: "cash", amount: 4500, tendered: 5000 }] }, "u-c1");
    expect(db.get<{ status: string }>("SELECT status FROM sales_order WHERE id = ?", [o])?.status).toBe("paid");
    expect(() => repo.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 24500 }, "u-c1")).not.toThrow();
  });

  it("annulation d'une commande en attente : motif + manager obligatoires", () => {
    const s = open();
    const o = repo.createPendingOrder(s, order("TEL-2", 1000, { channel: "phone" }), "u-c1");
    expect(code(() => repo.cancelPendingOrder(s, o, "client injoignable", cashierA))).toBe("APPROVAL_REQUIRED");
    expect(code(() => repo.cancelPendingOrder(s, o, " ", mgr))).toBe("REASON_REQUIRED");
    repo.cancelPendingOrder(s, o, "client injoignable", mgr);
    expect(() => repo.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 20000 }, "u-c1")).not.toThrow();
  });

  it("mouvements et No sale : tracés ; la sortie du caissier s'enregistre, le manager la valide ou la rejette", () => {
    const s = open();
    const m1 = repo.addMovement(s, { kind: "out", amount: 3000, reason: "achat de glace", by: cashierA });
    repo.addMovement(s, { kind: "in", amount: 1000, reason: "apport", by: cashierA }); // une entrée n'a rien à valider
    const m3 = repo.addMovement(s, { kind: "out", amount: 500, reason: "gaz", by: mgr }); // saisie par le manager : déjà validée
    expect(repo.pendingMovements().map((m) => m.id)).toEqual([m1]);
    expect(repo.movementReview(m3)?.decision).toBe("validated");
    expect(code(() => repo.reviewMovement(m1, "validated", cashierA))).toBe("APPROVAL_REQUIRED");
    expect(code(() => repo.reviewMovement(m1, "rejected", mgr))).toBe("REASON_REQUIRED");
    repo.reviewMovement(m1, "rejected", mgr, "pas de justificatif");
    expect(repo.movementReview(m1)).toMatchObject({ decision: "rejected", reason: "pas de justificatif" });
    expect(repo.pendingMovements()).toEqual([]);
    expect(code(() => repo.reviewMovement(m1, "validated", mgr))).toBe("ALREADY_DECIDED");
    expect(code(() => repo.reviewMovement("inconnu", "validated", mgr))).toBe("NOT_FOUND");
    repo.noSale(s, "monnaie", mgr);
    expect(db.all("SELECT kind FROM drawer_event WHERE kind IN ('movement','no_sale')")).toHaveLength(4);
  });

  it("clôture : Z numéroté, concilié au franc près, immuable ; plus aucune vente ensuite", () => {
    const s = open();
    repo.recordSale(s, { order: order("T1", 2000), payments: [{ method: "cash", amount: 2000, tendered: 2000 }] }, "u-c1");
    repo.recordSale(s, { order: order("T2", 3000), payments: [{ method: "mobile_money", amount: 3000, provider: "orange_money", reference: "OM1" }] }, "u-c1");
    repo.addMovement(s, { kind: "out", amount: 5000, reason: "dépôt coffre", by: mgr });
    const { z, zNumber } = repo.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 17000, closingCount: { 10000: 1, 5000: 1, 2000: 1 } }, "u-c1");
    expect(zNumber).toBe(1);
    expect(z.expectedCash).toBe(20000 + 2000 - 5000);
    expect(z.variance).toBe(0);
    expect(z.salesTotal).toBe(5000);
    expect(z.mobileByProvider).toEqual({ orange_money: 3000 });
    expect(code(() => repo.recordSale(s, { order: order("T3", 500), payments: [{ method: "cash", amount: 500 }] }, "u-c1"))).toBe("SESSION_NOT_OPEN");
    expect(() => db.run("UPDATE z_report SET payload = '{}'")).toThrow(/IMMUTABLE/);
    expect(() => db.run("UPDATE cash_session SET counted_cash = 1 WHERE id = ?", [s])).toThrow(/SESSION_CLOSED_IMMUTABLE/);
    // une 2e session obtient le Z n°2
    const s2 = open("u-c2", "drawer-2");
    expect(repo.closeAndValidate(s2, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 20000 }, "u-c2").zNumber).toBe(2);
  });

  it("annule tout si une étape échoue (aucune écriture partielle)", () => {
    const s = open();
    repo.recordSale(s, { order: order("T1", 1000), payments: [{ method: "mobile_money", amount: 1000, provider: "wave", reference: "DUP" }] }, "u-c1");
    const before = db.get<{ c: number }>("SELECT COUNT(*) AS c FROM sales_order")!.c;
    expect(code(() => repo.recordSale(s, { order: order("T2", 500), payments: [{ method: "mobile_money", amount: 500, provider: "wave", reference: "DUP" }] }, "u-c1"))).toBe("DUPLICATE_REFERENCE");
    expect(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM sales_order")!.c).toBe(before);
  });

  it("alimente l'outbox de façon idempotente et la chaîne d'audit reste intègre", () => {
    const s = open();
    repo.recordSale(s, { order: order("T1", 1000), payments: [{ method: "cash", amount: 1000, tendered: 1000 }] }, "u-c1");
    repo.closeAndValidate(s, { approvedBy: { userId: "u-mgr", role: "manager" }, countedCash: 21000 }, "u-c1");
    const keys = db.all<{ idempotency_key: string }>("SELECT idempotency_key FROM outbox").map((r) => r.idempotency_key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBe(4); // opened, sale, closed, closure_validated
    expect(verifyAuditChain(db, sha)).toEqual({ ok: true });
  });

  it("l'état se reconstruit à l'identique depuis le journal (reprise après coupure)", () => {
    const s = open();
    repo.recordSale(s, { order: order("T1", 1000), payments: [{ method: "cash", amount: 1000, tendered: 1000 }] }, "u-c1");
    const state = repo.loadState(s)!;
    expect(state).toMatchObject({ status: "open", cashSales: 1000, salesCount: 1, openingFloat: 20000 });
    const reopened = new CashRepo({ db, hash: sha, newId: () => `x-${++n}`, now: () => new Date((clock += 1000)).toISOString() });
    expect(reopened.loadState(s)).toEqual(state);
  });
});
