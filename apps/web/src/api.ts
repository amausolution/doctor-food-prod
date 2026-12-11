import type { CartLine, Catalog, CashSessionState, PricedLine } from "@fastfood/core";
import { remoteApi, remoteConfig } from "./remote";
import { inDesktopApp } from "./fullscreen";

export { ApiError } from "./errors";
import { ApiError } from "./errors";

// Le jeton de lancement arrive dans l'adresse (?t=…) puis reste en mémoire de l'onglet.
const params = new URLSearchParams(location.search);
if (params.get("t")) {
  localStorage.setItem("launchToken", params.get("t")!); // reste disponible quand la PWA installée est rouverte sans adresse à jeton
  // l'adresse garde le jeton sur téléphone : une icône créée depuis cette page (Chrome, Safari) s'ouvre sans « connexion perdue »
  if (inDesktopApp()) history.replaceState(null, "", location.pathname + location.hash);
}

/**
 * Connexion de l'utilisateur. PWA (téléphone du gérant) : conservée dans le téléphone, il reste connecté.
 * Poste caisse : propre à la fenêtre, jamais conservée (le PC de la caisse est partagé).
 */
export const session = {
  get: () => sessionStorage.getItem("session") ?? localStorage.getItem("session"),
  set: (t: string | null, persistent = false) => {
    sessionStorage.removeItem("session");
    localStorage.removeItem("session");
    if (t) (persistent ? localStorage : sessionStorage).setItem("session", t);
  },
};

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (remoteConfig()) return remoteApi(path, init) as Promise<T>; // site distant : lecture des instantanés publiés par la caisse
  const headers: Record<string, string> = { "x-launch-token": localStorage.getItem("launchToken") ?? "" };
  const s = session.get();
  if (s) headers["x-session"] = s;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  } catch {
    throw new ApiError(0, "OFFLINE", "Le serveur de la caisse ne répond pas");
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (res.status === 403 && data?.error?.code === "BAD_LAUNCH_TOKEN") window.dispatchEvent(new Event("link-expired")); // lien périmé : écran explicatif
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "ERROR", data?.error?.message ?? `Erreur ${res.status}`);
  return data as T;
}

// ───────────── types de l'API ─────────────
export type Role = "admin" | "manager" | "cashier" | "kitchen" | "accountant";
export interface Operator {
  id: string;
  name: string;
  role: Role;
}
export interface AppState {
  mode: "desktop" | "pwa" | "all" | "kitchen" | "remote";
  user: Operator;
  establishment: { name: string; address: string; phone: string; ninea: string; rccm: string; logo?: string };
  vat: { mode: "disabled" | "optional" | "mandatory"; defaultRateBp: number; priceMode: "TTC" | "HT" };
  receiptWidth: number;
  timeZone: string;
  businessDay: string;
  printer: string;
  catalogVersion: number;
  /** Caisse reliée au serveur en ligne : menu et articles de stock se gèrent là-bas. */
  catalogOnline?: boolean;
  deviceName: string;
  nextCallNumber: number;
  heldCount: number;
  usualOpening: Record<string, number>;
  discountApprovalPercent: number;
  pendingClosures: number;
  /** Actions du caissier qui attendent la décision du gérant. */
  pendingApprovals?: number;
  lastClosing: { closed_at: string; name: string } | null;
  session: { id: string; operatorId: string; state: CashSessionState } | null;
}
export interface CatalogResponse {
  catalog: Catalog;
  availability: Record<string, { available: boolean; reasons: string[] }>;
  outages?: Outage[];
}
export interface Outage {
  id: string;
  kind: "item" | "stock";
  targetId: string;
  name: string;
  note: string | null;
  at: string;
  by: string;
}
export interface PriceResponse {
  lines: PricedLine[];
  total: number;
}
/** Validation d'un manager : son code PIN au poste, ou une demande envoyée au gérant (`remote`) puis acceptée (`requestId`). */
export type Approval = { userId: string; pin: string } | { remote: string } | { requestId: string };
export interface CustomerInfo {
  id: string;
  name: string | null;
  phone: string;
  phoneDisplay: string;
  address: string | null;
  notes: string | null;
  blocked: boolean;
  history?: { orderId: string; number: string; total: number; at: string; status: string }[];
  cancelled?: number;
}
export interface SaleResponse {
  orderId: string;
  ticketNumber: string;
  callNumber: number;
  openDrawer: boolean;
  changeDue: number;
  printed: boolean;
  receipt: string[];
}
export interface KitchenTicket {
  orderId: string;
  number: string;
  callNumber: number | null;
  channel: string;
  serviceType: string;
  status: "new" | "preparing" | "ready" | "served" | "cancelled";
  createdAt: string;
  startedAt: string | null;
  readyAt: string | null;
  pickupAt: string | null;
  note: string | null;
  customerName: string | null;
  customerPhone: string | null;
  lines: { id: string; parentId: string | null; kind: string; itemId: string; name: string; qty: number }[];
}
export type { CartLine };
