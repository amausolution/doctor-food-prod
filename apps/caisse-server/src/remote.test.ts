import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findPhp } from "../../../scripts/php-find.mjs";
import { CloudService } from "./cloud.js";
import { createContext } from "./context.js";
import { seedDemo } from "./seed.js";
import { buildServer } from "./server.js";

/** Suivi à distance pour de vrai : la caisse publie, le gérant se connecte au vrai serveur Laravel (mot de passe + 2FA) et lit. */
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
function base32Decode(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s) bits += A.indexOf(ch).toString(2).padStart(5, "0");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}
function totp(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const o = h[19]! & 0x0f;
  return String((((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!) % 1_000_000).padStart(6, "0");
}

describe.skipIf(!hasPhp)("suivi à distance (serveur Laravel réel)", () => {
  let dir: string;
  let proc: ChildProcess;
  let base: string;
  let env: Record<string, string | undefined>;
  let manager: string; // jeton d'accès du gérant

  const http = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  const code = () => spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:pairing-code", "pos"], { encoding: "utf8", env, cwd: SERVER_DIR }).stdout.trim().split("\n")[0]!.trim();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ff-remote-"));
    const file = join(dir, "app.sqlite");
    writeFileSync(file, "");
    env = { ...process.env, DB_CONNECTION: "sqlite", DB_DATABASE: file, APP_ENV: "production", APP_DEBUG: "false", APP_KEY: `base64:${randomBytes(32).toString("base64")}`, CACHE_STORE: "database", SESSION_DRIVER: "array", QUEUE_CONNECTION: "sync", LOG_CHANNEL: "stderr", LOG_LEVEL: "critical", HASH_DRIVER: "argon2id", CORS_ORIGINS: "", TRUSTED_PROXIES: "" };
    const install = spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:install", "--admin-user=patron", "--admin-pass=Cheval-agrafe-batterie-42", "--no-interaction"], { encoding: "utf8", env, cwd: SERVER_DIR });
    if (install.status !== 0) throw new Error(`installation Laravel échouée : ${install.stderr}${install.stdout}`);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    proc = spawn(PHP, ["-S", `127.0.0.1:${port}`, "-t", join(SERVER_DIR, "public")], { stdio: "ignore", env: { ...env, PHP_CLI_SERVER_WORKERS: "4" }, cwd: SERVER_DIR });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/health")).ok) break;
      } catch {
        /* pas prêt */
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    // le gérant active sa 2FA puis se connecte (comme dans la PWA)
    const first = await http("POST", "/auth/login", { username: "patron", password: "Cheval-agrafe-batterie-42" });
    expect(first.status).toBe(200);
    const setup = await http("POST", "/auth/totp/setup", {}, first.json.accessToken);
    const step = Math.floor(Date.now() / 30_000);
    expect((await http("POST", "/auth/totp/confirm", { code: totp(setup.json.secret, step) }, first.json.accessToken)).status).toBe(200);
    const login = await http("POST", "/auth/login", { username: "patron", password: "Cheval-agrafe-batterie-42", totp: totp(setup.json.secret, step + 1) });
    expect(login.status).toBe(200);
    manager = login.json.accessToken;
  }, 60_000);
  afterAll(() => {
    proc?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("la caisse publie ; le gérant lit le direct, les tickets, les sessions, le stock… et ne reçoit que ce qui a changé", async () => {
    const ctx = createContext({ dbPath: join(dir, "caisse.sqlite") });
    seedDemo(ctx, { menu: "test" });
    const cloud = new CloudService(ctx, join(dir, "caisse.sqlite"));
    const app = await buildServer(ctx, { mode: "desktop", launchToken: "t", allowedHosts: ["127.0.0.1:4780"], cloud });
    const call = async (method: "GET" | "POST", url: string, body?: unknown, session?: string, extra: Record<string, string> = {}) => {
      const r = await app.inject({ method, url, headers: { host: "127.0.0.1:4780", "x-launch-token": "t", ...(session ? { "x-session": session } : {}), ...extra }, ...(body !== undefined ? { payload: body as object } : {}) });
      return { status: r.statusCode, json: r.json() as Record<string, any> };
    };
    // pas relié : rien n'est publié
    expect(await cloud.publishNow()).toBeNull();
    expect(cloud.status().remote.active).toBe(false);
    await cloud.pair(base, code());
    expect(cloud.status().remote.active).toBe(true);

    const awa = (await call("POST", "/api/login", { userId: "u-awa", pin: "1111" })).json.token as string;
    await call("POST", "/api/session/open", { openingFloat: 20000 }, awa);
    await call("POST", "/api/orders/sell", { cart: [{ itemId: "burger", qty: 2 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 3400, tendered: 5000 }] }, awa);
    await call("POST", "/api/orders/sell", { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "mobile_money", amount: 1700, provider: "wave" }] }, awa);

    const first = await cloud.publishNow(true);
    expect(first?.errors).toEqual([]);
    expect(first!.sent).toBeGreaterThan(8);
    expect(cloud.status().remote).toMatchObject({ active: true, lastError: null });

    // le gérant, de n'importe où : même données que sur place
    const live = (await http("GET", "/remote/s/live", undefined, manager)).json.data;
    expect(live).toMatchObject({ open: true, operator: "Awa", kpis: { total: 5100, paidTickets: 2 } });
    expect(live.cash.expected).toBe(20000 + 3400);
    const tickets = (await http("GET", "/remote/s/tickets", undefined, manager)).json.data.tickets as { id: string; number: string; total: number }[];
    expect(tickets.map((t) => t.total).sort()).toEqual([1700, 3400]);
    const detail = (await http("GET", `/remote/s/ticket:${tickets[0]!.id}`, undefined, manager)).json.data;
    expect(detail.lines.join("\n")).toMatch(/TOTAL|Total/);
    const sessions = (await http("GET", "/remote/s/sessions", undefined, manager)).json.data.sessions as { id: string; total: number }[];
    expect(sessions[0]).toMatchObject({ total: 5100, state: "open" });
    expect((await http("GET", `/remote/s/session:${sessions[0]!.id}`, undefined, manager)).json.data.tickets).toHaveLength(2);
    expect((await http("GET", "/remote/s/stock", undefined, manager)).json.data.items.length).toBeGreaterThan(3);
    expect((await http("GET", "/remote/s/movements", undefined, manager)).json.data.movements.some((m: { kind: string }) => m.kind === "sale")).toBe(true);
    expect((await http("GET", "/remote/s/summary", undefined, manager)).json.data.summary.tickets).toBe(2);
    const status = (await http("GET", "/remote/status", undefined, manager)).json;
    expect(status.lastPublishAt).toBeTruthy();

    // rien n'a changé : on n'envoie presque rien (le direct porte l'heure, c'est le signal de vie)
    const idle = await cloud.publishNow(true);
    expect(idle!.sent).toBeLessThanOrEqual(2);
    // une vente de plus : le « direct » la montre au tour léger (4 s), le reste au tour complet
    await call("POST", "/api/orders/sell", { cart: [{ itemId: "burger", qty: 1 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 1700, tendered: 1700 }] }, awa);
    const light = await cloud.publishNow(false);
    expect(light!.sent).toBeLessThanOrEqual(4); // direct + état + cuisine
    expect((await http("GET", "/remote/s/live", undefined, manager)).json.data.kpis.total).toBe(6800);
    expect((await http("GET", "/remote/s/tickets", undefined, manager)).json.data.tickets).toHaveLength(2); // pas encore
    await cloud.publishNow(true);
    expect((await http("GET", "/remote/s/tickets", undefined, manager)).json.data.tickets).toHaveLength(3);
    // la caisse ferme : le Z est créé tout de suite, plus rien à valider côté gérant
    await call("POST", "/api/session/close", { countedCash: 25100 }, awa);
    await cloud.publishNow(true);
    expect((await http("GET", "/remote/s/live", undefined, manager)).json.data.open).toBe(false);
    expect((await http("GET", "/remote/s/closings", undefined, manager)).json.data.pending).toHaveLength(0);

    // sécurité : le secret interne n'ouvre rien depuis l'extérieur ; sans connexion, pas de lecture
    expect((await call("GET", "/api/manager/live", undefined, undefined, { "x-internal": "deviné" })).status).toBeGreaterThanOrEqual(401);
    expect((await call("GET", "/api/manager/live")).status).toBeGreaterThanOrEqual(401);
    const anon = await http("GET", "/remote/s/live");
    expect(anon.json, JSON.stringify(anon.json)).toMatchObject({}); expect(anon.status).toBe(401);
    await app.close();
    ctx.db.close();
  }, 60_000);
});
