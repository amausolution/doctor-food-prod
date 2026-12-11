// Essai du chercheur de PHP avec un faux disque Windows : node scripts/php-find.test.mjs
import assert from "node:assert/strict";
import { candidates, findComposer, findPhp } from "./php-find.mjs";

const fakeDisk = { "D:\\laragon\\bin\\php": ["php-8.1.10-Win32-vs16-x64", "php-8.3.4-Win32-vs16-x64", "php-8.10.0-Win32-vs16-x64"], "C:\\xampp\\php": [] };
const list = (p) => fakeDisk[p] ?? [];
const env = { USERPROFILE: "C:\\Users\\Moi" };

const c = candidates({ env, platform: "win32", list });
assert.equal(c[0], "php");
const lara = c.filter((x) => x.includes("laragon"));
assert.deepEqual(lara, [
  "D:\\laragon\\bin\\php\\php-8.10.0-Win32-vs16-x64\\php.exe",
  "D:\\laragon\\bin\\php\\php-8.3.4-Win32-vs16-x64\\php.exe",
  "D:\\laragon\\bin\\php\\php-8.1.10-Win32-vs16-x64\\php.exe",
]);
assert.ok(c.includes("C:\\xampp\\php\\php.exe") && c.includes("C:\\php\\php.exe"));

// PHP absent du PATH, Laragon sur D: avec 2 versions : on prend la plus récente utilisable
const present = new Set(lara);
const probe = (bin) => (bin === "php" ? null : bin.includes("8.10.0") ? "8.10.0" : bin.includes("8.3.4") ? "8.3.4" : "8.1.10");
let r = findPhp({ env, platform: "win32", list, exists: (p) => present.has(p), probe });
assert.deepEqual(r, { path: lara[0], version: "8.10.0", onPath: false });
// PHP trop ancien ignoré
r = findPhp({ env, platform: "win32", list, exists: (p) => present.has(p), probe: (b) => (b === "php" ? null : "7.4.33") });
assert.equal(r, null);
// PATH prioritaire
r = findPhp({ env, platform: "win32", list, exists: () => true, probe: (b) => (b === "php" ? "8.2.1" : "8.3.4") });
assert.deepEqual(r, { path: "php", version: "8.2.1", onPath: true });
// PHP_BIN prioritaire sur tout
r = findPhp({ env: { ...env, PHP_BIN: "E:\\mon\\php.exe" }, platform: "win32", list, exists: () => true, probe: (b) => (b === "E:\\mon\\php.exe" ? "8.4.0" : "8.1.0") });
assert.equal(r?.path, "E:\\mon\\php.exe");
// Linux : seulement PHP_BIN et php
assert.deepEqual(candidates({ env: {}, platform: "linux", list }), ["php"]);

// Composer introuvable dans le PATH, composer.phar de Laragon : lancé avec le PHP trouvé, sans les avis « Deprecation Notice »
const php85 = { path: "C:\\laragon\\bin\\php\\php-8.5.4-nts-Win32-vs17-x64\\php.exe", version: "8.5.4", onPath: false };
const phar = "C:\\laragon\\bin\\composer\\composer.phar";
const c1 = findComposer({ env: {}, platform: "win32", php: php85, exists: (p) => p === phar, probe: () => false });
assert.deepEqual(c1, { cmd: php85.path, args: ["-d", "error_reporting=8191", phar], label: phar });
// Composer du PATH prioritaire (il gère son propre PHP)
assert.equal(findComposer({ env: {}, platform: "win32", php: php85, exists: () => false, probe: () => true })?.cmd, "composer");
// COMPOSER_BIN prioritaire ; un .phar est lancé avec PHP
const c2 = findComposer({ env: { COMPOSER_BIN: "D:\\outils\\composer.phar" }, platform: "win32", php: php85, exists: () => true, probe: () => true });
assert.deepEqual(c2.args, ["-d", "error_reporting=8191", "D:\\outils\\composer.phar"]);
// rien trouvé
assert.equal(findComposer({ env: {}, platform: "win32", php: php85, exists: () => false, probe: () => false }), null);
assert.equal(findComposer({ env: {}, platform: "linux", php: null, exists: () => false, probe: () => false }), null);
console.log("php-find : 11 vérifications OK");
