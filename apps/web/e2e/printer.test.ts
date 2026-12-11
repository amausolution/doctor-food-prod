import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import type { FastifyInstance } from "fastify";
import { createContext } from "../../caisse-server/src/context.js";
import { seedDemo } from "../../caisse-server/src/seed.js";
import { buildServer } from "../../caisse-server/src/server.js";

/** Imprimante : le modèle de ticket choisi doit pouvoir être enregistré seul (sans toucher au reste) et être pris en compte. */
const here = dirname(fileURLToPath(import.meta.url));
const TOKEN = "prn-token";
const PORT = 4800;
const BASE = `http://127.0.0.1:${PORT}`;
let browser: Browser | null = null;
let app: FastifyInstance;
let ctx: ReturnType<typeof createContext>;

beforeAll(async () => {
  if (!existsSync(join(here, "../dist/index.html"))) throw new Error("Interface non compilée : lancez d'abord `pnpm --filter @fastfood/web build`");
  ctx = createContext({ dbPath: ":memory:" });
  seedDemo(ctx, { menu: "test" });
  app = await buildServer(ctx, { mode: "desktop", launchToken: TOKEN, webDir: join(here, "../dist"), allowedHosts: [`127.0.0.1:${PORT}`], listPrinters: async () => [{ name: "POS-80", default: true }] });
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

describe("modèle de ticket", () => {
  it("changer seulement le modèle active l'enregistrement et le modèle est appliqué", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
    await page.goto(`${BASE}/?t=${TOKEN}`);
    await page.getByRole("button", { name: /Fatou/ }).click();
    for (const d of "1234") await page.getByRole("button", { name: d, exact: true }).click();
    await page.getByRole("button", { name: "Entrer" }).click();
    await page.locator("button[aria-haspopup=menu]").click();
    await page.getByRole("menuitem", { name: /Imprimante et tiroir/ }).click();
    await page.getByLabel("Imprimante", { exact: true }).selectOption("POS-80");
    await page.getByRole("button", { name: "Enregistrer ces réglages" }).click();
    await page.getByText(/Réglages enregistrés/).waitFor({ timeout: 30_000 });
    // seul le modèle change : le bouton doit s'activer
    const save = page.getByRole("button", { name: "Enregistrer ces réglages" });
    expect(await save.isDisabled()).toBe(true);
    await page.getByLabel("Modèle de ticket").selectOption("frame");
    expect(await save.isDisabled()).toBe(false);
    await save.click();
    await page.getByText(/Réglages enregistrés/).waitFor({ timeout: 30_000 });
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("Enregistrer ces réglages") && (b as HTMLButtonElement).disabled), undefined, { timeout: 30_000 }); // rechargement terminé
    expect(await page.getByTestId("style-preview").getAttribute("data-style")).toBe("frame");
    await page.getByLabel("Modèle de ticket").selectOption("brand");
    await page.getByTestId("style-preview").locator("[data-testid=ticket-logo]").waitFor({ state: "attached", timeout: 30_000 });
    await page.getByLabel("Modèle de ticket").selectOption("call");
    await page.getByTestId("style-preview").locator("[data-weight=huge]").waitFor({ state: "attached", timeout: 30_000 });
    await page.getByLabel("Modèle de ticket").selectOption("frame");
    expect(ctx.settings.get().printer.style).toBe("frame");
    expect(ctx.settings.get().printer.name).toBe("POS-80");
  }, 60_000);
});
