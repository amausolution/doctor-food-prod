#!/usr/bin/env node
// Active dans php.ini les extensions nécessaires à Composer et à Laravel (zip, curl, fileinfo, mbstring, openssl, pdo_sqlite, pdo_mysql, sodium).
//   pnpm php:fix            → modifie php.ini (une copie de sécurité php.ini.bak-… est faite avant)
//   pnpm php:fix --dry-run  → montre ce qui serait changé, sans rien écrire
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { findPhp } from "./php-find.mjs";

export const NEEDED = ["zip", "curl", "fileinfo", "mbstring", "openssl", "pdo_sqlite", "pdo_mysql", "sodium"];

/** Chemin du php.ini d'après la sortie de « php --ini » (Laragon l'affiche entre guillemets). Fonction pure, testable. */
export function parseIniPath(output) {
  const raw = /Loaded Configuration File:[ \t]*(.*)/.exec(output)?.[1];
  if (raw === undefined) return null;
  const path = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  return path === "" || path === "(none)" ? null : path;
}

/** Décommente « ;extension=zip » (ou php_zip.dll) pour les extensions demandées. Fonction pure, testable. */
export function enableExtensions(text, exts) {
  const changed = [];
  const notFound = [];
  let out = text;
  for (const ext of exts) {
    const active = new RegExp(`^\\s*extension\\s*=\\s*(?:php_)?${ext}(?:\\.dll)?\\s*$`, "mi");
    if (active.test(out)) continue; // déjà active dans le fichier
    const commented = new RegExp(`^(\\s*);\\s*(extension\\s*=\\s*(?:php_)?${ext}(?:\\.dll)?\\s*)$`, "mi");
    if (commented.test(out)) {
      out = out.replace(commented, "$1$2");
      changed.push(ext);
    } else {
      notFound.push(ext);
    }
  }
  // Windows : sans extension_dir, PHP ne trouve pas les .dll des extensions.
  if (changed.length > 0 && !/^\s*extension_dir\s*=/mi.test(out)) {
    const dir = /^(\s*);\s*(extension_dir\s*=\s*"ext"\s*)$/mi;
    if (dir.test(out)) {
      out = out.replace(dir, "$1$2");
      changed.push("extension_dir");
    }
  }
  return { text: out, changed, notFound };
}

function main() {
  const dry = process.argv.includes("--dry-run");
  const php = findPhp();
  if (!php) {
    console.error("✘ PHP introuvable (voir « pnpm check:local »).");
    process.exit(1);
  }
  const info = spawnSync(php.path, ["--ini"], { encoding: "utf8" }).stdout ?? "";
  const ini = parseIniPath(info);
  if (!ini) {
    console.error("✘ Ce PHP n'utilise aucun php.ini. Copiez php.ini-development en php.ini dans son dossier, puis relancez.");
    process.exit(1);
  }
  const loaded = new Set((spawnSync(php.path, ["-m"], { encoding: "utf8" }).stdout ?? "").split(/\r?\n/).map((l) => l.trim().toLowerCase()));
  const missing = NEEDED.filter((e) => !loaded.has(e));
  console.log(`PHP ${php.version} — fichier de configuration : ${ini}`);
  if (missing.length === 0) {
    console.log("✔ Toutes les extensions nécessaires sont déjà actives.");
    return;
  }
  const { text, changed, notFound } = enableExtensions(readFileSync(ini, "utf8"), missing);
  if (changed.length === 0) {
    console.log(`Extensions manquantes : ${missing.join(", ")}`);
    console.log(`Aucune ligne à décommenter dans ce php.ini${notFound.length ? ` (introuvable : ${notFound.join(", ")})` : ""}.`);
    console.log("→ Laragon : menu PHP → Extensions, cochez celles qui manquent. Sinon cette version de PHP ne les fournit pas.");
    process.exit(1);
  }
  console.log(`${dry ? "À activer" : "Activation"} : ${changed.join(", ")}`);
  if (notFound.length) console.log(`(introuvables dans ce php.ini : ${notFound.join(", ")})`);
  if (dry) return;
  const backup = `${ini}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  copyFileSync(ini, backup);
  writeFileSync(ini, text);
  console.log(`✔ php.ini mis à jour (copie de sécurité : ${backup}).\nRelancez :  pnpm check:local`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
