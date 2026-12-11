import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CashRepo, migrate, migrations, type SqlDriver } from "@fastfood/db";
import { openNodeSqlite } from "@fastfood/db/src/testing/nodeSqlite.js";
import { backoffMs, ClockDriftError, compareHlc, decodeHlc, encodeHlc, HlcClock, SyncEngine, type SyncTransport } from "./index.js";
import { FakeServer } from "./testing/fakeServer.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("HLC", () => {
  it("est strictement croissant même si l'horloge murale recule ou stagne", () => {
    let t = 1_000_000;
    const c = new HlcClock("A", () => t);
    const a = c.tick();
    const b = c.tick(); // même milliseconde
    t -= 5000; // horloge qui recule
    const d = c.tick();
    expect(compareHlc(a, b)).toBeLessThan(0);
    expect(compareHlc(b, d)).toBeLessThan(0);
  });
  it("encode/décode et se trie lexicographiquement", () => {
    const h = { wall: 1_700_000_000_000, counter: 7, node: "dev-A" };
    expect(decodeHlc(encodeHlc(h))).toEqual(h);
    expect(encodeHlc({ ...h, wall: h.wall + 1 }) > encodeHlc({ ...h, counter: 99999 })).toBe(true);
  });
  it("receive garantit que le prochain événement local est postérieur au distant", () => {
    const a = new HlcClock("A", () => 5_000_000);
    const b = new HlcClock("B", () => 4_999_000); // horloge en retard
    const fromA = a.tick();
    b.receive(fromA);
    expect(compareHlc(b.tick(), fromA)).toBeGreaterThan(0);
  });
  it("rejette une horloge distante trop en avance", () => {
    const b = new HlcClock("B", () => 1_000_000, undefined, 60_000);
    const far = encodeHlc({ wall: 1_000_000 + 10 * 60_000, counter: 0, node: "A" });
    expect(() => b.receive(far)).toThrow(ClockDriftError);
  });
  it("reprend après redémarrage sans régresser", () => {
    let t = 2_000_000;
    const c1 = new HlcClock("A", () => t);
    const last = c1.tick();
    const c2 = new HlcClock("A", () => t - 10_000, last); // PC redémarré avec heure en retard
    expect(compareHlc(c2.tick(), last)).toBeGreaterThan(0);
  });
});

describe("backoff", () => {
  it("croît exponentiellement et plafonne à 5 minutes", () => {
    expect([0, 1, 2, 3].map((n) => backoffMs(n))).toEqual([1000, 2000, 4000, 8000]);
    expect(backoffMs(30)).toBe(300_000);
  });
});

// ───────── Outils de test : un « poste » complet (base locale + dépôt de caisse + moteur de sync) ─────────
interface Poste {
  id: string;
  db: SqlDriver;
  repo: CashRepo;
  engine: SyncEngine;
  clock: HlcClock;
  time: { ms: number };
  online: { value: boolean };
}

function makePoste(id: string, server: FakeServer, startMs: number): Poste {
  const db = openNodeSqlite();
  migrate(db, migrations);
  const time = { ms: startMs };
  const online = { value: true };
  const clock = new HlcClock(id, () => time.ms);
  let n = 0;
  db.run("INSERT INTO establishment (id, name, created_at) VALUES ('e1','Chez Test','2026-01-01T00:00:00Z')");
  db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES (?, 'e1', ?, 'pos', '2026-01-01T00:00:00Z')", [id, id]);
  for (const u of [`${id}-cashier`, `${id}-mgr`]) {
    db.run("INSERT INTO app_user (id, establishment_id, display_name, role, created_at) VALUES (?, 'e1', ?, ?, '2026-01-01T00:00:00Z')", [u, u, u.endsWith("mgr") ? "manager" : "cashier"]);
  }
  const transport: SyncTransport = {
    push: async (r) => {
      if (!online.value) throw new Error("hors ligne");
      return server.push(r);
    },
    pull: async (r) => {
      if (!online.value) throw new Error("hors ligne");
      return server.pull(r);
    },
  };
  const repo = new CashRepo({
    db,
    hash: sha,
    newId: () => `${id}-${++n}`,
    now: () => new Date((time.ms += 10)).toISOString(),
    stamp: () => clock.tick(),
  });
  repo.ensureTicketSequence(id, id);
  const engine = new SyncEngine({ deviceId: id, db, transport, clock, now: () => time.ms, pullPageSize: 25 });
  return { id, db, repo, engine, clock, time, online };
}

function sell(p: Poste, session: string, i: number): { cash: number; total: number } {
  const total = 1000 + i;
  const order = {
    channel: "counter" as const,
    serviceType: "takeaway" as const,
    total,
    businessDay: "2026-03-10",
    lines: [{ itemId: "burger", name: "Hamburger", qty: 1, unitPrice: total, lineTotal: total }],
  };
  if (i % 2 === 0) {
    p.repo.recordSale(session, { order, payments: [{ method: "cash", amount: total, tendered: total + 500 }] }, `${p.id}-cashier`);
    return { cash: total, total };
  }
  p.repo.recordSale(session, { order, payments: [{ method: "mobile_money", amount: total, provider: "wave", reference: `${p.id}-REF${i}` }] }, `${p.id}-cashier`);
  return { cash: 0, total };
}

const openSession = (p: Poste) =>
  p.repo.openSession({ deviceId: p.id, drawerId: `${p.id}-drawer`, operatorId: `${p.id}-cashier`, openingFloat: 20000, businessDay: "2026-03-10" });

describe("synchronisation de l'outbox", () => {
  it("envoie par lots de 500 maximum", async () => {
    const server = new FakeServer();
    const p = makePoste("A", server, 1_700_000_000_000);
    const s = openSession(p);
    for (let i = 0; i < 1199; i++) {
      p.db.run(
        "INSERT INTO outbox (id, op_type, entity, entity_id, payload, idempotency_key, created_at) VALUES (?, 'x', 'e', 'id', '{}', ?, ?)",
        [`bulk-${i}`, `bulk:${i}`, new Date(p.time.ms + i).toISOString()],
      );
    }
    const sizes: number[] = [];
    const orig = server.push.bind(server);
    server.push = async (r) => (sizes.push(r.ops.length), orig(r));
    const sum = await p.engine.sync();
    expect(sum.error).toBeUndefined();
    expect(Math.max(...sizes)).toBeLessThanOrEqual(500);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(1200); // 1199 + l'ouverture de session
    expect(p.engine.status().pending).toBe(0);
    expect(s).toBeTruthy();
  });

  it("réseau coupé : les opérations restent en attente avec backoff, puis partent sans doublon", async () => {
    const server = new FakeServer();
    const p = makePoste("A", server, 1_700_000_000_000);
    const s = openSession(p);
    p.online.value = false;
    for (let i = 0; i < 5; i++) sell(p, s, i);
    const r1 = await p.engine.sync();
    expect(r1.error).toBeDefined();
    expect(p.engine.status().pending).toBe(6);
    expect(server.ops).toHaveLength(0);
    // Le backoff retarde le prochain essai
    p.online.value = true;
    expect((await p.engine.sync()).pushed).toBe(0);
    p.time.ms += 10_000;
    expect((await p.engine.sync()).pushed).toBe(6);
    expect(server.ops).toHaveLength(6);
    expect(p.engine.status().pending).toBe(0);
  });

  it("réponse perdue : le rejeu est reconnu comme doublon, jamais deux fois côté serveur", async () => {
    const server = new FakeServer();
    const p = makePoste("A", server, 1_700_000_000_000);
    const s = openSession(p);
    sell(p, s, 1);
    server.loseResponse = 1;
    expect((await p.engine.sync()).error).toBeDefined();
    expect(server.ops).toHaveLength(2); // enregistrées malgré la réponse perdue
    p.time.ms += 10_000;
    const r = await p.engine.sync();
    expect(r.duplicates).toBe(2);
    expect(server.ops).toHaveLength(2);
    expect(p.engine.status().pending).toBe(0);
  });

  it("une opération rejetée passe en file morte sans bloquer les autres", async () => {
    const server = new FakeServer();
    const p = makePoste("A", server, 1_700_000_000_000);
    const s = openSession(p);
    sell(p, s, 2);
    sell(p, s, 4);
    const keys = p.db.all<{ idempotency_key: string }>("SELECT idempotency_key FROM outbox ORDER BY rowid").map((r) => r.idempotency_key);
    server.rejectKeys.add(keys[1]!);
    const r = await p.engine.sync();
    expect(r.rejected).toBe(1);
    expect(r.pushed).toBe(2);
    expect(p.engine.status()).toMatchObject({ pending: 0, dead: 1 });
    p.time.ms += 3_600_000;
    expect((await p.engine.sync()).pushed).toBe(0); // la file morte n'est pas rejouée
  });

  it("les opérations « à réessayer » sont reprogrammées avec backoff", async () => {
    const server = new FakeServer();
    const p = makePoste("A", server, 1_700_000_000_000);
    openSession(p);
    const key = p.db.get<{ idempotency_key: string }>("SELECT idempotency_key FROM outbox")!.idempotency_key;
    server.retryKeys.add(key);
    expect((await p.engine.sync()).retried).toBe(1);
    server.retryKeys.clear();
    expect((await p.engine.sync()).pushed).toBe(0); // trop tôt
    p.time.ms += 5000;
    expect((await p.engine.sync()).pushed).toBe(1);
  });

  it("alerte si l'horloge du poste dérive de plus de 2 minutes par rapport au serveur", async () => {
    const server = new FakeServer();
    const p = makePoste("A", server, 1_700_000_000_000);
    openSession(p);
    server.serverTime = () => p.time.ms - 3 * 60_000; // le poste est en avance de 3 min
    await p.engine.sync();
    expect(p.engine.status()).toMatchObject({ driftAlert: true, clockDriftMs: 180_000 });
    server.serverTime = () => p.time.ms - 1000;
    await p.engine.sync();
    expect(p.engine.status().driftAlert).toBe(false);
  });

  it("la lecture reprend au bon curseur après une coupure en cours de pagination", async () => {
    const server = new FakeServer();
    const a = makePoste("A", server, 1_700_000_000_000);
    const b = makePoste("B", server, 1_700_000_000_000);
    const sa = openSession(a);
    for (let i = 0; i < 60; i++) sell(a, sa, i);
    await a.engine.sync();
    // B lit par pages de 25 ; le réseau tombe après la première page
    let calls = 0;
    const orig = server.pull.bind(server);
    server.pull = async (r) => {
      if (++calls === 2) throw new Error("coupure");
      return orig(r);
    };
    const r1 = await b.engine.sync();
    expect(r1.error).toBeDefined();
    expect(b.engine.status().cursor).toBe(25);
    const r2 = await b.engine.sync();
    expect(r2.error).toBeUndefined();
    expect(b.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM remote_event")!.n).toBe(61);
    expect(b.engine.status().cursor).toBe(61);
    expect((await b.engine.sync()).pulled).toBe(0); // rien de rejoué
  });
});

describe("deux postes hors ligne (critère de recette : 100 ventes, aucune perte ni doublon)", () => {
  it("converge exactement après coupures et réponses perdues", async () => {
    const server = new FakeServer();
    const A = makePoste("A", server, 1_700_000_000_000);
    const B = makePoste("B", server, 1_700_000_000_000);
    const sessions = { A: openSession(A), B: openSession(B) };
    A.online.value = false;
    B.online.value = false;

    const cashTotals = { A: 0, B: 0 };
    const salesTotals = { A: 0, B: 0 };
    for (let i = 0; i < 50; i++) {
      for (const p of [A, B]) {
        const r = sell(p, sessions[p.id as "A" | "B"], i);
        cashTotals[p.id as "A" | "B"] += r.cash;
        salesTotals[p.id as "A" | "B"] += r.total;
      }
      if (i % 10 === 0) {
        await A.engine.sync();
        await B.engine.sync(); // tentatives pendant la coupure : échecs, backoff
      }
    }
    for (const p of [A, B]) {
      const counted = 20000 + cashTotals[p.id as "A" | "B"];
      p.repo.closeAndValidate(sessions[p.id as "A" | "B"], { approvedBy: { userId: `${p.id}-cashier`, role: "manager" }, countedCash: counted }, `${p.id}-cashier`);
    }
    expect(A.engine.status().pending).toBe(53);
    expect(B.engine.status().pending).toBe(53);

    // Retour d'Internet, mais instable
    A.online.value = true;
    B.online.value = true;
    server.failBefore = 2;
    server.loseResponse = 2;
    server.pullFailures = 1;
    for (let round = 0; round < 20; round++) {
      A.time.ms += 60_000;
      B.time.ms += 60_000;
      await A.engine.sync();
      await B.engine.sync();
      if (A.engine.status().pending === 0 && B.engine.status().pending === 0) break;
    }
    // un dernier tour pour que chacun lise les écritures de l'autre
    for (let k = 0; k < 2; k++) {
      await A.engine.sync();
      await B.engine.sync();
    }

    // 1) Rien de perdu, rien en double sur le serveur : 2 × (ouverture + 50 ventes + clôture + validation)
    expect(server.ops).toHaveLength(106);
    expect(new Set(server.ops.map((o) => o.idempotencyKey)).size).toBe(106);
    expect(A.engine.status()).toMatchObject({ pending: 0, dead: 0 });
    expect(B.engine.status()).toMatchObject({ pending: 0, dead: 0 });

    // 2) Chaque poste a reçu exactement les 53 opérations de l'autre
    expect(A.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM remote_event WHERE origin_device = 'B'")!.n).toBe(53);
    expect(B.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM remote_event WHERE origin_device = 'A'")!.n).toBe(53);
    expect(A.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM remote_event WHERE origin_device = 'A'")!.n).toBe(0);

    // 3) Les totaux recalculés depuis le serveur = ceux des bases locales
    const serverSales = (dev: string) =>
      server.ops
        .filter((o) => o.originDevice === dev)
        .map((o) => JSON.parse(o.payload) as { type: string; total?: number })
        .filter((e) => e.type === "sale")
        .reduce((s, e) => s + (e.total ?? 0), 0);
    expect(serverSales("A")).toBe(salesTotals.A);
    expect(serverSales("B")).toBe(salesTotals.B);
    for (const p of [A, B]) {
      const local = p.db.get<{ t: number }>("SELECT SUM(total) AS t FROM sales_order")!.t;
      expect(local).toBe(salesTotals[p.id as "A" | "B"]);
    }

    // 4) Ordre causal : HLC strictement croissant par poste, et chaque poste a avancé son horloge après avoir lu l'autre
    for (const p of [A, B]) {
      const hlcs = p.db.all<{ hlc: string }>("SELECT hlc FROM outbox ORDER BY rowid").map((r) => r.hlc);
      for (let i = 1; i < hlcs.length; i++) expect(compareHlc(hlcs[i - 1]!, hlcs[i]!)).toBeLessThan(0);
    }
    const maxRemoteForA = A.db.get<{ h: string }>("SELECT MAX(hlc) AS h FROM remote_event")!.h;
    expect(compareHlc(A.clock.tick(), maxRemoteForA)).toBeGreaterThan(0);
  }, 30_000);
});
