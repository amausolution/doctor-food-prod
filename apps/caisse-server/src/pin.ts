import { pbkdf2Sync, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** Codes PIN des opérateurs : scrypt avec sel aléatoire. Format « scrypt$sel$empreinte » (hexadécimal). */
export function hashPin(pin: string): string {
  if (!/^\d{4,8}$/.test(pin)) throw new Error("Le code PIN doit comporter 4 à 8 chiffres");
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(pin, salt, 32).toString("hex")}`;
}

/** Code créé sur le serveur (PHP n'a pas scrypt) : « pbkdf2$sel$empreinte », PBKDF2-SHA256, 210 000 tours. */
function verifyPbkdf2(pin: string, stored: string): boolean {
  const [, saltHex = "", hashHex = ""] = stored.split("$");
  if (!/^[0-9a-f]{32}$/.test(saltHex) || !/^[0-9a-f]{64}$/.test(hashHex)) return false;
  const actual = pbkdf2Sync(pin, Buffer.from(saltHex, "hex"), 210_000, 32, "sha256");
  return timingSafeEqual(actual, Buffer.from(hashHex, "hex"));
}

export function verifyPin(pin: string, stored: string | null): boolean {
  if (stored?.startsWith("pbkdf2$")) return verifyPbkdf2(pin, stored);
  // Même travail que le compte ait un code ou non : on ne révèle rien par le temps de réponse.
  const parts = (stored ?? "").split("$");
  const ok = parts[0] === "scrypt" && Boolean(parts[1]) && Boolean(parts[2]);
  const salt = ok ? Buffer.from(parts[1]!, "hex") : Buffer.alloc(16);
  const expected = ok ? Buffer.from(parts[2]!, "hex") : Buffer.alloc(32);
  const actual = scryptSync(pin, salt, 32);
  return ok && expected.length === actual.length && timingSafeEqual(actual, expected);
}
