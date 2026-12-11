import { describe, expect, it } from "vitest";
import { CloudService } from "./cloud.js";
import { createContext } from "./context.js";
import { seedDemo } from "./seed.js";

/** Décisions du gérant prises à distance : la caisse les récupère sur le serveur, les applique et renvoie le résultat. */
describe("décisions à distance sur les sorties d'espèces", () => {
  it("valide, rejette, et refuse proprement ce qui est déjà traité", async () => {
    const ctx = createContext({ dbPath: ":memory:" });
    seedDemo(ctx, { menu: "test" });
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'test')", [JSON.stringify({ baseUrl: "https://cloud.test", deviceId: "dev", deviceKey: "k", pairedAt: "2030-01-01T00:00:00Z" }), "2030-01-01T00:00:00Z"]);

    const s = ctx.cash.openSession({ deviceId: ctx.deviceId, drawerId: ctx.drawerId, operatorId: "u-awa", openingFloat: 20000, businessDay: "2030-01-01" });
    const awa = { userId: "u-awa", role: "cashier" as const };
    const m1 = ctx.cash.addMovement(s, { kind: "out", amount: 1000, reason: "Glace", by: awa });
    const m2 = ctx.cash.addMovement(s, { kind: "out", amount: 700, reason: "Sac", by: awa });
    const done = ctx.cash.addMovement(s, { kind: "out", amount: 300, reason: "Gaz", by: { userId: "u-fatou", role: "manager" } }); // déjà validée

    const results: Record<string, { ok: boolean; message: string }> = {};
    let served = false;
    const queue = [
      { id: "c1", type: "movement.review", payload: { movementId: m1, decision: "validated", by: "Fatou" } },
      { id: "c2", type: "movement.review", payload: { movementId: m2, decision: "rejected", reason: "Sans justificatif", by: "Fatou" } },
      { id: "c3", type: "movement.review", payload: { movementId: done, decision: "rejected", reason: "trop tard", by: "Fatou" } },
      { id: "c4", type: "inconnue", payload: {} },
    ];
    const fetchStub = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync/commands") && !served) {
        served = true;
        return new Response(JSON.stringify({ commands: queue }), { status: 200 });
      }
      const m = /\/sync\/commands\/(c\d)\/result$/.exec(url);
      if (m) {
        results[m[1]!] = JSON.parse(String(init?.body));
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;

    let changed = 0;
    ctx.bus.on("change", () => changed++);
    const cloud = new CloudService(ctx, ":memory:", fetchStub);
    expect(await cloud.applyCommands()).toBe(2);
    expect(results.c1).toMatchObject({ ok: true });
    expect(results.c2).toMatchObject({ ok: true });
    expect(results.c3?.ok).toBe(false); // déjà traitée : refus clair, pas d'exception
    expect(results.c3?.message).toMatch(/déjà/);
    expect(results.c4?.ok).toBe(false);
    expect(ctx.cash.movementReview(m1)).toMatchObject({ decision: "validated", by: "Fatou" });
    expect(ctx.cash.movementReview(m2)).toMatchObject({ decision: "rejected" });
    expect(ctx.cash.movementReview(m2)?.reason).toContain("décidé à distance par Fatou");
    expect(ctx.cash.pendingMovements()).toEqual([]);
    expect(ctx.notices.list().some((n) => n.title.startsWith("Dépense rejetée"))).toBe(false); // le décideur n'a pas à être notifié de sa propre décision
    expect(changed).toBe(1); // les écrans connectés sont prévenus
    ctx.db.close();
  });

  it("coupe à distance toutes les sessions PIN du poste", async () => {
    const ctx = createContext({ dbPath: ":memory:" });
    seedDemo(ctx, { menu: "test" });
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'test')", [JSON.stringify({ baseUrl: "https://cloud.test", deviceId: "dev", deviceKey: "k", pairedAt: "2030-01-01T00:00:00Z" }), "2030-01-01T00:00:00Z"]);
    const now = new Date().toISOString();
    ctx.db.run("INSERT INTO auth_session (token_hash, user_id, mode, created_at, last_seen, device) VALUES ('h1', 'u-awa', 'desktop', ?, ?, NULL)", [now, now]);
    ctx.db.run("INSERT INTO auth_session (token_hash, user_id, mode, created_at, last_seen, device) VALUES ('h2', 'u-fatou', 'desktop', ?, ?, NULL)", [now, now]);
    let result: { ok: boolean } | null = null;
    let served = false;
    const fetchStub = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync/commands") && !served) {
        served = true;
        return new Response(JSON.stringify({ commands: [{ id: "c1", type: "sessions.revoke", payload: { by: "Fatou" } }] }), { status: 200 });
      }
      if (url.endsWith("/sync/commands/c1/result")) result = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await new CloudService(ctx, ":memory:", fetchStub).applyCommands()).toBe(1);
    expect(result).toMatchObject({ ok: true });
    expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM auth_session")!.n).toBe(0);
    ctx.db.close();
  });

  it("fait avancer une commande de cuisine et lève une rupture depuis la cuisine en ligne", async () => {
    const ctx = createContext({ dbPath: ":memory:" });
    seedDemo(ctx, { menu: "test" });
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'test')", [JSON.stringify({ baseUrl: "https://cloud.test", deviceId: "dev", deviceKey: "k", pairedAt: "2030-01-01T00:00:00Z" }), "2030-01-01T00:00:00Z"]);
    ctx.db.run("PRAGMA foreign_keys = OFF");
    ctx.kitchen.create("o-1");
    const out = ctx.kitchen.reportOutage("item", "burger", null, "u-awa");
    const results: Record<string, { ok: boolean; message: string }> = {};
    let served = false;
    const queue = [
      { id: "c1", type: "kitchen.status", payload: { id: "o-1", status: "preparing", by: "cuisine1" } },
      { id: "c2", type: "kitchen.status", payload: { id: "o-1", status: "preparing", by: "cuisine1" } }, // double appui : sans effet
      { id: "c3", type: "kitchen.status", payload: { id: "o-1", status: "served", by: "cuisine1" } }, // saut interdit (en préparation → remise sans passer par prête)
      { id: "c4", type: "kitchen.outage.clear", payload: { id: out, by: "cuisine1" } },
      { id: "c5", type: "kitchen.outage.clear", payload: { id: out, by: "cuisine1" } }, // déjà levée
    ];
    const fetchStub = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync/commands") && !served) {
        served = true;
        return new Response(JSON.stringify({ commands: queue }), { status: 200 });
      }
      const m = /\/sync\/commands\/(c\d)\/result$/.exec(url);
      if (m) results[m[1]!] = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await new CloudService(ctx, ":memory:", fetchStub).applyCommands();
    expect(results.c1?.ok).toBe(true);
    expect(results.c2?.ok).toBe(true);
    expect(results.c3?.ok).toBe(false);
    expect(results.c4?.ok).toBe(true);
    expect(results.c5?.ok).toBe(false);
    expect(ctx.db.get<{ status: string }>("SELECT status FROM kitchen_ticket WHERE order_id = 'o-1'")?.status).toBe("preparing");
    expect(ctx.kitchen.activeOutages()).toEqual([]);
    ctx.db.close();
  });

  it("sort et jette des ingrédients depuis la cuisine en ligne (mêmes règles que l'écran de la caisse)", async () => {
    const ctx = createContext({ dbPath: ":memory:" });
    seedDemo(ctx, { menu: "test" });
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'test')", [JSON.stringify({ baseUrl: "https://cloud.test", deviceId: "dev", deviceKey: "k", pairedAt: "2030-01-01T00:00:00Z" }), "2030-01-01T00:00:00Z"]);
    ctx.db.run("PRAGMA foreign_keys = OFF");
    ctx.stock.receive({ actorId: "u-fatou", lines: [{ itemId: "bread", qty: 50, totalCost: 5000 }] });
    const before = ctx.stock.expiryReport().find((r) => r.itemId === "bread")!.usable;
    const results: Record<string, { ok: boolean; message: string }> = {};
    let served = false;
    const queue = [
      { id: "c1", type: "kitchen.ingredient.take", payload: { id: "bread", qty: 5, by: "cuisine1" } },
      { id: "c2", type: "kitchen.ingredient.take", payload: { id: "inconnu", qty: 1, by: "cuisine1" } },
      { id: "c3", type: "kitchen.ingredient.discard", payload: { id: "bread", by: "cuisine1" } },
    ];
    const fetchStub = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync/commands") && !served) {
        served = true;
        return new Response(JSON.stringify({ commands: queue }), { status: 200 });
      }
      const m = /\/sync\/commands\/(c\d)\/result$/.exec(url);
      if (m) results[m[1]!] = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await new CloudService(ctx, ":memory:", fetchStub).applyCommands();
    expect(results.c1?.ok).toBe(true);
    expect(results.c2?.ok).toBe(false);
    expect(results.c3?.ok).toBe(true);
    expect(ctx.stock.expiryReport().find((r) => r.itemId === "bread")!.usable).toBe(before - 5);
    ctx.db.close();
  });

  it("valide et refuse à distance une fermeture de caisse (Z créé à la caisse)", async () => {
    const ctx = createContext({ dbPath: ":memory:" });
    seedDemo(ctx, { menu: "test" });
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'test')", [JSON.stringify({ baseUrl: "https://cloud.test", deviceId: "dev", deviceKey: "k", pairedAt: "2030-01-01T00:00:00Z" }), "2030-01-01T00:00:00Z"]);
    const s1 = ctx.cash.openSession({ deviceId: ctx.deviceId, drawerId: ctx.drawerId, operatorId: "u-awa", openingFloat: 20000, businessDay: "2030-01-01" });
    ctx.cash.closeSession(s1, { countedCash: 19000, varianceReason: "monnaie" }, "u-awa");
    const s2 = ctx.cash.openSession({ deviceId: ctx.deviceId, drawerId: ctx.drawerId, operatorId: "u-awa", openingFloat: 20000, businessDay: "2030-01-02" });
    ctx.cash.closeSession(s2, { countedCash: 20000 }, "u-awa");

    const results: Record<string, { ok: boolean; message: string }> = {};
    let served = false;
    const queue = [
      { id: "c1", type: "closing.review", payload: { sessionId: s1, decision: "refused", reason: "Écart trop grand", by: "Fatou" } },
      { id: "c2", type: "closing.review", payload: { sessionId: s1, decision: "validated", by: "Fatou" } }, // refusée : recomptage d'abord
      { id: "c3", type: "closing.review", payload: { sessionId: s2, decision: "validated", by: "Fatou" } },
      { id: "c4", type: "closing.review", payload: { sessionId: "inconnue", decision: "validated", by: "Fatou" } },
    ];
    const fetchStub = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync/commands") && !served) {
        served = true;
        return new Response(JSON.stringify({ commands: queue }), { status: 200 });
      }
      const m = /\/sync\/commands\/(c\d)\/result$/.exec(url);
      if (m) results[m[1]!] = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const printed: number[] = [];
    ctx.bus.on("closure_validated", (z: number) => printed.push(z));
    await new CloudService(ctx, ":memory:", fetchStub).applyCommands();
    expect(results.c1?.ok).toBe(true);
    expect(results.c2?.ok).toBe(false);
    expect(results.c3?.ok).toBe(true);
    expect(results.c4?.ok).toBe(false);
    const pending = ctx.cash.pendingClosures();
    expect(pending.map((p) => p.sessionId)).toEqual([s1]);
    expect(pending[0]?.refusedReason).toContain("décidé à distance par Fatou");
    expect(ctx.db.get("SELECT 1 FROM z_report WHERE session_id = ?", [s2])).toBeTruthy();
    expect(printed).toHaveLength(1);
    ctx.db.close();
  });
});
