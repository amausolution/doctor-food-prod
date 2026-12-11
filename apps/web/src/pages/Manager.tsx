import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes } from "react-router-dom";
import { api } from "../api";
import { MoreVertical, Pencil } from "lucide-react";
import { Btn, DateField, ErrorBanner, Help, ItemPicker, Modal, Pager, PoweredBy, Req, ReqNote, errMsg, fcfa, num, useMedia } from "../ui";
import { CloudPanel } from "./Cloud";
import { LivePage, MovementsPanel, PurchasesPage, SessionsPage, TicketsAdminPage } from "./Monitor";
import { MenuPage } from "./MenuEditor";
import { SuppliersPage } from "./Suppliers";
import { ActivityPage } from "./Activity";
import { NotificationsPage } from "./NotificationsPage";
import { TeamPage } from "./Team";
import { ClosuresList } from "./Closures";
import { TicketPreview, type TicketStyle } from "./TicketPreview";
import { useApp } from "../App";
import { resizeLogo, setCustomLogo } from "../logo";
import { useLive } from "../live";
import { remoteConfig, remoteUser } from "../remote";
import { ConnectedDevices, DevicesPage } from "./Remote";
import { InventoryPanel } from "./Inventory";

const TABS = [
  { to: "", label: "Tableau de bord" },
  { to: "direct", label: "En direct" },
  { to: "sessions", label: "Sessions" },
  { to: "tickets", label: "Ventes" },
  { to: "stock", label: "Stock" },
  { to: "achats", label: "Achats" },
  { to: "fournisseurs", label: "Fournisseurs" },
  { to: "notifications", label: "Notifications" },
  { to: "journal", label: "Journal d'activité" },
  { to: "menu", label: "Menu" },
  { to: "equipe", label: "Équipe" },
  { to: "fermetures", label: "Caisse" },
  { to: "mobile", label: "Mobile money" },
  { to: "reglages", label: "Réglages" },
  { to: "appareils", label: "Appareils" },
];

export function Manager() {
  const { state } = useApp();
  const tabs = state.mode === "remote" ? TABS.filter((t) => (t.to !== "menu" || ["admin", "manager"].includes(state.user.role)) && (!["equipe", "reglages"].includes(t.to) || ["admin", "manager"].includes(state.user.role)) && (t.to !== "appareils" || state.user.role === "admin")) : TABS.filter((t) => t.to !== "appareils");
  return (
    <div className="flex h-full flex-col lg:flex-row">
      {/* ordinateur : menu à gauche ; téléphone : menu horizontal qui défile en haut */}
      <nav className="hidden shrink-0 gap-1 overflow-x-auto bg-white p-2 shadow lg:flex lg:w-52 lg:flex-col lg:space-y-1 lg:overflow-visible lg:p-3">
        {tabs.map((t) => (
          <NavLink key={t.to} to={`/gestion/${t.to}`} end={t.to === ""} className={({ isActive }) => `block shrink-0 whitespace-nowrap rounded-lg px-3 py-2 font-semibold ${isActive ? "bg-brand text-white" : "hover:bg-stone-100"}`}>
            {t.label}
            {t.to === "fermetures" && state.pendingClosures + (state.pendingApprovals ?? 0) > 0 && <span className="ml-2 rounded-full bg-[#FEF3C7] px-2 py-0.5 text-xs font-bold text-[#92400E]">{state.pendingClosures + (state.pendingApprovals ?? 0)}</span>}
          </NavLink>
        ))}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto p-3 md:p-5">
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="direct" element={<LivePage />} />
          <Route path="sessions" element={<SessionsPage />} />
          <Route path="tickets" element={<TicketsAdminPage />} />
          <Route path="achats" element={<PurchasesPage />} />
          <Route path="fournisseurs" element={<SuppliersPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="journal" element={<ActivityPage />} />
          <Route path="fournisseurs/:id" element={<SuppliersPage />} />
          <Route path="stock" element={<StockPage />} />
          <Route path="menu" element={<MenuPage />} />
          <Route path="equipe" element={<TeamPage />} />
          <Route path="fermetures" element={<ClosuresHub />} />
          <Route path="z" element={<Navigate to="/gestion/fermetures" replace />} />
          <Route path="mobile" element={<MobilePage />} />
          <Route path="reglages" element={<SettingsPage />} />
          {state.mode === "remote" && <Route path="compte" element={<AccountPage />} />}
          {state.mode === "remote" && state.user.role === "admin" && <Route path="appareils" element={<DevicesPage />} />}
        </Routes>
        <PoweredBy className="mt-8 pb-2" />
      </div>
    </div>
  );
}

function useLoad<T>(path: string, poll = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [path]);
  useEffect(() => {
    void load();
    // actualisation automatique : sur le site en ligne, les ventes et réglages apparaissent sans changer de page
    if (!poll) return;
    const t = setInterval(() => document.visibilityState === "visible" && void load(), remoteConfig() ? 6000 : 8000);
    return () => clearInterval(t);
  }, [load, poll]);
  useLive(() => poll && void load());
  return { data, error, reload: load };
}

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="rounded-xl bg-white p-4 shadow-sm">
    <h3 className="mb-2 font-bold text-stone-700">{title}</h3>
    {children}
  </section>
);

interface Summary {
  businessDay: string;
  tickets: number;
  total: number;
  average: number;
  vatCollected: number;
  cancelled: number;
  discounts: number;
  refunds: { count: number; amount: number };
  net: number;
  byMethod: { method: string; provider: string | null; count: number; amount: number }[];
  byChannel: { channel: string; tickets: number; total: number }[];
  byHour: { hour: number; tickets: number; total: number }[];
  topItems: { itemId: string; name: string; qty: number; revenue: number }[];
  topSupplements: { itemId: string; name: string; qty: number; revenue: number }[];
}

const METHOD: Record<string, string> = { cash: "Espèces", wave: "Wave", orange_money: "Orange Money", card: "Carte" };
const METHOD_COLOR: Record<string, string> = { cash: "#2F2B2A", wave: "#1D9BF0", orange_money: "#F97316", card: "#A8A29E" };
const CHANNEL: Record<string, string> = { counter: "Comptoir", phone: "Téléphone", delivery: "Livraison" };
const MOVE_KIND: Record<string, string> = { receipt: "Réceptions", sale: "Ventes", sale_restock: "Remises en stock", sale_waste: "Pertes (remboursement)", waste: "Pertes", adjustment: "Ajustements", transfer_out: "Transferts (sortie)", transfer_in: "Transferts (entrée)" };

interface Analytics {
  day: string;
  days: string[];
  range: string;
  summary: Summary;
  previous?: { net: number; tickets: number; average: number };
  usage?: { itemId: string; name: string; unit: string; qty: number }[];
  movements?: { kind: string; count: number }[];
  lowStock: { itemId: string; name: string; qty: number; min: number }[];
  stockLevels?: { out: number; below: number };
}

function Dashboard() {
  const [day, setDay] = useState<string | null>(null);
  const [range, setRange] = useState<"day" | "week" | "month">("day");
  const [hour, setHour] = useState<number | null>(null);
  const qs = new URLSearchParams({ ...(day && range === "day" ? { day } : {}), ...(range !== "day" ? { range } : {}) }).toString();
  const { data, error } = useLoad<Analytics>(`/manager/summary${qs ? `?${qs}` : ""}`);
  if (!data) return <ErrorBanner error={error} />;
  const s = data.summary;
  const maxHour = Math.max(1, ...s.byHour.map((h) => h.total));
  const peak = s.byHour.reduce<(typeof s.byHour)[number] | null>((m, h) => (!m || h.total > m.total ? h : m), null);
  const selHour = s.byHour.find((h) => h.hour === hour) ?? null;
  const delta = data.previous && data.previous.net > 0 ? Math.round(((s.net - data.previous.net) / data.previous.net) * 100) : null;
  const compare = range === "day" ? "la veille" : range === "week" ? "les 7 jours précédents" : "les 30 jours précédents";
  const payTotal = Math.max(1, s.byMethod.reduce((n, m) => n + m.amount, 0));
  const topMax = Math.max(1, ...s.topItems.map((i) => i.revenue));
  const usageMax = Math.max(1, ...(data.usage ?? []).map((u) => u.qty));
  const levels = data.stockLevels ?? { out: data.lowStock.filter((l) => l.qty <= 0).length, below: data.lowStock.filter((l) => l.qty > 0).length };
  const pay = (m: Summary["byMethod"][number]) => m.provider ?? m.method;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Tableau de bord</h1>
        {range === "day" && (
          <select aria-label="Journée" className="rounded-lg border p-2" value={data.day} onChange={(e) => setDay(e.target.value)}>
            {[...new Set([data.day, ...data.days])].map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        )}
        <div role="group" aria-label="Période" className="ml-auto flex gap-0.5 rounded-xl bg-stone-200 p-[3px]">
          {([["day", "Jour"], ["week", "7 j"], ["month", "Mois"]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={range === k} onClick={() => (setRange(k), setHour(null))} className={`h-9 rounded-lg px-3 text-sm font-semibold ${range === k ? "bg-white shadow" : "text-stone-600"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <section aria-label="Chiffre d’affaires" className="rounded-2xl bg-ink p-4 text-white">
        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="text-sm text-stone-300">Chiffre d'affaires</div>
            <div className="text-4xl font-black" data-testid="kpi-Chiffre d'affaires">
              {fcfa(s.net)}
            </div>
          </div>
          {delta !== null && <span className={`rounded-full px-3 py-1 text-sm font-bold ${delta >= 0 ? "bg-green-900 text-green-100" : "bg-red-900 text-red-100"}`}>{delta >= 0 ? "▲ +" : "▼ "}{delta} %</span>}
        </div>
        {delta !== null && <div className="mt-1 text-xs text-stone-300">vs {compare} ({fcfa(data.previous!.net)})</div>}
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
          {[
            ["Tickets", String(s.tickets)],
            ["Ticket moyen", fcfa(s.average)],
            ["TVA collectée", fcfa(s.vatCollected)],
            ["Annulations", String(s.cancelled)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl bg-stone-700/60 p-2.5">
              <div className="text-xs text-stone-300">{k}</div>
              <div className="text-xl font-bold" data-testid={`kpi-${k}`}>
                {v}
              </div>
            </div>
          ))}
        </div>
      </section>
      {levels.out + levels.below > 0 && (
        <NavLink to="stock" className="flex items-center gap-3 rounded-2xl bg-amber-100 px-4 py-3 text-amber-950" data-testid="stock-alert">
          <span aria-hidden>⚠</span>
          <span className="flex-1">
            <span className="block font-bold">{levels.out + levels.below} alerte{levels.out + levels.below > 1 ? "s" : ""} stock</span>
            <span className="block text-sm">{levels.out} épuisé{levels.out > 1 ? "s" : ""} · {levels.below} sous le minimum</span>
          </span>
          <span aria-hidden>›</span>
        </NavLink>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card title="Ventes par heure">
          {s.byHour.length ? (
            <>
              <div className="mb-2 rounded-lg bg-stone-100 px-3 py-2 text-sm">
                {selHour ? (
                  <><span className="text-stone-500">{selHour.hour}h – {selHour.hour + 1}h</span> <strong>{fcfa(selHour.total)} · {selHour.tickets} ticket{selHour.tickets > 1 ? "s" : ""}</strong></>
                ) : (
                  <span className="text-stone-500">Pic : <strong className="text-ink">{peak ? `${peak.hour}h–${peak.hour + 1}h` : "–"}</strong> · touchez une barre pour le détail</span>
                )}
              </div>
              <div className="flex h-36 items-end gap-1 border-b border-stone-300">
                {s.byHour.map((h) => (
                  <button key={h.hour} type="button" aria-pressed={hour === h.hour} aria-label={`${h.hour} h : ${fcfa(h.total)}, ${h.tickets} tickets`} onClick={() => setHour(hour === h.hour ? null : h.hour)} className="flex h-full max-w-14 flex-1 items-end">
                    <span className={`block w-full rounded-t-md ${hour === h.hour ? "bg-brand outline outline-2 outline-ink" : "bg-brand/40"}`} style={{ height: `${Math.max(3, (h.total / maxHour) * 100)}%` }} />
                  </button>
                ))}
              </div>
              <div className="mt-1 flex gap-1">
                {s.byHour.map((h) => (
                  <span key={h.hour} className={`max-w-14 flex-1 text-center text-xs ${hour === h.hour ? "font-bold" : "text-stone-500"}`}>
                    {h.hour}h
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p className="text-sm text-stone-500">Aucune vente.</p>
          )}
        </Card>
        <Card title="Encaissements">
          {s.byMethod.length ? (
            <>
              <div aria-hidden className="mb-2 flex h-3.5 gap-0.5 overflow-hidden rounded-full">
                {s.byMethod.map((m) => (
                  <span key={`${m.method}${m.provider}`} style={{ width: `${(m.amount / payTotal) * 100}%`, background: METHOD_COLOR[pay(m)] ?? "#78716C" }} />
                ))}
              </div>
              {s.byMethod.map((m) => (
                <div key={`${m.method}${m.provider}`} className="flex items-center gap-2 border-b border-stone-100 py-2 text-sm last:border-0">
                  <span aria-hidden className="h-3 w-3 rounded" style={{ background: METHOD_COLOR[pay(m)] ?? "#78716C" }} />
                  <span className="flex-1 font-semibold">{METHOD[pay(m)] ?? pay(m)}</span>
                  <span className="whitespace-nowrap text-stone-500">{m.count} · {Math.round((m.amount / payTotal) * 100)} %</span>
                  <span className="min-w-20 text-right font-bold">{fcfa(m.amount)}</span>
                </div>
              ))}
            </>
          ) : (
            <p className="text-sm text-stone-500">Aucune vente.</p>
          )}
        </Card>
        <Card title="Les plus vendus">
          <ol className="space-y-2 text-sm">
            {s.topItems.map((i, n) => (
              <li key={i.itemId}>
                <div className="flex items-baseline gap-2">
                  <span className="w-4 font-bold text-stone-500">{n + 1}</span>
                  <span className="flex-1 truncate font-semibold">{i.name}</span>
                  <span className="text-stone-500">× {i.qty}</span>
                  <span className="min-w-20 text-right font-bold">{fcfa(i.revenue)}</span>
                </div>
                <span aria-hidden className="ml-6 mt-1 block h-1.5 rounded-full bg-stone-100"><span className={`block h-full rounded-full ${n === 0 ? "bg-brand" : "bg-brand/40"}`} style={{ width: `${(i.revenue / topMax) * 100}%` }} /></span>
              </li>
            ))}
            {!s.topItems.length && <li className="text-stone-500">Aucune vente.</li>}
          </ol>
        </Card>
        <Card title="Ingrédients les plus utilisés">
          <ol className="space-y-2 text-sm" data-testid="usage">
            {(data.usage ?? []).map((u, n) => (
              <li key={u.itemId}>
                <div className="flex items-baseline gap-2">
                  <span className="flex-1 truncate font-semibold">{u.name}</span>
                  <span className="font-bold">{num(u.qty)} {u.unit}</span>
                </div>
                <span aria-hidden className="mt-1 block h-1.5 rounded-full bg-stone-100"><span className={`block h-full rounded-full ${n === 0 ? "bg-amber-600" : "bg-amber-300"}`} style={{ width: `${(u.qty / usageMax) * 100}%` }} /></span>
              </li>
            ))}
            {!(data.usage ?? []).length && <li className="text-stone-500">Aucune consommation sur la période.</li>}
          </ol>
        </Card>
        <Card title="Canaux de vente">
          <div className="space-y-1 text-sm">
            {s.byChannel.map((c) => (
              <div key={c.channel} className="flex justify-between">
                <span>{CHANNEL[c.channel] ?? c.channel}</span>
                <strong>{c.tickets} · {fcfa(c.total)}</strong>
              </div>
            ))}
            {!s.byChannel.length && <p className="text-stone-500">Aucune vente.</p>}
          </div>
        </Card>
        <Card title="Suppléments les plus demandés">
          <ol className="space-y-1 text-sm">
            {s.topSupplements.map((i) => (
              <li key={i.itemId} className="flex justify-between">
                <span>{i.name}</span>
                <span className="font-semibold">× {i.qty} · {fcfa(i.revenue)}</span>
              </li>
            ))}
            {!s.topSupplements.length && <li className="text-stone-500">Aucun supplément vendu.</li>}
          </ol>
        </Card>
        <Card title="Mouvements de stock">
          {(data.movements ?? []).length ? (
            <div className="space-y-1 text-sm" data-testid="move-kinds">
              {(data.movements ?? []).map((m) => (
                <div key={m.kind} className="flex justify-between">
                  <span>{MOVE_KIND[m.kind] ?? m.kind}</span>
                  <strong>{m.count}</strong>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-stone-500">Aucun mouvement sur la période.</p>
          )}
        </Card>
      </div>
    </div>
  );
}

interface StockRow {
  id: string;
  name: string;
  kind: string;
  baseUnit: string;
  qty: number;
  value: number;
  below: boolean;
  minQty?: number;
  purchaseUnitName?: string;
  purchaseUnitFactor?: number;
  blockWhenOut?: boolean;
}

const KIND_PLURAL: Record<string, string> = { ingredient: "Ingrédients", resold: "Produits revendus", semi_finished: "Semi-finis", packaging: "Emballages" };
const KIND_LABEL: Record<string, string> = { ingredient: "Ingrédient", resold: "Produit revendu", semi_finished: "Semi-fini", packaging: "Emballage" };

function StockPage() {
  const { data, error, reload } = useLoad<{ items: StockRow[] }>("/manager/stock");
  const [receiving, setReceiving] = useState(false);
  const [wasting, setWasting] = useState<StockRow | null>(null);
  const [editing, setEditing] = useState<StockRow | "new" | null>(null);
  const [removing, setRemoving] = useState<StockRow | null>(null);
  const app = useApp().state;
  const canEdit = app.mode === "remote" ? ["admin", "manager"].includes(app.user.role) : !app.catalogOnline;
  const wide = useMedia("(min-width: 640px)");
  const [tab, setTab] = useState<"items" | "moves" | "inventory">("items");
  const [q, setQ] = useState("");
  const [kindF, setKindF] = useState<string>("all");
  const [stateF, setStateF] = useState<"all" | "below" | "out" | "ok">("all");
  const [sheet, setSheet] = useState<StockRow | null>(null);
  const [focusId, setFocusId] = useState("");
  const [page, setPage] = useState(0);
  // nouveau filtre ou nouvelle recherche : retour à la première page
  useEffect(() => setPage(0), [q, kindF, stateF]);
  if (!data) return <ErrorBanner error={error} />;
  const levelOf = (i: StockRow): "out" | "below" | "ok" => (i.qty <= 0 ? "out" : i.below ? "below" : "ok");
  const counts = { below: 0, out: 0, ok: 0 };
  for (const i of data.items) counts[levelOf(i)] += 1;
  const total = data.items.reduce((s, i) => s + i.value, 0);
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const kinds = Object.keys(KIND_LABEL).filter((k) => data.items.some((i) => i.kind === k));
  const RANK = { out: 0, below: 1, ok: 2 };
  const shown = data.items
    .filter((i) => (kindF === "all" || i.kind === kindF) && (stateF === "all" || levelOf(i) === stateF) && norm(i.name).includes(norm(q.trim())))
    .sort((a, b) => RANK[levelOf(a)] - RANK[levelOf(b)] || a.name.localeCompare(b.name, "fr"));
  const PAGE = 25;
  const at = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE) - 1)); // la liste a rétréci (article supprimé…) : dernière page existante
  const pageRows = shown.slice(at * PAGE, (at + 1) * PAGE);
  const filtered = q.trim() !== "" || kindF !== "all" || stateF !== "all";
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-2xl font-bold">Stock</h1>
        <span className="text-stone-500">Valeur : {fcfa(total)}</span>
        <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
          {canEdit && (
            <Btn tone="neutral" className="flex-1 whitespace-nowrap sm:flex-none" onClick={() => setEditing("new")}>
              + Nouvel article
            </Btn>
          )}
          <Btn tone="primary" className="flex-1 sm:flex-none" onClick={() => setReceiving(true)}>
            Réception de marchandises
          </Btn>
        </div>
      </div>
      <div className="mb-3 flex flex-wrap gap-2" role="tablist">
        {([["items", "Articles"], ["moves", "Mouvements"], ["inventory", "Inventaire"]] as const).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => (setTab(k), setFocusId(""))} className={`rounded-full border px-4 py-2 text-sm font-semibold ${tab === k ? "border-brand bg-brand text-white" : "border-stone-200 bg-white"}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === "items" && data.items.length > 0 && (
        <div role="group" aria-label="Filtrer par niveau" className="mb-3 grid grid-cols-3 gap-2" data-testid="stock-levels">
          {([["below", "Sous le minimum", counts.below, "bg-amber-100 text-amber-900 border-amber-900"], ["out", "Épuisés", counts.out, "bg-red-100 text-red-900 border-red-900"], ["ok", "En stock", counts.ok, "bg-green-100 text-green-900 border-green-900"]] as const).map(([k, label, n, cls]) => (
            <button key={k} type="button" aria-pressed={stateF === k} onClick={() => setStateF(stateF === k ? "all" : k)} className={`flex min-h-16 flex-col items-start justify-center rounded-2xl border-2 px-3 py-2 text-left ${cls} ${stateF === k ? "" : "border-transparent"}`}>
              <span className="text-2xl font-bold leading-none">{n}</span>
              <span className="text-xs font-semibold leading-tight">{label}</span>
            </button>
          ))}
        </div>
      )}
      {tab === "items" && data.items.length > 0 && (
        <div className="mb-3 space-y-2" data-testid="stock-filters">
          <input type="search" aria-label="Chercher dans le stock" placeholder="Rechercher un article…" value={q} onChange={(e) => setQ(e.target.value)} className="h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrer par type">
            {(["all", ...kinds] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kindF === k} onClick={() => setKindF(k)} className={`rounded-full px-3 py-2 text-sm font-semibold ${kindF === k ? "bg-stone-900 text-white" : "bg-white hover:bg-stone-100"}`}>
                {k === "all" ? "Tous" : (KIND_PLURAL[k] ?? KIND_LABEL[k])}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-sm text-stone-500" data-testid="stock-count">
            {shown.length} article{shown.length > 1 ? "s" : ""} sur {data.items.length}
            {filtered && (
              <button type="button" className="font-semibold text-brand" onClick={() => (setQ(""), setKindF("all"), setStateF("all"))}>
                Tout réinitialiser
              </button>
            )}
          </div>
        </div>
      )}
      {tab === "moves" ? (
        <MovementsPanel key={focusId} initialItem={focusId} />
      ) : tab === "inventory" ? (
        <InventoryPanel onDone={() => void reload()} />
      ) : !data.items.length ? (
        <p className="rounded-xl bg-white px-4 py-8 text-center text-sm text-stone-500 shadow-sm">Aucun article de stock pour le moment. Ajoutez-en un avec « + Nouvel article ».</p>
      ) : shown.length === 0 ? (
        <p className="rounded-xl bg-white px-4 py-8 text-center text-sm text-stone-500 shadow-sm" data-testid="stock-empty">Aucun article ne correspond à la recherche.</p>
      ) : !wide ? (
        <div className="space-y-1.5" data-testid="stock-cards">
          {pageRows.map((i) => {
            const lv = levelOf(i);
            const pct = Math.min(100, Math.round((i.qty / Math.max(1, (i.minQty ?? 0) * 2 || i.qty || 1)) * 100));
            return (
              <div key={i.id} className="flex items-center gap-1 rounded-2xl border border-stone-200 bg-white py-1 pl-3.5 pr-1">
                <button type="button" onClick={() => setSheet(i)} className="flex min-w-0 flex-1 flex-col gap-1.5 py-2 text-left">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold">{i.name}</span>
                    <span className="shrink-0 text-lg font-bold" data-testid={`stock-${i.id}`}>
                      {num(i.qty)} {i.baseUnit}
                    </span>
                  </span>
                  <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-stone-100">
                    <span className={`block h-full rounded-full ${lv === "out" ? "bg-red-600" : lv === "below" ? "bg-amber-600" : "bg-green-600"}`} style={{ width: `${lv === "out" ? 0 : Math.max(4, pct)}%` }} />
                  </span>
                  <span className="flex items-center justify-between gap-2 text-[13px] text-stone-600">
                    <span className="truncate">
                      {KIND_LABEL[i.kind] ?? i.kind} · {fcfa(i.value)}
                    </span>
                    {lv === "out" ? <span className="shrink-0 rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-900">Épuisé</span> : lv === "below" ? <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">Sous le min. ({num(i.minQty ?? 0)} {i.baseUnit})</span> : i.minQty ? <span className="shrink-0">Min. {num(i.minQty)} {i.baseUnit}</span> : null}
                  </span>
                </button>
                <button type="button" aria-label={`Actions pour ${i.name}`} onClick={() => setSheet(i)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-stone-600">
                  <MoreVertical size={20} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
      <div className="overflow-x-auto rounded-xl bg-white shadow-sm"><table className="w-full overflow-hidden rounded-xl bg-white text-sm shadow-sm">
        <thead className="bg-stone-100 text-left">
          <tr>
            <th className="p-2">Article</th>
            <th className="p-2 text-right">Quantité</th>
            <th className="p-2 text-right">Minimum</th>
            <th className="p-2 text-right">Valeur</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {pageRows.map((i) => (
            <tr key={i.id} className={`border-t ${i.below ? "bg-red-50" : ""}`}>
              <td className="p-2 font-medium">{i.name} <span aria-hidden className="ml-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-normal text-stone-600">{KIND_LABEL[i.kind] ?? i.kind}</span></td>
              <td className="p-2 text-right" data-testid={`stock-${i.id}`}>
                {num(i.qty)} {i.baseUnit}
              </td>
              <td className="p-2 text-right text-stone-500">{i.minQty ? num(i.minQty) : "–"}</td>
              <td className="p-2 text-right">{fcfa(i.value)}</td>
              <td className="p-2 text-right">
                <Btn tone="ghost" className="!px-2 !py-1 text-sm" onClick={() => setWasting(i)}>
                  Déclarer une perte
                </Btn>
                {canEdit && (
                  <>
                    <Btn tone="ghost" className="ml-1 !px-2 !py-1 text-sm" aria-label={`Modifier ${i.name}`} onClick={() => setEditing(i)}>
                      Modifier
                    </Btn>
                    <Btn tone="ghost" className="ml-1 !px-2 !py-1 text-sm text-brand" aria-label={`Supprimer ${i.name}`} onClick={() => setRemoving(i)}>
                      Supprimer
                    </Btn>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      )}
      {tab === "items" && <Pager page={at} size={PAGE} total={shown.length} onPage={setPage} />}
      {sheet && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/45" role="dialog" aria-label={`Actions pour ${sheet.name}`}>
          <button type="button" aria-label="Fermer" className="flex-1" onClick={() => setSheet(null)} />
          <div className="space-y-2 rounded-t-3xl bg-white px-4 pb-6 pt-3">
            <span aria-hidden className="mx-auto block h-1 w-10 rounded-full bg-stone-300" />
            <div className="flex items-baseline justify-between gap-3 pt-1">
              <div className="min-w-0">
                <div className="truncate text-xl font-bold">{sheet.name}</div>
                <div className="text-sm text-stone-600">{sheet.minQty ? `Minimum ${num(sheet.minQty)} ${sheet.baseUnit} · ` : ""}valeur {fcfa(sheet.value)}</div>
              </div>
              <div className="shrink-0 text-xl font-bold">{num(sheet.qty)} {sheet.baseUnit}</div>
            </div>
            <Btn tone="neutral" className="!h-13 w-full !justify-start" onClick={() => (setFocusId(sheet.id), setSheet(null), setReceiving(true))}>Entrée de stock</Btn>
            {canEdit && <Btn tone="neutral" className="!h-13 w-full !justify-start" onClick={() => (setEditing(sheet), setSheet(null))}>Modifier l’article</Btn>}
            <Btn tone="neutral" className="!h-13 w-full !justify-start" onClick={() => (setFocusId(sheet.id), setSheet(null), setTab("moves"))}>Voir les mouvements</Btn>
            <Btn tone="neutral" className="!h-13 w-full !justify-start !text-red-700" onClick={() => (setWasting(sheet), setSheet(null))}>Déclarer une perte</Btn>
          </div>
        </div>
      )}
      {receiving && <ReceiveDialog items={data.items} initialId={focusId} onClose={() => (setReceiving(false), setFocusId(""))} onDone={() => (setReceiving(false), void reload())} />}
      {editing && <StockItemDialog item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={() => (setEditing(null), void reload())} onRemove={(r) => (setEditing(null), setRemoving(r))} />}
      {removing && <RemoveStockDialog item={removing} onClose={() => setRemoving(null)} onDone={() => (setRemoving(null), void reload())} />}
      {wasting && <WasteDialog item={wasting} onClose={() => setWasting(null)} onDone={() => (setWasting(null), void reload())} />}
    </div>
  );
}

function StockItemDialog({ item, onClose, onDone, onRemove }: { item: StockRow | null; onClose: () => void; onDone: () => void; onRemove: (i: StockRow) => void }) {
  const [name, setName] = useState(item?.name ?? "");
  const [kind, setKind] = useState(item?.kind ?? "ingredient");
  const [baseUnit, setBaseUnit] = useState(item?.baseUnit ?? "g");
  const [minQty, setMinQty] = useState(item?.minQty ? String(item.minQty) : "");
  const [puName, setPuName] = useState(item?.purchaseUnitName ?? "");
  const [puFactor, setPuFactor] = useState(item?.purchaseUnitName && item.purchaseUnitFactor ? String(item.purchaseUnitFactor) : "");
  const [block, setBlock] = useState(item?.blockWhenOut ?? false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      const b = { name: name.trim(), kind, baseUnit, minQty: Number(minQty || 0), purchaseUnitName: puName.trim(), purchaseUnitFactor: Number(puFactor || 1), blockWhenOut: block };
      if (item) await api(`/manager/stock/items/${item.id}`, { method: "PUT", body: b });
      else await api("/manager/stock/items", { body: b });
      onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title={item ? `Modifier ${item.name}` : "Nouvel article de stock"} onClose={onClose}>
      <ReqNote />
      <label className="mt-2 block text-sm font-medium">
        Nom<Req />
        <input aria-label="Nom de l'article" className="mt-1 w-full rounded-lg border p-3" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="block text-sm font-medium">
          Type<Req />
          <select aria-label="Type d'article" className="mt-1 w-full rounded-lg border p-3" value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(KIND_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-medium">
          Unité<Req />
          <select aria-label="Unité de base" className="mt-1 w-full rounded-lg border p-3" value={baseUnit} onChange={(e) => setBaseUnit(e.target.value)}>
            <option value="g">g (grammes)</option>
            <option value="ml">ml (millilitres)</option>
            <option value="pc">pc (pièces)</option>
          </select>
        </label>
      </div>
      <label className="mt-3 block text-sm font-medium">
        Seuil minimum (alerte sous ce niveau, en {baseUnit})
        <input aria-label="Seuil minimum" inputMode="numeric" className="mt-1 w-full rounded-lg border p-3" value={minQty} onChange={(e) => setMinQty(e.target.value.replace(/\D/g, ""))} />
      </label>
      <div className="mt-3 grid grid-cols-2 items-end gap-3">
        <label className="block text-sm font-medium">
          Unité d'achat (facultatif)
          <input aria-label="Unité d'achat" placeholder="Carton, sac…" className="mt-1 w-full rounded-lg border p-3" value={puName} onChange={(e) => setPuName(e.target.value)} />
        </label>
        <label className="block text-sm font-medium">
          {puName.trim() ? `Un(e) ${puName.trim().toLowerCase()} contient combien de ${baseUnit} ?` : `Contenu de l'unité d'achat (en ${baseUnit})`}
          <input aria-label="Contenu de l'unité d'achat" inputMode="numeric" disabled={!puName.trim()} className="mt-1 w-full rounded-lg border p-3 disabled:bg-stone-100" value={puFactor} onChange={(e) => setPuFactor(e.target.value.replace(/\D/g, ""))} />
        </label>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
        Bloquer la vente en cas de rupture
      </label>
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={!name.trim()} onClick={() => void save()}>
        {item ? "Enregistrer" : "Ajouter l'article"}
      </Btn>
      {item && (
        <button type="button" className="mt-3 w-full text-center text-sm font-semibold text-brand" onClick={() => onRemove(item)}>
          Supprimer cet article
        </button>
      )}
    </Modal>
  );
}

function RemoveStockDialog({ item, onClose, onDone }: { item: StockRow; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    try {
      await api(`/manager/stock/items/${item.id}`, { method: "DELETE" });
      onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title={`Supprimer ${item.name} ?`} onClose={onClose}>
      <p className="text-sm text-stone-600">L'article disparaît des listes. Son historique (réceptions, pertes, ventes) est conservé pour les comptes. Possible seulement si le stock est à zéro et s'il n'est dans aucune recette.</p>
      <ErrorBanner error={error} />
      <div className="mt-4 flex gap-2">
        <Btn tone="ghost" className="flex-1" onClick={onClose}>
          Annuler
        </Btn>
        <Btn tone="danger" className="flex-1" onClick={() => void go()}>
          Supprimer
        </Btn>
      </div>
    </Modal>
  );
}

function ReceiveDialog({ items, initialId, onClose, onDone }: { items: StockRow[]; initialId?: string; onClose: () => void; onDone: () => void }) {
  const [itemId, setItemId] = useState(initialId ?? items[0]?.id ?? "");
  const [qty, setQty] = useState("");
  const [cost, setCost] = useState("");
  const [dlc, setDlc] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api("/manager/stock/receive", { body: { lines: [{ itemId, qty: Number(qty), totalCost: Number(cost), ...(dlc ? { dlc } : {}) }] } });
      onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title="Réception de marchandises" onClose={onClose}>
      <div className="block text-sm font-medium">
        <span aria-hidden>Article</span>
        <div className="mt-1">
          <ItemPicker label="Article" items={items.map((i) => ({ id: i.id, name: i.name, hint: i.baseUnit }))} value={itemId} onChange={setItemId} placeholder={null} className="w-full rounded-lg border p-3" />
        </div>
      </div>
      <label className="mt-3 block text-sm font-medium">
        Quantité reçue (en unité de base)
        <input inputMode="numeric" className="mt-1 w-full rounded-lg border p-3" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} />
      </label>
      <label className="mt-3 block text-sm font-medium">
        Coût total payé (FCFA)
        <input inputMode="numeric" className="mt-1 w-full rounded-lg border p-3" value={cost} onChange={(e) => setCost(e.target.value.replace(/\D/g, ""))} />
      </label>
      <label className="mt-3 block text-sm font-medium">
        Date limite (DLC), si le produit en a une
        <DateField label="Date limite (DLC)" min={new Date().toISOString().slice(0, 10)} value={dlc} onChange={setDlc} />
      </label>
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={!qty || !cost} onClick={() => void save()}>
        Enregistrer la réception
      </Btn>
    </Modal>
  );
}

const WASTE: [string, string][] = [
  ["expired", "Périmé"],
  ["breakage", "Casse"],
  ["prep_error", "Erreur de préparation"],
  ["suspected_theft", "Vol suspecté"],
  ["gift", "Offert"],
  ["staff_meal", "Repas du personnel"],
  ["kitchen_use", "Sortie cuisine"],
  ["other", "Autre"],
];

function WasteDialog({ item, onClose, onDone }: { item: StockRow; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("expired");
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api("/manager/stock/waste", { body: { itemId: item.id, qty: Number(qty), reason } });
      onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title={`Perte : ${item.name}`} onClose={onClose}>
      <label className="block text-sm font-medium">
        Quantité perdue ({item.baseUnit})
        <input inputMode="numeric" className="mt-1 w-full rounded-lg border p-3" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} />
      </label>
      <label className="mt-3 block text-sm font-medium">
        Motif
        <select className="mt-1 w-full rounded-lg border p-3" value={reason} onChange={(e) => setReason(e.target.value)}>
          {WASTE.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <ErrorBanner error={error} />
      <Btn tone="danger" className="mt-4 w-full" disabled={!qty} onClick={() => void save()}>
        Enregistrer la perte
      </Btn>
    </Modal>
  );
}

/** Un seul écran : en haut les fermetures à valider, dessous les clôtures Z (statistiques, liste, détail). */
function ClosuresHub() {
  const { state } = useApp();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <div className="-mb-4">
        <h1 className="text-3xl font-bold leading-none">Contrôle de caisse</h1>
        <p className="mt-1 text-[13px] text-stone-500">Demandes de la caisse et clôtures (Z)</p>
      </div>
      <PendingApprovals />
      {state.pendingClosures > 0 && (
      <section aria-labelledby="to-validate">
          <div className="mb-3 flex flex-wrap items-center gap-1">
            <h2 id="to-validate" className="text-xl font-semibold">
              Fermetures à valider
              {state.pendingClosures > 0 && <span className="ml-2 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 align-middle text-sm font-bold text-[#92400E]">{state.pendingClosures}</span>}
            </h2>
            <Help title="À quoi ça sert ?">Chaque fermeture de caisse doit être validée par un manager. Le Z (avec son numéro) est créé à la validation.</Help>
          </div>
          <ClosuresList />
        </section>
      )}
      <PendingRefunds />
      <PendingMovements />
      <ZPage />
    </div>
  );
}

interface PendingMovement {
  id: string;
  amount: number;
  reason: string;
  at: string;
  by: string;
  businessDay: string | null;
}

/** Sorties d'espèces enregistrées par les caissiers, en attente de la décision du gérant (valider ou rejeter avec un motif). */
function PendingMovements() {
  const { state } = useApp();
  const { data, error, reload } = useLoad<{ movements: PendingMovement[] }>("/manager/movements/pending");
  const [rejecting, setRejecting] = useState<PendingMovement | null>(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const remote = state.mode === "remote";
  useLive(() => void reload()); // une nouvelle dépense apparaît aussitôt, sans rafraîchir
  useEffect(() => {
    const t = setInterval(() => void reload(), remote ? 8000 : 5000);
    return () => clearInterval(t);
  }, [reload, remote]);
  const decide = async (m: PendingMovement, decision: "validated" | "rejected", why?: string) => {
    setErr(null);
    try {
      const r = await api<{ queued?: boolean }>(`/manager/movements/${m.id}/review`, { body: { decision, ...(why ? { reason: why } : {}) } });
      setMsg(r.queued ? "Décision envoyée à la caisse : elle sera appliquée à la prochaine synchronisation (environ une minute)." : null);
      setRejecting(null);
      setReason("");
      await reload();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  if (!data) return error ? <ErrorBanner error={error} /> : null;
  return (
    <section aria-labelledby="pending-movements" data-testid="pending-movements">
      <div className="mb-3 flex flex-wrap items-center gap-1">
        <h2 id="pending-movements" className="text-2xl font-bold">
          Sorties d'espèces à valider
          {data.movements.length > 0 && <span className="ml-2 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 align-middle text-sm font-bold text-[#92400E]">{data.movements.length}</span>}
        </h2>
        <Help title="À quoi ça sert ?">Les sorties sont déjà enregistrées : la validation ne bloque jamais la caisse. {remote ? "Vous pouvez décider à distance." : ""}</Help>
      </div>
      <ErrorBanner error={err} />
      {msg && <p role="status" className="mb-2 rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">{msg}</p>}
      {!data.movements.length && (
        <div role="status" className="flex items-center gap-3 rounded-2xl bg-green-100 p-3.5 text-green-800">
          <span aria-hidden>✔</span>
          <span><span className="block font-bold">Tout est à jour</span><span className="block text-[13px]">Aucune sortie d'espèces en attente.</span></span>
        </div>
      )}
      <ul className="space-y-2">
        {data.movements.map((m) => (
          <li key={m.id} data-testid="pending-movement" className="flex flex-col gap-2.5 rounded-2xl border border-stone-200 bg-white p-3.5">
            <div className="flex items-start gap-3">
              <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-amber-100 text-amber-900">💶</span>
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2 font-bold"><span>Sortie d'espèces</span><span className="whitespace-nowrap">{fcfa(m.amount)}</span></div>
                <div className="text-[13px] text-stone-600">{m.reason}</div>
                <div className="text-xs font-semibold">
                  {m.by} · {new Date(m.at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="h-11 rounded-[10px] border border-red-200 bg-white font-semibold text-red-700" onClick={() => (setRejecting(m), setReason(""))}>
                Rejeter
              </button>
              <button type="button" className="h-11 rounded-[10px] bg-green-800 font-bold text-white" onClick={() => void decide(m, "validated")}>
                Valider
              </button>
            </div>
          </li>
        ))}
      </ul>
      {rejecting && (
        <Modal
          title="Rejeter la dépense"
          onClose={() => setRejecting(null)}
          footer={
            <Btn tone="danger" disabled={!reason.trim()} onClick={() => void decide(rejecting, "rejected", reason.trim())}>
              Rejeter la dépense
            </Btn>
          }
        >
          <p className="mb-3 text-sm text-stone-600">
            {fcfa(rejecting.amount)} · {rejecting.reason} ({rejecting.by}). L'argent est déjà sorti du tiroir : la dépense reste comptée, mais elle est signalée comme rejetée.
          </p>
          <label className="block text-sm font-medium">
            Motif du rejet (obligatoire)
            <input aria-label="Motif du rejet" className="mt-1 w-full rounded-lg border p-3" value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        </Modal>
      )}
    </section>
  );
}

interface RefundRequest {
  id: string;
  ticketNumber: string;
  ticketTotal: number;
  reason: string;
  amount: number;
  partial: boolean;
  payments: { method: string; provider: string | null; amount: number }[];
  lines: { name: string; qty: number }[];
  requestedBy: string;
  at: string;
}
const PAY_LABEL: Record<string, string> = { cash: "Espèces", wave: "Wave", orange_money: "Orange Money", mobile_money: "Mobile money" };

/** Remboursements demandés par les caissiers sans manager sur place : le gérant valide (l'argent repart par les moyens de la vente) ou refuse. */
interface ApprovalRequest {
  id: string;
  label: string;
  details: string[];
  requestedBy: string;
  requestedAt: string;
}

/** Actions du caissier qui attendent le gérant (annulation, remise, tiroir sans vente…) : le caissier attend à la caisse, l'action se fait dès la validation. */
function PendingApprovals() {
  const { state } = useApp();
  const { data, error, reload } = useLoad<{ requests: ApprovalRequest[] }>("/approval-requests");
  const [refusing, setRefusing] = useState<ApprovalRequest | null>(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remote = state.mode === "remote";
  useLive(() => void reload());
  useEffect(() => {
    const t = setInterval(() => void reload(), remote ? 5000 : 3000);
    return () => clearInterval(t);
  }, [reload, remote]);
  const decide = async (r: ApprovalRequest, decision: "approved" | "refused", why?: string) => {
    setErr(null);
    setBusy(true);
    try {
      const res = await api<{ queued?: boolean }>(`/approval-requests/${r.id}/review`, { body: { decision, ...(why ? { reason: why } : {}) } });
      setMsg(decision === "approved" ? (res.queued ? `Validé : « ${r.label} » se fera à la caisse dans quelques secondes.` : `Validé : ${r.label}.`) : res.queued ? "Refus envoyé à la caisse." : "Demande refusée.");
      setRefusing(null);
      setReason("");
      await reload();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  if (!data) return error ? <ErrorBanner error={error} /> : null;
  return (
    <section aria-labelledby="pending-approvals" data-testid="pending-approvals">
      <div className="mb-3 flex flex-wrap items-center gap-1">
        <h2 id="pending-approvals" className="text-xl font-semibold">
          Demandes de la caisse
          {data.requests.length > 0 && <span className="ml-2 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 align-middle text-sm font-bold text-[#92400E]">{data.requests.length}</span>}
        </h2>
        <Help title="À quoi ça sert ?">Annulation, remise importante, tiroir ouvert sans vente… : le caissier demande votre accord depuis la caisse et attend. {remote ? "Vous décidez d'ici, à distance ; " : ""}l'action se fait toute seule à la caisse dès que vous validez.</Help>
      </div>
      <ErrorBanner error={err} />
      {msg && <p role="status" className="mb-2 rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">{msg}</p>}
      {!data.requests.length && (
        <div role="status" className="flex items-center gap-3 rounded-2xl bg-green-100 p-3.5 text-green-800">
          <span aria-hidden>✔</span>
          <span><span className="block font-bold">Tout est à jour</span><span className="block text-[13px]">Aucune demande de la caisse en attente.</span></span>
        </div>
      )}
      <ul className="space-y-2">
        {data.requests.map((r) => (
          <li key={r.id} data-testid="pending-approval" className="flex flex-col gap-2.5 rounded-2xl border-2 border-amber-300 bg-white p-3.5">
            <div className="min-w-0">
              <div className="font-bold">{r.label}</div>
              {r.details.map((d, i) => (
                <div key={i} className="text-[13px] text-stone-600">{d}</div>
              ))}
              <div className="mt-1 text-xs font-semibold">
                {r.requestedBy} · {new Date(r.requestedAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={busy} className="h-11 rounded-[10px] border border-red-200 bg-white font-semibold text-red-700" onClick={() => (setRefusing(r), setReason(""))}>
                Refuser
              </button>
              <button type="button" disabled={busy} className="h-11 rounded-[10px] bg-green-800 font-bold text-white" onClick={() => void decide(r, "approved")}>
                Valider
              </button>
            </div>
          </li>
        ))}
      </ul>
      {refusing && (
        <Modal
          title="Refuser la demande"
          onClose={() => setRefusing(null)}
          footer={
            <Btn tone="danger" disabled={!reason.trim() || busy} onClick={() => void decide(refusing, "refused", reason.trim())}>
              Refuser
            </Btn>
          }
        >
          <p className="mb-2 text-sm">{refusing.label} · {refusing.requestedBy}</p>
          <label className="block text-sm font-medium">
            Motif du refus (le caissier le verra)
            <input className="mt-1 w-full rounded-lg border p-2" value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        </Modal>
      )}
    </section>
  );
}

function PendingRefunds() {
  const { state } = useApp();
  const { data, error, reload } = useLoad<{ requests: RefundRequest[] }>("/refund-requests");
  const [refusing, setRefusing] = useState<RefundRequest | null>(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remote = state.mode === "remote";
  useLive(() => void reload());
  useEffect(() => {
    const t = setInterval(() => void reload(), remote ? 8000 : 5000);
    return () => clearInterval(t);
  }, [reload, remote]);
  const decide = async (r: RefundRequest, decision: "approved" | "refused", why?: string) => {
    setErr(null);
    setBusy(true);
    try {
      const res = await api<{ queued?: boolean; status?: string }>(`/refund-requests/${r.id}/review`, { body: { decision, ...(why ? { reason: why } : {}) } });
      setMsg(
        res.queued
          ? decision === "approved"
            ? `Validation envoyée à la caisse : le ticket ${r.ticketNumber} y sera remboursé et l'avoir imprimé dans quelques secondes.`
            : "Refus envoyé à la caisse."
          : decision === "approved"
            ? `Ticket ${r.ticketNumber} remboursé : ${fcfa(r.amount)}.`
            : "Remboursement refusé.",
      );
      setRefusing(null);
      setReason("");
      await reload();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  if (!data) return error ? <ErrorBanner error={error} /> : null;
  if (!data.requests.length) return null; // plus de validation des remboursements : ne restent que d'anciennes demandes
  return (
    <section aria-labelledby="pending-refunds" data-testid="pending-refunds">
      <div className="mb-3 flex flex-wrap items-center gap-1">
        <h2 id="pending-refunds" className="text-2xl font-bold">
          Remboursements à valider
          {data.requests.length > 0 && <span className="ml-2 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 align-middle text-sm font-bold text-[#92400E]">{data.requests.length}</span>}
        </h2>
        <Help title="À quoi ça sert ?">Un caissier sans manager à côté de lui envoie sa demande ici. À la validation, la caisse rembourse le client par les moyens de paiement de la vente et imprime l'avoir. {remote ? "Vous pouvez décider à distance." : ""}</Help>
      </div>
      <ErrorBanner error={err} />
      {msg && <p role="status" className="mb-2 rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">{msg}</p>}
      {!data.requests.length && (
        <div role="status" className="flex items-center gap-3 rounded-2xl bg-green-100 p-3.5 text-green-800">
          <span aria-hidden>✔</span>
          <span><span className="block font-bold">Tout est à jour</span><span className="block text-[13px]">Aucun remboursement en attente.</span></span>
        </div>
      )}
      <ul className="space-y-2">
        {data.requests.map((r) => (
          <li key={r.id} data-testid="pending-refund" className="flex flex-col gap-2.5 rounded-2xl border border-stone-200 bg-white p-3.5">
            <div className="flex items-start gap-3">
              <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-violet-100 text-violet-900">↩</span>
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2 font-bold">
                  <span>Ticket {r.ticketNumber}{r.partial ? " (en partie)" : ""}</span>
                  <span className="whitespace-nowrap">{fcfa(r.amount)}</span>
                </div>
                <div className="text-[13px] text-stone-600">{r.reason}</div>
                <div className="text-[13px] text-stone-600">{r.lines.map((l) => `${l.qty}× ${l.name}`).join(", ")}</div>
                <div className="mt-1 flex flex-wrap gap-1.5" data-testid="refund-request-methods">
                  {r.payments.map((p, i) => (
                    <span key={i} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-semibold">
                      {PAY_LABEL[p.provider ?? p.method] ?? p.provider ?? p.method} {fcfa(p.amount)}
                    </span>
                  ))}
                </div>
                <div className="mt-1 text-xs font-semibold">
                  {r.requestedBy} · {new Date(r.at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={busy} className="h-11 rounded-[10px] border border-red-200 bg-white font-semibold text-red-700" onClick={() => (setRefusing(r), setReason(""))}>
                Refuser
              </button>
              <button type="button" disabled={busy} className="h-11 rounded-[10px] bg-green-800 font-bold text-white" onClick={() => void decide(r, "approved")}>
                Valider le remboursement
              </button>
            </div>
          </li>
        ))}
      </ul>
      {refusing && (
        <Modal
          title="Refuser le remboursement"
          onClose={() => setRefusing(null)}
          footer={
            <Btn tone="danger" disabled={!reason.trim() || busy} onClick={() => void decide(refusing, "refused", reason.trim())}>
              Refuser le remboursement
            </Btn>
          }
        >
          <p className="mb-3 text-sm text-stone-600">
            Ticket {refusing.ticketNumber} · {fcfa(refusing.amount)} · {refusing.reason} ({refusing.requestedBy}). Rien ne sera rendu au client.
          </p>
          <label className="block text-sm font-medium">
            Motif du refus (obligatoire)
            <input aria-label="Motif du refus" className="mt-1 w-full rounded-lg border p-3" value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        </Modal>
      )}
    </section>
  );
}

function ZPage() {
  const { data, error } = useLoad<{ reports: { number: number; businessDay: string; createdAt: string; payload: { salesTotal?: number; variance?: number } }[] }>("/manager/z");
  const [lines, setLines] = useState<string[] | null>(null);
  const wide = useMedia("(min-width: 640px)");
  if (!data) return <ErrorBanner error={error} />;
  const open = async (n: number) => setLines((await api<{ lines: string[] }>(`/manager/z/${n}`)).lines);
  return (
    <div>
      <h2 className="mb-3 text-xl font-semibold">Clôtures de caisse (Z)</h2>
      {data.reports.length > 0 && (
        <dl data-testid="z-stats" className="mb-3 grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl bg-ink p-3.5 text-white">
          {[
            ["Clôtures", String(data.reports.length)],
            ["Ventes cumulées", fcfa(data.reports.reduce((n, r) => n + (r.payload.salesTotal ?? 0), 0))],
            ["Moyenne par clôture", fcfa(Math.round(data.reports.reduce((n, r) => n + (r.payload.salesTotal ?? 0), 0) / data.reports.length))],
            ["Écarts de caisse", `${data.reports.filter((r) => r.payload.variance).length} · ${fcfa(data.reports.reduce((n, r) => n + (r.payload.variance ?? 0), 0))}`],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-stone-300">{k}</dt>
              <dd className="mt-0.5 text-xl font-bold">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {!wide && (
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
          {data.reports.map((r) => {
            const v = r.payload.variance ?? 0;
            return (
              <button key={r.number} type="button" onClick={() => void open(r.number)} className="flex w-full items-center gap-3 border-b border-stone-100 px-3.5 py-3 text-left last:border-0">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F5F3EE] font-bold">Z{r.number}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{r.businessDay}</span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  <span className="whitespace-nowrap font-bold">{fcfa(r.payload.salesTotal ?? 0)}</span>
                  <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${v === 0 ? "bg-green-100 text-green-800" : v < 0 ? "bg-red-100 text-red-800" : "bg-blue-100 text-blue-800"}`}>{v === 0 ? "Caisse juste" : v < 0 ? `Manque ${fcfa(-v)}` : `Excédent ${fcfa(v)}`}</span>
                </span>
              </button>
            );
          })}
          {!data.reports.length && <p className="p-4 text-center text-stone-500">Aucune clôture pour l'instant.</p>}
        </div>
      )}
      {wide && (      <div className="overflow-x-auto rounded-xl bg-white shadow-sm"><table className="w-full overflow-hidden rounded-xl bg-white text-sm shadow-sm">
        <thead className="bg-stone-100 text-left">
          <tr>
            <th className="p-2">N°</th>
            <th className="p-2">Journée</th>
            <th className="p-2 text-right">Ventes</th>
            <th className="p-2 text-right">Écart</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.reports.map((r) => (
            <tr key={r.number} className="border-t">
              <td className="p-2">Z{r.number}</td>
              <td className="p-2">{r.businessDay}</td>
              <td className="p-2 text-right">{fcfa(r.payload.salesTotal ?? 0)}</td>
              <td className={`p-2 text-right ${r.payload.variance ? "font-bold text-red-700" : ""}`}>{fcfa(r.payload.variance ?? 0)}</td>
              <td className="p-2 text-right">
                <Btn tone="ghost" className="!px-2 !py-1" onClick={() => void open(r.number)}>
                  Voir
                </Btn>
              </td>
            </tr>
          ))}
          {!data.reports.length && (
            <tr>
              <td colSpan={5} className="p-4 text-center text-stone-500">
                Aucune clôture pour l'instant.
              </td>
            </tr>
          )}
        </tbody>
      </table></div>)}
      {lines && (
        <Modal title="Rapport Z" onClose={() => setLines(null)}>
          <div style={{ containerType: "inline-size" }}>
            <pre className="ticket m-0 overflow-hidden rounded-lg bg-stone-50 p-3" style={{ fontSize: `min(14px, calc((100cqw - 26px) / ${Math.max(1, ...lines.map((l) => l.length)) * 0.62}))` }}>{lines.join("\n")}</pre>
          </div>
        </Modal>
      )}
    </div>
  );
}

function MobilePage() {
  const { data, error } = useLoad<{ report: Record<string, unknown>[]; overdue: { paymentId: string; provider: string; reference: string; amount: number; at: string }[] }>("/manager/mobile-money");
  if (!data) return <ErrorBanner error={error} />;
  return (
    <div>
      <h1 className="mb-3 text-2xl font-bold">Mobile money</h1>
      <Card title="Paiements non rapprochés depuis plus de 24 h">
        {data.overdue.length ? (
          <ul className="text-sm">
            {data.overdue.map((o) => (
              <li key={o.paymentId} className="flex justify-between border-t py-1">
                <span>
                  {METHOD[o.provider] ?? o.provider} · {o.reference.startsWith("SANS-REF-") ? "sans référence" : o.reference}
                </span>
                <span className="font-semibold">{fcfa(o.amount)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-stone-500">Rien à signaler. Les relevés Wave / Orange Money se rapprochent ici des références saisies en caisse.</p>
        )}
      </Card>
    </div>
  );
}

interface SettingsData {
  establishment: { name: string; address: string; phone: string; ninea: string; rccm: string; logo?: string };
  receiptFooter: string;
  receiptWidth: number;
  vat: { mode: string; defaultRateBp: number; priceMode: string };
  timeZone: string;
  businessDayCutoff: string;
  mobileApprovalThreshold: number;
  discountApprovalPercent: number;
  varianceThreshold: number;
  operators: { pinMaxAttempts: number; pinLockSeconds: number; idleMinutes: number; pwaIdleDays: number };
  printer: { name: string; codePage: number | string; drawerPin: number; style: string; logoGap: number; logoSize: number };
}

const TICKET_MODELS: [string, string, string][] = [
  ["classic", "Classique", "Texte simple, TOTAL en gras. Le plus rapide à imprimer."],
  ["brand", "Marque", "Logo en tête, nom de l'établissement et TOTAL en grand."],
  ["compact", "Compact", "Le moins de papier possible, pour les heures de pointe."],
  ["call", "Numéro d'appel", "Numéro d'appel en très grand en tête, pour appeler le client."],
  ["frame", "Cadre", "En-tête et TOTAL encadrés de filets, lecture nette."],
];

/** Changer son propre mot de passe de connexion en ligne : l'actuel est demandé ; les autres appareils de ce compte devront se reconnecter. */
/** Mon compte (PWA du gérant) : identifiant, mot de passe et double authentification. */
function AccountPage() {
  const { state } = useApp();
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-bold">Mon compte</h1>
      <p className="text-sm text-stone-500">Connecté en tant que <strong>{state.user.name}</strong>.</p>
      <Card title="Mon identifiant de connexion">
        <UsernameChange />
      </Card>
      <Card title="Mon mot de passe">
        <PasswordChange />
      </Card>
      <Card title="Double authentification (facultative)">
        <TwoFactor />
      </Card>
    </div>
  );
}

function PasswordChange() {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const strongEnough = next.length >= 12 && /\p{L}/u.test(next) && /\d/.test(next);
  const mismatch = again !== "" && again !== next;
  const save = async () => {
    setBusy(true);
    setErr(null);
    setOk(false);
    try {
      await api("/me/password", { body: { currentPassword: cur, newPassword: next } });
      setCur("");
      setNext("");
      setAgain("");
      setOk(true);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const field = "mt-1 w-full rounded-lg border p-2";
  return (
    <div className="space-y-2" data-testid="password-change">
      <label className="block text-sm font-medium">
        Mot de passe actuel
        <input type="password" autoComplete="current-password" className={field} value={cur} onChange={(e) => setCur(e.target.value)} />
      </label>
      <label className="block text-sm font-medium">
        Nouveau mot de passe
        <input type="password" autoComplete="new-password" className={field} value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      <p className={`text-xs ${next && !strongEnough ? "text-amber-700" : "text-stone-500"}`}>12 caractères minimum, avec au moins une lettre et un chiffre, sans votre identifiant.</p>
      <label className="block text-sm font-medium">
        Confirmer le nouveau mot de passe
        <input type="password" autoComplete="new-password" className={field} value={again} onChange={(e) => setAgain(e.target.value)} />
      </label>
      {mismatch && <p className="text-xs text-red-700">Les deux mots de passe ne sont pas identiques.</p>}
      <ErrorBanner error={err} />
      {ok && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">Mot de passe changé. Vos autres appareils devront se reconnecter avec le nouveau.</p>}
      <Btn tone="primary" disabled={busy || !cur || !strongEnough || next !== again} onClick={() => void save()}>
        Changer mon mot de passe
      </Btn>
    </div>
  );
}

/** Remise à zéro du serveur avant la production : activité, équipe et appareils effacés ; administrateur, menu et réglages gardés. */
function ResetAll() {
  const [pwd, setPwd] = useState("");
  const [confirm, setConfirm] = useState("");
  const [keepMenu, setKeepMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/admin/reset-all", { body: { password: pwd, confirm: confirm.trim(), keepMenu } });
      setDone(true);
      setPwd("");
      setConfirm("");
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">
        Remise à zéro faite. Sur chaque caisse : menu ⋮ › « Repartir de zéro (production) » (laissez « Charger le menu Dr. Food » décoché et ne restaurez pas d'ancienne copie), puis appairez-la de nouveau avec un code (Appareils). L'équipe et les réglages reviennent tout seuls sur la caisse.
      </p>
    );
  return (
    <div className="space-y-2 text-sm" data-testid="reset-all">
      <p>
        Pour démarrer la production : <b>efface les ventes, tickets, Z, stock et mouvements, achats, fournisseurs, clients, instantanés, le journal, les copies de sauvegarde des caisses, le menu (catégories, articles, recettes, articles de stock), et déconnecte les caisses</b>. Tous les comptes (administrateur, gérants, équipe de caisse avec leur code PIN) et les réglages sont gardés.
      </p>
      <p className="text-red-700">Irréversible. Faites ensuite « Repartir de zéro » sur chaque caisse et appairez-la de nouveau.</p>
      <label className="block font-medium">
        Mot de passe
        <input type="password" autoComplete="current-password" className="mt-1 w-full rounded-lg border p-2" value={pwd} onChange={(e) => setPwd(e.target.value)} />
      </label>
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={keepMenu} onChange={(e) => setKeepMenu(e.target.checked)} />
        <span>Garder le menu (catégories, articles, recettes et articles de stock remis à zéro)</span>
      </label>
      <label className="block font-medium">
        Tapez REMISE A ZERO pour confirmer
        <input className="mt-1 w-full rounded-lg border p-2" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </label>
      <ErrorBanner error={err} />
      <Btn tone="danger" disabled={busy || !pwd || confirm.trim() !== "REMISE A ZERO"} onClick={() => void go()}>
        {keepMenu ? "Tout effacer sauf les comptes et le menu" : "Tout effacer sauf les comptes"}
      </Btn>
    </div>
  );
}

/** Changer son identifiant de connexion en ligne (mot de passe redemandé). */
function UsernameChange() {
  const [name, setName] = useState("");
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const current = remoteUser()?.username ?? "";
  const save = async () => {
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const r = await api<{ username: string }>("/me/username", { body: { username: name.trim(), password: pwd } });
      setOk(r.username);
      setName("");
      setPwd("");
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const field = "mt-1 w-full rounded-lg border p-2";
  return (
    <div className="space-y-2" data-testid="username-change">
      <p className="text-sm text-stone-600">
        Identifiant actuel : <b>{ok ?? current}</b>
      </p>
      <label className="block text-sm font-medium">
        Nouvel identifiant
        <input autoCapitalize="none" autoComplete="username" className={field} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <p className="text-xs text-stone-500">3 à 50 caractères : lettres, chiffres, point, tiret ou trait bas.</p>
      <label className="block text-sm font-medium">
        Mot de passe (pour confirmer)
        <input type="password" autoComplete="current-password" className={field} value={pwd} onChange={(e) => setPwd(e.target.value)} />
      </label>
      <ErrorBanner error={err} />
      {ok && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">Identifiant changé : connectez-vous désormais avec « {ok} ».</p>}
      <Btn tone="primary" disabled={busy || name.trim().length < 3 || !pwd} onClick={() => void save()}>
        Changer mon identifiant
      </Btn>
    </div>
  );
}

/** Double authentification sur un autre téléphone : le QR code est réaffiché après le mot de passe ; la clé reste la même (l'ancien téléphone marche toujours). */
/** Double authentification facultative : l'activer, la réafficher sur un autre téléphone, changer de clé, la désactiver. */
function TwoFactor() {
  const { data, error, reload } = useLoad<{ enabled: boolean }>("/me/2fa");
  const [pending, setPending] = useState<{ secret: string; qr: string } | null>(null);
  const [mode, setMode] = useState<"renew" | "disable" | null>(null);
  const [pwd, setPwd] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await f();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const showKey = async (r: { secret: string; uri: string }) => {
    const QRCode = (await import("qrcode")).default;
    setPending({ secret: r.secret, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 220 }) });
    setCode("");
  };
  if (!data) return <ErrorBanner error={error} />;
  const input = "mt-1 w-full rounded-lg border p-2";
  if (pending)
    return (
      <div className="space-y-2" data-testid="totp-enroll">
        <p className="text-sm text-stone-600">Scannez ce QR code avec l'application « Authenticator » (Google Authenticator, Microsoft Authenticator…) de votre téléphone, puis tapez le code à 6 chiffres qu'elle affiche.</p>
        <img src={pending.qr} alt="QR code de double authentification" className="h-44 w-44 rounded-lg border bg-white p-1" />
        <p className="break-all text-xs text-stone-500">Ou saisissez cette clé dans l'application : {pending.secret}</p>
        <label className="block text-sm font-medium">
          Code à 6 chiffres
          <input inputMode="numeric" autoComplete="one-time-code" className={input} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
        </label>
        <ErrorBanner error={err} />
        <Btn disabled={busy || code.length !== 6} onClick={() => void run(async () => {
          await api("/me/totp-confirm", { body: { code } });
          setPending(null);
          setMsg("Double authentification activée : le code sera demandé à la connexion sur un nouvel appareil.");
          await reload();
        })}>
          Activer
        </Btn>
      </div>
    );
  return (
    <div className="space-y-3" data-testid="two-factor">
      {msg && <p className="font-semibold text-emerald-700">{msg}</p>}
      {!data.enabled ? (
        <>
          <p className="text-sm text-stone-600">
            <strong>Désactivée</strong> : l'identifiant et le mot de passe suffisent pour se connecter. Activez-la pour plus de sécurité : en plus du mot de passe, un code à 6 chiffres de votre téléphone sera demandé (une fois par mois sur un appareil déjà utilisé).
          </p>
          <ErrorBanner error={err} />
          <Btn disabled={busy} onClick={() => void run(async () => showKey(await api<{ secret: string; uri: string }>("/me/totp-setup", { body: {} })))}>
            Activer la double authentification
          </Btn>
        </>
      ) : (
        <>
          <p className="text-sm text-stone-600"><strong>Activée</strong> : un code de votre téléphone est demandé à la connexion sur un nouvel appareil.</p>
          <TotpShow />
          <div className="flex flex-wrap gap-2 border-t pt-3">
            <Btn onClick={() => (setMode(mode === "renew" ? null : "renew"), setPwd(""), setCode(""), setErr(null))}>Nouvelle clé (changement de téléphone ou de propriétaire)</Btn>
            <Btn onClick={() => (setMode(mode === "disable" ? null : "disable"), setPwd(""), setCode(""), setErr(null))}>Désactiver</Btn>
          </div>
          {mode && (
            <div className="space-y-2 rounded-lg border p-3" data-testid={`totp-${mode}`}>
              <p className="text-sm text-stone-600">
                {mode === "renew"
                  ? "L'ancienne clé ne donnera plus de codes valides et les autres appareils seront déconnectés. Un nouveau QR code s'affiche ensuite : gardez votre téléphone sous la main."
                  : "Le code ne sera plus demandé à la connexion : le mot de passe suffira."}
              </p>
              <label className="block text-sm font-medium">
                Mot de passe
                <input type="password" autoComplete="current-password" className={input} value={pwd} onChange={(e) => setPwd(e.target.value)} />
              </label>
              {mode === "disable" && (
                <label className="block text-sm font-medium">
                  Code à 6 chiffres actuel
                  <input inputMode="numeric" autoComplete="one-time-code" className={input} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
                </label>
              )}
              <ErrorBanner error={err} />
              <Btn disabled={busy || !pwd || (mode === "disable" && code.length !== 6)} onClick={() => void run(async () => {
                if (mode === "renew") await showKey(await api<{ secret: string; uri: string }>("/me/totp-renew", { body: { password: pwd } }));
                else {
                  await api("/me/totp-disable", { body: { password: pwd, code } });
                  setMsg("Double authentification désactivée.");
                  await reload();
                }
                setMode(null);
                setPwd("");
              })}>
                {mode === "renew" ? "Changer la clé" : "Désactiver la double authentification"}
              </Btn>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TotpShow() {
  const [pwd, setPwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [shown, setShown] = useState<{ secret: string; qr: string } | null>(null);
  const show = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ secret: string; uri: string }>("/me/totp", { body: { password: pwd } });
      const QRCode = (await import("qrcode")).default;
      setShown({ secret: r.secret, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 220 }) });
      setPwd("");
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2" data-testid="totp-show">
      <p className="text-sm text-stone-600">
        Le code à 6 chiffres vient de l'application « Authenticator » (Google Authenticator, Microsoft Authenticator…) du téléphone où vous l'avez activée : il marche pour vous connecter depuis n'importe quel appareil. Pour avoir aussi les codes sur un autre téléphone, affichez le QR code ici et scannez-le avec l'application « Authenticator » de ce téléphone.
      </p>
      {!shown ? (
        <>
          <label className="block text-sm font-medium">
            Mot de passe (pour afficher le QR code)
            <input type="password" autoComplete="current-password" className="mt-1 w-full rounded-lg border p-2" value={pwd} onChange={(e) => setPwd(e.target.value)} />
          </label>
          <ErrorBanner error={err} />
          <Btn disabled={busy || !pwd} onClick={() => void show()}>
            Afficher le QR code
          </Btn>
        </>
      ) : (
        <>
          <img src={shown.qr} alt="QR code de double authentification" className="h-44 w-44 rounded-lg border bg-white p-1" />
          <p className="break-all text-xs text-stone-500">Ou saisissez cette clé dans l'application : {shown.secret}</p>
          <p className="text-xs text-amber-800">Ne montrez ce code à personne : il donne les codes de connexion de votre compte.</p>
          <Btn onClick={() => setShown(null)}>Masquer</Btn>
        </>
      )}
    </div>
  );
}

function SettingsPage() {
  const { state } = useApp();
  const { data, error } = useLoad<{ settings: SettingsData }>("/manager/settings", false);
  const [form, setForm] = useState<SettingsData | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (data) setForm(data.settings);
  }, [data]);
  if (!form) return <ErrorBanner error={error} />;
  const set = (patch: Partial<SettingsData>) => setForm({ ...form, ...patch });
  const save = async () => {
    try {
      await api("/manager/settings", { method: "PUT", body: form });
      setCustomLogo(form.establishment.logo);
      setMsg("Réglages enregistrés");
      setErr(null);
    } catch (e) {
      setErr(errMsg(e));
      setMsg(null);
    }
  };
  const field = "mt-1 w-full rounded-lg border p-2";
  const e = form.establishment;
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center gap-x-2">
        <h1 className="text-2xl font-bold">Réglages</h1>
        {state.mode === "remote" && <Help title="Comment ça marche ?">Ces réglages sont enregistrés sur le serveur : chaque poste caisse les récupère à sa prochaine synchronisation (une minute environ). Le nom de l'imprimante reste propre à chaque PC.</Help>}
      </div>
      {state.mode !== "remote" && (
        <Card title="Sauvegarde en ligne">
          <CloudPanel />
        </Card>
      )}
      {state.mode === "remote" && (
        <Link to="/gestion/compte" data-testid="account-link" className="flex items-center justify-between rounded-xl border bg-white p-4 font-semibold hover:bg-stone-50">
          Mon compte : identifiant, mot de passe, double authentification <span aria-hidden>›</span>
        </Link>
      )}
      {state.mode === "remote" && state.user.role === "admin" && (
        <Card title="Remise à zéro (début de production)">
          <ResetAll />
        </Card>
      )}
      {state.mode === "remote" && (
        <Card title="Appareils connectés">
          <ConnectedDevices canManage={state.user.role === "admin"} />
        </Card>
      )}
      
      <Card title="Établissement (imprimé sur les tickets)">
        <div className="grid grid-cols-1 gap-3 text-sm font-medium sm:grid-cols-2">
          <label>
            Nom
            <input className={field} value={e.name} onChange={(x) => set({ establishment: { ...e, name: x.target.value } })} />
          </label>
          <label>
            Téléphone
            <input className={field} value={e.phone} onChange={(x) => set({ establishment: { ...e, phone: x.target.value } })} />
          </label>
          <label className="sm:col-span-2">
            Adresse
            <input className={field} value={e.address} onChange={(x) => set({ establishment: { ...e, address: x.target.value } })} />
          </label>
          <label>
            NINEA
            <input className={field} value={e.ninea} onChange={(x) => set({ establishment: { ...e, ninea: x.target.value } })} />
          </label>
          <label>
            RCCM
            <input className={field} value={e.rccm} onChange={(x) => set({ establishment: { ...e, rccm: x.target.value } })} />
          </label>
          <div className="sm:col-span-2" data-testid="logo-setting">
            <span className="block">Logo de l'établissement</span>
            <div className="mt-1 flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3">
              <div className="flex h-20 w-32 items-center justify-center rounded-lg bg-ink p-2">
                <img src={e.logo || "/logo.png"} alt="Aperçu du logo" data-testid="logo-preview" className="max-h-full max-w-full object-contain" />
              </div>
              <div className="flex flex-col gap-2">
                <label className="cursor-pointer rounded-xl border border-stone-300 bg-white px-4 py-2 text-center font-semibold hover:border-brand">
                  Changer le logo
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    aria-label="Fichier du logo"
                    onChange={(ev) => {
                      const f = ev.target.files?.[0];
                      ev.target.value = "";
                      if (f) resizeLogo(f).then((logo) => (setLogoError(null), set({ establishment: { ...e, logo } })), (err: Error) => setLogoError(err.message));
                    }}
                  />
                </label>
                {e.logo && (
                  <button type="button" className="text-sm font-semibold text-brand" onClick={() => set({ establishment: { ...e, logo: "" } })}>
                    Revenir au logo par défaut
                  </button>
                )}
              </div>
              <p className="basis-full text-xs font-normal text-stone-500">Image PNG, JPG ou WebP. Elle s'affiche dans l'en-tête, à la connexion et sur les téléphones. Cliquez ensuite sur « Enregistrer ». Le logo imprimé sur le ticket ne change pas.</p>
              {logoError && <p className="basis-full text-sm text-red-700">{logoError}</p>}
            </div>
          </div>
          <label className="sm:col-span-2">
            Message en bas du ticket
            <input className={field} value={form.receiptFooter} onChange={(x) => set({ receiptFooter: x.target.value })} />
          </label>
          <label>
            Largeur du ticket
            <select className={field} value={form.receiptWidth} onChange={(x) => set({ receiptWidth: Number(x.target.value) })}>
              <option value={32}>58 mm (32 colonnes)</option>
              <option value={42}>80 mm (42 colonnes)</option>
              <option value={48}>80 mm (48 colonnes)</option>
            </select>
          </label>
        </div>
      </Card>
      <Card title="Ticket : modèle et ajustements">
        <div className="space-y-4 text-sm font-medium">
          <div role="radiogroup" aria-label="Modèle de ticket" className="grid grid-cols-2 gap-2 lg:grid-cols-5">
            {TICKET_MODELS.map(([k, t, d]) => (
              <button key={k} type="button" role="radio" aria-checked={form.printer.style === k} data-testid={`ticket-model-${k}`} onClick={() => set({ printer: { ...form.printer, style: k } })} className={`rounded-xl border-2 p-3 text-left ${form.printer.style === k ? "border-brand bg-red-50" : "border-line bg-white hover:bg-ground"}`}>
                <TicketPreview mini style={k as TicketStyle} name={form.establishment.name} logoGap={form.printer.logoGap} logoSize={form.printer.logoSize} />
                <span className="mt-2 block text-[15px] font-bold">{t}</span>
                <span className="block text-[13px] font-normal text-muted">{d}</span>
              </button>
            ))}
          </div>
          <div className="rounded-xl bg-ground p-3">
            <div className="mb-2 text-[13px] font-bold text-muted">Aperçu du modèle choisi</div>
            <TicketPreview style={form.printer.style as TicketStyle} name={form.establishment.name} address={form.establishment.address} footer={form.receiptFooter} logoGap={form.printer.logoGap} logoSize={form.printer.logoSize} />
          </div>
          <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${form.printer.style === "brand" ? "" : "opacity-50"}`}>
            <label>
              Espace entre le logo et le texte : {form.printer.logoGap} points
              <input type="range" min={0} max={40} step={1} aria-label="Espace entre le logo et le texte" disabled={form.printer.style !== "brand"} className="mt-2 w-full" value={form.printer.logoGap} onChange={(x) => set({ printer: { ...form.printer, logoGap: Number(x.target.value) } })} />
            </label>
            <label>
              Taille du logo : {form.printer.logoSize} % de la largeur
              <input type="range" min={30} max={100} step={5} aria-label="Taille du logo" disabled={form.printer.style !== "brand"} className="mt-2 w-full" value={form.printer.logoSize} onChange={(x) => set({ printer: { ...form.printer, logoSize: Number(x.target.value) } })} />
            </label>
          </div>
          <p className="text-[13px] font-normal text-muted">Le logo, l'espace et la taille ne concernent que le modèle « Marque ». Enregistrez, puis imprimez un ticket test depuis le poste caisse (menu Caisse › Imprimante et tiroir) pour voir le résultat.</p>
        </div>
      </Card>
      <Card title="TVA">
        <div className="grid grid-cols-1 gap-3 text-sm font-medium sm:grid-cols-3">
          <label>
            Mode
            <select className={field} value={form.vat.mode} onChange={(x) => set({ vat: { ...form.vat, mode: x.target.value } })}>
              <option value="disabled">Désactivée</option>
              <option value="optional">Activée, facultative par article</option>
              <option value="mandatory">Activée, obligatoire</option>
            </select>
          </label>
          <label>
            Taux par défaut (%)
            <input type="number" className={field} value={form.vat.defaultRateBp / 100} onChange={(x) => set({ vat: { ...form.vat, defaultRateBp: Math.round(Number(x.target.value) * 100) } })} />
          </label>
          <label>
            Les prix saisis sont
            <select className={field} value={form.vat.priceMode} onChange={(x) => set({ vat: { ...form.vat, priceMode: x.target.value } })}>
              <option value="TTC">TTC</option>
              <option value="HT">HT</option>
            </select>
          </label>
        </div>
      </Card>
      <Card title="Caisse et stock">
        <div className="grid grid-cols-1 gap-3 text-sm font-medium sm:grid-cols-2">
          <label>
            Heure de début de journée commerciale
            <DateField kind="time" label="Heure de changement de jour" value={form.businessDayCutoff} onChange={(v) => set({ businessDayCutoff: v })} />
          </label>
          <label>
            Écart de caisse toléré sans justification (FCFA)
            <input type="number" className={field} value={form.varianceThreshold} onChange={(x) => set({ varianceThreshold: Number(x.target.value) })} />
          </label>
          <label>
            Téléphone du gérant : rester connecté pendant (jours d'inactivité)
            <input type="number" min={1} max={365} className={field} value={form.operators.pwaIdleDays} onChange={(x) => set({ operators: { ...form.operators, pwaIdleDays: Number(x.target.value) } })} />
          </label>
        </div>
      </Card>
      <ErrorBanner error={err} />
      {msg && <p className="font-semibold text-emerald-700">{msg}</p>}
      <Btn tone="primary" onClick={() => void save()}>
        Enregistrer
      </Btn>
    </div>
  );
}
