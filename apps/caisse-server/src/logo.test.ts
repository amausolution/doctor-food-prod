import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { escposReceipt } from "@fastfood/core";
import { logoDots, rasterLogo } from "./logo.js";

const png = (w: number, h: number, fn: (x: number, y: number) => [number, number, number]) => {
  const p = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      p.data.set([r, g, b, 255], (y * w + x) * 4);
    }
  return PNG.sync.write(p);
};

describe("logo thermique", () => {
  it("fond sombre : le fond reste blanc sur le papier, seul le dessin est imprimé, recadré et centré", () => {
    // 100 × 60 fond gris foncé, rectangle blanc 40 × 20 au milieu
    const out = rasterLogo(png(100, 60, (x, y) => (x >= 30 && x < 70 && y >= 20 && y < 40 ? [255, 255, 255] : [40, 40, 40])), 256);
    expect(Array.from(out.slice(0, 7))).toEqual([0x1b, 0x61, 0x01, 0x1d, 0x76, 0x30, 0x00]);
    const bytesPerRow = out[7]! + out[8]! * 256;
    const rows = out[9]! + out[10]! * 256;
    expect(bytesPerRow).toBe(5); // 40 points, multiple de 8
    expect(rows).toBe(20);
    const data = out.slice(11, 11 + bytesPerRow * rows);
    expect(data.every((b) => b === 0xff)).toBe(true); // tout le rectangle est noir sur le papier
    expect(Array.from(out.slice(-6))).toEqual([0x1b, 0x4a, 0x04, 0x1b, 0x61, 0x00]); // avance de 4 points seulement après le logo
  });
  it("fond clair : le dessin sombre est imprimé", () => {
    const out = rasterLogo(png(64, 64, (x, y) => (x > 16 && x < 48 && y > 16 && y < 48 ? [0, 0, 0] : [255, 255, 255])), 384);
    const bpr = out[7]! + out[8]! * 256;
    expect(out.slice(11, 11 + bpr).some((b) => b !== 0)).toBe(true);
  });
  it("le vrai logo Dr. Food tient dans le ticket (modèle « brand ») et reste raisonnable", () => {
    const file = resolve(__dirname, "../../web/public/logo-ticket.png");
    if (!existsSync(file)) return;
    const logo = rasterLogo(readFileSync(file), logoDots(42));
    const rows = logo[9]! + logo[10]! * 256;
    expect(rows).toBeGreaterThan(50);
    expect(rows).toBeLessThan(400);
    const ticket = escposReceipt(["Dr. Food", "-".repeat(32), "TOTAL FCFA        3 400"], { style: "brand", logo, cut: false, feed: 0 });
    expect(Buffer.from(ticket).includes(Buffer.from(logo))).toBe(true);
    // classique : aucun logo même si fourni
    expect(Buffer.from(escposReceipt(["x"], { style: "classic", logo })).includes(Buffer.from(logo))).toBe(false);
  });
});
