// Lance la PWA sur la MÊME base que le programme Windows (Tauri), pour essayer les deux ensemble.
// Le programme Windows range sa base dans le dossier de données de l'application ; Par défaut, `pnpm demo:pwa` utilise désormais le même fichier.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const id = "sn.fastfood.caisse";
const base = process.platform === "win32" ? process.env.APPDATA : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
const db = join(base ?? homedir(), id, "caisse.sqlite");
if (!existsSync(db)) {
  console.error(`Base du programme Windows introuvable : ${db}\nLancez d'abord le programme Windows (pnpm desktop:dev) et ouvrez-le une fois, puis relancez cette commande.`);
  process.exit(1);
}
console.log(`La PWA utilise la base du programme Windows : ${db}`);
const run = (cmd, args) => spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
if (run("pnpm", ["--filter", "@fastfood/web", "build"]).status !== 0) process.exit(1);
process.exit(run("pnpm", ["--filter", "@fastfood/caisse-server", "start", "--mode", "pwa", "--db", db, ...process.argv.slice(2).filter((a) => a !== "--")]).status ?? 1);
