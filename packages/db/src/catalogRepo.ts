import {
  flattenRecipe,
  validateCatalog,
  type Catalog,
  type CatalogIssue,
  type CatalogItem,
  type Category,
  type ItemStatus,
  type Recipe,
} from "@fastfood/core";
import { appendAudit, type RepoDeps } from "./cashRepo.js";

export class CatalogError extends Error {
  constructor(
    public readonly issues: CatalogIssue[],
  ) {
    super(`CATALOG_INVALID: ${issues.map((i) => i.message).join(" ; ")}`);
  }
}

const FIXED = ["id", "name", "type", "family", "categoryId", "price", "status", "channels"] as const;

interface ItemRow {
  id: string;
  name: string;
  type: CatalogItem["type"];
  family: CatalogItem["family"];
  category_id: string;
  price: number;
  status: CatalogItem["status"];
  channels: string;
  data: string;
  hlc: string;
}

function rowToItem(r: ItemRow): CatalogItem {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    family: r.family,
    categoryId: r.category_id,
    price: r.price,
    status: r.status,
    channels: JSON.parse(r.channels) as CatalogItem["channels"],
    ...(JSON.parse(r.data) as Partial<CatalogItem>),
  };
}

function splitItem(item: CatalogItem): { fixed: Record<string, unknown>; data: Record<string, unknown> } {
  const fixed: Record<string, unknown> = {};
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (v === undefined) continue;
    if ((FIXED as readonly string[]).includes(k)) fixed[k] = v;
    else data[k] = v;
  }
  return { fixed, data };
}

/** Catalogue de vente persistant : validation, journal des modifications, historique des prix, synchronisation (dernier changement gagne). */
export class CatalogRepo {
  constructor(private readonly d: RepoDeps) {}

  private get db() {
    return this.d.db;
  }
  private stamp(): string {
    return this.d.stamp ? this.d.stamp() : this.d.now();
  }

  version(): number {
    const r = this.db.get<{ value: string }>("SELECT value FROM config WHERE key = 'catalog_version'");
    return r ? Number(r.value) : 0;
  }

  private bump(actorId: string): void {
    const v = this.version() + 1;
    this.db.run(
      `INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('catalog_version', ?, 1, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = version + 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      [String(v), this.d.now(), actorId],
    );
  }

  load(): Catalog {
    const categories = this.db
      .all<{ id: string; name: string; parent_id: string | null; sort: number; archived: number; defaults: string }>(
        "SELECT id, name, parent_id, sort, archived, defaults FROM catalog_category ORDER BY sort, name",
      )
      .map((r): Category => ({
        id: r.id,
        name: r.name,
        parentId: r.parent_id,
        sort: r.sort,
        ...(r.archived ? { archived: true } : {}),
        defaults: JSON.parse(r.defaults) as NonNullable<Category["defaults"]>,
      }));
    const items = this.db.all<ItemRow>("SELECT * FROM catalog_item ORDER BY name").map(rowToItem);
    return { version: this.version(), categories, items };
  }

  loadRecipes(): Map<string, Recipe> {
    const rows = this.db.all<{ id: string; portions: number; lines: string }>("SELECT id, portions, lines FROM recipe");
    return new Map(rows.map((r) => [r.id, { id: r.id, portions: r.portions, lines: JSON.parse(r.lines) as Recipe["lines"] }]));
  }

  saveCategory(cat: Category, actorId: string): void {
    this.db.transaction(() => {
      const before = this.db.get<{ id: string }>("SELECT id FROM catalog_category WHERE id = ?", [cat.id]);
      const next = this.load();
      next.categories = [...next.categories.filter((c) => c.id !== cat.id), cat];
      const errors = validateCatalog(next).filter((i) => i.severity === "error" && i.itemId === undefined);
      if (errors.length) throw new CatalogError(errors);
      const hlc = this.stamp();
      this.writeCategory(cat, hlc);
      this.log("category", cat.id, before ? JSON.stringify(this.load().categories.find((c) => c.id === cat.id)) : null, cat, actorId);
      this.enqueue("catalog_category", cat.id, { value: cat }, hlc);
      this.bump(actorId);
    });
  }

  private writeCategory(cat: Category, hlc: string): void {
    this.db.run(
      `INSERT INTO catalog_category (id, name, parent_id, sort, archived, defaults, hlc, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_id = excluded.parent_id, sort = excluded.sort,
         archived = excluded.archived, defaults = excluded.defaults, hlc = excluded.hlc, updated_at = excluded.updated_at`,
      [cat.id, cat.name, cat.parentId, cat.sort, cat.archived ? 1 : 0, JSON.stringify(cat.defaults ?? {}), hlc, this.d.now()],
    );
  }

  saveRecipe(recipe: Recipe, actorId: string): void {
    this.db.transaction(() => {
      const all = this.loadRecipes();
      all.set(recipe.id, recipe);
      flattenRecipe(all, recipe.id); // lève en cas de cycle, de ligne invalide ou de sous-recette inconnue
      const before = this.db.get<{ lines: string }>("SELECT lines FROM recipe WHERE id = ?", [recipe.id]);
      const hlc = this.stamp();
      this.writeRecipe(recipe, hlc);
      this.log("recipe", recipe.id, before?.lines ?? null, recipe, actorId);
      this.enqueue("recipe", recipe.id, { value: recipe }, hlc);
      this.bump(actorId);
    });
  }

  private writeRecipe(r: Recipe, hlc: string): void {
    this.db.run(
      `INSERT INTO recipe (id, portions, lines, hlc, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET portions = excluded.portions, lines = excluded.lines, hlc = excluded.hlc, updated_at = excluded.updated_at`,
      [r.id, r.portions ?? 1, JSON.stringify(r.lines), hlc, this.d.now()],
    );
  }

  saveItem(item: CatalogItem, actorId: string): void {
    this.db.transaction(() => {
      const cat = this.load();
      const prev = cat.items.find((i) => i.id === item.id);
      const next: Catalog = { ...cat, items: [...cat.items.filter((i) => i.id !== item.id), item] };
      const errors = validateCatalog(next, { recipes: this.loadRecipes() }).filter((i) => i.severity === "error" && i.itemId === item.id);
      if (errors.length) throw new CatalogError(errors);
      const hlc = this.stamp();
      this.writeItem(item, hlc);
      this.recordPriceChanges(prev, item, actorId);
      this.log("item", item.id, prev ? JSON.stringify(prev) : null, item, actorId);
      this.enqueue("catalog_item", item.id, { value: item }, hlc);
      this.bump(actorId);
    });
  }

  /** Mise en rupture manuelle (ou reprise) en un geste. */
  setStatus(itemId: string, status: ItemStatus, actorId: string): void {
    this.db.transaction(() => {
      const it = this.load().items.find((i) => i.id === itemId);
      if (!it) throw new CatalogError([{ severity: "error", itemId, message: `Article introuvable : ${itemId}` }]);
      this.saveItem({ ...it, status }, actorId);
    });
  }

  private writeItem(item: CatalogItem, hlc: string): void {
    const { data } = splitItem(item);
    this.db.run(
      `INSERT INTO catalog_item (id, name, type, family, category_id, price, status, channels, data, hlc, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, family = excluded.family, category_id = excluded.category_id,
         price = excluded.price, status = excluded.status, channels = excluded.channels, data = excluded.data, hlc = excluded.hlc, updated_at = excluded.updated_at`,
      [item.id, item.name, item.type, item.family, item.categoryId, item.price, item.status, JSON.stringify(item.channels), JSON.stringify(data), hlc, this.d.now()],
    );
  }

  private recordPriceChanges(prev: CatalogItem | undefined, next: CatalogItem, actorId: string): void {
    const at = this.d.now();
    const add = (variantId: string | null, price: number) =>
      this.db.run("INSERT INTO price_history (id, item_id, variant_id, price, effective_at, changed_by) VALUES (?, ?, ?, ?, ?, ?)", [this.d.newId(), next.id, variantId, price, at, actorId]);
    if (!prev || prev.price !== next.price) add(null, next.price);
    for (const v of next.variants ?? []) {
      const old = prev?.variants?.find((x) => x.id === v.id);
      if (!old || old.price !== v.price) add(v.id, v.price);
    }
  }

  priceHistory(itemId: string): { variantId: string | null; price: number; at: string; by: string }[] {
    return this.db
      .all<{ variant_id: string | null; price: number; effective_at: string; changed_by: string }>(
        "SELECT variant_id, price, effective_at, changed_by FROM price_history WHERE item_id = ? ORDER BY effective_at, rowid",
        [itemId],
      )
      .map((r) => ({ variantId: r.variant_id, price: r.price, at: r.effective_at, by: r.changed_by }));
  }

  changeLog(entityId: string): { at: string; actorId: string; before: unknown; after: unknown }[] {
    return this.db
      .all<{ at: string; actor_id: string; before: string | null; after: string }>(
        "SELECT at, actor_id, before, after FROM catalog_change WHERE entity_id = ? ORDER BY seq",
        [entityId],
      )
      .map((r) => ({ at: r.at, actorId: r.actor_id, before: r.before ? JSON.parse(r.before) : null, after: JSON.parse(r.after) }));
  }

  private log(entity: string, entityId: string, before: string | null, after: unknown, actorId: string): void {
    this.db.run("INSERT INTO catalog_change (at, actor_id, entity, entity_id, before, after) VALUES (?, ?, ?, ?, ?, ?)", [
      this.d.now(),
      actorId,
      entity,
      entityId,
      before,
      JSON.stringify(after),
    ]);
    appendAudit(this.d, { actorId, action: `catalog.${entity}.save`, entity, entityId });
  }

  private enqueue(opType: string, entityId: string, payload: unknown, hlc: string): void {
    this.db.run(
      "INSERT INTO outbox (id, op_type, entity, entity_id, payload, idempotency_key, created_at, hlc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [this.d.newId(), opType, opType.replace("catalog_", ""), entityId, JSON.stringify(payload), `${opType}:${entityId}:${hlc}`, this.d.now(), hlc],
    );
  }

  /** Reçoit une modification d'un autre poste : le changement le plus récent (HLC) gagne ; rejouable sans effet. */
  applyRemote(op: { opType: string; entityId: string; payload: string; hlc: string | null }): boolean {
    if (!op.hlc) return false;
    const p = JSON.parse(op.payload) as { value: unknown };
    const newer = (table: string): boolean => {
      const cur = this.db.get<{ hlc: string }>(`SELECT hlc FROM ${table} WHERE id = ?`, [op.entityId]);
      return !cur || cur.hlc < op.hlc!;
    };
    if (op.opType === "catalog_category" && newer("catalog_category")) this.writeCategory(p.value as Category, op.hlc);
    else if (op.opType === "catalog_item" && newer("catalog_item")) this.writeItem(p.value as CatalogItem, op.hlc);
    else if (op.opType === "recipe" && newer("recipe")) this.writeRecipe(p.value as Recipe, op.hlc);
    else return false;
    this.bump("sync");
    return true;
  }
}
