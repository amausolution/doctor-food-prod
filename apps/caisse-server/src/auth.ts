import { createHash, randomBytes } from "node:crypto";
import type { Approver } from "@fastfood/core";
import type { AppContext } from "./context.js";
import { verifyPin } from "./pin.js";

export type Role = "admin" | "manager" | "cashier" | "kitchen" | "accountant";

export type App = "desktop" | "pwa";
/** « kitchen » : écran de cuisine servi sur le réseau local du restaurant (tablette) ; seuls les comptes cuisine y entrent. */
export type AppMode = "desktop" | "pwa" | "all" | "kitchen";

export interface Operator {
  id: string;
  name: string;
  role: Role;
  access: App[];
}

/** Accès par défaut selon le rôle (modifiable compte par compte dans « Équipe »). */
export const defaultAccess = (role: Role): App[] => (role === "cashier" ? ["desktop"] : role === "kitchen" || role === "accountant" ? ["pwa"] : ["desktop", "pwa"]);

const parseAccess = (json: string): App[] => {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v.filter((x) => x === "desktop" || x === "pwa") as App[]) : [];
  } catch {
    return [];
  }
};

/** Ce compte peut-il entrer dans l'application servie par ce serveur ? */
export const allowedIn = (u: { access: App[]; role?: Role }, mode: AppMode): boolean =>
  mode === "all" ? u.access.length > 0 : mode === "kitchen" ? u.access.includes("pwa") && u.role === "kitchen" : u.access.includes(mode);

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

const MANAGERS: Role[] = ["manager", "admin"];

/** Connexions des opérateurs : PIN, blocage temporaire après des échecs répétés, expiration par inactivité. */
export class Auth {
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(
    private readonly ctx: AppContext,
    private readonly mode: AppMode = "all",
  ) {}

  /** Comptes actifs qui ont le droit d'entrer ici : les autres n'apparaissent même pas à l'écran de connexion. */
  operators(): Operator[] {
    return this.ctx.db
      .all<{ id: string; display_name: string; role: Role; access: string }>("SELECT id, display_name, role, access FROM app_user WHERE active = 1 ORDER BY display_name")
      .map((u) => ({ id: u.id, name: u.display_name, role: u.role, access: parseAccess(u.access) }))
      .filter((u) => allowedIn(u, this.mode));
  }

  /** Réinitialisation du PIN par un responsable : lève un éventuel blocage et ferme les sessions ouvertes de ce compte. */
  resetFor(userId: string): void {
    this.failures.delete(userId);
    this.ctx.db.run("DELETE FROM auth_session WHERE user_id = ?", [userId]);
  }

  /** Levée du blocage seule (le responsable qui change son propre PIN garde sa session). */
  unlock(userId: string): void {
    this.failures.delete(userId);
  }

  private check(userId: string, pin: string): Operator {
    const now = this.ctx.now().getTime();
    const f = this.failures.get(userId);
    if (f && f.lockedUntil > now) {
      throw new HttpError(429, "PIN_LOCKED", `Trop d'essais : réessayez dans ${Math.ceil((f.lockedUntil - now) / 1000)} s`);
    }
    const row = this.ctx.db.get<{ id: string; display_name: string; role: Role; pin_hash: string | null; access: string }>(
      "SELECT id, display_name, role, pin_hash, access FROM app_user WHERE id = ? AND active = 1",
      [userId],
    );
    const ok = verifyPin(pin, row?.pin_hash ?? null) && Boolean(row);
    if (!ok) {
      const { pinMaxAttempts, pinLockSeconds } = this.ctx.settings.get().operators;
      const count = (f && f.lockedUntil <= now && f.count >= pinMaxAttempts ? 0 : (f?.count ?? 0)) + 1;
      this.failures.set(userId, { count, lockedUntil: count >= pinMaxAttempts ? now + pinLockSeconds * 1000 : 0 });
      throw new HttpError(401, "BAD_PIN", "Code PIN incorrect");
    }
    this.failures.delete(userId);
    const op: Operator = { id: row!.id, name: row!.display_name, role: row!.role, access: parseAccess(row!.access) };
    // Le PIN est juste mais le compte n'a pas le droit d'entrer ici : refus net, sans rien révéler de plus.
    if (!allowedIn(op, this.mode)) throw new HttpError(403, "ACCESS_DENIED", "Ce compte n'a pas accès à cette application");
    return op;
  }

  /** Délai d'inactivité avant déconnexion : verrouillage rapide à la caisse, longue durée sur la PWA (téléphone du gérant). */
  private idleMs(): number {
    const o = this.ctx.settings.get().operators;
    return this.mode === "pwa" || this.mode === "kitchen" ? o.pwaIdleDays * 86_400_000 : o.idleMinutes * 60_000;
  }

  login(userId: string, pin: string, device?: string): { token: string; user: Operator; persistent: boolean } {
    const user = this.check(userId, pin);
    const token = randomBytes(24).toString("hex");
    const at = this.ctx.now().toISOString();
    this.ctx.db.run("INSERT INTO auth_session (token_hash, user_id, mode, created_at, last_seen, device) VALUES (?, ?, ?, ?, ?, ?)", [hashToken(token), user.id, this.mode, at, at, device?.slice(0, 120) ?? null]);
    // ménage : connexions expirées
    const limit = new Date(this.ctx.now().getTime() - this.idleMs()).toISOString();
    this.ctx.db.run("DELETE FROM auth_session WHERE mode = ? AND last_seen < ?", [this.mode, limit]);
    return { token, user, persistent: this.mode === "pwa" || this.mode === "kitchen" };
  }

  logout(token: string): void {
    this.ctx.db.run("DELETE FROM auth_session WHERE token_hash = ?", [hashToken(token)]);
  }

  /** Renvoie l'opérateur connecté ou lève 401 ; prolonge la connexion. Droits relus à chaque requête : retirer un accès coupe la connexion aussitôt. */
  resolve(token: string | undefined): Operator {
    const bad = () => new HttpError(401, "NOT_LOGGED_IN", "Connexion requise");
    if (!token) throw bad();
    const h = hashToken(token);
    const row = this.ctx.db.get<{ user_id: string; mode: string; last_seen: string; display_name: string; role: Role; access: string; active: number }>(
      `SELECT a.user_id, a.mode, a.last_seen, u.display_name, u.role, u.access, u.active FROM auth_session a JOIN app_user u ON u.id = a.user_id WHERE a.token_hash = ?`,
      [h],
    );
    const now = this.ctx.now().getTime();
    if (!row) throw bad();
    if (row.mode !== this.mode) throw bad(); // jeton d'une autre application (PWA ↔ poste caisse) : refusé sans l'effacer
    if (now - new Date(row.last_seen).getTime() > this.idleMs()) {
      this.ctx.db.run("DELETE FROM auth_session WHERE token_hash = ?", [h]);
      throw bad();
    }
    const fresh: Operator = { id: row.user_id, name: row.display_name, role: row.role, access: parseAccess(row.access) };
    if (row.active !== 1 || !allowedIn(fresh, this.mode)) {
      this.ctx.db.run("DELETE FROM auth_session WHERE token_hash = ?", [h]);
      throw bad();
    }
    if (now - new Date(row.last_seen).getTime() > 60_000) this.ctx.db.run("UPDATE auth_session SET last_seen = ? WHERE token_hash = ?", [new Date(now).toISOString(), h]);
    return fresh;
  }

  /**
   * Validation d'une action sensible (mouvement de caisse, tiroir sans vente, annulation…).
   * Un manager connecté valide lui-même ; sinon un manager saisit son PIN sur le poste.
   */
  approver(user: Operator, approval?: { userId?: string; pin?: string }): Approver {
    if (MANAGERS.includes(user.role)) return { userId: user.id, role: user.role };
    if (!approval?.userId || !approval.pin) throw new HttpError(403, "APPROVAL_REQUIRED", "Validation d'un manager requise");
    const m = this.check(approval.userId, approval.pin);
    if (!MANAGERS.includes(m.role)) throw new HttpError(403, "APPROVAL_REQUIRED", "Cet utilisateur n'est pas manager");
    return { userId: m.id, role: m.role };
  }
}

export const can = {
  sell: (u: Operator) => ["cashier", "manager", "admin"].includes(u.role),
  kitchen: (u: Operator) => ["kitchen", "cashier", "manager", "admin"].includes(u.role),
  manage: (u: Operator) => MANAGERS.includes(u.role),
};
