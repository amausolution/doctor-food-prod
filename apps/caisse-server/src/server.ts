import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { readFile } from "node:fs/promises";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import {
  CashError,
  expectedCash,
  renderRefund,
  type CatalogItem,
  type Category,
  type Recipe,
  PricingError,
  businessDayOf,
  escposReceipt,
  renderDeliverySlip,
  drawerPulse,
  formatSnPhone,
  itemAvailability,
  itemUsedBy,
  priceCart,
  renderReceipt,
  renderZ,
  type CartLine,
  type Channel,
  type PaymentInput,
  type ReceiptData,
} from "@fastfood/core";
import { applyDirectory, hasServerManager } from "./directory.js";
import { connectToServer, fetchServerContact, downloadBackup, fetchCloudBackup, saveCloudLink, type CloudService, type FetchedBackup, type ServerContact } from "./cloud.js";
import { isSeeded, seedDemo, seedNew } from "./seed.js";
import { PURCHASE_PAYMENTS, SUPPLIER_PAY_METHODS, CatalogError, CustomerError, DeliveryError, KitchenError, PosError, type KitchenStatus } from "@fastfood/db";
import { createHash, randomInt } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { Auth, HttpError, can, defaultAccess, type AppMode, type Operator, type Role } from "./auth.js";
import { hashPin } from "./pin.js";
import type { AppContext } from "./context.js";
import { SettingsError, type Settings } from "./settings.js";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import { listWindowsPrinters, type WindowsPrinterInfo } from "./printer.js";
import { logoDots, rasterLogo } from "./logo.js";

export type { AppMode };

export interface ServerOptions {
  mode?: AppMode;
  /** Liste des imprimantes installées (remplaçable en test). */
  listPrinters?: () => Promise<WindowsPrinterInfo[]>;
  /** Jeton propre à ce lancement : toute requête /api doit le présenter (en-tête x-launch-token). */
  launchToken: string;
  /** Dossier du front compilé (apps/web/dist), servi à la racine. */
  webDir?: string;
  /** Hôtes acceptés dans l'en-tête Host (défense contre le DNS rebinding). */
  allowedHosts?: string[];
  /** Réseau local : accepte-t-on cet hôte (en-tête Host) / cette adresse de client ? Remplace `allowedHosts`. */
  hostAllowed?: (host: string) => boolean;
  clientAllowed?: (ip: string) => boolean;
  /** Poste caisse : accès « cuisine sur tablette » ouvert sur le réseau local (adresse et jeton à donner à la tablette). */
  lan?: { port: number; token: string };
  /** Sauvegarde et synchronisation en ligne (serveur Laravel). Absent en test. */
  cloud?: CloudService;
  /**
   * Assistant de premier lancement (poste caisse seulement). `restore` remplace la base par la sauvegarde téléchargée : l'application
   * ferme la base, installe le fichier et redémarre son serveur. Absent : la restauration n'est pas proposée.
   */
  setup?: { restore?: (f: FetchedBackup) => Promise<void>; /** Remise à zéro (début de production) : base mise de côté, caisse redémarrée neuve. */ reset?: () => Promise<void>; /** Installation impossible sans connexion préalable au serveur (poste caisse livré). */ requireConnection?: boolean };
}

type Body = Record<string, unknown>;
type Approval = { userId?: string; pin?: string } | undefined;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const CODE_STATUS: Record<string, number> = { NOT_FOUND: 404, STOCK_BLOCKED: 409, ITEM_OUT: 409,
  ITEM_EXPIRED: 409, SESSION_NOT_OPEN: 409, SESSION_ALREADY_OPEN: 409 };

function toHttp(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  const text = e instanceof Error ? e.message : String(e);
  const [code = "ERROR", ...rest] = text.split(": ");
  const message = rest.length ? rest.join(": ") : text;
  if (e instanceof CashError || e instanceof PricingError || e instanceof PosError || e instanceof CustomerError || e instanceof KitchenError) {
    const c = (e as { code?: string }).code ?? code;
    return new HttpError(CODE_STATUS[c] ?? 422, c, message);
  }
  if (e instanceof DeliveryError) return new HttpError(e.code === "NOT_FOUND" ? 404 : e.code === "BAD_STATE" ? 409 : 422, e.code, e.message.replace(/^[A-Z_]+: /, ""));
  if (e instanceof CatalogError) return new HttpError(422, "CATALOG_INVALID", e.issues.map((i) => i.message).join(" ; "));
  if (e instanceof SettingsError) return new HttpError(422, "INVALID_SETTINGS", e.message);
  return new HttpError(500, "INTERNAL", "Erreur interne");
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, "BAD_REQUEST", `Champ « ${name} » obligatoire`);
  return v.trim();
};
const int = (v: unknown, name: string, min = 0): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) throw new HttpError(400, "BAD_REQUEST", `Champ « ${name} » : entier ≥ ${min} attendu`);
  return v;
};

/** Adresses IPv4 privées de ce PC (celles que la tablette peut joindre). */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) if (i.family === "IPv4" && !i.internal && isPrivateIp(i.address)) out.push(i.address);
  }
  return out;
}

/** 10.x, 172.16-31.x, 192.168.x, 169.254.x (lien local) et la boucle locale : jamais une adresse d'internet. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.replace(/^::ffff:/, "");
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(v4);
  if (!m) return ip === "::1";
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export async function buildServer(ctx: AppContext, opts: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 512 * 1024 });
  const auth = new Auth(ctx, opts.mode ?? "all");
  const hosts = new Set(opts.allowedHosts ?? []);
  const mode: AppMode = opts.mode ?? "all";
  // Accès interne (publication des instantanés vers le serveur en ligne) : secret aléatoire gardé en mémoire de ce processus, jamais
  // écrit ni affiché ; il n'est utilisable que par `app.inject` (aucune requête réseau ne le connaît).
  const internalSecret = randomBytes(24).toString("hex");
  const isInternal = (req: FastifyRequest) => req.headers["x-internal"] === internalSecret;
  const SYSTEM_USER: Operator = { id: "system", name: "Publication", role: "admin", access: ["desktop", "pwa"] };


  const settings = () => ctx.settings.get();
  const businessDay = () => businessDayOf(ctx.now(), settings().businessDayCutoff, settings().timeZone);
  const openSession = () => ctx.db.get<{ id: string; operator_id: string }>("SELECT id, operator_id FROM cash_session WHERE drawer_id = ? AND status = 'open'", [ctx.drawerId]);
  const sessionOrFail = () => {
    const s = openSession();
    if (!s) throw new HttpError(409, "SESSION_NOT_OPEN", "Ouvrez d'abord la caisse");
    return s;
  };

  app.addHook("onRequest", async (req, reply) => {
    const host = (req.headers.host ?? "").toLowerCase();
    if (opts.clientAllowed && !opts.clientAllowed(req.ip)) return reply.code(403).send({ error: { code: "BAD_CLIENT", message: "Accès limité au réseau du restaurant" } });
    if (opts.hostAllowed ? !opts.hostAllowed(host) : hosts.size && !hosts.has(host)) return reply.code(421).send({ error: { code: "BAD_HOST", message: "Hôte non autorisé" } });
    reply.header("X-Content-Type-Options", "nosniff").header("X-Frame-Options", "DENY").header("Referrer-Policy", "no-referrer").header("Cache-Control", "no-store");
    if (req.url.startsWith("/api/")) {
      if (req.headers["x-launch-token"] !== opts.launchToken) return reply.code(403).send({ error: { code: "BAD_LAUNCH_TOKEN", message: "Jeton de lancement invalide" } });
      // Le poste caisse ne sert ni la cuisine ni la gestion (PWA) ; la PWA ne vend pas.
      const url = req.url;
      // exceptions : stock, sorties de stock, fournisseurs et achats sont aussi faits par la caissière au poste caisse
      const caisseStock = /^\/api\/(kitchen\/ingredients|manager\/stock(\/movements)?(\?|$)|manager\/suppliers(\?|$)|manager\/purchases)/.test(url) && !/^\/api\/manager\/stock\/(items|receive|waste)/.test(url);
      const kitchenOrManage = (url.startsWith("/api/kitchen") || url.startsWith("/api/manager/")) && !caisseStock;
      const caisseOnly = url.startsWith("/api/held") || url.startsWith("/api/deliveries") || url.startsWith("/api/riders") || url.startsWith("/api/printer") || url.startsWith("/api/orders") || url.startsWith("/api/session") || url.startsWith("/api/price") || url.startsWith("/api/tickets") || url.startsWith("/api/customers");
      // Tablette de cuisine (réseau local) : uniquement la connexion et l'écran de cuisine, rien d'autre.
      if (mode === "kitchen" && !/^\/api\/(operators|login|logout|me|state|kitchen|events)(\/|\?|$)/.test(url)) return reply.code(404).send({ error: { code: "WRONG_APP", message: "Fonction indisponible sur la tablette de cuisine" } });
      if (!isInternal(req) && ((mode === "desktop" && kitchenOrManage) || (mode === "pwa" && caisseOnly))) return reply.code(404).send({ error: { code: "WRONG_APP", message: "Fonction indisponible dans cette application" } });
    }
  });

  app.setErrorHandler((e, _req, reply) => {
    const err = toHttp(e);
    if (err.status === 500) console.error(e);
    void reply.code(err.status).send({ error: { code: err.code, message: err.message } });
  });

  // ───────────── temps réel (flux SSE) ─────────────
  // Tout changement réussi (POST/PUT/DELETE…) prévient les écrans connectés : cuisine, caisse et suivi se rechargent aussitôt.
  const live = new Set<import("node:http").ServerResponse>();
  const announce = () => {
    for (const r of live) r.write("data: change\n\n");
  };
  app.addHook("onResponse", async (req, reply) => {
    if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS" && reply.statusCode < 400 && !req.url.startsWith("/api/events")) announce();
  });
  ctx.bus.on("change", announce); // changements venus d'ailleurs (décision du gérant reçue à distance…)
  const beat = setInterval(() => {
    for (const r of live) r.write(": ping\n\n");
  }, 20_000);
  beat.unref();
  app.addHook("onClose", async () => {
    ctx.bus.off("change", announce);
    clearInterval(beat);
    for (const r of live) r.end();
    live.clear();
  });

  const money = (n: number) => `${n.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, " ")} F`;
  /** Boîte de notifications du gérant : une trace par événement important (visible aussitôt via le flux temps réel). */
  /** Le gérant est prévenu quand un autre membre de l'équipe se connecte (une seule fois par tranche de 10 minutes et par personne : un déverrouillage n'en recrée pas). */
  const lastLoginNotice = new Map<string, number>();
  const notifyLogin = (u: Operator) => {
    if (u.role === "manager" || u.role === "admin") return;
    const now = ctx.now().getTime();
    if (now - (lastLoginNotice.get(u.id) ?? 0) < 10 * 60_000) return;
    lastLoginNotice.set(u.id, now);
    const role = { cashier: "caissier", kitchen: "cuisine", accountant: "comptable" }[u.role as string] ?? u.role;
    const where = mode === "kitchen" ? "tablette cuisine" : mode === "pwa" ? "téléphone" : "poste caisse";
    notify("login", "info", `${u.name} (${role}) s'est connecté·e`, `Sur : ${where}`);
  };
  const notify = (kind: string, severity: "info" | "warning" | "alert", title: string, text = "") => {
    try {
      ctx.notices.add(kind, severity, title, text);
    } catch (e) {
      console.error("notification", e);
    }
  };

  /** Périmés et DLC proches : une alerte au gérant par article, par jour et par état. */
  const checkExpiry = () => {
    try {
      const today = ctx.stock.today();
      const seen = new Set(ctx.notices.list(300).filter((n) => n.kind === "expiry" && n.at.slice(0, 10) === today).map((n) => n.title));
      for (const r of ctx.stock.expiryReport(today)) {
        if (r.status === "ok") continue;
        const title = r.status === "expired" ? `Périmé : ${r.name}` : `DLC proche : ${r.name}`;
        if (seen.has(title)) continue;
        if (r.status === "expired") notify("expiry", "alert", title, `${r.expired} ${r.unit} périmé(s) : bloqués en cuisine et à la vente. À jeter.`);
        else notify("expiry", "warning", title, `DLC ${r.nextDlc} (${r.daysLeft === 0 ? "aujourd'hui" : `dans ${r.daysLeft} j`}). À utiliser en priorité.`);
      }
    } catch (e) {
      console.error("expiry", e);
    }
  };
  const expiryTimer = setInterval(checkExpiry, 15 * 60_000);
  expiryTimer.unref();
  app.addHook("onClose", async () => clearInterval(expiryTimer));

  // ───────────── helpers de route ─────────────
  const user = (req: FastifyRequest): Operator => (isInternal(req) ? SYSTEM_USER : auth.resolve(req.headers["x-session"] as string | undefined));
  const guard = (req: FastifyRequest, ok: (u: Operator) => boolean): Operator => {
    const u = user(req);
    if (!ok(u)) throw new HttpError(403, "FORBIDDEN", "Action non autorisée pour votre rôle");
    return u;
  };
  // requête en cours : pour retrouver l'action (adresse, contenu) d'une validation demandée à distance
  const currentReq = new AsyncLocalStorage<FastifyRequest>();
  app.addHook("onRequest", (req, _reply, done) => currentReq.run(req, done));
  const body = (req: FastifyRequest): Body => (req.body && typeof req.body === "object" ? (req.body as Body) : {});

  /** Achats et stock : la caissière enregistre les achats, voit le stock et fait les sorties (le gérant garde la main sur le reste). */
  const canStock = (u: Operator) => can.sell(u) || can.manage(u);

  // ───────────── validations à distance : l'action du caissier attend la décision du gérant (PWA ou poste) ─────────────
  // Plus de validation par le gérant : le caissier est autorisé directement (remises, annulations, remboursements, tiroir, imprimante).
  type ApprovalRow = { id: string; action: string; label: string; details: string; requested_by: string; requested_at: string; status: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null };
  const approvalView = (r: ApprovalRow) => ({
    id: r.id,
    label: r.label,
    details: JSON.parse(r.details) as string[],
    requestedBy: ctx.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [r.requested_by])?.display_name ?? "?",
    requestedAt: r.requested_at,
    status: r.status,
    decidedBy: r.decided_by_name,
    decidedAt: r.decided_at,
    note: r.decision_note,
  });
  /** Décision du gérant : au poste (manager connecté) ou à distance (reçue par la synchronisation). */
  const reviewApproval = (id: string, decision: "approved" | "refused", approver: { userId: string }, by: string, note?: string) => {
    const r = ctx.db.get<ApprovalRow>("SELECT * FROM approval_request WHERE id = ?", [id]);
    if (!r || r.status !== "pending") throw new HttpError(404, "NOT_FOUND", r?.status === "cancelled" ? "Demande retirée par le caissier" : "Demande déjà traitée ou introuvable");
    const why = (note ?? "").trim();
    if (decision === "refused" && !why) throw new HttpError(400, "REASON_REQUIRED", "Motif du refus obligatoire");
    ctx.db.run("UPDATE approval_request SET status = ?, decided_by = ?, decided_by_name = ?, decided_at = ?, decision_note = ? WHERE id = ?", [decision, approver.userId, by, ctx.now().toISOString(), why || null, id]);
    notify(decision === "approved" ? "approval_approved" : "approval_refused", "info", `${decision === "approved" ? "Validé" : "Refusé"} : ${r.label}`, [`Par ${by}`, why].filter(Boolean).join(" · "));
    ctx.bus.emit("change");
    return { status: decision };
  };
  ctx.approvalReview = async (id, decision, approver, by, note) => void reviewApproval(id, decision, approver, by, note);
  app.get("/api/approval-requests", async (req) => {
    guard(req, (x) => can.sell(x) || can.manage(x));
    // les demandes trop anciennes (plus d'une heure) ne sont plus proposées : le client est parti
    const since = new Date(ctx.now().getTime() - 3_600_000).toISOString();
    return { requests: ctx.db.all<ApprovalRow>("SELECT * FROM approval_request WHERE status = 'pending' AND requested_at >= ? ORDER BY requested_at", [since]).map(approvalView) };
  });
  app.get("/api/approval-requests/:id", async (req) => {
    const u = guard(req, (x) => can.sell(x) || can.manage(x));
    const r = ctx.db.get<ApprovalRow>("SELECT * FROM approval_request WHERE id = ?", [(req.params as { id: string }).id]);
    if (!r || (r.requested_by !== u.id && !can.manage(u))) throw new HttpError(404, "NOT_FOUND", "Demande introuvable");
    return approvalView(r);
  });
  app.post("/api/approval-requests/:id/review", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    const decision = b.decision === "approved" ? "approved" : b.decision === "refused" ? "refused" : null;
    if (!decision) throw new HttpError(400, "BAD_REQUEST", "Décision : approved ou refused");
    return reviewApproval((req.params as { id: string }).id, decision, { userId: u.id }, u.name, typeof b.reason === "string" ? b.reason : undefined);
  });
  /** Le caissier retire sa demande (il ferme la fenêtre, le client est parti…). */
  app.post("/api/approval-requests/:id/cancel", async (req) => {
    const u = guard(req, (x) => can.sell(x) || can.manage(x));
    ctx.db.run("UPDATE approval_request SET status = 'cancelled' WHERE id = ? AND requested_by = ? AND status = 'pending'", [(req.params as { id: string }).id, u.id]);
    return { ok: true };
  });

  /** Plus de validation : l'opérateur connecté autorise lui-même l'action (journalisée à son nom). */
  const approve = (u: Operator, b: Body): { userId: string; role: Operator["role"] } => {
    const a = b.approval as { userId?: unknown; pin?: unknown } | undefined;
    if (a && typeof a.userId === "string" && typeof a.pin === "string") return auth.approver(u, a as Approval); // code d'un gérant saisi quand même : on l'enregistre
    return { userId: u.id, role: can.manage(u) ? u.role : "manager" };
  };

  // ───────────── connexion ─────────────
  app.get("/api/events", async (req, reply) => {
    guard(req, () => true);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write("retry: 2000\n\ndata: hello\n\n");
    live.add(res);
    req.raw.on("close", () => live.delete(res));
  });
  app.get("/api/operators", async () => ({ operators: auth.operators().map((o) => ({ id: o.id, name: o.name, role: o.role })) }));
  app.get("/api/branding", async () => ({ logo: settings().establishment.logo ?? "", name: settings().establishment.name ?? "" })); // le logo s'affiche dès l'écran de connexion
  app.post("/api/login", async (req) => {
    const b = body(req);
    const r = auth.login(str(b.userId, "userId"), str(b.pin, "pin"), String(req.headers["user-agent"] ?? ""));
    notifyLogin(r.user);
    return r;
  });
  app.post("/api/logout", async (req) => {
    try {
      const u = user(req);
      if (u.role !== "manager" && u.role !== "admin") notify("logout", "info", `${u.name} s'est déconnecté·e`, `Sur : ${mode === "kitchen" ? "tablette cuisine" : mode === "pwa" ? "téléphone" : "poste caisse"}`);
    } catch {
      /* session déjà expirée : rien à signaler */
    }
    auth.logout(String(req.headers["x-session"] ?? ""));
    return { ok: true };
  });
  app.get("/api/me", async (req) => ({ user: user(req) }));

  // ───────────── état général ─────────────
  app.get("/api/state", async (req) => {
    const u = user(req);
    const s = settings();
    if (mode === "kitchen") {
      // la tablette n'a besoin ni des chiffres de la caisse ni des réglages : seulement de quoi s'afficher
      return { mode, user: u, establishment: { name: s.establishment.name, address: "", phone: "", ninea: "", rccm: "", logo: s.establishment.logo ?? "" }, vat: s.vat, receiptWidth: s.receiptWidth, timeZone: s.timeZone, businessDay: businessDay(), printer: "", catalogVersion: 0, deviceName: "Cuisine", nextCallNumber: 0, heldCount: 0, usualOpening: {}, discountApprovalPercent: 0, pendingClosures: 0, lastClosing: null, session: null };
    }
    const open = openSession();
    return {
      mode,
      user: u,
      establishment: s.establishment,
      vat: s.vat,
      receiptWidth: s.receiptWidth,
      cashRoundingStep: s.cashRoundingStep,
      timeZone: s.timeZone,
      businessDay: businessDay(),
      printer: ctx.printer.describe(),
      catalogVersion: ctx.catalog.version(),
      catalogOnline: catalogOnline(),
      deviceName: ctx.db.get<{ name: string }>("SELECT name FROM device WHERE id = ?", [ctx.deviceId])?.name ?? "Caisse 1",
      nextCallNumber: (ctx.db.get<{ n: number | null }>("SELECT MAX(call_number) AS n FROM sales_order WHERE business_day = ?", [businessDay()])?.n ?? 0) + 1,
      usualOpening: s.usualOpening,
      discountApprovalPercent: 100, // plus de validation des remises
      lastClosing: ctx.db.get<{ closed_at: string; name: string }>(
        "SELECT s.closed_at AS closed_at, u.display_name AS name FROM cash_session s JOIN app_user u ON u.id = s.operator_id WHERE s.status = 'closed' ORDER BY s.closed_at DESC LIMIT 1",
      ) ?? null,
      pendingClosures: ctx.cash.pendingClosures().length,
      pendingApprovals: ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM approval_request WHERE status = 'pending' AND requested_at >= ?", [new Date(ctx.now().getTime() - 3_600_000).toISOString()])!.n,
      heldCount: ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM held_cart")?.n ?? 0,
      session: open ? { id: open.id, operatorId: open.operator_id, state: ctx.cash.loadState(open.id) } : null,
    };
  });

  /** Adresse à ouvrir sur la tablette de cuisine (réseau local). Réservé à ceux qui tiennent la caisse. */
  app.get("/api/lan", async (req) => {
    guard(req, can.sell);
    if (!opts.lan) return { enabled: false, urls: [] as string[] };
    const { port, token } = opts.lan;
    const urls = lanAddresses().map((ip) => `http://${ip}:${port}/?t=${token}`);
    return { enabled: true, port, urls };
  });

  /**
   * Code de connexion d'un téléphone (6 chiffres, 10 minutes, usage unique) : une icône installée qui a perdu son accès l'échange contre le jeton.
   * Enregistré dans la base (et non en mémoire) : le poste caisse et le serveur du téléphone sont deux programmes qui partagent la même base.
   */
  app.post("/api/lan/code", async (req) => {
    guard(req, can.sell);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = new Date(ctx.now().getTime() + 10 * 60_000).toISOString();
    ctx.db.run(
      "INSERT INTO config (key, value, version, updated_at, updated_by) VALUES ('pair_code', ?, 1, ?, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [JSON.stringify({ code, expiresAt }), ctx.now().toISOString()],
    );
    return { code, expiresAt };
  });
  const pairFails: number[] = [];
  app.post("/pair", async (req, reply) => {
    const now = ctx.now().getTime();
    while (pairFails.length && now - pairFails[0]! > 60_000) pairFails.shift();
    if (pairFails.length >= 8) return reply.code(429).send({ error: { code: "TOO_MANY", message: "Trop d'essais : attendez une minute" } });
    const given = String((req.body as { code?: unknown } | null)?.code ?? "").replace(/\D/g, "");
    const row = ctx.db.get<{ value: string }>("SELECT value FROM config WHERE key = 'pair_code'");
    const cur = row ? (JSON.parse(row.value) as { code: string; expiresAt: string }) : null;
    if (!cur || !given || cur.code !== given || Date.parse(cur.expiresAt) < now) {
      pairFails.push(now);
      return reply.code(403).send({ error: { code: "BAD_CODE", message: "Code inconnu ou expiré" } });
    }
    ctx.db.run("DELETE FROM config WHERE key = 'pair_code'"); // usage unique
    return { token: opts.launchToken };
  });

  /** Ruptures en cours avec le nom du produit ou de l'ingrédient et qui les a signalées. */
  const outageList = () => {
    const cat = ctx.catalog.load();
    const who = new Map(ctx.db.all<{ id: string; display_name: string }>("SELECT id, display_name FROM app_user").map((x) => [x.id, x.display_name]));
    return ctx.kitchen.activeOutages().map((o) => ({ id: o.id, kind: o.kind, targetId: o.targetId, name: o.kind === "item" ? (cat.items.find((i) => i.id === o.targetId)?.name ?? o.targetId) : ctx.stock.itemName(o.targetId), note: o.note, at: o.reportedAt, by: who.get(o.reportedBy) ?? o.reportedBy }));
  };

  app.get("/api/catalog", async (req) => {
    const u = user(req);
    const catalog = ctx.catalog.load();
    const recipes = ctx.catalog.loadRecipes();
    const channel: Channel = (req.query as { channel?: string }).channel === "phone" ? "phone" : "counter";
    const availability: Record<string, { available: boolean; reasons: string[] }> = {};
    // ruptures signalées par la cuisine : un ingrédient épuisé compte comme un stock à zéro, un produit épuisé n'est plus vendable
    const outs = outageList();
    const outItems = new Set(outs.filter((o) => o.kind === "item").map((o) => o.targetId));
    const have = ctx.stock.usableByItem(); // le périmé ne compte pas
    for (const o of outs) if (o.kind === "stock") have.set(o.targetId, 0);
    for (const it of catalog.items) availability[it.id] = itemAvailability(catalog, it.id, { channel, at: ctx.now(), timeZone: settings().timeZone, onHand: have, recipes, outItems });
    void u;
    return { catalog, availability, outages: outs };
  });

  app.post("/api/price", async (req) => {
    guard(req, can.sell);
    const b = body(req);
    const channel: Channel = b.channel === "phone" ? "phone" : "counter";
    return priceCart(ctx.catalog.load(), (b.cart ?? []) as CartLine[], { channel, vat: settings().vat, newId: ctx.newId });
  });

  // ───────────── session de caisse ─────────────
  app.post("/api/session/open", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const id = ctx.cash.openSession({
      deviceId: ctx.deviceId,
      drawerId: ctx.drawerId,
      operatorId: u.id,
      openingFloat: int(b.openingFloat, "openingFloat"),
      ...(b.openingCount ? { openingCount: b.openingCount as Record<number, number> } : {}),
      ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim() } : {}),
      businessDay: businessDay(),
    });
    notify("session_open", "info", "Caisse ouverte", `${u.name} · fond de caisse ${money(int(b.openingFloat, "openingFloat"))}`);
    return { sessionId: id, state: ctx.cash.loadState(id) };
  });

  app.post("/api/session/movement", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const s = sessionOrFail();
    const kind = b.kind === "in" ? "in" : b.kind === "out" ? "out" : null;
    if (!kind) throw new HttpError(400, "BAD_REQUEST", "Type de mouvement : in ou out");
    // jamais bloqué par une validation : l'argent est sorti ou rentré, le gérant valide (ou rejette) la sortie ensuite, même à distance
    const amount = int(b.amount, "amount", 1);
    const reason = str(b.reason, "reason");
    const id = ctx.cash.addMovement(s.id, { kind, amount, reason, by: { userId: u.id, role: u.role } });
    if (kind === "out" && !isManager(u)) notify("movement", "warning", `Sortie d'espèces à valider : ${money(amount)}`, `${u.name} · ${reason}. Validez ou rejetez la dépense dans Gestion › Clôtures.`);
    else if (kind === "in") notify("movement", "info", `Entrée d'espèces : ${money(amount)}`, `${u.name} · ${reason}`);
    return { id, state: ctx.cash.loadState(s.id) };
  });
  /** Sorties d'espèces en attente de décision du gérant. */
  const pendingMovementList = () => {
    const day = (sid: string) => ctx.db.get<{ business_day: string }>("SELECT business_day FROM cash_session WHERE id = ?", [sid])?.business_day ?? null;
    return ctx.cash.pendingMovements().map((m) => ({ id: m.id, amount: m.amount, reason: m.reason, at: m.at, by: m.byName ?? m.by, businessDay: day(m.sessionId) }));
  };
  app.get("/api/manager/movements/pending", async (req) => {
    guard(req, can.manage);
    return { movements: pendingMovementList() };
  });
  app.post("/api/manager/movements/:id/review", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    const id = (req.params as { id: string }).id;
    const decision = b.decision === "rejected" ? "rejected" : b.decision === "validated" ? "validated" : null;
    if (!decision) throw new HttpError(400, "BAD_REQUEST", "Décision : validated ou rejected");
    ctx.cash.reviewMovement(id, decision, { userId: u.id, role: u.role }, typeof b.reason === "string" ? b.reason : undefined);
    return { movements: pendingMovementList() };
  });

  app.post("/api/session/no-sale", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const s = sessionOrFail();
    ctx.cash.noSale(s.id, str(b.reason, "reason"), approve(u, b));
    await ctx.printer.openDrawer().catch(() => undefined);
    return { state: ctx.cash.loadState(s.id) };
  });

  /** Ventes payées de la session, par vendeur réel (ancien ticket sans vendeur : le caissier de la session). */
  const sellersOf = (sessionId: string) =>
    ctx.db.all<{ name: string; count: number; total: number }>(
      `SELECT COALESCE(sel.display_name, op.display_name) AS name, COUNT(*) AS count, SUM(o.total) AS total
       FROM sales_order o JOIN cash_session s ON s.id = o.session_id JOIN app_user op ON op.id = s.operator_id LEFT JOIN app_user sel ON sel.id = o.seller_id
       WHERE o.session_id = ? AND o.status = 'paid' GROUP BY COALESCE(o.seller_id, s.operator_id) ORDER BY total DESC`,
      [sessionId],
    );

  /** Données d'un Z-like à partir de l'état d'une session : X (en cours) ou P (fermée, en attente de validation). */
  const zDataFor = (sessionId: string, kind: "X" | "P") => {
    const st = ctx.cash.loadState(sessionId)!;
    const op = ctx.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [st.operatorId]);
    const day = ctx.db.get<{ business_day: string }>("SELECT business_day FROM cash_session WHERE id = ?", [sessionId]);
    return {
      kind,
      establishment: { name: settings().establishment.name },
      number: 0,
      businessDay: day?.business_day ?? businessDay(),
      operator: op?.display_name ?? "",
      sellers: sellersOf(sessionId),
      openedAt: st.openedAt,
      closedAt: st.closedAt ?? ctx.now().toISOString(),
      timeZone: settings().timeZone,
      openingFloat: st.openingFloat,
      salesCount: st.salesCount,
      salesTotal: st.salesTotal,
      cashSales: st.cashSales,
      cashIn: st.cashIn,
      cashOut: st.cashOut,
      cashRoundingAdjustment: st.cashRoundingAdjustment,
      expectedCash: expectedCash(st),
      countedCash: st.countedCash ?? 0,
      variance: st.variance ?? 0,
      ...(st.varianceReason ? { varianceReason: st.varianceReason } : {}),
      mobileByProvider: st.mobileByProvider,
      noSaleCount: st.noSaleCount,
      discountsTotal: st.discountsTotal,
      refundsCount: st.refundsCount,
      refundsTotal: st.refundsTotal,
      cashRefunds: st.cashRefunds,
      mobileRefundsByProvider: st.mobileRefundsByProvider,
    };
  };
  /** Rapport X : point de caisse en cours de service, sans rien clôturer. */
  const xReport = () => renderZ(zDataFor(sessionOrFail().id, "X"), settings().receiptWidth);
  app.get("/api/session/x", async (req) => {
    guard(req, can.sell);
    return { lines: xReport() };
  });
  app.post("/api/session/x/print", async (req) => {
    guard(req, can.sell);
    try {
      await ctx.printer.print(escposReceipt(xReport(), escOpts()));
      return { printed: true };
    } catch {
      return { printed: false };
    }
  });

  /** Chiffres de la session en cours pour l'écran de fermeture. */
  const summaryFor = (sessionId: string) => {
    const sess = { id: sessionId };
    const st = ctx.cash.loadState(sess.id)!;
    const row = ctx.db.get<{ business_day: string; opening_note: string | null; name: string }>("SELECT s.business_day, s.opening_note, u.display_name AS name FROM cash_session s JOIN app_user u ON u.id = s.operator_id WHERE s.id = ?", [sess.id])!;
    const canc = ctx.db.get<{ n: number; amount: number | null }>("SELECT COUNT(*) AS n, SUM(total) AS amount FROM sales_order WHERE session_id = ? AND status = 'cancelled'", [sess.id]);
    const held = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM held_cart")?.n ?? 0;
    const expected = expectedCash(st);
    return {
      businessDay: row.business_day,
      openedAt: st.openedAt,
      operator: row.name,
      sellers: sellersOf(sess.id),
      openingNote: row.opening_note,
      kpis: {
        total: st.salesTotal,
        paidTickets: st.salesCount,
        average: st.salesCount ? Math.round(st.salesTotal / st.salesCount) : 0,
        cancelledCount: canc?.n ?? 0,
        cancelledAmount: canc?.amount ?? 0,
        discounts: st.discountsTotal,
        refundsCount: st.refundsCount,
        refundsAmount: st.refundsTotal,
        net: st.salesTotal - st.refundsTotal,
      },
      byMethod: [{ key: "cash", label: "Espèces", amount: st.cashSales }, ...Object.entries(st.mobileByProvider).map(([k, v]) => ({ key: k, label: k === "wave" ? "Wave" : k === "orange_money" ? "Orange Money" : k, amount: v }))],
      cash: { openingFloat: st.openingFloat, cashSales: st.cashSales, cashIn: st.cashIn, cashOut: st.cashOut, cashRefunds: st.cashRefunds, expected },
      mobileRefunds: st.mobileRefundsByProvider,
      pending: st.pendingOrderIds.length,
      held,
      varianceThreshold: settings().varianceThreshold,
    };
  };
  app.get("/api/session/summary", async (req) => {
    guard(req, can.sell);
    return summaryFor(sessionOrFail().id);
  });


  /** Tickets détaillés (commande, lignes, paiements, remboursement, client) pour un filtre SQL donné : écran Tickets de la caisse et suivi du gérant. */
  const ticketCards = (where: string, params: (string | number)[], limit = 500) => {
    const orders = ctx.db.all<{ id: string; number: string; call_number: number | null; created_at: string; total: number; status: string; service_type: string; channel: string; session_id: string; business_day: string; pickup_at: string | null; note: string | null; cname: string | null; cphone: string | null; caddr: string | null; cnotes: string | null; operator: string | null }>(
      `SELECT o.id, o.number, o.call_number, o.created_at, o.total, o.status, o.service_type, o.channel, o.session_id, o.business_day, o.pickup_at, o.note,
              c.name AS cname, c.phone AS cphone, c.address AS caddr, c.notes AS cnotes, COALESCE(sel.display_name, u.display_name) AS operator
       FROM sales_order o LEFT JOIN customer c ON c.id = o.customer_id
       LEFT JOIN cash_session s ON s.id = o.session_id LEFT JOIN app_user u ON u.id = s.operator_id LEFT JOIN app_user sel ON sel.id = o.seller_id
       WHERE ${where} ORDER BY o.created_at DESC, o.rowid DESC LIMIT ?`,
      [...params, limit],
    );
    const refunds = new Map<string, { number: string; amount: number; reason: string; at: string; count: number; payments: { method: string; provider: string | null; amount: number }[] }>();
    for (const r of ctx.db.all<{ order_id: string; number: string; amount: number; reason: string; at: string; payments: string }>("SELECT order_id, number, amount, reason, at, payments FROM refund ORDER BY at, rowid")) {
      const e = refunds.get(r.order_id);
      // moyens par lesquels l'argent est reparti (ceux de la vente), cumulés sur les remboursements partiels
      const pays = [...(e?.payments ?? [])];
      for (const p of JSON.parse(r.payments) as { method: string; provider: string | null; amount: number }[]) {
        const x = pays.find((y) => y.method === p.method && (y.provider ?? null) === (p.provider ?? null));
        if (x) x.amount += p.amount;
        else pays.push({ method: p.method, provider: p.provider ?? null, amount: p.amount });
      }
      refunds.set(r.order_id, { number: r.number, amount: (e?.amount ?? 0) + r.amount, reason: r.reason, at: r.at, count: (e?.count ?? 0) + 1, payments: pays });
    }
    const asked = new Map(ctx.db.all<{ id: string; order_id: string; amount: number; requested_at: string }>("SELECT id, order_id, amount, requested_at FROM refund_request WHERE status = 'pending'").map((r) => [r.order_id, { id: r.id, amount: r.amount, at: r.requested_at }]));
    const refundedQty = new Map(ctx.db.all<{ line_id: string; q: number }>("SELECT line_id, SUM(qty) AS q FROM refund_line GROUP BY line_id").map((r) => [r.line_id, r.q]));
    const tickets = orders.map((o) => ({
      kind: "order" as const,
      refund: refunds.has(o.id) ? { ...refunds.get(o.id)!, partial: refunds.get(o.id)!.amount < o.total } : null,
      refundRequest: asked.get(o.id) ?? null,
      id: o.id,
      number: o.number,
      callNumber: o.call_number,
      at: o.created_at,
      day: o.business_day,
      sessionId: o.session_id,
      type: o.service_type,
      channel: o.channel,
      status: (refunds.get(o.id)?.amount ?? 0) >= o.total ? "rembourse" : o.status === "paid" ? "paye" : o.status === "cancelled" ? "annule" : "en_attente",
      total: o.total,
      cashier: o.operator,
      pickupAt: o.pickup_at,
      note: o.note,
      customer: o.cphone ? { name: o.cname, phone: o.cphone, phoneDisplay: formatSnPhone(o.cphone), address: o.caddr, landmark: o.cnotes } : null,
      payments: ctx.db.all<{ method: string; provider: string | null; amount: number }>("SELECT method, provider, amount FROM payment WHERE order_id = ? ORDER BY rowid", [o.id]),
      lines: ctx.db.all<{ name: string; qty: number; line_total: number; parent_line_id: string | null; kind: string; id: string }>("SELECT id, name, qty, line_total, parent_line_id, kind FROM order_line WHERE order_id = ? ORDER BY rowid", [o.id]).map((l) => ({ id: l.id, name: l.name, qty: l.qty, lineTotal: l.line_total, parentId: l.parent_line_id, kind: l.kind, refundedQty: refundedQty.get(l.id) ?? 0 })),
    }));
    return tickets;
  };

  /** Tickets du jour avec tout le détail (écran Tickets) : commandes payées, à encaisser, annulées + brouillons en attente. */
  app.get("/api/session/tickets", async (req) => {
    guard(req, can.sell);
    // uniquement les tickets de la caisse en cours (pas ceux des sessions déjà fermées, même le même jour)
    const current = sessionOrFail();
    const day = ctx.db.get<{ business_day: string }>("SELECT business_day FROM cash_session WHERE id = ?", [current.id])!.business_day;
    const tickets = ticketCards("o.session_id = ?", [current.id]);
    const held = ctx.db.all<{ id: string; label: string | null; total: number; created_at: string; payload: string }>("SELECT id, label, total, created_at, payload FROM held_cart ORDER BY created_at DESC").map((h) => ({ id: h.id, label: h.label, total: h.total, at: h.created_at, payload: JSON.parse(h.payload) as { entries: { label: string; line: { qty: number } }[]; serviceType: string; client: { name: string; phone: string; address: string } } }));
    return { day, tickets, held };
  });

  const printLines = async (lines: string[]) => {
    try {
      await ctx.printer.print(escposReceipt(lines, escOpts()));
      return true;
    } catch {
      return false;
    }
  };
  const zLinesFor = (zNumber: number) => {
    const zd = ctx.reports.zData(zNumber, settings().establishment.name);
    return zd ? renderZ(zd, settings().receiptWidth) : [];
  };
  const isManager = (u: Operator) => can.manage(u);
  // fermeture validée par le gérant depuis la PWA en ligne : le Z s'imprime ici, où l'imprimante est branchée
  const onRemoteValidation = (zNumber: number) => {
    if (mode !== "pwa") void printLines(zLinesFor(zNumber));
    saveCopy();
  };
  ctx.bus.on("closure_validated", onRemoteValidation);
  app.addHook("onClose", async () => {
    ctx.bus.off("closure_validated", onRemoteValidation);
  });

  /**
   * Fermeture par le caissier : comptage figé, Z « à valider ». Un manager qui ferme sa propre caisse
   * ferme et valide d'un coup. Sinon un manager valide ensuite, sur ce poste (PIN) ou depuis la PWA.
   */
  /** Fin de journée : une copie de sécurité part aussitôt, sans retarder la caisse. */
  const saveCopy = () => void opts.cloud?.backup().catch(() => undefined);

  app.post("/api/session/close", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const s = sessionOrFail();
    const input = {
      countedCash: int(b.countedCash, "countedCash"),
      ...(b.closingCount ? { closingCount: b.closingCount as Record<number, number> } : {}),
      ...(typeof b.varianceReason === "string" && b.varianceReason.trim() ? { varianceReason: b.varianceReason.trim() } : {}),
    };
    // plus de validation par le gérant : la fermeture faite par le caissier crée le Z tout de suite (il en est le signataire)
    const r = ctx.cash.closeAndValidate(s.id, { ...input, approvedBy: { userId: u.id, role: isManager(u) ? u.role : "manager" } }, u.id);
    const lines = zLinesFor(r.zNumber);
    await printLines(lines);
    saveCopy();
    notify("session_close", "info", "Caisse fermée", `${u.name} · espèces comptées ${money(input.countedCash)} · Z n° ${r.zNumber}`);
    return { validated: true, sessionId: s.id, zNumber: r.zNumber, lines };
  });

  // ───────────── fermetures à valider (poste caisse et PWA) ─────────────
  const closureCard = (c: ReturnType<typeof ctx.cash.pendingClosures>[number]) => ({ ...c, ...summaryFor(c.sessionId) });
  app.get("/api/closings", async (req) => {
    guard(req, (u) => can.sell(u) || can.manage(u));
    return { pending: ctx.cash.pendingClosures().map(closureCard) };
  });
  /** Valide une fermeture : manager connecté (PWA, ou poste caisse) ou PIN d'un manager saisi sur le poste caisse. Sans effet si déjà validée. */
  app.post("/api/closings/:id/validate", async (req) => {
    const u = guard(req, (x) => can.sell(x) || can.manage(x));
    const b = body(req);
    const id = (req.params as { id: string }).id;
    const approver = approve(u, b);
    const exists = ctx.cash.pendingClosures().some((c) => c.sessionId === id) || ctx.db.get("SELECT 1 FROM z_report WHERE session_id = ?", [id]);
    if (!exists) throw new HttpError(404, "NOT_FOUND", "Fermeture introuvable");
    const r = ctx.cash.validateClosure(id, approver);
    const lines = zLinesFor(r.zNumber);
    // le Z s'imprime là où l'imprimante est branchée : sur le poste caisse, à la première validation
    const printed = mode !== "pwa" && !r.alreadyValidated ? await printLines(lines) : false;
    if (!r.alreadyValidated) {
      saveCopy();
      notify("closure_validated", "info", "Fermeture validée", `Z n° ${r.zNumber} · validée par ${u.name}`);
    }
    return { zNumber: r.zNumber, alreadyValidated: r.alreadyValidated, printed, lines };
  });
  /** Un manager refuse la fermeture (motif obligatoire) : le caissier doit recompter avant qu'elle puisse être validée. */
  app.post("/api/closings/:id/refuse", async (req) => {
    const u = guard(req, (x) => can.sell(x) || can.manage(x));
    const b = body(req);
    const id = (req.params as { id: string }).id;
    const approver = approve(u, b);
    if (!ctx.cash.pendingClosures().some((c) => c.sessionId === id)) throw new HttpError(404, "NOT_FOUND", "Fermeture à valider introuvable");
    ctx.cash.refuseClosure(id, str(b.reason, "motif"), approver);
    saveCopy();
    notify("closure_refused", "warning", "Fermeture refusée", `Motif : ${str(b.reason, "motif")}`);
    return { ok: true };
  });
  /** Nouveau comptage d'une fermeture refusée (le caissier, ou un manager). L'ancien comptage reste dans le journal. */
  app.post("/api/closings/:id/recount", async (req) => {
    const u = guard(req, (x) => can.sell(x) || can.manage(x));
    const b = body(req);
    const id = (req.params as { id: string }).id;
    if (!ctx.cash.pendingClosures().some((c) => c.sessionId === id)) throw new HttpError(404, "NOT_FOUND", "Fermeture à valider introuvable");
    const r = ctx.cash.recountClosure(id, { countedCash: int(b.countedCash, "countedCash"), ...(b.closingCount ? { closingCount: b.closingCount as Record<number, number> } : {}), ...(typeof b.varianceReason === "string" && b.varianceReason.trim() ? { varianceReason: b.varianceReason } : {}) }, u.id);
    saveCopy();
    return { variance: r.state.variance ?? 0, countedCash: r.state.countedCash ?? 0 };
  });
  app.post("/api/closings/:id/print", async (req) => {
    guard(req, can.sell);
    const row = ctx.db.get<{ number: number }>("SELECT number FROM z_report WHERE session_id = ?", [(req.params as { id: string }).id]);
    if (!row) throw new HttpError(409, "NOT_VALIDATED", "Le Z n'existe qu'après la validation d'un manager");
    return { printed: await printLines(zLinesFor(row.number)) };
  });

  // ───────────── commandes ─────────────
  /**
   * Remise demandée par la caissière : en pourcentage ou en montant, avec motif. Au-delà du seuil de validation
   * (réglage, 10 % par défaut), un manager doit valider ; sinon le caissier agit seul.
   */
  const discountFor = (u: Operator, b: Body, cart: CartLine[], channel: Channel) => {
    const d = b.discount as { kind?: string; value?: number; reason?: string } | undefined;
    if (!d || !d.value) return undefined;
    const total = priceCart(ctx.catalog.load(), cart, { channel, vat: settings().vat, newId: ctx.newId }).total;
    const value = int(d.value, "remise", 1);
    const amount = d.kind === "percent" ? Math.round((total * value) / 100) : value;
    if (amount < 1 || amount >= total) throw new HttpError(422, "DISCOUNT_INVALID", "La remise doit être inférieure au total");
    const reason = str(d.reason, "motif de la remise");
    const approver = approve(u, b);
    return { amount, reason, by: approver.userId };
  };

  /** Un autre que le caissier de la session vend sur sa caisse (dépannage du gérant) : le gérant en est prévenu une fois par session et par vendeur. */
  const warnedOther = new Set<string>();
  const notifyOtherSeller = (u: Operator, sessionId: string) => {
    const owner = openSession();
    if (!owner || owner.id !== sessionId || owner.operator_id === u.id || warnedOther.has(`${sessionId}:${u.id}`)) return;
    warnedOther.add(`${sessionId}:${u.id}`);
    const name = ctx.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [owner.operator_id])?.display_name ?? "?";
    notify("sale_other_session", "warning", `${u.name} vend sur la caisse de ${name}`, "Les ventes sont enregistrées au nom du vendeur réel.");
  };
  const orderContext = (u: Operator, s: { id: string }, b: Body, channel: Channel) => (notifyOtherSeller(u, s.id), {
    sessionId: s.id,
    actorId: u.id,
    channel,
    serviceType: (["dine_in", "takeaway", "delivery", "drive"].includes(String(b.serviceType)) ? b.serviceType : "takeaway") as "dine_in" | "takeaway" | "delivery" | "drive",
    businessDay: businessDay(),
    ...(typeof b.customerId === "string" ? { customerId: b.customerId } : {}),
    ...(typeof b.pickupAt === "string" && b.pickupAt ? { pickupAt: b.pickupAt } : {}),
    ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim() } : {}),
    ...(() => {
      const d = discountFor(u, b, (b.cart ?? []) as CartLine[], channel);
      return d ? { discount: d } : {};
    })(),
  });

  // logo du ticket (modèle « brand ») : converti une fois par largeur de papier, puis gardé en mémoire
  const logoCache = new Map<string, Uint8Array | null>();
  let logoError: string | null = null;
  const logoFor = (width: number): Uint8Array | undefined => {
    const { logoSize, logoGap } = settings().printer;
    const uploaded = settings().establishment.logo ?? "";
    const ck = `${width}:${logoSize}:${logoGap}:${uploaded.length}:${uploaded.slice(-24)}`;
    if (!logoCache.has(ck)) {
      let l: Uint8Array | null = null;
      logoError = null;
      const dots = Math.max(64, Math.round((logoDots(width) * logoSize) / 100) & ~7);
      const sources: { name: string; load: () => Buffer }[] = [];
      // 1) le logo téléversé par le gérant (PNG), 2) logo noir et blanc dédié au ticket, 3) logo Dr. Food par défaut
      const m = /^data:image\/png;base64,(.+)$/.exec(uploaded);
      if (m) sources.push({ name: "logo de l'établissement", load: () => Buffer.from(m[1]!, "base64") });
      const dir = opts.webDir ? resolve(opts.webDir) : "";
      for (const f of ["logo-ticket.png", "logo.png"]) if (dir && existsSync(join(dir, f))) sources.push({ name: f, load: () => readFileSync(join(dir, f)) });
      for (const src of sources) {
        try {
          l = rasterLogo(src.load(), dots, logoGap);
          break;
        } catch (e) {
          logoError = `Logo « ${src.name} » inutilisable : ${errText(e)}`;
        }
      }
      if (!l && sources.length === 0) logoError = "Aucun fichier de logo trouvé : le ticket sera imprimé sans logo";
      if (l) logoError = null;
      logoCache.set(ck, l);
    }
    return logoCache.get(ck) ?? undefined;
  };
  const escOpts = () => {
    const p = settings().printer;
    const logo = p.style === "brand" ? logoFor(settings().receiptWidth) : undefined;
    return { codePage: p.codePage, drawerPin: p.drawerPin, style: p.style, ...(logo ? { logo } : {}) };
  };
  const printReceipt = async (orderId: string, opts: { duplicate?: boolean; openDrawer?: boolean }) => {
    const lines = receiptLines(orderId, opts.duplicate);
    try {
      await ctx.printer.print(escposReceipt(lines, { ...escOpts(), openDrawer: opts.openDrawer === true }));
      return true;
    } catch {
      return false; // une panne d'imprimante ne doit jamais annuler ni bloquer une vente
    }
  };

  const receiptData = (orderId: string, duplicate = false): ReceiptData => {
    const r = ctx.reports.receipt(orderId);
    if (!r) throw new HttpError(404, "NOT_FOUND", "Ticket introuvable");
    const s = settings();
    return { ...r, establishment: s.establishment, timeZone: s.timeZone, footer: s.receiptFooter, ...(duplicate ? { duplicate: true } : {}) };
  };
  const receiptLines = (orderId: string, duplicate = false) => renderReceipt(receiptData(orderId, duplicate), settings().receiptWidth);

  /** Bon de livraison (part avec le livreur) : client, articles, montant à encaisser. */
  const slipLines = (orderId: string, duplicate = false) => {
    const o = ctx.db.get<{ status: string; note: string | null; rname: string | null }>("SELECT o.status, o.note, r.name AS rname FROM sales_order o LEFT JOIN rider r ON r.id = o.rider_id WHERE o.id = ?", [orderId]);
    if (!o) throw new HttpError(404, "NOT_FOUND", "Commande introuvable");
    return renderDeliverySlip({ ...receiptData(orderId), rider: o.rname ?? "-", note: o.note, paid: o.status === "paid", ...(duplicate ? { duplicate: true } : {}) }, settings().receiptWidth);
  };
  const printSlip = async (orderId: string, duplicate = false) => {
    try {
      await ctx.printer.print(escposReceipt(slipLines(orderId, duplicate), escOpts()));
      return true;
    } catch {
      return false; // panne d'imprimante : le départ du livreur n'est jamais bloqué
    }
  };

  const customerFor = (b: Body): string | undefined => {
    const c = b.customer as { phone?: string; name?: string; address?: string; notes?: string } | undefined;
    if (!c?.phone) return typeof b.customerId === "string" ? b.customerId : undefined;
    return ctx.customers.upsert({ phone: c.phone, ...(c.name ? { name: c.name } : {}), ...(c.address ? { address: c.address } : {}), ...(c.notes ? { notes: c.notes } : {}) }, "system").id;
  };

  /** Une livraison exige le téléphone, le nom et l'adresse du client (aussi côté serveur). */
  const requireDeliveryCustomer = (b: Body) => {
    if (b.serviceType !== "delivery") return;
    const c = b.customer as { phone?: string; name?: string; address?: string } | undefined;
    if (!c?.phone?.trim() || !c.name?.trim() || !c.address?.trim()) throw new HttpError(422, "CUSTOMER_REQUIRED", "Livraison : téléphone, nom et adresse du client obligatoires");
  };

  // ───────────── commandes mises en attente (brouillons) ─────────────
  app.get("/api/held", async (req) => {
    guard(req, can.sell);
    return { held: ctx.db.all<{ id: string; label: string | null; total: number; created_at: string; payload: string }>("SELECT id, label, total, created_at, payload FROM held_cart ORDER BY created_at DESC").map((h) => ({ id: h.id, label: h.label, total: h.total, createdAt: h.created_at, payload: JSON.parse(h.payload) as unknown })) };
  });
  app.post("/api/held", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    if (!b.payload || typeof b.payload !== "object") throw new HttpError(400, "BAD_REQUEST", "Commande invalide");
    const id = ctx.newId();
    ctx.db.run("INSERT INTO held_cart (id, label, total, payload, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)", [id, typeof b.label === "string" ? b.label : null, int(b.total, "total"), JSON.stringify(b.payload), u.id, ctx.now().toISOString()]);
    return { id };
  });
  app.delete("/api/held/:id", async (req) => {
    guard(req, can.sell);
    ctx.db.run("DELETE FROM held_cart WHERE id = ?", [(req.params as { id: string }).id]);
    return { ok: true };
  });

  app.post("/api/orders/sell", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    requireDeliveryCustomer(b);
    const s = sessionOrFail();
    const channel: Channel = b.channel === "phone" ? "phone" : "counter";
    const customerId = customerFor(b);
    const ctxo = orderContext(u, s, { ...b, ...(customerId ? { customerId } : {}) }, channel);
    const res = ctx.pos.sell((b.cart ?? []) as CartLine[], ctxo, (b.payments ?? []) as PaymentInput[], {
      ...(typeof b.roundingAdjustment === "number" ? { roundingAdjustment: b.roundingAdjustment } : {}),
      approvedBy: approve(u, b),
    });
    const printed = await printReceipt(res.orderId, { openDrawer: res.openDrawer });
    return { ...res, printed, receipt: receiptLines(res.orderId) };
  });

  app.post("/api/orders/pending", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    requireDeliveryCustomer(b);
    const s = sessionOrFail();
    const customerId = customerFor(b);
    const res = ctx.pos.placePendingOrder((b.cart ?? []) as CartLine[], orderContext(u, s, { ...b, ...(customerId ? { customerId } : {}) }, "phone"));
    return res;
  });

  /** Suivi des commandes côté caisse : état en cuisine de chaque ticket (nouveau, en préparation, prêt, remis récemment). */
  app.get("/api/orders/tracking", async (req) => {
    guard(req, can.sell);
    const tickets = ctx.kitchen.board({ servedMinutes: 30 }).map((t) => ({
      orderId: t.orderId, number: t.number, callNumber: t.callNumber, status: t.status, serviceType: t.serviceType, channel: t.channel,
      createdAt: t.createdAt, startedAt: t.startedAt, readyAt: t.readyAt, customerName: t.customerName,
      lines: t.lines.filter((l) => l.parentId === null).map((l) => ({ name: l.name, qty: l.qty })),
    }));
    return { tickets, now: ctx.now().toISOString() };
  });
  app.get("/api/orders/pending", async (req) => {
    guard(req, can.sell);
    const rows = ctx.db.all<{ id: string; total: number; created_at: string; pickup_at: string | null; note: string | null; cname: string | null; cphone: string | null; caddr: string | null }>(
      `SELECT o.id, o.total, o.created_at, o.pickup_at, o.note, c.name AS cname, c.phone AS cphone, c.address AS caddr
       FROM sales_order o LEFT JOIN customer c ON c.id = o.customer_id WHERE o.status = 'pending_payment' ORDER BY o.created_at`,
    );
    return {
      orders: rows.map((r) => ({
        orderId: r.id,
        total: r.total,
        createdAt: r.created_at,
        pickupAt: r.pickup_at,
        note: r.note,
        customer: r.cphone ? { name: r.cname, phone: r.cphone, phoneDisplay: formatSnPhone(r.cphone), address: r.caddr } : null,
        lines: ctx.db.all("SELECT name, qty, kind, parent_line_id AS parentId FROM order_line WHERE order_id = ? ORDER BY rowid", [r.id]),
      })),
    };
  });

  app.post("/api/orders/:id/pay", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const s = sessionOrFail();
    const id = (req.params as { id: string }).id;
    const res = ctx.pos.payPendingOrder(id, { sessionId: s.id, actorId: u.id }, (b.payments ?? []) as PaymentInput[], {
      ...(typeof b.roundingAdjustment === "number" ? { roundingAdjustment: b.roundingAdjustment } : {}),
      approvedBy: approve(u, b),
    });
    const printed = await printReceipt(id, { openDrawer: res.openDrawer });
    return { ...res, printed, receipt: receiptLines(id) };
  });

  // ───────────── remboursements ─────────────
  type RefundInput = { reason: string; disposition: "restock" | "waste" | "none"; lines: { lineId: string; qty: number }[] };
  const refundInput = (b: Body): RefundInput => ({
    reason: str(b.reason, "motif"),
    disposition: b.disposition === "restock" ? "restock" : b.disposition === "waste" ? "waste" : "none",
    lines: Array.isArray(b.lines) ? (b.lines as { lineId?: unknown; qty?: unknown }[]).map((l) => ({ lineId: str(l.lineId, "ligne"), qty: int(l.qty, "quantité") })) : [],
  });
  const nameOf = (id: string) => ctx.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [id])?.display_name ?? id;
  const ROLLBACK = new Error("aperçu");
  /** Ce que rendrait le remboursement, sans rien enregistrer : montant et répartition sur les moyens de paiement de la vente. */
  const previewRefund = (orderId: string, input: RefundInput, actorId: string) => {
    const s = sessionOrFail();
    let out: { amount: number; partial: boolean; payments: { method: "cash" | "mobile_money"; provider: string | null; amount: number }[] } | null = null;
    try {
      ctx.db.transaction(() => {
        const r = ctx.cash.refundOrder(s.id, orderId, { reason: input.reason || "aperçu", disposition: "none", approvedBy: { userId: actorId, role: "manager" }, ...(input.lines.length ? { lines: input.lines } : {}) });
        out = { amount: r.amount, partial: r.partial, payments: r.payments };
        throw ROLLBACK;
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    return out!;
  };
  /**
   * Enregistre un remboursement : l'argent repart par les moyens de paiement de la vente (espèces du tiroir, Wave, Orange Money…),
   * au prorata de ce qui reste sur chacun. Partie synchrone (rien ne s'intercale entre la vérification et l'écriture) ; l'avoir s'imprime ensuite.
   */
  const recordRefund = (orderId: string, input: RefundInput, approver: { userId: string; role: Operator["role"] }, operator: string) => {
    const s = sessionOrFail();
    const r = ctx.pos.refund(orderId, { sessionId: s.id }, { reason: input.reason, disposition: input.disposition, approvedBy: approver as never, ...(input.lines.length ? { lines: input.lines } : {}) });
    const rec = ctx.reports.receipt(orderId)!;
    const lines = renderRefund(
      {
        establishment: settings().establishment,
        timeZone: settings().timeZone,
        ticketNumber: rec.ticketNumber,
        refundNumber: r.number,
        at: ctx.now().toISOString(),
        operator,
        approvedBy: nameOf(approver.userId),
        reason: input.reason,
        lines: rec.lines
          .filter((l) => !l.parentId && (!r.partial && !input.lines.length ? true : r.lines.some((x) => x.lineId === l.id)))
          .map((l) => {
            const x = r.lines.find((y) => y.lineId === l.id);
            return { name: l.name, qty: x?.qty ?? l.qty, lineTotal: x?.amount ?? l.lineTotal };
          }),
        payments: r.payments,
        total: r.amount,
      },
      settings().receiptWidth,
    );
    const cashPart = r.payments.some((p) => p.method === "cash");
    return { r, lines, cashPart };
  };
  const printRefund = async (lines: string[], cashPart: boolean) => {
    try {
      await ctx.printer.print(escposReceipt(lines, { ...escOpts(), openDrawer: cashPart }));
      return true;
    } catch {
      return false; // ticket réimprimable plus tard ; le remboursement est enregistré
    }
  };

  /** Remboursement d'un ticket payé : toujours validé par un manager, avec motif ; l'argent repart par les moyens d'origine. */
  app.post("/api/orders/:id/refund", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const id = (req.params as { id: string }).id;
    const input = refundInput(b);
    sessionOrFail();
    // plus de validation par le gérant : le caissier rembourse lui-même (sur les moyens de paiement de la vente) et en reste le signataire
    const approver = { userId: u.id, role: isManager(u) ? u.role : ("manager" as const) };
    if (ctx.db.get("SELECT 1 FROM refund_request WHERE order_id = ? AND status = 'pending'", [id])) throw new HttpError(409, "REFUND_PENDING", "Une demande de remboursement attend déjà la décision du gérant pour ce ticket");
    const { r, lines, cashPart } = recordRefund(id, input, approver, u.name);
    const printed = await printRefund(lines, cashPart);
    return { number: r.number, amount: r.amount, payments: r.payments, openDrawer: cashPart, printed, receipt: lines };
  });
  /** Montant et moyens de paiement du remboursement, avant de le demander ou de le faire. */
  app.post("/api/orders/:id/refund-preview", async (req) => {
    const u = guard(req, can.sell);
    return previewRefund((req.params as { id: string }).id, refundInput({ ...body(req), reason: "aperçu" }), u.id);
  });

  // Demandes de remboursement : le caissier demande, un manager valide (ici, ou depuis la PWA en ligne)
  const refundRequestList = () =>
    ctx.db
      .all<{ id: string; order_id: string; number: string; total: number; reason: string; disposition: string; lines: string | null; amount: number; payments: string; requested_by: string; requested_at: string }>(
        `SELECT r.id, r.order_id, o.number, o.total, r.reason, r.disposition, r.lines, r.amount, r.payments, r.requested_by, r.requested_at
         FROM refund_request r JOIN sales_order o ON o.id = r.order_id WHERE r.status = 'pending' ORDER BY r.requested_at`,
      )
      .map((r) => {
        const sel = r.lines ? (JSON.parse(r.lines) as { lineId: string; qty: number }[]) : [];
        const names = new Map(ctx.db.all<{ id: string; name: string; qty: number }>("SELECT id, name, qty FROM order_line WHERE order_id = ? AND parent_line_id IS NULL ORDER BY rowid", [r.order_id]).map((l) => [l.id, l]));
        return {
          id: r.id,
          orderId: r.order_id,
          ticketNumber: r.number,
          ticketTotal: r.total,
          reason: r.reason,
          disposition: r.disposition,
          amount: r.amount,
          payments: JSON.parse(r.payments) as { method: string; provider: string | null; amount: number }[],
          lines: sel.length ? sel.map((l) => ({ name: names.get(l.lineId)?.name ?? "?", qty: l.qty })) : [...names.values()].map((l) => ({ name: l.name, qty: l.qty })),
          partial: sel.length > 0 && r.amount < r.total,
          requestedBy: nameOf(r.requested_by),
          at: r.requested_at,
        };
      });
  app.post("/api/orders/:id/refund-request", async (req) => {
    const u = guard(req, can.sell);
    const id = (req.params as { id: string }).id;
    const input = refundInput(body(req));
    if (ctx.db.get("SELECT 1 FROM refund_request WHERE order_id = ? AND status = 'pending'", [id])) throw new HttpError(409, "REFUND_PENDING", "Une demande de remboursement attend déjà la décision du gérant pour ce ticket");
    const p = previewRefund(id, input, u.id); // refuse dès maintenant un ticket non payé, déjà remboursé, une quantité invalide…
    const rid = ctx.newId();
    ctx.db.run("INSERT INTO refund_request (id, order_id, reason, disposition, lines, amount, payments, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [rid, id, input.reason, input.disposition, input.lines.length ? JSON.stringify(input.lines) : null, p.amount, JSON.stringify(p.payments), u.id, ctx.now().toISOString()]);
    const t = ctx.db.get<{ number: string }>("SELECT number FROM sales_order WHERE id = ?", [id])!;
    notify("refund_request", "warning", `Remboursement à valider : ${money(p.amount)}`, `Ticket ${t.number} · ${input.reason} · demandé par ${u.name}`);
    return { id: rid, amount: p.amount, payments: p.payments };
  });
  app.get("/api/refund-requests", async (req) => {
    guard(req, (x) => can.sell(x) || can.manage(x));
    return { requests: refundRequestList() };
  });
  /**
   * Décision du manager sur une demande. Validée : le remboursement est enregistré et l'avoir imprimé au poste (tiroir ouvert s'il y a des espèces à rendre).
   * Refusée : motif obligatoire, rien ne bouge.
   */
  const reviewRefund = async (id: string, decision: "approved" | "refused", approver: { userId: string; role: Operator["role"] }, by: string, note?: string) => {
    const rq = ctx.db.get<{ order_id: string; reason: string; disposition: RefundInput["disposition"]; lines: string | null; requested_by: string }>("SELECT order_id, reason, disposition, lines, requested_by FROM refund_request WHERE id = ? AND status = 'pending'", [id]);
    if (!rq) throw new HttpError(404, "NOT_FOUND", "Demande déjà traitée ou introuvable");
    const t = ctx.db.get<{ number: string }>("SELECT number FROM sales_order WHERE id = ?", [rq.order_id])!;
    const at = ctx.now().toISOString();
    if (decision === "refused") {
      const why = (note ?? "").trim();
      if (!why) throw new HttpError(400, "REASON_REQUIRED", "Motif du refus obligatoire");
      ctx.db.run("UPDATE refund_request SET status = 'refused', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?", [approver.userId, at, why, id]);
      notify("refund_refused", "info", `Remboursement refusé : ticket ${t.number}`, `Par ${by} · ${why}`);
      return { status: "refused" as const };
    }
    const done = ctx.db.transaction(() => {
      const x = recordRefund(rq.order_id, { reason: rq.reason, disposition: rq.disposition, lines: rq.lines ? JSON.parse(rq.lines) : [] }, approver, nameOf(rq.requested_by));
      ctx.db.run("UPDATE refund_request SET status = 'approved', decided_by = ?, decided_at = ?, refund_id = (SELECT id FROM refund WHERE number = ?) WHERE id = ?", [approver.userId, at, x.r.number, id]);
      return x;
    });
    const cash = done.r.payments.filter((p) => p.method === "cash").reduce((n, p) => n + p.amount, 0);
    const mobile = done.r.payments.filter((p) => p.method !== "cash").map((p) => `${money(p.amount)} par ${p.provider === "wave" ? "Wave" : p.provider === "orange_money" ? "Orange Money" : "mobile money"}`);
    notify("refund_approved", "info", `Remboursement validé : ticket ${t.number}`, [`Par ${by}`, cash ? `${money(cash)} à rendre en espèces` : "", ...mobile.map((m) => `${m} à renvoyer`)].filter(Boolean).join(" · "));
    const printed = mode !== "pwa" ? await printRefund(done.lines, done.cashPart) : false; // l'avoir sort sur l'imprimante du poste
    return { status: "approved" as const, number: done.r.number, amount: done.r.amount, payments: done.r.payments, printed, receipt: done.lines };
  };
  app.post("/api/refund-requests/:id/review", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    const decision = b.decision === "approved" ? "approved" : b.decision === "refused" ? "refused" : null;
    if (!decision) throw new HttpError(400, "BAD_REQUEST", "Décision : approved ou refused");
    return reviewRefund((req.params as { id: string }).id, decision, { userId: u.id, role: u.role }, u.name, typeof b.reason === "string" ? b.reason : undefined);
  });
  /** Le caissier retire sa demande (erreur de saisie, client parti…). */
  app.post("/api/refund-requests/:id/cancel", async (req) => {
    const u = guard(req, can.sell);
    const n = ctx.db.run("UPDATE refund_request SET status = 'refused', decided_by = ?, decided_at = ?, decision_note = 'Demande retirée' WHERE id = ? AND status = 'pending'", [u.id, ctx.now().toISOString(), (req.params as { id: string }).id]).changes;
    if (!n) throw new HttpError(404, "NOT_FOUND", "Demande déjà traitée ou introuvable");
    return { ok: true };
  });
  // décision prise à distance (PWA en ligne), reçue par la synchronisation
  ctx.refundReview = async (id, decision, approver, by, note) => {
    try {
      await reviewRefund(id, decision, approver, by, note);
    } catch (e) {
      throw new Error(e instanceof HttpError ? e.message : errText(e).replace(/^[A-Z_]+: /, ""));
    }
  };
  app.addHook("onClose", async () => {
    delete ctx.refundReview;
  });

  app.post("/api/orders/:id/cancel", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const s = sessionOrFail();
    ctx.pos.cancelPendingOrder((req.params as { id: string }).id, { sessionId: s.id }, str(b.reason, "reason"), approve(u, b), b.disposition === "waste" ? "waste" : "restock");
    return { ok: true };
  });

  // ───────────── imprimante du poste ─────────────
  app.get("/api/printer", async (req) => {
    guard(req, can.sell);
    let printers: WindowsPrinterInfo[] = [];
    let listError: string | null = null;
    try {
      printers = await (opts.listPrinters ?? listWindowsPrinters)();
    } catch (e) {
      listError = errText(e);
    }
    return { current: settings().printer.name, codePage: settings().printer.codePage, drawerPin: settings().printer.drawerPin, style: settings().printer.style, logoError: (settings().printer.style === "brand" ? (logoFor(settings().receiptWidth), logoError) : null), description: ctx.printer.describe(), printers, listError, supported: process.platform === "win32" || Boolean(opts.listPrinters) };
  });
  app.put("/api/printer", async (req) => {
    const u = guard(req, can.sell);
    const b = body(req);
    const approver = approve(u, b);
    if (typeof b.name !== "string") throw new HttpError(400, "BAD_REQUEST", "Nom d'imprimante manquant");
    const cur = settings().printer;
    ctx.settings.update({ printer: { name: b.name, codePage: (b.codePage ?? cur.codePage) as typeof cur.codePage, drawerPin: (b.drawerPin ?? cur.drawerPin) as typeof cur.drawerPin, style: (b.style ?? cur.style) as typeof cur.style, logoGap: cur.logoGap, logoSize: cur.logoSize } }, approver.userId);
    return { current: settings().printer.name };
  });
  const sampleLines = () =>
    renderReceipt(
      {
        establishment: settings().establishment,
        ticketNumber: "C1-000042",
        callNumber: 7,
        at: new Date().toISOString(),
        timeZone: settings().timeZone,
        operator: "Exemple",
        channel: "counter",
        serviceType: "takeaway",
        lines: [
          { id: "a", kind: "item", name: "Hamburger", qty: 2, unitPrice: 1700, lineTotal: 3400, vatRateBp: 1800, vatAmount: 519 },
          { id: "b", kind: "item", name: "Jus de bissap", qty: 1, unitPrice: 800, lineTotal: 800, vatRateBp: 1800, vatAmount: 122 },
        ],
        total: 4200,
        vatApplied: false,
        payments: [{ method: "cash", amount: 4200, tendered: 5000, change: 800 }],
        footer: settings().receiptFooter,
      },
      settings().receiptWidth,
    );
  app.get("/api/printer/sample", async (req) => {
    guard(req, can.sell);
    return { lines: sampleLines(), logo: settings().establishment.logo ?? "" };
  });
  app.post("/api/printer/test", async (req) => {
    guard(req, can.sell);
    const drawer = body(req).drawer === true;
    try {
      // le drawerPin du test = celui enregistré : on enregistre d'abord, puis on essaie
      await ctx.printer.print(escposReceipt(sampleLines(), { ...escOpts(), openDrawer: drawer }));
      return { ok: true, error: null };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  });

  // ───────────── livraisons : livreurs, départ, retour et argent ─────────────
  const payBody = (u: Operator, b: Body) => ({
    payments: (b.payments ?? []) as PaymentInput[],
    extra: {
      ...(typeof b.roundingAdjustment === "number" ? { roundingAdjustment: b.roundingAdjustment } : {}),
      approvedBy: approve(u, b),
    },
  });
  const isPending = (id: string) => ctx.db.get<{ status: string }>("SELECT status FROM sales_order WHERE id = ?", [id])?.status === "pending_payment";

  app.get("/api/deliveries", async (req) => {
    guard(req, can.sell);
    const since = new Date(ctx.now().getTime() - 12 * 3600_000).toISOString();
    return {
      orders: ctx.deliveries.board({ deliveredSince: since }).map((o) => ({ ...o, customerPhoneDisplay: o.customerPhone ? formatSnPhone(o.customerPhone) : null })),
      riders: ctx.deliveries.riders(),
      outstanding: ctx.deliveries.cashOutstanding(),
    };
  });
  app.post("/api/riders", async (req) => {
    guard(req, can.sell);
    const b = body(req);
    return { rider: ctx.deliveries.addRider(str(b.name, "name"), typeof b.phone === "string" ? b.phone : undefined) };
  });
  /** Départ du livreur. Avec `payments` : le client (ou le livreur) paie avant le départ ; sans : l'argent revient au retour. */
  app.post("/api/deliveries/:id/dispatch", async (req) => {
    const u = guard(req, can.sell);
    const id = (req.params as { id: string }).id;
    const b = body(req);
    let sale: ReturnType<typeof ctx.pos.payPendingOrder> | null = null;
    ctx.db.transaction(() => {
      if (Array.isArray(b.payments) && b.payments.length && isPending(id)) {
        const s = sessionOrFail();
        const { payments, extra } = payBody(u, b);
        sale = ctx.pos.payPendingOrder(id, { sessionId: s.id, actorId: u.id }, payments, extra);
      }
      ctx.deliveries.dispatch(id, str(b.riderId, "riderId"));
    });
    const paid = sale as ReturnType<typeof ctx.pos.payPendingOrder> | null;
    const printed = paid ? await printReceipt(id, { openDrawer: paid.openDrawer }) : false;
    // un seul ticket part avec le livreur : payé avant le départ, c'est le ticket de caisse ci-dessus ; sinon le ticket de
    // livraison (client, adresse, montant à payer) qu'il remet au client une fois l'argent encaissé
    const slipPrinted = paid ? printed : isPending(id) ? await printSlip(id) : false;
    return { paid: Boolean(paid), changeDue: paid?.changeDue ?? 0, printed, receipt: paid ? receiptLines(id) : null, slip: paid ? null : slipLines(id), slipPrinted };
  });
  /** Réimpression du ticket de livraison (perdu, imprimante en panne au départ…). */
  app.post("/api/deliveries/:id/slip", async (req) => {
    guard(req, can.sell);
    const id = (req.params as { id: string }).id;
    const lines = slipLines(id, true);
    return { slip: lines, printed: await printSlip(id, true) };
  });
  /** Retour du livreur : encaisse l'argent rapporté si la commande n'était pas payée, puis marque livrée. */
  app.post("/api/deliveries/:id/settle", async (req) => {
    const u = guard(req, can.sell);
    const id = (req.params as { id: string }).id;
    const b = body(req);
    let sale: ReturnType<typeof ctx.pos.payPendingOrder> | null = null;
    ctx.db.transaction(() => {
      if (isPending(id)) {
        const s = sessionOrFail();
        const { payments, extra } = payBody(u, b);
        sale = ctx.pos.payPendingOrder(id, { sessionId: s.id, actorId: u.id }, payments, extra);
      }
      ctx.deliveries.complete(id);
    });
    const paid = sale as ReturnType<typeof ctx.pos.payPendingOrder> | null;
    // pas de second ticket : le client a déjà reçu le ticket de livraison des mains du livreur ; seul le tiroir s'ouvre pour l'argent rapporté
    const printed = false;
    if (paid?.openDrawer) {
      try {
        await ctx.printer.print(drawerPulse(settings().printer.drawerPin));
      } catch {
        /* tiroir injoignable : sans effet sur l'encaissement */
      }
    }
    return { paid: Boolean(paid), changeDue: paid?.changeDue ?? 0, printed, receipt: paid ? receiptLines(id) : null };
  });
  app.post("/api/deliveries/:id/recall", async (req) => {
    guard(req, can.sell);
    ctx.deliveries.recall((req.params as { id: string }).id);
    return { ok: true };
  });

  // ───────────── clients ─────────────
  app.get("/api/customers", async (req) => {
    guard(req, can.sell);
    const q = String((req.query as { q?: string }).q ?? "");
    return { customers: ctx.customers.search(q).map((c) => ({ ...c, phoneDisplay: formatSnPhone(c.phone) })) };
  });
  app.get("/api/customers/lookup", async (req) => {
    guard(req, can.sell);
    const c = ctx.customers.findByPhone(String((req.query as { phone?: string }).phone ?? ""));
    if (!c) return { customer: null };
    return { customer: { ...c, phoneDisplay: formatSnPhone(c.phone), history: ctx.customers.history(c.id), cancelled: ctx.customers.cancelledCount(c.id) } };
  });

  // ───────────── tickets ─────────────
  app.get("/api/tickets", async (req) => {
    guard(req, can.sell);
    const day = String((req.query as { day?: string }).day ?? businessDay());
    return { day, tickets: ctx.reports.tickets(day) };
  });
  app.get("/api/tickets/:id", async (req) => {
    guard(req, can.sell);
    const id = (req.params as { id: string }).id;
    return { lines: receiptLines(id, true) };
  });
  app.post("/api/tickets/:id/print", async (req) => {
    guard(req, can.sell);
    return { printed: await printReceipt((req.params as { id: string }).id, { duplicate: true }) };
  });

  // ───────────── cuisine ─────────────
  app.get("/api/kitchen", async (req) => {
    guard(req, can.kitchen);
    return { tickets: ctx.kitchen.board(), now: ctx.now().toISOString() };
  });
  app.post("/api/kitchen/:id/bump", async (req) => {
    guard(req, can.kitchen);
    return { status: ctx.kitchen.bump((req.params as { id: string }).id) };
  });
  // ruptures : la cuisine déclare un produit ou un ingrédient épuisé ; la caisse ne le vend plus jusqu'à la réactivation
  app.get("/api/kitchen/outages", async (req) => {
    guard(req, can.kitchen);
    const cat = ctx.catalog.load();
    return {
      outages: outageList(),
      items: cat.items.filter((i) => i.status !== "archived" && i.status !== "hidden" && i.type !== "supplement").map((i) => ({ id: i.id, name: i.name, category: cat.categories.find((c) => c.id === i.categoryId)?.name ?? "" })).sort((a, b) => a.name.localeCompare(b.name, "fr")),
      stock: ctx.stock.listItems().map((i) => ({ id: i.id, name: i.name, kind: i.kind })),
    };
  });
  app.post("/api/kitchen/outages", async (req) => {
    const u = guard(req, can.kitchen);
    const b = body(req);
    const kind = b.kind === "stock" ? "stock" : b.kind === "item" ? "item" : null;
    if (!kind) throw new HttpError(400, "BAD_REQUEST", "Produit ou ingrédient ?");
    const targetId = str(b.targetId, "targetId");
    const known = kind === "item" ? ctx.catalog.load().items.some((i) => i.id === targetId) : ctx.stock.listItems().some((i) => i.id === targetId);
    if (!known) throw new HttpError(404, "NOT_FOUND", "Inconnu");
    const id = ctx.kitchen.reportOutage(kind, targetId, typeof b.note === "string" ? b.note : null, u.id);
    const label = outageList().find((o) => o.id === id)?.name ?? targetId;
    notify("outage", "alert", kind === "stock" ? `Rupture d'ingrédient : ${label}` : `Rupture de produit : ${label}`, `Signalée par ${u.name}${typeof b.note === "string" && b.note.trim() ? ` · ${b.note.trim()}` : ""}. La caisse ne vend plus les produits concernés.`);
    return { id, outages: outageList() };
  });
  app.post("/api/kitchen/outages/:id/clear", async (req) => {
    const u = guard(req, can.kitchen);
    const oid = (req.params as { id: string }).id;
    const was = outageList().find((o) => o.id === oid);
    if (!ctx.kitchen.clearOutage(oid, u.id)) throw new HttpError(404, "NOT_FOUND", "Rupture déjà levée ou inconnue");
    if (was) notify("outage_end", "info", `Disponible de nouveau : ${was.name}`, `Réactivé par ${u.name}`);
    return { outages: outageList() };
  });
  // ingrédients : DLC, sorties de la cuisine (jamais un lot périmé), jeter le périmé
  app.get("/api/kitchen/ingredients", async (req) => {
    guard(req, can.kitchen);
    checkExpiry();
    const rows = ctx.stock.expiryReport();
    const kinds = new Map(ctx.stock.listItems().map((i) => [i.id, i.kind]));
    return { today: ctx.stock.today(), items: rows.map((r) => ({ id: r.itemId, kind: kinds.get(r.itemId) ?? "ingredient", name: r.name, unit: r.unit, usable: r.usable, expired: r.expired, nextDlc: r.nextDlc, daysLeft: r.daysLeft, status: r.status, lots: r.lots.map((l) => ({ lot: l.lot, dlc: l.dlc, remaining: l.remaining, expired: l.expired })) })) };
  });
  app.post("/api/kitchen/ingredients/:id/take", async (req) => {
    const u = guard(req, can.kitchen);
    const id = (req.params as { id: string }).id;
    const b = body(req);
    if (!ctx.stock.listItems().some((i) => i.id === id)) throw new HttpError(404, "NOT_FOUND", "Ingrédient inconnu");
    try {
      const r = ctx.stock.kitchenTake({ itemId: id, qty: int(b.qty, "qty", 1), actorId: u.id, ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim() } : {}) });
      return { ...r, items: ctx.stock.expiryReport().filter((x) => x.itemId === id).map((x) => ({ id: x.itemId, usable: x.usable, expired: x.expired })) };
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("EXPIRED: ")) {
        notify("expiry", "alert", `Tentative de sortie d'un périmé : ${ctx.stock.itemName(id)}`, `${u.name} a demandé une quantité qui obligerait à utiliser du périmé. Refusé.`);
        throw new HttpError(409, "ITEM_EXPIRED", e.message.slice(9));
      }
      throw e;
    }
  });
  app.post("/api/kitchen/ingredients/:id/discard", async (req) => {
    const u = guard(req, can.kitchen);
    const id = (req.params as { id: string }).id;
    if (!ctx.stock.listItems().some((i) => i.id === id)) throw new HttpError(404, "NOT_FOUND", "Ingrédient inconnu");
    const n = ctx.stock.discardExpired(id, u.id);
    if (n > 0) notify("expiry_discard", "info", `Périmé jeté : ${ctx.stock.itemName(id)}`, `${n} jeté(s) par ${u.name}.`);
    return { discarded: n };
  });
  app.post("/api/kitchen/:id/status", async (req) => {
    guard(req, can.kitchen);
    ctx.kitchen.setStatus((req.params as { id: string }).id, str(body(req).status, "status") as KitchenStatus);
    return { ok: true };
  });

  // ───────────── gestion (manager) ─────────────
  app.get("/api/manager/summary", async (req) => {
    guard(req, can.manage);
    const q = req.query as { day?: string; range?: string };
    const day = String(q.day ?? businessDay());
    const span = q.range === "week" ? 7 : q.range === "month" ? 30 : 1;
    const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const cover = (end: string) => Array.from({ length: span }, (_, i) => shift(end, i - span + 1));
    const days = cover(day);
    const previous = ctx.reports.rangeSummary(cover(shift(day, -span)));
    const summary = span === 1 ? ctx.reports.daySummary(day) : ctx.reports.rangeSummary(days);
    const low = ctx.stock.belowMinimum();
    return { day, days: ctx.reports.days(), range: span === 1 ? "day" : q.range, summary, previous: { net: previous.net, tickets: previous.tickets, average: previous.average }, ...ctx.reports.stockUsage(days), lowStock: low, stockLevels: { out: low.filter((l) => l.qty <= 0).length, below: low.filter((l) => l.qty > 0).length } };
  });
  // ───────────── assistant de premier lancement : tant qu'aucun établissement n'existe ─────────────
  const setupOrFail = () => {
    if (!opts.setup || mode === "pwa" || mode === "kitchen") throw new HttpError(404, "NO_SETUP", "Installation indisponible ici");
    if (isSeeded(ctx)) throw new HttpError(409, "ALREADY_SETUP", "Cette caisse est déjà installée");
  };
  // Connexion préalable : un nouveau poste s'appaire d'abord au serveur, qui lui donne sa configuration (et sa sauvegarde s'il y en a une).
  let contact: ServerContact | null = null;
  const needsConnection = () => opts.setup?.requireConnection === true;
  const contactView = () => (contact ? { connected: true, hasBackup: contact.hasBackup, config: contact.config ? { establishment: contact.config.establishment ?? null } : null, serverManager: hasServerManager(contact.directory.users), staff: contact.directory.users.filter((u) => u.active).length, team: contact.directory.users.filter((u) => u.active).map((u) => ({ name: u.name, role: u.role, desktop: u.access.includes("desktop") })) } : { connected: false, hasBackup: false, config: null, serverManager: false, staff: 0, team: [] });
  app.get("/api/setup", async () => ({ needed: Boolean(opts.setup) && mode !== "pwa" && mode !== "kitchen" && !isSeeded(ctx), canRestore: Boolean(opts.setup?.restore), ...(needsConnection() ? { requireConnection: true, ...contactView() } : {}) }));
  app.post("/api/setup/connect", async (req) => {
    setupOrFail();
    const b = body(req);
    try {
      contact = await connectToServer(str(b.url, "url"), str(b.code, "code"), fetch);
    } catch (err) {
      throw new HttpError(400, "CONNECT_FAILED", err instanceof Error ? err.message : "Connexion impossible");
    }
    return contactView();
  });
  app.post("/api/setup/refresh", async () => {
    setupOrFail();
    if (!contact) throw new HttpError(409, "NOT_CONNECTED", "Connectez d'abord cette caisse au serveur");
    try {
      contact = await fetchServerContact(contact.link, fetch);
    } catch (err) {
      throw new HttpError(400, "CONNECT_FAILED", err instanceof Error ? err.message : "Le serveur ne répond pas");
    }
    return contactView();
  });
  app.post("/api/setup/new", async (req) => {
    setupOrFail();
    if (needsConnection() && !contact) throw new HttpError(409, "NOT_CONNECTED", "Connectez d'abord cette caisse au serveur");
    const b = body(req);
    const e = (b.establishment ?? {}) as Record<string, unknown>;
    // les comptes viennent du serveur (créés par le gérant en ligne). Un gérant n'est demandé ici que si le serveur n'a aucun compte ;
    // s'il a des comptes mais pas de manager, on peut en ajouter un facultativement.
    const serverStaff = contact !== null && contact.directory.users.some((u) => u.active);
    const m = (b.manager ?? {}) as Record<string, unknown>;
    const wantsManager = typeof m.name === "string" && m.name.trim() !== "";
    const central = serverStaff && !wantsManager;
    try {
      seedNew(ctx, { establishment: { name: str(e.name, "name"), ...(typeof e.address === "string" ? { address: e.address } : {}), ...(typeof e.phone === "string" ? { phone: e.phone } : {}) }, manager: central ? null : { name: str(m.name, "name"), pin: str(m.pin, "pin") }, withMenu: b.withMenu !== false });
    } catch (err) {
      throw new HttpError(400, "BAD_REQUEST", err instanceof Error ? err.message : "Données invalides");
    }
    if (contact) {
      // comptes du personnel et configuration reçus du serveur ; le nom de l'imprimante reste propre à ce PC
      applyDirectory(ctx, contact.directory, { force: true });
      saveCloudLink(ctx, contact.link);
      contact = null;
      opts.cloud?.beginFirstSync(); // le premier chargement se fait pendant que l'assistant affiche la progression
      return { ok: true, syncing: Boolean(opts.cloud) };
    }
    return { ok: true, syncing: false };
  });
  // progression du premier chargement (aucune donnée sensible : étape, pourcentage, erreur éventuelle)
  app.get("/api/setup/sync", async () => (opts.cloud ? opts.cloud.firstSyncState() : { phase: "idle", percent: 0, label: "", error: null }));
  app.post("/api/setup/sync/retry", async () => {
    opts.cloud?.beginFirstSync();
    return opts.cloud ? opts.cloud.firstSyncState() : { phase: "idle", percent: 0, label: "", error: null };
  });
  app.post("/api/setup/demo", async () => {
    setupOrFail();
    if (needsConnection()) throw new HttpError(409, "NOT_CONNECTED", "Données de démonstration indisponibles : connectez d'abord cette caisse au serveur");
    seedDemo(ctx);
    return { ok: true };
  });
  /**
   * Remise à zéro de la caisse avant la production (administrateur) : ventes, sessions, stock, achats, clients, équipe… repartent de zéro.
   * L'ancienne base est gardée à côté ; la caisse redémarre sur l'assistant d'installation (appairage, puis menu et équipe repris du serveur).
   */
  app.post("/api/admin/reset-local", async (req) => {
    const u = guard(req, (x) => x.role === "admin");
    if (!opts.setup?.reset) throw new HttpError(404, "NO_RESET", "Remise à zéro indisponible ici (seulement sur le poste caisse)");
    if (String(body(req).confirm ?? "").trim() !== "REMISE A ZERO") throw new HttpError(400, "CONFIRM_REQUIRED", "Tapez « REMISE A ZERO » pour confirmer");
    console.log(`Remise à zéro demandée par ${u.name}.`);
    const reset = opts.setup.reset;
    setTimeout(() => void reset().catch((e) => console.error("Remise à zéro échouée :", e)), 300);
    return { ok: true };
  });
  app.post("/api/setup/restore", async (req) => {
    setupOrFail();
    if (!opts.setup?.restore) throw new HttpError(404, "NO_SETUP", "Restauration indisponible");
    const b = body(req);
    let fetched: FetchedBackup;
    try {
      if (contact) fetched = await downloadBackup(contact.link, fetch, typeof b.key === "string" ? b.key : undefined);
      else if (needsConnection()) throw new HttpError(409, "NOT_CONNECTED", "Connectez d'abord cette caisse au serveur");
      else fetched = await fetchCloudBackup(str(b.url, "url"), str(b.code, "code"), fetch, typeof b.key === "string" ? b.key : undefined);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof Error && ((err as { code?: string }).code === "KEY_REQUIRED" || err.name === "Error" && err.message === "Clé de récupération incorrecte")) throw new HttpError(400, (err as { code?: string }).code === "KEY_REQUIRED" ? "KEY_REQUIRED" : "WRONG_KEY", err.message);
      throw new HttpError(400, "RESTORE_FAILED", err instanceof Error ? err.message : "Restauration impossible");
    }
    // la réponse part d'abord ; la base est ensuite remplacée et le serveur local redémarre (quelques secondes)
    const restore = opts.setup.restore;
    setTimeout(() => void restore(fetched).catch((e) => console.error("Restauration échouée :", e)), 300);
    contact = null;
    return { ok: true, restoredFrom: fetched.name };
  });

  // ───────────── sauvegarde et synchronisation en ligne ─────────────
  const cloudOrFail = () => opts.cloud ?? (() => { throw new HttpError(404, "NO_CLOUD", "Sauvegarde en ligne indisponible"); })();
  app.get("/api/cloud/status", async (req) => {
    guard(req, can.manage);
    return opts.cloud ? opts.cloud.status() : { linked: false, remote: { active: false, lastPublishAt: null, lastError: null, keys: 0 }, baseUrl: null, sync: null, lastSyncAt: null, lastBackup: null, localBackups: [], backupDir: "" };
  });
  app.post("/api/cloud/pair", async (req) => {
    guard(req, can.manage);
    const b = body(req);
    try {
      await cloudOrFail().pair(str(b.url, "url"), str(b.code, "code"));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, "PAIRING_FAILED", e instanceof Error ? e.message.replace(/^DEVICE_AUTH: /, "") : "Appairage impossible");
    }
    void opts.cloud!.syncNow().catch(() => undefined);
    // copies en ligne chiffrées par défaut : la clé de récupération est montrée une fois ici (et reste consultable par le gérant)
    return { ok: true, recoveryKey: opts.cloud!.enableEncryption() };
  });
  app.post("/api/cloud/sync", async (req) => {
    guard(req, can.manage);
    return { result: await cloudOrFail().syncNow(), status: opts.cloud!.status() };
  });
  app.post("/api/cloud/backup", async (req) => {
    guard(req, can.manage);
    return { backup: await cloudOrFail().backup() };
  });
  /** Active le chiffrement des copies en ligne et renvoie la clé de récupération (à noter : sans elle, la copie en ligne est illisible). */
  app.post("/api/cloud/encrypt", async (req) => {
    guard(req, can.manage);
    return { key: cloudOrFail().enableEncryption() };
  });
  app.get("/api/cloud/recovery-key", async (req) => {
    guard(req, can.manage);
    return { key: cloudOrFail().recoveryKey() };
  });
  app.post("/api/cloud/unlink", async (req) => {
    guard(req, can.manage);
    cloudOrFail().unlink();
    return { ok: true };
  });

  // ───────────── suivi du gérant : caisse en direct, sessions, tickets, mouvements, achats ─────────────
  const userName = (id: string | null | undefined) => (id ? (ctx.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [id])?.display_name ?? null) : null);
  const kitchenCounts = () => {
    const c = { new: 0, preparing: 0, ready: 0 };
    for (const t of ctx.kitchen.board()) if (t.status === "new" || t.status === "preparing" || t.status === "ready") c[t.status]++;
    return c;
  };
  const sessionMovements = (sessionId: string) =>
    ctx.db
      .all<{ id: string; kind: string; amount: number; reason: string; at: string; approver: string | null }>(
        "SELECT m.id, m.kind, m.amount, m.reason, m.at, u.display_name AS approver FROM cash_movement m LEFT JOIN app_user u ON u.id = m.approved_by WHERE m.session_id = ? ORDER BY m.at DESC, m.rowid DESC",
        [sessionId],
      )
      .map((m) => {
        const r = m.kind === "out" ? ctx.cash.movementReview(m.id) : null;
        // approvedBy : qui a enregistré ; status : une entrée n'a rien à valider, une sortie est en attente, validée ou rejetée
        return { id: m.id, kind: m.kind, amount: m.amount, reason: m.reason, at: m.at, approvedBy: m.approver, status: m.kind === "in" ? "none" : (r?.decision ?? "pending"), reviewedBy: r?.by ?? null, rejectReason: r?.decision === "rejected" ? r.reason : null };
      });

  /** Caisse en direct : session ouverte, chiffres, derniers tickets, mouvements, cuisine. Le gérant la lit toutes les quelques secondes. */
  app.get("/api/manager/notifications", async (req) => {
    const u = guard(req, can.manage);
    // « raw » : toutes les notifications, pour l'instantané publié en ligne (chaque personne y applique ses propres suppressions)
    if ((req.query as { raw?: string }).raw === "1") return { notifications: ctx.notices.list(100) };
    return { notifications: ctx.notices.listFor(u.id, 100) };
  });
  app.post("/api/manager/notifications/clear", async (req) => {
    const u = guard(req, can.manage);
    ctx.notices.clearFor(u.id);
    return { ok: true };
  });
  app.post("/api/manager/notifications/:id/dismiss", async (req) => {
    const u = guard(req, can.manage);
    ctx.notices.dismissFor(u.id, (req.params as { id: string }).id);
    return { ok: true };
  });
  /** Journal d'activité : l'audit de la caisse (chaîné, jamais effaçable), du plus récent au plus ancien. */
  app.get("/api/manager/audit", async (req) => {
    guard(req, can.manage);
    const limit = Math.min(Number((req.query as { limit?: string }).limit ?? 300) || 300, 1000);
    const rows = ctx.db.all<{ id: string; at: string; actor_id: string | null; name: string | null; action: string; entity: string; entity_id: string; payload: string }>(
      "SELECT a.id, a.at, a.actor_id, u.display_name AS name, a.action, a.entity, a.entity_id, a.payload FROM audit_log a LEFT JOIN app_user u ON u.id = a.actor_id ORDER BY a.seq DESC LIMIT ?",
      [limit],
    );
    return { entries: rows.map((r) => ({ id: r.id, at: r.at, actor: r.name ?? r.actor_id ?? "Système", action: r.action, entity: r.entity, entityId: r.entity_id, detail: r.payload, source: "caisse" })) };
  });
  app.get("/api/manager/live", async (req) => {
    guard(req, can.manage);
    const open = openSession();
    const base = { now: ctx.now().toISOString(), businessDay: businessDay(), pendingClosures: ctx.cash.pendingClosures().length, kitchen: kitchenCounts() };
    if (!open) {
      const last = ctx.db.get<{ id: string; closed_at: string; name: string }>("SELECT s.id, s.closed_at, u.display_name AS name FROM cash_session s JOIN app_user u ON u.id = s.operator_id WHERE s.status = 'closed' ORDER BY s.closed_at DESC LIMIT 1");
      return { ...base, open: false as const, lastClosing: last ? { sessionId: last.id, closedAt: last.closed_at, operator: last.name } : null };
    }
    return {
      ...base,
      open: true as const,
      sessionId: open.id,
      ...summaryFor(open.id),
      tickets: ticketCards("o.session_id = ?", [open.id], 12),
      movements: sessionMovements(open.id).slice(0, 8),
    };
  });

  /** Historique des sessions de caisse, de la plus récente à la plus ancienne. */
  app.get("/api/manager/sessions", async (req) => {
    guard(req, can.manage);
    const q = req.query as { limit?: string; offset?: string };
    const limit = Math.min(Number(q.limit ?? 30) || 30, 100);
    const offset = Math.max(Number(q.offset ?? 0) || 0, 0);
    const total = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM cash_session")?.n ?? 0;
    const rows = ctx.db.all<{ id: string; business_day: string; opened_at: string; closed_at: string | null; status: string; operator: string; z: number | null }>(
      `SELECT s.id, s.business_day, s.opened_at, s.closed_at, s.status, u.display_name AS operator, z.number AS z
       FROM cash_session s JOIN app_user u ON u.id = s.operator_id LEFT JOIN z_report z ON z.session_id = s.id
       ORDER BY s.opened_at DESC, s.rowid DESC LIMIT ? OFFSET ?`,
      [limit, offset],
    );
    return {
      total,
      sessions: rows.map((r) => {
        const st = ctx.cash.loadState(r.id)!;
        const state = r.status === "open" ? "open" : r.z !== null ? "validated" : "pending";
        return {
          id: r.id,
          businessDay: r.business_day,
          openedAt: r.opened_at,
          closedAt: r.closed_at,
          operator: r.operator,
          state, // open · pending (fermée, à valider) · validated
          zNumber: r.z,
          tickets: st.salesCount,
          total: st.salesTotal,
          net: st.salesTotal - st.refundsTotal,
          expectedCash: st.expectedCash ?? null,
          countedCash: st.countedCash ?? null,
          variance: st.variance ?? null,
        };
      }),
    };
  });

  /** Détail d'une session : chiffres, mouvements d'espèces, tickets, fermeture et Z. */
  app.get("/api/manager/sessions/:id", async (req) => {
    guard(req, can.manage);
    const id = (req.params as { id: string }).id;
    const row = ctx.db.get<{ id: string; status: string; closed_at: string | null; operator: string; opening_note: string | null }>(
      "SELECT s.id, s.status, s.closed_at, u.display_name AS operator, s.opening_note FROM cash_session s JOIN app_user u ON u.id = s.operator_id WHERE s.id = ?",
      [id],
    );
    if (!row) throw new HttpError(404, "NOT_FOUND", "Session introuvable");
    const st = ctx.cash.loadState(id)!;
    const z = ctx.db.get<{ number: number }>("SELECT number FROM z_report WHERE session_id = ?", [id]);
    return {
      sessionId: id,
      status: row.status === "open" ? "open" : z ? "validated" : "pending",
      ...summaryFor(id),
      closing: row.status === "closed" ? { closedAt: st.closedAt ?? row.closed_at, counted: st.countedCash ?? null, expected: st.expectedCash ?? null, variance: st.variance ?? null, reason: st.varianceReason ?? null, validatedBy: userName(st.closedApprovedBy), validatedAt: st.validatedAt ?? null } : null,
      zNumber: z?.number ?? null,
      zLines: z ? zLinesFor(z.number) : [],
      movements: sessionMovements(id),
      tickets: ticketCards("o.session_id = ?", [id]),
    };
  });

  /** Tickets de toutes les sessions : par jour, session, statut ou recherche (numéro, client, téléphone). */
  app.get("/api/manager/tickets", async (req) => {
    guard(req, can.manage);
    const q = req.query as { day?: string; session?: string; status?: string; q?: string; limit?: string };
    const where: string[] = ["1 = 1"];
    const args: (string | number)[] = [];
    if (q.session) (where.push("o.session_id = ?"), args.push(q.session));
    if (q.day && q.day !== "all") (where.push("o.business_day = ?"), args.push(q.day));
    let tickets = ticketCards(where.join(" AND "), args, Math.min(Number(q.limit ?? 300) || 300, 500));
    if (q.status && q.status !== "all") tickets = tickets.filter((t) => t.status === q.status);
    const needle = q.q?.trim().toLowerCase();
    if (needle) tickets = tickets.filter((t) => `${t.number} ${t.callNumber ?? ""} ${t.customer?.name ?? ""} ${t.customer?.phone ?? ""}`.toLowerCase().includes(needle));
    const days = ctx.db.all<{ business_day: string }>("SELECT DISTINCT business_day FROM sales_order ORDER BY business_day DESC LIMIT 60").map((d) => d.business_day);
    return { day: q.day ?? "all", days, tickets };
  });

  /** Un ticket : fiche détaillée et texte du ticket imprimé. */
  app.get("/api/manager/tickets/:id", async (req) => {
    guard(req, can.manage);
    const id = (req.params as { id: string }).id;
    const [ticket] = ticketCards("o.id = ?", [id], 1);
    if (!ticket) throw new HttpError(404, "NOT_FOUND", "Ticket introuvable");
    return { ticket, lines: receiptLines(id, true) };
  });

  /** Journal des mouvements de stock (réceptions, ventes, pertes, ajustements…), filtrable. */
  app.get("/api/manager/stock/movements", async (req) => {
    guard(req, canStock);
    const q = req.query as { item?: string; kind?: string; day?: string; limit?: string; offset?: string };
    const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    return ctx.stock.movements({
      ...(q.item ? { itemId: q.item } : {}),
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.day && /^\d{4}-\d{2}-\d{2}$/.test(q.day) ? { from: `${q.day}T00:00:00`, to: `${next(q.day)}T00:00:00` } : {}),
      limit: Number(q.limit ?? 100) || 100,
      offset: Number(q.offset ?? 0) || 0,
    });
  });

  // Fournisseurs et achats
  app.get("/api/manager/suppliers", async (req) => {
    guard(req, canStock);
    return { suppliers: ctx.stock.listSuppliers(true) };
  });
  app.post("/api/manager/suppliers", async (req) => {
    const u = guard(req, canStock);
    const b = body(req);
    return { id: ctx.stock.saveSupplier({ name: str(b.name, "name"), phone: typeof b.phone === "string" ? b.phone : null, paymentTerms: (b.paymentTerms as never) ?? "cash", leadDays: b.leadDays === undefined ? 1 : int(b.leadDays, "leadDays") }, u.id) };
  });
  app.put("/api/manager/suppliers/:id", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    ctx.stock.saveSupplier({ id: (req.params as { id: string }).id, name: str(b.name, "name"), phone: typeof b.phone === "string" ? b.phone : null, paymentTerms: (b.paymentTerms as never) ?? "cash", leadDays: b.leadDays === undefined ? 1 : int(b.leadDays, "leadDays"), active: b.active !== false }, u.id);
    return { ok: true };
  });
  app.delete("/api/manager/suppliers/:id", async (req) => {
    const u = guard(req, can.manage);
    try {
      return { removed: ctx.stock.removeSupplier((req.params as { id: string }).id, u.id) };
    } catch (e) {
      const m = errText(e);
      throw new HttpError(m.includes("inconnu") ? 404 : 409, m.includes("inconnu") ? "NOT_FOUND" : "SUPPLIER_NOT_SETTLED", m);
    }
  });
  // ── comptes fournisseurs : solde, acomptes, paiements ──
  app.get("/api/manager/supplier-accounts", async (req) => {
    guard(req, can.manage);
    const accounts = ctx.stock.supplierAccounts();
    return { accounts, totalDue: accounts.reduce((n, a) => n + Math.max(0, a.balance), 0), totalAdvance: accounts.reduce((n, a) => n + Math.max(0, -a.balance), 0) };
  });
  app.get("/api/manager/suppliers/:id/ledger", async (req) => {
    guard(req, can.manage);
    const l = ctx.stock.supplierLedger((req.params as { id: string }).id);
    if (!l) throw new HttpError(404, "NOT_FOUND", "Fournisseur inconnu");
    return l;
  });
  /** Acompte ou paiement d'un fournisseur. En espèces : sortie du tiroir (caisse ouverte requise) ; Wave et Orange Money ne touchent pas le tiroir. */
  app.post("/api/manager/suppliers/:id/payments", async (req) => {
    const u = guard(req, can.manage);
    const id = (req.params as { id: string }).id;
    const b = body(req);
    const sup = ctx.stock.listSuppliers(true).find((x) => x.id === id);
    if (!sup) throw new HttpError(404, "NOT_FOUND", "Fournisseur inconnu");
    const kind = b.kind === "advance" ? "advance" : b.kind === "payment" ? "payment" : null;
    if (!kind) throw new HttpError(400, "BAD_REQUEST", "Acompte ou paiement ?");
    const amount = int(b.amount, "amount", 1);
    const method = String(b.method ?? "");
    if (!(SUPPLIER_PAY_METHODS as readonly string[]).includes(method)) throw new HttpError(400, "BAD_REQUEST", "Mode de paiement : espèces, Wave ou Orange Money");
    const label = kind === "advance" ? "Acompte" : "Paiement";
    let movementId: string | undefined;
    if (method === "cash") {
      const s = openSession();
      if (!s) throw new HttpError(409, "NO_SESSION", "Ouvrez la caisse pour payer en espèces, ou choisissez Wave ou Orange Money.");
      movementId = ctx.cash.addMovement(s.id, { kind: "out", amount, reason: `${label} fournisseur ${sup.name}`, by: { userId: u.id, role: u.role } });
    }
    const pid = ctx.stock.addSupplierPayment({ supplierId: id, kind, amount, method: method as never, ...(typeof b.reference === "string" && b.reference.trim() ? { reference: b.reference } : {}), ...(typeof b.note === "string" && b.note.trim() ? { note: b.note } : {}), ...(movementId ? { movementId } : {}), actorId: u.id });
    notify("supplier_payment", "info", `${label} fournisseur : ${money(amount)}`, `${sup.name} · ${u.name}`);
    return { id: pid, ledger: ctx.stock.supplierLedger(id) };
  });
  app.get("/api/manager/purchases", async (req) => {
    guard(req, canStock);
    const q = req.query as { supplier?: string; limit?: string };
    const receipts = ctx.stock.listReceipts(Math.min(Number(q.limit ?? 100) || 100, 500), q.supplier);
    const unpaid = ctx.stock.supplierAccounts().reduce((n, a) => n + Math.max(0, a.balance), 0); // reste dû aux fournisseurs, après acomptes et paiements
    return { purchases: receipts, creditOutstanding: unpaid };
  });
  app.get("/api/manager/purchases/:id", async (req) => {
    guard(req, canStock);
    const d = ctx.stock.receiptDetail((req.params as { id: string }).id);
    if (!d) throw new HttpError(404, "NOT_FOUND", "Achat introuvable");
    return { purchase: d };
  });
  /** Enregistre un achat : fournisseur, bon de livraison, lignes (quantité en unité de base, coût total), mode de paiement. Le stock augmente aussitôt. */
  app.post("/api/manager/purchases", async (req) => {
    const u = guard(req, canStock);
    const b = body(req);
    const lines = ((b.lines ?? []) as { itemId: string; qty: number; totalCost: number; lot?: string; dlc?: string }[]).map((l) => ({
      itemId: str(l.itemId, "itemId"),
      qty: int(l.qty, "qty", 1),
      totalCost: int(l.totalCost, "totalCost"),
      ...(l.lot ? { lot: String(l.lot) } : {}),
      ...(l.dlc ? { dlc: String(l.dlc) } : {}),
    }));
    if (!lines.length) throw new HttpError(400, "BAD_REQUEST", "Ajoutez au moins un article");
    for (const l of lines) if ("dlc" in l && (!/^\d{4}-\d{2}-\d{2}$/.test(l.dlc!) || l.dlc! < ctx.stock.today())) throw new HttpError(400, "BAD_REQUEST", "DLC invalide ou déjà dépassée : un produit périmé ne se réceptionne pas");
    if (typeof b.supplierId === "string" && b.supplierId && !ctx.stock.listSuppliers(false).some((x) => x.id === b.supplierId)) throw new HttpError(400, "BAD_REQUEST", "Fournisseur inconnu");
    if (b.paymentMethod !== undefined && !(PURCHASE_PAYMENTS as readonly string[]).includes(String(b.paymentMethod))) throw new HttpError(400, "BAD_REQUEST", "Mode de paiement inconnu");
    const known = new Set(ctx.stock.listItems().map((i) => i.id));
    for (const l of lines) if (!known.has(l.itemId)) throw new HttpError(400, "BAD_REQUEST", "Article inconnu");
    const id = ctx.stock.receive({
      actorId: u.id,
      lines,
      ...(typeof b.supplierId === "string" && b.supplierId ? { supplierId: b.supplierId } : {}),
      ...(typeof b.deliveryNote === "string" && b.deliveryNote.trim() ? { deliveryNote: b.deliveryNote.trim() } : {}),
      ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim() } : {}),
      ...(typeof b.paymentMethod === "string" ? { paymentMethod: b.paymentMethod as never } : {}),
    });
    checkExpiry();
    return { purchaseId: id };
  });
  app.get("/api/manager/stock", async (req) => {
    guard(req, canStock);
    return { items: ctx.stock.listItems() };
  });
  // ── articles de stock : ajout, modification, retrait (archivage) ──
  /** Caisse reliée au serveur en ligne : le gérant décide du menu et des articles de stock là-bas, la caisse les reçoit. */
  const catalogOnline = () => Boolean(opts.cloud?.link());
  const onlineOnly = () => {
    if (catalogOnline()) throw new HttpError(409, "MANAGED_ONLINE", "Le menu et les articles de stock se gèrent en ligne (gestion.…) : la caisse les reçoit à sa prochaine synchronisation.");
  };
  const STOCK_KINDS = ["ingredient", "resold", "semi_finished", "packaging"] as const;
  const STOCK_UNITS = ["g", "ml", "pc"] as const;
  const stockItemFromBody = (b: Record<string, unknown>, id: string, prev?: ReturnType<typeof ctx.stock.getItem>) => {
    const name = str(b.name, "name");
    const kind = (b.kind ?? prev?.kind ?? "ingredient") as (typeof STOCK_KINDS)[number];
    const baseUnit = (b.baseUnit ?? prev?.baseUnit ?? "pc") as (typeof STOCK_UNITS)[number];
    if (!(STOCK_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, "BAD_REQUEST", "Type d'article inconnu");
    if (!(STOCK_UNITS as readonly string[]).includes(baseUnit)) throw new HttpError(400, "BAD_REQUEST", "Unité inconnue (g, ml ou pc)");
    if (prev && baseUnit !== prev.baseUnit && ctx.stock.hasHistory(id)) throw new HttpError(409, "UNIT_LOCKED", "L'unité ne peut plus changer : cet article a déjà des mouvements de stock");
    if (ctx.stock.listItems().some((i) => i.id !== id && i.name.trim().toLowerCase() === name.toLowerCase())) throw new HttpError(409, "DUPLICATE", "Un article de stock porte déjà ce nom");
    const factor = b.purchaseUnitFactor === undefined || b.purchaseUnitFactor === null || b.purchaseUnitFactor === "" ? 1 : int(b.purchaseUnitFactor, "purchaseUnitFactor", 1);
    return {
      id,
      name,
      kind,
      baseUnit,
      ...(typeof b.purchaseUnitName === "string" && b.purchaseUnitName.trim() ? { purchaseUnitName: b.purchaseUnitName.trim(), purchaseUnitFactor: factor } : { purchaseUnitFactor: 1 }),
      minQty: b.minQty === undefined || b.minQty === null || b.minQty === "" ? 0 : int(b.minQty, "minQty"),
      targetQty: prev?.targetQty ?? null,
      blockWhenOut: b.blockWhenOut === true,
    };
  };
  app.post("/api/manager/stock/items", async (req) => {
    const u = guard(req, can.manage);
    onlineOnly();
    const b = body(req);
    const id = `${str(b.name, "name").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "article"}-${ctx.newId().slice(-5)}`;
    ctx.stock.saveItem(stockItemFromBody(b, id));
    notify("stock_item", "info", `Article de stock ajouté : ${str(b.name, "name")}`, `Par ${u.name}`);
    return { id };
  });
  app.put("/api/manager/stock/items/:id", async (req) => {
    guard(req, can.manage);
    onlineOnly();
    const id = (req.params as { id: string }).id;
    const prev = ctx.stock.getItem(id);
    if (!prev || prev.active === false) throw new HttpError(404, "NOT_FOUND", "Article de stock inconnu");
    ctx.stock.saveItem(stockItemFromBody(body(req), id, prev));
    return { id };
  });
  app.delete("/api/manager/stock/items/:id", async (req) => {
    const u = guard(req, can.manage);
    onlineOnly();
    const id = (req.params as { id: string }).id;
    const it = ctx.stock.getItem(id);
    if (!it || it.active === false) throw new HttpError(404, "NOT_FOUND", "Article de stock inconnu");
    // utilisé par une recette ou un produit revendu : on ne le retire pas sans prévenir
    const cat = ctx.catalog.load();
    const recipes = ctx.catalog.loadRecipes();
    const usesRecipe = (rid?: string) => Boolean(rid && recipes.get(rid)?.lines.some((l) => "stockItemId" in l && l.stockItemId === id));
    const users = cat.items.filter((i) => i.status !== "archived" && (i.stockItemId === id || usesRecipe(i.recipeId) || (i.variants ?? []).some((v) => v.stockItemId === id || usesRecipe(v.recipeId)))).map((i) => i.name);
    if (users.length) throw new HttpError(409, "ITEM_IN_USE", `Utilisé par : ${users.slice(0, 5).join(", ")}${users.length > 5 ? "…" : ""}. Retirez-le d'abord de ces recettes.`);
    try {
      ctx.stock.archiveItem(id, u.id);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("STOCK_NOT_EMPTY: ")) throw new HttpError(409, "STOCK_NOT_EMPTY", e.message.slice(17));
      throw e;
    }
    notify("stock_item", "info", `Article de stock retiré : ${it.name}`, `Par ${u.name}. L'historique est conservé.`);
    return { ok: true };
  });
  app.post("/api/manager/stock/receive", async (req) => {
    const u = guard(req, can.manage);
    const lines = ((body(req).lines ?? []) as { itemId: string; qty: number; totalCost: number; lot?: string; dlc?: string }[]).map((l) => ({
      itemId: str(l.itemId, "itemId"),
      qty: int(l.qty, "qty", 1),
      totalCost: int(l.totalCost, "totalCost"),
      ...(l.lot ? { lot: String(l.lot) } : {}),
      ...(l.dlc ? { dlc: String(l.dlc) } : {}),
    }));
    for (const l of lines) if ("dlc" in l && (!/^\d{4}-\d{2}-\d{2}$/.test(l.dlc!) || l.dlc! < ctx.stock.today())) throw new HttpError(400, "BAD_REQUEST", "DLC invalide ou déjà dépassée : un produit périmé ne se réceptionne pas");
    if (!lines.length) throw new HttpError(400, "BAD_REQUEST", "Aucune ligne reçue");
    const receiptId = ctx.stock.receive({ actorId: u.id, lines });
    checkExpiry();
    return { receiptId };
  });
  app.post("/api/manager/stock/waste", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    ctx.stock.waste({ itemId: str(b.itemId, "itemId"), qty: int(b.qty, "qty", 1), reason: str(b.reason, "reason") as never, actorId: u.id });
    return { ok: true };
  });
  // ───────────── inventaire (comptage physique, écarts, validation) ─────────────
  const inventoryView = () => {
    const open = ctx.stock.openCount();
    const lines = new Map((open?.lines ?? []).map((l) => [l.itemId, l]));
    return {
      count: open ? { id: open.id, startedAt: open.startedAt } : null,
      items: ctx.stock.listItems().map((i) => ({ id: i.id, name: i.name, baseUnit: i.baseUnit, theoretical: i.qty, counted: lines.get(i.id)?.counted ?? null, delta: lines.get(i.id)?.delta ?? null, value: lines.get(i.id)?.value ?? null })),
      history: ctx.stock.countHistory(8),
      threshold: 2000,
    };
  };
  app.get("/api/manager/inventory", async (req) => {
    guard(req, can.manage);
    return inventoryView();
  });
  /** Enregistre des quantités comptées (démarre l'inventaire au besoin). Rien ne change dans le stock avant la validation. */
  app.post("/api/manager/inventory/count", async (req) => {
    const u = guard(req, can.manage);
    const counts = (body(req).counts ?? {}) as Record<string, unknown>;
    const known = new Set(ctx.stock.listItems().map((i) => i.id));
    const entries = Object.entries(counts);
    if (!entries.length) throw new HttpError(400, "BAD_REQUEST", "Aucune quantité comptée");
    for (const [id, q] of entries) if (!known.has(id) || typeof q !== "number" || !Number.isInteger(q) || q < 0) throw new HttpError(400, "BAD_REQUEST", "Quantité comptée invalide");
    const id = ctx.stock.openCount()?.id ?? ctx.stock.startCount("all", u.id);
    for (const [item, q] of entries) ctx.stock.recordCount(id, item, q as number);
    return inventoryView();
  });
  /** Valide l'inventaire : le stock est corrigé par des écritures « ajustement » (jamais d'édition directe). Justification obligatoire au-delà du seuil. */
  app.post("/api/manager/inventory/validate", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    const open = ctx.stock.openCount();
    if (!open) throw new HttpError(409, "NO_INVENTORY", "Aucun inventaire en cours");
    const justifications = Object.fromEntries(Object.entries((b.justifications ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][]);
    try {
      const r = ctx.stock.validateCount(open.id, { userId: u.id, role: u.role }, { justifications, threshold: 2000 });
      saveCopy();
      return r;
    } catch (e) {
      if (e instanceof Error && /Justification/.test(e.message)) throw new HttpError(422, "JUSTIFICATION_REQUIRED", e.message);
      throw e;
    }
  });
  app.post("/api/manager/inventory/discard", async (req) => {
    guard(req, can.manage);
    const open = ctx.stock.openCount();
    if (open) ctx.stock.discardCount(open.id);
    return inventoryView();
  });
  app.get("/api/manager/items", async (req) => {
    guard(req, can.manage);
    const c = ctx.catalog.load();
    return { categories: c.categories, items: c.items.map((i) => ({ id: i.id, name: i.name, type: i.type, family: i.family, categoryId: i.categoryId, price: i.price, status: i.status })) };
  });
  app.get("/api/manager/catalog", async (req) => {
    guard(req, can.manage);
    const c = ctx.catalog.load();
    return {
      categories: c.categories,
      items: c.items,
      recipes: [...ctx.catalog.loadRecipes().values()],
      stockItems: ctx.stock.listItems().map((i) => ({ id: i.id, name: i.name, baseUnit: i.baseUnit })),
    };
  });
  /** Création ou modification complète d'un article (et de ses recettes). Rien n'est supprimé : on archive. */
  app.put("/api/manager/items/:id", async (req) => {
    const u = guard(req, can.manage);
    onlineOnly();
    const id = (req.params as { id: string }).id;
    const b = body(req) as { item?: CatalogItem; recipes?: Recipe[] };
    if (!b.item || b.item.id !== id) throw new HttpError(400, "BAD_REQUEST", "Article invalide");
    ctx.db.transaction(() => {
      for (const r of b.recipes ?? []) ctx.catalog.saveRecipe(r, u.id);
      ctx.catalog.saveItem(b.item!, u.id);
    });
    return { ok: true, version: ctx.catalog.version() };
  });
  app.put("/api/manager/categories/:id", async (req) => {
    const u = guard(req, can.manage);
    onlineOnly();
    const cat = body(req) as unknown as Category;
    if (cat.id !== (req.params as { id: string }).id) throw new HttpError(400, "BAD_REQUEST", "Catégorie invalide");
    ctx.catalog.saveCategory(cat, u.id);
    return { ok: true };
  });
  /** Suppression d'un article : il quitte le menu et les archives ; les ventes passées gardent son nom. Refusée s'il sert encore dans un menu ou comme supplément. */
  app.delete("/api/manager/items/:id", async (req) => {
    const u = guard(req, can.manage);
    onlineOnly();
    const id = (req.params as { id: string }).id;
    const items = ctx.catalog.load().items;
    const it = items.find((i) => i.id === id && !i.deleted);
    if (!it) throw new HttpError(404, "NOT_FOUND", "Article introuvable");
    const users = itemUsedBy(items, id);
    if (users.length) throw new HttpError(409, "ITEM_IN_USE", `« ${it.name} » sert encore dans : ${users.map((x) => x.name).join(", ")}. Retirez-le d'abord de ces articles (ou archivez-les).`);
    ctx.catalog.saveItem({ ...it, status: "archived", deleted: true }, u.id);
    return { ok: true };
  });
  app.post("/api/manager/items/:id/status", async (req) => {
    const u = guard(req, can.manage);
    ctx.catalog.setStatus((req.params as { id: string }).id, str(body(req).status, "status") as never, u.id);
    return { ok: true };
  });
  app.get("/api/manager/settings", async (req) => {
    guard(req, can.manage);
    return { settings: settings() };
  });
  app.put("/api/manager/settings", async (req) => {
    const u = guard(req, can.manage);
    return { settings: ctx.settings.update(body(req) as Partial<Settings>, u.id) };
  });
  // ───────────── équipe : comptes, rôles, droits d'accès ─────────────
  const userRow = (id: string) => ctx.db.get<{ id: string; display_name: string; role: Role; active: number; access: string; deleted: number }>("SELECT id, display_name, role, active, access, deleted FROM app_user WHERE id = ?", [id]);
  const publicUser = (r: { id: string; display_name: string; role: string; active: number; access: string }) => ({ id: r.id, name: r.display_name, role: r.role, active: r.active === 1, access: JSON.parse(r.access) as string[], hasPin: true });
  const ROLES: Role[] = ["admin", "manager", "cashier", "kitchen", "accountant"];
  const cleanAccess = (v: unknown, role: Role): ("desktop" | "pwa")[] => {
    const a = Array.isArray(v) ? v.filter((x) => x === "desktop" || x === "pwa") : defaultAccess(role);
    return [...new Set(a)] as ("desktop" | "pwa")[];
  };
  const activeManagers = (exceptId?: string) =>
    ctx.db.all<{ id: string; access: string }>("SELECT id, access FROM app_user WHERE active = 1 AND role IN ('manager','admin')").filter((m) => m.id !== exceptId && JSON.parse(m.access).length > 0).length;

  app.get("/api/manager/users", async (req) => {
    guard(req, can.manage);
    return { users: ctx.db.all<{ id: string; display_name: string; role: string; active: number; access: string }>("SELECT id, display_name, role, active, access FROM app_user WHERE deleted = 0 ORDER BY active DESC, display_name").map(publicUser) };
  });
  app.post("/api/manager/users", async (req) => {
    const u = guard(req, can.manage);
    const b = body(req);
    const role = str(b.role, "role") as Role;
    if (!ROLES.includes(role)) throw new HttpError(400, "BAD_REQUEST", "Rôle inconnu");
    if (role === "admin" && u.role !== "admin") throw new HttpError(403, "FORBIDDEN", "Seul un administrateur crée un administrateur");
    let pinHash: string;
    try {
      pinHash = hashPin(str(b.pin, "pin"));
    } catch (e) {
      throw new HttpError(400, "BAD_PIN", errText(e));
    }
    const id = ctx.newId();
    ctx.db.run("INSERT INTO app_user (id, establishment_id, display_name, role, pin_hash, access, created_at) VALUES (?, 'e1', ?, ?, ?, ?, ?)", [id, str(b.name, "name"), role, pinHash, JSON.stringify(cleanAccess(b.access, role)), ctx.now().toISOString()]);
    return { user: publicUser(userRow(id)!) };
  });
  app.put("/api/manager/users/:id", async (req) => {
    const u = guard(req, can.manage);
    const id = (req.params as { id: string }).id;
    const cur = userRow(id);
    if (!cur || cur.deleted) throw new HttpError(404, "NOT_FOUND", "Compte introuvable");
    const b = body(req);
    const role = (b.role === undefined ? cur.role : str(b.role, "role")) as Role;
    if (!ROLES.includes(role)) throw new HttpError(400, "BAD_REQUEST", "Rôle inconnu");
    if ((role === "admin" || cur.role === "admin") && u.role !== "admin") throw new HttpError(403, "FORBIDDEN", "Seul un administrateur modifie un administrateur");
    const active = b.active === undefined ? cur.active === 1 : b.active === true;
    const access = b.access === undefined ? (JSON.parse(cur.access) as ("desktop" | "pwa")[]) : cleanAccess(b.access, role);
    if (!active && (cur.role === "admin" || role === "admin")) throw new HttpError(409, "ADMIN_PROTECTED", "Le compte Administrateur ne peut pas être désactivé");
    const losesManagement = (cur.role === "manager" || cur.role === "admin") && (!active || !["manager", "admin"].includes(role) || access.length === 0);
    if (losesManagement && activeManagers(id) === 0) throw new HttpError(409, "LAST_MANAGER", "Il doit rester au moins un manager actif avec un accès");
    if (id === u.id && (!active || access.length === 0 || !["manager", "admin"].includes(role))) throw new HttpError(409, "SELF_LOCKOUT", "Vous ne pouvez pas vous retirer votre propre accès ou votre rôle de manager");
    let pinHash: string | null | undefined;
    if (typeof b.pin === "string" && b.pin !== "") {
      try {
        pinHash = hashPin(b.pin);
      } catch (e) {
        throw new HttpError(400, "BAD_PIN", errText(e));
      }
    }
    ctx.db.run(`UPDATE app_user SET display_name = ?, role = ?, active = ?, access = ?${pinHash ? ", pin_hash = ?" : ""} WHERE id = ?`, [
      b.name === undefined ? cur.display_name : str(b.name, "name"),
      role,
      active ? 1 : 0,
      JSON.stringify(access),
      ...(pinHash ? [pinHash] : []),
      id,
    ]);
    if (pinHash) {
      if (id === u.id) auth.unlock(id);
      else auth.resetFor(id);
    }
    return { user: publicUser(userRow(id)!) };
  });

  // Suppression d'un membre (administrateur seulement) : la ligne reste pour l'historique (ventes, caisses), mais le compte
  // disparaît de l'équipe, ne peut plus se connecter, et la suppression part vers le serveur à la prochaine synchronisation.
  app.post("/api/manager/users/:id/remove", async (req) => {
    const u = guard(req, can.manage);
    if (u.role !== "admin") throw new HttpError(403, "FORBIDDEN", "Seul un administrateur supprime un compte");
    const id = (req.params as { id: string }).id;
    const cur = userRow(id);
    if (!cur || cur.deleted) throw new HttpError(404, "NOT_FOUND", "Compte introuvable");
    if (cur.role === "admin") throw new HttpError(409, "ADMIN_PROTECTED", "Le compte Administrateur ne peut pas être supprimé");
    if (id === u.id) throw new HttpError(409, "SELF_LOCKOUT", "Vous ne pouvez pas supprimer votre propre compte");
    if (cur.role === "manager" && cur.active === 1 && activeManagers(id) === 0) throw new HttpError(409, "LAST_MANAGER", "Il doit rester au moins un manager actif avec un accès");
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE app_user SET active = 0, access = '[]', deleted = 1 WHERE id = ?", [id]);
      ctx.db.run("DELETE FROM auth_session WHERE user_id = ?", [id]);
    });
    auth.resetFor(id);
    return { ok: true };
  });

  app.get("/api/manager/z", async (req) => {
    guard(req, can.manage);
    return { reports: ctx.reports.zReports() };
  });
  app.get("/api/manager/z/:n", async (req) => {
    guard(req, can.manage);
    const z = ctx.reports.zData(Number((req.params as { n: string }).n), settings().establishment.name);
    if (!z) throw new HttpError(404, "NOT_FOUND", "Rapport Z introuvable");
    return { lines: renderZ(z, settings().receiptWidth) };
  });
  app.get("/api/manager/mobile-money", async (req) => {
    guard(req, can.manage);
    return { report: ctx.mobile.report(), overdue: ctx.mobile.overdue(24) };
  });

  // Les instantanés publiés en ligne sont exactement les réponses des écrans de gestion : on les lit par un appel interne.
  opts.cloud?.setSnapshotSource(async (url) => {
    const r = await app.inject({ method: "GET", url, headers: { host: hosts.values().next().value ?? "localhost", "x-launch-token": opts.launchToken, "x-internal": internalSecret } });
    if (r.statusCode !== 200) throw new Error(`${url} → ${r.statusCode}`);
    return r.json();
  });

  // ───────────── fichiers du front ─────────────
  if (opts.webDir) {
    const root = resolve(opts.webDir);
    // Installation sur l'écran d'accueil (iPhone surtout) : l'appli installée a son propre stockage, vide. Si la page est ouverte avec le jeton,
    // le manifeste donne une adresse de démarrage qui le contient : l'icône ouvre directement la gestion, sans « connexion perdue ».
    app.get("/manifest.webmanifest", async (req, reply) => {
      const file = join(root, "manifest.webmanifest");
      if (!existsSync(file)) return reply.code(404).send();
      const m = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      const t = (req.query as { t?: string }).t;
      if (t && t === opts.launchToken) m.start_url = `/?t=${encodeURIComponent(t)}`;
      return reply.type("application/manifest+json").header("cache-control", "no-store").send(JSON.stringify(m));
    });
    app.get("/*", async (req, reply) => {
      const path = decodeURIComponent((req.url.split("?")[0] ?? "/").replace(/^\/+/, ""));
      let file = normalize(join(root, path));
      if (!file.startsWith(root + sep) && file !== root) return reply.code(404).send();
      if (!existsSync(file) || !extname(file)) file = join(root, "index.html"); // routes du SPA
      if (!existsSync(file)) return reply.code(404).send({ error: { code: "NO_FRONT", message: "Interface non compilée (pnpm --filter @fastfood/web build)" } });
      return reply.type(MIME[extname(file)] ?? "application/octet-stream").send(await readFile(file));
    });
  }

  return app;
}
