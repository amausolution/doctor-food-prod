#!/usr/bin/env node
// Vérifie que votre ordinateur peut lancer les tests : node scripts/check-local.mjs  (ou : pnpm check:local)
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { findComposer, findPhp } from "./php-find.mjs";

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: process.platform === "win32" });
  return r.status === 0 ? (r.stdout || r.stderr).trim().split(/\r?\n/)[0] : null;
};
const [maj, min] = process.versions.node.split(".").map(Number);
const nodeOk = maj > 22 || (maj === 22 && min >= 13);
const pnpm = run("pnpm", ["--version"]);
const found = findPhp();
const php = found ? `PHP ${found.version}${found.onPath ? "" : ` (trouvé hors du PATH : ${found.path})`}` : null;
const phpExt = found
  ? (() => {
      const r = spawnSync(found.path, ["-r", "foreach(['pdo_sqlite','sodium','mbstring','openssl','zip','curl','fileinfo'] as $e){ if(!extension_loaded($e)) $m[]=$e; } echo isset($m) ? 'manquantes : '.implode(', ',$m) : 'ok';"], { encoding: "utf8" });
      return r.status === 0 ? r.stdout.trim() : null;
    })()
  : null;
const phpExtOk = phpExt === "ok";
const composer = found ? findComposer({ php: found }) : null;
const vendorOk = existsSync(new URL("../apps/server-laravel/vendor/autoload.php", import.meta.url));
const php83 = found ? Number(found.version.split(".")[0]) > 8 || Number(found.version.split(".")[1]) >= 3 : false;

const line = (ok, label, detail, fix) => console.log(`${ok ? "✔" : "✘"} ${label} — ${detail}${ok ? "" : `\n    → ${fix}`}`);
console.log("Vérification de l'ordinateur\n");
line(nodeOk, "Node.js 22.13 ou plus", `version ${process.versions.node}`, "Installer Node.js 22 LTS depuis https://nodejs.org puis rouvrir le terminal");
line(Boolean(pnpm), "pnpm", pnpm ?? "introuvable", "Dans un terminal : corepack enable   puis   corepack prepare pnpm@10.28.0 --activate");
line(Boolean(php), "PHP (pour tester le serveur)", php ?? "introuvable — facultatif", "Facultatif. Laragon : démarrez-le ; sinon indiquez le chemin :  $env:PHP_BIN = 'C:\\chemin\\php.exe'  (voir LISEZMOI-TESTS-LOCAUX.md)");
if (found && !found.onPath) console.log("    → pas besoin de toucher au PATH : « pnpm test:php » et « pnpm php … » utilisent ce PHP automatiquement.");
if (found) line(php83, "PHP 8.3 ou plus (exigé par Laravel 13)", found.version, "Mettre PHP à jour (Laragon : menu PHP → Version) ou utiliser $env:PHP_BIN");
if (found) line(phpExtOk, "Extensions PHP", phpExt ?? "?", "Lancez :  pnpm php:fix   (ou Laragon : menu PHP → Extensions)");

if (found) line(Boolean(composer), "Composer (pour le serveur Laravel)", composer?.label ?? "introuvable", "Laragon : ouvrez son terminal ; sinon https://getcomposer.org/download/");
if (found && composer) line(vendorOk, "Serveur Laravel installé (vendor)", vendorOk ? "ok" : "pas encore", "Lancez :  pnpm server:install");

const ready = nodeOk && pnpm;
console.log(ready ? "\nPrêt : lancez  pnpm install  puis  pnpm test" + (found && phpExtOk && vendorOk ? "  puis  pnpm test:php" : found ? "  (et, pour tester le serveur : pnpm server:install puis pnpm test:php)" : "") : "\nCorrigez les points ✘ ci-dessus, puis relancez cette vérification.");
process.exit(ready ? 0 : 1);
