import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import type { FastifyInstance } from "fastify";
import { createContext } from "../../caisse-server/src/context.js";
import { CloudService } from "../../caisse-server/src/cloud.js";
import { buildServer } from "../../caisse-server/src/server.js";

/** Premier lancement d'une caisse neuve : accueil → connexion au serveur → équipe reprise → synchronisation avec progression → connexion par PIN. Le serveur en ligne est simulé. */
const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = "onb-token";
const PORT = 4797;
const SHOTS = process.env.ONB_SHOTS;
let browser: Browser | null = null;
let fake: Server;
let app: FastifyInstance;
let fakeUrl = "";

const PIN_HASH = "pbkdf2$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000";
const USERS = [
  { id: "srv-awa", name: "Awa", role: "cashier", pinHash: PIN_HASH, access: ["desktop"], active: true, updatedAt: "2030-01-01T00:00:00.000Z" },
  { id: "srv-mous", name: "Moussa", role: "cashier", pinHash: PIN_HASH, access: ["desktop"], active: true, updatedAt: "2030-01-01T00:00:00.000Z" },
  { id: "srv-ibra", name: "Ibrahima", role: "kitchen", pinHash: PIN_HASH, access: ["pwa"], active: true, updatedAt: "2030-01-01T00:00:00.000Z" },
];

beforeAll(async () => {
  if (!existsSync(join(here, "../dist/index.html"))) throw new Error("Interface non compilée : lancez d'abord `pnpm --filter @fastfood/web build`");
  fake = createServer((req, res) => {
    const url = req.url ?? "";
    const send = (code: number, body: unknown, delay = 0) => setTimeout(() => (res.writeHead(code, { "content-type": "application/json" }), res.end(JSON.stringify(body))), delay);
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      if (url.endsWith("/devices/pair")) return send(201, { deviceId: "a".repeat(32), deviceKey: "k".repeat(40), kind: "pos" });
      if (url.endsWith("/sync/config")) return send(200, { hasBackup: false, configUpdatedAt: "2030-01-01T00:00:00.000Z", users: USERS, config: { settings: { establishment: { name: "Dr. Food", phone: "773864162", address: "Dieupeul" } } } });
      if (url.endsWith("/sync/push")) return send(200, { serverTime: Date.now(), results: (JSON.parse(raw || '{"ops":[]}') as { ops: { idempotencyKey: string }[] }).ops.map((o) => ({ idempotencyKey: o.idempotencyKey, status: "accepted" })) });
      if (url.includes("/sync/pull")) {
        const cursor = Number(new URL(url, "http://x").searchParams.get("cursor") ?? 0);
        const next = Math.min(cursor + 200, 600);
        return send(200, { serverTime: Date.now(), ops: [], nextCursor: next, hasMore: next < 600, latestSeq: 600 }, 900); // lent : la barre est visible
      }
      send(200, {});
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  const ctx = createContext({ dbPath: ":memory:" });
  const cloud = new CloudService(ctx, ":memory:");
  app = await buildServer(ctx, { mode: "desktop", launchToken: TOKEN, webDir: join(here, "../dist"), allowedHosts: [`127.0.0.1:${PORT}`], setup: { restore: async () => undefined, requireConnection: true }, cloud });
  await app.listen({ host: "127.0.0.1", port: PORT });
  const candidates: Parameters<typeof chromium.launch>[0][] = [...(process.env.PW_CHROMIUM ? [{ executablePath: process.env.PW_CHROMIUM }] : []), {}, { channel: "chrome" }, { channel: "msedge" }, { executablePath: "/opt/pw-browsers/chromium" }];
  for (const c of candidates) {
    try {
      browser = await chromium.launch({ ...c, args: ["--no-sandbox"] });
      break;
    } catch {
      /* essai suivant */
    }
  }
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await app?.close();
  fake?.close();
});

describe("installation d'une caisse neuve", () => {
  it("accueil → connexion → équipe reprise du serveur (aucun gérant exigé) → progression → écran de connexion avec les caissiers", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
    const shot = async (n: string) => void (SHOTS && (await page.screenshot({ path: join(SHOTS, `${n}.png`) })));
    await page.goto(`http://127.0.0.1:${PORT}/?t=${TOKEN}`);
    await page.getByTestId("setup-welcome").waitFor();
    await shot("onb-1-accueil");
    await page.getByRole("button", { name: "Commencer" }).click();
    await page.getByLabel("Adresse du serveur").fill(fakeUrl);
    await page.getByLabel("Code d'appairage").fill("ABCD2345");
    await shot("onb-2-connexion");
    await page.getByRole("button", { name: "Se connecter" }).click();
    // les informations du restaurant et l'équipe sont reprises ; pas de formulaire « gérant »
    await page.getByRole("button", { name: /Nouvelle installation/ }).or(page.getByLabel("Nom du restaurant")).first().waitFor();
    if (await page.getByRole("button", { name: /Nouvelle installation/ }).isVisible().catch(() => false)) await page.getByRole("button", { name: /Nouvelle installation/ }).click();
    await page.getByTestId("server-team").waitFor();
    expect(await page.getByLabel("Nom du restaurant").inputValue()).toBe("Dr. Food");
    expect(await page.getByLabel("Adresse du restaurant").inputValue()).toBe("Dieupeul");
    expect(await page.getByTestId("server-team").innerText()).toContain("Awa");
    expect(await page.getByLabel("Nom du gérant").count()).toBe(0);
    await page.getByText(/Aucun manager n'a accès/).waitFor(); // l'avertissement s'affiche, sans bloquer
    await shot("onb-3-equipe");
    await page.getByRole("button", { name: "Créer et commencer" }).click();
    // la barre de progression monte, puis l'écran de connexion propose les caissiers
    const bar = page.getByRole("progressbar");
    await bar.waitFor();
    await shot("onb-4-synchro");
    const seen = new Set<number>();
    for (let i = 0; i < 60 && !seen.has(100); i++) {
      seen.add(Number(await bar.getAttribute("aria-valuenow").catch(() => "100")));
      await page.waitForTimeout(250);
    }
    expect([...seen].some((v) => v > 0 && v < 100)).toBe(true); // une vraie progression, pas un saut
    await page.getByRole("button", { name: /Awa/ }).waitFor({ timeout: 20_000 });
    expect(await page.getByRole("button", { name: /Moussa/ }).count()).toBe(1);
    expect(await page.getByRole("button", { name: /Ibrahima/ }).count()).toBe(0); // cuisine : PWA seulement
    await shot("onb-5-connexion");
  }, 60_000);
});
