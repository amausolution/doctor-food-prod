#!/usr/bin/env node
// Lance PHP même s'il n'est pas dans le PATH :  node scripts/run-php.mjs <arguments PHP>
// Option --cwd=<dossier> en premier argument : exécute PHP depuis ce dossier (utile pour « artisan »).
// Via pnpm :  pnpm test:php   ou   pnpm server:artisan <commande>
import { spawnSync } from "node:child_process";
import { findPhp } from "./php-find.mjs";

const php = findPhp();
if (!php) {
  console.error(
    [
      "✘ PHP 8.1 ou plus est introuvable.",
      "  • Laragon : cliquez « Démarrer tout », ou ouvrez son terminal (menu Terminal), puis relancez.",
      "  • Si PHP est installé ailleurs, indiquez son chemin :  $env:PHP_BIN = 'C:\\chemin\\vers\\php.exe'",
      "  • Pour le trouver :  Get-ChildItem C:\\,D:\\ -Recurse -Filter php.exe -ErrorAction SilentlyContinue | Select-Object -First 10 FullName",
    ].join("\n"),
  );
  process.exit(1);
}
if (!php.onPath) console.error(`(PHP ${php.version} trouvé hors du PATH : ${php.path})`);
let args = process.argv.slice(2);
let cwd = process.cwd();
if (args[0]?.startsWith("--cwd=")) {
  cwd = args[0].slice(6);
  args = args.slice(1);
}
const r = spawnSync(php.path, args, { stdio: "inherit", cwd });
process.exit(r.status ?? 1);
