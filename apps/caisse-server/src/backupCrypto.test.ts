import { describe, expect, it } from "vitest";
import { decryptBackup, encryptBackup, generateRecoveryKey, isEncryptedBackup, normalizeRecoveryKey, WrongKeyError } from "./backupCrypto.js";

describe("chiffrement des sauvegardes", () => {
  it("chiffre et déchiffre ; mauvaise clé ou fichier modifié = refus", () => {
    const key = generateRecoveryKey();
    expect(key).toMatch(/^([A-Z2-9]{5}-){5}[A-Z2-9]{5}$/);
    const plain = Buffer.from("SQLite format 3\0 données de vente confidentielles");
    const enc = encryptBackup(plain, key);
    expect(isEncryptedBackup(enc)).toBe(true);
    expect(enc.includes(Buffer.from("confidentielles"))).toBe(false);
    expect(decryptBackup(enc, key).equals(plain)).toBe(true);
    // la clé se recopie à la main : minuscules, espaces, sans tirets
    expect(decryptBackup(enc, key.toLowerCase().replace(/-/g, " ")).equals(plain)).toBe(true);
    expect(normalizeRecoveryKey(key)).toHaveLength(30);
    expect(() => decryptBackup(enc, generateRecoveryKey())).toThrow(WrongKeyError);
    const bad = Buffer.from(enc);
    bad[bad.length - 20] = (bad[bad.length - 20] ?? 0) ^ 1;
    expect(() => decryptBackup(bad, key)).toThrow(WrongKeyError);
    expect(isEncryptedBackup(Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(false);
  });
});
