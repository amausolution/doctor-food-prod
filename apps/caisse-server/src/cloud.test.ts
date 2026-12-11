import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { findPhp } from "../../../scripts/php-find.mjs";
import { CloudService, installBackup, restoreFromCloud, type FetchedBackup } from "./cloud.js";
import { createContext } from "./context.js";
import { seedDemo } from "./seed.js";
import { buildServer } from "./server.js";

/**
 * Sauvegarde et restauration pour de vrai : la caisse parle au vrai serveur Laravel (serveur intégré de PHP, base temporaire).
 * Scénario « le PC meurt » : vente → sauvegarde en ligne → nouveau PC → restauration → les données sont là.
 * Ignoré si PHP ou « composer install » manquent.
 */
const SERVER_DIR = resolve(__dirname, "../../server-laravel");
const found = findPhp();
const hasPhp = found !== null && existsSync(join(SERVER_DIR, "vendor/autoload.php"));
const PHP = found?.path ?? "php";

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });

describe.skipIf(!hasPhp)("sauvegarde en ligne (serveur Laravel réel)", () => {
  let dir: string;
  let proc: ChildProcess;
  let base: string;
  let env: Record<string, string | undefined>;
  const code = () => {
    const r = spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:pairing-code", "pos"], { encoding: "utf8", env, cwd: SERVER_DIR });
    return r.stdout.trim().split("\n")[0]!.trim();
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ff-cloud-"));
    const file = join(dir, "app.sqlite");
    writeFileSync(file, "");
    env = { ...process.env, DB_CONNECTION: "sqlite", DB_DATABASE: file, APP_ENV: "production", APP_DEBUG: "false", APP_KEY: `base64:${randomBytes(32).toString("base64")}`, CACHE_STORE: "database", SESSION_DRIVER: "array", QUEUE_CONNECTION: "sync", LOG_CHANNEL: "stderr", LOG_LEVEL: "critical", HASH_DRIVER: "argon2id", CORS_ORIGINS: "", TRUSTED_PROXIES: "", FF_BACKUP_DIR: join(dir, "stockage") };
    const install = spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:install", "--admin-user=patron", "--admin-pass=Cheval-agrafe-batterie-42", "--no-interaction"], { encoding: "utf8", env, cwd: SERVER_DIR });
    if (install.status !== 0) throw new Error(`installation Laravel échouée : ${install.stderr}${install.stdout}`);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    // le serveur intégré de PHP n'accepte qu'une requête à la fois par défaut : on en autorise plusieurs
    proc = spawn(PHP, ["-S", `127.0.0.1:${port}`, "-t", join(SERVER_DIR, "public")], { stdio: "ignore", env: { ...env, PHP_CLI_SERVER_WORKERS: "4" }, cwd: SERVER_DIR });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/health")).ok) break;
      } catch {
        /* pas encore prêt */
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }, 60_000);
  afterAll(() => {
    proc?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("le PC meurt : vente → copie en ligne → nouveau PC → toutes les données sont restaurées", async () => {
    // ── ancien PC
    const oldDb = join(dir, "ancien", "caisse.sqlite");
    const a = createContext({ dbPath: oldDb });
    seedDemo(a, { menu: "test" });
    // une vraie journée : ouverture, deux ventes (espèces et Wave), un mouvement de caisse
    const app = await buildServer(a, { launchToken: "t", allowedHosts: ["127.0.0.1:4780"] });
    const call = async (method: "GET" | "POST", url: string, body?: unknown, session?: string) =>
      (await app.inject({ method, url, headers: { host: "127.0.0.1:4780", "x-launch-token": "t", ...(session ? { "x-session": session } : {}) }, ...(body !== undefined ? { payload: body as object } : {}) })).json() as Record<string, any>;
    const awa = (await call("POST", "/api/login", { userId: "u-awa", pin: "1111" })).token as string;
    await call("POST", "/api/session/open", { openingFloat: 20000 }, awa);
    await call("POST", "/api/orders/sell", { cart: [{ itemId: "burger", qty: 2 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 3400, tendered: 5000 }] }, awa);
    await call("POST", "/api/orders/sell", { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "mobile_money", amount: 1700, provider: "wave" }] }, awa);
    await app.close();
    const sold = a.db.get<{ n: number; t: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM sales_order WHERE status = 'paid'")!;
    expect(sold).toEqual({ n: 2, t: 5100 });
    const before = {
      users: a.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM app_user")!.n,
      items: a.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM catalog_item")!.n,
      stock: a.stock.listItems().length,
    };
    expect(before.items).toBeGreaterThan(0);

    const cloudA = new CloudService(a, oldDb);
    expect(cloudA.status().linked).toBe(false);
    // sans lien : la copie reste locale et le dit
    const local = await cloudA.backup();
    expect(local.cloud).toBe("not_linked");
    expect(local.localFile).toMatch(/^caisse-.*\.sqlite\.gz$/);

    await expect(cloudA.pair(base, "AAAAAAAA")).rejects.toThrow(); // mauvais code
    await cloudA.pair(base, code());
    expect(cloudA.status().linked).toBe(true);
    const sync = await cloudA.syncNow();
    expect(sync?.error).toBeUndefined();
    expect(cloudA.status().sync?.pending).toBe(0); // tout est parti

    const info = await cloudA.backup();
    expect(info).toMatchObject({ cloud: "ok", error: null });
    expect(readdirSync(join(dir, "ancien", "sauvegardes")).filter((f) => f.endsWith(".gz")).length).toBeGreaterThanOrEqual(1);
    a.db.close();

    // ── le PC est perdu : un nouveau PC, une base vide, un code d'appairage donné par l'administrateur
    const newDb = join(dir, "nouveau", "caisse.sqlite");
    const r = await restoreFromCloud(base, code(), newDb);
    expect(r.bytes).toBeGreaterThan(10_000);
    const b = createContext({ dbPath: newDb });
    expect(b.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM app_user")!.n).toBe(before.users);
    expect(b.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM catalog_item")!.n).toBe(before.items);
    expect(b.stock.listItems().length).toBe(before.stock);
    expect(b.db.get<{ n: number; t: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM sales_order WHERE status = 'paid'")).toEqual(sold); // les ventes sont revenues
    expect(b.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM payment")!.n).toBe(2);
    expect(b.cash.loadState(b.db.get<{ id: string }>("SELECT id FROM cash_session")!.id)!.salesTotal).toBe(5100);
    // le nouveau PC est déjà relié au serveur (nouvelle clé de poste) et peut resynchroniser tout de suite
    const cloudB = new CloudService(b, newDb);
    expect(cloudB.status().linked).toBe(true);
    expect((await cloudB.syncNow())?.error).toBeUndefined();
    b.db.close();

    // ── même chose par l'assistant du premier lancement : une caisse vierge, « Restaurer depuis le serveur »
    const wizDb = join(dir, "assistant", "caisse.sqlite");
    const blank = createContext({ dbPath: wizDb });
    let received: FetchedBackup | null = null;
    const wiz = await buildServer(blank, { mode: "desktop", launchToken: "t", allowedHosts: ["127.0.0.1:4780"], setup: { restore: async (f) => void (received = f) } });
    const hit = async (url: string, body?: unknown) => {
      const r = await wiz.inject({ method: body === undefined ? "GET" : "POST", url, headers: { host: "127.0.0.1:4780", "x-launch-token": "t" }, ...(body !== undefined ? { payload: body as object } : {}) });
      return { status: r.statusCode, json: r.json() as Record<string, any> };
    };
    expect((await hit("/api/setup")).json).toEqual({ needed: true, canRestore: true });
    // mauvais code ou serveur injoignable : message clair, rien n'est remplacé
    const bad = await hit("/api/setup/restore", { url: base, code: "ZZZZZZZZ" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("RESTORE_FAILED");
    expect((await hit("/api/setup/restore", { url: "http://127.0.0.1:1", code: code() })).status).toBe(400);
    expect(received).toBeNull();
    const good = await hit("/api/setup/restore", { url: base, code: code() });
    expect(good.status).toBe(200);
    await vi.waitFor(() => expect(received).not.toBeNull(), { timeout: 3000 });
    await wiz.close();
    blank.db.close(); // l'application ferme la base, puis installe le fichier
    installBackup(wizDb, received!);
    const restored = createContext({ dbPath: wizDb });
    expect(restored.db.get<{ n: number; t: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(total),0) AS t FROM sales_order WHERE status = 'paid'")).toEqual(sold);
    expect((await new CloudService(restored, wizDb).syncNow())?.error).toBeUndefined();
    restored.db.close();

    // un serveur sans sauvegarde ou un mauvais code : message clair, base inchangée
    await expect(restoreFromCloud(base, "ZZZZZZZZ", join(dir, "autre", "x.sqlite"))).rejects.toThrow();
    expect(existsSync(join(dir, "autre", "x.sqlite"))).toBe(false);
  }, 60_000);

  it("le vrai programme : caisse vierge → « Restaurer » → la base est remplacée et le serveur redémarre sans intervention", async () => {
    // une sauvegarde existe déjà en ligne (test précédent) ; ici une caisse vierge, lancée comme le fait le programme Windows
    const port = await freePort();
    const db = join(dir, "vrai", "caisse.sqlite");
    const tsx = join(__dirname, "../node_modules/.bin/tsx");
    const child = spawn(tsx, [join(__dirname, "main.ts"), "--port", String(port), "--db", db, "--mode", "desktop", "--token", "tok", "--lan", "0", "--cloud", "0", "--web", join(dir, "rien")], { stdio: ["ignore", "pipe", "pipe"], cwd: __dirname });
    let log = "";
    child.stdout!.on("data", (d) => (log += String(d)));
    child.stderr!.on("data", (d) => (log += String(d)));
    const get = async (path: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "x-launch-token": "tok", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, json: (await r.json()) as Record<string, any> };
    };
    try {
      await vi.waitFor(async () => expect((await get("/api/setup")).json.needed).toBe(true), { timeout: 20_000, interval: 300 });
      // connexion obligatoire d'abord (le serveur Laravel réel donne la configuration et signale la sauvegarde), puis restauration
      expect((await get("/api/setup/restore", {})).status).toBe(409);
      const conn = await get("/api/setup/connect", { url: base, code: code() });
      expect(conn.status).toBe(200);
      expect(conn.json).toMatchObject({ connected: true, hasBackup: true });
      expect((await get("/api/setup/restore", {})).status).toBe(200);
      // le serveur redémarre tout seul : mêmes adresse et jeton, base remplie
      await vi.waitFor(async () => expect((await get("/api/setup")).json.needed).toBe(false), { timeout: 30_000, interval: 400 });
      const ops = (await get("/api/operators")).json.operators as { name: string }[];
      expect(ops.map((o) => o.name)).toEqual(expect.arrayContaining(["Awa", "Fatou"]));
      expect(log).toContain("Base restaurée");
    } finally {
      child.kill();
    }
  }, 90_000);

  it("copie en ligne chiffrée : le serveur ne peut pas la lire ; la restauration exige la clé de récupération", async () => {
    await new Promise((r) => setTimeout(r, 1100)); // le « plus récent » se juge à la seconde
    const dbA = join(dir, "chiffre", "a.sqlite");
    const a = createContext({ dbPath: dbA });
    seedDemo(a, { menu: "test" });
    const cloud = new CloudService(a, dbA);
    const app = await buildServer(a, { mode: "desktop", launchToken: "t", allowedHosts: ["127.0.0.1:4780"], cloud });
    const call = async (url: string, body?: unknown) => {
      const r = await app.inject({ method: body === undefined ? "GET" : "POST", url, headers: { host: "127.0.0.1:4780", "x-launch-token": "t", "x-session": mgr }, ...(body !== undefined ? { payload: body as object } : {}) });
      return { status: r.statusCode, json: r.json() as Record<string, any> };
    };
    const mgr = (await app.inject({ method: "POST", url: "/api/login", headers: { host: "127.0.0.1:4780", "x-launch-token": "t" }, payload: { userId: "u-fatou", pin: "1234" } })).json().token as string;
    const paired = await call("/api/cloud/pair", { url: base, code: code() });
    expect(paired.status).toBe(200);
    const key = paired.json.recoveryKey as string;
    expect(key).toMatch(/^([A-Z2-9]{5}-){5}[A-Z2-9]{5}$/);
    expect((await call("/api/cloud/recovery-key")).json.key).toBe(key);
    expect((await call("/api/cloud/status")).json.encrypted).toBe(true);
    expect((await cloud.backup()).cloud).toBe("ok");
    await app.close();
    a.db.close();

    // l'assistant du premier lancement : sans clé → demandée ; mauvaise clé → refusée ; bonne clé → restaurée
    const wizDb = join(dir, "chiffre", "b.sqlite");
    const blank = createContext({ dbPath: wizDb });
    let received: FetchedBackup | null = null;
    const wiz = await buildServer(blank, { mode: "desktop", launchToken: "t", allowedHosts: ["127.0.0.1:4780"], setup: { restore: async (f) => void (received = f) } });
    const hit = async (body: unknown) => {
      const r = await wiz.inject({ method: "POST", url: "/api/setup/restore", headers: { host: "127.0.0.1:4780", "x-launch-token": "t" }, payload: body as object });
      return { status: r.statusCode, json: r.json() as Record<string, any> };
    };
    const noKey = await hit({ url: base, code: code() });
    expect(noKey.status).toBe(400);
    expect(noKey.json.error.code).toBe("KEY_REQUIRED");
    const wrong = await hit({ url: base, code: code(), key: "AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF" });
    expect(wrong.json.error.code).toBe("WRONG_KEY");
    expect(received).toBeNull();
    expect((await hit({ url: base, code: code(), key: key.toLowerCase().replace(/-/g, " ") })).status).toBe(200);
    await vi.waitFor(() => expect(received).not.toBeNull(), { timeout: 3000 });
    await wiz.close();
    blank.db.close();
    installBackup(wizDb, received!);
    const back = createContext({ dbPath: wizDb });
    expect(back.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM app_user")!.n).toBeGreaterThan(2);
    back.db.close();
  }, 60_000);
});

import { friendlyNetworkError } from "./cloud.js";
describe("messages d'erreur réseau", () => {
  it("explique « fetch failed » et signale qu'une adresse locale est inutilisable depuis un téléphone", () => {
    const m = friendlyNetworkError("http://127.0.0.1:8088", "fetch failed")!;
    expect(m).toContain("http://127.0.0.1:8088");
    expect(m).toContain("ne marche que sur ce PC");
    expect(friendlyNetworkError("https://api.exemple.com", "fetch failed")).not.toContain("ce PC");
    expect(friendlyNetworkError("https://x", "le serveur a répondu 500")).toBe("le serveur a répondu 500");
    expect(friendlyNetworkError("https://x", null)).toBeNull();
  });
});
