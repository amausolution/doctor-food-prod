import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import type { FastifyInstance } from "fastify";
import { createContext, type AppContext, type Printer } from "../../caisse-server/src/context.js";
import { seedDemo } from "../../caisse-server/src/seed.js";
import { buildServer, isPrivateIp } from "../../caisse-server/src/server.js";

/**
 * Le poste caisse (mode « desktop ») et la PWA (mode « pwa ») sont deux applications distinctes qui partagent la même base,
 * comme en essai local (`pnpm demo:desktop` + `pnpm demo:pwa`). On les fait travailler ensemble.
 */
const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, "screenshots");
const DESKTOP = "http://127.0.0.1:4793";
const PWA = "http://127.0.0.1:4792";
const TOKEN = "pwa-token";

let ctx: AppContext;
let desktop: FastifyInstance;
let pwa: FastifyInstance;
let tablet: FastifyInstance;
let browser: Browser | null = null;
const printed: Uint8Array[] = [];
const printer: Printer = {
  async print(b) {
    printed.push(b);
  },
  async openDrawer() {},
  describe: () => "imprimante de test",
};

async function launch(): Promise<Browser | null> {
  const candidates: Parameters<typeof chromium.launch>[0][] = [...(process.env.PW_CHROMIUM ? [{ executablePath: process.env.PW_CHROMIUM }] : []), {}, { channel: "chrome" }, { channel: "msedge" }, { executablePath: "/opt/pw-browsers/chromium" }];
  for (const c of candidates) {
    try {
      return await chromium.launch({ ...c, args: ["--no-sandbox"] });
    } catch {
      /* essai suivant */
    }
  }
  return null;
}

beforeAll(async () => {
  if (!existsSync(join(here, "../dist/index.html"))) throw new Error("Interface non compilée : lancez d'abord `pnpm --filter @fastfood/web build`");
  mkdirSync(SHOTS, { recursive: true });
  ctx = createContext({ dbPath: ":memory:", printer });
  seedDemo(ctx, { menu: "test" });
  const webDir = join(here, "../dist");
  desktop = await buildServer(ctx, { mode: "desktop", launchToken: TOKEN, webDir, allowedHosts: ["127.0.0.1:4793"], lan: { port: 4794, token: TOKEN } });
  // tablette de cuisine sur le réseau local (ici : la boucle locale, qui est une adresse privée)
  tablet = await buildServer(ctx, { mode: "kitchen", launchToken: TOKEN, webDir, hostAllowed: (h) => isPrivateIp(h.replace(/:\d+$/, "")), clientAllowed: isPrivateIp });
  await tablet.listen({ host: "127.0.0.1", port: 4794 });
  pwa = await buildServer(ctx, { mode: "pwa", launchToken: TOKEN, webDir, allowedHosts: ["127.0.0.1:4792"] });
  await desktop.listen({ host: "127.0.0.1", port: 4793 });
  await pwa.listen({ host: "127.0.0.1", port: 4792 });
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
  await desktop.close();
  await pwa.close();
  await tablet.close();
  ctx.db.close();
});

const eventually = <T>(fn: () => Promise<T>, timeout = 20_000) => vi.waitFor(fn, { timeout, interval: 150 });
const containsText = (l: Locator, t: string) => eventually(async () => expect(await l.innerText()).toContain(t));
const hasText = (l: Locator, t: string) => eventually(async () => expect((await l.innerText()).trim()).toBe(t));
const visible = (l: Locator) => eventually(async () => expect(await l.first().isVisible(), String(l)).toBe(true));
const count = (l: Locator, n: number) => eventually(async () => expect(await l.count()).toBe(n));
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

const open = async (base: string): Promise<Page> => {
  if (!browser) throw new Error("Aucun navigateur disponible");
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
  await page.goto(`${base}/?t=${TOKEN}`);
  return page;
};
/** Saisie des espèces : comptage détaillé des billets (on bascule du mode « montant » au mode « billets » si besoin). */
async function bill(page: Page, denomination: number, count: number) {
  const field = page.getByLabel(`Nombre de ${denomination}`, { exact: true });
  if (!(await field.isVisible())) await page.getByRole("button", { name: "Compter les billets" }).click(); // attend que l'écran soit là
  await field.fill(String(count));
}

async function pin(scope: Page | Locator, code: string) {
  for (const d of code) await scope.getByRole("button", { name: d, exact: true }).click();
}
async function login(page: Page, who: string, code: string) {
  await page.getByRole("button", { name: new RegExp(who) }).click();
  await pin(page, code);
  await page.getByRole("button", { name: "Entrer" }).click();
}

describe("PWA gérant", () => {
  it("est une vraie PWA (manifeste, service worker) qui n'accepte que la gestion et la cuisine", async () => {
    const page = await open(PWA);
    await visible(page.getByRole("button", { name: /Fatou/ }));
    await count(page.getByRole("button", { name: /Awa/ }), 0); // les caissiers n'entrent pas dans la PWA
    await count(page.getByRole("button", { name: /Moussa/ }), 0);
    await shot(page, "30-pwa-connexion");

    const manifest = await page.evaluate(async () => {
      const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href ?? "";
      const r = await fetch(href);
      return { type: r.headers.get("content-type"), json: (await r.json()) as { name: string; display: string; icons: { sizes: string }[]; start_url: string } };
    });
    expect(manifest.type).toContain("manifest+json");
    expect(manifest.json).toMatchObject({ display: "standalone" });
    expect(manifest.json.start_url).toMatch(/^\/(\?t=[\w-]+)?$/); // le jeton est dans l'adresse de démarrage quand la page a été ouverte avec le lien complet
    expect(manifest.json.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));

    await login(page, "Fatou", "1234");
    await visible(page.getByRole("link", { name: "Gestion" }));
    await count(page.getByRole("link", { name: "Prise de commande" }), 0); // aucune caisse dans la PWA
    await count(page.getByRole("link", { name: "Fermer la caisse" }), 0);
    // le service worker s'installe : l'interface restera ouvrable hors ligne
    const sw = await page.evaluate(async () => {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 10_000))]);
      return reg ? { scope: new URL(reg.scope).pathname, active: Boolean(reg.active) } : null;
    });
    expect(sw).toEqual({ scope: "/", active: true });
    // la page de caisse n'existe pas ici : retour automatique vers la gestion
    await page.goto(`${PWA}/caisse`);
    await eventually(async () => expect(new URL(page.url()).pathname).toMatch(/^\/gestion/));
    await page.context().close();
  });

  it("le poste caisse vend ; le gérant voit les chiffres et le stock dans la PWA ; la cuisine reçoit la commande", async () => {
    const till = await open(DESKTOP);
    await visible(till.getByRole("button", { name: /Awa/ }));
    await count(till.getByRole("button", { name: /Ibrahima/ }), 0); // la cuisine n'entre pas sur le poste caisse
    await login(till, "Awa", "1111");
    await bill(till, 10000, 2);
    await till.getByRole("button", { name: "Ouvrir la caisse" }).click();
    await till.getByRole("button", { name: /^Burgers/ }).click();
    await till.getByTestId("item-burger").click();
    await till.getByRole("button", { name: "Ajouter à la commande" }).click();
    await till.getByRole("button", { name: /^Encaisser \d/ }).click();
    await till.getByRole("button", { name: "Compte juste" }).click();
    await till.getByRole("button", { name: "Valider le paiement" }).click();
    await visible(till.getByTestId("receipt"));

    // gérant, dans la PWA
    const mgr = await open(PWA);
    await login(mgr, "Fatou", "1234");
    await mgr.getByRole("link", { name: "Gestion" }).click();
    await hasText(mgr.getByTestId("kpi-Chiffre d'affaires"), "1 700 F");
    await hasText(mgr.getByTestId("kpi-Tickets"), "1");
    await shot(mgr, "31-pwa-tableau-de-bord");
    await mgr.getByRole("link", { name: "Stock" }).click();
    await containsText(mgr.getByTestId("stock-bread"), "99"); // 100 − 1 burger vendu au poste caisse

    // cuisine, dans la PWA
    const kitchen = await open(PWA);
    await login(kitchen, "Ibrahima", "3333");
    await visible(kitchen.getByTestId("kitchen-ticket"));
    await containsText(kitchen.getByTestId("kitchen-ticket").first(), "Hamburger");
    await count(kitchen.getByRole("link", { name: "Gestion" }), 0); // la cuisine ne voit pas la gestion
    await kitchen.goto(`${PWA}/gestion`);
    await eventually(async () => expect(new URL(kitchen.url()).pathname).toBe("/cuisine"));
    await shot(kitchen, "32-pwa-cuisine");
    await kitchen.getByRole("button", { name: "Prendre en charge" }).click();
    await kitchen.getByRole("button", { name: "Prête" }).click();
    await kitchen.getByRole("button", { name: "Remise au client" }).click();
    await count(kitchen.getByTestId("kitchen-ticket"), 0);
    await till.context().close();
    await mgr.context().close();
    await kitchen.context().close();
  });

  it("le gérant règle depuis la PWA le menu, le stock, l'équipe et les réglages ; le poste caisse en tient compte", async () => {
    const till = await open(DESKTOP);
    await login(till, "Awa", "1111");
    await till.getByRole("button", { name: /^Boissons/ }).click();
    await visible(till.getByTestId("item-coca"));

    const mgr = await open(PWA);
    await login(mgr, "Fatou", "1234");
    await mgr.getByRole("link", { name: "Gestion" }).click();

    // menu : Coca-Cola devient indisponible
    await mgr.getByRole("link", { name: "Menu" }).click();
    await mgr.getByRole("button", { name: "Désactiver Coca-Cola 33cl" }).click();
    await containsText(mgr.getByTestId("menu-row").filter({ hasText: "Coca-Cola" }), "Épuisé");
    await till.getByRole("link", { name: "Commande téléphone" }).click();
    await till.getByRole("link", { name: "Prise de commande" }).click();
    await till.getByRole("button", { name: /^Boissons/ }).click();
    await eventually(async () => expect(await till.getByTestId("item-coca").isDisabled()).toBe(true));

    // stock : réception de marchandises
    await mgr.getByRole("link", { name: "Stock" }).click();
    await mgr.getByRole("button", { name: "Réception de marchandises" }).click();
    await mgr.getByLabel("Article").selectOption({ label: "Pain burger (pc)" });
    await mgr.getByLabel("Quantité reçue (en unité de base)").fill("50");
    await mgr.getByLabel("Coût total payé (FCFA)").fill("5000");
    await mgr.getByRole("button", { name: "Enregistrer la réception" }).click();
    await containsText(mgr.getByTestId("stock-bread"), "149");

    // équipe : un nouveau caissier apparaît à l'écran de connexion du poste caisse
    await mgr.getByRole("link", { name: "Équipe" }).click();
    await mgr.getByRole("button", { name: "+ Compte" }).click();
    await mgr.getByLabel("Nom du compte").fill("Khady");
    await mgr.getByLabel("Code PIN", { exact: true }).fill("4242");
    await mgr.getByRole("button", { name: "Créer le compte" }).click();
    await containsText(mgr.getByTestId("team-row").filter({ hasText: "Khady" }), "Poste caisse");
    const till2 = await open(DESKTOP);
    await visible(till2.getByRole("button", { name: /Khady/ }));

    // réglages : le message de bas de ticket est repris par l'imprimante du poste caisse
    await mgr.getByRole("link", { name: "Réglages" }).click();
    await mgr.getByLabel("Message en bas du ticket").fill("Merci et à demain chez Dr. Food !");
    await mgr.getByRole("button", { name: "Enregistrer" }).click();
    await visible(mgr.getByText("Réglages enregistrés"));
    expect(ctx.settings.get().receiptFooter).toBe("Merci et à demain chez Dr. Food !");
    await containsText(mgr.getByTestId("cloud-state"), "uniquement sur ce PC"); // pas encore relié au serveur : le gérant est prévenu
    await shot(mgr, "33-pwa-reglages");

    await till.context().close();
    await till2.context().close();
    await mgr.context().close();
  });
});

describe("PWA sur téléphone", () => {
  it("le gérant reste connecté sur son téléphone (même après fermeture), et l'écran est utilisable en petit format", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
    // iPhone dans Safari : ~664 px de haut utiles. L'écran de connexion tient entièrement (bouton « Entrer » visible).
    const ctx1 = await browser.newContext({ ...phone, viewport: { width: 390, height: 664 } });
    const page = await ctx1.newPage();
    await page.goto(`${PWA}/?t=${TOKEN}`);
    await page.getByRole("button", { name: /Fatou/ }).click();
    for (const d of "1234") await page.getByRole("button", { name: d, exact: true }).click();
    const enter = await page.getByRole("button", { name: "Entrer" }).boundingBox();
    expect(enter !== null && enter.y + enter.height <= 664).toBe(true);
    await shot(page, "40-pwa-telephone-connexion");
    await page.getByRole("button", { name: "Entrer" }).click();
    await visible(page.getByRole("navigation", { name: "Navigation principale" }));
    // comme une application : jamais de défilement horizontal, sur aucun écran
    const noXScroll = async (p: Page, where: string) => {
      const r = await p.evaluate(() => {
        const main = document.querySelector("main");
        const bad = [...document.querySelectorAll("body *")].filter((e) => !e.closest("[data-xscroll]") && e.getBoundingClientRect().right > window.innerWidth + 1).map((e) => `${e.tagName}.${String(e.className).slice(0, 40)}`);
        return { page: document.documentElement.scrollWidth <= window.innerWidth + 1, main: main ? main.scrollWidth <= main.clientWidth + 1 : true, bad: bad.slice(0, 3) };
      });
      expect(r, where).toEqual({ page: true, main: true, bad: [] });
    };
    for (const route of ["/gestion", "/gestion/direct", "/gestion/sessions", "/gestion/tickets", "/gestion/achats", "/gestion/stock", "/gestion/menu", "/gestion/equipe", "/gestion/fermetures", "/gestion/z", "/gestion/mobile", "/gestion/reglages", "/cuisine"]) {
      await page.evaluate((x) => (history.pushState(null, "", x), dispatchEvent(new PopStateEvent("popstate"))), route);
      await page.waitForTimeout(350);
      await noXScroll(page, route);
    }
    await page.evaluate(() => (history.pushState(null, "", "/gestion"), dispatchEvent(new PopStateEvent("popstate"))));
    // téléphone : boutons principaux dans la barre du bas, réglages dans la barre du haut, le reste sous « Plus »
    const bar = page.getByRole("navigation", { name: "Navigation principale" });
    await visible(bar);
    for (const n of ["Accueil", "Direct", "Ventes", "Stock", "Plus"]) await visible(bar.getByText(n, { exact: true }));
    await count(page.getByRole("link", { name: "Gestion" }).filter({ visible: true }), 0); // plus de menu du haut sur téléphone
    await visible(page.getByRole("button", { name: "Réglages" }));
    await visible(page.getByTestId("kpi-Chiffre d'affaires"));
    await shot(page, "34-pwa-telephone-tableau-de-bord");
    await bar.getByRole("button", { name: "Plus" }).click();
    const more = page.getByRole("dialog", { name: "Plus" });
    await visible(more.getByRole("link", { name: "Équipe" }));
    await count(more.getByRole("link", { name: "Cuisine" }), 0); // écran de cuisine retiré
    await shot(page, "39-pwa-telephone-plus");
    await more.getByRole("link", { name: "Équipe" }).click();
    await visible(page.getByRole("heading", { name: /Équipe/ }));
    await page.getByRole("button", { name: "Réglages" }).click();
    await visible(page.getByRole("heading", { name: /Réglages/ }));

    // le téléphone est verrouillé puis rallumé, l'application fermée et rouverte (sans adresse à jeton) : toujours connecté
    const saved = await ctx1.storageState();
    await ctx1.close();
    const ctx2 = await browser.newContext({ ...phone, storageState: saved });
    const again = await ctx2.newPage();
    await again.goto(`${PWA}/`);
    await visible(again.getByRole("navigation", { name: "Navigation principale" }));
    await count(again.getByRole("button", { name: /Fatou/ }), 0); // pas d'écran de PIN
    await again.getByRole("navigation", { name: "Navigation principale" }).getByRole("button", { name: "Plus" }).click();
    await again.getByRole("dialog", { name: "Plus" }).locator('a[href$="/gestion/fermetures"]').click();
    await visible(again.getByRole("heading", { name: /Demandes de la caisse/ }));
    await shot(again, "35-pwa-telephone-fermetures");
    // aucun débordement horizontal : la page tient dans la largeur du téléphone
    expect(await again.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await again.getByRole("navigation", { name: "Navigation principale" }).getByRole("button", { name: "Plus" }).click();
    await again.getByRole("dialog", { name: "Plus" }).getByRole("link", { name: "Menu" }).click();
    await visible(again.getByRole("button", { name: "+ Nouvel article" }));
    expect(await again.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await ctx2.close();

    // la cuisine sur tablette ou téléphone : colonnes empilées
    const k = await browser.newContext(phone);
    const kp = await k.newPage();
    await kp.goto(`${PWA}/?t=${TOKEN}`);
    await login(kp, "Ibrahima", "3333");
    await visible(kp.getByRole("region", { name: "Nouvelles" }));
    expect(await kp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(kp, "36-pwa-telephone-cuisine");
    await k.close();
  });
});

describe("suivi du gérant dans la PWA", () => {
  it("le gérant suit la caisse en direct, relit tickets, sessions et mouvements de stock, et enregistre un achat", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
    // la caisse de Awa est restée ouverte avec le burger vendu plus haut
    const mctx = await browser.newContext(phone);
    const m = await mctx.newPage();
    await m.goto(`${PWA}/?t=${TOKEN}`);
    await login(m, "Fatou", "1234");
    const bar = m.getByRole("navigation", { name: "Navigation principale" });
    await bar.getByRole("link", { name: "Direct" }).click();
    await visible(m.getByTestId("live-open"));
    await containsText(m.getByTestId("live-total"), "F");
    await hasText(m.getByTestId("live-total"), "1 700 F");
    expect((await m.getByTestId("live-count").innerText()).trim()).toBe("1");
    await shot(m, "41-pwa-direct");
    // le ticket s'ouvre avec son détail
    const sold = ctx.db.get<{ number: string }>("SELECT number FROM sales_order ORDER BY rowid DESC LIMIT 1")!.number;
    await m.getByTestId(`mt-${sold}`).click();
    await containsText(m.getByTestId("mt-receipt"), "Hamburger");
    await m.keyboard.press("Escape");
    await m.getByRole("button", { name: /Fermer/ }).first().click().catch(() => undefined);

    await bar.getByRole("link", { name: "Ventes" }).click();
    await visible(m.getByTestId(`mt-${sold}`));
    await shot(m, "42-pwa-tickets");
    await bar.getByRole("button", { name: "Plus" }).click();
    await m.getByRole("dialog", { name: "Plus" }).getByRole("link", { name: "Sessions" }).click();
    await visible(m.getByRole("heading", { name: "Sessions de caisse" }));
    await m.getByTestId(/session-/).first().click();
    await visible(m.getByTestId("session-detail"));
    await shot(m, "43-pwa-session");
    await m.keyboard.press("Escape");

    // mouvements de stock : la vente y figure
    await bar.getByRole("link", { name: "Stock" }).click();
    await m.getByRole("tab", { name: "Mouvements" }).click();
    await visible(m.getByTestId("mv-sale"));
    await shot(m, "44-pwa-mouvements");

    // achat : le stock augmente
    const item = ctx.db.get<{ id: string; name: string }>("SELECT id, name FROM stock_item WHERE active = 1 ORDER BY name LIMIT 1")!;
    const before = ctx.stock.listItems().find((i) => i.id === item.id)!.qty;
    await bar.getByRole("button", { name: "Plus" }).click();
    await m.getByRole("dialog", { name: "Plus" }).getByRole("link", { name: "Achats" }).click();
    await m.getByRole("button", { name: "Nouvel achat" }).click();
    // recherche de l'article : en majuscules et sans accents, il est choisi tout seul quand il est le seul à correspondre
    await m.getByLabel("Recherche ligne 1").fill(item.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase());
    const others = ctx.stock.listItems().filter((i) => i.id !== item.id && i.name.toLowerCase().includes(item.name.toLowerCase())).length;
    if (others === 0) await eventually(async () => expect(await m.getByLabel("Article 1").inputValue()).toBe(item.id));
    else await m.getByLabel("Article 1").selectOption(item.id); // plusieurs articles correspondent : on choisit dans la liste réduite
    expect(await m.getByLabel("Article 1").locator("option").count()).toBe(others + 2); // la liste ne garde que les articles trouvés (+ la ligne d'en-tête)
    await m.getByLabel("Quantité 1").fill("100");
    await m.getByLabel("Coût total 1").fill("3000");
    await m.getByLabel("Bon de livraison").fill("BL-E2E");
    await m.getByRole("button", { name: "Enregistrer l'achat" }).click();
    await containsText(m.getByTestId("purchases"), "3 000 F");
    expect(ctx.stock.listItems().find((i) => i.id === item.id)!.qty).toBe(before + 100);
    expect(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(m, "45-pwa-achats");

    await mctx.close();
  });
});

describe("lien périmé", () => {
  it("un lien dont le jeton n'est plus valable affiche une explication en français, pas un message technique", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const c = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
    const page = await c.newPage();
    await page.goto(`${PWA}/?t=ancien-jeton`);
    await visible(page.getByTestId("link-expired"));
    await visible(page.getByText("Connexion à la caisse perdue"));
    await visible(page.getByRole("button", { name: "Réessayer" }));
    expect(await page.getByText("Jeton de lancement invalide").count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, "55-lien-perime");
    // avec le bon lien, tout redevient normal
    await page.goto(`${PWA}/?t=${TOKEN}`);
    await visible(page.getByRole("button", { name: /Fatou/ }));
    await c.close();
  });
});

describe("plein écran du poste caisse", () => {
  it("le programme Windows démarre en plein écran : bouton, touche F11 et menu permettent d'en sortir et d'y revenir ; absent hors programme", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    // simule l'interface du programme Windows (Tauri) : la fenêtre est en plein écran au départ
    const c = await browser.newContext({ viewport: { width: 1366, height: 800 } });
    await c.addInitScript(() => {
      const w = window as unknown as { __TAURI_INTERNALS__: unknown; __calls: [string, unknown][]; __fs: boolean };
      w.__fs = true;
      w.__calls = [];
      w.__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: { value?: boolean }) => {
          w.__calls.push([cmd, args]);
          if (cmd === "plugin:window|set_fullscreen") w.__fs = Boolean(args.value);
          return cmd === "plugin:window|is_fullscreen" ? w.__fs : null;
        },
      };
    });
    const page = await c.newPage();
    await page.goto(`${DESKTOP}/?t=${TOKEN}`);
    const quit = page.getByRole("button", { name: "Quitter le plein écran (F11)" });
    await visible(quit); // écran de connexion
    await quit.click();
    await visible(page.getByRole("button", { name: "Passer en plein écran (F11)" }));
    expect(await page.evaluate(() => (window as unknown as { __fs: boolean }).__fs)).toBe(false);
    // touche F11 : revient en plein écran puis en sort
    await page.keyboard.press("F11");
    await visible(page.getByRole("button", { name: "Quitter le plein écran (F11)" }));
    expect(await page.evaluate(() => (window as unknown as { __fs: boolean }).__fs)).toBe(true);
    // seules les deux commandes de fenêtre prévues sont utilisées, sur la fenêtre « main »
    const calls = await page.evaluate(() => (window as unknown as { __calls: [string, { label?: string }][] }).__calls);
    expect(new Set(calls.map((x) => x[0]))).toEqual(new Set(["plugin:window|is_fullscreen", "plugin:window|set_fullscreen"]));
    expect(calls.every((x) => x[1].label === "main")).toBe(true);
    // une fois connecté : même choix dans le menu « Caisse »
    await login(page, "Fatou", "1234"); // gérante : seule à voir « Sauvegarde en ligne »
    await page.getByRole("button", { name: /^Caisse/ }).click();
    await page.getByRole("menuitem", { name: "Quitter le plein écran (F11)" }).click();
    expect(await page.evaluate(() => (window as unknown as { __fs: boolean }).__fs)).toBe(false);
    await page.getByRole("button", { name: /^Caisse/ }).click();
    await visible(page.getByRole("menuitem", { name: "Passer en plein écran (F11)" }));
    await shot(page, "53-plein-ecran-menu");
    // les fenêtres ouvertes depuis l'en-tête (texte blanc sur fond sombre) gardent un texte lisible : jamais blanc sur blanc
    await page.getByRole("menuitem", { name: "Sauvegarde en ligne" }).click();
    const dlg = page.getByRole("dialog", { name: "Sauvegarde en ligne" });
    await visible(dlg.getByTestId("cloud-last"));
    for (const loc of [dlg.getByTestId("cloud-last"), dlg.getByLabel("Adresse du serveur"), dlg.getByText("Relier au serveur", { exact: true })]) {
      const color = await loc.evaluate((e) => getComputedStyle(e).color);
      expect(color, String(loc)).not.toBe("rgb(255, 255, 255)");
    }
    await shot(page, "54-sauvegarde-en-ligne-lisible");
    await page.keyboard.press("Escape");
    await c.close();

    // navigateur ordinaire (PWA, essai) : aucun bouton plein écran
    const plain = await open(PWA);
    await visible(plain.getByRole("button", { name: /Fatou/ }));
    await count(plain.getByRole("button", { name: /plein écran/ }), 0);
    await plain.context().close();
  });
});

describe("assistant du premier lancement", () => {
  it("une caisse vierge propose installation, restauration ou démo ; la nouvelle installation mène au premier compte gérant", async () => {
    if (!browser) throw new Error("Aucun navigateur disponible");
    const blank = createContext({ dbPath: ":memory:", printer });
    const web = join(here, "../dist");
    const app = await buildServer(blank, { mode: "desktop", launchToken: TOKEN, webDir: web, allowedHosts: ["127.0.0.1:4795"], setup: { restore: async () => undefined } });
    await app.listen({ host: "127.0.0.1", port: 4795 });
    try {
      const c = await browser.newContext({ viewport: { width: 1366, height: 800 } });
      const page = await c.newPage();
      await page.goto(`http://127.0.0.1:4795/?t=${TOKEN}`);
      await visible(page.getByTestId("setup"));
      await visible(page.getByRole("button", { name: /Nouvelle installation/ }));
      await visible(page.getByRole("button", { name: /Restaurer depuis le serveur/ }));
      await visible(page.getByRole("button", { name: /données de démonstration/ }));
      await shot(page, "50-assistant-choix");
      // restauration : un code trop court est refusé par le formulaire, un serveur injoignable donne un message clair
      await page.getByRole("button", { name: /Restaurer depuis le serveur/ }).click();
      const go = page.getByRole("button", { name: "Restaurer", exact: true });
      expect(await go.isDisabled()).toBe(true);
      await page.getByLabel("Adresse du serveur").fill("http://127.0.0.1:1");
      await page.getByLabel("Code d'appairage").fill("ABCD2345");
      await go.click();
      await visible(page.getByRole("alert").or(page.getByText(/injoignable|Impossible|refus|invalide/i)).first());
      await page.getByRole("button", { name: /Retour/ }).click();
      // nouvelle installation
      await page.getByRole("button", { name: /Nouvelle installation/ }).click();
      const create = page.getByRole("button", { name: "Créer et commencer" });
      expect(await create.isDisabled()).toBe(true);
      await page.getByLabel("Nom du restaurant").fill("Chez Awa");
      await page.getByLabel("Téléphone du restaurant").fill("77 000 00 00");
      await page.getByLabel("Nom du gérant").fill("Awa");
      await page.getByLabel("Code PIN", { exact: true }).fill("4321");
      await page.getByLabel("Confirmer le code PIN").fill("4322");
      await visible(page.getByText("Les deux codes ne sont pas identiques"));
      expect(await create.isDisabled()).toBe(true);
      await page.getByLabel("Confirmer le code PIN").fill("4321");
      await shot(page, "51-assistant-installation");
      await create.click();
      // l'écran de connexion propose le seul compte créé ; on entre et on ouvre la caisse
      await visible(page.getByRole("button", { name: /Awa/ }));
      await count(page.getByRole("button", { name: /Moussa/ }), 0);
      await login(page, "Awa", "4321");
      await visible(page.getByTestId("cash-amount"));
      await shot(page, "52-assistant-premiere-ouverture");
      expect(blank.settings.get().establishment.name).toBe("Chez Awa");
      await c.close();
    } finally {
      await app.close();
      blank.db.close();
    }
  });
});
