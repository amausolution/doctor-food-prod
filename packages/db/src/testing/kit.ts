import { createHash } from "node:crypto";
import { demoCatalog, demoRecipes, demoVat, type VatConfig } from "@fastfood/core";
import { CashRepo, CatalogRepo, CustomerRepo, KitchenRepo, MobileMoneyRepo, PosService, ReportRepo, StockRepo, migrate, migrations, type SqlDriver, type StockItem } from "../index.js";
import { openNodeSqlite } from "./nodeSqlite.js";

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export const DEMO_STOCK: StockItem[] = [
  { id: "bread", name: "Pain burger", kind: "ingredient", baseUnit: "pc", minQty: 20 },
  { id: "patty", name: "Steak haché", kind: "ingredient", baseUnit: "g", minQty: 3000 },
  { id: "onion", name: "Oignon", kind: "ingredient", baseUnit: "g" },
  { id: "mayo", name: "Mayonnaise", kind: "ingredient", baseUnit: "ml" },
  { id: "fries", name: "Frites surgelées", kind: "ingredient", baseUnit: "g" },
  { id: "cheese-slice", name: "Tranche de fromage", kind: "ingredient", baseUnit: "pc" },
  { id: "cola-can", name: "Coca 33cl", kind: "resold", baseUnit: "pc", purchaseUnitName: "carton", purchaseUnitFactor: 24 },
  { id: "fanta-can", name: "Fanta 33cl", kind: "resold", baseUnit: "pc", purchaseUnitName: "carton", purchaseUnitFactor: 24 },
];

export interface World {
  db: SqlDriver & { close(): void };
  cash: CashRepo;
  catalog: CatalogRepo;
  stock: StockRepo;
  mobile: MobileMoneyRepo;
  customers: CustomerRepo;
  kitchen: KitchenRepo;
  reports: ReportRepo;
  pos: PosService;
  vat: { value: VatConfig };
  time: { ms: number };
  deviceId: string;
  /** Ouvre une session de caisse avec 20 000 FCFA de fond et renvoie son id. */
  openSession(operator?: string, drawer?: string): string;
}

/** Monde de test complet : base migrée, utilisateurs, poste, catalogue de démonstration et stock initial vide. */
export function makeWorld(opts: { deviceId?: string; hlc?: () => string; seedCatalog?: boolean; startMs?: number; time?: { ms: number }; seedStock?: boolean } = {}): World {
  const deviceId = opts.deviceId ?? "dev1";
  const db = openNodeSqlite();
  migrate(db, migrations);
  const time = opts.time ?? { ms: opts.startMs ?? Date.parse("2026-03-10T08:00:00Z") };
  let n = 0;
  const newId = () => `${deviceId}-${++n}`;
  const now = () => new Date((time.ms += 10)).toISOString();
  db.run("INSERT INTO establishment (id, name, created_at) VALUES ('e1','Chez Test','2026-01-01T00:00:00Z')");
  db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES (?, 'e1', ?, 'pos', '2026-01-01T00:00:00Z')", [deviceId, deviceId]);
  for (const [id, role] of [[`${deviceId}-cashier`, "cashier"], [`${deviceId}-cashier2`, "cashier"], ["u-mgr", "manager"]] as const) {
    db.run("INSERT OR IGNORE INTO app_user (id, establishment_id, display_name, role, created_at) VALUES (?, 'e1', ?, ?, '2026-01-01T00:00:00Z')", [id, id, role]);
  }
  const deps = { db, hash: sha, newId, now, ...(opts.hlc ? { stamp: opts.hlc } : {}) };
  const cash = new CashRepo(deps);
  cash.ensureTicketSequence(deviceId, deviceId.toUpperCase().slice(0, 4));
  const catalog = new CatalogRepo(deps);
  const stock = new StockRepo({ ...deps, deviceId });
  stock.ensureLocation("main", "Réserve");
  if (opts.seedStock !== false) for (const it of DEMO_STOCK) stock.saveItem(it);
  if (opts.seedCatalog !== false) {
    const demo = demoCatalog();
    for (const c of demo.categories) catalog.saveCategory(c, "u-mgr");
    for (const r of demoRecipes.values()) catalog.saveRecipe(r, "u-mgr");
    // suppléments et plats simples d'abord (les menus référencent les articles)
    const order = ["cheese", "coca", "fanta", "fries", "burger", "menu-burger"];
    for (const id of order) catalog.saveItem(demo.items.find((i) => i.id === id)!, "u-mgr");
  }
  const vat = { value: demoVat };
  const kitchen = new KitchenRepo(deps);
  const pos = new PosService({ db, cash, catalog, stock, kitchen, vat: () => vat.value, newId });
  return {
    db,
    cash,
    catalog,
    stock,
    mobile: new MobileMoneyRepo(deps),
    customers: new CustomerRepo(deps),
    kitchen,
    reports: new ReportRepo({ ...deps, timeZone: "Africa/Dakar" }),
    pos,
    vat,
    time,
    deviceId,
    openSession: (operator = `${deviceId}-cashier`, drawer = `${deviceId}-drawer`) =>
      cash.openSession({ deviceId, drawerId: drawer, operatorId: operator, openingFloat: 20000, businessDay: "2026-03-10" }),
  };
}

/** Réception initiale réaliste : de quoi vendre quelques dizaines de burgers. */
export function stockUp(w: World): void {
  w.stock.receive({
    actorId: "u-mgr",
    lines: [
      { itemId: "bread", qty: 100, totalCost: 10000 },
      { itemId: "patty", qty: 10000, totalCost: 35000 },
      { itemId: "onion", qty: 5000, totalCost: 2500 },
      { itemId: "mayo", qty: 10000, totalCost: 8000 },
      { itemId: "fries", qty: 20000, totalCost: 16000 },
      { itemId: "cheese-slice", qty: 100, totalCost: 7000 },
      { itemId: "cola-can", qty: 48, totalCost: 14400 },
      { itemId: "fanta-can", qty: 24, totalCost: 7200 },
    ],
  });
}
