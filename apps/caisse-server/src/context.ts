import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { uuidv7 } from "@fastfood/core";
import {
  CashRepo,
  CatalogRepo,
  CustomerRepo,
  DeliveryRepo,
  KitchenRepo,
  NotificationRepo,
  MobileMoneyRepo,
  PosService,
  ReportRepo,
  StockRepo,
  migrate,
  migrations,
  type SqlDriver,
} from "@fastfood/db";
import { openNodeSqlite } from "@fastfood/db/src/node.js";
import { HlcClock } from "@fastfood/sync";
import { ConfiguredPrinter } from "./printer.js";
import { SettingsStore } from "./settings.js";

export interface Printer {
  /** Envoie des octets ESC/POS. Une panne d'imprimante ne doit jamais bloquer une vente. */
  print(bytes: Uint8Array): Promise<void>;
  openDrawer(): Promise<void>;
  describe(): string;
}

export interface AppContext {
  db: SqlDriver & { close(): void };
  deviceId: string;
  drawerId: string;
  now: () => Date;
  settings: SettingsStore;
  cash: CashRepo;
  catalog: CatalogRepo;
  stock: StockRepo;
  customers: CustomerRepo;
  deliveries: DeliveryRepo;
  kitchen: KitchenRepo;
  notices: NotificationRepo;
  /** Événements internes : « change » prévient les écrans connectés (flux temps réel) d'un changement qui ne vient pas d'une requête HTTP. */
  bus: EventEmitter;
  mobile: MobileMoneyRepo;
  reports: ReportRepo;
  pos: PosService;
  printer: Printer;
  newId: () => string;
  /** Décision du gérant sur une demande de remboursement, installée par le serveur (enregistre le remboursement et imprime l'avoir au poste). */
  /** Validation à distance d'une action du caissier (annulation, remise, tiroir…), branchée par le serveur. */
  approvalReview?: (id: string, decision: "approved" | "refused", approver: { userId: string }, by: string, note?: string) => Promise<void>;
  refundReview?: (id: string, decision: "approved" | "refused", approver: { userId: string; role: "manager" | "admin" }, by: string, note?: string) => Promise<void>;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export interface ContextOptions {
  /** Chemin du fichier SQLite, ou « :memory: ». */
  dbPath: string;
  deviceId?: string;
  now?: () => Date;
  printer?: Printer;
}

export const NULL_PRINTER: Printer = {
  async print() {},
  async openDrawer() {},
  describe: () => "aucune imprimante (aperçu seulement)",
};

/** Assemble la base, les dépôts métier et le service de vente. Les migrations sont appliquées à l'ouverture. */
export function createContext(opts: ContextOptions): AppContext {
  if (opts.dbPath !== ":memory:") mkdirSync(dirname(opts.dbPath), { recursive: true });
  const db = openNodeSqlite(opts.dbPath);
  migrate(db, migrations);
  const now = opts.now ?? (() => new Date());
  const deviceId = opts.deviceId ?? "pos-1";
  const iso = () => now().toISOString();
  const newId = () => uuidv7(now().getTime());

  // Horloge hybride persistée : elle ne recule jamais, même après une coupure ou un PC mal réglé.
  // une horloge par appareil : le poste caisse et la PWA (même base) ne partagent jamais le même nœud
  const hlcKey = deviceId === "pos-1" ? "hlc" : `hlc:${deviceId}`;
  const stored = db.get<{ value: string }>("SELECT value FROM config WHERE key = ?", [hlcKey]);
  const clock = new HlcClock(deviceId, () => now().getTime(), stored?.value);
  const stamp = () => {
    const h = clock.tick();
    db.run(
      "INSERT INTO config (key, value, version, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [hlcKey, h, iso()],
    );
    return h;
  };

  const settings = new SettingsStore(db, iso);
  const s = settings.get();
  const deps = { db, hash: sha256, newId, now: iso, stamp };
  const cash = new CashRepo({ ...deps, options: {
      // lus à chaque opération : un réglage modifié s'applique tout de suite, sans redémarrer
      get varianceThreshold() {
        return settings.get().varianceThreshold;
      },
      get mobileApprovalThreshold() {
        return settings.get().mobileApprovalThreshold;
      },
    } });
  const catalog = new CatalogRepo(deps);
  const stock = new StockRepo({ ...deps, deviceId });
  const kitchen = new KitchenRepo(deps);
  const pos = new PosService({
    db,
    cash,
    catalog,
    stock,
    kitchen,
    vat: () => settings.get().vat,
    newId,
  });
  return {
    db,
    deviceId,
    drawerId: "drawer-1",
    now,
    settings,
    cash,
    catalog,
    stock,
    customers: new CustomerRepo(deps),
    deliveries: new DeliveryRepo(deps),
    kitchen,
    notices: new NotificationRepo(deps),
    bus: new EventEmitter(),
    mobile: new MobileMoneyRepo(deps),
    reports: new ReportRepo({ ...deps, timeZone: s.timeZone }),
    pos,
    printer: opts.printer ?? new ConfiguredPrinter(settings),
    newId,
  };
}
