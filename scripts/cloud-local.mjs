#!/usr/bin/env node
// Serveur Laravel de ESSAI sur votre ordinateur (base SQLite dans .data/cloud-local) pour tester la sauvegarde et la synchronisation
// sans Infomaniak :
//   pnpm cloud:local          → démarre le serveur sur http://127.0.0.1:8088 (laisser cette fenêtre ouverte)
//   MySQL (ex. Laragon, base « dr-food » déjà créée) :  pnpm cloud:local --mysql dr-food     (utilisateur root, sans mot de passe, 127.0.0.1:3306)
//        autre réglage : variables MYSQL_USER, MYSQL_PASS, MYSQL_HOST, MYSQL_PORT
//   pnpm cloud:code           → affiche un code d'appairage (15 min, usage unique) — dans une autre fenêtre
// Aucune donnée réelle : ce serveur est jetable (supprimez .data/cloud-local pour repartir de zéro).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findPhp } from "./php-find.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = join(root, "apps/server-laravel");
const dir = join(root, ".data/cloud-local");
const port = process.env.CLOUD_PORT ?? "8088";
const php = findPhp();
if (!php) {
  console.error("✘ PHP 8.3 introuvable (Laragon : « Démarrer tout » puis terminal Laragon ; ou PHP_BIN=chemin\\php.exe).");
  process.exit(1);
}
if (!existsSync(join(server, "vendor/autoload.php"))) {
  console.error("✘ Dépendances PHP absentes : lancez d'abord  pnpm server:install");
  process.exit(1);
}
mkdirSync(dir, { recursive: true });
const dbFile = join(dir, "app.sqlite");
const keyFile = join(dir, "app.key");
const mi = process.argv.indexOf("--mysql");
const mysqlDb = mi >= 0 ? process.argv[mi + 1] : process.env.CLOUD_MYSQL_DB;
if (!mysqlDb && !existsSync(dbFile)) writeFileSync(dbFile, "");
if (!existsSync(keyFile)) writeFileSync(keyFile, `base64:${randomBytes(32).toString("base64")}`);
const env = {
  ...process.env,
  ...(mysqlDb
    ? { DB_CONNECTION: "mysql", DB_HOST: process.env.MYSQL_HOST ?? "127.0.0.1", DB_PORT: process.env.MYSQL_PORT ?? "3306", DB_DATABASE: mysqlDb, DB_USERNAME: process.env.MYSQL_USER ?? "root", DB_PASSWORD: process.env.MYSQL_PASS ?? "" }
    : { DB_CONNECTION: "sqlite", DB_DATABASE: dbFile }),
  APP_ENV: "production",
  APP_DEBUG: "false",
  APP_URL: `http://127.0.0.1:${port}`,
  APP_KEY: readFileSync(keyFile, "utf8").trim(),
  CACHE_STORE: "database",
  SESSION_DRIVER: "array",
  QUEUE_CONNECTION: "sync",
  LOG_CHANNEL: "stderr",
  LOG_LEVEL: "warning",
  HASH_DRIVER: "bcrypt",
  CORS_ORIGINS: "",
  TRUSTED_PROXIES: "",
  PHP_CLI_SERVER_WORKERS: "4",
};
const artisan = (...a) => spawnSync(php.path, [join(server, "artisan"), ...a], { cwd: server, env, encoding: "utf8" });

const cmd = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "start";
if (cmd === "code") {
  const r = artisan("fastfood:pairing-code", process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : "pos");
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const m = out.replace(/\x1b\[[0-9;]*m/g, "").match(/(?<![A-Za-z0-9])[A-HJKMNP-Z2-9]{8}(?![A-Za-z0-9])/);
  if (r.status !== 0 || !m) {
    console.error("✘ Impossible de générer le code d'appairage.");
    console.error("  Le serveur d'essai a-t-il été lancé au moins une fois (il crée les tables) ?  pnpm cloud:local" + (mysqlDb ? ` --mysql ${mysqlDb}` : ""));
    console.error("  Sortie de PHP :\n" + out.trim().split("\n").slice(0, 12).join("\n"));
    process.exit(1);
  }
  console.log(`\nCode d'appairage : ${m[0]}  (valable 15 min, usage unique)`);
  console.log(`Adresse du serveur : http://127.0.0.1:${port}\n`);
  process.exit(0);
}
// installation au premier lancement (tables + administrateur d'essai)
const fresh = artisan("migrate:status");
if (fresh.status !== 0 && /Access denied|Unknown database|Connection refused|could not find driver/i.test(fresh.stdout + fresh.stderr)) {
  console.error("✘ Connexion à la base impossible :\n" + (fresh.stderr || fresh.stdout).split("\n").slice(0, 6).join("\n") + "\n  (MySQL démarré ? base créée ? extension PHP pdo_mysql active ? utilisateur/mot de passe : MYSQL_USER / MYSQL_PASS)");
  process.exit(1);
}
if (fresh.status !== 0 || /No migrations found|Migration table not found|Pending/i.test(fresh.stdout + fresh.stderr)) {
  const r = artisan("fastfood:install", "--admin-user=patron", "--admin-pass=Essai-local-Cheval-42", "--no-interaction");
  if (r.status !== 0) {
    console.error("✘ Installation du serveur d'essai échouée :\n" + r.stderr + r.stdout);
    process.exit(1);
  }
  console.log("Serveur d'essai installé (administrateur : patron / Essai-local-Cheval-42).");
}
console.log(`Serveur d'essai prêt : http://127.0.0.1:${port}   (Ctrl+C pour l'arrêter)`);
console.log("Étape suivante, dans une autre fenêtre :  pnpm cloud:code");
const child = spawn(php.path, ["-S", `127.0.0.1:${port}`, "-t", join(server, "public")], { cwd: server, env, stdio: "inherit" });
process.on("SIGINT", () => (child.kill(), process.exit(0)));
child.on("exit", (c) => process.exit(c ?? 0));
