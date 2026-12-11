// Essai de l'activation des extensions sur un faux php.ini : node scripts/php-fix.test.mjs
import assert from "node:assert/strict";
import { enableExtensions, parseIniPath } from "./php-fix.mjs";

const ini = [
  ';extension_dir = "ext"',
  "extension=mbstring",
  ";extension=curl",
  ";extension=fileinfo",
  ";extension=php_openssl.dll",
  "; extension=pdo_sqlite",
  ";extension=zip",
  ";extension=zipfoo",
  "  ;extension=sodium  ",
  "; zend_extension=opcache",
].join("\r\n");

const r = enableExtensions(ini, ["zip", "curl", "mbstring", "openssl", "pdo_sqlite", "sodium", "pdo_mysql"]);
assert.deepEqual(r.changed.sort(), ["curl", "extension_dir", "openssl", "pdo_sqlite", "sodium", "zip"]);
assert.deepEqual(r.notFound, ["pdo_mysql"]);
assert.match(r.text, /^extension=zip$/m);
assert.match(r.text, /^;extension=zipfoo$/m, "ne touche pas une autre extension au nom proche");
assert.match(r.text, /^extension_dir = "ext"$/m);
assert.match(r.text, /^; zend_extension=opcache$/m, "ne touche pas aux autres lignes");
assert.ok(r.text.includes("\r\n"), "conserve les fins de ligne Windows");
// idempotent : un second passage ne change rien
const again = enableExtensions(r.text, ["zip", "curl", "openssl", "pdo_sqlite", "sodium"]);
assert.deepEqual(again.changed, []);
assert.equal(again.text, r.text);
// extension déjà active : jamais dupliquée
assert.equal((enableExtensions("extension=zip\n", ["zip"]).text.match(/extension=zip/g) ?? []).length, 1);

// Sortie réelle de « php --ini » sur Laragon (chemin entre guillemets, fins de ligne Windows) — c'était le bug signalé
const laragon = 'Configuration File (php.ini) Path: "C:\\Windows"\r\nLoaded Configuration File:         "C:\\laragon\\bin\\php\\php-8.5.4-nts-Win32-vs17-x64\\php.ini"\r\nScan for additional .ini files in: (none)\r\n';
assert.equal(parseIniPath(laragon), "C:\\laragon\\bin\\php\\php-8.5.4-nts-Win32-vs17-x64\\php.ini");
// Linux, sans guillemets
assert.equal(parseIniPath("Loaded Configuration File:         /etc/php/8.3/cli/php.ini\nScan for additional .ini files in: /etc/php/8.3/cli/conf.d\n"), "/etc/php/8.3/cli/php.ini");
// Aucun php.ini
assert.equal(parseIniPath("Loaded Configuration File:         (none)\n"), null);
assert.equal(parseIniPath("Loaded Configuration File:\n"), null);
assert.equal(parseIniPath("rien"), null);
// Chemin avec espaces
assert.equal(parseIniPath('Loaded Configuration File:   "C:\\Program Files\\PHP\\php.ini"'), "C:\\Program Files\\PHP\\php.ini");
console.log("php-fix : 13 vérifications OK");
