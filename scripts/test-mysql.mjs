#!/usr/bin/env node
// Lance les tests du serveur Laravel ET le test de contrat TypeScript sur MySQL/MariaDB (Laragon : root, mot de passe vide).
//   pnpm test:mysql                       → utilisateur « root », mot de passe vide, 127.0.0.1:3306
//   FF_TEST_MYSQL_USER=ff FF_TEST_MYSQL_PASS=ffpass pnpm test:mysql
// Les bases de test (ff_laravel_test, ff_c_…) sont créées puis supprimées ; aucune de vos bases n'est touchée.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findPhp } from "./php-find.mjs";

const php = findPhp();
if (!php) {
  console.error("✘ PHP introuvable (voir « pnpm check:local »).");
  process.exit(1);
}
const user = process.env.FF_TEST_MYSQL_USER ?? "root";
const pass = process.env.FF_TEST_MYSQL_PASS ?? "";
const host = process.env.FF_TEST_MYSQL_HOST ?? "127.0.0.1";
const db = "ff_laravel_test";

const dir = mkdtempSync(join(tmpdir(), "ff-mysql-"));
const script = join(dir, "db.php");
writeFileSync(
  script,
  `<?php
[$_, $action, $host, $user, $pass, $db] = $argv;
try {
  $pdo = new PDO("mysql:host=$host;port=3306", $user, $pass, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
} catch (Throwable $e) { fwrite(STDERR, "Connexion MySQL impossible : " . $e->getMessage() . "\\n"); exit(2); }
$pdo->exec("DROP DATABASE IF EXISTS \`$db\`");
if ($action === 'create') $pdo->exec("CREATE DATABASE \`$db\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
`,
);
const dbCmd = (action) => spawnSync(php.path, [script, action, host, user, pass, db], { encoding: "utf8" });
let code = 1;
try {
  const c = dbCmd("create");
  if (c.status !== 0) {
    console.error(`✘ ${c.stderr.trim()}\n  Vérifiez que MySQL est démarré (Laragon : « Démarrer tout ») et l'identifiant (FF_TEST_MYSQL_USER / FF_TEST_MYSQL_PASS).`);
    process.exit(1);
  }
  const env = { ...process.env, DB_CONNECTION: "mysql", DB_HOST: host, DB_PORT: "3306", DB_DATABASE: db, DB_USERNAME: user, DB_PASSWORD: pass, FF_TEST_DRIVER: "mysql", FF_TEST_MYSQL_USER: user, FF_TEST_MYSQL_PASS: pass, FF_TEST_MYSQL_HOST: host };
  console.log("== Tests du serveur Laravel sur MySQL ==");
  const a = spawnSync(php.path, ["artisan", "test"], { stdio: "inherit", cwd: "apps/server-laravel", env });
  console.log("\n== Test de contrat TypeScript ↔ Laravel sur MySQL ==");
  const b = spawnSync("pnpm", ["--filter", "@fastfood/sync", "test"], { stdio: "inherit", env, shell: process.platform === "win32" });
  code = a.status === 0 && b.status === 0 ? 0 : 1;
  console.log(code === 0 ? "\n✔ MySQL : tout passe." : "\n✘ Au moins un test a échoué sur MySQL.");
} finally {
  dbCmd("drop");
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
