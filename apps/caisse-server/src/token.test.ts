import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const freePort = () =>
  new Promise<number>((res, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
    s.on("error", rej);
  });

/** Lance le vrai programme et rend le jeton du lien affiché au démarrage. */
async function launch(args: string[], db: string): Promise<string> {
  const port = await freePort();
  const child = spawn(join(__dirname, "../node_modules/.bin/tsx"), [join(__dirname, "main.ts"), "--port", String(port), "--db", db, "--lan", "0", "--cloud", "0", ...args], { stdio: ["ignore", "pipe", "pipe"], cwd: __dirname });
  try {
    return await new Promise<string>((ok, ko) => {
      let log = "";
      const t = setTimeout(() => ko(new Error(`pas de lien affiché : ${log}`)), 20_000);
      const on = (d: Buffer) => {
        log += String(d);
        const m = log.match(/\?t=([0-9a-f]+)/);
        if (m) (clearTimeout(t), ok(m[1]!));
      };
      child.stdout!.on("data", on);
      child.stderr!.on("data", on);
    });
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
}

describe("jeton du lien de la PWA", () => {
  it("la PWA du gérant garde le même jeton d'un lancement à l'autre ; le poste caisse en a un neuf à chaque fois", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ff-token-"));
    try {
      const db = join(dir, "c.sqlite");
      const first = await launch(["--mode", "pwa"], db);
      const second = await launch(["--mode", "pwa"], db);
      expect(second).toBe(first); // un téléphone déjà relié reste relié après un redémarrage
      const d1 = await launch(["--mode", "desktop"], db);
      const d2 = await launch(["--mode", "desktop"], db);
      expect(d1).not.toBe(d2);
      expect(d1).not.toBe(first);
      // jeton imposé (programme Windows) : respecté
      expect(await launch(["--mode", "pwa", "--token", "abc123"], db)).toBe("abc123");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
