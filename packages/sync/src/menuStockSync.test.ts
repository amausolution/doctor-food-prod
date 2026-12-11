import { describe, expect, it } from "vitest";
import { demoCatalog } from "@fastfood/core";
import { makeWorld, stockUp, type World } from "@fastfood/db/src/testing/kit.js";
import { HlcClock, SyncEngine, type SyncTransport } from "./index.js";
import { FakeServer } from "./testing/fakeServer.js";

interface Poste {
  w: World;
  engine: SyncEngine;
  online: { value: boolean };
  time: { ms: number };
}

function poste(id: string, server: FakeServer, opts: { seed: boolean }): Poste {
  const time = { ms: Date.parse("2026-03-10T08:00:00Z") };
  const clock = new HlcClock(id, () => time.ms);
  const w = makeWorld({ deviceId: id, time, hlc: () => clock.tick(), seedCatalog: opts.seed, seedStock: opts.seed });
  const online = { value: true };
  const transport: SyncTransport = {
    push: async (r) => (online.value ? server.push(r) : Promise.reject(new Error("hors ligne"))),
    pull: async (r) => (online.value ? server.pull(r) : Promise.reject(new Error("hors ligne"))),
  };
  const engine = new SyncEngine({
    deviceId: id,
    db: w.db,
    transport,
    clock,
    now: () => time.ms,
    pullPageSize: 40,
    onRemote: (op) => {
      w.stock.applyRemote(op);
      w.catalog.applyRemote({ opType: op.opType, entityId: op.entityId, payload: op.payload, hlc: op.hlc });
    },
  });
  return { w, engine, online, time };
}

async function settle(ps: Poste[], server: FakeServer, rounds = 30): Promise<void> {
  for (let r = 0; r < rounds; r++) {
    for (const p of ps) {
      p.time.ms += 30_000;
      await p.engine.sync();
    }
    if (ps.every((p) => p.engine.status().pending === 0)) {
      for (const p of ps) await p.engine.sync(); // dernier tour de lecture
      return;
    }
  }
  throw new Error("la synchronisation ne converge pas");
}

const sellBurgers = (p: Poste, session: string, qty: number) =>
  p.w.pos.sell(
    [{ itemId: "burger", qty }],
    { sessionId: session, actorId: `${p.w.deviceId}-cashier`, channel: "counter", serviceType: "takeaway", businessDay: "2026-03-10" },
    [{ method: "cash", amount: 1700 * qty, tendered: 1700 * qty }],
  );

describe("menu et stock sur deux postes hors ligne", () => {
  it("le catalogue et le stock convergent exactement après fusion (ventes simultanées du même article)", async () => {
    const server = new FakeServer();
    const A = poste("A", server, { seed: true });
    const B = poste("B", server, { seed: false });

    // A prépare le menu et reçoit la marchandise ; B récupère tout par synchronisation.
    stockUp(A.w);
    await settle([A, B], server);
    expect(B.w.catalog.load().items.map((i) => i.id).sort()).toEqual(demoCatalog().items.map((i) => i.id).sort());
    expect(B.w.stock.onHandAt("bread")).toBe(100);
    expect(B.w.catalog.loadRecipes().size).toBe(4);

    // Coupure : chacun vend de son côté, y compris le MÊME article.
    A.online.value = false;
    B.online.value = false;
    const sA = A.w.openSession();
    const sB = B.w.openSession();
    sellBurgers(A, sA, 10);
    sellBurgers(B, sB, 7);
    B.w.pos.sell(
      [{ itemId: "coca", qty: 5 }],
      { sessionId: sB, actorId: "B-cashier", channel: "counter", serviceType: "takeaway", businessDay: "2026-03-10" },
      [{ method: "mobile_money", amount: 3000, provider: "wave", reference: "BW1" }],
    );
    A.w.stock.waste({ itemId: "bread", qty: 3, reason: "expired", actorId: "A-cashier" });
    const count = B.w.stock.startCount("boissons", "B-cashier");
    B.w.stock.recordCount(count, "fanta-can", 20); // théorique 24 → −4
    B.w.stock.validateCount(count, { userId: "u-mgr", role: "manager" }, { threshold: 100000 });

    // Pendant la coupure, chaque poste ne voit que son propre stock.
    expect(A.w.stock.onHandAt("bread")).toBe(100 - 10 - 3);
    expect(B.w.stock.onHandAt("bread")).toBe(100 - 7);

    // Les deux modifient aussi le prix du burger : le changement le plus récent gagne.
    const burgerA = A.w.catalog.load().items.find((i) => i.id === "burger")!;
    A.time.ms += 1000;
    A.w.catalog.saveItem({ ...burgerA, price: 1800 }, "u-mgr");
    B.time.ms += 60_000;
    B.w.catalog.saveItem({ ...burgerA, price: 1900 }, "u-mgr");

    // Retour d'Internet, instable.
    A.online.value = true;
    B.online.value = true;
    server.failBefore = 2;
    server.loseResponse = 2;
    server.pullFailures = 1;
    await settle([A, B], server);

    // 1) Stock identique partout, et égal à la somme exacte des mouvements.
    const a = A.w.stock.snapshot();
    const b = B.w.stock.snapshot();
    expect(a).toEqual(b);
    expect(a.qty).toMatchObject({
      bread: 100 - 10 - 7 - 3,
      patty: 10000 - 17 * 143,
      "cola-can": 48 - 5,
      "fanta-can": 24 - 4,
      mayo: 10000 - 17 * 20,
    });
    // 2) Même nombre d'événements, aucun doublon.
    const countEv = (w: World) => w.db.get<{ n: number; u: number }>("SELECT COUNT(*) AS n, COUNT(DISTINCT id) AS u FROM stock_event")!;
    expect(countEv(A.w)).toEqual(countEv(B.w));
    expect(countEv(A.w).n).toBe(countEv(A.w).u);
    // 3) Valorisation (coût moyen pondéré) identique des deux côtés.
    expect(A.w.stock.valuation().get("patty")).toEqual(B.w.stock.valuation().get("patty"));
    // 4) Prix : le plus récent (B, 1900) gagne partout.
    for (const p of [A, B]) expect(p.w.catalog.load().items.find((i) => i.id === "burger")!.price).toBe(1900);
    // 5) Les ventes de chaque poste restent propres à leur caisse (tickets distincts, chaînes intactes).
    expect(A.w.db.get<{ t: string }>("SELECT number AS t FROM sales_order")!.t).toBe("A-000001");
    expect(B.w.db.get<{ t: string }>("SELECT MIN(number) AS t FROM sales_order")!.t).toBe("B-000001");
    // 6) Le serveur n'a rien perdu ni dupliqué.
    const keys = server.ops.map((o) => o.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length);
  }, 60_000);

  it("rejouer deux fois les mêmes événements distants ne change rien", async () => {
    const server = new FakeServer();
    const A = poste("A", server, { seed: true });
    const B = poste("B", server, { seed: false });
    stockUp(A.w);
    await settle([A, B], server);
    const before = B.w.stock.snapshot();
    const evs = server.ops.filter((o) => o.opType === "stock_event");
    for (const o of evs) expect(B.w.stock.applyRemote({ opType: o.opType, payload: o.payload, originDevice: o.originDevice })).toBe(false);
    expect(B.w.stock.snapshot()).toEqual(before);
  });
});
