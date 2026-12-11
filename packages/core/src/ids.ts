/** UUID v7 (ordonné dans le temps) généré côté client — compatible Node 22 et navigateurs. */
export function uuidv7(nowMs: number = Date.now(), random?: (n: number) => Uint8Array): string {
  const rnd = random ?? ((n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n)));
  const bytes = new Uint8Array(16);
  const ts = BigInt(nowMs);
  for (let i = 0; i < 6; i++) bytes[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  bytes.set(rnd(10), 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variante RFC 4122
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
