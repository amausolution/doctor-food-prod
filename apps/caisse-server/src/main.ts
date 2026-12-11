import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CloudService, installBackup, restoreFromCloud, setAsideDatabase } from "./cloud.js";
import { createContext } from "./context.js";
import { isSeeded, seedDemo } from "./seed.js";
import { buildServer, isPrivateIp, lanAddresses } from "./server.js";

const arg = (name: string, def?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : (process.env[`FF_${name.toUpperCase()}`] ?? def);
};

const here = dirname(fileURLToPath(import.meta.url));
// Même emplacement que le programme Windows (Tauri) : le poste caisse et la PWA, lancés à la main ou par le programme, partagent
// ainsi toujours la même base par défaut (sinon la PWA ne verrait aucune vente). `--db` pour en choisir une autre.
const appData = process.platform === "win32" ? (process.env.APPDATA ?? homedir()) : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
const dbPath = resolve(arg("db", join(appData, "sn.fastfood.caisse", "caisse.sqlite"))!);
mkdirSync(dirname(dbPath), { recursive: true });
const mode = (["desktop", "pwa", "all"].includes(arg("mode", "all")!) ? arg("mode", "all") : "all") as "desktop" | "pwa" | "all";
const defaultPort = mode === "pwa" ? 4781 : 4780;
const portWanted = arg("port");
const free = (p: number) =>
  new Promise<boolean>((ok) => {
    const t = createServer().once("error", () => ok(false)).once("listening", () => t.close(() => ok(true)));
    t.listen(p, "127.0.0.1");
  });
// Port demandé explicitement : on le respecte. Sinon 4780, ou le suivant libre (une autre caisse peut déjà tourner).
let port = Number(portWanted ?? defaultPort);
if (portWanted === undefined) {
  for (let i = 0; i < 20 && !(await free(port)); i++) port++;
  if (port !== defaultPort) console.log(`Le port ${defaultPort} est déjà utilisé (une autre instance est ouverte ?) : utilisation du port ${port}.`);
}
const webDir = resolve(arg("web", join(here, "../../web/dist"))!);
// Poste caisse (programme Windows) : un jeton neuf à chaque lancement, imposé par le programme. PWA du gérant : jeton CONSERVÉ d'un
// lancement à l'autre (dans la base), sinon le téléphone, enregistré avec l'ancien jeton, ne pourrait plus se connecter après chaque redémarrage.
let launchToken = arg("token") ?? randomBytes(16).toString("hex");
const tokenImposed = arg("token") !== undefined;

// Restauration sur un nouveau PC : `--restore-cloud https://api.exemple.com --code ABCD2345` remplace la base locale par la dernière sauvegarde en ligne.
const restoreUrl = arg("restore-cloud");
if (restoreUrl) {
  const code = arg("code");
  if (!code) {
    console.error("Indiquez le code d'appairage donné par l'administrateur : --code XXXXXXXX");
    process.exit(2);
  }
  try {
    const r = await restoreFromCloud(restoreUrl, code, dbPath, fetch, arg("key"));
    console.log(`Base restaurée depuis « ${r.restoredFrom} » (${Math.round(r.bytes / 1024)} Ko). L'ancienne base, s'il y en avait une, est conservée à côté. Relancez la caisse.`);
    process.exit(0);
  } catch (e) {
    console.error(`Restauration impossible : ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

// `--demo` : données de démonstration au premier lancement (essais, tests). Sans cela, l'assistant d'installation s'affiche.
const demo = process.argv.includes("--demo") || process.env.FF_DEMO === "1";
const lanWanted = mode !== "pwa" && arg("lan", "0") === "1"; // écran de cuisine retiré : accès tablette coupé, sauf `--lan 1`
let lanPortWanted = Number(arg("lan-port", "4790"));
const lanFree = (p: number) =>
  new Promise<boolean>((ok) => {
    const t = createServer().once("error", () => ok(false)).once("listening", () => t.close(() => ok(true)));
    t.listen(p, "0.0.0.0");
  });
const host = arg("host", "127.0.0.1")!;
const open = host !== "127.0.0.1";

interface Running {
  stop: () => Promise<void>;
}

/** Ouvre la base et démarre les serveurs. Rappelé tel quel après une restauration (la base a alors été remplacée). */
async function boot(first: boolean): Promise<Running> {
  // PWA et poste caisse peuvent partager le même fichier de base : chacun a son identité d'appareil (horloge et numérotation distinctes)
  const ctx = createContext({ dbPath, deviceId: mode === "pwa" ? "manager-1" : "pos-1" });
  if (demo && !isSeeded(ctx)) {
    seedDemo(ctx);
    console.log("Première ouverture : données de démonstration créées (comptes : Awa 1111, Moussa 2222, Fatou 1234 manager, Ibrahima 3333 cuisine).");
  } else if (!isSeeded(ctx) && mode !== "pwa") console.log("Première ouverture : l'assistant d'installation va s'afficher.");
  if (mode === "pwa" && isSeeded(ctx)) ctx.db.run("INSERT OR IGNORE INTO device (id, establishment_id, name, kind, paired_at) VALUES ('manager-1', 'e1', 'Gestion (PWA)', 'manager', ?)", [new Date().toISOString()]);

  if (mode === "pwa" && !tokenImposed) {
    const row = ctx.db.get<{ value: string }>("SELECT value FROM config WHERE key = 'pwa_token'");
    if (row) launchToken = row.value;
    else ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('pwa_token', ?, 1, ?, 'system')", [launchToken, new Date().toISOString()]);
  }

  // Cuisine sur tablette : un second accès, ouvert au réseau local du restaurant (sans internet), limité à l'écran de cuisine.
  // Retiré par défaut avec l'écran de cuisine ; `--lan 1` pour le rouvrir.
  let lan: { port: number; token: string } | undefined;
  let kitchenApp: Awaited<ReturnType<typeof buildServer>> | null = null;
  if (lanWanted) {
    const row = ctx.db.get<{ value: string }>("SELECT value FROM config WHERE key = 'lan_token'");
    const token = row?.value ?? randomBytes(16).toString("hex");
    if (!row) ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('lan_token', ?, 1, ?, 'system')", [token, new Date().toISOString()]);
    let lp = lanPortWanted;
    for (let i = 0; i < 10 && !(await lanFree(lp)); i++) lp++;
    kitchenApp = await buildServer(ctx, {
      mode: "kitchen",
      launchToken: token,
      webDir,
      // Hôte = une adresse IP privée (pas de nom de domaine : pas de DNS rebinding) et client du réseau local uniquement
      hostAllowed: (h) => isPrivateIp(h.replace(/:\d+$/, "")) || h.startsWith("localhost"),
      clientAllowed: isPrivateIp,
    });
    try {
      await kitchenApp.listen({ host: "0.0.0.0", port: lp });
      lan = { port: lp, token };
      lanPortWanted = lp; // au redémarrage, on reprend le même port
      if (first) console.log(`Cuisine sur tablette (réseau local) : port ${lp}`);
    } catch (e) {
      kitchenApp = null;
      console.log(`Cuisine sur tablette indisponible : ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Sauvegarde locale + copie en ligne + synchronisation (le poste caisse les exécute ; la PWA peut en lire l'état et appairer, même base).
  const cloud = new CloudService(ctx, dbPath);
  // `--host 0.0.0.0` : essai de la PWA sur un téléphone du même Wi-Fi. Réseau privé uniquement, jamais d'internet.
  let running: Running;
  const app = await buildServer(ctx, {
    mode,
    launchToken,
    webDir,
    ...(open ? { hostAllowed: (h: string) => isPrivateIp(h.replace(/:\d+$/, "")) || h.startsWith("localhost"), clientAllowed: isPrivateIp } : { allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`] }),
    ...(lan ? { lan } : {}),
    cloud,
    // Assistant de premier lancement (poste caisse) : la restauration ferme la base, installe la sauvegarde et redémarre le serveur
    ...(mode !== "pwa"
      ? {
          setup: {
            requireConnection: !demo && process.env.FF_OFFLINE_SETUP !== "1", // installation impossible sans connexion au serveur (FF_OFFLINE_SETUP=1 : essais locaux)
            restore: async (f) => {
              await running.stop();
              installBackup(dbPath, f);
              running = await boot(false);
              console.log(`Base restaurée depuis « ${f.name} ».`);
            },
            reset: async () => {
              await running.stop();
              const kept = setAsideDatabase(dbPath);
              running = await boot(false);
              console.log(`Caisse remise à zéro. Ancienne base gardée : ${kept ?? "aucune"}.`);
            },
          },
        }
      : {}),
  });
  await app.listen({ host, port });
  if (mode !== "pwa" && arg("cloud", "1") !== "0") cloud.start();
  running = {
    stop: async () => {
      cloud.stop();
      await app.close();
      await kitchenApp?.close();
      ctx.db.close();
    },
  };
  if (first) {
    console.log(`Caisse prête : http://127.0.0.1:${port}/?t=${launchToken}`);
    if (open) for (const ip of lanAddresses()) console.log(`Sur le téléphone (même Wi-Fi) : http://${ip}:${port}/?t=${launchToken}`);
    console.log(`Base : ${dbPath}`);
  }
  return {
    stop: async () => running.stop(),
  };
}
await boot(true);

// Garde-fou : lancé par le programme Windows, le serveur s'arrête si ce programme disparaît (fermeture brutale, plantage,
// Ctrl+C du mode développement). Sans cela un « node.exe » orphelin garderait le port et bloquerait la prochaine compilation.
const parentPid = Number(arg("parent-pid", "0"));
if (parentPid > 0) {
  setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      console.log("Le programme de la caisse est fermé : arrêt du serveur local.");
      process.exit(0);
    }
  }, 2000);
}
