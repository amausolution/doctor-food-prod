#!/usr/bin/env node
// Lance Composer même s'il n'est pas dans le PATH :  pnpm server:install   ou   node scripts/run-composer.mjs <arguments>
import { spawnSync } from "node:child_process";
import { findComposer, findPhp } from "./php-find.mjs";

const php = findPhp();
const composer = findComposer({ php });
if (!php || !composer) {
  console.error(
    [
      !php ? "✘ PHP 8.3 ou plus est introuvable (voir « pnpm check:local »)." : "✘ Composer est introuvable.",
      "  • Laragon : ouvrez son terminal (menu Terminal), Composer y est déjà installé.",
      "  • Sinon : installez Composer depuis https://getcomposer.org/download/",
      "  • Ou indiquez son chemin :  $env:COMPOSER_BIN = 'C:\\chemin\\composer.phar'",
    ].join("\n"),
  );
  process.exit(1);
}
// Sans l'extension « zip », Composer ne peut pas télécharger les archives : il clone chaque paquet depuis GitHub (très lent, et exige Git).
const modules = new Set((spawnSync(php.path, ["-m"], { encoding: "utf8" }).stdout ?? "").split(/\r?\n/).map((l) => l.trim().toLowerCase()));
if (!modules.has("zip") && process.env.FF_ALLOW_SLOW_COMPOSER !== "1") {
  console.error(
    [
      "✘ L'extension PHP « zip » n'est pas activée : l'installation serait extrêmement lente (téléchargement paquet par paquet depuis GitHub).",
      "  • Le plus simple :  pnpm php:fix     (active zip et les autres extensions nécessaires dans php.ini, avec copie de sécurité)",
      "  • Ou Laragon : menu PHP → Extensions → cocher « zip », puis relancer.",
      "  • Puis :  pnpm check:local   et   pnpm server:install",
    ].join("\n"),
  );
  process.exit(1);
}
const r = spawnSync(composer.cmd, [...composer.args, ...process.argv.slice(2)], { stdio: "inherit", shell: process.platform === "win32" && composer.cmd === "composer" });
process.exit(r.status ?? 1);
