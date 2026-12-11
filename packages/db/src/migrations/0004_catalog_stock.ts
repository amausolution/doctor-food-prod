import type { Migration } from "../migrate.js";

/**
 * Catalogue (catégories, articles, recettes) avec journal des modifications et historique des prix ;
 * stock par événements (immuables), fournisseurs, réceptions, inventaires.
 * Les événements de stock n'ont PAS de clé étrangère vers les articles : ce sont des faits qui peuvent
 * arriver d'un autre poste avant la fiche de l'article (la synchronisation du catalogue suit son propre ordre).
 */
export const migration0004: Migration = {
  version: 4,
  name: "catalog_stock",
  sql: `
CREATE TABLE catalog_category (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES catalog_category(id),
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
  defaults TEXT NOT NULL DEFAULT '{}',
  hlc TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE catalog_item (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('prepared','resold','menu','supplement','service')),
  family TEXT NOT NULL CHECK (family IN ('food','drink','dessert','side','menu','supplement','service')),
  category_id TEXT NOT NULL REFERENCES catalog_category(id),
  price INTEGER NOT NULL CHECK (price >= 0),
  status TEXT NOT NULL CHECK (status IN ('active','hidden','out_of_stock','archived')),
  channels TEXT NOT NULL DEFAULT '[]',
  data TEXT NOT NULL DEFAULT '{}',
  hlc TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX ix_item_category ON catalog_item(category_id);

CREATE TABLE recipe (
  id TEXT PRIMARY KEY,
  portions INTEGER NOT NULL DEFAULT 1 CHECK (portions > 0),
  lines TEXT NOT NULL,
  hlc TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE catalog_change (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before TEXT,
  after TEXT NOT NULL
) STRICT;

CREATE TABLE price_history (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  variant_id TEXT,
  price INTEGER NOT NULL CHECK (price >= 0),
  effective_at TEXT NOT NULL,
  changed_by TEXT NOT NULL
) STRICT;
CREATE INDEX ix_price_history_item ON price_history(item_id, effective_at);

CREATE TABLE stock_location (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
) STRICT;

CREATE TABLE stock_item (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ingredient','resold','semi_finished','packaging')),
  base_unit TEXT NOT NULL CHECK (base_unit IN ('g','ml','pc')),
  purchase_unit_name TEXT,
  purchase_unit_factor INTEGER NOT NULL DEFAULT 1 CHECK (purchase_unit_factor > 0),
  min_qty INTEGER NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
  target_qty INTEGER CHECK (target_qty IS NULL OR target_qty >= 0),
  block_when_out INTEGER NOT NULL DEFAULT 0 CHECK (block_when_out IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  hlc TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE stock_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('receipt','sale','sale_restock','sale_waste','waste','adjustment','transfer_out','transfer_in')),
  item_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty <> 0),
  value INTEGER CHECK (value IS NULL OR value >= 0),
  reason TEXT,
  ref TEXT,
  lot TEXT,
  dlc TEXT,
  hlc TEXT NOT NULL,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  origin_device TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE
) STRICT;
CREATE INDEX ix_stock_event_item ON stock_event(item_id, location_id);
CREATE INDEX ix_stock_event_ref ON stock_event(ref);
CREATE TRIGGER trg_stock_event_no_update BEFORE UPDATE ON stock_event BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_stock_event_no_delete BEFORE DELETE ON stock_event BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_catalog_change_no_update BEFORE UPDATE ON catalog_change BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_catalog_change_no_delete BEFORE DELETE ON catalog_change BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_price_history_no_update BEFORE UPDATE ON price_history BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_price_history_no_delete BEFORE DELETE ON price_history BEGIN SELECT RAISE(ABORT, 'IMMUTABLE'); END;
CREATE TRIGGER trg_catalog_item_no_delete BEFORE DELETE ON catalog_item BEGIN SELECT RAISE(ABORT, 'ARCHIVE_INSTEAD_OF_DELETE'); END;
CREATE TRIGGER trg_catalog_category_no_delete BEFORE DELETE ON catalog_category BEGIN SELECT RAISE(ABORT, 'ARCHIVE_INSTEAD_OF_DELETE'); END;

CREATE TABLE supplier (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  payment_terms TEXT NOT NULL DEFAULT 'cash' CHECK (payment_terms IN ('cash','credit','wave','orange_money')),
  lead_days INTEGER NOT NULL DEFAULT 1 CHECK (lead_days >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
) STRICT;

CREATE TABLE receipt (
  id TEXT PRIMARY KEY,
  supplier_id TEXT REFERENCES supplier(id),
  delivery_note TEXT,
  received_at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  note TEXT
) STRICT;
CREATE TABLE receipt_line (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES receipt(id),
  stock_item_id TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  total_cost INTEGER NOT NULL CHECK (total_cost >= 0),
  lot TEXT,
  dlc TEXT
) STRICT;

CREATE TABLE inventory_count (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','validated')),
  started_at TEXT NOT NULL,
  started_by TEXT NOT NULL,
  validated_at TEXT,
  validated_by TEXT
) STRICT;
CREATE TABLE inventory_line (
  count_id TEXT NOT NULL REFERENCES inventory_count(id),
  item_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  theoretical INTEGER NOT NULL,
  counted INTEGER NOT NULL CHECK (counted >= 0),
  delta INTEGER NOT NULL,
  value INTEGER NOT NULL,
  reason TEXT,
  PRIMARY KEY (count_id, item_id, location_id)
) STRICT;
CREATE TRIGGER trg_inventory_validated_final BEFORE UPDATE ON inventory_count
WHEN OLD.status = 'validated' BEGIN SELECT RAISE(ABORT, 'INVENTORY_VALIDATED_IMMUTABLE'); END;
CREATE TRIGGER trg_inventory_line_locked BEFORE INSERT ON inventory_line
WHEN (SELECT status FROM inventory_count WHERE id = NEW.count_id) <> 'open' BEGIN SELECT RAISE(ABORT, 'INVENTORY_VALIDATED_IMMUTABLE'); END;

ALTER TABLE order_line ADD COLUMN kind TEXT NOT NULL DEFAULT 'item' CHECK (kind IN ('item','modifier','supplement','menu_component'));
ALTER TABLE order_line ADD COLUMN allocated_share INTEGER CHECK (allocated_share IS NULL OR allocated_share >= 0);
`,
};
