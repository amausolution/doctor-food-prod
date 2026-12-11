import { itemUsedBy } from "@fastfood/core";
import { ApiError } from "./errors";

/**
 * Mode « à distance » : la même PWA, servie depuis un site en ligne, lit les instantanés que la caisse publie sur le serveur Laravel
 * (connexion nominative + 2FA). Lecture seule : tout ce qui modifie quelque chose se fait depuis la caisse.
 */
export interface RemoteConfig {
  remoteApi: string;
}
export interface RemoteUser {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "manager" | "accountant" | "kitchen";
}
interface Auth {
  access: string;
  refresh: string;
  exp: number; // ms
  user: RemoteUser;
}

let config: RemoteConfig | null = null;
export const remoteConfig = () => config;

/** Cherche /remote.json (présent seulement sur le site distant). Sur la caisse locale, ce fichier n'existe pas : mode normal. */
export async function loadRemoteConfig(): Promise<void> {
  try {
    const r = await fetch("/remote.json", { cache: "no-store" });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return;
    const j = (await r.json()) as Partial<RemoteConfig>;
    if (typeof j.remoteApi === "string" && /^https?:\/\//.test(j.remoteApi)) config = { remoteApi: j.remoteApi.replace(/\/+$/, "") };
  } catch {
    /* mode normal */
  }
}

const KEY = "remoteAuth";
const readAuth = (): Auth | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") as Auth | null;
  } catch {
    return null;
  }
};
const writeAuth = (a: Auth | null) => (a ? localStorage.setItem(KEY, JSON.stringify(a)) : localStorage.removeItem(KEY));
export const remoteUser = (): RemoteUser | null => readAuth()?.user ?? null;
export const remoteSignedIn = () => readAuth() !== null;
export const remoteSignOut = () => {
  const a = readAuth();
  writeAuth(null);
  if (a && config) void fetch(`${config.remoteApi}/auth/logout`, { method: "POST", headers: { Authorization: `Bearer ${a.access}`, "Content-Type": "application/json" }, body: "{}" }).catch(() => undefined);
};

async function raw(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  let res: Response;
  try {
    res = await fetch(`${config!.remoteApi}${path}`, { method: init.method ?? "GET", headers: { "Content-Type": "application/json", Accept: "application/json", ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  } catch {
    throw new ApiError(0, "OFFLINE", "Pas de connexion à internet");
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* page d'erreur */
  }
  return { status: res.status, data };
}
const fail = (r: { status: number; data: any }) => new ApiError(r.status, r.data?.error?.code ?? "ERROR", r.data?.error?.message ?? `Erreur ${r.status}`);

function store(d: any): void {
  writeAuth({ access: d.accessToken, refresh: d.refreshToken, exp: Date.now() + (Number(d.expiresIn) || 900) * 1000, user: d.user });
}

/** Message à afficher une fois sur l'écran de connexion quand l'administrateur a coupé la session. */
export function takeRevokedNotice(): string | null {
  const m = sessionStorage.getItem("fa-revoked");
  sessionStorage.removeItem("fa-revoked");
  return m;
}

export type LoginResult = { kind: "ok" } | { kind: "totp" } | { kind: "enroll"; setupToken: string };
const trustKey = (u: string) => `fa-trust:${u.toLowerCase()}`;
export const hasTrust = (u: string) => !!localStorage.getItem(trustKey(u));
export async function remoteLogin(username: string, password: string, totp?: string, trust = false): Promise<LoginResult> {
  const saved = localStorage.getItem(trustKey(username));
  const r = await raw("/auth/login", { method: "POST", body: { username, password, ...(totp ? { totp } : {}), ...(saved && !totp ? { trustToken: saved } : {}), ...(trust && totp ? { trust: true } : {}) } });
  if (r.status === 200) {
    if (r.data?.trustToken) localStorage.setItem(trustKey(username), r.data.trustToken);
    return store(r.data), { kind: "ok" };
  }
  if (r.status === 401 && r.data?.error?.code === "TOTP_REQUIRED" && saved) localStorage.removeItem(trustKey(username)); // jeton périmé ou retiré
  if (r.status === 401 && r.data?.error?.code === "TOTP_REQUIRED") return { kind: "totp" };
  if (r.status === 403 && r.data?.error?.code === "TOTP_ENROLLMENT_REQUIRED") return { kind: "enroll", setupToken: r.data.error.setupToken };
  throw fail(r);
}
/** Tablette de cuisine : échange le lien généré par le gérant contre une session (sans mot de passe). */
export async function remoteKitchenLink(token: string): Promise<void> {
  const r = await raw("/auth/kitchen-link", { method: "POST", body: { token } });
  if (r.status !== 200) throw fail(r);
  store(r.data);
}
/** Cuisine : la liste des cuisiniers (noms seulement), puis connexion par nom + code PIN. */
export async function remoteKitchenOperators(): Promise<{ id: string; name: string }[]> {
  const r = await raw("/auth/kitchen-operators");
  if (r.status !== 200) throw fail(r);
  return r.data.operators;
}
export async function remoteKitchenPin(staffId: string, pin: string): Promise<void> {
  const r = await raw("/auth/kitchen-pin", { method: "POST", body: { staffId, pin } });
  if (r.status !== 200) throw fail(r);
  store(r.data);
}
export async function remoteEnrollStart(setupToken: string): Promise<{ secret: string; uri: string }> {
  const r = await raw("/auth/totp/setup", { method: "POST", body: {}, token: setupToken });
  if (r.status !== 200) throw fail(r);
  return r.data;
}
export async function remoteEnrollConfirm(setupToken: string, code: string): Promise<void> {
  const r = await raw("/auth/totp/confirm", { method: "POST", body: { code }, token: setupToken });
  if (r.status !== 200) throw fail(r);
}

let refreshing: Promise<boolean> | null = null;
async function refresh(): Promise<boolean> {
  const a = readAuth();
  if (!a) return false;
  refreshing ??= raw("/auth/refresh", { method: "POST", body: { refreshToken: a.refresh } })
    .then((r) => {
      if (r.status === 200) return store({ ...r.data, user: r.data.user ?? a.user }), true;
      if (r.status === 401 || r.status === 403) {
        writeAuth(null);
        if (r.data?.error?.code === "SESSION_REVOKED") sessionStorage.setItem("fa-revoked", r.data.error.message);
      }
      return false;
    })
    .catch(() => true) // pas de réseau : on garde la connexion, on réessaiera
    .finally(() => (refreshing = null));
  return refreshing;
}

const tags = new Map<string, { hash: string; data: unknown }>(); // dernier instantané reçu par clé
async function authed(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; data: any }> {
  let a = readAuth();
  if (!a) throw new ApiError(401, "NOT_LOGGED_IN", "Connectez-vous");
  if (a.exp - Date.now() < 30_000) {
    await refresh();
    a = readAuth();
    if (!a) throw new ApiError(401, "NOT_LOGGED_IN", "Session expirée : reconnectez-vous");
  }
  let r = await raw(path, { ...init, token: a.access });
  if (r.status === 401 && (await refresh())) {
    a = readAuth();
    if (a) r = await raw(path, { ...init, token: a.access });
  }
  if (r.status === 401) {
    writeAuth(null);
    window.dispatchEvent(new Event("remote-signed-out"));
    throw new ApiError(401, "NOT_LOGGED_IN", "Session expirée : reconnectez-vous");
  }
  return r;
}

/** Un instantané (avec « inchangé » si l'empreinte est la même : presque rien ne circule). */
async function snap<T = any>(key: string): Promise<T> {
  const have = tags.get(key);
  const r = await authed(`/remote/s/${encodeURIComponent(key)}${have ? `?h=${have.hash}` : ""}`);
  if (r.status === 200 && r.data?.unchanged && have) return have.data as T;
  if (r.status === 200 && r.data?.data !== undefined) {
    tags.set(key, { hash: r.data.hash, data: r.data.data });
    return r.data.data as T;
  }
  if (r.status === 404 || (r.status === 200 && r.data?.empty)) throw new ApiError(404, "NO_SNAPSHOT", NO_DATA);
  throw fail(r);
}

export interface RemoteStatus {
  lastPublishAt: string | null;
  offlineSince: string | null; // caisse sans nouvelle depuis > 60 s
  stale: boolean;
}
export async function remoteStatus(): Promise<RemoteStatus> {
  const r = await authed("/remote/status");
  if (r.status !== 200) throw fail(r);
  const last: string | null = r.data.lastPublishAt;
  const age = last ? Number(r.data.serverTime) - Date.parse(last) : Infinity;
  return { lastPublishAt: last, stale: age > 60_000, offlineSince: age > 60_000 ? last : null };
}

export const NO_DATA = "Aucune donnée pour le moment.";
const READ_ONLY = new ApiError(403, "READ_ONLY", "À distance, la consultation est en lecture seule : cette action se fait depuis la caisse.");

/**
 * Décisions déjà envoyées à la caisse mais pas encore visibles dans l'instantané : on ne les propose plus.
 * Mémorisées dans le navigateur : actualiser la page ne les fait pas réapparaître. Elles sortent de la liste dès que la caisse les a appliquées (ou après 10 minutes).
 */
const QUEUED_KEY = "fa-queued-reviews";
const readQueued = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(QUEUED_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
};
const markQueued = (id: string) => localStorage.setItem(QUEUED_KEY, JSON.stringify({ ...readQueued(), [id]: Date.now() }));
const kitchenPending = new Map<string, { status: string; at: number }>();
interface KIngredient {
  id: string;
  kind?: string;
  name: string;
  unit: string;
  usable: number;
  expired: number;
  nextDlc: string | null;
  daysLeft: number | null;
  status: "expired" | "soon" | "ok";
  lots?: { lot: string | null; dlc: string | null; remaining: number; expired: boolean }[];
}
/** Sorties d'ingrédients envoyées à la caisse et pas encore reflétées par son instantané (stock de départ, quantité sortie). */
const kitchenIng = new Map<string, { base: number; taken: number; discard: boolean; at: number }>();
async function pendingMovements() {
  const d = await snap<{ movements: { id: string }[] }>("cashpending").catch(() => ({ movements: [] as { id: string }[] }));
  const now = Date.now();
  const queued = readQueued();
  const present = new Set(d.movements.map((m) => m.id));
  let changed = false;
  for (const [id, at] of Object.entries(queued)) {
    if (id.includes(":")) continue; // fermetures et remboursements : suivis à part
    if (now - at > 600_000 || !present.has(id)) (delete queued[id], (changed = true)); // appliquée par la caisse, ou trop ancienne
  }
  if (changed) localStorage.setItem(QUEUED_KEY, JSON.stringify(queued));
  return d.movements.filter((m) => !(m.id in queued));
}

/** Remboursements à valider, sans ceux dont la décision est partie vers la caisse et pas encore appliquée. */
async function pendingRefunds() {
  const d = await snap<{ requests: { id: string }[] }>("refunds").catch(() => ({ requests: [] as { id: string }[] }));
  const now = Date.now();
  const queued = readQueued();
  const present = new Set(d.requests.map((r) => `refund:${r.id}`));
  let changed = false;
  for (const [id, at] of Object.entries(queued)) {
    if (id.startsWith("refund:") && (now - at > 600_000 || !present.has(id))) (delete queued[id], (changed = true));
  }
  if (changed) localStorage.setItem(QUEUED_KEY, JSON.stringify(queued));
  return d.requests.filter((r) => !(`refund:${r.id}` in queued));
}

/** Actions du caissier à valider (annulation, remise, tiroir…), sans celles dont la décision est partie vers la caisse. */
async function pendingApprovals() {
  const d = await snap<{ requests: { id: string }[] }>("approvals").catch(() => ({ requests: [] as { id: string }[] }));
  const now = Date.now();
  const queued = readQueued();
  const present = new Set(d.requests.map((r) => `approval:${r.id}`));
  let changed = false;
  for (const [id, at] of Object.entries(queued)) {
    if (id.startsWith("approval:") && (now - at > 600_000 || !present.has(id))) (delete queued[id], (changed = true));
  }
  if (changed) localStorage.setItem(QUEUED_KEY, JSON.stringify(queued));
  return d.requests.filter((r) => !(`approval:${r.id}` in queued));
}

/** Fermetures à valider, sans celles dont la décision est partie vers la caisse et pas encore appliquée. */
async function pendingClosings() {
  const d = await snap<{ pending: { sessionId: string; refusedReason?: string | null }[] }>("closings");
  const now = Date.now();
  const queued = readQueued();
  const present = new Map(d.pending.map((c) => [`closing:${c.sessionId}`, c]));
  let changed = false;
  for (const [id, at] of Object.entries(queued)) {
    if (!id.startsWith("closing:")) continue;
    // appliquée (disparue ou désormais refusée), ou trop ancienne : on croit la caisse
    if (now - at > 600_000 || !present.has(id) || present.get(id)?.refusedReason) (delete queued[id], (changed = true));
  }
  if (changed) localStorage.setItem(QUEUED_KEY, JSON.stringify(queued));
  return d.pending.filter((c) => !(`closing:${c.sessionId}` in queued));
}

const DEFAULT_SETTINGS = { establishment: { name: "Dr. Food", address: "", phone: "", ninea: "", rccm: "" }, receiptFooter: "", receiptWidth: 42, vat: { mode: "disabled", defaultRateBp: 0, priceMode: "TTC" }, timeZone: "Africa/Dakar", businessDayCutoff: "05:00", mobileApprovalThreshold: 0, discountApprovalPercent: 10, varianceThreshold: 500, operators: { pinMaxAttempts: 5, pinLockSeconds: 60, idleMinutes: 30, pwaIdleDays: 30 }, printer: { name: "", codePage: 19, drawerPin: 0, style: "classic", logoGap: 4, logoSize: 100 } };
/** Complète des réglages partiels (champ par champ dans chaque rubrique) pour que l'écran ne plante jamais sur un champ absent. */
function withDefaults(s: Record<string, any>): any {
  const out: Record<string, any> = { ...DEFAULT_SETTINGS, ...s };
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof typeof DEFAULT_SETTINGS)[]) {
    const d = DEFAULT_SETTINGS[k];
    if (d && typeof d === "object") out[k] = { ...d, ...(s[k] && typeof s[k] === "object" ? s[k] : {}) };
  }
  return out;
}

/** Équivalent des routes `/api/...` de la caisse, calculé à partir des instantanés. */
export async function remoteApi(path: string, init: { method?: string; body?: unknown }): Promise<any> {
  const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
  const [p = "", qs = ""] = path.split("?");
  const q = new URLSearchParams(qs);
  if (p === "/logout") return { ok: true };
  // Administration des appareils (admin seulement, c'est le serveur qui contrôle) : code d'appairage, liste, retrait
  if (p === "/admin/users" || p === "/admin/kitchen-links" || /^\/admin\/kitchen-links\/[a-f0-9]{32}\/revoke$/.test(p) || p === "/admin/sessions" || p === "/admin/sessions/revoke-all" || /^\/admin\/(users\/[a-f0-9]{32}\/active|sessions\/[a-f0-9]{32}\/(revoke|untrust))$/.test(p) || p === "/admin/devices" || p === "/admin/devices/pairing-code" || /^\/admin\/devices\/[a-f0-9]{32}\/revoke$/.test(p)) {
    const r = await authed(p, { method, ...(init.body !== undefined ? { body: init.body } : {}) });
    if (r.status >= 400) throw fail(r);
    return r.data;
  }
  // Annuaire central (admin et gérant) : comptes du personnel et configuration créés ICI, récupérés ensuite par les postes caisse
  if (p === "/manager/users" || /^\/manager\/users\/[A-Za-z0-9_-]{1,64}$/.test(p) || p === "/manager/settings") {
    const staffId = p.split("/")[3];
    const path = p === "/manager/settings" ? "/admin/config" : p === "/manager/users" ? "/admin/staff" : `/admin/staff/${staffId}`;
    if (p === "/manager/settings") {
      if (method === "GET") {
        const r = await authed(path, {});
        if (r.status >= 400) throw fail(r);
        // les réglages enregistrés en ligne n'ont pas tous les champs : on complète avec ceux publiés par la caisse, puis avec les valeurs par défaut
        const pub = r.data?.settings ? null : await snap<{ settings?: any }>("settings").catch(() => null);
        return { settings: withDefaults(r.data?.settings ?? pub?.settings ?? {}) };
      }
      const r = await authed(path, { method: "PUT", body: { settings: init.body } });
      if (r.status >= 400) throw fail(r);
      return { settings: r.data.settings };
    }
    const r = await authed(path, { method, ...(init.body !== undefined ? { body: init.body } : {}) });
    if (r.status >= 400) throw fail(r);
    return r.data;
  }
  // Changement de son propre mot de passe (les autres appareils de ce compte devront se reconnecter)
  if (p === "/admin/reset-all" && method === "POST") {
    const r = await authed("/admin/reset", { method: "POST", body: init.body });
    if (r.status >= 400) throw fail(r);
    return r.data;
  }
  if (p === "/me/username" && method === "POST") {
    const r = await authed("/auth/username", { method: "POST", body: init.body });
    if (r.status >= 400) throw fail(r);
    // l'appareil de confiance reste reconnu sous le nouvel identifiant ; la session garde le nouveau nom
    const a = readAuth();
    if (a) {
      const t = localStorage.getItem(trustKey(a.user.username));
      if (t) (localStorage.setItem(trustKey(r.data.username), t), localStorage.removeItem(trustKey(a.user.username)));
      writeAuth({ ...a, user: { ...a.user, username: r.data.username } });
    }
    return r.data;
  }
  if (p === "/me/totp" && method === "POST") {
    const r = await authed("/auth/totp/show", { method: "POST", body: init.body });
    if (r.status >= 400) throw fail(r);
    return r.data;
  }
  // double authentification facultative : état, activation, nouvelle clé, désactivation
  if (p === "/me/2fa" && method === "GET") {
    const r = await authed("/me", { method: "GET" });
    if (r.status >= 400) throw fail(r);
    return { enabled: Boolean((r.data as { totpEnabled?: boolean }).totpEnabled) };
  }
  const tf = ({ "/me/totp-renew": "/auth/totp/renew", "/me/totp-setup": "/auth/totp/setup", "/me/totp-confirm": "/auth/totp/confirm", "/me/totp-disable": "/auth/totp/disable" } as Record<string, string>)[p];
  if (tf && method === "POST") {
    const r = await authed(tf, { method: "POST", body: init.body });
    if (r.status >= 400) throw fail(r);
    return r.data;
  }
  if (p === "/me/password" && method === "POST") {
    const r = await authed("/auth/password", { method: "POST", body: init.body });
    if (r.status >= 400) throw fail(r);
    return r.data;
  }
  // Coupe à distance toutes les sessions ouvertes sur le poste caisse (la caisse l'applique à sa prochaine synchronisation)
  if (p === "/admin/caisse-sessions/revoke" && method === "POST") {
    const r = await authed("/admin/commands", { method: "POST", body: { type: "sessions.revoke", payload: {} } });
    if (r.status >= 400) throw fail(r);
    return { queued: true };
  }
  // Décision du gérant sur une sortie d'espèces : déposée sur le serveur, la caisse l'applique en quelques secondes
  const review = /^\/manager\/movements\/([A-Za-z0-9_-]{1,64})\/review$/.exec(p);
  if (review && method === "POST") {
    const b = (init.body ?? {}) as { decision?: string; reason?: string };
    const r = await authed("/admin/commands", { method: "POST", body: { type: "movement.review", payload: { movementId: review[1], decision: b.decision, ...(b.reason ? { reason: b.reason } : {}) } } });
    if (r.status >= 400) throw fail(r);
    markQueued(review[1]!);
    return { queued: true, movements: await pendingMovements() };
  }
  // Fermeture de caisse validée ou refusée par le gérant : déposée sur le serveur, la caisse l'applique (et imprime le Z) en quelques secondes
  const closing = /^\/closings\/([A-Za-z0-9_-]{1,64})\/(validate|refuse)$/.exec(p);
  if (closing && method === "POST") {
    const reason = String((init.body as { reason?: string } | undefined)?.reason ?? "").trim();
    const r = await authed("/admin/commands", { method: "POST", body: { type: "closing.review", payload: { sessionId: closing[1], decision: closing[2] === "validate" ? "validated" : "refused", ...(reason ? { reason } : {}) } } });
    if (r.status >= 400) throw fail(r);
    markQueued(`closing:${closing[1]}`);
    return { queued: true, lines: [] };
  }
  // Action du caissier (annulation, remise, tiroir…) validée ou refusée : la caisse continue ou s'arrête
  const approvalReview = /^\/approval-requests\/([A-Za-z0-9_-]{1,64})\/review$/.exec(p);
  if (approvalReview && method === "POST") {
    const b = (init.body ?? {}) as { decision?: string; reason?: string };
    const r = await authed("/admin/commands", { method: "POST", body: { type: "approval.review", payload: { requestId: approvalReview[1], decision: b.decision, ...(b.reason?.trim() ? { reason: b.reason.trim() } : {}) } } });
    if (r.status >= 400) throw fail(r);
    markQueued(`approval:${approvalReview[1]}`);
    return { queued: true };
  }
  // Remboursement demandé par un caissier : validé (la caisse rembourse sur les moyens de la vente et imprime l'avoir) ou refusé
  const refundReview = /^\/refund-requests\/([A-Za-z0-9_-]{1,64})\/review$/.exec(p);
  if (refundReview && method === "POST") {
    const b = (init.body ?? {}) as { decision?: string; reason?: string };
    const r = await authed("/admin/commands", { method: "POST", body: { type: "refund.review", payload: { requestId: refundReview[1], decision: b.decision, ...(b.reason?.trim() ? { reason: b.reason.trim() } : {}) } } });
    if (r.status >= 400) throw fail(r);
    markQueued(`refund:${refundReview[1]}`);
    return { queued: true, requests: await pendingRefunds() };
  }
  if (/^\/closings\/[A-Za-z0-9_-]{1,64}\/recount$/.test(p)) throw new ApiError(403, "READ_ONLY", "Le recomptage des espèces se fait à la caisse, tiroir ouvert.");
  // Catalogue central : le gérant crée et modifie ICI le menu et les articles de stock ; chaque caisse les récupère à sa synchronisation
  const catalogCall = async (type: string, id: string, body: unknown) => {
    const r = await authed(`/admin/catalog/${type}/${id}`, { method: "PUT", body });
    if (r.status >= 400) throw fail(r);
  };
  const catalog = async () => {
    const r = await authed("/admin/catalog");
    if (r.status >= 400) throw fail(r);
    return r.data as { categories: any[]; items: any[]; recipes: any[]; stockItems: any[] };
  };
  const stockValue = (b: any, id: string, prev?: any) => ({
    id,
    name: String(b.name ?? prev?.name ?? "").trim(),
    kind: b.kind ?? prev?.kind ?? "ingredient",
    baseUnit: b.baseUnit ?? prev?.baseUnit ?? "pc",
    minQty: Number(b.minQty ?? prev?.minQty ?? 0),
    purchaseUnitFactor: Number(b.purchaseUnitFactor ?? prev?.purchaseUnitFactor ?? 1) || 1,
    ...(typeof b.purchaseUnitName === "string" ? (b.purchaseUnitName.trim() ? { purchaseUnitName: b.purchaseUnitName.trim() } : {}) : prev?.purchaseUnitName ? { purchaseUnitName: prev.purchaseUnitName } : {}),
    blockWhenOut: b.blockWhenOut ?? prev?.blockWhenOut ?? false,
    active: true,
  });
  const cat = /^\/manager\/categories\/([A-Za-z0-9_-]{1,64})$/.exec(p);
  if (cat && method === "PUT") {
    await catalogCall("categories", cat[1]!, { value: init.body });
    return { ok: true };
  }
  const itemSave = /^\/manager\/items\/([A-Za-z0-9_-]{1,64})$/.exec(p);
  if (itemSave && method === "PUT") {
    const b = (init.body ?? {}) as { item?: unknown; recipes?: unknown[] };
    await catalogCall("items", itemSave[1]!, { value: b.item, recipes: b.recipes ?? [] });
    return { ok: true };
  }
  const itemStatus = /^\/manager\/items\/([A-Za-z0-9_-]{1,64})\/status$/.exec(p);
  if (itemStatus && method === "POST") {
    const it = (await catalog()).items.find((i) => i.id === itemStatus[1]);
    if (!it) throw new ApiError(404, "NOT_FOUND", "Article introuvable");
    await catalogCall("items", it.id, { value: { ...it, status: (init.body as { status?: string }).status } });
    return { ok: true };
  }
  const itemDel = /^\/manager\/items\/([A-Za-z0-9_-]{1,64})$/.exec(p);
  if (itemDel && method === "DELETE") {
    const items = (await catalog()).items;
    const it = items.find((i) => i.id === itemDel[1] && !i.deleted);
    if (!it) throw new ApiError(404, "NOT_FOUND", "Article introuvable");
    const users = itemUsedBy(items, it.id);
    if (users.length) throw new ApiError(409, "ITEM_IN_USE", `« ${it.name} » sert encore dans : ${users.map((x) => x.name).join(", ")}. Retirez-le d'abord de ces articles (ou archivez-les).`);
    await catalogCall("items", it.id, { value: { ...it, status: "archived", deleted: true } });
    return { ok: true };
  }
  if (p === "/manager/stock/items" && method === "POST") {
    const b = (init.body ?? {}) as Record<string, unknown>;
    const slug = String(b.name ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "article";
    const id = `${slug}-${Math.random().toString(36).slice(2, 7)}`;
    await catalogCall("stock-items", id, { value: stockValue(b, id) });
    return { id };
  }
  const stockItem = /^\/manager\/stock\/items\/([A-Za-z0-9_-]{1,64})$/.exec(p);
  if (stockItem && (method === "PUT" || method === "DELETE")) {
    const prev = (await catalog()).stockItems.find((i) => i.id === stockItem[1] && i.active !== false);
    if (!prev) throw new ApiError(404, "NOT_FOUND", "Article de stock inconnu");
    // l'état du stock (quantité) est connu de la caisse : on ne retire pas un article qui n'est pas à zéro
    if (method === "DELETE") {
      const row = (await snap<{ items: { id: string; qty: number }[] }>("stock").catch(() => ({ items: [] as { id: string; qty: number }[] }))).items.find((i) => i.id === prev.id);
      if (row && row.qty !== 0) throw new ApiError(409, "STOCK_NOT_EMPTY", "Le stock de cet article n'est pas à zéro : videz-le d'abord (perte ou inventaire).");
      await catalogCall("stock-items", prev.id, { value: { ...prev, active: false } });
      return { ok: true };
    }
    await catalogCall("stock-items", prev.id, { value: stockValue((init.body ?? {}) as Record<string, unknown>, prev.id, prev) });
    return { id: prev.id };
  }
  const adminGet = async (path: string) => {
    const r = await authed(path);
    if (r.status >= 400) throw fail(r);
    return r.data;
  };
  const adminSend = async (path: string, verb: string, body: unknown) => {
    const r = await authed(path, { method: verb, body });
    if (r.status >= 400) throw fail(r);
    return r.data;
  };
  if (p === "/manager/notifications/clear" && method === "POST") return adminSend("/admin/notification-prefs", "POST", { action: "clear" });
  const nDismiss = /^\/manager\/notifications\/([A-Za-z0-9:_-]{1,80})\/dismiss$/.exec(p);
  if (nDismiss && method === "POST") return adminSend("/admin/notification-prefs", "POST", { action: "dismiss", id: nDismiss[1] });
  if (p === "/manager/stock/receive" && method === "POST") return adminSend("/admin/stock/receive", "POST", init.body);
  if (p === "/manager/purchases" && method === "POST") return adminSend("/admin/purchases", "POST", init.body);
  if (p === "/manager/suppliers" && method === "POST") return adminSend("/admin/suppliers", "POST", init.body);
  const supPay = /^\/manager\/suppliers\/([A-Za-z0-9_-]{1,64})\/payments$/.exec(p);
  if (supPay && method === "POST") return adminSend(`/admin/suppliers/${supPay[1]}/payments`, "POST", init.body);
  const supplier = /^\/manager\/suppliers\/([A-Za-z0-9_-]{1,64})$/.exec(p);
  if (supplier && method === "PUT") return adminSend(`/admin/suppliers/${supplier[1]}`, "PUT", init.body);
  if (supplier && method === "DELETE") return adminSend(`/admin/suppliers/${supplier[1]}/remove`, "POST", {}); // DELETE refusé par le CORS du serveur en ligne
  // Cuisine en ligne : le tableau vient de la caisse (instantané), les actions lui sont envoyées en commandes
  const kitchenCmd = async (type: string, payload: Record<string, unknown>) => {
    const r = await authed("/admin/commands", { method: "POST", body: { type, payload } });
    if (r.status >= 400) throw fail(r);
  };
  const kmove = /^\/kitchen\/([A-Za-z0-9_-]{1,64})\/(bump|status)$/.exec(p);
  if (kmove && method === "POST") {
    const id = kmove[1]!;
    const board = await snap<{ tickets: { orderId: string; status: string }[] }>("kitchen").catch(() => ({ tickets: [] as { orderId: string; status: string }[] }));
    const cur = board.tickets.find((t) => t.orderId === id)?.status;
    const NEXT: Record<string, string> = { new: "preparing", preparing: "ready", ready: "served" };
    const to = kmove[2] === "status" ? String((init.body as { status?: string } | undefined)?.status ?? "") : cur ? NEXT[cur] : undefined;
    if (!to) throw new ApiError(409, "KITCHEN_TRANSITION", "Cette commande a déjà avancé");
    await kitchenCmd("kitchen.status", { id, status: to }); // état visé (et non « suivant ») : un double appui ne saute pas d'étape
    kitchenPending.set(id, { status: to, at: Date.now() }); // affiché tout de suite ; la caisse confirme dans les secondes qui suivent
    return { status: to };
  }
  const kclear = /^\/kitchen\/outages\/([A-Za-z0-9_-]{1,64})\/clear$/.exec(p);
  if (kclear && method === "POST") {
    await kitchenCmd("kitchen.outage.clear", { id: kclear[1] });
    return { outages: [] };
  }
  if (p === "/kitchen/outages" && method === "POST") {
    const b = (init.body ?? {}) as { kind?: string; targetId?: string; note?: string | null };
    await kitchenCmd("kitchen.outage.report", { id: b.targetId, kind: b.kind, note: b.note ?? "" });
    return { id: "queued", outages: [] };
  }
  /** Ingrédients publiés par la caisse ; à défaut, stock du serveur (quantités sans dates limites). */
  const ingredientList = async (): Promise<{ today: string; items: KIngredient[]; fallback: boolean }> => {
    const l = await snap<{ today: string; items: KIngredient[] }>("kitchen-ingredients").catch(() => null);
    if (l && l.items.length > 0) return { ...l, fallback: false };
    try {
      const r = await authed("/kitchen/stock");
      if (r.status >= 400) return { today: l?.today ?? "", items: l?.items ?? [], fallback: false };
      const items = (r.data.items as { id: string; name: string; kind?: string; baseUnit: string; qty: number }[]).map((i) => ({ id: i.id, kind: i.kind ?? "ingredient", name: i.name, unit: i.baseUnit, usable: i.qty, expired: 0, nextDlc: null, daysLeft: null, status: "ok" as const, lots: [] }));
      return { today: "", items, fallback: true };
    } catch {
      return { today: l?.today ?? "", items: l?.items ?? [], fallback: false };
    }
  };
  const king = /^\/kitchen\/ingredients\/([A-Za-z0-9_-]{1,64})\/(take|discard)$/.exec(p);
  if (king && method === "POST") {
    const id = king[1]!;
    const list = await ingredientList();
    const it = list.items.find((x) => x.id === id);
    if (!it) throw new ApiError(404, "NOT_FOUND", "Ingrédient inconnu");
    if (king[2] === "discard") {
      if (it.expired <= 0) return { discarded: 0 };
      await kitchenCmd("kitchen.ingredient.discard", { id });
      kitchenIng.set(id, { base: it.usable + it.expired, taken: 0, discard: true, at: Date.now() });
      return { discarded: it.expired };
    }
    const qty = Math.floor(Number((init.body as { qty?: number } | undefined)?.qty));
    if (!(qty >= 1)) throw new ApiError(400, "BAD_REQUEST", "Quantité invalide");
    if (qty > it.usable) throw new ApiError(409, "ITEM_EXPIRED", it.expired > 0 ? `Il ne reste que ${it.usable} ${it.unit} utilisable : le reste est périmé. Jetez le périmé d'abord.` : `Stock insuffisant : ${it.usable} ${it.unit} disponible(s).`);
    await kitchenCmd("kitchen.ingredient.take", { id, qty });
    const prev = kitchenIng.get(id);
    kitchenIng.set(id, { base: prev?.base ?? it.usable + it.expired, taken: (prev?.taken ?? 0) + qty, discard: prev?.discard ?? false, at: Date.now() });
    // lots valides par DLC la plus proche : ce que la cuisine doit prendre
    let left = qty;
    const taken: { lot: string | null; dlc: string | null; qty: number }[] = [];
    for (const l of [...(it.lots ?? [])].filter((l) => !l.expired && l.remaining > 0).sort((a, b) => String(a.dlc ?? "9999").localeCompare(String(b.dlc ?? "9999")))) {
      if (left <= 0) break;
      const n = Math.min(left, l.remaining);
      taken.push({ lot: l.lot ?? null, dlc: l.dlc ?? null, qty: n });
      left -= n;
    }
    if (left > 0) taken.push({ lot: null, dlc: null, qty: left });
    return { taken };
  }
  if (method !== "GET") throw READ_ONLY;
  const user = readAuth()?.user;
  if (!user) throw new ApiError(401, "NOT_LOGGED_IN", "Connectez-vous");

  if (p === "/setup") return { needed: false, canRestore: false };
  if (p === "/kitchen") {
    const b = await snap<{ tickets: { orderId: string; status: string; readyAt?: string | null }[] }>("kitchen");
    const now = Date.now();
    const tickets = b.tickets.map((t) => {
      const q = kitchenPending.get(t.orderId);
      if (!q) return t;
      if (q.status === t.status || now - q.at > 30_000) return kitchenPending.delete(t.orderId), t; // la caisse a suivi (ou trop tard : on croit la caisse)
      return { ...t, status: q.status, ...(q.status === "ready" ? { readyAt: new Date(q.at).toISOString() } : {}) };
    });
    return { tickets, now: new Date().toISOString() };
  }
  if (p === "/kitchen/outages") return snap("kitchen-outages");
  if (p === "/kitchen/ingredients") {
    const l = await ingredientList();
    const now = Date.now();
    const items = l.items.map((i) => {
      const q = kitchenIng.get(i.id);
      if (!q) return i;
      if (i.usable + i.expired !== q.base || now - q.at > 30_000) return kitchenIng.delete(i.id), i; // la caisse a suivi (ou trop tard : on croit la caisse)
      const expired = q.discard ? 0 : i.expired;
      const usable = i.usable - q.taken;
      return { ...i, usable, expired, ...(q.discard && i.status === "expired" ? { status: "ok" as const } : {}) };
    });
    return { today: l.today, items, ...(l.fallback ? { unavailableDates: true } : {}) };
  }
  if (user.role === "kitchen") {
    // la cuisine ne lit que son tableau : un état minimal suffit à l'application
    if (p === "/state") return { establishment: { name: "Dr. Food", address: "", phone: "", ninea: "", rccm: "" }, vat: { mode: "disabled", defaultRateBp: 0, priceMode: "TTC" }, receiptWidth: 42, timeZone: "Africa/Dakar", businessDay: "", printer: "", catalogVersion: 0, deviceName: "", nextCallNumber: 0, heldCount: 0, usualOpening: {}, discountApprovalPercent: 0, pendingClosures: 0, lastClosing: null, mode: "remote", session: null, user: { id: user.id, name: user.displayName, role: user.role } };
    if (p === "/manager/notifications") return { notifications: [] };
    throw new ApiError(404, "NOT_REMOTE", "Cet écran n'est pas disponible pour la cuisine.");
  }
  if (p === "/state") {
    const s = await snap<any>("state").catch(() => null);
    return { ...(s ?? { establishment: { name: "Dr. Food", address: "", phone: "", ninea: "", rccm: "" }, vat: { mode: "disabled", defaultRateBp: 0, priceMode: "TTC" }, receiptWidth: 42, timeZone: "Africa/Dakar", businessDay: "", printer: "", catalogVersion: 0, deviceName: "", nextCallNumber: 0, heldCount: 0, usualOpening: {}, discountApprovalPercent: 0, pendingClosures: 0, lastClosing: null }), mode: "remote", session: null, user: { id: user.id, name: user.displayName, role: user.role } };
  }
  if (p === "/manager/live") return snap("live");
  if (p === "/manager/movements/pending") return { movements: await pendingMovements() };
  if (p === "/manager/notifications") {
    // notifications de la caisse + arrivées d'appareils (appairage, première synchronisation) venant du serveur
    const fromCaisse = await snap<{ notifications: any[] }>("notifications").catch((e) => (e instanceof ApiError && e.status === 404 ? { notifications: [] } : Promise.reject(e)));
    const ev = await authed("/remote/events");
    const events: { id: string; kind: string; device: string; deviceKind: string; at: string }[] = ev.status === 200 ? ev.data.events : [];
    const kindLabel: Record<string, string> = { pos: "Caisse", kds: "Cuisine", manager: "Gérant" };
    const deviceNotices = events.map((e) => ({
      id: `dev-${e.id}`,
      kind: "device",
      severity: "info" as const,
      title: e.kind === "paired" ? `Nouvel appareil relié : ${e.device}` : `Première synchronisation terminée : ${e.device}`,
      body: `${kindLabel[e.deviceKind] ?? e.deviceKind} · ${e.kind === "paired" ? "il télécharge maintenant les données du restaurant" : "l'appareil est prêt à servir"}`,
      at: e.at,
    }));
    // chacun vide ou supprime ses propres notifications (réglages gardés sur le serveur, par compte)
    const prefs: { clearedAt: string | null; dismissed: string[] } = await adminGet("/admin/notification-prefs").catch(() => ({ clearedAt: null, dismissed: [] }));
    const gone = new Set(prefs.dismissed);
    const all = [...fromCaisse.notifications, ...deviceNotices].filter((n) => (!prefs.clearedAt || n.at > prefs.clearedAt) && !gone.has(n.id));
    return { notifications: all.sort((a, b) => (a.at < b.at ? 1 : -1)) };
  }
  if (p === "/manager/audit") {
    // journal d'activité : celui du serveur (comptes, appareils, achats en ligne…) et celui de la caisse (ventes, caisse, stock…)
    const [srv, caisse] = await Promise.all([adminGet("/admin/audit?limit=300"), snap<{ entries: any[] }>("audit").catch(() => ({ entries: [] as any[] }))]);
    return { entries: [...srv.entries, ...caisse.entries].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 600) };
  }
  if (p === "/manager/summary") return snap(q.get("range") === "week" ? "summary-week" : q.get("range") === "month" ? "summary-month" : q.get("day") ? `summary:${q.get("day")}` : "summary");
  if (p === "/manager/sessions") return snap("sessions");
  if (p.startsWith("/manager/sessions/")) return snap(`session:${decodeURIComponent(p.slice(18))}`);
  if (p === "/manager/tickets") {
    const all = await snap<{ days: string[]; tickets: any[] }>("tickets");
    const day = q.get("day") ?? "all";
    const status = q.get("status") ?? "all";
    const needle = (q.get("q") ?? "").trim().toLowerCase();
    const tickets = all.tickets.filter((t) => (day === "all" || t.day === day) && (status === "all" || t.status === status) && (!needle || `${t.number} ${t.callNumber ?? ""} ${t.customer?.name ?? ""} ${t.customer?.phoneDisplay ?? ""}`.toLowerCase().includes(needle)));
    return { day, days: all.days, tickets };
  }
  if (p.startsWith("/manager/tickets/")) return snap(`ticket:${decodeURIComponent(p.slice(17))}`);
  if (p === "/manager/stock") return adminGet("/admin/stock"); // calculé par le serveur à partir du journal des caisses : aucune dépendance envers une caisse allumée
  if (p === "/manager/catalog") {
    const c = await catalog();
    return { ...c, stockItems: c.stockItems.filter((i) => i.active !== false).map((i) => ({ id: i.id, name: i.name, baseUnit: i.baseUnit })) };
  }
  if (p === "/manager/stock/movements") return adminGet(`/admin/stock/movements${qs ? `?${qs}` : ""}`);
  if (p === "/manager/suppliers") return adminGet("/admin/suppliers");
  if (p === "/manager/supplier-accounts") return adminGet("/admin/supplier-accounts");
  const supLedger = /^\/manager\/suppliers\/([A-Za-z0-9_-]{1,64})\/ledger$/.exec(p);
  if (supLedger) return adminGet(`/admin/suppliers/${supLedger[1]}/ledger`);
  if (p === "/manager/purchases") {
    // achats saisis en ligne + achats saisis à la caisse (si elle a publié)
    const [mine, theirs] = await Promise.all([adminGet("/admin/purchases"), snap<{ purchases: any[] }>("purchases").catch(() => ({ purchases: [] as any[] }))]);
    const purchases = [...mine.purchases, ...theirs.purchases].sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
    return { purchases, creditOutstanding: purchases.filter((x) => x.paymentMethod === "credit").reduce((n, x) => n + x.total, 0) };
  }
  if (p.startsWith("/manager/purchases/")) {
    const id = decodeURIComponent(p.slice(19));
    try {
      return await adminGet(`/admin/purchases/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return snap(`purchase:${id}`);
      throw e;
    }
  }
  if (p === "/manager/z") return snap("z");
  if (p.startsWith("/manager/z/")) return snap(`z:${p.slice(11)}`);
  if (p === "/manager/mobile-money") return snap("mobile");
  if (p === "/closings") return { pending: await pendingClosings() };
  if (p === "/refund-requests") return { requests: await pendingRefunds() };
  if (p === "/approval-requests") return { requests: await pendingApprovals() };
  throw new ApiError(404, "NOT_REMOTE", "Cet écran n'est pas disponible à distance : ouvrez-le depuis la caisse.");
}
