import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import type { FastifyInstance } from "fastify";
import { createContext } from "../../caisse-server/src/context.js";
import { seedDemo } from "../../caisse-server/src/seed.js";
import { buildServer } from "../../caisse-server/src/server.js";

/** Mises à jour du poste Windows : le programme (Tauri) est simulé par un faux canal « invoke » ; on vérifie ce que voit le gérant. */
const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = "upd-token";
const PORT = 4798;
const BASE = `http://127.0.0.1:${PORT}`;
let browser: Browser | null = null;
let app: FastifyInstance;

beforeAll(async () => {
  if (!existsSync(join(here, "../dist/index.html"))) throw new Error("Interface non compilée : lancez d'abord `pnpm --filter @fastfood/web build`");
  const ctx = createContext({ dbPath: ":memory:" });
  seedDemo(ctx, { menu: "test" });
  app = await buildServer(ctx, { mode: "desktop", launchToken: TOKEN, webDir: join(here, "../dist"), allowedHosts: [`127.0.0.1:${PORT}`] });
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
});

const FAKE_IPC = `
  window.__calls = [];
  let dl = 0;
  window.__TAURI_INTERNALS__ = { invoke: async (cmd) => {
    window.__calls.push(cmd);
    if (cmd === "app_version") return "0.1.0";
    if (cmd === "check_update") return { version: "0.2.0", notes: "Nouvel assistant d'installation\\nSynchronisation avec progression" };
    if (cmd === "update_progress") { dl = Math.min(100, dl + 50); return { phase: dl < 100 ? "downloading" : "installing", downloaded: dl, total: 100, error: null }; }
    if (cmd === "install_update") return new Promise(() => {});
    return null;
  } };`;

async function loginManager(page: import("playwright-core").Page) {
  await page.goto(`${BASE}/?t=${TOKEN}`);
  await page.getByRole("button", { name: /Fatou/ }).click();
  for (const d of "1234") await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: "Entrer" }).click();
}

describe("mises à jour du poste caisse", () => {
  it("le gérant voit la nouvelle version, peut la différer, la lancer, et la voir progresser ; rien ne s'affiche hors du programme", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    // dans le navigateur ordinaire (pas le programme Windows) : aucune proposition
    const plain = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
    await loginManager(plain);
    await plain.waitForTimeout(6_500); // plus long que le délai de première vérification
    expect(await plain.getByText("Qui êtes-vous ?").count()).toBe(0); // bien connecté
    expect(await plain.getByTestId("update-banner").count()).toBe(0);
    await plain.context().close();

    const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    await ctx.addInitScript(FAKE_IPC);
    const page = await ctx.newPage();
    await loginManager(page);
    const banner = page.getByTestId("update-banner");
    await banner.waitFor({ timeout: 15_000 });
    expect(await banner.innerText()).toContain("Nouvelle version 0.2.0 disponible");
    expect(await banner.innerText()).toContain("Synchronisation avec progression");
    // « Plus tard » masque le bandeau pour cette version
    await page.getByRole("button", { name: "Plus tard" }).click();
    await banner.waitFor({ state: "detached" });
    // menu de l'en-tête : version installée, puis installation avec barre de progression
    await page.locator("button[aria-haspopup=menu]").click();
    const card = page.getByTestId("updates-card");
    await page.getByRole("menuitem", { name: /Version et mises à jour/ }).click();
    await card.waitFor({ timeout: 8_000 });
    expect(await card.innerText()).toContain("0.1.0");
    await card.getByRole("button", { name: "Rechercher une mise à jour" }).click();
    await card.getByText("Nouvelle version 0.2.0 disponible").waitFor();
    await card.getByRole("button", { name: "Mettre à jour maintenant" }).click();
    await card.getByTestId("update-progress").waitFor();
    await card.getByText(/Installation…/).waitFor({ timeout: 10_000 });
    expect(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).toContain("install_update");
    await ctx.close();
  }, 90_000);

  it("le caissier peut lancer la mise à jour, même caisse ouverte", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const h = { host: `127.0.0.1:${PORT}`, "x-launch-token": TOKEN, "content-type": "application/json" };
    const awa = ((await (await fetch(`${BASE}/api/login`, { method: "POST", headers: h, body: JSON.stringify({ userId: "u-awa", pin: "1111" }) })).json()) as { token: string }).token;
    const open = await fetch(`${BASE}/api/session/open`, { method: "POST", headers: { ...h, "x-session": awa }, body: JSON.stringify({ openingFloat: 20000 }) });
    expect(open.status).toBe(200);
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    await ctx.addInitScript(FAKE_IPC);
    const page = await ctx.newPage();
    await page.goto(`${BASE}/?t=${TOKEN}`);
    await page.getByRole("button", { name: /Awa/ }).click();
    for (const d of "1111") await page.getByRole("button", { name: d, exact: true }).click();
    await page.getByRole("button", { name: "Entrer" }).click();
    const banner = page.getByTestId("update-banner");
    await banner.waitFor({ timeout: 15_000 });
    expect(await banner.innerText()).toContain("La caisse reste ouverte");
    await banner.getByRole("button", { name: "Mettre à jour maintenant" }).click();
    await banner.getByTestId("update-progress").waitFor();
    expect(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).toContain("install_update");
    await ctx.close();
  }, 60_000);
});
