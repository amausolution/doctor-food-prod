import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { CashError, parseStatementCsv, type Approver } from "@fastfood/core";
import { CashRepo, findTicketNumberGaps, MobileMoneyRepo, migrate, migrations, verifyTicketChain, type SqlDriver } from "./index.js";
import { openNodeSqlite } from "./testing/nodeSqlite.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const mgr: Approver = { userId: "u-mgr", role: "manager" };

let db: SqlDriver;
let repo: CashRepo;
let mobile: MobileMoneyRepo;
let n = 0;
let clock = 0;

function setup() {
  db = openNodeSqlite();
  migrate(db, migrations);
  n = 0;
  clock = Date.parse("2026-03-10T08:00:00Z");
  db.run("INSERT INTO establishment (id, name, created_at) VALUES ('e1','Chez Test','2026-01-01T00:00:00Z')");
  for (const d of ["dev1", "dev2"]) {
    db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES (?, 'e1', ?, 'pos', '2026-01-01T00:00:00Z')", [d, d]);
  }
  for (const [id, role] of [["u1", "cashier"], ["u2", "cashier"], ["u-mgr", "manager"]] as const) {
    db.run("INSERT INTO app_user (id, establishment_id, display_name, role, created_at) VALUES (?, 'e1', ?, ?, '2026-01-01T00:00:00Z')", [id, id, role]);
  }
  const deps = { db, hash: sha, newId: () => `id-${++n}`, now: () => new Date((clock += 1000)).toISOString() };
  repo = new CashRepo({ ...deps, options: { varianceThreshold: 500, mobileApprovalThreshold: 50_000 } });
  mobile = new MobileMoneyRepo(deps);
  repo.ensureTicketSequence("dev1", "C1");
  repo.ensureTicketSequence("dev2", "C2");
}
beforeEach(setup);

const ord = (total: number, businessDay = "2026-03-10", channel: "counter" | "phone" = "counter") => ({
  channel,
  serviceType: "takeaway" as const,
  total,
  businessDay,
  lines: [{ itemId: "b", name: "Hamburger", qty: 1, unitPrice: total, lineTotal: total }],
});
const cash = (t: number) => [{ method: "cash" as const, amount: t, tendered: t }];
const momo = (t: number, ref: string, provider = "wave") => [{ method: "mobile_money" as const, amount: t, provider, reference: ref }];
const open = (dev = "dev1", user = "u1", drawer = "dr1") =>
  repo.openSession({ deviceId: dev, drawerId: drawer, operatorId: user, openingFloat: 0, businessDay: "2026-03-10" });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof CashError ? e.code : (e as Error).message;
  }
};

describe("numérotation des tickets", () => {
  it("numéros continus, préfixés par poste, sans trou", () => {
    const s = open();
    const nums = [1, 2, 3].map((i) => repo.recordSale(s, { order: ord(1000 * i), payments: cash(1000 * i) }, "u1").ticketNumber);
    expect(nums).toEqual(["C1-000001", "C1-000002", "C1-000003"]);
    expect(findTicketNumberGaps(db, "dev1")).toEqual([]);
  });

  it("un échec en cours de vente ne consomme aucun numéro", () => {
    const s = open();
    repo.recordSale(s, { order: ord(1000), payments: momo(1000, "DUP") }, "u1");
    expect(code(() => repo.recordSale(s, { order: ord(500), payments: momo(500, "dup") }, "u1"))).toBe("DUPLICATE_REFERENCE");
    expect(repo.recordSale(s, { order: ord(700), payments: cash(700) }, "u1").ticketNumber).toBe("C1-000002");
    expect(findTicketNumberGaps(db, "dev1")).toEqual([]);
  });

  it("deux postes ne peuvent jamais produire le même numéro", () => {
    const sA = open("dev1", "u1", "dr1");
    const sB = open("dev2", "u2", "dr2");
    const a = repo.recordSale(sA, { order: ord(1000), payments: cash(1000) }, "u1").ticketNumber;
    const b = repo.recordSale(sB, { order: ord(1000), payments: cash(1000) }, "u2").ticketNumber;
    expect(a).toBe("C1-000001");
    expect(b).toBe("C2-000001");
    expect(() => repo.ensureTicketSequence("dev2", "C1")).toThrow(); // préfixe déjà pris par dev1 ou différent
  });

  it("la séquence ne peut qu'avancer de 1 et ne peut pas être supprimée", () => {
    expect(() => db.run("UPDATE ticket_sequence SET last_seq = last_seq + 5 WHERE device_id = 'dev1'")).toThrow(/SEQUENCE_MUST_INCREMENT_BY_ONE/);
    expect(() => db.run("UPDATE ticket_sequence SET last_seq = 0 WHERE device_id = 'dev1'")).toThrow(/SEQUENCE_MUST_INCREMENT_BY_ONE/);
    expect(() => db.run("UPDATE ticket_sequence SET prefix = 'ZZ' WHERE device_id = 'dev1'")).toThrow(/SEQUENCE_MUST_INCREMENT_BY_ONE/);
    expect(() => db.run("DELETE FROM ticket_sequence")).toThrow(/IMMUTABLE/);
  });

  it("refuse de vendre sans séquence provisionnée pour le poste", () => {
    db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES ('dev3','e1','x','pos','t')");
    const s = repo.openSession({ deviceId: "dev3", drawerId: "dr3", operatorId: "u2", openingFloat: 0, businessDay: "2026-03-10" });
    expect(code(() => repo.recordSale(s, { order: ord(1000), payments: cash(1000) }, "u2"))).toMatch(/TICKET_SEQUENCE_MISSING/);
  });

  it("une commande annulée garde son numéro (aucun trou dans la séquence)", () => {
    const s = open();
    const o = repo.createPendingOrder(s, ord(2000, "2026-03-10", "phone"), "u1");
    repo.cancelPendingOrder(s, o, "client injoignable", mgr);
    repo.recordSale(s, { order: ord(1000), payments: cash(1000) }, "u1");
    expect(db.all<{ number: string; status: string }>("SELECT number, status FROM sales_order ORDER BY seq")).toEqual([
      { number: "C1-000001", status: "cancelled" },
      { number: "C1-000002", status: "paid" },
    ]);
    expect(findTicketNumberGaps(db, "dev1")).toEqual([]);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM fiscal_ticket")!.n).toBe(1); // seul le ticket payé est émis
  });

  it("la commande téléphonique garde son numéro de la prise de commande jusqu'au paiement", () => {
    const s = open();
    const o = repo.createPendingOrder(s, ord(4500, "2026-03-10", "phone"), "u1");
    const num = db.get<{ number: string }>("SELECT number FROM sales_order WHERE id = ?", [o])!.number;
    const sale = repo.recordSale(s, { orderId: o, order: ord(4500, "2026-03-10", "phone"), payments: cash(4500) }, "u1");
    expect(sale.ticketNumber).toBe(num);
    expect(sale.callNumber).toBe(1);
  });

  it("le numéro d'appel (chevalet) repart à 1 chaque journée commerciale", () => {
    const s = open();
    const calls = [
      repo.recordSale(s, { order: ord(100, "2026-03-10"), payments: cash(100) }, "u1").callNumber,
      repo.recordSale(s, { order: ord(100, "2026-03-10"), payments: cash(100) }, "u1").callNumber,
      repo.recordSale(s, { order: ord(100, "2026-03-11"), payments: cash(100) }, "u1").callNumber,
    ];
    expect(calls).toEqual([1, 2, 1]);
  });
});

describe("chaîne de hachage des tickets fiscaux", () => {
  it("chaîne les tickets et détecte toute altération", () => {
    const s = open();
    for (let i = 1; i <= 4; i++) repo.recordSale(s, { order: ord(1000 * i), payments: i % 2 ? cash(1000 * i) : momo(1000 * i, `R${i}`) }, "u1");
    expect(verifyTicketChain(db, sha, "dev1")).toEqual({ ok: true, count: 4 });
    // Les tickets émis sont immuables en base…
    expect(() => db.run("UPDATE fiscal_ticket SET total = 1")).toThrow(/IMMUTABLE/);
    expect(() => db.run("DELETE FROM fiscal_ticket")).toThrow(/IMMUTABLE/);
    // …mais même si quelqu'un contourne les triggers, la chaîne le révèle.
    db.exec("DROP TRIGGER trg_fiscal_no_update");
    db.run("UPDATE fiscal_ticket SET total = 999 WHERE chain_seq = 2");
    expect(verifyTicketChain(db, sha, "dev1")).toEqual({ ok: false, brokenAtChainSeq: 2 });
  });
  it("détecte la modification d'un paiement après émission", () => {
    const s = open();
    repo.recordSale(s, { order: ord(1000), payments: cash(1000) }, "u1");
    repo.recordSale(s, { order: ord(2000), payments: cash(2000) }, "u1");
    db.exec("DROP TRIGGER trg_payment_immutable_fields");
    db.run("UPDATE payment SET amount = 1 WHERE amount = 2000");
    expect(verifyTicketChain(db, sha, "dev1")).toEqual({ ok: false, brokenAtChainSeq: 2 });
  });
});

describe("mobile money : références et validation manager", () => {
  it("une même référence écrite différemment est refusée", () => {
    const s = open();
    repo.recordSale(s, { order: ord(1000), payments: momo(1000, "tx 1") }, "u1");
    expect(code(() => repo.recordSale(s, { order: ord(1000), payments: momo(1000, "TX-1") }, "u1"))).toBe("DUPLICATE_REFERENCE");
    expect(db.get<{ reference: string }>("SELECT reference FROM payment")!.reference).toBe("TX1");
  });
  it("au-dessus du seuil, un manager doit valider un mobile money non vérifié", () => {
    const s = open();
    expect(code(() => repo.recordSale(s, { order: ord(60000), payments: momo(60000, "BIG") }, "u1"))).toBe("APPROVAL_REQUIRED");
    expect(() => repo.recordSale(s, { order: ord(60000), payments: momo(60000, "BIG"), approvedBy: mgr }, "u1")).not.toThrow();
  });
});

describe("rapprochement des relevés Wave / Orange Money", () => {
  function seed() {
    const s = open();
    repo.recordSale(s, { order: ord(3000), payments: momo(3000, "W1") }, "u1");
    repo.recordSale(s, { order: ord(2000), payments: momo(2000, "W2") }, "u1");
    repo.recordSale(s, { order: ord(1500), payments: momo(1500, "O1", "orange_money") }, "u1");
    repo.recordSale(s, { order: ord(900), payments: cash(900) }, "u1");
    return s;
  }
  const wave = parseStatementCsv("Reference;Montant\nw1;3 000\nW2;2 500\nW9;700\n", { reference: "Reference", amount: "Montant" });

  it("concilie, signale les litiges et ce qui reste introuvable", () => {
    seed();
    expect(mobile.importStatement("wave", wave, "u-mgr")).toMatchObject({ imported: 3, ignored: 0 });
    expect(mobile.reconcile("u-mgr")).toEqual({ matched: 1, mismatched: 1, stillUnmatchedPayments: 1, unmatchedStatementLines: 1 });
    const status = (ref: string) => db.get<{ reconciliation_status: string }>("SELECT reconciliation_status AS reconciliation_status FROM payment WHERE reference = ?", [ref])!.reconciliation_status;
    expect(status("W1")).toBe("reconciled");
    expect(status("W2")).toBe("disputed");
    expect(status("O1")).toBe("to_reconcile");
    expect(db.get<{ s: string }>("SELECT reconciliation_status AS s FROM payment WHERE method = 'cash'")!.s).toBe("none");
  });

  it("est idempotent : relancer ou réimporter ne change rien et ne duplique pas les opérations", () => {
    seed();
    mobile.importStatement("wave", wave, "u-mgr");
    mobile.reconcile("u-mgr");
    const outboxBefore = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")!.n;
    expect(mobile.importStatement("wave", wave, "u-mgr")).toMatchObject({ imported: 0, ignored: 3 });
    expect(mobile.reconcile("u-mgr")).toEqual({ matched: 0, mismatched: 1, stillUnmatchedPayments: 1, unmatchedStatementLines: 1 });
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")!.n).toBe(outboxBefore);
  });

  it("un relevé tardif de l'autre opérateur règle le reste ; le rapport suit les statuts", () => {
    seed();
    mobile.importStatement("wave", wave, "u-mgr");
    mobile.reconcile("u-mgr");
    mobile.importStatement("orange_money", [{ reference: "o1", amount: 1500, paidAt: null }], "u-mgr");
    expect(mobile.reconcile("u-mgr").matched).toBe(1);
    expect(mobile.report()).toEqual([
      { provider: "orange_money", status: "reconciled", count: 1, amount: 1500 },
      { provider: "wave", status: "disputed", count: 1, amount: 2000 },
      { provider: "wave", status: "reconciled", count: 1, amount: 3000 },
    ]);
  });

  it("liste les paiements non retrouvés depuis plus de N heures", () => {
    seed();
    clock += 30 * 3_600_000;
    expect(mobile.overdue(24).map((p) => p.reference).sort()).toEqual(["O1", "W1", "W2"]);
    expect(mobile.overdue(48)).toEqual([]);
  });

  it("une ligne de relevé ne peut pas être modifiée ni supprimée", () => {
    seed();
    mobile.importStatement("wave", wave, "u-mgr");
    expect(() => db.run("UPDATE mobile_statement_line SET amount = 1")).toThrow(/IMMUTABLE/);
    expect(() => db.run("DELETE FROM mobile_statement_line")).toThrow(/IMMUTABLE/);
  });
});
