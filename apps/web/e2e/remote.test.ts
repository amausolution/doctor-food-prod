import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { findPhp } from "../../../scripts/php-find.mjs";
import { CloudService } from "../../caisse-server/src/cloud.js";
import { createContext } from "../../caisse-server/src/context.js";
import { seedDemo } from "../../caisse-server/src/seed.js";
import { buildServer } from "../../caisse-server/src/server.js";

/** La PWA du gérant « partout » : site statique distinct + vrai serveur Laravel + vraie caisse qui publie. Connexion avec 2FA incluse. */
const here = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(here, "../../server-laravel");
const found = findPhp();
const hasPhp = found !== null && existsSync(join(SERVER_DIR, "vendor/autoload.php")) && existsSync(join(here, "../dist/index.html"));
const PHP = found?.path ?? "php";

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = netServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });
function b32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of s) bits += A.indexOf(ch).toString(2).padStart(5, "0");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}
function totp(secret: string, step: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", b32(secret)).update(msg).digest();
  const o = h[19]! & 0x0f;
  return String((((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!) % 1_000_000).padStart(6, "0");
}
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".woff": "font/woff" };

describe.skipIf(!hasPhp)("PWA du gérant à distance (e2e)", () => {
  let dir: string;
  let php: ChildProcess;
  let site: Server;
  let browser: Browser | null = null;
  let siteUrl: string;
  let apiUrl: string;
  let ctxRef: ReturnType<typeof createContext>;
  let cloudRef: CloudService;
  let caisseCall: (url: string, body: unknown, session?: string) => Promise<Record<string, any>>;
  let awaToken: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ff-remote-e2e-"));
    const file = join(dir, "app.sqlite");
    writeFileSync(file, "");
    const apiPort = await freePort();
    const sitePort = await freePort();
    siteUrl = `http://127.0.0.1:${sitePort}`;
    const env = { ...process.env, DB_CONNECTION: "sqlite", DB_DATABASE: file, APP_ENV: "production", APP_DEBUG: "false", APP_KEY: `base64:${randomBytes(32).toString("base64")}`, CACHE_STORE: "database", SESSION_DRIVER: "array", QUEUE_CONNECTION: "sync", LOG_CHANNEL: "stderr", LOG_LEVEL: "critical", HASH_DRIVER: "argon2id", CORS_ORIGINS: siteUrl, TRUSTED_PROXIES: "" };
    const inst = spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:install", "--admin-user=patron", "--admin-pass=Cheval-agrafe-batterie-42", "--no-interaction"], { encoding: "utf8", env, cwd: SERVER_DIR });
    if (inst.status !== 0) throw new Error(inst.stderr + inst.stdout);
    php = spawn(PHP, ["-S", `127.0.0.1:${apiPort}`, "-t", join(SERVER_DIR, "public")], { stdio: "ignore", env: { ...env, PHP_CLI_SERVER_WORKERS: "4" }, cwd: SERVER_DIR });
    const api = `http://127.0.0.1:${apiPort}`;
    apiUrl = api;
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(api + "/health")).ok) break;
      } catch {
        /* pas prêt */
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    // site statique : la PWA compilée + remote.json (c'est ce que le déploiement installe sur l'hébergement)
    const dist = join(here, "../dist");
    site = httpServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      if (path === "/remote.json") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ remoteApi: api }));
      let f = join(dist, path);
      if (!f.startsWith(dist) || !existsSync(f) || !extname(f)) f = join(dist, "index.html");
      res.writeHead(200, { "content-type": MIME[extname(f)] ?? "application/octet-stream" }).end(readFileSync(f));
    });
    await new Promise<void>((r) => site.listen(sitePort, "127.0.0.1", r));
    // la caisse (avec des ventes) publie vers ce serveur
    const code = spawnSync(PHP, [join(SERVER_DIR, "artisan"), "fastfood:pairing-code", "pos"], { encoding: "utf8", env, cwd: SERVER_DIR }).stdout.trim().split("\n")[0]!.trim();
    const ctx = createContext({ dbPath: join(dir, "caisse.sqlite") });
    seedDemo(ctx, { menu: "test" });
    const cloud = new CloudService(ctx, join(dir, "caisse.sqlite"));
    ctxRef = ctx;
    cloudRef = cloud;
    const app = await buildServer(ctx, { mode: "desktop", launchToken: "t", allowedHosts: ["127.0.0.1:4780"], cloud });
    const call = async (url: string, body: unknown, session?: string) => (await app.inject({ method: "POST", url, headers: { host: "127.0.0.1:4780", "x-launch-token": "t", ...(session ? { "x-session": session } : {}) }, payload: body as object })).json() as Record<string, any>;
    await cloud.pair(api, code);
    const awa = (await call("/api/login", { userId: "u-awa", pin: "1111" })).token as string;
    await call("/api/session/open", { openingFloat: 20000 }, awa);
    caisseCall = call;
    awaToken = awa;
    await call("/api/orders/sell", { cart: [{ itemId: "burger", qty: 2 }], serviceType: "takeaway", payments: [{ method: "cash", amount: 3400, tendered: 5000 }] }, awa);
    await cloud.publishNow(true);
    for (const c of [{}, { channel: "chrome" }, { executablePath: "/opt/pw-browsers/chromium" }] as Parameters<typeof chromium.launch>[0][]) {
      try {
        browser = await chromium.launch({ ...c, args: ["--no-sandbox"] });
        break;
      } catch {
        /* suivant */
      }
    }
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    site?.close();
    php?.kill();
    // Windows garde parfois le fichier SQLite verrouillé un instant : on réessaie, et un dossier temporaire restant n'est pas une erreur de test
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        /* le dossier temporaire sera nettoyé par le système */
      }
    }
  });

  it("le gérant s'inscrit au 2FA, se connecte depuis un autre site et voit le direct, les tickets et la lecture seule", async () => {
    if (!browser) return;
    const page = await (await browser.newContext({ viewport: { width: 390, height: 800 } })).newPage();
    await page.goto(siteUrl);
    await page.getByText("Powered by AMA Universal Solution").waitFor({ timeout: 10_000 }); // signature sur l'écran de connexion
    await page.getByLabel("Identifiant").fill("patron");
    await page.getByLabel("Mot de passe").fill("Cheval-agrafe-batterie-42");
    await page.getByRole("button", { name: "Continuer" }).click();
    // double authentification facultative : le mot de passe suffit tant qu'elle n'est pas activée
    await page.getByText(/En direct · mis à jour/).waitFor({ timeout: 15_000 });
    // le gérant l'active depuis « Mon compte »
    await page.getByRole("button", { name: "Mon compte" }).click();
    await page.getByRole("button", { name: "Activer la double authentification" }).click();
    const secret = (await page.getByText(/Ou saisissez cette clé/).innerText()).split(":")[1]!.trim();
    const step = Math.floor(Date.now() / 30_000);
    await page.getByLabel("Code à 6 chiffres").fill(totp(secret, step));
    await page.getByRole("button", { name: "Activer", exact: true }).click();
    await page.getByText(/Double authentification activée/).waitFor({ timeout: 10_000 });
    // reconnexion : le code est maintenant demandé
    await page.getByRole("button", { name: "Se déconnecter" }).click();
    await page.getByLabel("Identifiant").fill("patron");
    await page.getByLabel("Mot de passe").fill("Cheval-agrafe-batterie-42");
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Entrer" }).waitFor();
    await page.getByLabel("Code à 6 chiffres").fill(totp(secret, step + 1));
    await page.getByLabel("Faire confiance à cet appareil pendant 30 jours").check();
    await page.getByRole("button", { name: "Entrer" }).click();
    // tableau de bord à distance : les ventes de la caisse
    await page.getByText(/En direct · mis à jour/).waitFor({ timeout: 15_000 });
    await page.goto(`${siteUrl}/gestion/direct`);
    await page.getByText("Awa").first().waitFor({ timeout: 15_000 });
    expect(page.url()).toContain("/#/gestion/direct"); // adresse en « # » : l'actualisation ne dépend pas du serveur web
    await page.reload();
    await page.getByText("Awa").first().waitFor({ timeout: 15_000 });
    await page.goto(`${siteUrl}/gestion/tickets`);
    await page.getByText(/3[  ]?400/).first().waitFor({ timeout: 15_000 });
    // sur téléphone, le bouton ⚙ ouvre les réglages (enregistrés sur le serveur)
    await page.getByRole("button", { name: "Réglages" }).click();
    await page.getByRole("button", { name: "Comment ça marche ?" }).click(); // l'explication est dans la bulle d'aide ⓘ
    await page.getByText(/enregistrés sur le serveur/).waitFor({ timeout: 10_000 });
    // le menu, le stock, l'équipe et les réglages se gèrent en ligne
    expect(await page.getByText("Équipe").count()).toBeGreaterThan(0);
    // le gérant crée un article de stock EN LIGNE : il apparaît tout de suite, puis la caisse le reçoit à sa synchronisation
    await page.goto(`${siteUrl}/gestion/stock`);
    await page.getByRole("button", { name: "+ Nouvel article" }).click();
    await page.getByLabel("Nom de l'article").fill("Sauce piquante");
    await page.getByLabel("Seuil minimum").fill("500");
    await page.getByRole("button", { name: "Ajouter l'article" }).click();
    await page.getByText("Sauce piquante").first().waitFor({ timeout: 15_000 }).catch(async (e) => { throw new Error(e.message + (await page.locator("body").innerText())); });
    expect(ctxRef.stock.listItems().some((i) => i.name === "Sauce piquante")).toBe(false); // la caisse ne l'a pas encore
    await cloudRef.syncNow();
    const recu = ctxRef.stock.listItems().find((i) => i.name === "Sauce piquante");
    expect(recu?.minQty).toBe(500);
    // réception de marchandises saisie EN LIGNE : le stock en ligne monte aussitôt (calculé par le serveur), la caisse reçoit l'entrée
    await page.getByRole("button", { name: "Réception de marchandises" }).click();
    await page.getByLabel("Article").fill("sauce piq");
    await page.getByRole("option", { name: "Sauce piquante (g)" }).click();
    await page.getByLabel("Quantité reçue (en unité de base)").fill("1000");
    await page.getByLabel("Coût total payé (FCFA)").fill("2000");
    await page.getByLabel("Date limite (DLC)").fill("2099-05-31");
    await page.getByText("31 mai 2099").waitFor(); // la date s'affiche en clair dans le champ
    await page.getByRole("button", { name: "Enregistrer la réception" }).click();
    await page.getByText(/1[  ]000 g/).first().waitFor({ timeout: 15_000 });
    await cloudRef.syncNow();
    expect(ctxRef.stock.listItems().find((i) => i.name === "Sauce piquante")).toMatchObject({ qty: 1000, value: 2000 });
    // le prix d'un produit change en ligne : la caisse l'applique, les tickets déjà faits ne bougent pas
    await page.goto(`${siteUrl}/gestion/menu`);
    await page.getByText("Burger").first().waitFor({ timeout: 15_000 });
    const burger = ctxRef.catalog.load().items.find((i) => i.id === "burger")!;
    const token = (await page.evaluate(() => JSON.parse(localStorage.getItem("remoteAuth")!).access)) as string;
    const put = await fetch(`${apiUrl}/admin/catalog/items/burger`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ value: { ...burger, price: burger.price + 300 } }) });
    expect(put.status).toBe(200);
    await cloudRef.syncNow();
    expect(ctxRef.catalog.load().items.find((i) => i.id === "burger")!.price).toBe(burger.price + 300);
    // création d'un article avec sa recette EN LIGNE, depuis l'écran Menu : accepté, la caisse le reçoit avec sa recette
    await page.reload();
    await page.getByText("Burger").first().waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "+ Nouvel article" }).first().click();
    await page.getByLabel("Nom de l'article").fill("Wrap piquant");
    await page.getByLabel("Prix").fill("2500");
    await page.getByRole("button", { name: "+ Ingrédient" }).click();
    await page.getByLabel("Ingrédient", { exact: true }).fill("sauce piq");
    await page.getByRole("option", { name: "Sauce piquante", exact: true }).click();
    await page.getByLabel("Quantité par portion").fill("30");
    await page.getByRole("button", { name: "Créer l'article" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 10_000 }).catch(async (e) => { throw new Error(e.message + (await page.locator("body").innerText())); });
    await cloudRef.syncNow();
    const wrap = ctxRef.catalog.load().items.find((i) => i.name === "Wrap piquant")!;
    expect(wrap.recipeId).toBeTruthy();
    expect(JSON.parse(ctxRef.db.get<{ lines: string }>("SELECT lines FROM recipe WHERE id = ?", [wrap.recipeId!])!.lines)).toEqual([{ stockItemId: recu!.id, qty: 30 }]);
    // modification d'un article qui a déjà une recette venue de la caisse (le burger) : enregistrée sans refus
    await page.getByRole("button", { name: `Actions pour ${burger.name}`, exact: true }).first().click();
    await page.getByRole("button", { name: `Modifier ${burger.name}`, exact: true }).click();
    await page.getByRole("button", { name: "+ Ingrédient" }).click();
    await page.getByLabel("Ingrédient", { exact: true }).last().fill("sauce piq");
    await page.getByRole("option", { name: "Sauce piquante", exact: true }).click();
    await page.getByLabel("Quantité par portion").last().fill("15");
    await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 10_000 }).catch(async (e) => { throw new Error(e.message + (await page.locator("body").innerText()).slice(-1500)); });
    await cloudRef.syncNow();
    const bRec = ctxRef.catalog.load().items.find((i) => i.id === "burger")!.recipeId!;
    expect(JSON.parse(ctxRef.db.get<{ lines: string }>("SELECT lines FROM recipe WHERE id = ?", [bRec])!.lines)).toContainEqual({ stockItemId: recu!.id, qty: 15 });
    // nouveau code d'appairage sans SSH (admin)
    await page.goto(`${siteUrl}/gestion/appareils`);
    await page.getByRole("button", { name: "Générer un code" }).click();
    await page.getByTestId("pairing-code").waitFor({ timeout: 5000 }).catch(async (e) => { throw new Error(e.message + (await page.locator("body").innerText())); });
    expect((await page.getByTestId("pairing-code").innerText()).split("\n")[0]).toMatch(/^[A-Z0-9]{8}$/);
    // réglages enregistrés en ligne avec peu de champs : la page Réglages s'affiche quand même (pas de plantage)
    const errs: string[] = [];
    page.on("pageerror", (e) => errs.push(e.message));
    const cfg = await fetch(`${apiUrl}/admin/config`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ settings: { establishment: { name: "Chez Test" } } }) });
    expect(cfg.status).toBe(200);
    await page.goto(`${siteUrl}/gestion/reglages`);
    await page.getByText("Chez Test").first().waitFor({ timeout: 15_000 }).catch(async (e) => { throw new Error(e.message + errs.join("|") + (await page.locator("body").innerText())); });
    expect(errs).toEqual([]);
    // Réglages : tous les appareils reliés ; la cloche annonce l'arrivée de la caisse (appairage, première synchronisation)
    await page.getByTestId("device-row").first().waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("connected-devices").innerText()).toMatch(/Caisse/);
    await page.getByRole("button", { name: /Notifications/ }).click();
    await page.getByText(/Nouvel appareil relié/).first().waitFor({ timeout: 15_000 });
    // l'administrateur coupe à distance une session, puis désactive le compte en ligne
    const adm = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const cu = await fetch(`${apiUrl}/admin/users`, { method: "POST", headers: adm, body: JSON.stringify({ username: "cuisine1", role: "kitchen", password: "Cheval-agrafe-batterie-42" }) });
    expect(cu.status).toBe(201);
    const cuLogin = () => fetch(`${apiUrl}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/605.1" }, body: JSON.stringify({ username: "cuisine1", password: "Cheval-agrafe-batterie-42" }) });
    const k1 = (await (await cuLogin()).json()) as { accessToken: string; refreshToken: string };
    await page.goto(`${siteUrl}/gestion/appareils`);
    const srow = page.getByTestId("session-row").filter({ hasText: "cuisine1" });
    await srow.getByText(/iPhone/).waitFor({ timeout: 10_000 });
    page.once("dialog", (d) => void d.accept());
    await srow.getByRole("button", { name: "Déconnecter" }).click();
    await srow.waitFor({ state: "detached", timeout: 10_000 });
    expect((await fetch(`${apiUrl}/me`, { headers: { Authorization: `Bearer ${k1.accessToken}` } })).status).toBe(401);
    const rf = await fetch(`${apiUrl}/auth/refresh`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshToken: k1.refreshToken }) });
    expect((await rf.json()).error.code).toBe("SESSION_REVOKED");
    await page.goto(`${siteUrl}/gestion/equipe`);
    await page.getByTestId("online-accounts").waitFor({ timeout: 10_000 });
    await page.getByRole("switch", { name: "Désactiver le compte en ligne cuisine1" }).click();
    await page.getByRole("dialog", { name: /Désactiver cuisine1/ }).getByRole("button", { name: "Désactiver" }).click();
    await page.getByRole("switch", { name: "Activer le compte en ligne cuisine1", exact: true }).waitFor({ timeout: 10_000 });
    expect((await cuLogin()).status).toBe(401);
    // appareil de confiance : après une déconnexion, le mot de passe suffit (plus de code) ; la liste le signale, l'admin peut retirer la confiance
    await page.goto(`${siteUrl}/gestion/appareils`);
    await page.getByTestId("session-row").filter({ hasText: "De confiance" }).waitFor({ timeout: 10_000 });
    await page.evaluate(() => localStorage.removeItem("remoteAuth"));
    await page.goto(siteUrl);
    await page.getByLabel("Identifiant").fill("patron");
    await page.getByLabel("Mot de passe").fill("Cheval-agrafe-batterie-42");
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByText(/En direct · mis à jour/).waitFor({ timeout: 15_000 });
    await page.goto(`${siteUrl}/gestion/appareils`);
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Retirer la confiance" }).first().click();
    await page.getByRole("button", { name: "Retirer la confiance" }).waitFor({ state: "detached", timeout: 10_000 });
    // rechargement : on reste connecté
    await page.reload();
    await page.getByText(/En direct · mis à jour/).waitFor({ timeout: 15_000 });

    // une dépense validée à distance ne réapparaît pas quand on actualise la page (même si la caisse ne l'a pas encore appliquée)
    const sid = ctxRef.db.get<{ id: string }>("SELECT id FROM cash_session WHERE closed_at IS NULL ORDER BY opened_at DESC")!.id;
    ctxRef.cash.addMovement(sid, { kind: "out", amount: 1200, reason: "Glaçons", by: { userId: "u-awa", role: "cashier" } });
    await cloudRef.publishNow(false);
    await page.goto(`${siteUrl}/gestion/fermetures`);
    await page.getByTestId("pending-movement").filter({ hasText: "Glaçons" }).getByRole("button", { name: "Valider" }).click();
    await page.getByTestId("pending-movement").filter({ hasText: "Glaçons" }).waitFor({ state: "detached", timeout: 10_000 });
    await page.reload();
    await page.getByText(/Sorties d'espèces à valider/).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    expect(await page.getByTestId("pending-movement").filter({ hasText: "Glaçons" }).count()).toBe(0);
    await cloudRef.applyCommands();

    // l'administrateur se donne un accès à la caisse (code PIN) : il apparaît ensuite parmi les opérateurs du poste
    await page.goto(`${siteUrl}/gestion/equipe`);
    await page.getByTestId("admin-caisse-hint").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Créer mon accès à la caisse" }).click();
    await page.getByLabel("Code PIN").fill("2468");
    await page.getByRole("button", { name: /Créer|Enregistrer/ }).last().click();
    await page.getByTestId("admin-caisse-hint").waitFor({ state: "detached", timeout: 10_000 });
    await page.getByTestId("admin-protected").waitFor({ timeout: 10_000 }); // le compte administrateur est protégé : pas d'interrupteur
    expect(await page.getByRole("switch", { name: /Désactiver Administrateur/ }).count()).toBe(0);
    await cloudRef.syncNow();
    expect(ctxRef.db.get<{ role: string; access: string }>("SELECT role, access FROM app_user WHERE role = 'admin'")).toMatchObject({ role: "admin" });

    // l'écran de cuisine est retiré : plus de carte « Écran de cuisine en ligne » dans les réglages
    await page.goto(`${siteUrl}/gestion/reglages`);
    await page.getByTestId("account-link").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("kitchen-links").count()).toBe(0);

    // plus de validation du gérant : la caissière ouvre le tiroir seule
    expect(await caisseCall("/api/session/no-sale", { reason: "Monnaie" }, awaToken)).toHaveProperty("state");

    // responsive : aucune page ni fenêtre ne déborde sur le côté, du petit téléphone à l'ordinateur
    const overflow = () =>
      page.evaluate(() => {
        const W = window.innerWidth;
        const vis = (e: Element) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden" && getComputedStyle(e).display !== "none";
        const wide = [...document.querySelectorAll("body *")].filter((e) => vis(e) && e.getBoundingClientRect().right > W + 1).slice(0, 4).map((e) => `${e.tagName.toLowerCase()}:${(e.textContent || "").trim().slice(0, 20)}`);
        return { sw: document.documentElement.scrollWidth, W, wide };
      });
    for (const w of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width: w, height: w < 500 ? 568 : 800 });
      for (const pg of ["", "/direct", "/tickets", "/stock", "/achats", "/fournisseurs", "/menu", "/equipe", "/fermetures", "/sessions", "/mobile", "/reglages", "/compte", "/appareils"]) {
        await page.goto(`${siteUrl}/gestion${pg}`);
        await page.getByText(/En direct · mis à jour/).waitFor({ timeout: 15_000 });
        const o = await overflow();
        expect([`${w}px ${pg || "/"}`, o.sw <= o.W + 1, o.wide]).toEqual([`${w}px ${pg || "/"}`, true, []]);
      }
      // fenêtres de saisie
      for (const [pg, label] of [["/stock", "+ Nouvel article"], ["/stock", "Réception de marchandises"], ["/achats", "Nouvel achat"], ["/menu", "+ Nouvel article"]] as const) {
        await page.goto(`${siteUrl}/gestion${pg}`);
        await page.getByRole("button", { name: label }).first().click();
        const o = await overflow();
        expect([`${w}px fenêtre ${label}`, o.sw <= o.W + 1, o.wide]).toEqual([`${w}px fenêtre ${label}`, true, []]);
        await page.keyboard.press("Escape");
      }
    }

    // l'administrateur change son propre mot de passe (l'actuel est demandé) ; sa session reste ouverte
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${siteUrl}/gestion`);
    await page.getByRole("button", { name: "Mon compte" }).click(); // bouton de l'en-tête
    await page.getByRole("heading", { name: "Mon compte" }).waitFor({ timeout: 10_000 });
    await page.getByLabel("Mot de passe actuel").fill("Cheval-agrafe-batterie-42");
    await page.getByLabel("Nouveau mot de passe", { exact: true }).fill("Tortue-lampadaire-violon-77");
    await page.getByLabel("Confirmer le nouveau mot de passe").fill("Tortue-lampadaire-violon-77");
    await page.getByRole("button", { name: "Changer mon mot de passe" }).click();
    await page.getByText(/Mot de passe changé/).waitFor({ timeout: 10_000 });
    const relog = (password: string) => fetch(`${apiUrl}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "patron", password }) });
    expect((await relog("Cheval-agrafe-batterie-42")).status).toBe(401);
    // double authentification sur un autre téléphone : le QR code se réaffiche avec le mot de passe
    await page.getByLabel("Mot de passe (pour afficher le QR code)").fill("Tortue-lampadaire-violon-77");
    await page.getByRole("button", { name: "Afficher le QR code" }).click();
    await page.getByAltText("QR code de double authentification").waitFor({ timeout: 10_000 });
    await page.goto(`${siteUrl}/gestion/direct`);
    await page.getByText(/En direct · mis à jour/).waitFor({ timeout: 15_000 });
    // l'administrateur change son identifiant de connexion (mot de passe redemandé)
    await page.goto(`${siteUrl}/gestion/compte`);
    const uc = page.getByTestId("username-change");
    await page.getByRole("button", { name: /^Nouvelle clé/ }).click();
    expect(await page.getByTestId("totp-renew").getByRole("button", { name: "Changer la clé" }).isDisabled()).toBe(true); // mot de passe demandé
    await uc.getByLabel("Nouvel identifiant").fill("Chef.Resto");
    await uc.getByLabel("Mot de passe (pour confirmer)").fill("Tortue-lampadaire-violon-77");
    await uc.getByRole("button", { name: "Changer mon identifiant" }).click();
    await uc.getByText("connectez-vous désormais avec « chef.resto »").waitFor({ timeout: 10_000 });
    expect((await fetch(`${apiUrl}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "patron", password: "Tortue-lampadaire-violon-77" }) })).status).toBe(401);
    const relogNew = await fetch(`${apiUrl}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "chef.resto", password: "Tortue-lampadaire-violon-77" }) });
    expect(((await relogNew.json()) as { error: { code: string } }).error.code).toMatch(/TOTP/); // bon identifiant et mot de passe : reste le code à 6 chiffres
    // remise à zéro avant la production (administrateur) : l'équipe et les caisses partent, l'admin et le menu restent
    await page.goto(`${siteUrl}/gestion/reglages`);
    const rz = page.getByTestId("reset-all");
    await rz.getByLabel("Mot de passe").fill("Tortue-lampadaire-violon-77");
    await rz.getByLabel("Tapez REMISE A ZERO pour confirmer").fill("REMISE A ZERO");
    await rz.getByRole("button", { name: "Tout effacer sauf les comptes" }).click();
    await page.getByText("Remise à zéro faite.").waitFor({ timeout: 15_000 });
    const tokAfter = (await page.evaluate(() => JSON.parse(localStorage.getItem("remoteAuth")!).access)) as string;
    const usersAfter = await (await fetch(`${apiUrl}/admin/users`, { headers: { Authorization: `Bearer ${tokAfter}` } })).json();
    expect((usersAfter.users as { username: string }[]).map((u) => u.username)).toContain("chef.resto"); // les comptes sont gardés
    const catAfter = await (await fetch(`${apiUrl}/admin/catalog`, { headers: { Authorization: `Bearer ${tokAfter}` } })).json();
    expect([catAfter.items.length, catAfter.categories.length]).toEqual([0, 0]); // par défaut le menu est effacé aussi

    // bouton « Se déconnecter » visible même sur téléphone : retour à l'écran de connexion
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole("button", { name: "Se déconnecter" }).first().click();
    await page.getByLabel("Identifiant").waitFor({ timeout: 10_000 });
    expect(await page.evaluate(() => localStorage.getItem("remoteAuth"))).toBeNull();
  }, 150_000);
});
