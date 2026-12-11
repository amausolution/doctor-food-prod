import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { decryptBackup, encryptBackup, generateRecoveryKey, isEncryptedBackup, normalizeRecoveryKey } from "./backupCrypto.js";
import { HttpTransport, SyncEngine, pairDevice, type SyncStatus } from "@fastfood/sync";
import type { KitchenStatus } from "@fastfood/db";
import type { AppContext } from "./context.js";
import { applyDirectory, configToPush, staffToPush, type Directory, type ServerUser } from "./directory.js";
import { SnapshotPublisher, type Source } from "./snapshots.js";

// Vite ne connaît pas encore `node:sqlite` : chargement par require (comme packages/db).
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/**
 * Protection des données : (1) copie locale compressée à intervalles réguliers, (2) copie en ligne chez le serveur Laravel,
 * (3) synchronisation en continu (menu, stock, caisse) tant qu'internet est là. Rien de tout cela n'est nécessaire pour vendre :
 * tout échec est noté et réessayé, jamais bloquant.
 */

export interface CloudLink {
  baseUrl: string;
  deviceId: string;
  deviceKey: string;
  pairedAt: string;
}
export interface BackupInfo {
  at: string;
  localFile: string | null;
  bytes: number;
  cloud: "ok" | "failed" | "not_linked";
  error: string | null;
}
export interface CloudStatus {
  encrypted: boolean;
  linked: boolean;
  baseUrl: string | null;
  sync: SyncStatus | null;
  /** Suivi à distance : instantanés publiés en ligne pour la PWA du gérant. */
  remote: { active: boolean; lastPublishAt: string | null; lastError: string | null; keys: number };
  lastSyncAt: string | null;
  lastBackup: BackupInfo | null;
  localBackups: { name: string; bytes: number }[];
  backupDir: string;
}

const LOCAL_KEEP = 14;

/** Adresse saisie par l'utilisateur : espaces, double préfixe (« https://http://… »), barres finales. */
export function normalizeServerUrl(input: string): string {
  let u = input.trim().replace(/\s+/g, "");
  u = u.replace(/^(https?:\/\/)+(?=https?:\/\/)/i, ""); // https://http://x → http://x
  u = u.replace(/\/+$/, "");
  if (!/^https?:\/\/.+/i.test(u)) throw new Error("Adresse du serveur invalide : elle doit ressembler à https://api.votredomaine.com");
  return u;
}
/** « fetch failed » ne dit rien : on explique ce qui se passe réellement. */
const unreachable = (url: string) => new Error(`Serveur injoignable (${url}) : adresse incorrecte, serveur éteint ou pas d'internet.`);

/** Messages techniques (« fetch failed », ECONNREFUSED…) → phrase compréhensible, avec l'adresse utilisée. */
export function friendlyNetworkError(url: string | null, msg: string | null): string | null {
  if (!msg) return msg;
  if (!/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ECONNRESET|aborted|timeout/i.test(msg)) return msg;
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(url ?? "");
  return `Le serveur en ligne ne répond pas${url ? ` (${url})` : ""}. Vérifiez qu'il est démarré et joignable.${local ? " Cette adresse ne marche que sur ce PC : un téléphone ne peut pas l'utiliser, il faut l'adresse réseau du PC (ex. http://192.168.x.x:8088)." : ""}`;
}

const getCfg = (ctx: AppContext, key: string) => ctx.db.get<{ value: string }>("SELECT value FROM config WHERE key = ?", [key])?.value ?? null;
const setCfg = (ctx: AppContext, key: string, value: string | null) => {
  if (value === null) ctx.db.run("DELETE FROM config WHERE key = ?", [key]);
  else
    ctx.db.run("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES (?, ?, 1, ?, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", [key, value, new Date().toISOString()]);
};

export class CloudService {
  private engine: SyncEngine | null = null;
  private timers: NodeJS.Timeout[] = [];
  private busy = false;
  private publisher: SnapshotPublisher | null = null;
  private tickCount = 0;
  private lastSyncAt: string | null = null;
  readonly backupDir: string;

  constructor(
    private readonly ctx: AppContext,
    private readonly dbPath: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.backupDir = join(dirname(dbPath), "sauvegardes");
    this.rebuild();
  }

  link(): CloudLink | null {
    const raw = getCfg(this.ctx, "cloud_link");
    return raw ? (JSON.parse(raw) as CloudLink) : null;
  }

  private linkRaw: string | null = null;
  private rebuild(): void {
    this.linkRaw = getCfg(this.ctx, "cloud_link");
    const l = this.link();
    this.engine = l
      ? new SyncEngine({
          deviceId: l.deviceId,
          db: this.ctx.db,
          transport: new HttpTransport({ baseUrl: l.baseUrl, deviceId: l.deviceId, deviceKey: l.deviceKey, fetchImpl: this.fetchImpl }),
          onProgress: (cursor, latest) => this.onPullProgress(cursor, latest),
          onRemote: (op) => {
            this.ctx.stock.applyRemote(op);
            this.ctx.catalog.applyRemote({ opType: op.opType, entityId: op.entityId, payload: op.payload, hlc: op.hlc });
          },
        })
      : null;
  }

  /** Branche la source des instantanés (les écrans de gestion du serveur local) : le suivi à distance démarre avec `start()`. */
  setSnapshotSource(source: Source): void {
    this.publisher = new SnapshotPublisher(source, async (items, remove) => {
      const l = this.link();
      if (!l) throw new Error("poste non relié au serveur");
      const res = await this.fetchImpl(`${l.baseUrl}/sync/snapshot`, {
        method: "PUT",
        headers: { Authorization: `Device ${l.deviceId}.${l.deviceKey}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ items, remove }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status !== 200) throw new Error(`le serveur a répondu ${res.status}`);
    });
  }

  /** Publie maintenant (`full` : tout ; sinon seulement le direct). Sans effet si le poste n'est pas relié. */
  async publishNow(full = true) {
    if (!this.publisher || !this.link()) return null;
    return this.publisher.tick(full);
  }

  /** Appaire ce poste avec le code à 8 caractères donné par l'administrateur du serveur. */
  async pair(baseUrl: string, code: string, name = "Caisse"): Promise<void> {
    const url = normalizeServerUrl(baseUrl);
    const p = await pairDevice(url, code.trim(), name, this.fetchImpl).catch((e: Error) => {
      throw e.message.startsWith("DEVICE_AUTH") ? e : unreachable(url);
    });
    setCfg(this.ctx, "cloud_link", JSON.stringify({ baseUrl: url, deviceId: p.deviceId, deviceKey: p.deviceKey, pairedAt: new Date().toISOString() } satisfies CloudLink));
    this.rebuild();
  }

  /** Clé de récupération des sauvegardes en ligne (chiffrement activé), ou null. */
  recoveryKey(): string | null {
    return getCfg(this.ctx, "backup_key");
  }
  /** Active le chiffrement des copies en ligne : renvoie la clé à noter (ne change rien si déjà actif). */
  enableEncryption(): string {
    const have = this.recoveryKey();
    if (have) return have;
    const k = generateRecoveryKey();
    setCfg(this.ctx, "backup_key", k);
    return k;
  }

  unlink(): void {
    setCfg(this.ctx, "cloud_link", null);
    this.rebuild();
  }

  /**
   * Comptes et réglages, dans les DEUX sens : ce que le gérant a créé ou modifié en ligne arrive ici ; ce qui a été créé ou modifié
   * sur ce poste part vers le serveur. Le plus récent gagne. Appelé à chaque synchronisation.
   */
  async syncDirectory(): Promise<{ pulled: number; configApplied: boolean; pushedUsers: number; pushedConfig: boolean } | null> {
    const l = this.link();
    if (!l) return null;
    const headers = { Authorization: `Device ${l.deviceId}.${l.deviceKey}`, Accept: "application/json" };
    const res = await this.fetchImpl(`${l.baseUrl}/sync/config`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { config?: { settings?: Record<string, any> } | null; configUpdatedAt?: string | null; users?: ServerUser[] };
    const dir: Directory = { users: Array.isArray(j.users) ? j.users : [], config: j.config ?? null, configUpdatedAt: j.configUpdatedAt ?? null };
    const got = applyDirectory(this.ctx, dir);
    const out = { pulled: got.users, configApplied: got.configApplied, pushedUsers: 0, pushedConfig: false };
    const put = (path: string, body: unknown) => this.fetchImpl(`${l.baseUrl}${path}`, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const users = staffToPush(this.ctx, dir);
    if (users.length && (await put("/sync/staff", { users })).ok) out.pushedUsers = users.length;
    const cfg = configToPush(this.ctx, dir);
    if (cfg && (await put("/sync/config", cfg)).ok) out.pushedConfig = true;
    return out;
  }

  /**
   * Décisions du gérant prises à distance (PWA en ligne) : la caisse les récupère, les applique chez elle et renvoie le résultat.
   * Appelé souvent (toutes les 4 s avec le suivi) : une seule petite requête.
   */
  async applyCommands(): Promise<number> {
    const l = this.link();
    if (!l) return 0;
    const headers = { Authorization: `Device ${l.deviceId}.${l.deviceKey}`, Accept: "application/json" };
    const res = await this.fetchImpl(`${l.baseUrl}/sync/commands`, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return 0;
    const list = ((await res.json()) as { commands?: { id: string; type: string; payload: { movementId?: string; sessionId?: string; requestId?: string; decision?: string; reason?: string; by?: string; id?: string; status?: string; kind?: string; note?: string; qty?: number } }[] }).commands ?? [];
    let n = 0;
    for (const c of list) {
      let ok = false;
      let message = "Commande inconnue";
      if (c.type === "movement.review" && c.payload.movementId && (c.payload.decision === "validated" || c.payload.decision === "rejected")) {
        try {
          // le gérant distant n'a pas de compte local : la décision est portée par le manager du même nom (ou le premier manager actif) et garde son nom en clair
          const mgrs = this.ctx.db.all<{ id: string; display_name: string; role: "manager" | "admin" }>("SELECT id, display_name, role FROM app_user WHERE active = 1 AND role IN ('manager','admin') ORDER BY (lower(display_name) = lower(?)) DESC, role = 'manager' DESC, created_at", [c.payload.by ?? ""]);
          const m = mgrs[0];
          if (!m) throw new Error("Aucun manager actif sur ce poste");
          const why = [c.payload.reason?.trim(), `décidé à distance par ${c.payload.by ?? "le gérant"}`].filter(Boolean).join(" · ");
          this.ctx.cash.reviewMovement(c.payload.movementId, c.payload.decision, { userId: m.id, role: m.role }, c.payload.decision === "rejected" ? why : undefined);
          ok = true;
          message = "Appliquée";
          n++;
        } catch (e) {
          message = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, "") : String(e); // ex. « Cette sortie a déjà été traitée »
        }
      }
      if (c.type === "closing.review" && c.payload.sessionId && (c.payload.decision === "validated" || c.payload.decision === "refused")) {
        // fermeture de caisse validée ou refusée par le gérant depuis la PWA en ligne : mêmes règles qu'au poste
        try {
          const id = c.payload.sessionId;
          const mgrs = this.ctx.db.all<{ id: string; role: "manager" | "admin" }>("SELECT id, role FROM app_user WHERE active = 1 AND role IN ('manager','admin') ORDER BY (lower(display_name) = lower(?)) DESC, role = 'manager' DESC, created_at", [c.payload.by ?? ""]);
          const m = mgrs[0];
          if (!m) throw new Error("Aucun manager actif sur ce poste");
          const pending = this.ctx.cash.pendingClosures().some((p) => p.sessionId === id);
          const by = c.payload.by ?? "le gérant";
          if (c.payload.decision === "validated") {
            if (!pending && !this.ctx.db.get("SELECT 1 FROM z_report WHERE session_id = ?", [id])) throw new Error("Fermeture introuvable");
            const r = this.ctx.cash.validateClosure(id, { userId: m.id, role: m.role });
            if (!r.alreadyValidated) {
              this.ctx.notices.add("closure_validated", "info", "Fermeture validée à distance", `Z n° ${r.zNumber} · validée par ${by}`);
              this.ctx.bus.emit("closure_validated", r.zNumber); // le poste imprime le Z et fait une copie de sécurité
            }
          } else {
            if (!pending) throw new Error("Fermeture déjà validée ou introuvable");
            const reason = [c.payload.reason?.trim(), `décidé à distance par ${by}`].filter(Boolean).join(" · ");
            this.ctx.cash.refuseClosure(id, reason, { userId: m.id, role: m.role });
            this.ctx.notices.add("closure_refused", "warning", "Fermeture refusée à distance", `Motif : ${reason}`);
          }
          ok = true;
          message = "Appliquée";
          n++;
        } catch (e) {
          message = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, "") : String(e);
        }
      }
      if (c.type === "approval.review" && c.payload.requestId && (c.payload.decision === "approved" || c.payload.decision === "refused")) {
        // action du caissier (annulation, remise, tiroir…) validée ou refusée par le gérant depuis la PWA : le poste continue ou s'arrête
        try {
          if (!this.ctx.approvalReview) throw new Error("Caisse pas encore prête : réessayez dans un instant");
          const m = this.ctx.db.get<{ id: string }>("SELECT id FROM app_user WHERE active = 1 AND role IN ('manager','admin') ORDER BY (lower(display_name) = lower(?)) DESC, role = 'manager' DESC, created_at", [c.payload.by ?? ""]);
          if (!m) throw new Error("Aucun manager actif sur ce poste");
          await this.ctx.approvalReview(c.payload.requestId, c.payload.decision, { userId: m.id }, `${c.payload.by ?? "le gérant"} (à distance)`, c.payload.reason);
          ok = true;
          message = "Appliquée";
          n++;
        } catch (e) {
          message = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, "") : String(e);
        }
      }
      if (c.type === "refund.review" && c.payload.requestId && (c.payload.decision === "approved" || c.payload.decision === "refused")) {
        // remboursement validé ou refusé par le gérant depuis la PWA en ligne : la caisse rembourse sur les moyens de paiement de la vente et imprime l'avoir
        try {
          if (!this.ctx.refundReview) throw new Error("Caisse pas encore prête : réessayez dans un instant");
          const m = this.ctx.db.get<{ id: string; role: "manager" | "admin" }>("SELECT id, role FROM app_user WHERE active = 1 AND role IN ('manager','admin') ORDER BY (lower(display_name) = lower(?)) DESC, role = 'manager' DESC, created_at", [c.payload.by ?? ""]);
          if (!m) throw new Error("Aucun manager actif sur ce poste");
          const by = `${c.payload.by ?? "le gérant"} (à distance)`;
          await this.ctx.refundReview(c.payload.requestId, c.payload.decision, { userId: m.id, role: m.role }, by, c.payload.reason);
          ok = true;
          message = "Appliquée";
          n++;
        } catch (e) {
          message = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, "") : String(e);
        }
      }
      if (c.type === "kitchen.bump" || c.type === "kitchen.status" || c.type === "kitchen.outage.clear" || c.type === "kitchen.outage.report" || c.type === "kitchen.ingredient.take" || c.type === "kitchen.ingredient.discard") {
        // la cuisine en ligne (tablette hors du restaurant) : mêmes règles que l'écran de cuisine du poste
        try {
          const id = c.payload.id ?? "";
          if (c.type === "kitchen.bump") this.ctx.kitchen.bump(id);
          else if (c.type === "kitchen.ingredient.take" || c.type === "kitchen.ingredient.discard") {
            if (!this.ctx.stock.listItems().some((i) => i.id === id)) throw new Error("Ingrédient inconnu");
            const who = this.ctx.db.get<{ id: string }>("SELECT id FROM app_user WHERE active = 1 ORDER BY (lower(display_name) = lower(?)) DESC, role = 'kitchen' DESC, created_at", [c.payload.by ?? ""]);
            if (!who) throw new Error("Aucun compte actif");
            if (c.type === "kitchen.ingredient.take") {
              try {
                this.ctx.stock.kitchenTake({ itemId: id, qty: Math.max(1, Math.floor(Number(c.payload.qty) || 0)), actorId: who.id });
              } catch (e) {
                if (e instanceof Error && e.message.startsWith("EXPIRED: ")) {
                  this.ctx.notices.add("expiry", "alert", `Tentative de sortie d'un périmé : ${this.ctx.stock.itemName(id)}`, `${c.payload.by ?? "La cuisine"} a demandé une quantité qui obligerait à utiliser du périmé. Refusé.`);
                  throw new Error(e.message.slice(9));
                }
                throw e;
              }
            } else {
              const n = this.ctx.stock.discardExpired(id, who.id);
              if (n > 0) this.ctx.notices.add("expiry_discard", "info", `Périmé jeté : ${this.ctx.stock.itemName(id)}`, `${n} jeté(s) par ${c.payload.by ?? "la cuisine"}.`);
            }
          } else if (c.type === "kitchen.status") this.ctx.kitchen.setStatus(id, c.payload.status as KitchenStatus);
          else if (c.type === "kitchen.outage.report") {
            const kind = c.payload.kind === "stock" ? "stock" : "item";
            const known = kind === "item" ? this.ctx.catalog.load().items.some((i) => i.id === id) : this.ctx.stock.listItems().some((i) => i.id === id);
            const who = this.ctx.db.get<{ id: string; display_name: string }>("SELECT id, display_name FROM app_user WHERE active = 1 ORDER BY (lower(display_name) = lower(?)) DESC, role = 'kitchen' DESC, created_at", [c.payload.by ?? ""]);
            if (!known || !who) throw new Error("Produit ou ingrédient inconnu");
            this.ctx.kitchen.reportOutage(kind, id, c.payload.note ?? null, who.id);
            this.ctx.notices.add("outage", "alert", kind === "stock" ? "Rupture d'ingrédient signalée à distance" : "Rupture de produit signalée à distance", `Signalée par ${c.payload.by ?? "la cuisine"} : la caisse ne vend plus les produits concernés.`);
          } else {
            const who = this.ctx.db.get<{ id: string }>("SELECT id FROM app_user WHERE active = 1 ORDER BY (lower(display_name) = lower(?)) DESC, role = 'kitchen' DESC, created_at", [c.payload.by ?? ""]);
            if (!who || !this.ctx.kitchen.clearOutage(id, who.id)) throw new Error("Rupture déjà levée ou inconnue");
          }
          ok = true;
          message = "Appliquée";
          n++;
        } catch (e) {
          message = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, "") : String(e);
        }
      }
      if (c.type === "sessions.revoke") {
        // le gérant coupe à distance toutes les sessions du poste : chacun doit retaper son code PIN
        this.ctx.db.run("DELETE FROM auth_session");
        this.ctx.notices.add("sessions_revoked", "info", "Sessions fermées à distance", `Demandé par ${c.payload.by ?? "le gérant"} : chacun doit se reconnecter avec son code PIN.`);
        ok = true;
        message = "Appliquée";
        n++;
      }
      await this.fetchImpl(`${l.baseUrl}/sync/commands/${c.id}/result`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ ok, message }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    }
    if (n > 0) this.ctx.bus.emit("change");
    return n;
  }

  /** Premier chargement d'une caisse neuve : étapes et pourcentage affichés par l'assistant d'installation. */
  private first: FirstSyncState = { phase: "idle", percent: 0, label: "", error: null };
  private pullFrom: number | null = null;
  firstSyncState(): FirstSyncState {
    return { ...this.first };
  }
  private onPullProgress(cursor: number, latest: number): void {
    if (this.first.phase !== "running") return;
    this.pullFrom ??= 0;
    const done = latest <= 0 ? 1 : Math.min(1, cursor / latest);
    this.first = { ...this.first, percent: Math.max(this.first.percent, Math.round(35 + 60 * done)), label: "Menu, stock et données du serveur" };
  }
  /** Lance le premier chargement en arrière-plan (ne bloque pas l'écran) ; sans effet s'il est déjà en cours. */
  beginFirstSync(): void {
    if (this.first.phase === "running") return;
    this.pullFrom = null;
    this.first = { phase: "running", percent: 5, label: "Réglages du restaurant", error: null };
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    void (async () => {
      try {
        await pause(400);
        this.first = { ...this.first, percent: 20, label: "Comptes de l'équipe" };
        await this.syncDirectory().catch(() => undefined);
        await pause(400);
        this.first = { ...this.first, percent: 35, label: "Menu, stock et données du serveur" };
        const r = await this.syncNow();
        if (r?.error) throw new Error(r.error);
        this.first = { phase: "done", percent: 100, label: "Synchronisation terminée", error: null };
      } catch (e) {
        this.first = { phase: "error", percent: this.first.percent, label: "Synchronisation interrompue", error: friendlyNetworkError(this.link()?.baseUrl ?? null, e instanceof Error ? e.message : String(e)) ?? "Le serveur ne répond pas" };
      }
    })();
  }

  /** Envoie ce qui est en attente et récupère les changements des autres postes. */
  async syncNow() {
    await this.syncDirectory().catch(() => undefined); // un serveur injoignable ne bloque rien : le poste garde ses comptes actuels
    if (getCfg(this.ctx, "cloud_link") !== this.linkRaw) this.rebuild(); // appairage fait depuis l'autre application (PWA) : même base
    if (!this.engine) return null;
    const r = await this.engine.sync();
    if (!r.error) this.lastSyncAt = new Date().toISOString();
    if (r.pulled > 0) this.ctx.bus.emit("change"); // menu, rupture ou stock modifié ailleurs : les écrans de ce poste se mettent à jour aussitôt
    return r;
  }

  private quickBusy = false;
  /** Synchronisation rapide (toutes les ~8 s) : un menu ou une rupture changé depuis la PWA arrive en quelques secondes. */
  private async quickSync(): Promise<void> {
    if (this.quickBusy || this.busy || !this.link()) return;
    this.quickBusy = true;
    try {
      await this.syncNow();
    } catch {
      /* réessayé au prochain tour */
    } finally {
      this.quickBusy = false;
    }
  }

  /** Copie cohérente de la base (même pendant que la caisse tourne), compressée, gardée en local puis envoyée en ligne. */
  async backup(): Promise<BackupInfo> {
    if (this.busy) throw new Error("Une sauvegarde est déjà en cours");
    this.busy = true;
    const at = new Date().toISOString();
    const info: BackupInfo = { at, localFile: null, bytes: 0, cloud: "not_linked", error: null };
    try {
      mkdirSync(this.backupDir, { recursive: true });
      const stamp = at.replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
      const tmp = join(this.backupDir, `.tmp-${stamp}.sqlite`);
      rmSync(tmp, { force: true });
      this.ctx.db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
      const gz = gzipSync(readFileSync(tmp));
      rmSync(tmp, { force: true });
      const name = `caisse-${stamp}.sqlite.gz`;
      writeFileSync(join(this.backupDir, name), gz);
      info.localFile = name;
      info.bytes = gz.length;
      // rotation locale
      const all = readdirSync(this.backupDir).filter((f) => /^caisse-.*\.sqlite\.gz$/.test(f)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - LOCAL_KEEP))) rmSync(join(this.backupDir, old), { force: true });
      // copie en ligne (chiffrée si une clé de récupération est active : le serveur ne peut pas la lire)
      const l = this.link();
      if (l) {
        const key = this.recoveryKey();
        const payload = key ? encryptBackup(gz, key) : gz;
        try {
          const res = await this.fetchImpl(`${l.baseUrl}/sync/backup`, {
            method: "PUT",
            headers: { Authorization: `Device ${l.deviceId}.${l.deviceKey}`, "Content-Type": key ? "application/octet-stream" : "application/gzip", "X-Sha256": createHash("sha256").update(payload).digest("hex"), Accept: "application/json" },
            body: new Uint8Array(payload),
            signal: AbortSignal.timeout(120_000),
          });
          if (res.status !== 201) throw new Error(`le serveur a répondu ${res.status}`);
          info.cloud = "ok";
        } catch (e) {
          info.cloud = "failed";
          info.error = e instanceof Error ? e.message : String(e);
        }
      }
    } catch (e) {
      info.error = e instanceof Error ? e.message : String(e);
      info.cloud = this.link() ? "failed" : "not_linked";
    } finally {
      this.busy = false;
    }
    setCfg(this.ctx, "last_backup", JSON.stringify(info));
    return info;
  }

  status(): CloudStatus {
    const l = this.link();
    const raw = getCfg(this.ctx, "last_backup");
    const files = existsSync(this.backupDir)
      ? readdirSync(this.backupDir)
          .filter((f) => /^caisse-.*\.sqlite\.gz$/.test(f))
          .sort()
          .reverse()
          .map((name) => ({ name, bytes: statSync(join(this.backupDir, name)).size }))
      : [];
    const remote = { active: Boolean(l && this.publisher), lastPublishAt: this.publisher?.lastPublishAt ?? null, lastError: friendlyNetworkError(l?.baseUrl ?? null, this.publisher?.lastError ?? null), keys: this.publisher?.keys ?? 0 };
    return { linked: Boolean(l), encrypted: Boolean(getCfg(this.ctx, "backup_key")), remote, baseUrl: l?.baseUrl ?? null, sync: this.engine ? ((st) => ({ ...st, lastError: friendlyNetworkError(l?.baseUrl ?? null, st.lastError) }))(this.engine.status()) : null, lastSyncAt: this.lastSyncAt, lastBackup: raw ? ((b) => ({ ...b, error: friendlyNetworkError(l?.baseUrl ?? null, b.error) }))(JSON.parse(raw) as BackupInfo) : null, localBackups: files, backupDir: this.backupDir };
  }

  /** Synchronisation toutes les minutes, sauvegarde toutes les 2 heures (et au démarrage si la dernière date de plus de 2 h). */
  start(): void {
    const tick = () => void this.syncNow().catch(() => undefined);
    this.timers.push(setInterval(tick, 60_000));
    const BACKUP_EVERY = 2 * 3_600_000;
    const maybeBackup = () => {
      const last = this.status().lastBackup;
      if (!last || Date.now() - Date.parse(last.at) >= BACKUP_EVERY) void this.backup().catch(() => undefined);
    };
    this.timers.push(setInterval(maybeBackup, 10 * 60_000));
    // suivi à distance : le direct toutes les 4 s, l'ensemble (tickets, stock, achats…) toutes les 8 s ; seul ce qui change est envoyé
    this.timers.push(setInterval(() => void this.applyCommands().catch(() => 0).then(() => this.publishNow(++this.tickCount % 2 === 0)).catch(() => undefined), 4_000));
    // et la synchronisation (menu, ruptures, stock, comptes) tous les deux tours : l'inactivité ne coûte qu'une petite requête
    this.timers.push(setInterval(() => void this.quickSync(), 8_000));
    setTimeout(() => (tick(), maybeBackup()), 15_000).unref();
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }
}

export interface FetchedBackup {
  raw: Buffer;
  name: string;
  link: CloudLink;
}

/** Étape 1 : appaire ce PC et télécharge la dernière sauvegarde en ligne, sans toucher à aucun fichier local. */
export class KeyRequiredError extends Error {
  readonly code = "KEY_REQUIRED";
  constructor() {
    super("Cette sauvegarde est chiffrée : saisissez votre clé de récupération");
  }
}

/** Premier contact d'un nouveau poste : appairage, puis lecture de ce que le serveur sait déjà (réglages publiés, sauvegarde existante). */
export interface ServerContact {
  link: CloudLink;
  hasBackup: boolean;
  /** Réglages de l'établissement publiés par la caisse existante (null : première installation). */
  config: Record<string, any> | null;
  /** Annuaire central : comptes du personnel et version de la configuration. */
  directory: Directory;
}
export interface FirstSyncState {
  phase: "idle" | "running" | "done" | "error";
  percent: number;
  label: string;
  error: string | null;
}

export async function connectToServer(baseUrl: string, code: string, fetchImpl: typeof fetch = fetch): Promise<ServerContact> {
  const url = normalizeServerUrl(baseUrl);
  const p = await pairDevice(url, code.trim(), "Caisse (installation)", fetchImpl).catch((e: Error) => {
    throw e.message.startsWith("DEVICE_AUTH") ? new Error(e.message.replace(/^DEVICE_AUTH: /, "")) : unreachable(url);
  });
  const link: CloudLink = { baseUrl: url, deviceId: p.deviceId, deviceKey: p.deviceKey, pairedAt: new Date().toISOString() };
  return fetchServerContact(link, fetchImpl);
}

/** Relit ce que le serveur contient (réglages, comptes, sauvegarde) avec une connexion déjà établie : pas de nouveau code. */
export async function fetchServerContact(link: CloudLink, fetchImpl: typeof fetch = fetch): Promise<ServerContact> {
  const url = link.baseUrl;
  const res = await fetchImpl(`${url}/sync/config`, { headers: { Authorization: `Device ${link.deviceId}.${link.deviceKey}` } }).catch(() => {
    throw unreachable(url);
  });
  if (!res.ok) throw new Error(`Le serveur n'a pas fourni la configuration (HTTP ${res.status})`);
  const j = (await res.json()) as { hasBackup?: boolean; config?: { settings?: Record<string, any> } | null; configUpdatedAt?: string | null; users?: ServerUser[] };
  return { link, hasBackup: j.hasBackup === true, config: j.config?.settings ?? null, directory: { users: Array.isArray(j.users) ? j.users : [], config: j.config ?? null, configUpdatedAt: j.configUpdatedAt ?? null } };
}

/** Télécharge la dernière sauvegarde avec un poste déjà appairé. */
export async function downloadBackup(link: CloudLink, fetchImpl: typeof fetch = fetch, recoveryKey?: string): Promise<FetchedBackup> {
  const url = link.baseUrl;
  const res = await fetchImpl(`${url}/sync/backup/latest`, { headers: { Authorization: `Device ${link.deviceId}.${link.deviceKey}` } }).catch(() => {
    throw unreachable(url);
  });
  if (res.status === 404) throw new Error("Le serveur ne contient encore aucune sauvegarde");
  if (!res.ok) throw new Error(`Téléchargement impossible (HTTP ${res.status})`);
  let gz: Buffer = Buffer.from(await res.arrayBuffer());
  const claimed = res.headers.get("x-sha256");
  if (claimed && claimed !== createHash("sha256").update(gz).digest("hex")) throw new Error("Fichier reçu corrompu : recommencez");
  if (isEncryptedBackup(gz)) {
    if (!recoveryKey || normalizeRecoveryKey(recoveryKey).length !== 30) throw new KeyRequiredError();
    gz = decryptBackup(gz, recoveryKey);
  }
  const raw = gunzipSync(gz);
  if (raw.subarray(0, 15).toString("latin1") !== "SQLite format 3") throw new Error("La sauvegarde reçue n'est pas une base valide");
  return { raw, name: res.headers.get("x-backup-name") ?? "dernière sauvegarde", link };
}

export async function fetchCloudBackup(baseUrl: string, code: string, fetchImpl: typeof fetch = fetch, recoveryKey?: string): Promise<FetchedBackup> {
  const url = normalizeServerUrl(baseUrl);
  const p = await pairDevice(url, code.trim(), "Caisse (restauration)", fetchImpl).catch((e: Error) => {
    throw e.message.startsWith("DEVICE_AUTH") ? new Error(e.message.replace(/^DEVICE_AUTH: /, "")) : unreachable(url);
  });
  return downloadBackup({ baseUrl: url, deviceId: p.deviceId, deviceKey: p.deviceKey, pairedAt: new Date().toISOString() }, fetchImpl, recoveryKey);
}

/** Relie ce poste au serveur (après une nouvelle installation) : la synchronisation et la sauvegarde démarrent seules. */
export function saveCloudLink(ctx: AppContext, link: CloudLink): void {
  setCfg(ctx, "cloud_link", JSON.stringify(link));
}

/**
 * Étape 2 : remplace la base locale (la base ne doit plus être ouverte). L'ancienne est conservée à côté, jamais supprimée.
 * La base restaurée est reliée au serveur avec la NOUVELLE clé de poste (l'ancienne peut être révoquée si l'ancien PC est volé).
 */
export function installBackup(dbPath: string, f: FetchedBackup): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  if (existsSync(dbPath)) renameSync(dbPath, `${dbPath}.avant-restauration-${Date.now()}`);
  for (const ext of ["-wal", "-shm"]) rmSync(dbPath + ext, { force: true });
  writeFileSync(dbPath, f.raw);
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('cloud_link', ?, 1, ?, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(JSON.stringify(f.link), f.link.pairedAt);
  } finally {
    db.close();
  }
}

/** Remise à zéro de la caisse (début de production) : la base est mise de côté (gardée à côté, jamais effacée) ; la caisse redémarre neuve. */
export function setAsideDatabase(dbPath: string, now = Date.now()): string | null {
  if (!existsSync(dbPath)) return null;
  const kept = `${dbPath}.avant-remise-a-zero-${now}`;
  renameSync(dbPath, kept);
  for (const ext of ["-wal", "-shm"]) rmSync(dbPath + ext, { force: true });
  return kept;
}

/** Nouveau PC après une perte (ligne de commande) : télécharge puis installe. */
export async function restoreFromCloud(baseUrl: string, code: string, dbPath: string, fetchImpl: typeof fetch = fetch, recoveryKey?: string): Promise<{ restoredFrom: string; bytes: number }> {
  const f = await fetchCloudBackup(baseUrl, code, fetchImpl, recoveryKey);
  installBackup(dbPath, f);
  return { restoredFrom: f.name, bytes: f.raw.length };
}
