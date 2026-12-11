// Cherche un PHP ≥ 8.1 utilisable, même s'il n'est pas dans le PATH (Laragon, XAMPP, WAMP, Herd…).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { win32 } from "node:path";

const listDir = (p) => {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
};

/** Chemins à essayer, du plus sûr au plus probable. Fonctions injectables pour pouvoir tester sans Windows. */
export function candidates({ env = process.env, platform = process.platform, list = listDir } = {}) {
  const out = [];
  if (env.PHP_BIN) out.push(env.PHP_BIN);
  out.push("php");
  if (platform !== "win32") return out;
  const versioned = (base) =>
    list(base)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true })) // version la plus récente d'abord
      .map((d) => win32.join(base, d, "php.exe"));
  for (const d of ["C", "D", "E", "F", "G"]) {
    out.push(...versioned(`${d}:\\laragon\\bin\\php`));
    out.push(`${d}:\\xampp\\php\\php.exe`);
    out.push(...versioned(`${d}:\\wamp64\\bin\\php`), ...versioned(`${d}:\\wamp\\bin\\php`));
    out.push(`${d}:\\php\\php.exe`);
  }
  for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean)) {
    for (const d of list(root).filter((n) => /^php/i.test(n))) out.push(win32.join(root, d, "php.exe"));
  }
  if (env.USERPROFILE) {
    const herd = win32.join(env.USERPROFILE, ".config", "herd", "bin");
    out.push(win32.join(herd, "php.exe"), ...list(herd).filter((n) => /^php/i.test(n)).map((d) => win32.join(herd, d, "php.exe")));
  }
  return out;
}

/** @returns {{path: string, version: string, onPath: boolean} | null} */
export function findPhp(opts = {}) {
  const exists = opts.exists ?? existsSync;
  const probe = opts.probe ?? ((bin) => {
    const r = spawnSync(bin, ["-r", "echo PHP_VERSION;"], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  });
  const seen = new Set();
  for (const c of candidates(opts)) {
    if (seen.has(c)) continue;
    seen.add(c);
    if (c !== "php" && !exists(c)) continue;
    const v = probe(c);
    if (v && /^\d+\.\d+/.test(v)) {
      const [maj, min] = v.split(".").map(Number);
      if (maj > 8 || (maj === 8 && min >= 1)) return { path: c, version: v, onPath: c === "php" };
    }
  }
  return null;
}

/**
 * Cherche Composer : la commande « composer » du PATH, sinon composer.phar (Laragon, Composer-Setup) exécuté avec le PHP trouvé.
 * @returns {{cmd: string, args: string[], label: string} | null}
 */
export function findComposer({ env = process.env, platform = process.platform, php = findPhp(), exists = existsSync, probe } = {}) {
  const works = probe ?? ((cmd, args) => spawnSync(cmd, [...args, "--version"], { encoding: "utf8", shell: platform === "win32" && cmd === "composer" }).status === 0);
  // Composer ancien + PHP récent : les avis « Deprecation Notice » (ex. curl_close, PHP 8.5) inondent l'écran sans rien changer.
  // On les masque pour Composer seulement (E_ALL sans E_DEPRECATED ni E_USER_DEPRECATED = 8191) ; les vraies erreurs restent visibles.
  const quiet = ["-d", "error_reporting=8191"];
  if (env.COMPOSER_BIN && exists(env.COMPOSER_BIN)) {
    return /\.phar$/i.test(env.COMPOSER_BIN) && php
      ? { cmd: php.path, args: [...quiet, env.COMPOSER_BIN], label: env.COMPOSER_BIN }
      : { cmd: env.COMPOSER_BIN, args: [], label: env.COMPOSER_BIN };
  }
  if (works("composer", [])) return { cmd: "composer", args: [], label: "composer (PATH)" };
  if (!php || platform !== "win32") return null;
  const pharPaths = [];
  for (const d of ["C", "D", "E", "F", "G"]) pharPaths.push(`${d}:\\laragon\\bin\\composer\\composer.phar`, `${d}:\\ProgramData\\ComposerSetup\\bin\\composer.phar`);
  if (env.ProgramData) pharPaths.push(win32.join(env.ProgramData, "ComposerSetup", "bin", "composer.phar"));
  if (env.APPDATA) pharPaths.push(win32.join(env.APPDATA, "Composer", "composer.phar"));
  const phar = pharPaths.find((p) => exists(p));
  return phar ? { cmd: php.path, args: [...quiet, phar], label: phar } : null;
}
