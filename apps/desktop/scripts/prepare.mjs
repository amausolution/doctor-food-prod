// Prépare le poste Windows : compile l'interface, empaquette le serveur local en un seul fichier,
// copie Node (≥ 22.13) comme programme annexe de Tauri et génère les icônes.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const tauri = resolve(here, "../src-tauri");
const isWin = process.platform === "win32";

const run = (cmd, args, cwd = root) => {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: isWin });
  if (r.status !== 0) throw new Error(`Échec : ${cmd} ${args.join(" ")}`);
};

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw new Error(`Node ${process.versions.node} est trop ancien : la caisse exige Node 22.13 ou plus récent.`);

console.log("1/5 Interface web…");
run("pnpm", ["--filter", "@fastfood/web", "build"]);

console.log("2/5 Serveur local (un seul fichier)…");
mkdirSync(join(tauri, "resources"), { recursive: true });
await build({
  entryPoints: [join(root, "apps/caisse-server/src/main.ts")],
  outfile: join(tauri, "resources/server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: false,
  logLevel: "warning",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

console.log("3/5 Copie de l'interface…");
rmSync(join(tauri, "resources/web"), { recursive: true, force: true });
cpSync(join(root, "apps/web/dist"), join(tauri, "resources/web"), { recursive: true });

console.log("4/5 Programme Node annexe…");
const host = (() => {
  const r = spawnSync("rustc", ["-vV"], { encoding: "utf8", shell: isWin });
  const m = /host:\s*(\S+)/.exec(r.stdout ?? "");
  if (m) return m[1];
  if (isWin) return "x86_64-pc-windows-msvc";
  throw new Error("Impossible de déterminer la plateforme (rustc introuvable). Installez Rust : https://rustup.rs");
})();
mkdirSync(join(tauri, "binaries"), { recursive: true });
copyFileSync(process.execPath, join(tauri, "binaries", `node-${host}${isWin ? ".exe" : ""}`));

console.log("5/5 Icônes…");
// Logo de la marque : apps/desktop/branding/icon.png (carré, 512 px). Régénérées dès que le logo est plus récent que les icônes.
const brandIcon = join(here, "../branding/icon.png");
const icoPath = join(tauri, "icons/icon.ico");
if (!existsSync(brandIcon)) throw new Error("Logo manquant : apps/desktop/branding/icon.png");
if (!existsSync(icoPath) || statSync(brandIcon).mtimeMs > statSync(icoPath).mtimeMs) run("pnpm", ["exec", "tauri", "icon", brandIcon], resolve(here, ".."));
console.log("Prêt. Lancez `pnpm --filter @fastfood/desktop dev` (fenêtre de test) ou `build` (installateur).");
