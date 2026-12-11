import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drawerPulse, encodeCp858, escposReceipt } from "@fastfood/core";
import type { Printer } from "./context.js";
import type { SettingsStore } from "./settings.js";

export interface WindowsPrinterInfo {
  name: string;
  default: boolean;
}

/** `Get-CimInstance Win32_Printer | ConvertTo-Json` renvoie un objet seul ou un tableau selon le nombre d'imprimantes. */
export function parsePrinterList(json: string): WindowsPrinterInfo[] {
  const t = json.trim();
  if (!t) return [];
  const v = JSON.parse(t) as { Name?: string; Default?: boolean } | { Name?: string; Default?: boolean }[];
  return (Array.isArray(v) ? v : [v])
    .filter((p) => typeof p.Name === "string" && p.Name)
    .map((p) => ({ name: p.Name!, default: p.Default === true }));
}

export function listWindowsPrinters(): Promise<WindowsPrinterInfo[]> {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") return resolve([]);
    const ps = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Printer | Select-Object Name,Default | ConvertTo-Json -Compress"], { windowsHide: true });
    let out = "";
    let err = "";
    ps.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    ps.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    ps.on("error", reject);
    ps.on("close", (code) => (code === 0 ? resolve(parsePrinterList(out)) : reject(new Error(err.trim() || `PowerShell code ${code}`))));
  });
}

/**
 * Impression « brute » via le spouleur Windows (winspool) : les octets ESC/POS partent tels quels vers l'imprimante,
 * quel que soit le modèle, du moment qu'elle est installée dans Windows (USB).
 * Un seul processus PowerShell reste ouvert : le premier ticket compile l'aide en C#, les suivants partent aussitôt.
 */
export const RAW_PRINT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawPrint {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { [MarshalAs(UnmanagedType.LPWStr)] public string pDocName; [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr h, byte[] b, int count, out int written);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Imprimante introuvable ou inaccessible : " + printer);
    try {
      DOCINFO di = new DOCINFO(); di.pDocName = "Ticket caisse"; di.pDataType = "RAW";
      if (!StartDocPrinter(h, 1, di)) throw new Exception("StartDocPrinter a échoué (code " + Marshal.GetLastWin32Error() + ")");
      try {
        StartPagePrinter(h);
        int written;
        if (!WritePrinter(h, data, data.Length, out written) || written != data.Length) throw new Exception("L'imprimante n'a pas reçu tous les octets");
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
[Console]::Out.WriteLine('READY')
while (($line = [Console]::In.ReadLine()) -ne $null) {
  try {
    $p = $line.Split('|')
    $name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[0]))
    [RawPrint]::Send($name, [Convert]::FromBase64String($p[1]))
    [Console]::Out.WriteLine('OK')
  } catch {
    [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace("` + "`r" + String.raw`", ' ').Replace("` + "`n" + String.raw`", ' '))
  }
}
`;

export interface SpawnSpec {
  command: string;
  args: string[];
}

/** Commande lançant le processus d'impression. Remplaçable en test par un simple script Node qui parle le même protocole. */
export function windowsSpawnSpec(): SpawnSpec {
  const file = join(tmpdir(), "fastfood-rawprint.ps1");
  writeFileSync(file, "﻿" + RAW_PRINT_SCRIPT, "utf8");
  return { command: "powershell", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file] };
}

class PrinterReply extends Error {}

export class RawSpoolerPrinter implements Printer {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private queue: ((line: string) => void)[] = [];
  private buffer = "";
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly printerName: () => string,
    private readonly spec: () => SpawnSpec = windowsSpawnSpec,
    private readonly timeoutMs = 20_000,
  ) {}

  describe(): string {
    return this.printerName() ? `imprimante « ${this.printerName()} »` : "aucune imprimante choisie";
  }

  private start(): Promise<void> {
    if (this.ready && this.proc) return this.ready;
    const { command, args } = this.spec();
    const p = spawn(command, args, { windowsHide: true });
    this.proc = p;
    this.buffer = "";
    p.stdout.on("data", (d: Buffer) => {
      this.buffer += d.toString("utf8");
      let i;
      while ((i = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, i).replace(/\r$/, "");
        this.buffer = this.buffer.slice(i + 1);
        this.queue.shift()?.(line);
      }
    });
    const dead = (msg: string) => {
      if (this.proc !== p) return; // un ancien processus qui se termine ne doit pas toucher au nouveau
      this.proc = null;
      this.ready = null;
      for (const w of this.queue.splice(0)) w(`ERR ${msg}`);
    };
    p.on("error", (e) => dead(e.message));
    p.on("close", () => dead("le processus d'impression s'est arrêté"));
    this.ready = this.expect().then((l) => {
      if (l !== "READY") throw new Error(l);
    });
    return this.ready;
  }

  private expect(): Promise<string> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("L'imprimante ne répond pas")), this.timeoutMs);
      this.queue.push((l) => (clearTimeout(t), resolve(l)));
    });
  }

  async print(bytes: Uint8Array): Promise<void> {
    const name = this.printerName();
    if (!name) throw new Error("Aucune imprimante choisie");
    // Les tickets partent dans l'ordre, un à la fois.
    const job = this.chain.then(async () => {
      try {
        await this.start();
        const reply = this.expect();
        this.proc!.stdin.write(`${Buffer.from(name, "utf8").toString("base64")}|${Buffer.from(bytes).toString("base64")}\n`);
        const line = await reply;
        if (line !== "OK") throw new PrinterReply(line.replace(/^ERR /, ""));
      } catch (e) {
        // Une erreur renvoyée par le spouleur (imprimante absente…) laisse le processus en vie ; un silence ou un arrêt le relance.
        if (!(e instanceof PrinterReply)) this.stop();
        throw e;
      }
    });
    this.chain = job.catch(() => undefined);
    return job;
  }

  /** Broche du tiroir : fournie par l'appelant (réglage du poste). */
  drawerPin: () => 0 | 1 = () => 0;

  async openDrawer(): Promise<void> {
    await this.print(drawerPulse(this.drawerPin()));
  }

  stop(): void {
    const p = this.proc;
    this.proc = null;
    this.ready = null;
    this.queue.splice(0);
    p?.kill();
  }
}

/** Imprimante réellement utilisée : celle choisie dans les réglages du poste (sous Windows). */
export class ConfiguredPrinter implements Printer {
  private readonly spooler: RawSpoolerPrinter;
  constructor(private readonly settings: SettingsStore) {
    this.spooler = new RawSpoolerPrinter(() => this.settings.get().printer.name);
    this.spooler.drawerPin = () => this.settings.get().printer.drawerPin;
  }
  describe(): string {
    return this.settings.get().printer.name ? `imprimante « ${this.settings.get().printer.name} »` : "aucune imprimante (aperçu à l'écran)";
  }
  async print(bytes: Uint8Array): Promise<void> {
    if (!this.settings.get().printer.name) return; // pas d'imprimante choisie : le ticket reste à l'écran
    await this.spooler.print(bytes);
  }
  async openDrawer(): Promise<void> {
    if (!this.settings.get().printer.name) return;
    await this.spooler.openDrawer();
  }
  stop(): void {
    this.spooler.stop();
  }
}

/** Ticket d'essai : montre les accents, les montants et la coupe. */
export function testTicket(width: number, name: string, o: { codePage?: 0 | 2 | 16 | 19 | "ascii"; drawerPin?: 0 | 1; openDrawer?: boolean; style?: "classic" | "brand" | "compact" | "call" | "frame"; logo?: Uint8Array } = {}): Uint8Array {
  const line = "-".repeat(width);
  const table = o.codePage === "ascii" ? "sans accents" : `table ${o.codePage ?? 19}`;
  return escposReceipt([line, "TEST D'IMPRESSION", line, "Imprimante : " + name.slice(0, Math.max(1, width - 14)), "Reglage : " + table, "Accents : é è à ç ô ü É", "Montant : 12 500 FCFA", line, "Accents illisibles ? Changez", "la table de caracteres.", "Tiroir muet ? Changez la broche."], { ...(o.codePage !== undefined ? { codePage: o.codePage } : {}), ...(o.drawerPin !== undefined ? { drawerPin: o.drawerPin } : {}), ...(o.openDrawer ? { openDrawer: true } : {}), ...(o.style ? { style: o.style } : {}), ...(o.logo ? { logo: o.logo } : {}) });
}
export { encodeCp858 };
