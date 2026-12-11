import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeWorld, stockUp, type World } from "@fastfood/db/src/testing/kit.js";
import { findPhp } from "../../../scripts/php-find.mjs";
import { DeviceAuthError, HlcClock, HttpTransport, pairDevice, SyncEngine, type SyncTransport } from "./index.js";

/**
 * Test de contrat : le vrai moteur de synchronisation TypeScript parle au vrai serveur Laravel
 * (serveur web intégré de PHP, base temporaire, installation réelle via « php artisan fastfood:install »).
 * Nécessite « composer install » dans apps/server-laravel (sinon le test est ignoré).
 */
/** Laragon : FF_TEST_MYSQL_USER=root et mot de passe vide (PowerShell supprime une variable mise à "" : on la laisse absente). */
const mysqlUser = () => process.env.FF_TEST_MYSQL_USER ?? "ff";
const mysqlPass = () => process.env.FF_TEST_MYSQL_PASS ?? (process.env.FF_TEST_MYSQL_USER !== undefined ? "" : "ffpass");
const SERVER_DIR = resolve(__dirname, "../../../apps/server-laravel");
const hasVendor = existsSync(join(SERVER_DIR, "vendor/autoload.php"));
const found = findPhp();
const hasPhp = found !== null && hasVendor;
const PHP = found?.path ?? "php";

function base32(buf: Buffer): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const b of buf) bits += b.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((c) => A[parseInt(c.padEnd(5, "0"), 2)]).join("");
}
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
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}
void base32;

async function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
}

describe.skipIf(!hasPhp)("contrat TypeScript ↔ serveur PHP", () => {
  let dir: string;
  let proc: ChildProcess;
  let base: string;
  let adminToken: string;
  let mysqlDbName: string | null = null;
  let serverEnv: Record<string, string | undefined> = {};

  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ff-laravel-"));
    // FF_TEST_DRIVER=mysql : même test contre MariaDB/MySQL (base créée à la volée sur 127.0.0.1, utilisateur ff/ffpass).
    const mysql = process.env.FF_TEST_DRIVER === "mysql";
    const dbUser = mysqlUser();
    const dbPass = mysqlPass();
    const dbName = `ff_c_${Math.random().toString(36).slice(2, 10)}`;
    let dbEnv: Record<string, string>;
    if (mysql) {
      mysqlDbName = dbName;
      const mk = spawnSync(PHP, ["-r", `(new PDO('mysql:host=127.0.0.1;port=3306','${dbUser}','${dbPass}'))->exec('CREATE DATABASE ${dbName} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');`], { encoding: "utf8" });
      if (mk.status !== 0) throw new Error(`création de la base MySQL impossible : ${mk.stderr}`);
      dbEnv = { DB_CONNECTION: "mysql", DB_HOST: "127.0.0.1", DB_PORT: "3306", DB_DATABASE: dbName, DB_USERNAME: dbUser, DB_PASSWORD: dbPass };
    } else {
      const file = join(dir, "app.sqlite");
      writeFileSync(file, "");
      dbEnv = { DB_CONNECTION: "sqlite", DB_DATABASE: file };
    }
    // Les variables d'environnement l'emportent sur le fichier .env éventuel du dossier : l'essai ne touche pas à votre configuration.
    serverEnv = {
      ...process.env,
      ...dbEnv,
      APP_ENV: "production",
      APP_DEBUG: "false",
      APP_KEY: `base64:${randomBytes(32).toString("base64")}`,
      CACHE_STORE: "database",
      SESSION_DRIVER: "array",
      QUEUE_CONNECTION: "sync",
      LOG_CHANNEL: "stderr",
      LOG_LEVEL: "critical",
      HASH_DRIVER: "argon2id",
      CORS_ORIGINS: "",
      TRUSTED_PROXIES: "",
    };
    const install = spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:install", "--admin-user=patron", "--admin-pass=Cheval-agrafe-batterie-42", "--no-interaction"], { encoding: "utf8", env: serverEnv, cwd: SERVER_DIR });
    if (install.status !== 0) throw new Error(`installation Laravel échouée : ${install.stderr}${install.stdout}`);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    proc = spawn(PHP, ["-S", `127.0.0.1:${port}`, "-t", join(SERVER_DIR, "public")], { stdio: "ignore", env: serverEnv, cwd: SERVER_DIR });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/health")).ok) break;
      } catch {
        /* serveur pas encore prêt */
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    // L'administrateur se connecte (2FA facultative), l'active, puis se reconnecte avec le code.
    const first = await api("POST", "/auth/login", { username: "patron", password: "Cheval-agrafe-batterie-42" });
    expect(first.status).toBe(200);
    const setupHeaders = { Authorization: `Bearer ${first.json.accessToken}` };
    const setup = await api("POST", "/auth/totp/setup", {}, setupHeaders);
    const step = Math.floor(Date.now() / 30_000);
    expect((await api("POST", "/auth/totp/confirm", { code: totp(setup.json.secret, step) }, setupHeaders)).status).toBe(200);
    const login = await api("POST", "/auth/login", { username: "patron", password: "Cheval-agrafe-batterie-42", totp: totp(setup.json.secret, step + 1) });
    expect(login.status).toBe(200);
    adminToken = login.json.accessToken;
  }, 60_000);

  afterAll(() => {
    proc?.kill();
    if (mysqlDbName) {
      spawnSync(PHP, ["-r", `(new PDO('mysql:host=127.0.0.1;port=3306','${mysqlUser()}','${mysqlPass()}'))->exec('DROP DATABASE IF EXISTS ${mysqlDbName}');`]);
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function pairedPoste(id: string, name: string, seed: boolean) {
    const code = (await api("POST", "/admin/devices/pairing-code", { kind: "pos" }, { Authorization: `Bearer ${adminToken}` })).json.code as string;
    const dev = await pairDevice(base, code, name);
    const time = { ms: Date.parse("2026-03-10T08:00:00Z") };
    const clock = new HlcClock(id, () => time.ms);
    const w: World = makeWorld({ deviceId: id, time, hlc: () => clock.tick(), seedCatalog: seed, seedStock: seed });
    const online = { value: true };
    const http = new HttpTransport({ baseUrl: base, deviceId: dev.deviceId, deviceKey: dev.deviceKey });
    const transport: SyncTransport = {
      push: async (r) => (online.value ? http.push(r) : Promise.reject(new Error("hors ligne"))),
      pull: async (r) => (online.value ? http.pull(r) : Promise.reject(new Error("hors ligne"))),
    };
    const engine = new SyncEngine({
      deviceId: dev.deviceId,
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
    return { w, engine, online, time, dev };
  }

  const settle = async (ps: Awaited<ReturnType<typeof pairedPoste>>[]) => {
    for (let r = 0; r < 20; r++) {
      for (const p of ps) {
        p.time.ms += 30_000;
        await p.engine.sync();
      }
      if (ps.every((p) => p.engine.status().pending === 0)) {
        for (const p of ps) await p.engine.sync();
        return;
      }
    }
    throw new Error("ne converge pas");
  };

  it("deux postes hors ligne puis resynchronisés via le serveur PHP : stock et catalogue identiques, aucun doublon", async () => {
    const A = await pairedPoste("A", "Caisse A", true);
    const B = await pairedPoste("B", "Caisse B", false);
    stockUp(A.w);
    await settle([A, B]);
    expect(B.w.catalog.load().items.length).toBeGreaterThan(5);
    expect(B.w.stock.onHandAt("bread")).toBe(100);

    A.online.value = false;
    B.online.value = false;
    const sA = A.w.openSession();
    const sB = B.w.openSession();
    const ctx = (p: typeof A, s: string) => ({ sessionId: s, actorId: `${p.w.deviceId}-cashier`, channel: "counter" as const, serviceType: "takeaway" as const, businessDay: "2026-03-10" });
    A.w.pos.sell([{ itemId: "burger", qty: 10 }], ctx(A, sA), [{ method: "cash", amount: 17000, tendered: 17000 }]);
    B.w.pos.sell([{ itemId: "burger", qty: 7 }], ctx(B, sB), [{ method: "cash", amount: 11900, tendered: 11900 }]);
    B.w.pos.sell([{ itemId: "coca", qty: 5 }], ctx(B, sB), [{ method: "mobile_money", amount: 3000, provider: "wave", reference: "BW1" }]);
    A.w.stock.waste({ itemId: "bread", qty: 3, reason: "expired", actorId: "A-cashier" });
    const burger = A.w.catalog.load().items.find((i) => i.id === "burger")!;
    A.time.ms += 1000;
    A.w.catalog.saveItem({ ...burger, price: 1800 }, "u-mgr");
    B.time.ms += 60_000;
    B.w.catalog.saveItem({ ...burger, price: 1900 }, "u-mgr");

    A.online.value = true;
    B.online.value = true;
    await settle([A, B]);

    expect(A.w.stock.snapshot()).toEqual(B.w.stock.snapshot());
    expect(A.w.stock.snapshot().qty).toMatchObject({ bread: 100 - 17 - 3, patty: 10000 - 17 * 143, "cola-can": 48 - 5 });
    for (const p of [A, B]) expect(p.w.catalog.load().items.find((i) => i.id === "burger")!.price).toBe(1900);
    expect(A.engine.status()).toMatchObject({ pending: 0, dead: 0 });
    expect(B.engine.status()).toMatchObject({ pending: 0, dead: 0 });

    // Le serveur a exactement les opérations des deux postes, sans doublon.
    const overview = await api("GET", "/admin/sync", undefined, { Authorization: `Bearer ${adminToken}` });
    expect(overview.status).toBe(200);
    const localOps = (w: World) => w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")!.n;
    expect(overview.json.total).toBe(localOps(A.w) + localOps(B.w));
  }, 90_000);

  it("un poste révoqué est refusé, ses opérations restent en attente (rien n'est perdu)", async () => {
    const C = await pairedPoste("C", "Caisse C", true);
    expect((await C.engine.sync()).error).toBeUndefined();
    const devices = await api("GET", "/admin/devices", undefined, { Authorization: `Bearer ${adminToken}` });
    const mine = (devices.json.devices as { id: string; name: string }[]).find((d) => d.name === "Caisse C")!;
    expect((await api("POST", `/admin/devices/${mine.id}/revoke`, {}, { Authorization: `Bearer ${adminToken}` })).status).toBe(200);
    stockUp(C.w);
    C.time.ms += 60_000;
    const r = await C.engine.sync();
    expect(r.error).toMatch(/DEVICE_AUTH/);
    expect(C.engine.status().pending).toBeGreaterThan(0);
    expect(C.engine.status().lastError).toMatch(/DEVICE_AUTH/);
  }, 60_000);

  it("l'appairage refuse un faux code, et une mauvaise clé est refusée", async () => {
    await expect(pairDevice(base, "AAAAAAAA", "Pirate")).rejects.toBeInstanceOf(DeviceAuthError);
    const bad = new HttpTransport({ baseUrl: base, deviceId: "0".repeat(32), deviceKey: "faux" });
    await expect(bad.pull({ deviceId: "x", cursor: 0, limit: 10 })).rejects.toBeInstanceOf(DeviceAuthError);
    // un poste RÉEL avec une clé fausse est refusé aussi
    const code = (await api("POST", "/admin/devices/pairing-code", { kind: "pos" }, { Authorization: `Bearer ${adminToken}` })).json.code as string;
    const real = await pairDevice(base, code, "Caisse D");
    const wrongKey = new HttpTransport({ baseUrl: base, deviceId: real.deviceId, deviceKey: real.deviceKey.slice(0, -1) + (real.deviceKey.endsWith("A") ? "B" : "A") });
    await expect(wrongKey.push({ deviceId: "x", ops: [] })).rejects.toBeInstanceOf(DeviceAuthError);
    await expect(new HttpTransport({ baseUrl: base, deviceId: real.deviceId, deviceKey: real.deviceKey }).push({ deviceId: "x", ops: [] })).resolves.toMatchObject({ results: [] });
  });

  it("serveur injoignable : erreur transitoire, les opérations restent en attente", async () => {
    const dead = new HttpTransport({ baseUrl: "http://127.0.0.1:1", deviceId: "0".repeat(32), deviceKey: "x", timeoutMs: 1000 });
    await expect(dead.push({ deviceId: "x", ops: [] })).rejects.toThrow(/TRANSIENT/);
  });
});
