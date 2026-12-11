import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import type { FastifyInstance } from "fastify";
import { expectedCash } from "@fastfood/core";
import { createContext, type AppContext, type Printer } from "../../caisse-server/src/context.js";
import { seedDemo } from "../../caisse-server/src/seed.js";
import { buildServer } from "../../caisse-server/src/server.js";

const here = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(here, "screenshots");
const PORT = Number(process.env.FF_E2E_PORT ?? 4791);
const TOKEN = "e2e-token";
const BASE = `http://127.0.0.1:${PORT}`;

let app: FastifyInstance;
let ctx: AppContext;
let browser: Browser | null = null;
const printedJobs: Uint8Array[] = [];
let drawerPulses = 0;

const printer: Printer = {
  async print(b) {
    printedJobs.push(b);
  },
  async openDrawer() {
    drawerPulses++;
  },
  describe: () => "imprimante de test",
};

async function launch(): Promise<Browser | null> {
  const candidates: Parameters<typeof chromium.launch>[0][] = [
    ...(process.env.PW_CHROMIUM ? [{ executablePath: process.env.PW_CHROMIUM }] : []),
    {},
    { channel: "chrome" },
    { channel: "msedge" },
    { executablePath: "/opt/pw-browsers/chromium" },
  ];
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
  app = await buildServer(ctx, { launchToken: TOKEN, webDir: join(here, "../dist"), allowedHosts: [`127.0.0.1:${PORT}`] });
  await app.listen({ host: "127.0.0.1", port: PORT });
  browser = await launch();
});

afterAll(async () => {
  await browser?.close();
  await app.close();
  ctx.db.close();
});

const newPage = async (): Promise<Page> => {
  if (!browser) throw new Error("Aucun navigateur disponible pour les tests de bout en bout (installez Chrome ou définissez PW_CHROMIUM)");
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 800 }, deviceScaleFactor: 1 })).newPage();
  page.on("pageerror", (e) => {
    throw e;
  });
  await page.goto(`${BASE}/?t=${TOKEN}`);
  return page;
};

const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

/** Saisie des espèces : comptage détaillé des billets (on bascule du mode « montant » au mode « billets » si besoin). */
async function bill(page: Page, denomination: number, count: number) {
  const field = page.getByLabel(`Nombre de ${denomination}`, { exact: true });
  if (!(await field.isVisible())) await page.getByRole("button", { name: "Compter les billets" }).click(); // attend que l'écran soit là
  await field.fill(String(count));
}

async function enterPin(page: Page | Locator, pin: string) {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
}
async function login(page: Page, who: string, pin: string) {
  await page.getByRole("button", { name: new RegExp(who) }).click();
  await enterPin(page, pin);
  await page.getByRole("button", { name: "Entrer" }).click();
}

// playwright-core n'a pas d'assertions intégrées : on attend (avec reprise) que la condition soit vraie.
const eventually = <T>(fn: () => Promise<T>) => vi.waitFor(fn, { timeout: 15_000, interval: 100 });
const hasText = (l: Locator, t: string) => eventually(async () => expect((await l.innerText()).trim()).toBe(t));
const containsText = (l: Locator, t: string) => eventually(async () => expect(await l.innerText()).toContain(t));
const visible = (l: Locator) => eventually(async () => expect(await l.first().isVisible()).toBe(true));
const count = (l: Locator, n: number) => eventually(async () => expect(await l.count()).toBe(n));
const disabled = (l: Locator) => eventually(async () => expect(await l.isDisabled()).toBe(true));
async function caisseMenu(page: Page, item: RegExp | string) {
  await page.getByRole("button", { name: /^Caisse/ }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
const cartTotal = (page: Page) => page.getByTestId("cart-total");

describe("parcours complet de la caisse", () => {
  it("refuse un mauvais PIN puis accepte le bon", async () => {
    const page = await newPage();
    await shot(page, "01-connexion");
    await login(page, "Awa", "9999");
    await containsText(page.getByRole("alert"), "Code PIN incorrect");
    await enterPin(page, "1111");
    await page.getByRole("button", { name: "Entrer" }).click();
    await visible(page.getByText("Ouverture de caisse"));
    await shot(page, "02-ouverture-caisse");
    await page.context().close();
  });

  it("ouvre la caisse, vend un hamburger avec suppléments en espèces, rend la monnaie et ouvre le tiroir", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    await bill(page, 10000, 1);
    await bill(page, 5000, 2);
    await hasText(page.getByTestId("opening-total"), "20 000 F");
    await page.getByRole("button", { name: "Ouvrir la caisse" }).click();

    await page.getByRole("button", { name: /^Burgers/ }).click();
    await page.getByTestId("item-burger").click();
    await page.getByRole("button", { name: "Plus de Fromage" }).click();
    await page.getByRole("checkbox", { name: /Sauce en plus/ }).check();
    await shot(page, "03-choix-article");
    await page.getByRole("button", { name: "Ajouter à la commande" }).click();
    await hasText(cartTotal(page), "2 100 F");
    // la ligne du panier se modifie : on rouvre la fiche, on décoche la sauce, on enregistre
    await page.getByRole("button", { name: /^Modifier/ }).click();
    await page.getByRole("checkbox", { name: /Sauce en plus/ }).uncheck();
    await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
    await hasText(cartTotal(page), "2 000 F");
    await page.getByRole("button", { name: /^Modifier/ }).click();
    await page.getByRole("checkbox", { name: /Sauce en plus/ }).check();
    await page.getByRole("button", { name: "Enregistrer les modifications" }).click();
    await hasText(cartTotal(page), "2 100 F");
    await containsText(page.getByTestId("cart-line"), "Fromage");
    await containsText(page.getByText(/TVA incluse/), "320 F"); // même TVA que sur le ticket imprimé
    await shot(page, "04-vente-panier");

    await page.getByRole("button", { name: /^Encaisser \d/ }).click();
    await page.getByRole("button", { name: "5 000", exact: true }).click();
    await containsText(page.getByTestId("change"), "2 900 F");
    await shot(page, "05-paiement-especes");
    const before = printedJobs.length;
    await page.getByRole("button", { name: "Valider le paiement" }).click();
    await hasText(page.getByTestId("call-number"), "1");
    await visible(page.getByText("Rendre 2 900 F"));
    await visible(page.getByText("Tiroir-caisse ouvert"));
    await containsText(page.getByTestId("receipt"), "TOTAL");
    await shot(page, "06-ticket");
    expect(printedJobs.length).toBe(before + 1);
    // l'impulsion d'ouverture du tiroir (ESC p) fait partie du flux envoyé à l'imprimante
    const bytes = [...printedJobs.at(-1)!];
    expect(bytes.join(",")).toContain("27,112,0,25,250");
    await page.context().close();
  });

  it("vend un menu (choix de la boisson) payé en Wave avec référence", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    await page.getByRole("button", { name: /^Menus/ }).click();
    await page.getByTestId("item-menu-burger").click();
    await page.getByRole("button", { name: /Fanta/ }).click();
    await page.getByRole("button", { name: "Ajouter à la commande" }).click();
    await hasText(cartTotal(page), "2 000 F");
    await page.getByRole("button", { name: /^Encaisser \d/ }).click();
    // plusieurs moyens cumulables : on ajoute Wave aux espèces, « Exact » reprend ce qui reste, puis 500 en Wave au pavé numérique
    const dlg = page.getByRole("dialog", { name: "Encaisser" });
    await dlg.getByRole("button", { name: "Wave", exact: true }).click();
    await dlg.getByRole("button", { name: "Montant exact Wave" }).click();
    await containsText(dlg.getByRole("button", { name: "Montant Wave", exact: true }), "2 000");
    for (const k of ["C", "5", "0", "0"]) await dlg.getByRole("button", { name: k, exact: true }).click();
    await containsText(dlg.getByRole("button", { name: "Montant Wave", exact: true }), "500");
    await containsText(page.getByTestId("cash-rest"), "1 500 F"); // le reste, en espèces
    await disabled(page.getByRole("button", { name: "Valider le paiement" })); // il faut encore remettre les espèces
    await dlg.getByRole("button", { name: "Montant remis" }).click();
    await page.getByRole("button", { name: "Compte juste" }).click();
    await shot(page, "07-paiement-mobile");
    await page.getByRole("button", { name: "Valider le paiement" }).click();
    await hasText(page.getByTestId("call-number"), "2");
    await visible(page.getByText("Tiroir-caisse ouvert")); // la part en espèces ouvre le tiroir
    await page.getByRole("button", { name: "Fermer", exact: true }).last().click();
    await page.context().close();
  });

  it("commande téléphonique : client connu, cuisine, bump, puis encaissement à la livraison", async () => {
    const caisse = await newPage();
    await login(caisse, "Awa", "1111");
    await caisse.getByRole("link", { name: "Commande téléphone" }).click();
    await caisse.getByLabel("Téléphone du client").fill("77 123 45 67");
    await caisse.getByLabel("Téléphone du client").blur();
    await containsText(caisse.getByTestId("known-customer"), "Mamadou Diop");
    await caisse.getByLabel("Remarque").fill("Sonner deux fois");
    await caisse.getByRole("button", { name: /^Burgers/ }).click();
    await caisse.getByTestId("item-burger").click();
    await caisse.getByRole("button", { name: "Ajouter à la commande" }).click();
    await shot(caisse, "08-commande-telephone");
    await caisse.getByRole("button", { name: "Cuisine, payer plus tard" }).click();
    await caisse.getByRole("button", { name: "OK" }).click();

    // côté cuisine (autre poste)
    const kitchen = await newPage();
    await login(kitchen, "Ibrahima", "3333");
    await count(kitchen.getByTestId("kitchen-ticket"), 3); // 2 ventes + la commande téléphone
    const phoneTicket = kitchen.getByTestId("kitchen-ticket").filter({ hasText: "Sonner deux fois" });
    await containsText(phoneTicket, "Téléphone");
    await shot(kitchen, "09-cuisine");
    await phoneTicket.getByRole("button", { name: "Prendre en charge" }).click();
    await kitchen.getByTestId("kitchen-ticket").filter({ hasText: "Sonner deux fois" }).getByRole("button", { name: "Prête" }).click();
    await containsText(kitchen.getByRole("complementary", { name: "Prêtes à servir" }), "Sonner deux fois");
    await shot(kitchen, "10-cuisine-prete");

    // encaissement à la livraison
    await caisse.getByRole("link", { name: "Tickets" }).click();
    await visible(caisse.getByTestId("ticket-row").filter({ hasText: "En attente" }));
    await shot(caisse, "11-a-encaisser");
    await caisse.getByTestId("ticket-row").filter({ hasText: "En attente" }).first().click();
    await containsText(caisse.getByLabel("Détail du ticket"), "Mamadou Diop");
    await caisse.getByLabel("Détail du ticket").getByRole("button", { name: /^Encaisser/ }).click();
    await caisse.getByRole("button", { name: "Compte juste" }).click();
    await caisse.getByRole("button", { name: "Valider le paiement" }).click();
    await containsText(caisse.getByTestId("receipt"), "Mamadou Diop");
    await caisse.context().close();
    await kitchen.context().close();
  });

  it("une sortie d'espèces s'enregistre sans validation ; le gérant la valide ensuite", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    await caisseMenu(page, /Entrée \/ sortie/);
    await page.getByRole("button", { name: "Sortie", exact: true }).click();
    for (const d of "1500") await page.getByRole("button", { name: d, exact: true }).click();
    await page.getByPlaceholder("ex. achat de glace").fill("Achat de glace");
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await count(page.getByRole("dialog", { name: "Validation d'un manager" }), 0); // aucun PIN demandé : la dépense est enregistrée
    await count(page.getByRole("dialog", { name: "Entrée / sortie d'espèces" }), 0);
    await shot(page, "12-sortie-enregistree");
    await page.context().close();
    expect(ctx.cash.pendingMovements().map((m) => m.reason)).toEqual(["Achat de glace"]);
    // le gérant la voit à valider dans Gestion › Caisse et la valide
    const mgr = await newPage();
    await login(mgr, "Fatou", "1234");
    await mgr.locator('a[href$="/gestion/fermetures"]').click();
    await containsText(mgr.getByTestId("pending-movement"), "Achat de glace");
    await mgr.getByTestId("pending-movement").getByRole("button", { name: "Valider" }).click();
    await count(mgr.getByTestId("pending-movement"), 0);
    expect(ctx.cash.pendingMovements()).toEqual([]);
    await mgr.context().close();
  });

  it("session expirée : écran de verrouillage clair, la commande en cours est conservée après le PIN", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    const open = page.getByRole("button", { name: "Ouvrir la caisse" });
    if (await open.isVisible().catch(() => false)) {
      await bill(page, 10000, 1);
      await open.click();
    }
    await page.getByRole("button", { name: /^Burgers/ }).click();
    await page.getByTestId("item-burger").click();
    await page.getByRole("button", { name: "Ajouter à la commande" }).click();
    await count(page.getByTestId("cart-line"), 1);
    ctx.db.run("DELETE FROM auth_session"); // la session disparaît côté serveur (inactivité, redémarrage…)
    await vi.waitFor(async () => expect(await page.getByRole("dialog", { name: "Caisse verrouillée" }).isVisible()).toBe(true), { timeout: 25_000, interval: 200 }); // détecté au prochain rafraîchissement (10 s)
    await containsText(page.getByRole("dialog", { name: "Caisse verrouillée" }), "commande en cours est conservée");
    await enterPin(page, "1111");
    await page.getByRole("button", { name: "Déverrouiller" }).click();
    await count(page.getByRole("dialog", { name: "Caisse verrouillée" }), 0);
    await count(page.getByTestId("cart-line"), 1); // le panier n'a pas bougé
    await page.context().close();
  });

  it("le tableau de bord, le stock et les réglages du manager reflètent les ventes", async () => {
    const page = await newPage();
    await login(page, "Fatou", "1234");
    await hasText(page.getByTestId("kpi-Chiffre d'affaires"), "5 800 F");
    await hasText(page.getByTestId("kpi-Tickets"), "3");
    await shot(page, "13-tableau-de-bord");
    await page.getByRole("link", { name: "Stock" }).click();
    await containsText(page.getByTestId("stock-bread"), "97");
    await shot(page, "14-stock");
    // recherche (sans accents ni casse) et filtres du stock
    const sc = page.getByTestId("stock-count");
    const stockTotal = Number(/sur (\d+)/.exec((await sc.textContent()) ?? "")![1]);
    await page.getByLabel("Chercher dans le stock").fill("zzzzzz");
    await visible(page.getByTestId("stock-empty"));
    await page.getByRole("button", { name: "Tout réinitialiser" }).click();
    await eventually(async () => expect(Number(/^(\d+)/.exec((await sc.textContent()) ?? "")![1])).toBe(stockTotal));
    await page.getByLabel("Chercher dans le stock").fill("PAIN");
    await eventually(async () => expect(Number(/^(\d+)/.exec((await sc.textContent()) ?? "")![1])).toBeLessThan(stockTotal));
    await page.getByRole("button", { name: "Tout réinitialiser" }).click();
    // ajout / modification / suppression d'un article de stock
    await page.getByRole("button", { name: "+ Nouvel article" }).click();
    await page.getByLabel("Nom de l'article").fill("Piment");
    await page.getByLabel("Seuil minimum").fill("500");
    await page.getByRole("button", { name: "Ajouter l'article" }).click();
    await visible(page.getByRole("cell", { name: "Piment", exact: true }));
    await page.getByRole("button", { name: "Modifier Piment" }).click();
    await page.getByLabel("Nom de l'article").fill("Piment fort");
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await visible(page.getByRole("cell", { name: "Piment fort", exact: true }));
    await page.getByRole("button", { name: "Supprimer Piment fort" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Supprimer", exact: true }).click();
    await count(page.getByRole("cell", { name: "Piment fort", exact: true }), 0);
    await page.getByRole("link", { name: "Menu" }).click();
    // filtres du menu : catégorie, recherche, réinitialisation
    const mc = page.getByTestId("menu-count");
    await visible(mc);
    const menuAll = Number(/^(\d+)/.exec((await mc.textContent()) ?? "")![1]);
    await page.getByRole("button", { name: /^Catégorie/ }).click();
    await page.getByRole("dialog", { name: "Catégories" }).getByRole("button").nth(2).click();
    await eventually(async () => expect(Number(/^(\d+)/.exec((await mc.textContent()) ?? "")![1])).toBeLessThan(menuAll));
    await page.getByLabel("Rechercher un article").fill("zzzzzz");
    await visible(page.getByTestId("menu-empty"));
    await page.getByRole("button", { name: "Tout réinitialiser" }).click();
    await eventually(async () => expect(Number(/^(\d+)/.exec((await mc.textContent()) ?? "")![1])).toBe(menuAll));
    await shot(page, "15-menu");
    // fournisseurs : leur propre écran, acompte puis paiement
    await page.getByRole("link", { name: "Fournisseurs" }).first().click();
    await page.getByRole("button", { name: "+ Fournisseur" }).click();
    await page.getByLabel("Nom du fournisseur").fill("Grossiste Médina");
    await page.getByRole("button", { name: "Ajouter le fournisseur" }).click();
    await page.getByTestId("supplier-card").filter({ hasText: "Grossiste Médina" }).click();
    await hasText(page.getByTestId("supplier-name"), "Grossiste Médina");
    await page.getByRole("button", { name: "Enregistrer un acompte" }).click();
    await page.getByLabel("Montant").fill("5000");
    await page.getByLabel("Référence", { exact: true }).fill("TX-ACOMPTE");
    await page.getByRole("button", { name: "Enregistrer l'acompte" }).click();
    await containsText(page.getByTestId("supplier-advance"), "5 000 F");
    await visible(page.getByTestId("ledger-advance"));
    // rien à payer : pas de bouton « Payer le fournisseur »
    expect(await page.getByRole("button", { name: "Payer le fournisseur" }).count()).toBe(0);
    await page.getByRole("button", { name: "Enregistrer un acompte" }).click();
    await page.getByLabel("Montant").fill("1000");
    await page.getByLabel("Référence", { exact: true }).fill("TX-2");
    await page.getByRole("button", { name: "Enregistrer l'acompte" }).click();
    await containsText(page.getByTestId("supplier-advance"), "6 000 F");
    await page.getByRole("button", { name: "Tous les fournisseurs" }).click();
    await containsText(page.getByTestId("total-advance"), "6 000 F");
    // journal d'activité : le paiement y est lisible ; notifications : on peut les vider (les siennes)
    await page.getByRole("link", { name: "Journal d'activité" }).first().click();
    await eventually(async () => expect(await page.getByTestId("activity-row").filter({ hasText: "Acompte fournisseur" }).count()).toBeGreaterThan(0));
    await page.getByLabel("Chercher dans le journal").fill("zzzzzz");
    await containsText(page.getByTestId("activity"), "Aucune action ne correspond");
    await page.getByRole("link", { name: "Notifications" }).first().click();
    await visible(page.getByTestId("notif-page-list"));
    if ((await page.getByTestId("notif-row").count()) > 0) {
      page.once("dialog", (dlg) => void dlg.accept());
      await page.getByRole("button", { name: "Tout vider" }).click();
      await eventually(async () => expect(await page.getByTestId("notif-row").count()).toBe(0));
    }
    await page.getByRole("link", { name: "Réglages" }).click();
    // logo personnalisé : téléversé, affiché partout, puis retour au défaut
    const px = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await page.getByLabel("Fichier du logo").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: px });
    await eventually(async () => expect(await page.getByTestId("logo-preview").getAttribute("src")).toMatch(/^data:image\//));
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await visible(page.getByText("Réglages enregistrés"));
    await eventually(async () => expect(await page.locator("header img").first().getAttribute("src")).toMatch(/^data:image\//));
    expect(ctx.settings.get().establishment.logo).toMatch(/^data:image\/png/);
    await page.getByRole("button", { name: "Revenir au logo par défaut" }).click();
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await eventually(async () => expect(ctx.settings.get().establishment.logo ?? "").toBe(""));
    await page.getByRole("combobox").nth(1).selectOption("disabled");
    await page.getByRole("button", { name: "Enregistrer" }).click();
    await visible(page.getByText("Réglages enregistrés"));
    await shot(page, "16-reglages");
    expect(ctx.settings.get().vat.mode).toBe("disabled");
    await page.context().close();
  });

  it("clôture : l'écart est calculé, le Z est affiché et imprimé, plus aucune vente sans session", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    await page.getByRole("link", { name: "Tickets" }).click();
    await visible(page.getByTestId("ticket-row"));
    await shot(page, "17a-tickets-du-jour");
    await page.getByRole("button", { name: /^Caisse/ }).click();
    await shot(page, "17b-menu-caisse");
    await page.keyboard.press("Escape");
    await page.mouse.click(10, 300);
    await page.getByRole("link", { name: "Fermer la caisse" }).click();
    // espèces attendues : 20 000 de fond + 2 100 + 1 500 (menu payé 500 en Wave) + 1 700 (livraison) − 1 500 (sortie enregistrée) = 23 800 ; un clic sur « Exact »
    await page.getByTestId("cash-exact").click();
    await hasText(page.getByTestId("counted"), "23 800 F");
    await hasText(page.getByTestId("variance"), "0 F");
    await shot(page, "17-cloture");
    const before = printedJobs.length;
    await page.getByRole("button", { name: "Clôturer la caisse" }).click();
    // le caissier ferme : le Z est créé et imprimé tout de suite, sans validation d'un manager
    await count(page.getByRole("button", { name: "Valider (manager)" }), 0);
    await containsText(page.getByTestId("z-ticket"), "Z");
    await containsText(page.getByTestId("z-ticket"), "Fermeture validée par");
    await shot(page, "18-rapport-z");
    expect(printedJobs.length).toBe(before + 1); // le Z, directement
    await page.getByRole("button", { name: "Terminer" }).click();
    await visible(page.getByText("Ouverture de caisse"));
    await page.context().close();
  });
});

describe("édition du menu par le manager", () => {
  it("ajout intelligent : une boisson propose ses tailles et options, un plat propose retraits et suppléments (créés à l'enregistrement)", async () => {
    const mgr = await newPage();
    await login(mgr, "Fatou", "1234");
    await mgr.getByRole("link", { name: "Menu" }).click();
    await mgr.getByRole("button", { name: "+ Nouvel article" }).click();
    await mgr.getByLabel("Nom de l'article").fill("Jus de bissap");
    // le nom évoque une boisson : suggestion de passer en produit revendu, avec tailles et options adaptées
    await visible(mgr.getByTestId("smart-drink"));
    await mgr.getByRole("button", { name: "Passer en produit revendu" }).click();
    await mgr.getByLabel("Prix", { exact: true }).fill("500");
    await mgr.getByTestId("quick-sizes").getByRole("button", { name: "+ 50 cl" }).click();
    await visible(mgr.getByTestId("variant"));
    await mgr.getByTestId("quick-groups").getByRole("button", { name: /Glaçons/ }).click();
    await visible(mgr.getByTestId("option-group"));
    await shot(mgr, "15d-ajout-intelligent-boisson");
    await mgr.getByRole("button", { name: "Créer l'article" }).click();
    await visible(mgr.getByTestId("menu-row").filter({ hasText: "Jus de bissap" }));
    const bissap = ctx.catalog.load().items.find((i) => i.name === "Jus de bissap")!;
    expect(bissap.type).toBe("resold");
    expect(bissap.variants?.map((v) => v.name)).toEqual(["50 cl"]);
    expect(bissap.modifierGroups?.[0]?.name).toBe("Glaçons");

    // un plat : retraits + suppléments créés en même temps que l'article
    await mgr.getByRole("button", { name: "+ Nouvel article" }).click();
    await mgr.getByLabel("Nom de l'article").fill("Burger maison");
    await mgr.getByLabel("Prix", { exact: true }).fill("2500");
    await mgr.getByTestId("quick-groups").getByRole("button", { name: /Retraits/ }).click();
    await mgr.getByTestId("quick-supplements").getByRole("button", { name: /Supplément œuf/ }).click();
    await visible(mgr.getByTestId("new-supplement").filter({ hasText: "Supplément œuf" }));
    await mgr.getByTestId("quick-supplements").getByRole("button", { name: /Sauce piquante/ }).click();
    await shot(mgr, "15e-ajout-intelligent-plat");
    await mgr.getByRole("button", { name: "Créer l'article" }).click();
    await visible(mgr.getByTestId("menu-row").filter({ hasText: "Burger maison" }));
    const items = ctx.catalog.load().items;
    const maison = items.find((i) => i.name === "Burger maison")!;
    const oeuf = items.find((i) => i.name === "Supplément œuf")!;
    expect(oeuf).toMatchObject({ type: "supplement", price: 200 });
    expect(maison.allowedSupplements?.map((r) => r.itemId).sort()).toEqual([items.find((i) => i.name === "Sauce piquante")!.id, oeuf.id].sort());
    expect(maison.modifierGroups?.[0]?.name).toBe("Retraits");
    await mgr.context().close();
  });

  it("crée un article avec recette, le modifie, le désactive puis le restaure ; la caisse suit", async () => {
    const mgr = await newPage();
    await login(mgr, "Fatou", "1234");
    await mgr.getByRole("link", { name: "Menu" }).click();
    await shot(mgr, "15-menu");
    await mgr.getByRole("button", { name: "+ Nouvel article" }).click();
    await mgr.getByLabel("Nom de l'article").fill("Tacos poulet");
    await mgr.getByLabel("Catégorie", { exact: true }).selectOption({ label: "Burgers" });
    await mgr.getByLabel("Prix", { exact: true }).fill("2500");
    await mgr.getByRole("button", { name: "+ Ingrédient" }).click();
    await mgr.getByLabel("Ingrédient", { exact: true }).selectOption({ label: "Pain burger" });
    await mgr.getByLabel("Quantité par portion").fill("1");
    await shot(mgr, "15b-editeur-article");
    await mgr.getByRole("button", { name: "Créer l'article" }).click();
    await visible(mgr.getByTestId("menu-row").filter({ hasText: "Tacos poulet" }));

    // la caisse le voit
    const cashier = await newPage();
    await login(cashier, "Awa", "1111");
    await bill(cashier, 10000, 1);
    await cashier.getByRole("button", { name: "Ouvrir la caisse" }).click();
    await cashier.getByRole("button", { name: /^Burgers/ }).click();
    await visible(cashier.getByTestId("item-tacos-poulet", { exact: false }).or(cashier.getByText("Tacos poulet")));

    // modification du prix puis désactivation
    await mgr.getByRole("button", { name: "Actions pour Tacos poulet" }).click();
    await mgr.getByRole("button", { name: "Modifier Tacos poulet" }).click();
    await mgr.getByLabel("Prix", { exact: true }).fill("2800");
    await mgr.getByRole("button", { name: "Enregistrer" }).click();
    await containsText(mgr.getByTestId("menu-row").filter({ hasText: "Tacos poulet" }), "2 800 F");
    await mgr.getByRole("button", { name: "Désactiver Tacos poulet" }).click();
    await containsText(mgr.getByTestId("menu-row").filter({ hasText: "Tacos poulet" }), "Épuisé");
    await cashier.getByRole("link", { name: "Commande téléphone" }).click(); // rechargement du catalogue
    await cashier.getByRole("link", { name: "Prise de commande" }).click();
    await cashier.getByRole("button", { name: /^Burgers/ }).click();
    await eventually(async () => expect(await cashier.getByText("Tacos poulet").locator("xpath=ancestor::button").isDisabled()).toBe(true));
    await mgr.getByRole("button", { name: "Réactiver Tacos poulet" }).click();
    await containsText(mgr.getByTestId("menu-row").filter({ hasText: "Tacos poulet" }), "Disponible");
    await shot(mgr, "15c-menu-apres");
    await mgr.context().close();
    await cashier.context().close();
  });
});

describe("équipe et droits d'accès", () => {
  it("le manager crée un compte, le retire de la caisse, puis la personne n'apparaît plus à l'écran de connexion", async () => {
    const mgr = await newPage();
    await login(mgr, "Fatou", "1234");
    await mgr.getByRole("link", { name: "Équipe" }).click();
    await mgr.getByRole("button", { name: "+ Compte" }).click();
    await mgr.getByLabel("Nom du compte").fill("Khady");
    await mgr.getByLabel("Code PIN", { exact: true }).fill("0505");
    await shot(mgr, "19-equipe-nouveau-compte");
    await mgr.getByRole("button", { name: "Créer le compte" }).click();
    await containsText(mgr.getByTestId("team-row").filter({ hasText: "Khady" }), "Poste caisse");

    // le nouveau compte peut se connecter (PIN commençant par 0 accepté)
    const k = await newPage();
    await login(k, "Khady", "0505");
    await visible(k.getByRole("link", { name: "Prise de commande" })); // la caisse de la veille est encore ouverte
    await k.context().close();

    // réinitialisation du PIN par le responsable : l'ancien est refusé, le nouveau (affiché une seule fois) est accepté
    await mgr.getByRole("button", { name: "Actions pour Khady" }).click();
    await mgr.getByRole("button", { name: "Réinitialiser le PIN de Khady" }).click();
    await mgr.getByLabel("Nouveau PIN").fill("0606");
    await mgr.getByRole("button", { name: "Enregistrer le nouveau PIN" }).click();
    expect(await mgr.getByTestId("new-pin").innerText()).toBe("0606");
    await mgr.getByRole("button", { name: "Terminé" }).click();
    const k0 = await newPage();
    await login(k0, "Khady", "0505");
    await visible(k0.getByText(/PIN incorrect/));
    await k0.context().close();
    const k1 = await newPage();
    await login(k1, "Khady", "0606");
    await k1.context().close();

    // retrait de tous les accès : disparaît de l'écran de connexion
    await mgr.getByRole("button", { name: "Actions pour Khady" }).click();
    await mgr.getByRole("button", { name: "Modifier Khady" }).click();
    await mgr.getByLabel("Poste caisse (Windows)").uncheck();
    await mgr.getByRole("button", { name: "Enregistrer" }).click();
    await containsText(mgr.getByTestId("team-row").filter({ hasText: "Khady" }), "Aucun accès");
    await shot(mgr, "20-equipe");
    const login2 = await newPage();
    await count(login2.getByRole("button", { name: /Khady/ }), 0);
    await login2.context().close();
    await mgr.context().close();
  });
});

describe("livraisons", () => {
  it("commande téléphone livrée : le livreur part, l'argent est suivi, puis encaissé à son retour", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    // la caisse a été clôturée plus haut : on la rouvre
    if (await page.getByText("Ouverture de caisse").isVisible().catch(() => false)) {
      await bill(page, 10000, 1);
      await page.getByRole("button", { name: "Ouvrir la caisse" }).click();
    }
    await page.getByRole("link", { name: "Commande téléphone" }).click();
    await page.getByLabel("Téléphone du client").fill("78 765 43 21");
    await page.getByLabel("Téléphone du client").blur();
    await visible(page.getByTestId("known-customer"));
    await page.getByRole("button", { name: /^Boissons/ }).click();
    await page.getByTestId("item-coca").click();
    await page.getByRole("button", { name: "Cuisine, payer plus tard" }).click();
    await page.getByRole("button", { name: "OK" }).click();

    await page.getByRole("link", { name: "Livraisons" }).click();
    const card = page.getByTestId("delivery-card").filter({ hasText: "Aïssatou Ba" });
    await visible(card);
    await card.getByRole("button", { name: "Partir avec un livreur" }).click();
    await page.getByLabel("Nouveau livreur").fill("Ousmane");
    await page.getByRole("button", { name: "Ajouter", exact: true }).click();
    await visible(page.getByRole("button", { name: /Ousmane/ }));
    await shot(page, "21-depart-livreur");
    await page.getByRole("button", { name: "Part maintenant, paiement à son retour" }).click();
    await containsText(page.getByTestId("outstanding"), "Ousmane : 600 F");
    await shot(page, "22-livraisons");

    // retour du livreur : il rapporte l'argent
    await page.getByRole("button", { name: "Livreur de retour : encaisser" }).click();
    await page.getByRole("button", { name: "Compte juste" }).click();
    await page.getByRole("button", { name: "Valider le paiement" }).click();
    await visible(page.getByTestId("receipt"));
    await page.getByRole("button", { name: "Fermer", exact: true }).last().click();
    await count(page.getByTestId("outstanding"), 0);
    await page.context().close();
  });
});

describe("stock et achats à la caisse", () => {
  it("la caissière voit le stock, fait une sortie de stock et enregistre un achat, sans passer par le gérant", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    if (await page.getByText("Ouverture de caisse").isVisible().catch(() => false)) {
      await bill(page, 10000, 2);
      await page.getByRole("button", { name: "Ouvrir la caisse" }).click();
    }
    const usable = () => ctx.stock.expiryReport().find((r) => r.itemId === "bread")!.usable;
    const before = usable();
    await page.getByRole("link", { name: "Stock" }).click();
    const row = page.getByTestId("ingredient-bread");
    await visible(row);
    await row.getByLabel(/Quantité à sortir/).fill("2");
    await row.getByRole("button", { name: /Sortir/ }).click();
    await visible(page.getByRole("status"));
    await eventually(async () => expect(usable()).toBe(before - 2));

    await page.getByRole("link", { name: "Achats" }).click();
    await count(page.getByRole("link", { name: "Fournisseurs" }), 0); // les comptes fournisseurs restent au gérant
    await page.getByRole("button", { name: "Nouvel achat" }).click();
    await page.getByLabel("Article 1", { exact: true }).selectOption("bread");
    await page.getByLabel("Quantité 1").fill("20");
    await page.getByLabel("Coût total 1").fill("2000");
    await page.getByRole("button", { name: "Enregistrer l'achat" }).click();
    await eventually(async () => expect(usable()).toBe(before - 2 + 20));
    await page.context().close();
  });
});

describe("remises et remboursements", () => {
  it("remise de 20 % sans validation du gérant, puis remboursement direct du ticket avec avoir", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    if (await page.getByText("Ouverture de caisse").isVisible().catch(() => false)) {
      await bill(page, 10000, 2);
      await page.getByRole("button", { name: "Ouvrir la caisse" }).click();
    }
    await page.getByRole("link", { name: "Prise de commande" }).click();
    await page.getByRole("button", { name: /^Burgers/ }).click();
    await page.getByTestId("item-burger").click();
    await page.getByRole("button", { name: "Ajouter à la commande" }).click();
    await hasText(cartTotal(page), "1 700 F");

    await page.getByRole("button", { name: "Remise" }).click();
    await page.getByRole("button", { name: "20 %" }).click();
    await page.getByRole("button", { name: "Client fidèle" }).click();
    await containsText(page.getByTestId("discount-preview"), "nouveau total 1 360 F");
    expect(await page.getByText("un manager devra valider").count()).toBe(0);
    await shot(page, "23-remise");
    await page.getByRole("button", { name: "Appliquer" }).click();
    await hasText(cartTotal(page), "1 360 F");
    await containsText(page.getByTestId("discount-line"), "340 F");

    await page.getByRole("button", { name: /^Encaisser \d/ }).click();
    await page.getByRole("button", { name: "Compte juste" }).click();
    await page.getByRole("button", { name: "Valider le paiement" }).click();
    // plus de validation du gérant : la vente se fait directement
    await containsText(page.getByTestId("receipt"), "Remise");
    await containsText(page.getByTestId("receipt"), "1 360");
    await shot(page, "24-ticket-remise");
    await page.getByRole("button", { name: "Fermer", exact: true }).last().click();

    // remboursement depuis Tickets
    await page.getByRole("link", { name: "Tickets" }).click();
    await page.getByTestId("ticket-row").first().click();
    await page.getByRole("button", { name: "Rembourser", exact: true }).click();
    await containsText(page.getByTestId("refund-total"), "1 360 F");
    await page.getByRole("button", { name: "Erreur de commande" }).click();
    await shot(page, "25-remboursement");
    await page.getByRole("button", { name: /^Rembourser 1 360/ }).click();
    // plus de validation d'un manager : le caissier rembourse directement
    await containsText(page.getByTestId("receipt"), "REMBOURSEMENT");
    await containsText(page.getByTestId("receipt"), "Erreur de commande");
    await page.getByRole("button", { name: "Fermer", exact: true }).last().click();
    await containsText(page.getByTestId("ticket-row").first(), "Remboursé");
    await containsText(page.getByTestId("refund-info"), "AV-");
    await shot(page, "26-ticket-rembourse");
    await page.context().close();
  });
});

describe("panier fixe", () => {
  it("sur un écran peu haut, les totaux et le bouton Encaisser restent visibles ; le menu défile seul", async () => {
    if (!browser) throw new Error("navigateur indisponible");
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 600 } })).newPage();
    await page.goto(`${BASE}/?t=${TOKEN}`);
    await login(page, "Awa", "1111");
    if (await page.getByText("Ouverture de caisse").isVisible().catch(() => false)) {
      await bill(page, 10000, 1);
      await page.getByRole("button", { name: "Ouvrir la caisse" }).click();
    }
    await page.getByRole("link", { name: "Prise de commande" }).click();
    await page.getByRole("button", { name: /^Boissons/ }).click();
    await page.getByTestId("item-coca").click();
    await page.getByTestId("item-fanta").click();
    await page.getByRole("button", { name: /^Burgers/ }).click();
    await page.getByTestId("item-burger").click();
    await page.getByRole("button", { name: "Ajouter à la commande" }).click();
    const inView = async (name: RegExp) => {
      const box = await page.getByRole("button", { name }).boundingBox();
      return box !== null && box.y >= 0 && box.y + box.height <= 600;
    };
    expect(await inView(/^Encaisser \d/)).toBe(true);
    expect(await inView(/^En attente/)).toBe(true);
    // et les articles du panier restent visibles (zone du milieu non réduite à rien)
    const lines = await page.getByTestId("cart").boundingBox();
    expect(lines!.height).toBeGreaterThan(110);
    await shot(page, "27-panier-fixe");
    // la page elle-même ne défile pas : seul le menu (ou le milieu du panier) défile
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1)).toBe(true);
    await page.context().close();
  });
});

describe("paiement avec plusieurs moyens", () => {
  it("Wave + Orange Money + espèces : chaque saisie est calculée, un dépassement est refusé, le ticket détaille tout", async () => {
    const page = await newPage();
    await login(page, "Awa", "1111");
    if (await page.getByText("Ouverture de caisse").isVisible().catch(() => false)) {
      await bill(page, 10000, 2);
      await page.getByRole("button", { name: "Ouvrir la caisse" }).click();
    }
    await page.getByRole("link", { name: "Prise de commande" }).click();
    await page.getByRole("button", { name: /^Burgers/ }).click();
    await page.getByTestId("item-burger").click();
    await page.getByRole("button", { name: "Ajouter à la commande" }).click();
    await hasText(cartTotal(page), "1 700 F");
    await page.getByRole("button", { name: "Sur place" }).click();
    await page.getByPlaceholder("Rechercher un produit").fill("burg");
    await page.getByRole("button", { name: /^Encaisser \d/ }).click();
    const dlg = page.getByRole("dialog", { name: "Encaisser" });
    const type = async (digits: string) => {
      for (const d of digits) await dlg.getByRole("button", { name: d, exact: true }).click();
    };
    // Wave 2 000 sur un total de 1 700 : dépassement refusé (aucun arrondi silencieux)
    await dlg.getByRole("button", { name: "Wave", exact: true }).click();
    await dlg.getByRole("button", { name: "Montant exact Wave" }).click();
    await type("C2000");
    await containsText(dlg.getByRole("alert"), "dépassent le total de 300 F");
    await disabled(dlg.getByRole("button", { name: "Valider le paiement" }));
    // Wave 500
    await type("C500");
    // + Orange Money 400 (le premier chiffre remplace le montant proposé)
    await dlg.getByRole("button", { name: "Orange Money", exact: true }).click();
    await type("400");
    await containsText(dlg.getByRole("button", { name: "Montant Orange Money", exact: true }), "400");
    // espèces : le reste = 1 700 − 500 − 400 = 800 ; le client remet 1 000 → rendre 200
    await containsText(page.getByTestId("cash-rest"), "800 F");
    await dlg.getByRole("button", { name: "Montant remis" }).click();
    await type("1000");
    await containsText(page.getByTestId("change"), "200 F");
    await shot(page, "41-paiement-multiple");
    await page.getByRole("button", { name: "Valider le paiement" }).click();
    const receipt = page.getByTestId("receipt");
    await visible(receipt);
    await containsText(receipt, "Wave");
    await containsText(receipt, "Orange Money");
    await containsText(receipt, "800");
    await containsText(receipt, "200"); // monnaie rendue
    await page.getByRole("button", { name: "Fermer", exact: true }).last().click();
    // le formulaire est remis à zéro après le paiement : panier vide, recherche vidée, service par défaut
    await count(page.getByTestId("cart-line"), 0);
    await disabled(page.getByRole("button", { name: /^Encaisser/ }));
    expect(await page.getByPlaceholder("Rechercher un produit").inputValue()).toBe("");
    expect(await page.getByRole("button", { name: "À emporter" }).getAttribute("aria-pressed")).toBe("true");
    await page.context().close();
  });
});

describe("fermeture sans validation", () => {
  it("le caissier ferme : le Z s'affiche aussitôt, rien n'attend le gérant dans Gestion ; l'ouverture mène à la prise de commande", async () => {
    // les tests précédents ont laissé une caisse ouverte : on la ferme côté serveur pour repartir d'une caisse fermée
    const leftOpen = ctx.db.get<{ id: string }>("SELECT id FROM cash_session WHERE status = 'open'");
    if (leftOpen) ctx.cash.closeAndValidate(leftOpen.id, { countedCash: expectedCash(ctx.cash.loadState(leftOpen.id)!), approvedBy: { userId: "u-fatou", role: "manager" } }, "u-fatou");
    const cashier = await newPage();
    await login(cashier, "Awa", "1111");
    // ouverture : arrivée directe sur la prise de commande, même depuis une autre adresse
    await cashier.goto(`${BASE}/caisse/tickets`);
    await visible(cashier.getByText("Ouverture de caisse"));
    await bill(cashier, 10000, 1);
    await bill(cashier, 5000, 2);
    await cashier.getByRole("button", { name: "Ouvrir la caisse" }).click();
    await visible(cashier.getByPlaceholder("Rechercher un produit"));
    expect(new URL(cashier.url()).pathname).toBe("/caisse");

    await cashier.getByRole("link", { name: "Fermer la caisse" }).click();
    await bill(cashier, 10000, 2);
    await cashier.getByRole("button", { name: "Clôturer la caisse" }).click();
    await containsText(cashier.getByTestId("z-ticket"), "Fermeture validée par");
    await count(cashier.getByRole("button", { name: "Valider (manager)" }), 0);

    // côté gérant : aucune fermeture à valider
    const mgr = await newPage();
    await login(mgr, "Fatou", "1234");
    await mgr.locator('a[href$="/gestion/fermetures"]').click();
    await visible(mgr.getByTestId("pending-approvals"));
    await count(mgr.getByTestId("closure-card"), 0);
    await count(mgr.getByText("Fermetures à valider"), 0);

    await cashier.getByRole("button", { name: "Terminer" }).click();
    await visible(cashier.getByText("Ouverture de caisse"));
    await mgr.context().close();
    await cashier.context().close();
  });
});
