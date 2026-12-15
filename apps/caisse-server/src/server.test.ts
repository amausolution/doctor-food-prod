import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createContext, type AppContext, type Printer } from "./context.js";
import { seedDemo } from "./seed.js";
import { CloudService, setAsideDatabase } from "./cloud.js";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPin } from "./pin.js";
import { buildServer } from "./server.js";

const TOKEN = "tok";
let ctx: AppContext;
let app: FastifyInstance;
let printed: Uint8Array[];
let drawer: number;
let failPrint = false;
let nowMs: number;

const printer: Printer = {
  async print(b) {
    if (failPrint) throw new Error("imprimante hors ligne");
    printed.push(b);
  },
  async openDrawer() {
    drawer++;
  },
  describe: () => "test",
};

beforeEach(async () => {
  printed = [];
  drawer = 0;
  failPrint = false;
  nowMs = Date.parse("2026-03-10T12:00:00Z");
  ctx = createContext({ dbPath: ":memory:", printer, now: () => new Date((nowMs += 1000)) });
  seedDemo(ctx, { menu: "test" });
  app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"] });
});
afterEach(async () => {
  await app.close();
  ctx.db.close();
});

type R = { status: number; json: any };
async function call(method: "GET" | "POST" | "PUT" | "DELETE", url: string, opts: { session?: string; body?: unknown; token?: string | null; host?: string } = {}): Promise<R> {
  const res = await app.inject({
    method,
    url,
    headers: {
      host: opts.host ?? "127.0.0.1:4780",
      ...(opts.token === null ? {} : { "x-launch-token": opts.token ?? TOKEN }),
      ...(opts.session ? { "x-session": opts.session } : {}),
    },
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}
const login = async (userId: string, pin: string) => (await call("POST", "/api/login", { body: { userId, pin } })).json.token as string;

describe("sécurité du serveur local", () => {
  it("refuse les requêtes sans jeton de lancement ou avec un mauvais hôte", async () => {
    expect((await call("GET", "/api/operators", { token: null })).status).toBe(403);
    expect((await call("GET", "/api/operators", { token: "faux" })).status).toBe(403);
    expect((await call("GET", "/api/operators", { host: "evil.example.com" })).status).toBe(421);
    expect((await call("GET", "/api/operators")).status).toBe(200);
  });

  it("manifeste de l'appli installée : l'adresse de démarrage contient le jeton seulement si on le présente", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "web-"));
    writeFileSync(join(dir, "manifest.webmanifest"), JSON.stringify({ name: "x", start_url: "/" }));
    writeFileSync(join(dir, "index.html"), "<html></html>");
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], webDir: dir });
    const get = async (url: string) => JSON.parse((await app.inject({ method: "GET", url, headers: { host: "127.0.0.1:4780" } })).body);
    expect((await get("/manifest.webmanifest")).start_url).toBe("/");
    expect((await get("/manifest.webmanifest?t=faux")).start_url).toBe("/");
    expect((await get(`/manifest.webmanifest?t=${TOKEN}`)).start_url).toBe(`/?t=${TOKEN}`);
    rmSync(dir, { recursive: true, force: true });
  });

  it("code de connexion d'un téléphone : valable une fois, expire, limite les essais", async () => {
    const sa = await login("u-awa", "1111");
    const pair = async (code: string) => app.inject({ method: "POST", url: "/pair", headers: { host: "127.0.0.1:4780", "content-type": "application/json" }, payload: { code } });
    expect((await call("POST", "/api/lan/code", { body: {} })).status).toBe(401); // il faut être connecté
    const { code } = (await call("POST", "/api/lan/code", { session: sa, body: {} })).json as { code: string };
    expect(code).toMatch(/^\d{6}$/);
    expect((await pair(code === "000000" ? "111111" : "000000")).statusCode).toBe(403);
    const ok = await pair(code);
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body).token).toBe(TOKEN);
    expect((await pair(code)).statusCode).toBe(403); // usage unique
    const again = (await call("POST", "/api/lan/code", { session: sa, body: {} })).json.code as string;
    nowMs += 11 * 60_000;
    expect((await pair(again)).statusCode).toBe(403); // expiré
    for (let i = 0; i < 10; i++) await pair("999999");
    expect((await pair("999999")).statusCode).toBe(429);
  });

  it("n'expose aucun secret dans la liste des opérateurs", async () => {
    const r = await call("GET", "/api/operators");
    expect(JSON.stringify(r.json)).not.toMatch(/scrypt|pin_hash/);
    expect(r.json.operators.map((o: { name: string }) => o.name)).toContain("Awa");
  });

  it("bloque un compte après trop d'essais de PIN, même avec le bon code ensuite", async () => {
    for (let i = 0; i < 5; i++) expect((await call("POST", "/api/login", { body: { userId: "u-awa", pin: "0000" } })).status).toBe(401);
    const locked = await call("POST", "/api/login", { body: { userId: "u-awa", pin: "1111" } });
    expect(locked.status).toBe(429);
    nowMs += 61_000;
    expect((await call("POST", "/api/login", { body: { userId: "u-awa", pin: "1111" } })).status).toBe(200);
  });

  it("une session inactive expire", async () => {
    const s = await login("u-awa", "1111");
    expect((await call("GET", "/api/me", { session: s })).status).toBe(200);
    nowMs += 31 * 60_000;
    expect((await call("GET", "/api/me", { session: s })).status).toBe(401);
  });

  it("la cuisine ne peut pas vendre ni ouvrir la caisse, un caissier ne voit pas la gestion", async () => {
    const k = await login("u-ibou", "3333");
    expect((await call("POST", "/api/session/open", { session: k, body: { openingFloat: 1000 } })).status).toBe(403);
    expect((await call("GET", "/api/kitchen", { session: k })).status).toBe(200);
    const c = await login("u-awa", "1111");
    expect((await call("GET", "/api/manager/summary", { session: c })).status).toBe(403);
  });
});

describe("journée de caisse", () => {
  it("impossible de vendre sans session ouverte", async () => {
    const s = await login("u-awa", "1111");
    const r = await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "coca", qty: 1 }], payments: [{ method: "cash", amount: 600, tendered: 600 }] } });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("SESSION_NOT_OPEN");
  });

  it("rupture cuisine : produit grisé, vente refusée, réactivation par la cuisine", async () => {
    const s = await login("u-awa", "1111");
    expect((await call("POST", "/api/session/open", { session: s, body: { openingFloat: 20000 } })).status).toBe(200);
    const k = await login("u-kitchen", "1111").catch(() => null);
    const who = k ?? s; // la cuisine ou, à défaut du compte de test, le caissier (même droit)
    const out = await call("POST", "/api/kitchen/outages", { session: who, body: { kind: "item", targetId: "burger" } });
    expect(out.status).toBe(200);
    const cat = await call("GET", "/api/catalog", { session: s });
    expect(cat.json.availability.burger.available).toBe(false);
    expect(cat.json.availability.burger.reasons).toContain("kitchen_out");
    expect(cat.json.outages).toHaveLength(1);
    const sale = await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 1700, tendered: 2000 }] } });
    expect(sale.status).toBe(409);
    expect(sale.json.error?.code ?? sale.json.code).toBe("ITEM_OUT");
    const id = cat.json.outages[0].id;
    expect((await call("POST", `/api/kitchen/outages/${id}/clear`, { session: who, body: {} })).status).toBe(200);
    expect((await call("GET", "/api/catalog", { session: s })).json.availability.burger.available).toBe(true);
    expect((await call("POST", `/api/kitchen/outages/${id}/clear`, { session: who, body: {} })).status).toBe(404);
  });

  it("le gérant est prévenu quand un autre membre de l'équipe se connecte, pas quand c'est un gérant, et une seule fois par tranche de 10 minutes", async () => {
    const titles = () => ctx.notices.list().filter((n) => n.kind === "login").map((n) => n.title);
    const before = titles().length;
    await login("u-fatou", "1234"); // gérant : aucune notification
    expect(titles().length).toBe(before);
    await login("u-awa", "1111");
    expect(titles().length).toBe(before + 1);
    expect(titles()[titles().length - 1]).toMatch(/Awa \(caissier\)/);
    await login("u-awa", "1111"); // déverrouillage : pas de doublon
    expect(titles().length).toBe(before + 1);
    nowMs += 11 * 60_000;
    await login("u-awa", "1111");
    expect(titles().length).toBe(before + 2);
    const s2 = await login("u-awa", "1111");
    await call("POST", "/api/logout", { session: s2, body: {} });
    expect(ctx.notices.list().some((n) => n.kind === "logout" && /Awa s'est déconnecté/.test(n.title))).toBe(true);
    const sf = await login("u-fatou", "1234");
    const nb = ctx.notices.list().length;
    await call("POST", "/api/logout", { session: sf, body: {} });
    expect(ctx.notices.list().length).toBe(nb); // le gérant ne se notifie pas lui-même
  });

  it("un gérant qui vend sur la caisse d'un caissier : le ticket et le Z portent son nom, le gérant est prévenu", async () => {
    const sa = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: sa, body: { openingFloat: 20000 } });
    const sf = await login("u-fatou", "1234");
    const cart = [{ itemId: "burger", qty: 1, modifiers: [], variantId: null }];
    const priced = (await call("POST", "/api/price", { session: sf, body: { cart, channel: "counter" } })).json;
    const sale = await call("POST", "/api/orders/sell", { session: sf, body: { cart, payments: [{ method: "cash", amount: priced.total, tendered: priced.total }] } });
    expect(sale.status, JSON.stringify(sale.json)).toBe(200);
    expect(sale.json.receipt.join("\n")).toContain("Fatou");
    expect(ctx.notices.list().some((n) => n.kind === "sale_other_session" && /Fatou vend sur la caisse de Awa/.test(n.title))).toBe(true);
    const s2 = await call("POST", "/api/orders/sell", { session: sa, body: { cart, payments: [{ method: "cash", amount: priced.total, tendered: priced.total }] } });
    expect(s2.status).toBe(200);
    const sid = (await call("GET", "/api/state", { session: sa })).json.session.id as string;
    const z = (await call("GET", `/api/manager/sessions/${sid}`, { session: sf })).json;
    expect(JSON.stringify(z)).toContain("Fatou");
  });

  it("périmés : la cuisine ne sort jamais un lot périmé, la caisse ne vend plus ce qui l'obligerait, jeter le périmé débloque", async () => {
    const s0 = await login("u-awa", "1111");
    expect((await call("POST", "/api/session/open", { session: s0, body: { openingFloat: 20000 } })).status).toBe(200);
    ctx.stock.receive({ actorId: "u-fatou", lines: [{ itemId: "bread", qty: 50, totalCost: 5000, lot: "L1", dlc: "2026-03-12" }] });
    expect(() => ctx.stock.receive({ actorId: "u-fatou", lines: [{ itemId: "bread", qty: 5, totalCost: 100, dlc: "2026-03-01" }] })).toThrow(/DLC/); // périmé refusé à la réception
    nowMs += 5 * 86_400_000; // 15 mars : le lot est périmé (la session de 30 min a expiré : on se reconnecte)
    const s = await login("u-awa", "1111");
    const r0 = await call("GET", "/api/kitchen/ingredients", { session: s });
    expect(r0.status, JSON.stringify(r0.json)).toBe(200);
    const list = r0.json.items as any[];
    const bread = list.find((i) => i.id === "bread");
    expect(bread).toMatchObject({ status: "expired", expired: 50 });
    expect(ctx.notices.list().some((n) => n.title === "Périmé : Pain burger")).toBe(true);
    const usable = bread.usable as number;
    expect(usable).toBeGreaterThan(0);

    // sortie cuisine : dans les lots valides seulement ; plus que le valable est refusé
    const tooMuch = await call("POST", "/api/kitchen/ingredients/bread/take", { session: s, body: { qty: usable + 1 } });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.json.error.code).toBe("ITEM_EXPIRED");
    const ok = await call("POST", "/api/kitchen/ingredients/bread/take", { session: s, body: { qty: usable } });
    expect(ok.status).toBe(200);
    expect(ok.json.taken.every((t: any) => t.lot !== "L1")).toBe(true);

    // plus de bon pain : la caisse ne vend plus de burger (jamais avec le périmé) et l'écran le grise
    const sale = await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 1700, tendered: 2000 }] } });
    expect(sale.status).toBe(409);
    expect(sale.json.error.code).toBe("ITEM_EXPIRED");
    expect((await call("GET", "/api/catalog", { session: s })).json.availability.burger.available).toBe(false);

    // jeter le périmé : tracé, et le statut revient à normal
    expect((await call("POST", "/api/kitchen/ingredients/bread/discard", { session: s, body: {} })).json.discarded).toBe(50);
    expect(((await call("GET", "/api/kitchen/ingredients", { session: s })).json.items as any[]).find((i) => i.id === "bread")).toMatchObject({ expired: 0 });
    expect((await call("POST", "/api/kitchen/ingredients/bread/discard", { session: s, body: {} })).json.discarded).toBe(0);
  });

  it("stock : le gérant ajoute, modifie et retire un article ; rien n'est retiré s'il sert encore ou s'il reste du stock", async () => {
    const m = await login("u-fatou", "1234");
    const s = await login("u-awa", "1111");
    expect((await call("POST", "/api/manager/stock/items", { session: s, body: { name: "Sel", baseUnit: "g" } })).status).toBe(403);
    const created = await call("POST", "/api/manager/stock/items", { session: m, body: { name: "Sel fin", kind: "ingredient", baseUnit: "g", minQty: 500, purchaseUnitName: "Sac", purchaseUnitFactor: 25000 } });
    expect(created.status).toBe(200);
    const id = created.json.id as string;
    expect((await call("POST", "/api/manager/stock/items", { session: m, body: { name: "sel FIN", baseUnit: "g" } })).status).toBe(409); // même nom
    expect((await call("POST", "/api/manager/stock/items", { session: m, body: { name: "X", baseUnit: "kg" } })).status).toBe(400);
    const row = () => (ctxItems() as any[]).find((i) => i.id === id);
    const ctxItems = () => ctx.stock.listItems();
    expect(row()).toMatchObject({ name: "Sel fin", baseUnit: "g", minQty: 500, purchaseUnitName: "Sac", purchaseUnitFactor: 25000 });
    expect((await call("PUT", `/api/manager/stock/items/${id}`, { session: m, body: { name: "Sel de table", minQty: 800 } })).status).toBe(200);
    expect(row()).toMatchObject({ name: "Sel de table", minQty: 800, baseUnit: "g" });

    // une fois qu'il a un historique, l'unité est verrouillée ; du stock restant empêche le retrait
    ctx.stock.receive({ actorId: "u-fatou", lines: [{ itemId: id, qty: 1000, totalCost: 2000 }] });
    expect((await call("PUT", `/api/manager/stock/items/${id}`, { session: m, body: { name: "Sel de table", baseUnit: "ml" } })).status).toBe(409);
    const notEmpty = await call("DELETE", `/api/manager/stock/items/${id}`, { session: m });
    expect(notEmpty.status).toBe(409);
    expect(notEmpty.json.error.code).toBe("STOCK_NOT_EMPTY");
    ctx.stock.waste({ itemId: id, qty: 1000, reason: "expired", actorId: "u-fatou" });
    expect((await call("DELETE", `/api/manager/stock/items/${id}`, { session: m })).status).toBe(200);
    expect(ctxItems().some((i) => i.id === id)).toBe(false); // plus listé, mais l'historique existe toujours
    expect(ctx.stock.hasHistory(id)).toBe(true);
    expect((await call("DELETE", `/api/manager/stock/items/${id}`, { session: m })).status).toBe(404);

    // un ingrédient utilisé par une recette ne se retire pas
    const used = await call("DELETE", "/api/manager/stock/items/bread", { session: m });
    expect(used.status).toBe(409);
    expect(used.json.error.code).toBe("ITEM_IN_USE");
  });

  it("caisse reliée au serveur en ligne : le menu et les articles de stock se gèrent là-bas (la mise en rupture reste possible ici)", async () => {
    const { CloudService } = await import("./cloud.js");
    const cloud = new CloudService(ctx, ":memory:");
    vi.spyOn(cloud, "link").mockReturnValue({ baseUrl: "https://api.exemple.com", deviceId: "d", deviceKey: "k" } as never);
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], cloud });
    const m = await login("u-fatou", "1234");
    expect((await call("GET", "/api/state", { session: m })).json.catalogOnline).toBe(true);
    for (const [method, url, body] of [
      ["POST", "/api/manager/stock/items", { name: "Poivre", baseUnit: "g" }],
      ["PUT", "/api/manager/stock/items/bread", { name: "Pain" }],
      ["DELETE", "/api/manager/stock/items/bread", undefined],
      ["PUT", "/api/manager/categories/burgers", { id: "burgers", name: "B", parentId: null, sort: 1 }],
      ["PUT", "/api/manager/items/burger", { item: { id: "burger" } }],
    ] as const) {
      const r = await call(method, url, { session: m, ...(body ? { body } : {}) });
      expect([method, url, r.status, r.json.error?.code]).toEqual([method, url, 409, "MANAGED_ONLINE"]);
    }
    expect((await call("POST", "/api/manager/items/burger/status", { session: m, body: { status: "out_of_stock" } })).status).toBe(200);
  });

  it("suivi caisse : l'état d'une commande suit la cuisine jusqu'à « prête »", async () => {
    const s = await login("u-awa", "1111");
    expect((await call("POST", "/api/session/open", { session: s, body: { openingFloat: 20000 } })).status).toBe(200);
    const sale = await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 1700, tendered: 2000 }] } });
    expect(sale.status).toBe(200);
    const get = async () => (await call("GET", "/api/orders/tracking", { session: s })).json.tickets as { orderId: string; status: string; callNumber: number | null }[];
    let t = await get();
    expect(t).toHaveLength(1);
    expect(t[0]!.status).toBe("new");
    expect(t[0]!.callNumber).not.toBeNull();
    await call("POST", `/api/kitchen/${t[0]!.orderId}/bump`, { session: s, body: {} });
    await call("POST", `/api/kitchen/${t[0]!.orderId}/bump`, { session: s, body: {} });
    t = await get();
    expect(t[0]!.status).toBe("ready");
  });

  it("temps réel : un changement est poussé aux écrans connectés, sans qu'ils interrogent le serveur", async () => {
    const http = await import("node:http");
    const s = await login("u-awa", "1111");
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    let got = "";
    const req = http.request({ host: "127.0.0.1", port, path: "/api/events", headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN, "x-session": s } }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (c: string) => (got += c));
    });
    req.end();
    const until = async (re: RegExp) => {
      for (let i = 0; i < 100 && !re.test(got); i++) await new Promise((r) => setTimeout(r, 20));
      expect(got).toMatch(re);
    };
    await until(/hello/);
    expect(got).not.toMatch(/change/);
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 20000 } });
    await until(/data: change/);
    req.destroy();
  });

  it("boîte de notifications du gérant : ouverture, rupture, réactivation, fermeture", async () => {
    const s = await login("u-awa", "1111");
    const m = await login("u-fatou", "1234");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 20000 } });
    const out = await call("POST", "/api/kitchen/outages", { session: s, body: { kind: "item", targetId: "burger" } });
    await call("POST", `/api/kitchen/outages/${out.json.id}/clear`, { session: s, body: {} });
    await call("POST", "/api/session/close", { session: s, body: { countedCash: 20000 } });
    const r = await call("GET", "/api/manager/notifications", { session: m });
    expect(r.status).toBe(200);
    const kinds = (r.json.notifications as { kind: string }[]).map((n) => n.kind).filter((k) => k !== "login" && k !== "logout");
    expect(kinds).toEqual(["session_close", "outage_end", "outage", "session_open"]);
    expect((await call("GET", "/api/manager/notifications", { session: s })).status).toBe(403);
  });

  it("réglages du ticket : modèle, espace sous le logo et taille du logo, avec limites", async () => {
    const m = await login("u-fatou", "1234");
    const ok = await call("PUT", "/api/manager/settings", { session: m, body: { printer: { style: "brand", logoGap: 12, logoSize: 70 } } });
    expect(ok.status).toBe(200);
    expect(ok.json.settings.printer).toMatchObject({ style: "brand", logoGap: 12, logoSize: 70 });
    expect((await call("PUT", "/api/manager/settings", { session: m, body: { printer: { logoGap: 99 } } })).status).toBe(422);
    expect((await call("PUT", "/api/manager/settings", { session: m, body: { printer: { logoSize: 10 } } })).status).toBe(422);
  });

  it("comptes locaux : le gérant en crée sur le poste, avec une date de modification pour la synchronisation", async () => {
    const m = await login("u-fatou", "1234");
    const created = await call("POST", "/api/manager/users", { session: m, body: { name: "Mariama", role: "cashier", pin: "7777" } });
    expect(created.status).toBe(200);
    const id = created.json.user.id as string;
    expect(ctx.db.get<{ updated_at: string }>("SELECT updated_at FROM app_user WHERE id = ?", [id])!.updated_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    const before = ctx.db.get<{ updated_at: string }>("SELECT updated_at FROM app_user WHERE id = ?", [id])!.updated_at;
    await new Promise((r) => setTimeout(r, 15));
    expect((await call("PUT", `/api/manager/users/${id}`, { session: m, body: { name: "Mariama S." } })).status).toBe(200);
    expect(ctx.db.get<{ updated_at: string }>("SELECT updated_at FROM app_user WHERE id = ?", [id])!.updated_at > before).toBe(true);
  });

  it("réinitialisation du PIN : l'ancien est refusé, la session ouverte est coupée, le blocage est levé", async () => {
    const m = await login("u-fatou", "1234");
    const awa = await login("u-awa", "1111");
    expect((await call("GET", "/api/state", { session: awa })).status).toBe(200);
    for (let i = 0; i < 5; i++) await call("POST", "/api/login", { body: { userId: "u-awa", pin: "0000" } }); // compte bloqué
    expect((await call("POST", "/api/login", { body: { userId: "u-awa", pin: "1111" } })).status).toBe(429);
    expect((await call("PUT", "/api/manager/users/u-awa", { session: m, body: { pin: "4321" } })).status).toBe(200);
    expect((await call("GET", "/api/state", { session: awa })).status).toBe(401); // session coupée
    expect((await call("POST", "/api/login", { body: { userId: "u-awa", pin: "1111" } })).status).toBe(401); // ancien PIN refusé
    expect((await call("POST", "/api/login", { body: { userId: "u-awa", pin: "4321" } })).status).toBe(200); // nouveau PIN accepté, blocage levé
    expect((await call("PUT", "/api/manager/users/u-awa", { session: m, body: { pin: "12" } })).status).toBe(400);
  });

  it("ouverture → vente espèces (tiroir, ticket, cuisine) → clôture avec Z", async () => {
    const s = await login("u-awa", "1111");
    expect((await call("POST", "/api/session/open", { session: s, body: { openingFloat: 20000 } })).status).toBe(200);
    const cat = await call("GET", "/api/catalog", { session: s });
    expect(cat.json.catalog.items.length).toBeGreaterThan(3);
    const price = (await call("POST", "/api/price", { session: s, body: { cart: [{ itemId: "burger", qty: 2 }] } })).json;
    expect(price.total).toBe(3400);
    const sale = await call("POST", "/api/orders/sell", {
      session: s,
      body: { cart: [{ itemId: "burger", qty: 2 }], serviceType: "takeaway", payments: [{ method: "cash", amount: price.total, tendered: 5000 }] },
    });
    expect(sale.status).toBe(200);
    expect(sale.json.changeDue).toBe(1600);
    expect(sale.json.openDrawer).toBe(true);
    expect(sale.json.printed).toBe(true);
    expect(printed).toHaveLength(1);
    expect(printed[0]!.slice(-8)).toContain(0x70); // impulsion tiroir dans le flux ESC/POS
    expect(sale.json.receipt.join("\n")).toContain("3 400");

    const kitchen = await call("GET", "/api/kitchen", { session: s });
    expect(kitchen.json.tickets).toHaveLength(1);
    expect(kitchen.json.tickets[0].status).toBe("new");

    // le caissier ferme : le Z est créé tout de suite (plus de validation du gérant)
    const close = await call("POST", "/api/session/close", { session: s, body: { countedCash: 23400 } });
    expect(close.status).toBe(200);
    expect(close.json).toMatchObject({ validated: true, zNumber: 1 });
    expect(close.json.lines.join("\n")).toMatch(/Z DE CAISSE N° 1/);
  });

  it("une panne d'imprimante n'annule pas la vente", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    failPrint = true;
    const sale = await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "coca", qty: 1 }], payments: [{ method: "cash", amount: 600, tendered: 600 }] } });
    expect(sale.status).toBe(200);
    expect(sale.json.printed).toBe(false);
    expect((await call("GET", "/api/tickets", { session: s })).json.tickets).toHaveLength(1);
  });

  it("mobile money : référence facultative, montant libre, le reste en espèces", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    const sell = (payments: unknown[]) => call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], payments } });
    // sans référence : accepté, et le ticket n'affiche pas de référence inventée
    const noRef = await sell([{ method: "mobile_money", amount: 1700, provider: "wave" }]);
    expect(noRef.status).toBe(200);
    expect(noRef.json.openDrawer).toBe(false);
    expect(noRef.json.receipt.join("\n")).not.toMatch(/Réf|SANS-REF/);
    // somme partielle en mobile money + le reste en espèces
    const mixed = await sell([{ method: "mobile_money", amount: 500, provider: "orange_money", reference: "OM-1" }, { method: "cash", amount: 1200, tendered: 2000 }]);
    expect(mixed.status).toBe(200);
    expect(mixed.json.changeDue).toBe(800);
    expect(mixed.json.openDrawer).toBe(true);
    expect(mixed.json.receipt.join("\n")).toMatch(/Réf\. OM-?1/);
    // deux paiements sans référence ne se heurtent pas entre eux
    expect((await sell([{ method: "mobile_money", amount: 1700, provider: "wave" }])).status).toBe(200);
    // la même référence ne peut pas servir deux fois
    expect((await sell([{ method: "mobile_money", amount: 1700, provider: "orange_money", reference: "om-1" }])).status).toBe(422);
    // la somme doit toujours couvrir le total
    expect((await sell([{ method: "mobile_money", amount: 500, provider: "wave" }])).status).toBe(422);
    const x = (await call("GET", "/api/session/x", { session: s })).json.lines.join("\n");
    expect(x).toContain("Wave");
  });

  it("mouvement de caisse : la sortie s'enregistre sans validation ; le gérant la valide ou la rejette ensuite ; l'entrée n'a rien à valider", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    const out = await call("POST", "/api/session/movement", { session: s, body: { kind: "out", amount: 1000, reason: "Achat de glace" } });
    expect(out.status).toBe(200); // pas de PIN : l'enregistrement n'est jamais bloqué
    const out2 = await call("POST", "/api/session/movement", { session: s, body: { kind: "out", amount: 500, reason: "Sac" } });
    const inn = await call("POST", "/api/session/movement", { session: s, body: { kind: "in", amount: 2000, reason: "Apport du gérant" } });
    expect(inn.status).toBe(200);
    expect(ctx.notices.list().some((n) => n.title.startsWith("Sortie d'espèces à valider"))).toBe(true);

    const m = await login("u-fatou", "1234");
    const pend = await call("GET", "/api/manager/movements/pending", { session: m });
    expect(pend.json.movements.map((x: { reason: string }) => x.reason).sort()).toEqual(["Achat de glace", "Sac"]); // l'entrée n'y est pas
    expect((await call("GET", "/api/manager/movements/pending", { session: s })).status).toBe(403); // le caissier ne décide pas
    expect((await call("POST", `/api/manager/movements/${out.json.id}/review`, { session: s, body: { decision: "validated" } })).status).toBe(403);
    expect((await call("POST", `/api/manager/movements/${out.json.id}/review`, { session: m, body: { decision: "validated" } })).status).toBe(200);
    const rej = await call("POST", `/api/manager/movements/${out2.json.id}/review`, { session: m, body: { decision: "rejected" } });
    expect(rej.status).toBe(422); // le rejet exige un motif
    expect((await call("POST", `/api/manager/movements/${out2.json.id}/review`, { session: m, body: { decision: "rejected", reason: "Sans justificatif" } })).json.movements).toEqual([]);
    const live = await call("GET", "/api/manager/live", { session: m });
    expect(live.json.movements.map((x: { status: string }) => x.status).sort()).toEqual(["none", "rejected", "validated"]);
    // une sortie enregistrée par le gérant lui-même est déjà validée
    const own = await call("POST", "/api/session/movement", { session: m, body: { kind: "out", amount: 100, reason: "Gaz" } });
    expect(own.status).toBe(200);
    expect((await call("GET", "/api/manager/movements/pending", { session: m })).json.movements).toEqual([]);
  });

  it("« ouverture sans vente » : la caissière ouvre le tiroir seule (motif obligatoire)", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    expect((await call("POST", "/api/session/no-sale", { session: s, body: { reason: " " } })).status).toBe(400);
    expect((await call("POST", "/api/session/no-sale", { session: s, body: { reason: "Monnaie" } })).status).toBe(200);
    expect(drawer).toBe(1);
  });
});

describe("commandes téléphoniques", () => {
  it("prise de commande avec client, cuisine, puis encaissement à la livraison", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    const found = await call("GET", "/api/customers/lookup?phone=77%20123%2045%2067", { session: s });
    expect(found.json.customer.name).toBe("Mamadou Diop");
    const placed = await call("POST", "/api/orders/pending", {
      session: s,
      body: { cart: [{ itemId: "burger", qty: 1 }], serviceType: "delivery", customer: { phone: "771234567", name: "Mamadou Diop", address: "Médina" }, pickupAt: "2026-03-10T13:00:00Z", note: "Sonner deux fois" },
    });
    expect(placed.status).toBe(200);
    const list = await call("GET", "/api/orders/pending", { session: s });
    expect(list.json.orders).toHaveLength(1);
    expect(list.json.orders[0].customer.phoneDisplay).toBe("77 123 45 67");
    const board = await call("GET", "/api/kitchen", { session: s });
    expect(board.json.tickets[0].note).toBe("Sonner deux fois");
    // la session ne peut pas être fermée tant qu'une commande attend son paiement
    expect((await call("POST", "/api/session/close", { session: s, body: { countedCash: 5000, approval: { userId: "u-fatou", pin: "1234" } } })).status).toBe(422);
    const paid = await call("POST", "/api/orders/" + placed.json.orderId + "/pay", { session: s, body: { payments: [{ method: "cash", amount: 1700, tendered: 2000 }] } });
    expect(paid.status).toBe(200);
    expect(paid.json.changeDue).toBe(300);
    expect((await call("GET", "/api/orders/pending", { session: s })).json.orders).toHaveLength(0);
  });

  it("numéro de téléphone invalide refusé", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    const r = await call("POST", "/api/orders/pending", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], customer: { phone: "12345" } } });
    expect(r.status).toBe(422);
    expect(r.json.error.code).toBe("INVALID_PHONE");
  });
});

describe("cuisine et gestion", () => {
  it("la cuisine fait avancer un ticket jusqu'à servi", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], payments: [{ method: "cash", amount: 1700, tendered: 1700 }] } });
    const k = await login("u-ibou", "3333");
    const id = (await call("GET", "/api/kitchen", { session: k })).json.tickets[0].orderId;
    const steps = [];
    for (let i = 0; i < 3; i++) steps.push((await call("POST", `/api/kitchen/${id}/bump`, { session: k })).json.status);
    expect(steps).toEqual(["preparing", "ready", "served"]);
  });

  it("le manager voit le tableau de bord, le stock et peut changer les réglages", async () => {
    const c = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 5000 } });
    await call("POST", "/api/orders/sell", { session: c, body: { cart: [{ itemId: "burger", qty: 2 }], payments: [{ method: "cash", amount: 3400, tendered: 3400 }] } });
    const m = await login("u-fatou", "1234");
    const sum = await call("GET", "/api/manager/summary", { session: m });
    expect(sum.json.summary.total).toBe(3400);
    const week = await call("GET", "/api/manager/summary?range=week", { session: m });
    expect(week.json.range).toBe("week");
    expect(week.json.summary.total).toBe(3400);
    expect(week.json.previous.net).toBe(0);
    expect(week.json.usage.find((u: { itemId: string }) => u.itemId === "bread").qty).toBe(2);
    expect(week.json.movements.some((x: { kind: string }) => x.kind === "sale")).toBe(true);
    const stock = await call("GET", "/api/manager/stock", { session: m });
    expect(stock.json.items.find((i: { id: string }) => i.id === "bread").qty).toBe(98);
    const upd = await call("PUT", "/api/manager/settings", { session: m, body: { vat: { mode: "disabled" } } });
    expect(upd.json.settings.vat.mode).toBe("disabled");
    expect((await call("PUT", "/api/manager/settings", { session: m, body: { receiptWidth: 40 } })).status).toBe(422);
    expect((await call("PUT", "/api/manager/settings", { session: c, body: { receiptWidth: 42 } })).status).toBe(403);
  });
});

describe("édition du menu", () => {
  it("le manager crée un article avec recette, il se vend, puis il est désactivé ; le caissier n'a pas accès", async () => {
    const m = await login("u-fatou", "1234");
    const c = await login("u-awa", "1111");
    const item = { id: "tacos", name: "Tacos poulet", type: "prepared", family: "food", categoryId: "c-burgers", price: 2500, channels: ["counter", "phone"], status: "active", recipeId: "r-tacos" };
    const recipes = [{ id: "r-tacos", lines: [{ stockItemId: "bread", qty: 1, critical: true }, { stockItemId: "fries", qty: 100 }] }];
    expect((await call("PUT", "/api/manager/items/tacos", { session: c, body: { item, recipes } })).status).toBe(403);
    expect((await call("PUT", "/api/manager/items/tacos", { session: m, body: { item: { ...item, price: -5 }, recipes } })).status).toBe(422);
    expect((await call("PUT", "/api/manager/items/tacos", { session: m, body: { item, recipes } })).status).toBe(200);
    const full = await call("GET", "/api/manager/catalog", { session: m });
    expect(full.json.items.find((i: { id: string }) => i.id === "tacos").price).toBe(2500);
    expect(full.json.recipes.some((r: { id: string }) => r.id === "r-tacos")).toBe(true);

    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 1000 } });
    const sale = await call("POST", "/api/orders/sell", { session: c, body: { cart: [{ itemId: "tacos", qty: 1 }], payments: [{ method: "cash", amount: 2500, tendered: 2500 }] } });
    expect(sale.status).toBe(200);
    // modification de prix : le ticket garde le prix du moment, le catalogue prend le nouveau
    await call("PUT", "/api/manager/items/tacos", { session: m, body: { item: { ...item, price: 2800 }, recipes } });
    expect((await call("POST", "/api/price", { session: c, body: { cart: [{ itemId: "tacos", qty: 1 }] } })).json.total).toBe(2800);
    // désactivation : plus visible à la caisse (disponibilité) mais conservé pour l'historique
    await call("POST", "/api/manager/items/tacos/status", { session: m, body: { status: "archived" } });
    const cat = await call("GET", "/api/catalog", { session: c });
    expect(cat.json.availability.tacos.available).toBe(false);

    // suppression : refusée tant qu'un autre article s'en sert, puis l'article disparaît ; le ticket vendu garde son nom
    const extra = { id: "sauce-t", name: "Sauce tacos", type: "supplement", family: "supplement", categoryId: "c-burgers", price: 200, channels: ["counter"], status: "active" };
    expect((await call("PUT", "/api/manager/items/sauce-t", { session: m, body: { item: extra, recipes: [] } })).status).toBe(200);
    await call("PUT", "/api/manager/items/tacos", { session: m, body: { item: { ...item, allowedSupplements: [{ itemId: "sauce-t", maxQty: 2 }] }, recipes } });
    expect((await call("DELETE", "/api/manager/items/sauce-t", { session: c })).status).toBe(403);
    const used = await call("DELETE", "/api/manager/items/sauce-t", { session: m });
    expect(used.status).toBe(409);
    expect(used.json.error.message).toContain("Tacos poulet");
    expect((await call("DELETE", "/api/manager/items/tacos", { session: m })).status).toBe(200);
    expect((await call("DELETE", "/api/manager/items/sauce-t", { session: m })).status).toBe(200); // plus utilisé
    expect((await call("DELETE", "/api/manager/items/tacos", { session: m })).status).toBe(404);
    const after = (await call("GET", "/api/manager/catalog", { session: m })).json.items.find((i: { id: string }) => i.id === "tacos");
    expect(after).toMatchObject({ deleted: true, status: "archived" });
    expect(ctx.db.get<{ name: string }>("SELECT name FROM order_line WHERE order_id = ?", [sale.json.orderId])?.name).toBe("Tacos poulet");
  });
});

describe("séparation poste caisse / PWA", () => {
  const build = async (mode: "desktop" | "pwa") => {
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], mode });
  };
  it("le poste caisse ne montre ni la cuisine ni la gestion, et n'accepte que caissiers et managers", async () => {
    await build("desktop");
    const ops = (await call("GET", "/api/operators")).json.operators.map((o: { name: string }) => o.name);
    expect(ops).toContain("Awa");
    expect(ops).not.toContain("Ibrahima");
    const m = await login("u-fatou", "1234");
    expect((await call("GET", "/api/manager/summary", { session: m })).status).toBe(404);
    expect((await call("GET", "/api/kitchen", { session: m })).status).toBe(404);
    expect((await call("GET", "/api/state", { session: m })).json.mode).toBe("desktop");
    // stock, sorties de stock, fournisseurs et achats restent accessibles à la caisse
    for (const u of ["/api/kitchen/ingredients", "/api/manager/stock", "/api/manager/stock/movements", "/api/manager/suppliers", "/api/manager/purchases"]) expect([u, (await call("GET", u, { session: m })).status]).toEqual([u, 200]);
    expect((await call("GET", "/api/manager/stock/items/x", { session: m })).status).toBe(404);
    // la validation par un manager reste possible sur le poste caisse
    const c = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 1000 } });
    expect((await call("POST", "/api/session/no-sale", { session: c, body: { reason: "Monnaie", approval: { userId: "u-fatou", pin: "1234" } } })).status).toBe(200);
  });
  it("la PWA sert la cuisine et la gestion mais ne vend pas", async () => {
    await build("pwa");
    const ops = (await call("GET", "/api/operators")).json.operators.map((o: { name: string }) => o.name);
    expect(ops).toContain("Ibrahima");
    expect(ops).not.toContain("Awa");
    const m = await login("u-fatou", "1234");
    expect((await call("GET", "/api/manager/summary", { session: m })).status).toBe(200);
    expect((await call("GET", "/api/kitchen", { session: m })).status).toBe(200);
    expect((await call("POST", "/api/orders/sell", { session: m, body: { cart: [] } })).status).toBe(404);
  });
});

describe("imprimante du poste", () => {
  it("liste, choix par la caissière sans validation, ticket d'essai et échec rapporté sans planter", async () => {
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], listPrinters: async () => [{ name: "POS-80", default: false }] });
    const c = await login("u-awa", "1111");
    const list = (await call("GET", "/api/printer", { session: c })).json;
    expect(list.printers[0].name).toBe("POS-80");
    expect((await call("PUT", "/api/printer", { session: c, body: { name: "POS-80", codePage: 2, drawerPin: 1, style: "brand" } })).json.current).toBe("POS-80");
    expect(ctx.settings.get().printer).toEqual({ name: "POS-80", codePage: 2, drawerPin: 1, style: "brand", logoGap: 4, logoSize: 100 });
    expect(ctx.settings.get().printer.name).toBe("POS-80");
    const before = printed.length;
    expect((await call("POST", "/api/printer/test", { session: c, body: { drawer: true } })).json.ok).toBe(true);
    expect(printed.length).toBe(before + 1);
    const hex = Buffer.from(printed.at(-1)!).toString("hex");
    expect(hex.startsWith("1b401c2e1b52001b7402")).toBe(true); // table CP850 choisie
    expect(hex).toContain("1b700119fa"); // impulsion tiroir broche 1, dans le même envoi que le ticket
    failPrint = true;
    const bad = (await call("POST", "/api/printer/test", { session: c, body: {} })).json;
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("hors ligne");
  });
});

describe("rapport X", () => {
  it("donne le point de caisse sans clôturer, imprimable", async () => {
    const c = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 20000 } });
    await call("POST", "/api/orders/sell", { session: c, body: { cart: [{ itemId: "burger", qty: 1 }], payments: [{ method: "cash", amount: 1700, tendered: 1700 }] } });
    const x = (await call("GET", "/api/session/x", { session: c })).json.lines.join("\n");
    expect(x).toContain("X DE CAISSE");
    expect(x).toContain("21 700"); // 20 000 de fond + 1 700 d'espèces
    expect(x).not.toMatch(/ÉCART|comptées/);
    const before = printed.length;
    expect((await call("POST", "/api/session/x/print", { session: c, body: {} })).json.printed).toBe(true);
    expect(printed.length).toBe(before + 1);
    // la session est toujours ouverte : on peut encore vendre
    expect((await call("POST", "/api/orders/sell", { session: c, body: { cart: [{ itemId: "coca", qty: 1 }], payments: [{ method: "cash", amount: 600, tendered: 600 }] } })).status).toBe(200);
  });
});

describe("droits d'accès par application", () => {
  const rebuild = async (mode: "desktop" | "pwa" | "all") => {
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], mode });
  };
  const setAccess = (id: string, access: string[]) => ctx.db.run("UPDATE app_user SET access = ? WHERE id = ?", [JSON.stringify(access), id]);

  it("un compte sans droit sur le poste n'apparaît pas et ne peut pas entrer, même avec le bon PIN", async () => {
    await rebuild("desktop");
    setAccess("u-moussa", []);
    const names = (await call("GET", "/api/operators")).json.operators.map((o: { name: string }) => o.name);
    expect(names).not.toContain("Moussa");
    const r = await call("POST", "/api/login", { body: { userId: "u-moussa", pin: "2222" } });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("ACCESS_DENIED");
    expect((await call("POST", "/api/login", { body: { userId: "u-moussa", pin: "0000" } })).status).toBe(401); // mauvais PIN : aucune info sur les droits
  });

  it("un manager réservé à la PWA ne peut ni se connecter ni valider sur le poste caisse", async () => {
    await rebuild("desktop");
    setAccess("u-fatou", ["pwa"]);
    expect((await call("POST", "/api/login", { body: { userId: "u-fatou", pin: "1234" } })).status).toBe(403);
    const c = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 1000 } });
    const r = await call("POST", "/api/session/no-sale", { session: c, body: { reason: "Monnaie", approval: { userId: "u-fatou", pin: "1234" } } });
    expect(r.status).toBe(403);
  });

  it("retirer un accès ou désactiver un compte coupe sa session en cours", async () => {
    await rebuild("desktop");
    const c = await login("u-awa", "1111");
    expect((await call("GET", "/api/me", { session: c })).status).toBe(200);
    setAccess("u-awa", ["pwa"]);
    expect((await call("GET", "/api/me", { session: c })).status).toBe(401);
    setAccess("u-awa", ["desktop"]);
    const c2 = await login("u-awa", "1111");
    ctx.db.run("UPDATE app_user SET active = 0 WHERE id = 'u-awa'");
    expect((await call("GET", "/api/me", { session: c2 })).status).toBe(401);
  });

  it("le manager gère l'équipe ; garde-fous : dernier manager, auto-blocage, rôle caissier", async () => {
    const m = await login("u-fatou", "1234");
    const c = await login("u-awa", "1111");
    expect((await call("GET", "/api/manager/users", { session: c })).status).toBe(403);
    const created = await call("POST", "/api/manager/users", { session: m, body: { name: "Khady", role: "cashier", pin: "5555" } });
    expect(created.status).toBe(200);
    expect(created.json.user.access).toEqual(["desktop"]); // défaut du rôle
    expect((await call("POST", "/api/manager/users", { session: m, body: { name: "X", role: "cashier", pin: "12" } })).status).toBe(400);
    expect((await call("POST", "/api/login", { body: { userId: created.json.user.id, pin: "5555" } })).status).toBe(200);
    // changement de PIN et d'accès
    await call("PUT", `/api/manager/users/${created.json.user.id}`, { session: m, body: { pin: "6666", access: ["pwa"] } });
    expect((await call("POST", "/api/login", { body: { userId: created.json.user.id, pin: "5555" } })).status).toBe(401);
    // Fatou est le seul manager : ni désactivation, ni retrait d'accès
    expect((await call("PUT", "/api/manager/users/u-fatou", { session: m, body: { active: false } })).status).toBe(409);
    expect((await call("PUT", "/api/manager/users/u-fatou", { session: m, body: { access: [] } })).status).toBe(409);
    expect((await call("PUT", "/api/manager/users/u-fatou", { session: m, body: { role: "cashier" } })).status).toBe(409);
    // un autre manager rend possible le retrait
    const m2 = await call("POST", "/api/manager/users", { session: m, body: { name: "Seydou", role: "manager", pin: "7777" } });
    expect((await call("PUT", "/api/manager/users/u-fatou", { session: m, body: { role: "cashier" } })).status).toBe(409); // mais pas soi-même ici
    expect((await call("PUT", `/api/manager/users/${m2.json.user.id}`, { session: m, body: { active: false } })).status).toBe(200);
    const list = (await call("GET", "/api/manager/users", { session: m })).json.users;
    expect(JSON.stringify(list)).not.toMatch(/scrypt|pin_hash/);
  });

  it("l'administrateur supprime un membre : il disparaît de l'équipe et ne se connecte plus ; le manager ne le peut pas", async () => {
    const m = await login("u-fatou", "1234");
    const k = (await call("POST", "/api/manager/users", { session: m, body: { name: "Khady", role: "cashier", pin: "5555" } })).json.user.id;
    const ks = await login(k, "5555");
    expect((await call("POST", `/api/manager/users/${k}/remove`, { session: m })).status).toBe(403); // manager : non
    ctx.db.run("UPDATE app_user SET role = 'admin' WHERE id = 'u-fatou'");
    expect((await call("POST", "/api/manager/users/u-fatou/remove", { session: m })).status).toBe(409); // administrateur protégé
    expect((await call("POST", `/api/manager/users/${k}/remove`, { session: m })).status).toBe(200);
    expect((await call("GET", "/api/me", { session: ks })).status).toBe(401);
    expect((await call("POST", "/api/login", { body: { userId: k, pin: "5555" } })).status).not.toBe(200);
    const list = (await call("GET", "/api/manager/users", { session: m })).json.users as { id: string }[];
    expect(list.some((u) => u.id === k)).toBe(false);
    expect((await call("PUT", `/api/manager/users/${k}`, { session: m, body: { active: true } })).status).toBe(404);
    expect((await call("POST", `/api/manager/users/${k}/remove`, { session: m })).status).toBe(404);
  });
});

describe("livraisons", () => {
  const setup = async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 5000 } });
    const rider = (await call("POST", "/api/riders", { session: s, body: { name: "Ousmane", phone: "77 000 00 01" } })).json.rider;
    return { s, rider };
  };
  const phoneOrder = async (s: string, itemId = "burger") =>
    (await call("POST", "/api/orders/pending", { session: s, body: { cart: [{ itemId, qty: 1 }], serviceType: "delivery", customer: { phone: "771234567", name: "Mamadou Diop", address: "Médina" } } })).json.orderId as string;

  it("paiement au retour : le livreur part, l'argent reste « dehors », puis la caissière l'encaisse", async () => {
    const { s, rider } = await setup();
    const id = await phoneOrder(s);
    expect((await call("GET", "/api/deliveries", { session: s })).json.orders[0].status).toBe("to_dispatch");
    const before = printed.length;
    const dep = await call("POST", `/api/deliveries/${id}/dispatch`, { session: s, body: { riderId: rider.id } });
    expect(dep.status).toBe(200);
    // le bon de livraison s'imprime et part avec le livreur : client, adresse, livreur, montant à encaisser
    expect(printed.length).toBe(before + 1); // un seul ticket, remis au client par le livreur
    expect(dep.json.slipPrinted).toBe(true);
    const slip = (dep.json.slip as string[]).join("\n");
    for (const t of ["LIVRAISON", "Livreur : Ousmane", "Mamadou Diop", "Médina", "A PAYER AU LIVREUR", "1 700"]) expect(slip).toContain(t);
    const again = await call("POST", `/api/deliveries/${id}/slip`, { session: s, body: {} });
    expect(again.json.printed).toBe(true);
    expect((again.json.slip as string[])[0]).toContain("DUPLICATA");
    const board = (await call("GET", "/api/deliveries", { session: s })).json;
    expect(board.orders[0]).toMatchObject({ status: "out", riderName: "Ousmane", paid: false });
    expect(board.outstanding).toEqual([{ riderId: rider.id, riderName: "Ousmane", count: 1, amount: 1700 }]);
    // la caisse ne peut pas se clôturer tant que l'argent n'est pas revenu
    expect((await call("POST", "/api/session/close", { session: s, body: { countedCash: 5000, approval: { userId: "u-fatou", pin: "1234" } } })).status).toBe(422);
    // retour sans argent : refusé
    expect((await call("POST", `/api/deliveries/${id}/settle`, { session: s, body: {} })).status).toBe(422);
    const done = await call("POST", `/api/deliveries/${id}/settle`, { session: s, body: { payments: [{ method: "cash", amount: 1700, tendered: 2000 }] } });
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({ paid: true, changeDue: 300 });
    const after = (await call("GET", "/api/deliveries", { session: s })).json;
    expect(after.orders[0].status).toBe("delivered");
    expect(after.outstanding).toEqual([]);
    expect((await call("POST", "/api/session/close", { session: s, body: { countedCash: 6700, approval: { userId: "u-fatou", pin: "1234" } } })).status).toBe(200);
  });

  it("payée d'avance (Wave) : le départ et le retour ne demandent plus d'argent", async () => {
    const { s, rider } = await setup();
    const id = await phoneOrder(s, "coca");
    await call("POST", `/api/deliveries/${id}/dispatch`, { session: s, body: { riderId: rider.id, payments: [{ method: "mobile_money", amount: 600, provider: "wave" }] } });
    const o = (await call("GET", "/api/deliveries", { session: s })).json;
    expect(o.orders[0]).toMatchObject({ status: "out", paid: true });
    expect(((await call("POST", `/api/deliveries/${id}/slip`, { session: s, body: {} })).json.slip as string[]).join("\n")).toContain("DEJA PAYEE");
    expect(printed.filter((b) => Buffer.from(b).toString("latin1").includes("A PAYER AU LIVREUR")).length).toBe(0);
    expect(o.outstanding).toEqual([]);
    const done = await call("POST", `/api/deliveries/${id}/settle`, { session: s, body: {} });
    expect(done.json.paid).toBe(false); // rien à encaisser
    expect((await call("GET", "/api/deliveries", { session: s })).json.orders[0].status).toBe("delivered");
  });

  it("garde-fous : double départ, livreur inconnu, retour d'une livraison non partie", async () => {
    const { s, rider } = await setup();
    const id = await phoneOrder(s);
    expect((await call("POST", `/api/deliveries/${id}/dispatch`, { session: s, body: { riderId: "inconnu" } })).status).toBe(422);
    await call("POST", `/api/deliveries/${id}/dispatch`, { session: s, body: { riderId: rider.id } });
    expect((await call("POST", `/api/deliveries/${id}/dispatch`, { session: s, body: { riderId: rider.id } })).status).toBe(409);
    expect((await call("POST", `/api/deliveries/${id}/recall`, { session: s, body: {} })).status).toBe(200);
    expect((await call("GET", "/api/deliveries", { session: s })).json.orders[0].status).toBe("to_dispatch");
    expect((await call("POST", `/api/deliveries/${id}/recall`, { session: s, body: {} })).status).toBe(409);
  });
});

describe("brouillons en attente et livraison", () => {
  it("met une commande en attente puis la reprend ; rien n'est vendu ni sorti du stock", async () => {
    const s = await login("u-awa", "1111");
    const before = ctx.stock.onHandAt("bread");
    const payload = { cart: [{ itemId: "burger", qty: 2 }], serviceType: "takeaway" };
    const h = await call("POST", "/api/held", { session: s, body: { label: "Table 4", total: 3400, payload } });
    expect(h.status).toBe(200);
    const list = (await call("GET", "/api/held", { session: s })).json.held;
    expect(list).toHaveLength(1);
    expect(list[0].payload).toEqual(payload);
    expect((await call("GET", "/api/state", { session: s })).json.heldCount).toBe(1);
    expect(ctx.stock.onHandAt("bread")).toBe(before);
    expect((await call("GET", "/api/kitchen", { session: await login("u-fatou", "1234") })).json.tickets).toHaveLength(0);
    await call("DELETE", `/api/held/${h.json.id}`, { session: s });
    expect((await call("GET", "/api/held", { session: s })).json.held).toHaveLength(0);
  });

  it("une livraison exige téléphone, nom et adresse ; le numéro de commande suivant est annoncé", async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 1000 } });
    const sellDelivery = (customer?: object) => call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "coca", qty: 1 }], serviceType: "delivery", ...(customer ? { customer } : {}), payments: [{ method: "cash", amount: 600, tendered: 600 }] } });
    expect((await sellDelivery()).json.error.code).toBe("CUSTOMER_REQUIRED");
    expect((await sellDelivery({ phone: "771234567", name: "Awa" })).json.error.code).toBe("CUSTOMER_REQUIRED");
    expect((await call("GET", "/api/state", { session: s })).json.nextCallNumber).toBe(1);
    expect((await sellDelivery({ phone: "771234567", name: "Awa", address: "Médina", notes: "Portail bleu" })).status).toBe(200);
    expect((await call("GET", "/api/state", { session: s })).json.nextCallNumber).toBe(2);
    expect((await call("GET", "/api/customers/lookup?phone=771234567", { session: s })).json.customer.notes).toBe("Portail bleu");
  });
});

describe("écrans ouverture, tickets, fermeture", () => {
  it("note d'ouverture, résumé de fermeture et détail des tickets", async () => {
    const s = await login("u-awa", "1111");
    expect((await call("GET", "/api/state", { session: s })).json.usualOpening["5000"]).toBe(2);
    expect((await call("GET", "/api/state", { session: s })).json.lastClosing).toBeNull();
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 25000, note: "Manque de pièces de 100" } });
    await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 1700, tendered: 1700 }] } });
    await call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "coca", qty: 1 }], serviceType: "dine_in", payments: [{ method: "mobile_money", amount: 600, provider: "wave" }] } });
    const pending = (await call("POST", "/api/orders/pending", { session: s, body: { cart: [{ itemId: "coca", qty: 1 }], serviceType: "delivery", customer: { phone: "771234567", name: "Awa", address: "Médina", notes: "Portail bleu" } } })).json.orderId;
    const sum = (await call("GET", "/api/session/summary", { session: s })).json;
    expect(sum.kpis).toMatchObject({ total: 2300, paidTickets: 2, average: 1150, cancelledCount: 0 });
    expect(sum.cash).toMatchObject({ openingFloat: 25000, cashSales: 1700, expected: 26700 });
    expect(sum.byMethod).toEqual([{ key: "cash", label: "Espèces", amount: 1700 }, { key: "wave", label: "Wave", amount: 600 }]);
    expect(sum.pending).toBe(1);
    const t = (await call("GET", "/api/session/tickets", { session: s })).json;
    const o = t.tickets.find((x: { id: string }) => x.id === pending);
    expect(o).toMatchObject({ status: "en_attente", type: "delivery", cashier: "Awa" });
    expect(o.customer).toMatchObject({ name: "Awa", phoneDisplay: "77 123 45 67", landmark: "Portail bleu" });
    expect(t.tickets.map((x: { status: string }) => x.status).sort()).toEqual(["en_attente", "paye", "paye"]);
    // annulation : le ticket passe « annulé » et le résumé le compte
    await call("POST", `/api/orders/${pending}/cancel`, { session: s, body: { reason: "Client injoignable", disposition: "waste", approval: { userId: "u-fatou", pin: "1234" } } });
    const sum2 = (await call("GET", "/api/session/summary", { session: s })).json;
    expect(sum2.kpis).toMatchObject({ cancelledCount: 1, cancelledAmount: 600 });
    expect(sum2.pending).toBe(0);
    // clôture puis « dernière fermeture » sur l'écran d'ouverture
    expect((await call("POST", "/api/session/close", { session: s, body: { countedCash: 26700, approval: { userId: "u-fatou", pin: "1234" } } })).status).toBe(200);
    const st = (await call("GET", "/api/state", { session: s })).json;
    expect(st.lastClosing.name).toBe("Awa");
    expect(ctx.db.get<{ opening_note: string }>("SELECT opening_note FROM cash_session")!.opening_note).toBe("Manque de pièces de 100");
  });

  it("le premier lancement installe le menu Dr. Food : maquettes + spécialités sénégalaises, sans erreur de catalogue", async () => {
    const fresh = createContext({ dbPath: ":memory:", printer, now: () => new Date(nowMs) });
    seedDemo(fresh);
    const cat = fresh.catalog.load();
    expect(cat.categories.map((c) => c.name)).toEqual(["Burgers", "Sandwichs", "Chawarma & Fataya", "Pizzas", "Poulet", "Dibi & grillades", "Accompagnements", "Boissons", "Desserts", "Menus", "Suppléments"]);
    const byId = new Map(cat.items.map((i) => [i.id, i]));
    // les 20 produits des maquettes sont conservés, avec leurs prix
    for (const [id, price] of [["bc", 2500], ["cb", 3000], ["db", 4500], ["bp", 3000], ["cp", 2000], ["cv", 2500], ["fa", 1000], ["tm", 3500], ["pb", 2500], ["ai", 3000], ["nu", 2500], ["fr", 1000], ["al", 1000], ["sa", 1500], ["bi", 500], ["gi", 500], ["so", 700], ["ea", 300], ["th", 1000], ["gl", 1500]] as const) {
      expect(byId.get(id)?.price, id).toBe(price);
    }
    // spécialités locales
    for (const name of ["Dibi 250 g", "Sandwich poulet yassa", "Pastels poisson (x4)", "Bouye (pain de singe)", "Café Touba", "Pizza 4 fromages", "Menu Dibi", "Menu Chawarma"]) expect(cat.items.some((i) => i.name === name), name).toBe(true);
    expect(byId.get("pz-marg")?.variants?.map((v) => v.name)).toEqual(["Moyenne", "Grande"]);
    expect(cat.items.filter((i) => i.type === "menu")).toHaveLength(5);
    expect(cat.items.filter((i) => i.type === "supplement")).toHaveLength(4);
    // chaque article de stock cité dans une recette existe ; rien ne vend sans stock suivi
    const stockIds = new Set(fresh.stock.listItems().map((i) => i.id));
    for (const r of fresh.catalog.loadRecipes().values()) for (const l of r.lines) expect(stockIds.has(l.stockItemId!), `${r.id}:${l.stockItemId}`).toBe(true);
    expect(fresh.stock.onHandAt("bread")).toBe(120);
    fresh.db.close();
  });
});

describe("vente sur le menu Dr. Food", () => {
  it("un menu (avec supplément), une pizza grande taille et des brochettes se vendent et sortent le bon stock", async () => {
    await app.close();
    ctx.db.close();
    ctx = createContext({ dbPath: ":memory:", printer, now: () => new Date((nowMs += 1000)) });
    seedDemo(ctx);
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"] });
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 1000 } });
    const stock = () => Object.fromEntries(ctx.stock.listItems().map((i) => [i.id, i.qty]));
    const before = stock();

    const menu = { itemId: "m-burger", qty: 1, menuChoices: [{ slotId: "main", itemId: "cb" }, { slotId: "side", itemId: "fr" }, { slotId: "drink", itemId: "so" }], supplements: [{ itemId: "s-fromage", qty: 1 }] };
    const pizza = { itemId: "pz-reine", qty: 1, variantId: "g" };
    const brochettes = { itemId: "bq-b", qty: 2 };
    const priced = (await call("POST", "/api/price", { session: s, body: { cart: [menu, pizza, brochettes] } })).json;
    // menu 3 500 + cheeseburger (+500) + fromage 300 ; pizza reine grande 6 000 ; 2 × brochettes 2 000
    expect(priced.total).toBe(3500 + 500 + 300 + 6000 + 4000);
    const sale = await call("POST", "/api/orders/sell", { session: s, body: { cart: [menu, pizza, brochettes], serviceType: "takeaway", payments: [{ method: "cash", amount: priced.total, tendered: 20000 }] } });
    expect(sale.status).toBe(200);
    const after = stock();
    expect(before.bread! - after.bread!).toBe(1); // cheeseburger du menu
    expect(before["cheese-slice"]! - after["cheese-slice"]!).toBe(2); // tranche du cheeseburger + supplément fromage
    expect(before.potato! - after.potato!).toBe(200); // frites du menu
    expect(before["soda-can"]! - after["soda-can"]!).toBe(1);
    expect(before["beef-skewer"]! - after["beef-skewer"]!).toBe(6); // 2 portions de 3
    expect(before.dough! - after.dough!).toBe(352); // pâte de la grande pizza (220 × 1,6)
    // un plat est « épuisé » à la caisse quand un ingrédient clé manque
    ctx.stock.waste({ itemId: "mutton", qty: after.mutton!, reason: "expired", actorId: "u-fatou" });
    const cat = (await call("GET", "/api/catalog", { session: s })).json;
    expect(cat.availability.di250.available).toBe(false);
    expect(cat.availability["bq-b"].available).toBe(true);
    expect(cat.availability["m-dibi"].available).toBe(false); // le menu Dibi dépend du dibi
  });
});

describe("composition détaillée des articles", () => {
  it("chaque plat liste ses composants ; le client peut demander « sans salade », « avec moutarde », y compris dans un menu", async () => {
    await app.close();
    ctx.db.close();
    ctx = createContext({ dbPath: ":memory:", printer, now: () => new Date((nowMs += 1000)) });
    seedDemo(ctx);
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"] });
    const items = ctx.catalog.load().items;
    // tous les plats préparés ont une composition ; ceux qui ont une garniture proposent « Sans… »
    for (const i of items.filter((x) => x.type === "prepared")) expect(i.composition?.length, i.name).toBeGreaterThan(0);
    const burger = items.find((i) => i.id === "cb")!;
    expect(burger.composition).toEqual(expect.arrayContaining(["pain burger", "steak de bœuf 100 g", "salade", "oignon", "mayonnaise"]));
    expect(burger.modifierGroups?.find((g) => g.id === "g-retraits")?.options.map((o) => o.name)).toEqual(expect.arrayContaining(["salade", "oignon", "cornichons", "mayonnaise"]));
    expect(burger.modifierGroups?.find((g) => g.id === "g-extras")?.options.map((o) => o.name)).toContain("moutarde");

    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 1000 } });
    const cart = [
      { itemId: "cb", qty: 1, modifiers: [{ groupId: "g-retraits", optionId: "no-salade" }, { groupId: "g-retraits", optionId: "no-oignon" }, { groupId: "g-extras", optionId: "with-moutarde" }] },
      // dans un menu, chaque élément a ses propres retraits
      { itemId: "m-chawarma", qty: 1, menuChoices: [{ slotId: "main", itemId: "cp", modifiers: [{ groupId: "g-retraits", optionId: "no-cornichon" }, { groupId: "g-extras", optionId: "with-piment" }] }, { slotId: "side", itemId: "fr" }, { slotId: "drink", itemId: "bi", modifiers: [{ groupId: "g-retraits", optionId: "no-glacons" }] }] },
    ];
    const priced = (await call("POST", "/api/price", { session: s, body: { cart } })).json;
    const names = priced.lines.map((l: { name: string }) => l.name);
    expect(names).toEqual(expect.arrayContaining(["Sans salade", "Sans oignon", "Avec moutarde", "Sans cornichons", "Sans glaçons", "Avec piment"]));
    expect(priced.total).toBe(3000 + 3000); // les retraits et la moutarde sont gratuits
    const sale = await call("POST", "/api/orders/sell", { session: s, body: { cart, serviceType: "dine_in", payments: [{ method: "cash", amount: 6000, tendered: 6000 }] } });
    expect(sale.status).toBe(200);
    // la cuisine voit les demandes du client
    const k = await login("u-fatou", "1234");
    const board = (await call("GET", "/api/kitchen", { session: k })).json.tickets[0];
    const lines = board.lines.map((l: { name: string }) => l.name);
    expect(lines).toEqual(expect.arrayContaining(["Sans salade", "Avec moutarde", "Avec piment"]));
  });
});

describe("remises et remboursements (API)", () => {
  const open = async () => {
    const s = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 20000 } });
    return s;
  };
  const sell = (s: string, body: object) => call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: "burger", qty: 2 }], serviceType: "takeaway", ...body } });

  it("remises : la caissière agit seule, quel que soit le pourcentage ; motif obligatoire", async () => {
    const s = await open();
    const ok = await sell(s, { discount: { kind: "percent", value: 10, reason: "Client fidèle" }, payments: [{ method: "cash", amount: 3060, tendered: 3060 }] });
    expect(ok.status).toBe(200);
    expect(ok.json.total).toBe(3060);
    expect(ok.json.receipt.join("\n")).toMatch(/Remise\s+- 340/);
    // 20 % : plus de validation du gérant
    const big = { discount: { kind: "percent", value: 20, reason: "Geste" }, payments: [{ method: "cash", amount: 2720, tendered: 2720 }] };
    expect((await sell(s, big)).status).toBe(200);
    expect((await sell(s, { discount: { kind: "percent", value: 5 }, payments: [] })).status).toBe(400); // motif manquant
    expect((await sell(s, { discount: { kind: "amount", value: 3400, reason: "Tout offert" }, payments: [] })).json.error.code).toBe("DISCOUNT_INVALID");
    // le manager connecté remise lui-même sans demande de PIN
    const m = await login("u-fatou", "1234");
    expect((await sell(m, { discount: { kind: "amount", value: 1000, reason: "Fête" }, payments: [{ method: "cash", amount: 2400, tendered: 2400 }] })).status).toBe(200);
    const sum = (await call("GET", "/api/session/summary", { session: s })).json;
    expect(sum.kpis).toMatchObject({ total: 3060 + 2720 + 2400, discounts: 340 + 680 + 1000 });
  });

  it("le seuil de validation des remises est un réglage", async () => {
    const m = await login("u-fatou", "1234");
    await call("PUT", "/api/manager/settings", { session: m, body: { discountApprovalPercent: 100 } });
    const s = await open();
    const r = await sell(s, { discount: { kind: "percent", value: 50, reason: "Promo" }, payments: [{ method: "cash", amount: 1700, tendered: 1700 }] });
    expect(r.status).toBe(200); // plus aucune validation
  });

  it("remboursement : fait par le caissier sans validation, avoir imprimé, tiroir ouvert, ticket « remboursé », Z et attendu", async () => {
    const s = await open();
    const sale = (await sell(s, { payments: [{ method: "cash", amount: 3400, tendered: 3400 }] })).json;
    const refund = (body: object) => call("POST", `/api/orders/${sale.orderId}/refund`, { session: s, body });
    expect((await refund({ reason: " " })).status).toBe(400);
    const before = printed.length;
    const r = await refund({ reason: "Burger froid", disposition: "restock" }); // plus de code du gérant
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ amount: 3400, openDrawer: true, printed: true });
    expect(r.json.number).toMatch(/^AV-/);
    expect(r.json.receipt.join("\n")).toMatch(/REMBOURSEMENT[\s\S]*Motif : Burger froid/);
    expect(printed.length).toBe(before + 1);
    expect(Buffer.from(printed.at(-1)!).toString("hex")).toContain("1b700019fa"); // tiroir
    expect((await refund({ reason: "Encore", approval: { userId: "u-fatou", pin: "1234" } })).status).toBe(422); // une seule fois

    const t = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    expect(t.status).toBe("rembourse");
    expect(t.refund).toMatchObject({ amount: 3400, reason: "Burger froid" });
    const sum = (await call("GET", "/api/session/summary", { session: s })).json;
    expect(sum.kpis).toMatchObject({ total: 3400, refundsCount: 1, refundsAmount: 3400, net: 0 });
    expect(sum.cash).toMatchObject({ cashRefunds: 3400, expected: 20000 });
    const x = (await call("GET", "/api/session/x", { session: s })).json.lines.join("\n");
    expect(x).toMatch(/Remboursements \(1\)\s+- 3 400/);
    const z = await call("POST", "/api/session/close", { session: s, body: { countedCash: 20000, approval: { userId: "u-fatou", pin: "1234" } } });
    expect(z.status).toBe(200);
    expect(z.json.lines.join("\n")).toMatch(/Ventes nettes\s+0/);
  });

  it("plus aucune validation : annulation, tiroir et état sans demande au gérant", async () => {
    const s = await open();
    expect((await call("POST", "/api/session/no-sale", { session: s, body: { reason: "Monnaie pour un client" } })).status).toBe(200);
    expect((await call("GET", "/api/state", { session: s })).json.discountApprovalPercent).toBe(100);
    expect((await call("GET", "/api/approval-requests", { session: s })).json.requests).toEqual([]);
  });

  it("demande de remboursement : le caissier demande, le gérant valide (au poste ou à distance) ; l'argent repart par les moyens de la vente", async () => {
    const s = await open();
    const sale = (await sell(s, { payments: [{ method: "mobile_money", provider: "wave", amount: 1000 }, { method: "cash", amount: 2400, tendered: 2400 }] })).json; // 2 burgers : Wave + espèces
    const t0 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    const line = t0.lines.find((l: { parentId: string | null }) => !l.parentId);

    // aperçu : montant exact et répartition sur les moyens de paiement de la vente, sans rien enregistrer
    const pv = (await call("POST", `/api/orders/${sale.orderId}/refund-preview`, { session: s, body: { lines: [{ lineId: line.id, qty: 1 }] } })).json;
    expect(pv.amount).toBe(1700);
    expect(pv.payments).toEqual(expect.arrayContaining([expect.objectContaining({ method: "cash", amount: 1200 }), expect.objectContaining({ method: "mobile_money", provider: "wave", amount: 500 })]));
    expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM refund")!.n).toBe(0);

    // le caissier demande (sans PIN) : rien n'est remboursé, le gérant est prévenu, le ticket montre la demande
    const ask = (body: object) => call("POST", `/api/orders/${sale.orderId}/refund-request`, { session: s, body: { reason: "Burger froid", disposition: "restock", ...body } });
    expect((await ask({ reason: " " })).status).toBe(400);
    const rq = await ask({ lines: [{ lineId: line.id, qty: 1 }] });
    expect(rq.status).toBe(200);
    expect(rq.json.amount).toBe(1700);
    expect((await ask({})).json.error.code).toBe("REFUND_PENDING"); // une seule demande à la fois
    expect((await call("POST", `/api/orders/${sale.orderId}/refund`, { session: s, body: { reason: "x", approval: { userId: "u-fatou", pin: "1234" } } })).json.error.code).toBe("REFUND_PENDING");
    expect(ctx.notices.list().some((n) => n.title.startsWith("Remboursement à valider"))).toBe(true);
    const t1 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    expect(t1.refundRequest).toMatchObject({ id: rq.json.id, amount: 1700 });
    const list = (await call("GET", "/api/refund-requests", { session: s })).json.requests;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ ticketNumber: sale.ticketNumber, amount: 1700, partial: true, requestedBy: "Awa", lines: [{ qty: 1 }] });

    // le caissier ne peut pas valider ; un manager si
    const review = (who: string, body: object, id = rq.json.id) => call("POST", `/api/refund-requests/${id}/review`, { session: who, body });
    expect((await review(s, { decision: "approved" })).status).toBe(403);
    const m = await login("u-fatou", "1234");
    const before = printed.length;
    const ok = await review(m, { decision: "approved" });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: "approved", amount: 1700, printed: true });
    expect(ok.json.receipt.join("\n")).toMatch(/Espèces rendues\s+1 200/);
    expect(ok.json.receipt.join("\n")).toMatch(/Wave \(à renvoyer\)\s+500/);
    expect(printed.length).toBe(before + 1);
    expect((await review(m, { decision: "approved" })).status).toBe(404); // déjà traitée
    const t2 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    expect(t2.refundRequest).toBeNull();
    expect(t2.refund).toMatchObject({ amount: 1700, partial: true });
    expect(t2.refund.payments).toEqual(expect.arrayContaining([expect.objectContaining({ method: "cash", amount: 1200 }), expect.objectContaining({ provider: "wave", amount: 500 })]));

    // refus : motif obligatoire, rien n'est rendu ; le caissier peut aussi retirer sa demande
    const r2 = (await ask({})).json;
    expect((await review(m, { decision: "refused" }, r2.id)).json.error.code).toBe("REASON_REQUIRED");
    expect((await review(m, { decision: "refused", reason: "Burger mangé" }, r2.id)).json.status).toBe("refused");
    const r3 = (await ask({})).json;
    expect((await call("POST", `/api/refund-requests/${r3.id}/cancel`, { session: s, body: {} })).status).toBe(200);
    expect((await call("GET", "/api/refund-requests", { session: s })).json.requests).toEqual([]);

    // validation à distance (PWA en ligne) : la commande reçue par la synchronisation rembourse le reste, sur les mêmes moyens
    const r4 = (await ask({})).json;
    expect(r4.amount).toBe(1700);
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'test')", [JSON.stringify({ baseUrl: "https://cloud.test", deviceId: "dev", deviceKey: "k", pairedAt: "2030-01-01T00:00:00Z" }), "2030-01-01T00:00:00Z"]);
    let result: { ok: boolean; message: string } | null = null;
    let served = false;
    const fetchStub = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/sync/commands") && !served) {
        served = true;
        return new Response(JSON.stringify({ commands: [{ id: "c1", type: "refund.review", payload: { requestId: r4.id, decision: "approved", by: "Fatou" } }] }), { status: 200 });
      }
      if (url.endsWith("/sync/commands/c1/result")) result = JSON.parse(String(init?.body));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await new CloudService(ctx, ":memory:", fetchStub).applyCommands()).toBe(1);
    expect(result).toMatchObject({ ok: true });
    const t3 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    expect(t3.status).toBe("rembourse");
    expect(t3.refund.payments).toEqual(expect.arrayContaining([expect.objectContaining({ method: "cash", amount: 2400 }), expect.objectContaining({ provider: "wave", amount: 1000 })]));
    expect(ctx.notices.list().some((n) => n.title.startsWith("Remboursement validé") && n.body.includes("à distance"))).toBe(true);
  });

  it("remboursement partiel : une ligne, puis le reste ; le ticket reste « payé » jusqu'au dernier avoir", async () => {
    const s = await open();
    const sale = (await sell(s, { payments: [{ method: "cash", amount: 3400, tendered: 3400 }] })).json; // 2 burgers
    const ok = { userId: "u-fatou", pin: "1234" };
    const t0 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    const line = t0.lines.find((l: { parentId: string | null }) => !l.parentId);
    const refund = (body: object) => call("POST", `/api/orders/${sale.orderId}/refund`, { session: s, body: { approval: ok, reason: "Un burger froid", ...body } });
    expect((await refund({ lines: [{ lineId: line.id, qty: 5 }] })).status).toBeGreaterThanOrEqual(400);
    const a = await refund({ disposition: "restock", lines: [{ lineId: line.id, qty: 1 }] });
    expect(a.status).toBe(200);
    expect(a.json.amount).toBe(1700);
    expect(a.json.receipt.join("\n")).toMatch(/1700|1 700/);
    const t1 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    expect(t1.status).toBe("paye");
    expect(t1.refund).toMatchObject({ amount: 1700, partial: true });
    const b = await refund({ disposition: "restock" }); // le reste
    expect(b.json.amount).toBe(1700);
    expect((await refund({})).status).toBe(422);
    const t2 = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.find((x: { id: string }) => x.id === sale.orderId);
    expect(t2.status).toBe("rembourse");
    expect(t2.refund.amount).toBe(3400);
  });

});

describe("validation de la fermeture par un manager", () => {
  // la fermeture faite par le caissier crée désormais le Z tout de suite ; une fermeture « en attente » ne vient plus que d'avant
  // cette règle (base existante) : on la fabrique directement, pour vérifier qu'elle se valide ou se refuse encore
  const closePending = (c: string, countedCash: number, varianceReason?: string) => {
    void c;
    const sid = ctx.db.get<{ id: string }>("SELECT id FROM cash_session WHERE closed_at IS NULL")!.id;
    ctx.cash.closeSession(sid, { countedCash, ...(varianceReason ? { varianceReason } : {}) }, "u-awa");
    return sid;
  };
  const openAndClose = async (variance = 0) => {
    const c = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 5000 } });
    const id = closePending(c, 5000 + variance, variance ? "monnaie" : undefined);
    return { c, id };
  };
  const rebuild = async (mode: "desktop" | "pwa" | "all") => {
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], mode });
  };

  it("le caissier ferme sa caisse : le Z est créé et imprimé tout de suite, sans validation du gérant", async () => {
    const c = await login("u-awa", "1111");
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 5000 } });
    const before = printed.length;
    const r = await call("POST", "/api/session/close", { session: c, body: { countedCash: 4800, varianceReason: "monnaie" } });
    expect(r.json).toMatchObject({ validated: true, zNumber: 1 });
    expect(r.json.lines.join("\n")).toMatch(/Fermeture validée par\s+Awa/);
    expect(printed.length).toBe(before + 1);
    expect((await call("GET", "/api/state", { session: c })).json).toMatchObject({ session: null, pendingClosures: 0 });
    expect((await call("POST", "/api/orders/sell", { session: c, body: { cart: [{ itemId: "coca", qty: 1 }], payments: [{ method: "cash", amount: 600, tendered: 600 }] } })).status).toBe(409);
  });

  it("une fermeture en attente (d'avant) : la caisse n'accepte plus rien ; le caissier peut la valider seul", async () => {
    const { c, id } = await openAndClose(-200);
    expect((await call("GET", "/api/state", { session: c })).json).toMatchObject({ session: null, pendingClosures: 1 });
    // plus de vente sur une caisse fermée
    expect((await call("POST", "/api/orders/sell", { session: c, body: { cart: [{ itemId: "coca", qty: 1 }], payments: [{ method: "cash", amount: 600, tendered: 600 }] } })).status).toBe(409);
    // la liste montre de quoi décider : écart, commentaire, comptage
    const card = (await call("GET", "/api/closings", { session: c })).json.pending[0];
    expect(card).toMatchObject({ operator: "Awa", variance: -200, varianceReason: "monnaie", expectedCash: 5000, countedCash: 4800 });
    expect((await call("POST", `/api/closings/${id}/validate`, { session: c, body: {} })).status).toBe(200);
    expect((await call("GET", "/api/closings", { session: c })).json.pending).toHaveLength(0);
  });

  it("refus d'une fermeture : motif obligatoire, pas de validation avant recomptage, ancien comptage conservé", async () => {
    const { c, id } = await openAndClose(-1500);
    const ok = { userId: "u-fatou", pin: "1234" };
    const refuse = (body: object) => call("POST", `/api/closings/${id}/refuse`, { session: c, body });
    expect((await refuse({ reason: " ", approval: ok })).status).toBe(400);
    expect((await refuse({ reason: "Écart trop grand, recomptez", approval: ok })).status).toBe(200);
    const card = (await call("GET", "/api/closings", { session: c })).json.pending[0];
    expect(card.refusedReason).toBe("Écart trop grand, recomptez");
    // pas de validation tant que le caissier n'a pas recompté
    const v = await call("POST", `/api/closings/${id}/validate`, { session: c, body: { approval: ok } });
    expect(v.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(v.json)).toMatch(/recompt/i);
    // recomptage : nouvel écart (attendu 5 000, compté 4 900)
    const re = await call("POST", `/api/closings/${id}/recount`, { session: c, body: { countedCash: 4900, varianceReason: "monnaie retrouvée" } });
    expect(re.status).toBe(200);
    expect(re.json).toMatchObject({ variance: -100, countedCash: 4900 });
    const after = (await call("GET", "/api/closings", { session: c })).json.pending[0];
    expect(after).toMatchObject({ countedCash: 4900, variance: -100, refusedReason: null });
    expect((await call("POST", `/api/closings/${id}/validate`, { session: c, body: { approval: ok } })).status).toBe(200);
    // le journal garde le refus ET le recomptage ; la session validée ne bouge plus
    const log = ctx.db.all<{ kind: string; counted_cash: number }>("SELECT kind, counted_cash FROM closing_review WHERE session_id = ? ORDER BY at, rowid", [id]);
    expect(log.map((l) => l.kind)).toEqual(["refused", "recounted"]);
    expect(log[0]!.counted_cash).toBe(3500);
    expect((await call("POST", `/api/closings/${id}/recount`, { session: c, body: { countedCash: 1 } })).status).toBe(404);
  });

  it("inventaire : comptage sans effet, écart important justifié, validation = écritures d'ajustement", async () => {
    const m = await login("u-fatou", "1234");
    const inv = (await call("GET", "/api/manager/inventory", { session: m })).json;
    expect(inv.count).toBeNull();
    const item = inv.items.find((i: { theoretical: number }) => i.theoretical > 50);
    expect(item).toBeTruthy();
    const count = await call("POST", "/api/manager/inventory/count", { session: m, body: { counts: { [item.id]: item.theoretical - 3 } } });
    expect(count.status).toBe(200);
    expect(count.json.count).not.toBeNull();
    const line = count.json.items.find((i: { id: string }) => i.id === item.id);
    expect(line).toMatchObject({ counted: item.theoretical - 3, delta: -3 });
    // comptage seul : le stock n'a pas bougé
    expect((await call("GET", "/api/manager/stock", { session: m })).json.items.find((i: { id: string }) => i.id === item.id).qty).toBe(item.theoretical);
    expect((await call("POST", "/api/manager/inventory/count", { session: m, body: { counts: { inconnu: 1 } } })).status).toBe(400);
    const ok = await call("POST", "/api/manager/inventory/validate", { session: m, body: {} });
    expect(ok.status === 200 || ok.status === 422).toBe(true);
    if (ok.status === 422) {
      expect(ok.json.error.code).toBe("JUSTIFICATION_REQUIRED");
      const fin = await call("POST", "/api/manager/inventory/validate", { session: m, body: { justifications: { [item.id]: "casse constatée" } } });
      expect(fin.status).toBe(200);
    }
    expect((await call("GET", "/api/manager/stock", { session: m })).json.items.find((i: { id: string }) => i.id === item.id).qty).toBe(item.theoretical - 3);
    const after = (await call("GET", "/api/manager/inventory", { session: m })).json;
    expect(after.count).toBeNull();
    expect(after.history).toHaveLength(1);
    expect((await call("POST", "/api/manager/inventory/validate", { session: m, body: {} })).status).toBe(409);
    // un caissier n'y a pas accès
    const c = await login("u-awa", "1111");
    expect((await call("GET", "/api/manager/inventory", { session: c })).status).toBe(403);
  });

  it("validation sur le poste caisse avec le PIN du gérant : Z créé, imprimé, bouton disparu", async () => {
    const { c, id } = await openAndClose();
    const before = printed.length;
    const ok = await call("POST", `/api/closings/${id}/validate`, { session: c, body: { approval: { userId: "u-fatou", pin: "1234" } } });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ zNumber: 1, alreadyValidated: false, printed: true });
    expect(ok.json.lines.join("\n")).toMatch(/Fermeture validée par\s+Fatou/);
    expect(printed.length).toBe(before + 1);
    expect((await call("GET", "/api/closings", { session: c })).json.pending).toHaveLength(0);
    expect((await call("GET", "/api/state", { session: c })).json.pendingClosures).toBe(0);
  });

  it("validation depuis la PWA par le gérant connecté : la fermeture disparaît de la liste du poste caisse", async () => {
    const { c, id } = await openAndClose(300);
    const m = await login("u-fatou", "1234");
    await rebuild("pwa"); // la PWA : cuisine + gestion, sans vente, sans imprimante
    const pm = await login("u-fatou", "1234");
    const list = (await call("GET", "/api/closings", { session: pm })).json.pending;
    expect(list.map((x: { sessionId: string }) => x.sessionId)).toEqual([id]);
    const ok = await call("POST", `/api/closings/${id}/validate`, { session: pm, body: {} });
    expect(ok.json).toMatchObject({ zNumber: 1, alreadyValidated: false, printed: false }); // pas d'imprimante côté PWA
    // …et le poste caisse (même base) voit la fermeture validée : plus de bouton « Valider »
    await rebuild("desktop");
    const c2 = await login("u-awa", "1111");
    expect((await call("GET", "/api/closings", { session: c2 })).json.pending).toHaveLength(0);
    expect((await call("GET", "/api/state", { session: c2 })).json.pendingClosures).toBe(0);
    void c;
    void m;
  });

  it("poste caisse et PWA valident en même temps : un seul Z, la seconde validation est sans effet", async () => {
    const { c, id } = await openAndClose();
    const first = await call("POST", `/api/closings/${id}/validate`, { session: c, body: { approval: { userId: "u-fatou", pin: "1234" } } });
    const second = await call("POST", `/api/closings/${id}/validate`, { session: c, body: { approval: { userId: "u-fatou", pin: "1234" } } });
    expect(first.json.zNumber).toBe(second.json.zNumber);
    expect(second.json.alreadyValidated).toBe(true);
    expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM z_report")!.n).toBe(1);
    expect((await call("POST", "/api/closings/inconnue/validate", { session: c, body: { approval: { userId: "u-fatou", pin: "1234" } } })).status).toBe(404);
  });

  it("on peut ouvrir la caisse le lendemain alors que la veille attend sa validation ; les Z suivent l'ordre de validation", async () => {
    const { c, id: first } = await openAndClose();
    await call("POST", "/api/session/open", { session: c, body: { openingFloat: 1000 } });
    const second = closePending(c, 1000);
    expect((await call("GET", "/api/closings", { session: c })).json.pending).toHaveLength(2);
    const ok = { approval: { userId: "u-fatou", pin: "1234" } };
    expect((await call("POST", `/api/closings/${second}/validate`, { session: c, body: ok })).json.zNumber).toBe(1);
    expect((await call("POST", `/api/closings/${first}/validate`, { session: c, body: ok })).json.zNumber).toBe(2);
  });

  it("un manager qui ferme sa propre caisse ferme et valide d'un coup", async () => {
    const m = await login("u-fatou", "1234");
    await call("POST", "/api/session/open", { session: m, body: { openingFloat: 1000 } });
    const r = await call("POST", "/api/session/close", { session: m, body: { countedCash: 1000 } });
    expect(r.json).toMatchObject({ validated: true, zNumber: 1 });
    expect(r.json.lines.join("\n")).toMatch(/Fermeture validée par\s+Fatou/);
    expect((await call("GET", "/api/closings", { session: m })).json.pending).toHaveLength(0);
  });

  it("le Z réimprimable n'existe qu'après la validation", async () => {
    const { c, id } = await openAndClose();
    expect((await call("POST", `/api/closings/${id}/print`, { session: c, body: {} })).status).toBe(409);
    await call("POST", `/api/closings/${id}/validate`, { session: c, body: { approval: { userId: "u-fatou", pin: "1234" } } });
    expect((await call("POST", `/api/closings/${id}/print`, { session: c, body: {} })).json.printed).toBe(true);
  });
});

describe("tickets de la caisse en cours", () => {
  it("l'écran Tickets ne montre que la session en cours, pas les caisses déjà fermées du même jour", async () => {
    const s = await login("u-awa", "1111");
    const sell = (item: string, price: number) => call("POST", "/api/orders/sell", { session: s, body: { cart: [{ itemId: item, qty: 1 }], payments: [{ method: "cash", amount: price, tendered: price }] } });
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 1000 } });
    const first = (await sell("coca", 600)).json.ticketNumber;
    const closed = await call("POST", "/api/session/close", { session: s, body: { countedCash: 1600 } });
    await call("POST", `/api/closings/${closed.json.sessionId}/validate`, { session: s, body: { approval: { userId: "u-fatou", pin: "1234" } } });

    // nouvelle caisse le même jour : liste vide, puis uniquement ses propres tickets
    await call("POST", "/api/session/open", { session: s, body: { openingFloat: 1000 } });
    expect((await call("GET", "/api/session/tickets", { session: s })).json.tickets).toHaveLength(0);
    const second = (await sell("fanta", 600)).json.ticketNumber;
    const list = (await call("GET", "/api/session/tickets", { session: s })).json.tickets.map((t: { number: string }) => t.number);
    expect(list).toEqual([second]);
    expect(list).not.toContain(first);
    // la fermeture de la caisse en cours ne compte aussi que ses ventes
    expect((await call("GET", "/api/session/summary", { session: s })).json.kpis).toMatchObject({ total: 600, paidTickets: 1 });
  });
});

describe("connexions durables (le gérant reste connecté sur son téléphone)", () => {
  const rebuild = async (mode: "desktop" | "pwa" | "all") => {
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], mode });
  };

  it("sur la PWA, la connexion survit au redémarrage du serveur et à plusieurs semaines d'inactivité ; sur la caisse, elle se verrouille", async () => {
    await rebuild("pwa");
    const r = await call("POST", "/api/login", { body: { userId: "u-fatou", pin: "1234" } });
    expect(r.json.persistent).toBe(true);
    const token = r.json.token as string;
    // le jeton lui-même n'est jamais stocké, seulement son empreinte
    expect(JSON.stringify(ctx.db.all("SELECT * FROM auth_session"))).not.toContain(token);
    await rebuild("pwa"); // redémarrage du serveur
    nowMs += 29 * 86_400_000; // presque un mois sans ouvrir l'application
    expect((await call("GET", "/api/me", { session: token })).status).toBe(200);
    nowMs += 31 * 86_400_000; // puis plus de 30 jours sans activité : expirée
    expect((await call("GET", "/api/me", { session: token })).status).toBe(401);

    await rebuild("desktop");
    const d = await call("POST", "/api/login", { body: { userId: "u-awa", pin: "1111" } });
    expect(d.json.persistent).toBe(false);
    nowMs += 31 * 60_000;
    expect((await call("GET", "/api/me", { session: d.json.token })).status).toBe(401);
  });

  it("une connexion de la PWA ne vaut pas sur le poste caisse ; la déconnexion l'efface ; le délai est un réglage", async () => {
    await rebuild("pwa");
    const p = (await call("POST", "/api/login", { body: { userId: "u-fatou", pin: "1234" } })).json.token as string;
    await rebuild("desktop");
    expect((await call("GET", "/api/me", { session: p })).status).toBe(401); // jeton d'une autre application
    await rebuild("pwa");
    expect((await call("GET", "/api/me", { session: p })).status).toBe(200);
    await call("POST", "/api/logout", { session: p, body: {} });
    expect((await call("GET", "/api/me", { session: p })).status).toBe(401);
    expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM auth_session WHERE token_hash IS NOT NULL")!.n).toBeGreaterThanOrEqual(0);

    const q = (await call("POST", "/api/login", { body: { userId: "u-fatou", pin: "1234" } })).json.token as string;
    await call("PUT", "/api/manager/settings", { session: q, body: { operators: { pwaIdleDays: 2 } } });
    nowMs += 3 * 86_400_000;
    expect((await call("GET", "/api/me", { session: q })).status).toBe(401);
  });
});

describe("cuisine sur tablette (réseau local)", () => {
  it("n'ouvre que l'écran de cuisine, aux comptes cuisine, sur le réseau privé", async () => {
    const { isPrivateIp } = await import("./server.js");
    expect(["192.168.1.20", "10.0.0.5", "172.16.3.4", "172.31.255.1", "::ffff:192.168.0.9", "127.0.0.1"].every(isPrivateIp)).toBe(true);
    expect(["8.8.8.8", "172.32.0.1", "172.15.0.1", "41.82.10.3", "2001:db8::1"].some(isPrivateIp)).toBe(false);

    const kitchen = await buildServer(ctx, { mode: "kitchen", launchToken: "lan", hostAllowed: (h) => isPrivateIp(h.replace(/:\d+$/, "")), clientAllowed: isPrivateIp });
    const k = async (method: "GET" | "POST", url: string, o: { session?: string; body?: unknown; host?: string; ip?: string; token?: string } = {}) => {
      const res = await kitchen.inject({
        method,
        url,
        remoteAddress: o.ip ?? "192.168.1.30",
        headers: { host: o.host ?? "192.168.1.10:4790", "x-launch-token": o.token ?? "lan", ...(o.session ? { "x-session": o.session } : {}) },
        ...(o.body !== undefined ? { payload: o.body as object } : {}),
      });
      return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
    };
    // hors du réseau du restaurant, ou avec un nom de domaine, ou sans le bon jeton : refusé
    expect((await k("GET", "/api/operators", { ip: "41.82.10.3" })).status).toBe(403);
    expect((await k("GET", "/api/operators", { host: "evil.example.com" })).status).toBe(421);
    expect((await k("GET", "/api/operators", { token: "faux" })).status).toBe(403);

    // seuls les comptes cuisine apparaissent et peuvent entrer
    const ops = (await k("GET", "/api/operators")).json.operators as { id: string; role: string }[];
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.every((o) => o.role === "kitchen")).toBe(true);
    expect((await k("POST", "/api/login", { body: { userId: "u-fatou", pin: "1234" } })).status).toBe(403); // manager : pas sur la tablette
    expect((await k("POST", "/api/login", { body: { userId: "u-awa", pin: "1111" } })).status).toBe(403); // caissière non plus
    const r = await k("POST", "/api/login", { body: { userId: ops[0]!.id, pin: "3333" } });
    expect(r.status).toBe(200);
    expect(r.json.persistent).toBe(true); // la tablette reste connectée

    // la cuisine marche ; la caisse, la gestion et les chiffres sont inaccessibles
    expect((await k("GET", "/api/kitchen", { session: r.json.token })).status).toBe(200);
    for (const url of ["/api/session/summary", "/api/manager/settings", "/api/orders/sell", "/api/tickets", "/api/lan", "/api/catalog"]) {
      expect((await k("GET", url, { session: r.json.token })).status).toBe(404);
    }
    const st = (await k("GET", "/api/state", { session: r.json.token })).json;
    expect(st.mode).toBe("kitchen");
    expect(st.session).toBeNull();
    await kitchen.close();
  });

  it("le poste caisse donne l'adresse de la tablette (jeton compris) aux gens de la caisse", async () => {
    const withLan = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], lan: { port: 4790, token: "abc" } });
    const res = await withLan.inject({ method: "POST", url: "/api/login", headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN }, payload: { userId: "u-awa", pin: "1111" } });
    const s = JSON.parse(res.body).token as string;
    const info = await withLan.inject({ method: "GET", url: "/api/lan", headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN, "x-session": s } });
    const j = JSON.parse(info.body);
    expect(j.enabled).toBe(true);
    expect(j.port).toBe(4790);
    for (const u of j.urls as string[]) expect(u).toMatch(/^http:\/\/(10|172|192)\.\d+\.\d+\.\d+:4790\/\?t=abc$/);
    await withLan.close();
  });
});

describe("suivi du gérant : caisse en direct, sessions, tickets, stock, achats", () => {
  it("le gérant suit la caisse en direct, relit les sessions et leurs tickets, voit les mouvements de stock et enregistre un achat", async () => {
    const awa = await login("u-awa", "1111");
    const fatou = await login("u-fatou", "1234");
    // réservé au gérant
    for (const url of ["/api/manager/live", "/api/manager/sessions", "/api/manager/tickets", "/api/manager/supplier-accounts"]) {
      expect((await call("GET", url, { session: awa })).status).toBe(403);
    }
    // la caissière voit le stock, ses mouvements, les achats et les fournisseurs, et enregistre un achat
    for (const url of ["/api/manager/stock", "/api/manager/stock/movements", "/api/manager/purchases", "/api/manager/suppliers"]) {
      expect((await call("GET", url, { session: awa })).status).toBe(200);
    }
    expect((await call("POST", "/api/manager/purchases", { session: awa, body: { lines: [] } })).json.error.code).toBe("BAD_REQUEST"); // autorisé (seule la saisie est vide)
    // …mais ne modifie ni les fiches articles ni les comptes fournisseurs
    expect((await call("POST", "/api/manager/stock/items", { session: awa, body: { name: "Sel", baseUnit: "g" } })).status).toBe(403);
    expect((await call("DELETE", "/api/manager/suppliers/x", { session: awa })).status).toBe(403);
    // aucune caisse ouverte
    const idle = (await call("GET", "/api/manager/live", { session: fatou })).json;
    expect(idle.open).toBe(false);

    // caisse ouverte, une vente espèces et une vente Wave
    await call("POST", "/api/session/open", { session: awa, body: { openingFloat: 20000 } });
    const sell = (cart: unknown[], payments: unknown[]) => call("POST", "/api/orders/sell", { session: awa, body: { cart, serviceType: "takeaway", payments } });
    const s1 = (await sell([{ itemId: "burger", qty: 2 }], [{ method: "cash", amount: 3400, tendered: 5000 }])).json;
    expect((await sell([{ itemId: "burger", qty: 1 }], [{ method: "mobile_money", amount: 1700, provider: "wave", reference: "T1" }])).status).toBe(200);
    await call("POST", "/api/session/movement", { session: awa, body: { kind: "out", amount: 500, reason: "Gaz", approval: { userId: "u-fatou", pin: "1234" } } });

    const live = (await call("GET", "/api/manager/live", { session: fatou })).json;
    expect(live.open).toBe(true);
    expect(live.operator).toBe("Awa");
    expect(live.kpis.total).toBe(5100);
    expect(live.kpis.paidTickets).toBe(2);
    expect(live.cash.expected).toBe(20000 + 3400 - 500);
    expect(live.byMethod.find((m: { key: string }) => m.key === "wave").amount).toBe(1700);
    expect(live.tickets).toHaveLength(2);
    expect(live.movements[0]).toMatchObject({ kind: "out", amount: 500, reason: "Gaz" });
    expect(live.kitchen.new).toBe(2);

    // détail d'un ticket
    const t = (await call("GET", `/api/manager/tickets/${s1.orderId}`, { session: fatou })).json;
    expect(t.ticket.number).toBe(s1.ticketNumber);
    expect(t.lines.join("\n")).toContain("3 400");
    expect((await call("GET", "/api/manager/tickets/inconnu", { session: fatou })).status).toBe(404);

    // la caisse ferme : session validée tout de suite (Z créé) ; nouvelle session ensuite
    const closed = (await call("POST", "/api/session/close", { session: awa, body: { countedCash: 22900 } })).json;
    const sessions = (await call("GET", "/api/manager/sessions", { session: fatou })).json;
    expect(sessions.sessions[0]).toMatchObject({ state: "validated", zNumber: 1, tickets: 2, total: 5100, expectedCash: 22900, countedCash: 22900, variance: 0 });

    const detail = (await call("GET", `/api/manager/sessions/${closed.sessionId}`, { session: fatou })).json;
    expect(detail.status).toBe("validated");
    expect(detail.tickets).toHaveLength(2);
    expect(detail.movements).toHaveLength(1);
    expect(detail.closing).toMatchObject({ counted: 22900, expected: 22900, variance: 0, validatedBy: "Awa" }); // le caissier signe sa fermeture
    expect(detail.zLines.join("\n")).toMatch(/Z DE CAISSE N° 1/);

    // une seconde session : les tickets de la 1re restent consultables, séparés
    await call("POST", "/api/session/open", { session: awa, body: { openingFloat: 5000 } });
    const cs = await call("POST", "/api/orders/sell", { session: awa, body: { cart: [{ itemId: "coca", qty: 1 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 600, tendered: 600 }] } });
    expect(cs.status, JSON.stringify(cs.json)).toBe(200);
    const all = (await call("GET", "/api/manager/tickets?day=all", { session: fatou })).json;
    expect(all.tickets).toHaveLength(3);
    const only = (await call("GET", `/api/manager/tickets?session=${closed.sessionId}`, { session: fatou })).json;
    expect(only.tickets).toHaveLength(2);
    expect((await call("GET", `/api/manager/tickets?q=${encodeURIComponent(s1.ticketNumber)}&day=all`, { session: fatou })).json.tickets).toHaveLength(1);
    expect((await call("GET", "/api/manager/tickets?status=annule&day=all", { session: fatou })).json.tickets).toHaveLength(0);

    // mouvements de stock : les ventes y figurent, rattachées à leur ticket
    const mv = (await call("GET", "/api/manager/stock/movements?kind=sale", { session: fatou })).json;
    expect(mv.total).toBeGreaterThan(0);
    expect(mv.movements.every((m: { kind: string }) => m.kind === "sale")).toBe(true);
    expect(mv.movements.some((m: { orderNumber: string | null }) => m.orderNumber === s1.ticketNumber)).toBe(true);

    // achat : fournisseur + bon de livraison + paiement ; le stock monte, un mouvement « receipt » apparaît
    const sup = (await call("POST", "/api/manager/suppliers", { session: fatou, body: { name: "Marché Sandaga", phone: "771234567", paymentTerms: "cash" } })).json.id;
    expect((await call("POST", "/api/manager/suppliers", { session: fatou, body: { name: "  " } })).status).toBe(400);
    const items = (await call("GET", "/api/manager/stock", { session: fatou })).json.items as { id: string; qty: number }[];
    const first = items[0]!;
    const buy = await call("POST", "/api/manager/purchases", { session: fatou, body: { supplierId: sup, deliveryNote: "BL-12", paymentMethod: "wave", lines: [{ itemId: first.id, qty: 500, totalCost: 7500 }] } });
    expect(buy.status).toBe(200);
    expect(((await call("GET", "/api/manager/stock", { session: fatou })).json.items as { id: string; qty: number }[]).find((i) => i.id === first.id)!.qty).toBe(first.qty + 500);
    const credit = await call("POST", "/api/manager/purchases", { session: fatou, body: { supplierId: sup, paymentMethod: "credit", lines: [{ itemId: first.id, qty: 100, totalCost: 2000 }] } });
    expect(credit.status).toBe(200);
    const list = (await call("GET", "/api/manager/purchases", { session: fatou })).json;
    expect(list.purchases).toHaveLength(3); // 1 réception de la démo + nos 2 achats
    expect(list.purchases.find((p: { deliveryNote: string | null }) => p.deliveryNote === "BL-12")).toMatchObject({ supplier: "Marché Sandaga", deliveryNote: "BL-12", paymentMethod: "wave", paidAmount: 7500, total: 7500 });
    expect(list.creditOutstanding).toBeGreaterThanOrEqual(2000);
    const pd = (await call("GET", `/api/manager/purchases/${buy.json.purchaseId}`, { session: fatou })).json.purchase;
    expect(pd.items).toHaveLength(1);
    expect(pd.items[0]).toMatchObject({ qty: 500, totalCost: 7500 });
    const rec = (await call("GET", `/api/manager/stock/movements?kind=receipt&item=${first.id}`, { session: fatou })).json;
    expect(rec.total).toBeGreaterThanOrEqual(2);
    // rien d'invalide : fournisseur inconnu, mode de paiement inconnu, aucune ligne
    expect((await call("POST", "/api/manager/purchases", { session: fatou, body: { supplierId: "zzz", lines: [{ itemId: first.id, qty: 1, totalCost: 1 }] } })).status).toBe(400);
    expect((await call("POST", "/api/manager/purchases", { session: fatou, body: { paymentMethod: "cheque", lines: [{ itemId: first.id, qty: 1, totalCost: 1 }] } })).status).toBe(400);
    expect((await call("POST", "/api/manager/purchases", { session: fatou, body: { lines: [] } })).status).toBe(400);
  });
});

describe("sauvegarde en ligne (API)", () => {
  it("réservée au gérant ; sans service en ligne, l'état dit clairement que les données restent sur ce PC", async () => {
    const awa = await login("u-awa", "1111");
    const fatou = await login("u-fatou", "1234");
    expect((await call("GET", "/api/cloud/status", { session: awa })).status).toBe(403);
    const st = (await call("GET", "/api/cloud/status", { session: fatou })).json;
    expect(st).toMatchObject({ linked: false, lastBackup: null, localBackups: [] });
    expect((await call("POST", "/api/cloud/backup", { session: fatou })).status).toBe(404);
    expect((await call("POST", "/api/cloud/pair", { session: awa, body: { url: "https://x.test", code: "AAAAAAAA" } })).status).toBe(403);
  });
});

describe("assistant de premier lancement", () => {
  it("installation d'un poste livré : connexion au serveur obligatoire, configuration récupérée, poste relié", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.endsWith("/devices/pair")) return new Response(JSON.stringify({ deviceId: "d".repeat(32), deviceKey: "k".repeat(40), kind: "pos" }), { status: 201 });
      if (url.endsWith("/sync/config")) return new Response(JSON.stringify({ hasBackup: false, configUpdatedAt: "2030-01-01T00:00:00.000Z", users: [{ id: "srv-gerant", name: "Fatou", role: "manager", pinHash: "pbkdf2$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000", access: ["desktop","pwa"], active: true, updatedAt: "2030-01-01T00:00:00.000Z" }], config: { settings: { establishment: { name: "Dr. Food", phone: "77 111 11 11", address: "Médina", ninea: "N-42", rccm: "R-7" }, receiptFooter: "Merci, à demain !", receiptWidth: 42, printer: { style: "brand", logoGap: 9, logoSize: 80, name: "AUTRE-PC" } } } }), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    try {
      const fresh = createContext({ dbPath: ":memory:", printer });
      const a = await buildServer(fresh, { mode: "desktop", launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], setup: { restore: async () => undefined, requireConnection: true } });
      const hit = async (method: "GET" | "POST", url: string, body?: unknown) => {
        const r = await a.inject({ method, url, headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN }, ...(body !== undefined ? { payload: body as object } : {}) });
        return { status: r.statusCode, json: r.json() as Record<string, any> };
      };
      expect((await hit("GET", "/api/setup")).json).toMatchObject({ needed: true, requireConnection: true, connected: false });
      // rien ne s'installe sans connexion : ni nouvelle installation, ni démonstration
      const body = { establishment: { name: "Dr. Food" }, manager: { name: "Awa", pin: "4321" } };
      expect((await hit("POST", "/api/setup/new", body)).status).toBe(409);
      expect((await hit("POST", "/api/setup/demo", {})).status).toBe(409);
      expect((await hit("POST", "/api/setup/restore", {})).status).toBe(409);
      expect((await hit("POST", "/api/setup/refresh", {})).status).toBe(409); // pas encore connecté : rien à relire
      // connexion : le serveur donne l'établissement et dit s'il y a une sauvegarde
      const c = await hit("POST", "/api/setup/connect", { url: "https://api.exemple.sn", code: "ABCD2345" });
      expect(c.status).toBe(200);
      expect(c.json).toMatchObject({ connected: true, hasBackup: false, config: { establishment: { name: "Dr. Food", phone: "77 111 11 11" } } });
      // « Actualiser » relit le serveur avec la connexion existante, sans nouveau code
      const reads = calls.filter((u) => u.endsWith("/sync/config")).length;
      const rf = await hit("POST", "/api/setup/refresh", {});
      expect(rf.status).toBe(200);
      expect(rf.json).toMatchObject({ connected: true, serverManager: true, config: { establishment: { name: "Dr. Food" } } });
      expect(calls.filter((u) => u.endsWith("/sync/config")).length).toBe(reads + 1);
      expect(calls.filter((u) => u.endsWith("/devices/pair")).length).toBe(1);
      expect((await hit("POST", "/api/setup/new", body)).status).toBe(200);
      const st = fresh.settings.get();
      expect(st).toMatchObject({ receiptFooter: "Merci, à demain !", receiptWidth: 42 });
      expect(st.establishment).toMatchObject({ ninea: "N-42", rccm: "R-7" });
      expect(st.printer).toMatchObject({ style: "brand", logoGap: 9, logoSize: 80, name: "" }); // l'imprimante reste propre à ce PC
      // le poste est déjà relié au serveur
      expect(JSON.parse(fresh.db.get<{ value: string }>("SELECT value FROM config WHERE key = 'cloud_link'")!.value)).toMatchObject({ baseUrl: "https://api.exemple.sn", deviceId: "d".repeat(32) });
      expect(calls.some((u) => u.endsWith("/sync/config"))).toBe(true);
      await a.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("serveur avec une équipe mais sans manager : aucun gérant exigé, l'équipe est reprise, le premier chargement affiche sa progression", async () => {
    const calls: string[] = [];
    const stub = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith("/sync/push")) {
        const ops = (JSON.parse(String(init?.body)) as { ops: { idempotencyKey: string }[] }).ops;
        return new Response(JSON.stringify({ serverTime: Date.now(), results: ops.map((o) => ({ idempotencyKey: o.idempotencyKey, status: "accepted" })) }), { status: 200 });
      }
      if (url.endsWith("/devices/pair")) return new Response(JSON.stringify({ deviceId: "e".repeat(32), deviceKey: "k".repeat(40), kind: "pos" }), { status: 201 });
      if (url.endsWith("/sync/config")) return new Response(JSON.stringify({ hasBackup: false, configUpdatedAt: "2030-01-01T00:00:00.000Z", users: [{ id: "srv-awa", name: "Awa", role: "cashier", pinHash: "pbkdf2$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000", access: ["desktop"], active: true, updatedAt: "2030-01-01T00:00:00.000Z" }], config: { settings: { establishment: { name: "Dr. Food", phone: "77 111 11 11", address: "Dieupeul" } } } }), { status: 200 });
      if (url.includes("/sync/pull")) return new Response(JSON.stringify({ serverTime: Date.now(), ops: [], nextCursor: 40, hasMore: false, latestSeq: 40 }), { status: 200 });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", stub);
    try {
      const fresh = createContext({ dbPath: ":memory:", printer });
      const cloud = new CloudService(fresh, ":memory:", stub);
      const a = await buildServer(fresh, { mode: "desktop", launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], setup: { restore: async () => undefined, requireConnection: true }, cloud });
      const hit = async (method: "GET" | "POST", url: string, body?: unknown) => {
        const r = await a.inject({ method, url, headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN }, ...(body !== undefined ? { payload: body as object } : {}) });
        return { status: r.statusCode, json: r.json() as Record<string, any> };
      };
      const c = await hit("POST", "/api/setup/connect", { url: "https://api.exemple.sn", code: "ABCD2345" });
      expect(c.json).toMatchObject({ staff: 1, serverManager: false, team: [{ name: "Awa", role: "cashier", desktop: true }] });
      // pas de gérant à saisir : l'installation passe, et la synchronisation démarre
      const ok = await hit("POST", "/api/setup/new", { establishment: { name: "Dr. Food" } });
      expect(ok.json).toMatchObject({ ok: true, syncing: true });
      await vi.waitFor(async () => { const j = (await hit("GET", "/api/setup/sync")).json; expect(j.error ?? null).toBeNull(); expect(j).toMatchObject({ phase: "done", percent: 100 }); }, { timeout: 12_000, interval: 150 });
      expect(calls.some((u) => u.includes("/sync/pull"))).toBe(true);
      // la caissière reprise du serveur est proposée à l'écran de connexion
      expect(((await hit("GET", "/api/operators")).json.operators as { name: string }[]).map((o) => o.name)).toEqual(["Awa"]);
      await a.close();
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20_000);

  it("installe un restaurant neuf (gérant, menu, aucune donnée fictive), puis se verrouille", async () => {
    const fresh = createContext({ dbPath: ":memory:", printer });
    const a = await buildServer(fresh, { mode: "desktop", launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], setup: { restore: async () => undefined } });
    const hit = async (method: "GET" | "POST", url: string, body?: unknown, session?: string) => {
      const r = await a.inject({ method, url, headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN, ...(session ? { "x-session": session } : {}) }, ...(body !== undefined ? { payload: body as object } : {}) });
      return { status: r.statusCode, json: r.json() as Record<string, any> };
    };
    expect((await hit("GET", "/api/setup")).json).toEqual({ needed: true, canRestore: true });
    expect((await hit("GET", "/api/operators")).json.operators).toEqual([]);
    // données invalides : rien n'est créé
    expect((await hit("POST", "/api/setup/new", { establishment: { name: "  " }, manager: { name: "Fatou", pin: "1234" } })).status).toBe(400);
    expect((await hit("POST", "/api/setup/new", { establishment: { name: "Chez Awa" }, manager: { name: "Fatou", pin: "12" } })).status).toBe(400);
    expect((await hit("GET", "/api/setup")).json.needed).toBe(true);
    // création
    const ok = await hit("POST", "/api/setup/new", { establishment: { name: "Chez Awa", phone: "77 000 00 00", address: "Dakar" }, manager: { name: "Awa", pin: "4321" }, withMenu: true });
    expect(ok.status).toBe(200);
    expect((await hit("GET", "/api/setup")).json.needed).toBe(false);
    const ops = (await hit("GET", "/api/operators")).json.operators as { id: string; name: string; role: string }[];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ name: "Awa", role: "manager" });
    expect(fresh.settings.get().establishment).toMatchObject({ name: "Chez Awa", phone: "77 000 00 00" });
    const token = (await hit("POST", "/api/login", { userId: ops[0]!.id, pin: "4321" })).json.token as string;
    expect(token).toBeTruthy();
    // pas de données fictives : ni client, ni vente ; menu chargé, stock à zéro
    expect(fresh.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM customer")!.n).toBe(0);
    expect(fresh.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sales_order")!.n).toBe(0);
    expect(fresh.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM catalog_item")!.n).toBeGreaterThan(5);
    expect(fresh.stock.listItems().every((i) => i.qty === 0)).toBe(true);
    // la caisse est installée : l'assistant ne peut plus rien écraser
    for (const u of ["/api/setup/new", "/api/setup/demo", "/api/setup/restore"]) expect((await hit("POST", u, { establishment: { name: "X" }, manager: { name: "X", pin: "1234" }, url: "https://x.test", code: "AAAAAAAA" })).status).toBe(409);
    // et on peut ouvrir la caisse et vendre tout de suite
    expect((await hit("POST", "/api/session/open", { openingFloat: 5000 }, token)).status).toBe(200);
    await a.close();
    fresh.db.close();
  });

  it("n'existe pas dans la PWA ni sur la tablette de cuisine", async () => {
    const fresh = createContext({ dbPath: ":memory:", printer });
    for (const mode of ["pwa", "kitchen"] as const) {
      const a = await buildServer(fresh, { mode, launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], setup: {} });
      const r = await a.inject({ method: "GET", url: "/api/setup", headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN } });
      if (mode === "pwa") expect(r.json()).toEqual({ needed: false, canRestore: false });
      const w = await a.inject({ method: "POST", url: "/api/setup/demo", payload: {}, headers: { host: "127.0.0.1:4780", "x-launch-token": TOKEN } });
      expect(w.statusCode).toBe(404);
      await a.close();
    }
    fresh.db.close();
  });
});

describe("adresse du serveur en ligne", () => {
  it("nettoie ce que l'utilisateur saisit et explique une adresse injoignable", async () => {
    const { normalizeServerUrl, CloudService } = await import("./cloud.js");
    expect(normalizeServerUrl("  https://api.exemple.com/  ")).toBe("https://api.exemple.com");
    expect(normalizeServerUrl("https://http://127.0.0.1:8088")).toBe("http://127.0.0.1:8088");
    expect(normalizeServerUrl("http://127.0.0.1:8088///")).toBe("http://127.0.0.1:8088");
    expect(() => normalizeServerUrl("api.exemple.com")).toThrow(/invalide/);
    expect(() => normalizeServerUrl("")).toThrow(/invalide/);
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    const cloud = new CloudService(ctx, ":memory:", down);
    await expect(cloud.pair("http://127.0.0.1:1", "ABCD2345")).rejects.toThrow(/injoignable.*127\.0\.0\.1:1/);
    await expect(cloud.pair("pas une adresse", "ABCD2345")).rejects.toThrow(/invalide/);
  });
});

describe("comptes fournisseurs (poste caisse)", () => {
  it("acompte Wave sans tiroir ; paiement en espèces : caisse ouverte requise, sortie du tiroir enregistrée", async () => {
    const m = await login("u-fatou", "1234");
    const sup = (await call("POST", "/api/manager/suppliers", { session: m, body: { name: "Grossiste", phone: null } })).json.id as string;
    const pay = (body: object) => call("POST", `/api/manager/suppliers/${sup}/payments`, { session: m, body });

    expect((await pay({ kind: "advance", amount: 5000, method: "wave", reference: "TX1" })).status).toBe(200);
    expect((await call("GET", `/api/manager/suppliers/${sup}/ledger`, { session: m })).json.balance).toBe(-5000);
    // espèces sans caisse ouverte : refusé, rien n'est enregistré
    const noSession = await pay({ kind: "payment", amount: 2000, method: "cash" });
    expect(noSession.status).toBe(409);
    expect((await call("GET", `/api/manager/suppliers/${sup}/ledger`, { session: m })).json.balance).toBe(-5000);
    // caisse ouverte : le paiement sort du tiroir
    expect((await call("POST", "/api/session/open", { session: m, body: { openingFloat: 20000 } })).status).toBe(200);
    const ok = await pay({ kind: "payment", amount: 2000, method: "cash" });
    expect(ok.status).toBe(200);
    expect(ok.json.ledger.balance).toBe(-7000);
    expect(ctx.db.get<{ n: number; total: number }>("SELECT COUNT(*) AS n, SUM(amount) AS total FROM cash_movement WHERE kind = 'out' AND reason LIKE 'Paiement fournisseur Grossiste%'")).toMatchObject({ n: 1, total: 2000 });
    // validations
    expect((await pay({ kind: "x", amount: 10, method: "wave" })).status).toBe(400);
    expect((await pay({ kind: "payment", amount: 10, method: "troc" })).status).toBe(400);
    expect((await pay({ kind: "payment", amount: 0, method: "wave" })).status).toBe(400);
    expect((await call("GET", "/api/manager/supplier-accounts", { session: m })).json).toMatchObject({ totalDue: 0, totalAdvance: 7000 });
    // un caissier n'y a pas accès
    const k = await login("u-awa", "1111");
    expect((await call("GET", "/api/manager/supplier-accounts", { session: k })).status).toBe(403);
  });
});

describe("remise à zéro de la caisse (début de production)", () => {
  it("réservée à l'administrateur, avec le mot de confirmation ; l'ancienne base est mise de côté", async () => {
    ctx.db.run("INSERT INTO app_user (id, establishment_id, display_name, role, pin_hash, access, created_at) VALUES ('u-admin', 'e1', 'Patron', 'admin', ?, ?, ?)", [hashPin("9999"), JSON.stringify(["desktop", "pwa"]), "2026-03-10T00:00:00Z"]);
    const adminTok = await login("u-admin", "9999");
    // sans assistant (pas le poste caisse) : indisponible
    expect((await call("POST", "/api/admin/reset-local", { session: adminTok, body: { confirm: "REMISE A ZERO" } })).status).toBe(404);
    let resets = 0;
    await app.close();
    app = await buildServer(ctx, { launchToken: TOKEN, allowedHosts: ["127.0.0.1:4780"], setup: { reset: async () => void resets++ } });
    const admin = await login("u-admin", "9999");
    const manager = await login("u-fatou", "1234");
    expect((await call("POST", "/api/admin/reset-local", { session: manager, body: { confirm: "REMISE A ZERO" } })).status).toBe(403);
    expect((await call("POST", "/api/admin/reset-local", { session: admin, body: { confirm: "oui" } })).json.error.code).toBe("CONFIRM_REQUIRED");
    expect((await call("POST", "/api/admin/reset-local", { session: admin, body: { confirm: "REMISE A ZERO" } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 400));
    expect(resets).toBe(1);
  });

  it("la base est renommée à côté (jamais effacée), avec ses fichiers WAL retirés", () => {
    const dir = mkdtempSync(join(tmpdir(), "raz-"));
    const db = join(dir, "caisse.sqlite");
    writeFileSync(db, "base");
    writeFileSync(`${db}-wal`, "x");
    const kept = setAsideDatabase(db, 123);
    expect(kept).toBe(`${db}.avant-remise-a-zero-123`);
    expect(readFileSync(kept!, "utf8")).toBe("base");
    expect(existsSync(db) || existsSync(`${db}-wal`)).toBe(false);
    expect(setAsideDatabase(db)).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });
});
