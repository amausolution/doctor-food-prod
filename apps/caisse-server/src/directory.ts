import type { AppContext } from "./context.js";
import { defaultAccess, type Role } from "./auth.js";
import type { Settings } from "./settings.js";

/**
 * Annuaire commun poste ↔ serveur, dans les DEUX sens : les comptes du personnel et les réglages créés ou modifiés
 * en ligne (PWA du gérant) arrivent sur le poste ; ceux créés ou modifiés sur le poste partent vers le serveur.
 * Règle de conflit : la modification la plus récente gagne (date de dernière modification de chaque compte / des réglages).
 * Rien n'est effacé : un compte se désactive, ou est marqué « supprimé » (il disparaît de l'équipe, l'historique reste).
 */
export interface ServerUser {
  id: string;
  name: string;
  role: Role;
  pinHash: string;
  access: ("desktop" | "pwa")[];
  active: boolean;
  /** Supprimé par l'administrateur : définitif (la ligne reste pour l'historique). */
  deleted?: boolean;
  updatedAt: string;
}
export interface Directory {
  users: ServerUser[];
  config: { settings?: Record<string, any> } | null;
  /** Date de dernière modification des réglages sur le serveur (null : jamais enregistrés). */
  configUpdatedAt: string | null;
}

const ROLES: Role[] = ["admin", "manager", "cashier", "kitchen", "accountant"];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ts = (v: string | null | undefined) => (v ? Date.parse(v) || 0 : 0);
/** À la seconde : le serveur range ses dates sans millisecondes ; sans cela, un même instant paraîtrait « plus récent » d'un côté. */
const sec = (v: string | null | undefined) => Math.floor(ts(v) / 1000);

/** Réglages communs ; le nom de l'imprimante, sa table de caractères et le tiroir restent propres à chaque PC. */
const SHARED = ["receiptFooter", "receiptWidth", "vat", "timeZone", "businessDayCutoff", "cashRoundingStep", "discountApprovalPercent", "mobileApprovalThreshold", "varianceThreshold", "usualOpening"] as const;

function settingsPatch(ctx: AppContext, c: Record<string, any>): Partial<Settings> {
  const cur = ctx.settings.get();
  const patch: Record<string, unknown> = {};
  for (const k of SHARED) if (c[k] !== undefined) patch[k] = c[k];
  if (c.establishment && typeof c.establishment === "object") patch.establishment = { ...cur.establishment, ...c.establishment };
  if (c.printer && typeof c.printer === "object") patch.printer = { ...cur.printer, style: c.printer.style ?? cur.printer.style, logoGap: c.printer.logoGap ?? cur.printer.logoGap, logoSize: c.printer.logoSize ?? cur.printer.logoSize };
  return patch as Partial<Settings>;
}

/** Réglages à envoyer au serveur (sans ce qui est propre à ce PC). */
export function sharedSettings(ctx: AppContext): Record<string, unknown> {
  const s = ctx.settings.get();
  const out: Record<string, unknown> = { establishment: s.establishment, printer: { style: s.printer.style, logoGap: s.printer.logoGap, logoSize: s.printer.logoSize } };
  for (const k of SHARED) out[k] = s[k];
  return out;
}

export const settingsUpdatedAt = (ctx: AppContext): string | null => ctx.db.get<{ updated_at: string }>("SELECT updated_at FROM config WHERE key = 'settings'")?.updated_at ?? null;

export function hasServerManager(users: ServerUser[]): boolean {
  return users.some((u) => u.active && (u.role === "manager" || u.role === "admin") && u.access.includes("desktop"));
}

interface LocalRow {
  id: string;
  display_name: string;
  role: Role;
  pin_hash: string | null;
  access: string;
  active: number;
  deleted: number;
  updated_at: string | null;
  created_at: string;
}
const localRows = (ctx: AppContext) => ctx.db.all<LocalRow>("SELECT id, display_name, role, pin_hash, access, active, deleted, updated_at, created_at FROM app_user");
const localTime = (r: LocalRow) => ts(r.updated_at ?? r.created_at);

/** Serveur → poste : applique ce qui est plus récent côté serveur. L'établissement doit déjà exister. */
export function applyDirectory(ctx: AppContext, dir: Directory, opts: { force?: boolean } = {}): { users: number; configApplied: boolean } {
  const est = ctx.db.get<{ id: string }>("SELECT id FROM establishment LIMIT 1");
  if (!est) return { users: 0, configApplied: false };
  let changed = 0;
  const local = new Map(localRows(ctx).map((r) => [r.id, r]));
  ctx.db.transaction(() => {
    for (const u of dir.users) {
      if (!ID.test(u.id) || !ROLES.includes(u.role) || typeof u.pinHash !== "string" || !u.pinHash || !u.name || !u.updatedAt) continue;
      const access = JSON.stringify(Array.isArray(u.access) ? u.access : defaultAccess(u.role));
      const row = local.get(u.id);
      if (!row) {
        ctx.db.run("INSERT INTO app_user (id, establishment_id, display_name, role, pin_hash, access, active, deleted, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", [u.id, est.id, u.name, u.role, u.pinHash, access, u.active && !u.deleted ? 1 : 0, u.deleted ? 1 : 0, u.updatedAt, u.updatedAt]);
        changed++;
      } else if (u.deleted && !row.deleted) {
        // une suppression faite en ligne l'emporte toujours (même face à une modification locale plus récente)
        ctx.db.run("UPDATE app_user SET active = 0, access = '[]', deleted = 1, updated_at = ? WHERE id = ?", [u.updatedAt, u.id]);
        ctx.db.run("DELETE FROM auth_session WHERE user_id = ?", [u.id]);
        changed++;
      } else if (!row.deleted && sec(u.updatedAt) > Math.floor(localTime(row) / 1000)) {
        // l'horodatage du serveur est conservé tel quel : le renvoyer au serveur ne provoque pas d'aller-retour
        if (row.pin_hash !== u.pinHash) ctx.db.run("DELETE FROM auth_session WHERE user_id = ?", [u.id]); // PIN changé ailleurs : l'ancienne session ne vaut plus
        ctx.db.run("UPDATE app_user SET display_name = ?, role = ?, pin_hash = ?, access = ?, active = ?, updated_at = ? WHERE id = ?", [u.name, u.role, u.pinHash, access, u.active ? 1 : 0, u.updatedAt, u.id]);
        changed++;
      }
    }
  });
  let configApplied = false;
  const settings = dir.config?.settings;
  if (settings && (opts.force || ts(dir.configUpdatedAt) > ts(settingsUpdatedAt(ctx)))) {
    try {
      ctx.settings.update(settingsPatch(ctx, settings), "serveur");
      // même date que sur le serveur : pas de renvoi inutile
      if (dir.configUpdatedAt) ctx.db.run("UPDATE config SET updated_at = ? WHERE key = 'settings'", [dir.configUpdatedAt]);
      configApplied = true;
    } catch {
      /* réglage reçu invalide : on garde les valeurs actuelles */
    }
  }
  return { users: changed, configApplied };
}

/** Poste → serveur : comptes plus récents ici que sur le serveur (ou inconnus de lui). */
export function staffToPush(ctx: AppContext, dir: Directory): { id: string; name: string; role: Role; pinHash: string; access: string[]; active: boolean; deleted?: boolean; updatedAt: string }[] {
  const remote = new Map(dir.users.map((u) => [u.id, sec(u.updatedAt)]));
  return localRows(ctx)
    .filter((r) => r.pin_hash && ID.test(r.id) && (!remote.has(r.id) || Math.floor(localTime(r) / 1000) > remote.get(r.id)!))
    .map((r) => ({ id: r.id, name: r.display_name, role: r.role, pinHash: r.pin_hash!, access: JSON.parse(r.access) as string[], active: r.active === 1, ...(r.deleted ? { deleted: true } : {}), updatedAt: r.updated_at ?? r.created_at }));
}

/** Poste → serveur : réglages plus récents ici. */
export function configToPush(ctx: AppContext, dir: Directory): { settings: Record<string, unknown>; updatedAt: string } | null {
  const mine = settingsUpdatedAt(ctx);
  if (!mine || ts(mine) <= ts(dir.configUpdatedAt)) return null;
  return { settings: sharedSettings(ctx), updatedAt: mine };
}
