import { PNG } from "pngjs";

/**
 * Logo pour imprimante thermique : image PNG → points noirs/blancs (tramage Floyd–Steinberg) → commande ESC/POS « GS v 0 » (image raster).
 * Un logo sur fond sombre (cas de Dr. Food) est « retourné » : le fond reste blanc sur le papier, seul le dessin est imprimé.
 */
export function rasterLogo(png: Buffer, widthDots: number, gapDots = 4): Uint8Array {
  const img = PNG.sync.read(png);
  const { width: w, height: h, data } = img;
  const px = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    const a = data[i + 3]! / 255;
    return [data[i]! * a + 255 * (1 - a), data[i + 1]! * a + 255 * (1 - a), data[i + 2]! * a + 255 * (1 - a)] as const;
  };
  // couleur de fond = médiane des coins ; « encre » = distance au fond
  const corners = [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)];
  const bg = [0, 1, 2].map((c) => [...corners].map((p) => p[c]!).sort((a, b) => a - b)[1]!) as [number, number, number];
  const bgLum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
  const ink = new Float32Array(w * h);
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      const dist = Math.sqrt(((r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2) / 3);
      // fond sombre : tout ce qui s'en écarte est du dessin ; fond clair : le dessin est ce qui est plus sombre que le fond
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const v = bgLum < 128 ? Math.min(1, dist / 90) : Math.min(1, Math.max(0, (bgLum - lum) / 120 + dist / 400));
      ink[y * w + x] = v;
      if (v > 0.5) (minX = Math.min(minX, x), maxX = Math.max(maxX, x), minY = Math.min(minY, y), maxY = Math.max(maxY, y));
    }
  if (maxX < 0) throw new Error("Logo vide");
  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  // mise à l'échelle (moyenne de zone) vers la largeur voulue, multiple de 8
  const outW = Math.max(8, Math.min(widthDots, cw) & ~7);
  const outH = Math.max(1, Math.round((ch * outW) / cw));
  const gray = new Float32Array(outW * outH);
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) {
      const x0 = minX + (x * cw) / outW, x1 = minX + ((x + 1) * cw) / outW;
      const y0 = minY + (y * ch) / outH, y1 = minY + ((y + 1) * ch) / outH;
      let sum = 0, n = 0;
      for (let yy = Math.floor(y0); yy < Math.max(Math.floor(y0) + 1, Math.ceil(y1)); yy++)
        for (let xx = Math.floor(x0); xx < Math.max(Math.floor(x0) + 1, Math.ceil(x1)); xx++) (sum += ink[Math.min(h - 1, yy) * w + Math.min(w - 1, xx)]!, n++);
      gray[y * outW + x] = sum / n;
    }
  // tramage : 1 = point noir
  const bits = new Uint8Array(outW * outH);
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) {
      const i = y * outW + x;
      const old = gray[i]!;
      const nw = old >= 0.5 ? 1 : 0;
      bits[i] = nw;
      const err = old - nw;
      if (x + 1 < outW) gray[i + 1]! += (err * 7) / 16;
      if (y + 1 < outH) {
        if (x > 0) gray[i + outW - 1]! += (err * 3) / 16;
        gray[i + outW]! += (err * 5) / 16;
        if (x + 1 < outW) gray[i + outW + 1]! += err / 16;
      }
    }
  const bytesPerRow = outW / 8;
  const body = new Uint8Array(bytesPerRow * outH);
  for (let y = 0; y < outH; y++)
    for (let x = 0; x < outW; x++) if (bits[y * outW + x]) body[y * bytesPerRow + (x >> 3)]! |= 0x80 >> (x & 7);
  // ESC a 1 (centré) · GS v 0 m xL xH yL yH · données · saut de ligne · ESC a 0
  const head = Uint8Array.from([0x1b, 0x61, 0x01, 0x1d, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, outH & 0xff, outH >> 8]);
  // ESC J n : avance de n points seulement (au lieu d'une ligne entière de texte) ; réglable dans Réglages › Ticket
  const tail = Uint8Array.from([0x1b, 0x4a, Math.max(0, Math.min(255, Math.round(gapDots))), 0x1b, 0x61, 0x00]);
  const out = new Uint8Array(head.length + body.length + tail.length);
  out.set(head);
  out.set(body, head.length);
  out.set(tail, head.length + body.length);
  return out;
}

/** Largeur d'image (en points) pour un papier de `receiptWidth` caractères : 32 → 58 mm (384 pts), 42/48 → 80 mm (576 pts). */
export const logoDots = (receiptWidth: number) => (receiptWidth <= 34 ? 256 : 384);
