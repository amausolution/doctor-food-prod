import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MapPin, Phone, Search } from "lucide-react";
import { api, type SaleResponse } from "../api";
import { Btn, ErrorBanner, FIELD, Modal, errMsg, fcfa, hhmm, useApproved } from "../ui";
import { useApp } from "../App";
import { useLive } from "../live";
import { PaymentDialog, ReceiptDialog } from "./Dialogs";

type Status = "paye" | "en_attente" | "annule" | "rembourse";
interface OrderTicket {
  kind: "order";
  id: string;
  number: string;
  callNumber: number | null;
  at: string;
  type: string;
  status: Status;
  total: number;
  cashier: string | null;
  pickupAt: string | null;
  note: string | null;
  customer: { name: string | null; phone: string; phoneDisplay: string; address: string | null; landmark: string | null } | null;
  refund: { number: string; amount: number; reason: string; at: string; partial?: boolean; payments?: { method: string; provider: string | null; amount: number }[] } | null;
  /** Demande de remboursement envoyée au gérant, pas encore décidée. */
  refundRequest?: { id: string; amount: number; at: string } | null;
  payments: { method: string; provider: string | null; amount: number }[];
  lines: { id: string; name: string; qty: number; lineTotal: number; parentId: string | null; kind: string; refundedQty?: number }[];
}
interface HeldTicket {
  kind: "held";
  id: string;
  label: string | null;
  total: number;
  at: string;
  payload: { entries: { label: string; line: { qty: number } }[]; serviceType: string; phone: boolean; client: { name: string; phone: string; address: string; landmark: string } };
}
type Row = OrderTicket | HeldTicket;

const TYPE: Record<string, string> = { dine_in: "Sur place", takeaway: "À emporter", delivery: "Livraison" };
const PAY: Record<string, string> = { cash: "Espèces", wave: "Wave", orange_money: "Orange Money" };
const BADGE: Record<Status, { label: string; cls: string }> = {
  paye: { label: "Payé", cls: "bg-[#DCFCE7] text-[#166534]" },
  en_attente: { label: "En attente", cls: "bg-[#FEF3C7] text-[#92400E]" },
  annule: { label: "Annulé", cls: "bg-[#F4F4F5] text-[#52525B]" },
  rembourse: { label: "Remboursé", cls: "bg-[#EDE9FE] text-[#5B21B6]" },
};
const payLabel = (t: OrderTicket) => (t.payments.length ? [...new Set(t.payments.map((p) => PAY[p.provider ?? p.method] ?? p.provider ?? p.method))].join(" + ") : "—");
const statusOf = (r: Row): Status => (r.kind === "held" ? "en_attente" : r.status);
const typeOf = (r: Row) => TYPE[r.kind === "held" ? r.payload.serviceType : r.type] ?? "";
const idOf = (r: Row) => (r.kind === "held" ? "Brouillon" : r.number);

/** Tickets du jour (maquette « Tickets ») : filtres, liste, détail et actions selon le statut. */
export function Tickets({ onChanged }: { onChanged: () => void }) {
  const { state } = useApp();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [paying, setPaying] = useState<OrderTicket | null>(null);
  const [cancelling, setCancelling] = useState<OrderTicket | null>(null);
  const [refunding, setRefunding] = useState<OrderTicket | null>(null);
  const [receipt, setReceipt] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const filter = (params.get("statut") as "paye" | "attente" | "annule" | "rembourse" | null) ?? "tous";

  const load = useCallback(async () => {
    try {
      const r = await api<{ tickets: OrderTicket[]; held: Omit<HeldTicket, "kind">[] }>("/session/tickets");
      const all: Row[] = [...r.held.map((h) => ({ ...h, kind: "held" as const })), ...r.tickets];
      all.sort((a, b) => b.at.localeCompare(a.at));
      setRows(all);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useLive(() => void load()); // décision du gérant (même prise à distance) : le ticket se met à jour tout seul

  const counts = useMemo(() => {
    const c = { tous: 0, paye: 0, attente: 0, annule: 0, rembourse: 0 };
    for (const r of rows ?? []) {
      c.tous++;
      const s = statusOf(r);
      if (s === "paye") c.paye++;
      else if (s === "en_attente") c.attente++;
      else if (s === "rembourse") c.rembourse++;
      else c.annule++;
    }
    return c;
  }, [rows]);

  const visible = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (rows ?? []).filter((r) => {
      const s = statusOf(r);
      if (filter !== "tous" && !((filter === "paye" && s === "paye") || (filter === "attente" && s === "en_attente") || (filter === "annule" && s === "annule") || (filter === "rembourse" && s === "rembourse"))) return false;
      if (!t) return true;
      if (r.kind === "held") return "brouillon".includes(t) || r.payload.entries.some((e) => e.label.toLowerCase().includes(t));
      return r.number.toLowerCase().includes(t) || r.lines.some((l) => l.name.toLowerCase().includes(t));
    });
  }, [rows, q, filter]);

  const selected = visible.find((r) => r.id === sel) ?? visible[0] ?? null;
  const paidRows = (rows ?? []).filter((r): r is OrderTicket => r.kind === "order" && r.status === "paye");
  const revenue = paidRows.reduce((n, r) => n + r.total, 0);
  const date = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: state.timeZone });

  const setFilter = (f: string) => setParams(f === "tous" ? {} : { statut: f }, { replace: true });

  const reprint = async (t: OrderTicket) => {
    try {
      const r = await api<{ printed: boolean }>(`/tickets/${t.id}/print`, { body: {} });
      setMsg(r.printed ? `Duplicata ${t.number} envoyé à l'imprimante` : "Imprimante indisponible");
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const view = async (t: OrderTicket) => setReceipt((await api<{ lines: string[] }>(`/tickets/${t.id}`)).lines);
  const resume = (h: HeldTicket) => nav(`${h.payload.phone ? "/caisse/telephone" : "/caisse"}?reprise=${h.id}`);
  const dropHeld = async (h: HeldTicket) => {
    await api(`/held/${h.id}`, { method: "DELETE" });
    await load();
    onChanged();
  };

  const FILTERS: [typeof filter, string, number][] = [
    ["tous", "Tous", counts.tous],
    ["paye", "Payés", counts.paye],
    ["attente", "En attente", counts.attente],
    ["annule", "Annulés", counts.annule],
    ...(counts.rembourse ? ([["rembourse", "Remboursés", counts.rembourse]] as [typeof filter, string, number][]) : []),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-ground lg:flex-row">
      <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="font-display text-[28px] font-bold">Tickets du jour</h1>
            <span className="text-[15px] text-muted" data-testid="tickets-summary">
              <span className="first-letter:uppercase inline-block">{date}</span> · {paidRows.length} ticket{paidRows.length > 1 ? "s" : ""} · {fcfa(revenue)} encaissés
            </span>
          </div>
          <div className="relative min-w-[220px] flex-[0_1_320px]">
            <label htmlFor="tsearch" className="sr-only">
              Rechercher un ticket
            </label>
            <Search size={20} aria-hidden className="absolute left-3.5 top-3.5 text-muted" />
            <input id="tsearch" type="search" placeholder="N° de ticket ou produit" value={q} onChange={(e) => setQ(e.target.value)} className="h-12 w-full rounded-xl border border-[#D6D3D1] bg-white pl-11 pr-4 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
          </div>
        </div>

        <div role="group" aria-label="Filtrer par statut" className="flex flex-wrap gap-2">
          {FILTERS.map(([k, l, n]) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={`flex h-12 items-center gap-2 rounded-full border px-4 text-[15px] font-semibold ${filter === k ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:bg-stone-50"}`}>
              <span>{l}</span>
              <span className={`rounded-full px-2 py-0.5 text-[13px] ${filter === k ? "bg-charcoal-3 text-white" : "bg-ground text-muted"}`}>{n}</span>
            </button>
          ))}
        </div>
        <ErrorBanner error={error} />
        {msg && <p className="font-semibold text-emerald-700">{msg}</p>}

        <div className="overflow-x-auto rounded-2xl border border-line bg-white">
          <div className="min-w-[720px]">
            <div className="grid gap-3 border-b border-line px-4 py-3 text-[13px] font-semibold uppercase tracking-[.06em] text-muted" style={{ gridTemplateColumns: "110px 80px minmax(0,1fr) 150px 130px 110px" }}>
              <span>N°</span>
              <span>Heure</span>
              <span>Type</span>
              <span>Paiement</span>
              <span>Statut</span>
              <span className="text-right">Montant</span>
            </div>
            {rows && !visible.length && <div className="px-4 py-10 text-center text-[15px] text-muted">Aucun ticket ne correspond.</div>}
            {visible.map((r) => {
              const s = statusOf(r);
              const on = selected?.id === r.id;
              return (
                <button key={r.id} type="button" data-testid="ticket-row" aria-pressed={on} aria-label={`Ticket ${idOf(r)}, ${fcfa(r.total)}, ${BADGE[s].label}`} onClick={() => setSel(r.id)} className={`grid w-full items-center gap-3 border-b border-[#F0EEEA] px-4 py-3.5 text-left text-[15px] last:border-0 ${on ? "bg-brand-soft outline outline-2 -outline-offset-2 outline-brand" : "hover:bg-[#FAF8F4]"}`} style={{ gridTemplateColumns: "110px 80px minmax(0,1fr) 150px 130px 110px" }}>
                  <span className="font-display font-bold">{idOf(r)}</span>
                  <span>{hhmm(r.at, state.timeZone)}</span>
                  <span>{typeOf(r)}</span>
                  <span>{r.kind === "held" ? "—" : payLabel(r)}</span>
                  <span>
                    <span className={`inline-block rounded-full px-2.5 py-1 text-[13px] font-semibold ${BADGE[s].cls}`}>{BADGE[s].label}</span>
                  </span>
                  <span className={`text-right font-bold ${s === "annule" ? "text-[#71717A] line-through" : ""}`}>{fcfa(r.total)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </main>

      <aside aria-label="Détail du ticket" className="box-border flex min-h-0 w-full shrink-0 flex-col gap-[18px] overflow-hidden border-l border-line bg-white p-6 lg:w-[400px]">
        {!selected ? (
          <p className="mt-10 text-center text-muted">Sélectionnez un ticket pour voir son détail.</p>
        ) : (
          <Detail row={selected} tz={state.timeZone} onRefund={setRefunding} onPay={setPaying} onCancel={setCancelling} onReprint={reprint} onView={view} onResume={resume} onDrop={dropHeld} />
        )}
      </aside>

      {paying && (
        <PaymentDialog
          total={paying.total}
          onClose={() => setPaying(null)}
          onPay={async (payments, approval) => {
            const r = await api<SaleResponse>(`/orders/${paying.id}/pay`, { body: { payments, ...(approval ? { approval } : {}) } });
            setPaying(null);
            setReceipt(r.receipt);
            await load();
            onChanged();
          }}
        />
      )}
      {cancelling && (
        <CancelDialog
          order={cancelling}
          onClose={() => setCancelling(null)}
          onDone={async () => {
            setCancelling(null);
            await load();
            onChanged();
          }}
        />
      )}
      {refunding && (
        <RefundDialog
          order={refunding}
          onClose={() => setRefunding(null)}
          onDone={async (lines) => {
            setRefunding(null);
            setReceipt(lines);
            await load();
            onChanged();
          }}
          onAsked={async () => {
            setRefunding(null);
            setMsg("Demande de remboursement envoyée au gérant. L'avoir s'imprimera ici dès sa validation.");
            await load();
          }}
        />
      )}
      {receipt && <ReceiptDialog title="Ticket" lines={receipt} onClose={() => setReceipt(null)} />}
    </div>
  );
}

function Detail({ row, tz, onRefund, onPay, onCancel, onReprint, onView, onResume, onDrop }: { row: Row; tz: string; onRefund: (t: OrderTicket) => void; onPay: (t: OrderTicket) => void; onCancel: (t: OrderTicket) => void; onReprint: (t: OrderTicket) => void; onView: (t: OrderTicket) => void; onResume: (h: HeldTicket) => void; onDrop: (h: HeldTicket) => void }) {
  const s = statusOf(row);
  const isDelivery = row.kind === "held" ? row.payload.serviceType === "delivery" : row.type === "delivery";
  const customer = row.kind === "order" ? row.customer : row.payload.client.phone ? { name: row.payload.client.name, phone: row.payload.client.phone, phoneDisplay: row.payload.client.phone, address: row.payload.client.address, landmark: row.payload.client.landmark } : null;
  const tops = row.kind === "order" ? row.lines.filter((l) => l.parentId === null) : [];
  const section = "text-[13px] font-semibold uppercase tracking-[.06em] text-muted";

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-[22px] font-bold">Ticket {idOf(row)}</h2>
        <span className={`rounded-full px-2.5 py-1 text-[13px] font-semibold ${BADGE[s].cls}`}>{BADGE[s].label}</span>
      </div>
      <dl className="m-0 grid grid-cols-2 gap-3 rounded-[14px] bg-ground p-4 text-sm">
        {[
          ["Heure", hhmm(row.at, tz)],
          ["Type", typeOf(row)],
          ["Paiement", row.kind === "order" ? payLabel(row) : "—"],
          ["Caissier", row.kind === "order" ? (row.cashier ?? "—") : "—"],
        ].map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5">
            <dt className="text-muted">{k}</dt>
            <dd className="m-0 font-semibold">{v}</dd>
          </div>
        ))}
      </dl>

      {isDelivery && customer && (
        <section aria-labelledby="livraison" className="flex flex-col gap-2.5 rounded-[14px] border border-line p-4">
          <h3 id="livraison" className={`flex items-center gap-2 ${section}`}>
            <MapPin size={16} aria-hidden /> Livraison
          </h3>
          <span className="text-base font-bold">{customer.name}</span>
          <a href={`tel:${customer.phone}`} className="flex items-center gap-2 text-[15px] font-semibold text-brand hover:text-brand-dark">
            <Phone size={16} aria-hidden /> {customer.phoneDisplay}
          </a>
          {customer.address && <span className="text-[15px]">{customer.address}</span>}
          {customer.landmark && <span className="text-sm text-muted">{customer.landmark}</span>}
        </section>
      )}

      <div className="flex min-h-[120px] flex-1 flex-col overflow-y-auto">
        {row.kind === "order" &&
          tops.map((l) => (
            <div key={l.id} className="border-b border-[#F0EEEA] py-2.5">
              <div className="flex justify-between gap-3 text-[15px]">
                <span className="font-semibold">
                  {l.qty}× {l.name}
                </span>
                <span className="font-bold">{fcfa(l.lineTotal)}</span>
              </div>
              {row.lines
                .filter((c) => c.parentId === l.id)
                .map((c) => (
                  <div key={c.id} className="ml-4 flex justify-between text-[13px] text-muted">
                    <span>
                      {c.kind === "supplement" ? "+ " : "· "}
                      {c.name}
                    </span>
                    {c.lineTotal > 0 && <span>{fcfa(c.lineTotal)}</span>}
                  </div>
                ))}
            </div>
          ))}
        {row.kind === "held" &&
          row.payload.entries.map((e, i) => (
            <div key={i} className="flex justify-between border-b border-[#F0EEEA] py-2.5 text-[15px]">
              <span className="font-semibold">
                {e.line.qty}× {e.label}
              </span>
            </div>
          ))}
      </div>

      <div className="flex items-baseline justify-between border-t border-line pt-3">
        <span className="text-[17px] font-semibold">Total</span>
        <span className="font-display text-[32px] font-bold">{fcfa(row.total)}</span>
      </div>

      {row.kind === "order" && row.status === "paye" && (
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <Btn className="h-12 flex-1" onClick={() => onReprint(row)}>
              Réimprimer
            </Btn>
            <Btn className="h-12" onClick={() => onView(row)}>
              Voir le ticket
            </Btn>
          </div>
          {row.refundRequest ? (
            <PendingRefund req={row.refundRequest} />
          ) : (
            <Btn className="h-12 w-full" tip="Rendre l'argent au client" onClick={() => onRefund(row)}>
              Rembourser
            </Btn>
          )}
        </div>
      )}
      {row.kind === "order" && row.status === "en_attente" && (
        <div className="flex gap-2">
          <Btn tone="primary" className="h-14 flex-1" onClick={() => onPay(row)}>
            Encaisser {fcfa(row.total)}
          </Btn>
          <Btn className="h-14" onClick={() => onCancel(row)}>
            Annuler le ticket
          </Btn>
        </div>
      )}
      {row.kind === "held" && (
        <div className="flex gap-2">
          <Btn tone="primary" className="h-14 flex-1" onClick={() => onResume(row)}>
            Reprendre en caisse
          </Btn>
          <Btn className="h-14" onClick={() => onDrop(row)}>
            Supprimer
          </Btn>
        </div>
      )}
      {row.kind === "order" && (row.status === "rembourse" || row.refund?.partial) && row.refund && (
        <div className="flex flex-col gap-1 rounded-xl bg-[#EDE9FE] p-3 text-sm text-[#5B21B6]" data-testid="refund-info">
          <b>
            {row.refund.partial ? "Remboursé en partie" : "Remboursé"} {fcfa(row.refund.amount)} · {row.refund.number}
          </b>
          <span>Motif : {row.refund.reason}</span>
          {row.refund.payments && row.refund.payments.length > 0 && <span data-testid="refund-methods">Rendu par : {row.refund.payments.map((p) => `${PAY[p.provider ?? p.method] ?? p.provider ?? p.method} ${fcfa(p.amount)}`).join(" · ")}</span>}
          <Btn className="mt-1 h-11" onClick={() => onView(row)}>
            Voir le ticket
          </Btn>
        </div>
      )}
      {row.kind === "order" && row.status === "annule" && <p className="rounded-xl bg-ground p-3 text-sm text-muted">Ticket annulé — non compté dans le chiffre d’affaires.</p>}
    </>
  );
}

function CancelDialog({ order, onClose, onDone }: { order: OrderTicket; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [disposition, setDisposition] = useState<"restock" | "waste">("waste");
  const [error, setError] = useState<string | null>(null);
  const ask = useApproved();
  const go = async () => {
    try {
      await ask((approval) => api(`/orders/${order.id}/cancel`, { body: { reason, disposition, ...(approval ? { approval } : {}) } }));
      await onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title={`Annuler le ticket ${order.number}`} onClose={onClose}>
      <label className="block text-sm font-medium">
        Motif (obligatoire)
        <input className={`${FIELD} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. client injoignable" />
      </label>
      <fieldset className="mt-3 text-sm">
        <legend className="font-medium">Les produits préparés…</legend>
        <label className="mr-4">
          <input type="radio" checked={disposition === "waste"} onChange={() => setDisposition("waste")} /> sont perdus
        </label>
        <label>
          <input type="radio" checked={disposition === "restock"} onChange={() => setDisposition("restock")} /> reviennent en stock
        </label>
      </fieldset>
      <ErrorBanner error={error} />
      <Btn tone="danger" className="mt-4 w-full" disabled={!reason.trim()} onClick={() => void go()}>
        Annuler le ticket
      </Btn>
    </Modal>
  );
}

const REFUND_REASONS = ["Produit froid ou mal préparé", "Erreur de commande", "Client mécontent", "Produit manquant", "Double paiement"];

/** Ticket dont le remboursement attend la décision du gérant (au poste ou à distance). */
function PendingRefund({ req }: { req: { id: string; amount: number; at: string } }) {
  const [error, setError] = useState<string | null>(null);
  const cancel = async () => {
    try {
      await api(`/refund-requests/${req.id}/cancel`, { body: {} });
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-[#FEF3C7] p-3 text-sm text-[#92400E]" data-testid="refund-pending">
      <b>Remboursement de {fcfa(req.amount)} en attente de validation</b>
      <span>Le gérant peut le valider ici avec son code ou depuis l'application de gestion. L'avoir s'imprimera alors sur cette caisse.</span>
      <ErrorBanner error={error} />
      <Btn className="h-11" onClick={() => void cancel()}>
        Retirer la demande
      </Btn>
    </div>
  );
}

type RefundPayment = { method: string; provider: string | null; amount: number };

function RefundDialog({ order, onClose, onDone, onAsked }: { order: OrderTicket; onClose: () => void; onDone: (receipt: string[]) => Promise<void>; onAsked: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [disposition, setDisposition] = useState<"restock" | "waste" | "none">("waste");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = useApproved();
  const { state } = useApp();
  const isManager = state.user.role === "manager" || state.user.role === "admin";
  const paid = order.payments.reduce((n, p) => n + p.amount, 0);
  const already = order.refund?.amount ?? 0;
  const remaining = paid - already;
  const tops = order.lines.filter((l) => !l.parentId).map((l) => ({ ...l, gross: l.lineTotal + order.lines.filter((c) => c.parentId === l.id).reduce((n, c) => n + c.lineTotal, 0), left: l.qty - (l.refundedQty ?? 0) }));
  const grossAll = tops.reduce((n, l) => n + l.gross, 0);
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(tops.map((l) => [l.id, l.left])));
  const chosen = tops.filter((l) => (qty[l.id] ?? 0) > 0);
  const everything = tops.every((l) => (qty[l.id] ?? 0) === l.left);
  const estimate = everything ? remaining : Math.min(remaining, chosen.reduce((n, l) => n + Math.round(((l.gross * (qty[l.id] ?? 0)) / l.qty) * (grossAll > 0 ? paid / grossAll : 1)), 0));
  const body = { reason, disposition, ...(everything ? {} : { lines: chosen.map((l) => ({ lineId: l.id, qty: qty[l.id] })) }) };
  // montant exact et moyens de paiement de la vente, calculés par la caisse (même règle que l'enregistrement)
  const [preview, setPreview] = useState<{ amount: number; payments: RefundPayment[] } | null>(null);
  const key = JSON.stringify(body.lines ?? null);
  useEffect(() => {
    if (!chosen.length) return setPreview(null);
    let stale = false;
    api<{ amount: number; payments: RefundPayment[] }>(`/orders/${order.id}/refund-preview`, { body: { ...(everything ? {} : { lines: chosen.map((l) => ({ lineId: l.id, qty: qty[l.id] })) }) } })
      .then((r) => !stale && setPreview(r))
      .catch(() => !stale && setPreview(null));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id, key]);
  const total = preview?.amount ?? estimate;
  const split: RefundPayment[] = preview?.payments ?? order.payments.map((p) => ({ ...p, amount: Math.round((p.amount * total) / Math.max(paid, 1)) }));
  const cash = split.filter((p) => p.method === "cash").reduce((n, p) => n + p.amount, 0);
  const mobile = split.filter((p) => p.method !== "cash" && p.amount > 0);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await ask((approval) => api<{ receipt: string[] }>(`/orders/${order.id}/refund`, { body: { ...body, ...(approval ? { approval } : {}) } }));
      await onDone(r.receipt);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  /** Sans manager sur place : la demande part au gérant, qui la valide depuis l'application de gestion. */
  const request = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/orders/${order.id}/refund-request`, { body });
      await onAsked();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={`Rembourser le ticket ${order.number}`} onClose={busy ? undefined : onClose}>
      <div className="mb-4 rounded-xl bg-ground p-4">
        <div className="text-sm text-muted">Montant à rembourser</div>
        <div className="font-display text-[32px] font-bold" data-testid="refund-total">
          {fcfa(total)}
        </div>
        <ul className="mt-2 space-y-1 text-sm">
          {cash > 0 && <li data-testid="refund-cash">💵 {fcfa(cash)} en espèces, pris dans le tiroir</li>}
          {mobile.map((p, i) => (
            <li key={i} data-testid="refund-mobile">
              📱 {fcfa(p.amount)} par {PAY[p.provider ?? p.method] ?? p.provider} : à renvoyer depuis l'application de l'opérateur
            </li>
          ))}
        </ul>
      </div>
      {tops.length > 1 || tops.some((l) => l.qty > 1) ? (
        <fieldset className="mb-4" data-testid="refund-lines">
          <legend className="mb-1 text-sm font-medium">Quoi rembourser ? (tout est coché par défaut)</legend>
          {tops
            .filter((l) => l.left > 0)
            .map((l) => (
              <div key={l.id} className="flex items-center justify-between gap-2 border-b border-line py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="flex items-center gap-2">
                  <button type="button" aria-label={`Moins de ${l.name}`} className="h-9 w-9 rounded-lg border border-line" onClick={() => setQty({ ...qty, [l.id]: Math.max(0, (qty[l.id] ?? 0) - 1) })}>
                    −
                  </button>
                  <b className="w-10 text-center">
                    {qty[l.id] ?? 0}/{l.left}
                  </b>
                  <button type="button" aria-label={`Plus de ${l.name}`} className="h-9 w-9 rounded-lg border border-line" onClick={() => setQty({ ...qty, [l.id]: Math.min(l.left, (qty[l.id] ?? 0) + 1) })}>
                    +
                  </button>
                </span>
              </div>
            ))}
        </fieldset>
      ) : null}
      <div className="mb-1 text-sm font-medium">Motif (obligatoire)</div>
      <div className="mb-2 flex flex-wrap gap-2">
        {REFUND_REASONS.map((r) => (
          <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={`rounded-full border px-3 py-1.5 text-sm ${reason === r ? "border-brand bg-brand-soft font-semibold" : "border-line bg-white"}`}>
            {r}
          </button>
        ))}
      </div>
      <input aria-label="Motif du remboursement" className={FIELD} placeholder="ou saisissez un motif" value={reason} onChange={(e) => setReason(e.target.value)} />
      <fieldset className="mt-4 text-sm">
        <legend className="mb-1 font-medium">Les produits…</legend>
        {(
          [
            ["waste", "sont perdus (jetés)"],
            ["restock", "sont remis en stock"],
            ["none", "ne changent pas le stock"],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="mr-4 inline-flex items-center gap-1.5">
            <input type="radio" checked={disposition === k} onChange={() => setDisposition(k)} /> {l}
          </label>
        ))}
      </fieldset>
      <p className="mt-3 text-xs text-muted">L'argent est rendu par les moyens de paiement de la vente. Un ticket de remboursement (avoir) est imprimé ; le ticket d'origine reste dans l'historique.</p>
      <ErrorBanner error={error} />
      <Btn tone="danger" className="mt-4 w-full !py-4" disabled={!reason.trim() || busy || total <= 0} onClick={() => void go()}>
        Rembourser {fcfa(total)}
      </Btn>
    </Modal>
  );
}
