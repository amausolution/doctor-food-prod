import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useLive } from "../live";
import { remoteConfig } from "../remote";
import { Btn, DateField, ErrorBanner, FIELD, ItemPicker, Modal, Pager, errMsg, fcfa, hhmm, num } from "../ui";
import { TicketSheet } from "./Dialogs";

/** Écrans de suivi du gérant (PWA et ordinateur) : caisse en direct, sessions, tickets, mouvements de stock, achats. Mise en page unique en cartes : aucun défilement horizontal. */

export function useLoad<T>(path: string, every = 0) {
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
    // actualisation automatique, plus rapide sur le site en ligne (les ventes apparaissent sans changer de page)
    const ms = every ? (remoteConfig() ? Math.min(every, 6000) : every) : remoteConfig() ? 8000 : 10_000;
    const t = setInterval(() => document.visibilityState === "visible" && void load(), ms);
    return () => clearInterval(t);
  }, [load, every]);
  useLive(() => void load());
  return { data, error, reload: load };
}

const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
const when = (iso: string) => `${new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "Africa/Dakar" })} ${hhmm(iso)}`;
const METHOD: Record<string, string> = { cash: "Espèces", wave: "Wave", orange_money: "Orange Money", mobile_money: "Mobile money", credit: "À crédit" };
const payLabel = (p: { method: string; provider: string | null }) => METHOD[p.provider ?? p.method] ?? p.method;
const TYPE: Record<string, string> = { dine_in: "Sur place", takeaway: "À emporter", delivery: "Livraison" };
const STATUS: Record<string, { label: string; cls: string }> = {
  paye: { label: "Payé", cls: "bg-emerald-100 text-emerald-800" },
  en_attente: { label: "À encaisser", cls: "bg-amber-100 text-amber-800" },
  annule: { label: "Annulé", cls: "bg-stone-200 text-stone-600" },
  rembourse: { label: "Remboursé", cls: "bg-red-100 text-red-700" },
};
const Chip = ({ s }: { s: string }) => <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${STATUS[s]?.cls ?? "bg-stone-100"}`}>{STATUS[s]?.label ?? s}</span>;

const Card = ({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) => (
  <section className="min-w-0 rounded-xl bg-white p-4 shadow-sm">
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="font-bold text-stone-700">{title}</h3>
      {right}
    </div>
    {children}
  </section>
);

const Kpi = ({ label, value, id }: { label: string; value: string; id?: string }) => (
  <div className="min-w-0 rounded-xl bg-white p-3 shadow-sm">
    <div className="truncate text-xs text-stone-500">{label}</div>
    <div className="truncate text-xl font-bold" {...(id ? { "data-testid": id } : {})}>
      {value}
    </div>
  </div>
);

interface Line {
  id: string;
  name: string;
  qty: number;
  lineTotal: number;
  parentId: string | null;
  kind: string;
}
interface TicketCard {
  id: string;
  number: string;
  callNumber: number | null;
  at: string;
  type: string;
  channel: string;
  status: string;
  total: number;
  cashier: string | null;
  note: string | null;
  customer: { name: string | null; phoneDisplay: string; address: string | null } | null;
  payments: { method: string; provider: string | null; amount: number }[];
  lines: Line[];
  refund: { number: string; amount: number; reason: string } | null;
}
interface CashMove {
  id: string;
  kind: string;
  amount: number;
  reason: string;
  at: string;
  approvedBy: string | null;
  status?: "none" | "pending" | "validated" | "rejected";
  reviewedBy?: string | null;
  rejectReason?: string | null;
}
interface Summary {
  businessDay: string;
  openedAt: string;
  operator: string;
  kpis: { total: number; paidTickets: number; average: number; cancelledCount: number; refundsAmount: number; discounts: number; net: number };
  byMethod: { key: string; label: string; amount: number }[];
  cash: { openingFloat: number; cashSales: number; cashIn: number; cashOut: number; cashRefunds: number; expected: number };
}

function TicketRow({ t, onOpen }: { t: TicketCard; onOpen: (id: string) => void }) {
  const mains = t.lines.filter((l) => !l.parentId);
  return (
    <button type="button" data-testid={`mt-${t.number}`} onClick={() => onOpen(t.id)} className="flex w-full items-start gap-3 border-t border-stone-100 px-1 py-2.5 text-left first:border-0 active:bg-stone-50">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-bold">{t.number}</span>
          <Chip s={t.status} />
          <span className="text-xs text-stone-500">
            {hhmm(t.at)} · {TYPE[t.type] ?? t.type}
            {t.cashier ? ` · ${t.cashier}` : ""}
          </span>
        </div>
        <div className="truncate text-sm text-stone-600">{mains.map((l) => `${l.qty}× ${l.name}`).join(", ") || "—"}</div>
        <div className="flex items-center gap-1.5 text-xs text-stone-500">
          {t.payments.map((p, i) => (
            <span key={i} aria-hidden className="h-2 w-2 rounded-full" style={{ background: PAY_DOT[p.provider ?? p.method] ?? "#78716C" }} />
          ))}
          {t.payments.length ? t.payments.map((p) => `${payLabel(p)} ${fcfa(p.amount)}`).join(" + ") : "Non payé"}
        </div>
      </div>
      <div className={`shrink-0 text-right font-bold ${t.status === "annule" ? "text-stone-500 line-through" : ""}`}>{fcfa(t.total)}</div>
    </button>
  );
}

function TicketDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useLoad<{ ticket: TicketCard; lines: string[] }>(`/manager/tickets/${id}`);
  if (!data) {
    return (
      <Modal title="Ticket" onClose={onClose}>
        <ErrorBanner error={error} />
      </Modal>
    );
  }
  const t = data.ticket;
  return (
    <TicketSheet title={`Ticket ${t.number}`} status={<Chip s={t.status} />} meta={`${when(t.at)} · ${TYPE[t.type] ?? t.type}${t.cashier ? ` · ${t.cashier}` : ""}`} lines={data.lines} testId="mt-receipt" onClose={onClose}>
      {t.customer && (
        <p className="mb-3 text-center text-sm text-stone-600">
          {t.customer.name ?? "Client"} · {t.customer.phoneDisplay}
          {t.customer.address ? ` · ${t.customer.address}` : ""}
        </p>
      )}
      {t.refund && (
        <p className="mb-3 rounded-lg bg-red-50 p-2 text-center text-sm text-red-700">
          Remboursé {fcfa(t.refund.amount)} — {t.refund.reason}
        </p>
      )}
    </TicketSheet>
  );
}

const MOVE_LABEL: Record<string, string> = { in: "Entrée d'espèces", out: "Sortie d'espèces", drop: "Dépôt / retrait", float: "Fonds de caisse" };

function MoveList({ moves }: { moves: CashMove[] }) {
  if (!moves.length) return <p className="text-sm text-stone-500">Aucun mouvement d'espèces.</p>;
  return (
    <ul className="divide-y divide-stone-100">
      {moves.map((m) => (
        <li key={m.id} className="flex items-start justify-between gap-3 py-2 text-sm">
          <div className="min-w-0">
            <div className="font-medium">{MOVE_LABEL[m.kind] ?? m.kind}</div>
            <div className="truncate text-xs text-stone-500">
              {hhmm(m.at)} · {m.reason}
              {m.approvedBy ? ` · saisi par ${m.approvedBy}` : ""}
              {m.status === "validated" && m.reviewedBy ? ` · validée par ${m.reviewedBy}` : ""}
            </div>
            {m.status === "pending" && <span className="mt-0.5 inline-block rounded-full bg-[#FEF3C7] px-2 py-0.5 text-xs font-bold text-[#92400E]">À valider</span>}
            {m.status === "rejected" && (
              <span className="mt-0.5 inline-block rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-800">
                Rejetée{m.reviewedBy ? ` par ${m.reviewedBy}` : ""}
                {m.rejectReason ? ` : ${m.rejectReason}` : ""}
              </span>
            )}
          </div>
          <div className={`shrink-0 font-semibold ${m.kind === "out" ? "text-red-700" : "text-emerald-700"}`}>{m.kind === "out" ? "−" : "+"}{fcfa(m.amount)}</div>
        </li>
      ))}
    </ul>
  );
}

function SummaryBlock({ s }: { s: Summary }) {
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi id="live-total" label="Ventes" value={fcfa(s.kpis.total)} />
        <Kpi id="live-count" label="Tickets payés" value={String(s.kpis.paidTickets)} />
        <Kpi label="Ticket moyen" value={fcfa(s.kpis.average)} />
        <Kpi label="Net (après remb.)" value={fcfa(s.kpis.net)} />
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <Card title="Encaissements">
          {s.byMethod.map((m) => (
            <div key={m.key} className="flex justify-between py-1 text-sm">
              <span>{m.label}</span>
              <b data-testid={`live-m-${m.key}`}>{fcfa(m.amount)}</b>
            </div>
          ))}
          {s.kpis.discounts > 0 && <div className="flex justify-between py-1 text-sm text-stone-500"><span>Remises accordées</span><span>{fcfa(s.kpis.discounts)}</span></div>}
          {s.kpis.refundsAmount > 0 && <div className="flex justify-between py-1 text-sm text-red-700"><span>Remboursements</span><span>−{fcfa(s.kpis.refundsAmount)}</span></div>}
        </Card>
        <Card title="Espèces dans le tiroir">
          <div className="space-y-1 text-sm">
            <Row a="Fonds de caisse" b={fcfa(s.cash.openingFloat)} />
            <Row a="Ventes en espèces" b={fcfa(s.cash.cashSales)} />
            {s.cash.cashIn > 0 && <Row a="Entrées" b={fcfa(s.cash.cashIn)} />}
            {s.cash.cashOut > 0 && <Row a="Sorties" b={`−${fcfa(s.cash.cashOut)}`} />}
            {s.cash.cashRefunds > 0 && <Row a="Remboursements espèces" b={`−${fcfa(s.cash.cashRefunds)}`} />}
            <div className="mt-1 flex justify-between border-t pt-2 text-base font-bold">
              <span>Attendu</span>
              <span data-testid="live-expected">{fcfa(s.cash.expected)}</span>
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}
const Row = ({ a, b }: { a: string; b: string }) => (
  <div className="flex justify-between gap-3">
    <span className="text-stone-600">{a}</span>
    <span>{b}</span>
  </div>
);

// ───────────── Caisse en direct ─────────────
interface Live extends Partial<Summary> {
  open: boolean;
  now: string;
  pendingClosures: number;
  kitchen: { new: number; preparing: number; ready: number };
  tickets?: TicketCard[];
  movements?: CashMove[];
  sessionId?: string;
  lastClosing?: { sessionId: string; closedAt: string; operator: string } | null;
}

export function LivePage() {
  const { data, error } = useLoad<Live>("/manager/live", 5000);
  const [ticket, setTicket] = useState<string | null>(null);
  const [session, setSession] = useState<string | null>(null);
  if (!data) return <ErrorBanner error={error} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-2xl font-bold">En direct</h1>
        <span className="flex items-center gap-1.5 text-sm text-stone-500">
          <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden /> mis à jour toutes les 5 s
        </span>
      </div>
      <ErrorBanner error={error} />
      {!data.open ? (
        <Card title="Caisse fermée">
          <p data-testid="live-closed" className="text-sm text-stone-600">
            Aucune session ouverte pour le moment.
            {data.lastClosing ? ` Dernière fermeture : ${data.lastClosing.operator}, ${when(data.lastClosing.closedAt)}.` : ""}
          </p>
          {data.lastClosing && (
            <Btn className="mt-3" onClick={() => setSession(data.lastClosing!.sessionId)}>
              Voir la dernière session
            </Btn>
          )}
        </Card>
      ) : (
        <>
          <p className="text-sm text-stone-600" data-testid="live-open">
            Caisse ouverte par <b>{data.operator}</b> à {hhmm(data.openedAt!)} · journée du {dayLabel(data.businessDay!)}
          </p>
          <SummaryBlock s={data as Summary} />
          <Card title="Derniers tickets" right={<button className="-my-2 px-1 py-2 text-sm font-semibold text-brand" onClick={() => setSession(data.sessionId!)}>Toute la session</button>}>
            {data.tickets!.length === 0 ? <p className="text-sm text-stone-500">Pas encore de vente.</p> : data.tickets!.map((t) => <TicketRow key={t.id} t={t} onOpen={setTicket} />)}
          </Card>
          <Card title="Mouvements d'espèces">
            <MoveList moves={data.movements!} />
          </Card>
        </>
      )}
      <Card title="Cuisine">
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat n={data.kitchen.new} label="Nouveaux" />
          <Stat n={data.kitchen.preparing} label="En préparation" />
          <Stat n={data.kitchen.ready} label="Prêts" />
        </div>
      </Card>
      {ticket && <TicketDialog id={ticket} onClose={() => setTicket(null)} />}
      {session && <SessionDialog id={session} onClose={() => setSession(null)} />}
    </div>
  );
}
const Stat = ({ n, label }: { n: number; label: string }) => (
  <div className="rounded-lg bg-stone-50 p-2">
    <div className="text-2xl font-bold">{n}</div>
    <div className="text-xs text-stone-500">{label}</div>
  </div>
);

// ───────────── Sessions ─────────────
interface SessionRow {
  id: string;
  businessDay: string;
  openedAt: string;
  closedAt: string | null;
  operator: string;
  state: "open" | "pending" | "validated";
  zNumber: number | null;
  tickets: number;
  total: number;
  expectedCash: number | null;
  countedCash: number | null;
  variance: number | null;
}
const SSTATE = { open: ["En cours", "bg-emerald-100 text-emerald-800"], pending: ["À valider", "bg-amber-100 text-amber-800"], validated: ["Validée", "bg-stone-200 text-stone-700"] } as const;

export function SessionsPage() {
  const { data, error } = useLoad<{ sessions: SessionRow[]; total: number }>("/manager/sessions?limit=60", 15000);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <ErrorBanner error={error} />;
  return (
    <div>
      <h1 className="mb-3 text-2xl font-bold">Sessions de caisse</h1>
      {data.sessions.length === 0 && <p className="text-stone-500">Aucune session.</p>}
      <div className="space-y-2">
        {data.sessions.map((s) => (
          <button key={s.id} type="button" data-testid={`session-${s.zNumber ?? s.state}`} onClick={() => setOpen(s.id)} className="w-full rounded-xl bg-white p-3 text-left shadow-sm active:bg-stone-50">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <b>{dayLabel(s.businessDay)}</b>
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${SSTATE[s.state][1]}`}>{SSTATE[s.state][0]}</span>
              {s.zNumber !== null && <span className="text-xs text-stone-500">Z n° {s.zNumber}</span>}
              <span className="ml-auto font-bold">{fcfa(s.total)}</span>
            </div>
            <div className="mt-1 text-sm text-stone-600">
              {s.operator} · {hhmm(s.openedAt)}
              {s.closedAt ? ` → ${hhmm(s.closedAt)}` : ""} · {s.tickets} ticket{s.tickets > 1 ? "s" : ""}
            </div>
            {s.variance !== null && s.variance !== 0 && <div className="mt-1 text-sm font-semibold text-red-700">Écart de caisse : {fcfa(s.variance)}</div>}
          </button>
        ))}
      </div>
      {open && <SessionDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface SessionDetail extends Summary {
  sessionId: string;
  status: "open" | "pending" | "validated";
  closing: { closedAt: string | null; counted: number | null; expected: number | null; variance: number | null; reason: string | null; validatedBy: string | null } | null;
  zNumber: number | null;
  zLines: string[];
  movements: CashMove[];
  tickets: TicketCard[];
}

function SessionDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useLoad<SessionDetail>(`/manager/sessions/${id}`);
  const [ticket, setTicket] = useState<string | null>(null);
  const [showZ, setShowZ] = useState(false);
  return (
    <Modal title={data ? `Session de ${data.operator}` : "Session"} size="xl" onClose={onClose}>
      <ErrorBanner error={error} />
      {data && (
        <div className="space-y-3" data-testid="session-detail">
          <p className="text-sm text-stone-600">
            {dayLabel(data.businessDay)} · ouverte à {hhmm(data.openedAt)} · <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${SSTATE[data.status][1]}`}>{SSTATE[data.status][0]}</span>
          </p>
          <SummaryBlock s={data} />
          {data.closing && (
            <Card title="Fermeture">
              <div className="space-y-1 text-sm">
                <Row a="Espèces attendues" b={data.closing.expected === null ? "—" : fcfa(data.closing.expected)} />
                <Row a="Espèces comptées" b={data.closing.counted === null ? "—" : fcfa(data.closing.counted)} />
                <Row a="Écart" b={data.closing.variance === null ? "—" : fcfa(data.closing.variance)} />
                {data.closing.reason && <Row a="Motif" b={data.closing.reason} />}
                {data.closing.validatedBy && <Row a="Validée par" b={data.closing.validatedBy} />}
              </div>
              {data.zNumber !== null && (
                <Btn className="mt-3" onClick={() => setShowZ(!showZ)}>
                  {showZ ? "Masquer" : "Voir"} le Z n° {data.zNumber}
                </Btn>
              )}
              {showZ && <pre className="mt-2 max-w-full overflow-hidden whitespace-pre-wrap break-words rounded-lg bg-stone-50 p-3 font-mono text-xs leading-5">{data.zLines.join("\n")}</pre>}
            </Card>
          )}
          <Card title="Mouvements d'espèces">
            <MoveList moves={data.movements} />
          </Card>
          <Card title={`Tickets (${data.tickets.length})`}>
            {data.tickets.map((t) => (
              <TicketRow key={t.id} t={t} onOpen={setTicket} />
            ))}
          </Card>
        </div>
      )}
      {ticket && <TicketDialog id={ticket} onClose={() => setTicket(null)} />}
    </Modal>
  );
}

// ───────────── Tickets de toutes les sessions ─────────────
const PAY_DOT: Record<string, string> = { cash: "#2F2B2A", wave: "#1D9BF0", orange_money: "#F97316", card: "#A8A29E" };
const normT = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function TicketsAdminPage() {
  const [status, setStatus] = useState("all");
  const [period, setPeriod] = useState<"all" | "today" | "yesterday" | "7" | "30">("7");
  const [method, setMethod] = useState("all");
  const [q, setQ] = useState("");
  const { data, error } = useLoad<{ days: string[]; tickets: TicketCard[] }>("/manager/tickets?day=all", 10000);
  const [open, setOpen] = useState<string | null>(null);
  const dayStr = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
  const inPeriod = (data?.tickets ?? []).filter((t) => {
    const d = t.at.slice(0, 10);
    return period === "all" || (period === "today" ? d === dayStr(0) : period === "yesterday" ? d === dayStr(1) : d >= dayStr(period === "7" ? 6 : 29));
  });
  const needle = normT(q.trim());
  const tickets = inPeriod.filter(
    (t) =>
      (status === "all" || t.status === status) &&
      (method === "all" || t.payments.some((p) => (p.provider ?? p.method) === method)) &&
      (!needle || normT(`${t.number} ${t.callNumber ?? ""} ${t.customer?.name ?? ""} ${t.customer?.phoneDisplay ?? ""} ${t.lines.map((l) => l.name).join(" ")}`).includes(needle)),
  );
  const paid = inPeriod.filter((t) => t.status === "paye");
  const paidSum = paid.reduce((n, t) => n + t.total, 0);
  const days: { key: string; rows: TicketCard[] }[] = [];
  for (const t of tickets) {
    const k = t.at.slice(0, 10);
    const last = days[days.length - 1];
    if (last?.key === k) last.rows.push(t);
    else days.push({ key: k, rows: [t] });
  }
  const dayTitle = (k: string) => {
    const txt = new Date(`${k}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
    return k === dayStr(0) ? `Aujourd'hui · ${txt}` : k === dayStr(1) ? `Hier · ${txt}` : txt.charAt(0).toUpperCase() + txt.slice(1);
  };
  const STAT: [string, string][] = [["all", "Tous"], ["paye", "Payés"], ["en_attente", "En attente"], ["annule", "Annulés"]];
  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-3 flex items-end justify-between gap-3">
        <h1 className="text-3xl font-bold leading-none">Ventes</h1>
        <div className="text-right">
          <div className="text-xl font-bold leading-none" data-testid="sales-paid">{fcfa(paidSum)}</div>
          <div className="text-xs text-stone-500">encaissés · {paid.length} payé{paid.length > 1 ? "s" : ""} sur {inPeriod.length}</div>
        </div>
      </div>
      <input type="search" aria-label="Recherche" className={`${FIELD} mb-2`} placeholder="N° de ticket, client, téléphone, produit" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="sticky top-0 z-10 -mx-1 mb-3 space-y-2 border-b border-stone-200 bg-[#F5F3EE] px-1 pb-2.5 pt-0.5">
        <div role="group" aria-label="Période" className="grid grid-cols-5 gap-[3px] rounded-xl bg-stone-200 p-[3px]">
          {([["today", "Aujourd'hui"], ["yesterday", "Hier"], ["7", "7 jours"], ["30", "30 jours"], ["all", "Tout"]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={period === k} onClick={() => setPeriod(k)} className={`h-9 whitespace-nowrap rounded-lg text-[13px] font-semibold ${period === k ? "bg-white shadow" : "text-stone-600"}`}>
              {label}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Statut" className="grid grid-cols-4 gap-1.5">
          {STAT.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)} className={`flex min-h-[52px] flex-col items-start justify-center rounded-xl border px-2 py-1.5 text-left ${status === k ? "border-ink bg-ink text-white" : "border-stone-200 bg-white"}`}>
              <span className="text-lg font-bold leading-none">{k === "all" ? inPeriod.length : inPeriod.filter((t) => t.status === k).length}</span>
              <span className="text-xs font-semibold leading-tight">{label}</span>
            </button>
          ))}
        </div>
        <select aria-label="Moyen de paiement" className={FIELD} value={method} onChange={(e) => setMethod(e.target.value)}>
          <option value="all">Tous les paiements</option>
          <option value="cash">Espèces</option>
          <option value="wave">Wave</option>
          <option value="orange_money">Orange Money</option>
        </select>
      </div>
      <ErrorBanner error={error} />
      {data && (
        <div className="space-y-3.5">
          {days.length === 0 && <p className="rounded-2xl border border-dashed border-stone-300 p-8 text-center text-stone-500">Aucune vente ne correspond.</p>}
          {days.map((d) => (
            <section key={d.key}>
              <div className="mb-1.5 flex items-baseline justify-between px-1">
                <h2 className="text-sm font-bold">{dayTitle(d.key)}</h2>
                <span className="text-[13px] text-stone-500">
                  {d.rows.length} ticket{d.rows.length > 1 ? "s" : ""} · {fcfa(d.rows.filter((t) => t.status === "paye").reduce((n, t) => n + t.total, 0))}
                </span>
              </div>
              <div className="rounded-2xl border border-stone-200 bg-white px-3">
                {d.rows.map((t) => (
                  <TicketRow key={t.id} t={t} onOpen={setOpen} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {open && <TicketDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

// ───────────── Mouvements de stock ─────────────
interface Mvt {
  seq: number;
  kind: string;
  itemId: string;
  itemName: string;
  unit: string;
  qty: number;
  value: number | null;
  reason: string | null;
  orderNumber: string | null;
  at: string;
  actor: string | null;
}
const KIND: Record<string, string> = { receipt: "Réception", sale: "Vente", sale_restock: "Remise en stock", sale_waste: "Perte (remboursement)", waste: "Perte", adjustment: "Ajustement", transfer_out: "Transfert (sortie)", transfer_in: "Transfert (entrée)" };

export function MovementsPanel({ initialItem = "" }: { initialItem?: string } = {}) {
  const PAGE = 50;
  const [kind, setKind] = useState("");
  const [item, setItem] = useState(initialItem);
  const [day, setDay] = useState("");
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<Mvt[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const items = useLoad<{ items: { id: string; name: string }[] }>("/manager/stock");
  // nouveau filtre : retour à la première page
  useEffect(() => setPage(0), [kind, item, day]);
  useEffect(() => {
    let stale = false; // une réponse lente d'un ancien filtre ou d'une ancienne page ne remplace pas la bonne
    setLoading(true);
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE), ...(kind ? { kind } : {}), ...(item ? { item } : {}), ...(day ? { day } : {}) });
    api<{ movements: Mvt[]; total: number }>(`/manager/stock/movements?${qs}`)
      .then((r) => {
        if (stale) return;
        setRows(r.movements);
        setTotal(r.total);
        setError(null);
      })
      .catch((e) => !stale && setError(errMsg(e)))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [kind, item, day, page]);
  const filtered = kind !== "" || item !== "" || day !== "";
  return (
    <div>
      <div className="mb-3 grid gap-2 sm:grid-cols-3">
        <select aria-label="Type de mouvement" className={FIELD} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Tous les mouvements</option>
          {Object.entries(KIND).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select aria-label="Article" className={FIELD} value={item} onChange={(e) => setItem(e.target.value)}>
          <option value="">Tous les articles</option>
          {(items.data?.items ?? []).map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
        <DateField label="Jour" placeholder="Tous les jours" value={day} onChange={setDay} className="!mt-0" />
      </div>
      <div className="mb-2 flex items-center gap-3 text-sm text-stone-500" data-testid="movements-count">
        {loading ? "Chargement…" : `${total} mouvement${total > 1 ? "s" : ""}`}
        {filtered && (
          <button type="button" className="font-semibold text-brand" onClick={() => (setKind(""), setItem(""), setDay(""))}>
            Tout réinitialiser
          </button>
        )}
      </div>
      <ErrorBanner error={error} />
      <div className="rounded-xl bg-white px-3 shadow-sm" data-testid="movements">
        {!loading && rows.length === 0 && <p className="py-4 text-sm text-stone-500">{filtered ? "Aucun mouvement ne correspond aux filtres." : "Aucun mouvement."}</p>}
        {rows.map((m) => (
          <div key={m.seq} className="flex items-start justify-between gap-3 border-t border-stone-100 py-2.5 first:border-0" data-testid={`mv-${m.kind}`}>
            <div className="min-w-0">
              <div className="font-medium">{m.itemName}</div>
              <div className="truncate text-xs text-stone-500">
                {KIND[m.kind] ?? m.kind} · {when(m.at)}
                {m.orderNumber ? ` · ticket ${m.orderNumber}` : ""}
                {m.reason ? ` · ${m.reason}` : ""}
                {m.actor ? ` · ${m.actor}` : ""}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className={`font-semibold ${m.qty < 0 ? "text-red-700" : "text-emerald-700"}`}>
                {m.qty > 0 ? "+" : ""}
                {num(m.qty)} {m.unit}
              </div>
              {m.value !== null && m.kind === "receipt" && <div className="text-xs text-stone-500">{fcfa(m.value)}</div>}
            </div>
          </div>
        ))}
      </div>
      <Pager page={page} size={PAGE} total={total} onPage={setPage} />
    </div>
  );
}

// ───────────── Achats et fournisseurs ─────────────
interface Receipt {
  id: string;
  receivedAt: string;
  supplier: string | null;
  deliveryNote: string | null;
  note: string | null;
  paymentMethod: string | null;
  paidAmount: number | null;
  total: number;
  lines: number;
  actor: string | null;
}
interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
}
interface StockItemRow {
  id: string;
  name: string;
  baseUnit: string;
  purchaseUnitName?: string;
  purchaseUnitFactor?: number;
}

export function PurchasesPage() {
  const { data, error, reload } = useLoad<{ purchases: Receipt[]; creditOutstanding: number }>("/manager/purchases");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <ErrorBanner error={error} />;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-2xl font-bold">Achats</h1>
        {data.creditOutstanding > 0 && <span className="text-sm font-semibold text-amber-700">À payer aux fournisseurs : {fcfa(data.creditOutstanding)}</span>}
        <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
          {location.pathname.startsWith("/gestion") && (
            <Link to="/gestion/fournisseurs" className="flex min-h-11 flex-1 items-center justify-center rounded-xl border border-stone-300 bg-white px-4 font-semibold hover:bg-stone-50 sm:flex-none">
              Fournisseurs
            </Link>
          )}
          <Btn tone="primary" className="flex-1 sm:flex-none" onClick={() => setAdding(true)}>
            Nouvel achat
          </Btn>
        </div>
      </div>
      <div className="rounded-xl bg-white px-3 shadow-sm" data-testid="purchases">
        {data.purchases.length === 0 && <p className="py-4 text-sm text-stone-500">Aucun achat enregistré.</p>}
        {data.purchases.map((p) => (
          <button key={p.id} type="button" onClick={() => setOpen(p.id)} className="flex w-full items-start justify-between gap-3 border-t border-stone-100 py-3 text-left first:border-0">
            <div className="min-w-0">
              <div className="font-medium">{p.supplier ?? "Sans fournisseur"}</div>
              <div className="truncate text-xs text-stone-500">
                {when(p.receivedAt)} · {p.lines} article{p.lines > 1 ? "s" : ""}
                {p.deliveryNote ? ` · BL ${p.deliveryNote}` : ""}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="font-bold">{fcfa(p.total)}</div>
              <div className={`text-xs ${p.paymentMethod === "credit" ? "font-semibold text-amber-700" : "text-stone-500"}`}>{p.paymentMethod ? (METHOD[p.paymentMethod] ?? p.paymentMethod) : "—"}</div>
            </div>
          </button>
        ))}
      </div>
      {adding && <PurchaseDialog onClose={() => setAdding(false)} onDone={() => (setAdding(false), void reload())} />}
      {open && <PurchaseDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function PurchaseDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, error } = useLoad<{ purchase: Receipt & { items: { itemId: string; name: string; unit: string; qty: number; totalCost: number; lot: string | null; dlc: string | null }[] } }>(`/manager/purchases/${id}`);
  return (
    <Modal title="Détail de l'achat" onClose={onClose}>
      <ErrorBanner error={error} />
      {data && (
        <div className="text-sm">
          <p className="mb-2 text-stone-600">
            {data.purchase.supplier ?? "Sans fournisseur"} · {when(data.purchase.receivedAt)}
            {data.purchase.deliveryNote ? ` · BL ${data.purchase.deliveryNote}` : ""}
            {data.purchase.actor ? ` · ${data.purchase.actor}` : ""}
          </p>
          {data.purchase.items.map((l) => (
            <div key={l.itemId + (l.lot ?? "")} className="flex justify-between gap-3 border-t py-2">
              <span>
                {l.name} — {num(l.qty)} {l.unit}
                {l.lot ? ` · lot ${l.lot}` : ""}
                {l.dlc ? ` · DLC ${l.dlc}` : ""}
              </span>
              <b className="shrink-0">{fcfa(l.totalCost)}</b>
            </div>
          ))}
          <div className="mt-1 flex justify-between border-t pt-2 text-base font-bold">
            <span>Total · {data.purchase.paymentMethod ? (METHOD[data.purchase.paymentMethod] ?? data.purchase.paymentMethod) : ""}</span>
            <span>{fcfa(data.purchase.total)}</span>
          </div>
          {data.purchase.note && <p className="mt-2 text-stone-500">{data.purchase.note}</p>}
        </div>
      )}
    </Modal>
  );
}

interface DraftLine {
  key: number;
  itemId: string;
  qty: string;
  unitMode: "base" | "purchase";
  cost: string;
  dlc?: string;
}

function PurchaseDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const items = useLoad<{ items: StockItemRow[] }>("/manager/stock").data?.items ?? [];
  const sup = useLoad<{ suppliers: Supplier[] }>("/manager/suppliers").data?.suppliers.filter((s) => s.active) ?? [];
  const [supplierId, setSupplierId] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [lines, setLines] = useState<DraftLine[]>([{ key: 1, itemId: "", qty: "", unitMode: "base", cost: "" }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const itemOf = (id: string) => items.find((i) => i.id === id);
  const setLine = (key: number, patch: Partial<DraftLine>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const baseQty = (l: DraftLine) => {
    const it = itemOf(l.itemId);
    const n = Number(l.qty) || 0;
    return l.unitMode === "purchase" && it?.purchaseUnitFactor ? n * it.purchaseUnitFactor : n;
  };
  const valid = lines.filter((l) => l.itemId && baseQty(l) > 0 && l.cost !== "");
  const total = valid.reduce((n, l) => n + Number(l.cost), 0);
  const save = async () => {
    setBusy(true);
    try {
      await api("/manager/purchases", { body: { ...(supplierId ? { supplierId } : {}), deliveryNote, paymentMethod, lines: valid.map((l) => ({ itemId: l.itemId, qty: baseQty(l), totalCost: Number(l.cost), ...(l.dlc ? { dlc: l.dlc } : {}) })) } });
      onDone();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Nouvel achat"
      size="xl"
      onClose={onClose}
      footer={
        <div className="flex items-center gap-3">
          <div className="flex-1 text-sm">
            Total <b className="text-lg">{fcfa(total)}</b>
          </div>
          <Btn tone="primary" disabled={!valid.length || busy} onClick={() => void save()}>
            Enregistrer l'achat
          </Btn>
        </div>
      }
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <select aria-label="Fournisseur" className={FIELD} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
          <option value="">Fournisseur (facultatif)</option>
          {sup.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <input aria-label="Bon de livraison" className={FIELD} placeholder="N° de bon de livraison" value={deliveryNote} onChange={(e) => setDeliveryNote(e.target.value)} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Paiement">
        {[
          ["cash", "Espèces"],
          ["wave", "Wave"],
          ["orange_money", "Orange Money"],
          ["credit", "À crédit"],
        ].map(([k, label]) => (
          <button key={k} type="button" aria-pressed={paymentMethod === k} onClick={() => setPaymentMethod(k!)} className={`rounded-full border px-3 py-1.5 text-sm font-semibold ${paymentMethod === k ? "border-brand bg-brand text-white" : "border-stone-200 bg-white"}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3 space-y-3">
        {lines.map((l, idx) => {
          const it = itemOf(l.itemId);
          return (
            <div key={l.key} className="rounded-xl border border-stone-200 p-3">
              <div className="flex items-start gap-2">
                <ItemPicker label={`Article ${idx + 1}`} searchLabel={`Recherche ligne ${idx + 1}`} items={items} value={l.itemId} onChange={(id) => setLine(l.key, { itemId: id, unitMode: "base" })} />
                {lines.length > 1 && (
                  <Btn tone="ghost" aria-label="Retirer la ligne" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}>
                    ✕
                  </Btn>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 items-start gap-2">
                <input aria-label={`Quantité ${idx + 1}`} inputMode="numeric" className={`${FIELD} !h-12`} placeholder={it ? `Quantité (${l.unitMode === "purchase" && it.purchaseUnitName ? it.purchaseUnitName : it.baseUnit})` : "Quantité"} value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value.replace(/\D/g, "") })} />
                <input aria-label={`Coût total ${idx + 1}`} inputMode="numeric" className={`${FIELD} !h-12`} placeholder="Coût total (F)" value={l.cost} onChange={(e) => setLine(l.key, { cost: e.target.value.replace(/\D/g, "") })} />
              </div>
              {it && it.purchaseUnitName && it.purchaseUnitFactor && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="Unité de saisie">
                  <span className="text-stone-500">Saisir en :</span>
                  <button type="button" aria-pressed={l.unitMode === "base"} className={`rounded-full px-3 py-1.5 font-semibold ${l.unitMode === "base" ? "bg-stone-800 text-white" : "bg-stone-100"}`} onClick={() => setLine(l.key, { unitMode: "base" })}>
                    {it.baseUnit}
                  </button>
                  <button type="button" aria-pressed={l.unitMode === "purchase"} className={`rounded-full px-3 py-1.5 font-semibold ${l.unitMode === "purchase" ? "bg-stone-800 text-white" : "bg-stone-100"}`} onClick={() => setLine(l.key, { unitMode: "purchase" })}>
                    {it.purchaseUnitName} (×{num(it.purchaseUnitFactor)})
                  </button>
                </div>
              )}
              <label className="mt-3 block text-sm font-medium text-stone-600">
                Date limite (DLC), si le produit en a une
                <DateField label={`DLC ${idx + 1}`} min={new Date().toISOString().slice(0, 10)} value={l.dlc ?? ""} onChange={(v) => setLine(l.key, { dlc: v })} />
              </label>
              {it && l.unitMode === "purchase" && baseQty(l) > 0 && (
                <p className="mt-1 text-xs text-stone-500">
                  = {num(baseQty(l))} {it.baseUnit} ajoutés au stock
                </p>
              )}
            </div>
          );
        })}
      </div>
      <Btn className="mt-3 w-full" onClick={() => setLines([...lines, { key: Math.max(...lines.map((l) => l.key)) + 1, itemId: "", qty: "", unitMode: "base", cost: "" }])}>
        + Ajouter un article
      </Btn>
      <ErrorBanner error={error} />
    </Modal>
  );
}
