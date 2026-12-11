import { demoCatalog, demoRecipes } from "@fastfood/core";
import type { StockItem } from "@fastfood/db";
import type { AppContext } from "./context.js";
import { defaultAccess, type Role } from "./auth.js";
import { hashPin } from "./pin.js";
import { MENU_FIRST_RECEIPT, MENU_STOCK, menuCatalog } from "./seedMenu.js";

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


/** Comptes de démonstration (codes PIN à changer avant la mise en service). */
export const DEMO_USERS = [
  { id: "u-awa", name: "Awa", role: "cashier", pin: "1111" },
  { id: "u-moussa", name: "Moussa", role: "cashier", pin: "2222" },
  { id: "u-fatou", name: "Fatou", role: "manager", pin: "1234" },
  { id: "u-ibou", name: "Ibrahima", role: "kitchen", pin: "3333" },
] as const;

export const isSeeded = (ctx: AppContext) => Boolean(ctx.db.get("SELECT id FROM establishment LIMIT 1"));

/**
 * Premier lancement : établissement, poste, comptes, catalogue et stock de démonstration.
 * `menu: "test"` : petit menu historique utilisé par les tests ; `"maquette"` (défaut) : menu Dr. Food (maquettes + spécialités sénégalaises).
 */
export function seedDemo(ctx: AppContext, opts: { withStock?: boolean; menu?: "maquette" | "test" } = {}): void {
  const useTest = opts.menu === "test";
  const at = ctx.now().toISOString();
  ctx.db.transaction(() => {
    ctx.db.run("INSERT INTO establishment (id, name, created_at) VALUES ('e1', ?, ?)", [ctx.settings.get().establishment.name, at]);
    ctx.db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES (?, 'e1', 'Caisse 1', 'pos', ?)", [ctx.deviceId, at]);
    for (const u of DEMO_USERS) {
      ctx.db.run("INSERT INTO app_user (id, establishment_id, display_name, role, pin_hash, access, created_at) VALUES (?, 'e1', ?, ?, ?, ?, ?)", [u.id, u.name, u.role, hashPin(u.pin), JSON.stringify(defaultAccess(u.role as Role)), at]);
    }
    ctx.cash.ensureTicketSequence(ctx.deviceId, "C1");
    ctx.stock.ensureLocation("main", "Réserve");
    for (const it of useTest ? DEMO_STOCK : MENU_STOCK) ctx.stock.saveItem(it);
    if (useTest) {
      const demo = demoCatalog();
      for (const c of demo.categories) ctx.catalog.saveCategory(c, "u-fatou");
      for (const r of demoRecipes.values()) ctx.catalog.saveRecipe(r, "u-fatou");
      // suppléments et plats simples d'abord : les menus référencent les articles
      for (const id of ["cheese", "coca", "fanta", "fries", "burger", "menu-burger"]) ctx.catalog.saveItem(demo.items.find((i) => i.id === id)!, "u-fatou");
    } else {
      const m = menuCatalog();
      for (const c of m.categories) ctx.catalog.saveCategory(c, "u-fatou");
      for (const r of m.recipes) ctx.catalog.saveRecipe(r, "u-fatou");
      for (const i of m.items) ctx.catalog.saveItem(i, "u-fatou");
    }
    if (opts.withStock !== false) {
      ctx.stock.receive({
        actorId: "u-fatou",
        lines: useTest
          ? [
              { itemId: "bread", qty: 100, totalCost: 10000 },
              { itemId: "patty", qty: 10000, totalCost: 35000 },
              { itemId: "onion", qty: 5000, totalCost: 2500 },
              { itemId: "mayo", qty: 10000, totalCost: 8000 },
              { itemId: "fries", qty: 20000, totalCost: 16000 },
              { itemId: "cheese-slice", qty: 100, totalCost: 7000 },
              { itemId: "cola-can", qty: 48, totalCost: 14400 },
              { itemId: "fanta-can", qty: 24, totalCost: 7200 },
            ]
          : MENU_FIRST_RECEIPT,
      });
    }
    ctx.customers.upsert({ phone: "77 123 45 67", name: "Mamadou Diop", address: "Médina, rue 11" }, "u-awa");
    ctx.customers.upsert({ phone: "78 765 43 21", name: "Aïssatou Ba", address: "Sacré-Cœur 3" }, "u-awa");
  });
}

/**
 * Installation réelle (assistant de premier lancement) : le restaurant, son gérant et, au choix, le menu Dr. Food (stock à zéro).
 * Aucune donnée fictive : pas de caissier de démonstration, pas de clients, pas de réception.
 */
export function seedNew(ctx: AppContext, input: { establishment: { name: string; address?: string; phone?: string }; manager: { name: string; pin: string } | null; withMenu: boolean }): string {
  const name = input.establishment.name.trim();
  // sans gérant local : les comptes viennent du serveur (annuaire central)
  const mgr = input.manager ? input.manager.name.trim() : "";
  if (!name) throw new Error("Le nom du restaurant est obligatoire");
  if (input.manager && !mgr) throw new Error("Le nom du gérant est obligatoire");
  const pinHash = input.manager ? hashPin(input.manager.pin) : ""; // refuse un code hors 4 à 8 chiffres avant toute écriture
  const at = ctx.now().toISOString();
  const id = `u-${ctx.newId()}`;
  ctx.settings.update({ establishment: { ...ctx.settings.get().establishment, name, address: input.establishment.address?.trim() ?? "", phone: input.establishment.phone?.trim() ?? "" } }, "setup");
  ctx.db.transaction(() => {
    ctx.db.run("INSERT INTO establishment (id, name, created_at) VALUES ('e1', ?, ?)", [name, at]);
    ctx.db.run("INSERT INTO device (id, establishment_id, name, kind, paired_at) VALUES (?, 'e1', 'Caisse 1', 'pos', ?)", [ctx.deviceId, at]);
    if (input.manager) ctx.db.run("INSERT INTO app_user (id, establishment_id, display_name, role, pin_hash, access, created_at) VALUES (?, 'e1', ?, 'manager', ?, ?, ?)", [id, mgr, pinHash, JSON.stringify(defaultAccess("manager")), at]);
    ctx.cash.ensureTicketSequence(ctx.deviceId, "C1");
    ctx.stock.ensureLocation("main", "Réserve");
    if (input.withMenu) {
      for (const it of MENU_STOCK) ctx.stock.saveItem(it);
      const m = menuCatalog();
      for (const c of m.categories) ctx.catalog.saveCategory(c, id);
      for (const r of m.recipes) ctx.catalog.saveRecipe(r, id);
      for (const i of m.items) ctx.catalog.saveItem(i, id);
    }
  });
  return id;
}
