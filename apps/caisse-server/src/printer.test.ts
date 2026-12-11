import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { RAW_PRINT_SCRIPT, RawSpoolerPrinter, parsePrinterList, testTicket } from "./printer.js";

const dir = mkdtempSync(join(tmpdir(), "ffprint-"));
const out = join(dir, "jobs.log");

// Faux « PowerShell » : même protocole (READY, puis une ligne par ticket « nom64|octets64 » → OK ou ERR …).
const stub = join(dir, "stub.mjs");
writeFileSync(
  stub,
  `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
console.log("READY");
createInterface({ input: process.stdin }).on("line", (l) => {
  const [n, d] = l.split("|");
  const name = Buffer.from(n, "base64").toString("utf8");
  if (name === "Absente") return console.log("ERR Imprimante introuvable ou inaccessible : " + name);
  if (name === "Muette") return;
  appendFileSync(${JSON.stringify(out)}, name + ":" + Buffer.from(d, "base64").toString("hex") + "\\n");
  console.log("OK");
});
`,
);
const spec = () => ({ command: process.execPath, args: [stub] });

let printer: RawSpoolerPrinter | null = null;
afterEach(() => printer?.stop());

describe("liste des imprimantes Windows", () => {
  it("accepte un objet seul ou un tableau, ignore les entrées sans nom", () => {
    expect(parsePrinterList('{"Name":"POS-80","Default":true}')).toEqual([{ name: "POS-80", default: true }]);
    expect(parsePrinterList('[{"Name":"POS-80","Default":false},{"Name":"Microsoft Print to PDF","Default":true},{"Default":false}]')).toEqual([
      { name: "POS-80", default: false },
      { name: "Microsoft Print to PDF", default: true },
    ]);
    expect(parsePrinterList("")).toEqual([]);
  });
});

describe("impression brute via un processus d'impression", () => {
  it("envoie les octets exacts, dans l'ordre, avec un seul processus", async () => {
    printer = new RawSpoolerPrinter(() => "POS-80", spec);
    await printer.print(Uint8Array.from([0x1b, 0x40, 0x41]));
    await Promise.all([printer.print(Uint8Array.from([1])), printer.print(Uint8Array.from([2]))]);
    await printer.openDrawer();
    expect(readFileSync(out, "utf8").trim().split("\n")).toEqual(["POS-80:1b4041", "POS-80:01", "POS-80:02", "POS-80:1b7000 19fa".replace(" ", "")]);
  });

  it("rapporte l'erreur de l'imprimante, puis repart normalement au ticket suivant", async () => {
    let name = "Absente";
    printer = new RawSpoolerPrinter(() => name, spec);
    await expect(printer.print(Uint8Array.from([1]))).rejects.toThrow("introuvable");
    name = "POS-80";
    await printer.print(Uint8Array.from([9]));
    expect(readFileSync(out, "utf8")).toContain("POS-80:09");
  });

  it("n'attend pas indéfiniment une imprimante muette", async () => {
    printer = new RawSpoolerPrinter(() => "Muette", spec, 300);
    await expect(printer.print(Uint8Array.from([1]))).rejects.toThrow("ne répond pas");
  });

  it("refuse proprement quand aucune imprimante n'est choisie", async () => {
    printer = new RawSpoolerPrinter(() => "", spec);
    await expect(printer.print(Uint8Array.from([1]))).rejects.toThrow("Aucune imprimante");
  });

  it("signale un processus impossible à lancer", async () => {
    printer = new RawSpoolerPrinter(() => "POS-80", () => ({ command: "commande-inexistante-xyz", args: [] }), 500);
    await expect(printer.print(Uint8Array.from([1]))).rejects.toThrow();
  });
});

describe("script PowerShell d'impression", () => {
  it("contient l'appel au spouleur RAW et le protocole attendu", () => {
    expect(RAW_PRINT_SCRIPT).toContain('pDataType = "RAW"');
    expect(RAW_PRINT_SCRIPT).toContain("WritePrinter");
    expect(RAW_PRINT_SCRIPT).toContain("'READY'");
    expect(RAW_PRINT_SCRIPT).toContain("Replace(\"`r\", ' ')");
    expect(RAW_PRINT_SCRIPT).toMatch(/^"@$/m); // fin du bloc here-string en début de ligne
  });
});

describe("ticket d'essai", () => {
  it("est un flux ESC/POS valide avec coupe", () => {
    const b = testTicket(32, "POS-80");
    expect([...b.slice(0, 2)]).toEqual([0x1b, 0x40]);
    expect([...b.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0x10]);
    expect(existsSync(dir)).toBe(true);
  });
});
