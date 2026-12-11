import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/**
 * Chiffrement des sauvegardes envoyées au serveur : le serveur ne voit jamais le contenu (ventes, clients, employés).
 * Clé de récupération = 30 caractères tirés au hasard (150 bits), notée par le gérant ; sans elle la copie en ligne est illisible.
 * Format : « FFENC1 » · sel (16) · nonce (12) · données chiffrées AES-256-GCM · étiquette d'authentification (16).
 */
const MAGIC = Buffer.from("FFENC1", "latin1");
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sans 0/O/1/I : recopiable sans erreur

export function generateRecoveryKey(): string {
  const b = randomBytes(30);
  let s = "";
  for (const x of b) s += ALPHABET[x % ALPHABET.length];
  return s.match(/.{5}/g)!.join("-");
}
/** Tolère minuscules, espaces et tirets oubliés ; refuse tout ce qui n'a pas 30 caractères valides. */
export function normalizeRecoveryKey(k: string): string {
  const s = k.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/I/g, "1");
  return s;
}
const keyBytes = (k: string, salt: Buffer) => scryptSync(normalizeRecoveryKey(k), salt, 32, { N: 16384, r: 8, p: 1 });

export const isEncryptedBackup = (b: Buffer) => b.length > MAGIC.length && b.subarray(0, MAGIC.length).equals(MAGIC);

export function encryptBackup(plain: Buffer, recoveryKey: string): Buffer {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyBytes(recoveryKey, salt), nonce);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, salt, nonce, body, c.getAuthTag()]);
}

export class WrongKeyError extends Error {
  constructor() {
    super("Clé de récupération incorrecte");
  }
}
export function decryptBackup(enc: Buffer, recoveryKey: string): Buffer {
  const h = MAGIC.length;
  const salt = enc.subarray(h, h + 16);
  const nonce = enc.subarray(h + 16, h + 28);
  const tag = enc.subarray(enc.length - 16);
  const body = enc.subarray(h + 28, enc.length - 16);
  try {
    const d = createDecipheriv("aes-256-gcm", keyBytes(recoveryKey, salt), nonce);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]);
  } catch {
    throw new WrongKeyError();
  }
}
