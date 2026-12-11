import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Printer } from "lucide-react";
import { api } from "../api";
import { CashEntry, ErrorBanner, emptyEntry, entryCounts, entryFilled, entryTotal, errMsg, fcfa, type CashEntryState } from "../ui";
import { useApp } from "../App";

interface Summary {
  businessDay: string;
  openedAt: string;
  operator: string;
  kpis: { total: number; paidTickets: number; average: number; cancelledCount: number; cancelledAmount: number; discounts: number; refundsCount: number; refundsAmount: number; net: number };
  byMethod: { key: string; label: string; amount: number }[];
  cash: { openingFloat: number; cashSales: number; cashIn: number; cashOut: number; cashRefunds: number; expected: number };
  mobileRefunds: Record<string, number>;
  pending: number;
  held: number;
  varianceThreshold: number;
}

const card = "rounded-[20px] border border-line bg-white p-6";
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

/** Fermeture de caisse / Z (maquette « Fermeture »). */
export interface CloseResult {
  validated: boolean;
  sessionId: string;
  lines: string[];
}

export function Closing({ onClosed }: { onClosed: (r: CloseResult) => void }) {
  const [s, setS] = useState<Summary | null>(null);
  const [entry, setEntry] = useState<CashEntryState>(emptyEntry);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { state } = useApp();
  const isManager = state.user.role === "manager" || state.user.role === "admin";

  const load = useCallback(async () => {
    try {
      setS(await api<Summary>("/session/summary"));
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!s) return <main className="p-8">{error ? <ErrorBanner error={error} /> : "Chargement…"}</main>;

  const counted = entryTotal(entry);
  const variance = counted - s.cash.expected;
  const needsComment = Math.abs(variance) > s.varianceThreshold;
  const blocked = s.pending > 0 || !entryFilled(entry) || (needsComment && !comment.trim());
  const day = new Date(`${s.businessDay}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  const gap =
    variance === 0
      ? { title: "Caisse juste", bg: "#DCFCE7", fg: "#166534" }
      : variance < 0
        ? { title: "Manquant", bg: "#FEE2E2", fg: "#991B1B" }
        : { title: "Excédent", bg: "#DBEAFE", fg: "#1E40AF" };

  const close = async () => {
    setBusy(true);
    setError(null);
    try {
      // le caissier ferme : la fermeture reste « à valider » par un manager ; un manager qui ferme valide d'un coup
      const r = await api<CloseResult>("/session/close", { body: { countedCash: counted, ...(entryCounts(entry) ? { closingCount: entryCounts(entry) } : {}), ...(comment.trim() ? { varianceReason: comment.trim() } : {}) } });
      onClosed(r);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };
  const printX = async () => {
    const r = await api<{ printed: boolean }>("/session/x/print", { body: {} });
    setMsg(r.printed ? "Point de caisse envoyé à l'imprimante" : "Imprimante indisponible");
  };

  const kpi = (label: string, value: string, sub?: string) => (
    <div className="flex flex-col gap-1.5 rounded-2xl border border-line bg-white p-[18px]">
      <span className="text-sm text-muted">{label}</span>
      <span className="font-display text-[28px] font-bold" data-testid={`kpi-${label}`}>
        {value}
      </span>
      {sub && <span className="text-[13px] text-muted">{sub}</span>}
    </div>
  );

  return (
    <main className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 px-6 py-8">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-display text-[32px] font-bold">Fermeture de caisse</h1>
        <p className="text-[15px] text-muted">
          Service du <span className="first-letter:uppercase inline-block">{day}</span> · ouverte à {hhmm(s.openedAt)} par {s.operator}
        </p>
      </div>

      {s.pending > 0 && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-[#FEF3C7] px-[18px] py-3.5 text-[#78350F]">
          <span className="text-[15px] font-semibold">
            {s.pending} ticket{s.pending > 1 ? "s" : ""} en attente : réglez-les ou annulez-les avant de clôturer.
          </span>
          <Link to="/caisse/tickets?statut=attente" className="text-[15px] font-bold text-[#78350F] underline">
            Voir les tickets
          </Link>
        </div>
      )}
      {s.pending === 0 && s.held > 0 && (
        <div role="status" className="rounded-[14px] bg-[#FEF3C7] px-[18px] py-3.5 text-[15px] font-semibold text-[#78350F]">
          {s.held} commande{s.held > 1 ? "s" : ""} mise{s.held > 1 ? "s" : ""} de côté non terminée{s.held > 1 ? "s" : ""} : elle{s.held > 1 ? "s seront" : " sera"} conservée{s.held > 1 ? "s" : ""} pour la prochaine ouverture.
        </div>
      )}

      <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        {kpi("Chiffre d’affaires", fcfa(s.kpis.net), [s.kpis.discounts ? `remises ${fcfa(s.kpis.discounts)}` : "", s.kpis.refundsCount ? `remboursé ${fcfa(s.kpis.refundsAmount)}` : ""].filter(Boolean).join(" · ") || undefined)}
        {kpi("Tickets payés", String(s.kpis.paidTickets))}
        {kpi("Panier moyen", fcfa(s.kpis.average))}
        {kpi("Annulations", String(s.kpis.cancelledCount), s.kpis.cancelledCount ? fcfa(s.kpis.cancelledAmount) : undefined)}
      </div>

      <div className="flex flex-wrap items-start gap-6">
        <section aria-labelledby="comptage" className={`${card} flex min-w-0 flex-[999_1_520px] flex-col gap-5`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="comptage" className="font-display text-[20px] font-bold">
              Comptage des espèces
            </h2>
            <span className="text-sm text-muted">
              Total compté : <strong className="text-ink" data-testid="counted">{fcfa(counted)}</strong>
            </span>
          </div>
          <CashEntry entry={entry} onChange={setEntry} exact={s.cash.expected} />
        </section>

        <aside className="flex min-w-0 flex-[1_1_380px] flex-col gap-4">
          <div className={`${card} flex flex-col gap-3.5`}>
            <h2 className="font-display text-[20px] font-bold">Ventes par moyen de paiement</h2>
            <dl className="flex flex-col gap-2.5 text-[15px]">
              {s.byMethod.map((m) => (
                <div key={m.key} className="flex justify-between">
                  <dt>{m.label}</dt>
                  <dd className="font-semibold">{fcfa(m.amount)}</dd>
                </div>
              ))}
              <div className="flex justify-between border-t border-line pt-2.5">
                <dt className="font-semibold">Total</dt>
                <dd className="font-bold">{fcfa(s.byMethod.reduce((n, m) => n + m.amount, 0))}</dd>
              </div>
              {s.kpis.refundsCount > 0 && (
                <>
                  <div className="flex justify-between text-[#5B21B6]">
                    <dt>Remboursements ({s.kpis.refundsCount})</dt>
                    <dd className="font-semibold">− {fcfa(s.kpis.refundsAmount)}</dd>
                  </div>
                  {Object.entries(s.mobileRefunds).map(([p, v]) => (
                    <div key={p} className="flex justify-between text-[13px] text-muted">
                      <dt>à renvoyer par {p === "wave" ? "Wave" : p === "orange_money" ? "Orange Money" : p}</dt>
                      <dd>{fcfa(v)}</dd>
                    </div>
                  ))}
                  <div className="flex justify-between">
                    <dt className="font-semibold">Ventes nettes</dt>
                    <dd className="font-bold">{fcfa(s.kpis.net)}</dd>
                  </div>
                </>
              )}
            </dl>
          </div>

          <div className={`${card} flex flex-col gap-3.5`}>
            <h2 className="font-display text-[20px] font-bold">Rapprochement espèces</h2>
            <dl className="flex flex-col gap-2.5 text-[15px]">
              <div className="flex justify-between">
                <dt className="text-muted">Fond d’ouverture</dt>
                <dd className="font-semibold">{fcfa(s.cash.openingFloat)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted">Ventes en espèces</dt>
                <dd className="font-semibold">+ {fcfa(s.cash.cashSales)}</dd>
              </div>
              {s.cash.cashIn > 0 && (
                <div className="flex justify-between">
                  <dt className="text-muted">Entrées de caisse</dt>
                  <dd className="font-semibold">+ {fcfa(s.cash.cashIn)}</dd>
                </div>
              )}
              {s.cash.cashRefunds > 0 && (
                <div className="flex justify-between">
                  <dt className="text-muted">Remboursements en espèces</dt>
                  <dd className="font-semibold">− {fcfa(s.cash.cashRefunds)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-muted">Sorties de caisse</dt>
                <dd className="font-semibold">{s.cash.cashOut ? `− ${fcfa(s.cash.cashOut)}` : "0 F"}</dd>
              </div>
              <div className="flex justify-between border-t border-line pt-2.5">
                <dt className="font-semibold">Attendu</dt>
                <dd className="font-bold" data-testid="expected">{fcfa(s.cash.expected)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="font-semibold">Compté</dt>
                <dd className="font-bold">{fcfa(counted)}</dd>
              </div>
            </dl>
            <div className="flex items-center justify-between rounded-xl px-4 py-3" style={{ background: gap.bg, color: gap.fg }}>
              <span className="text-[15px] font-semibold">{gap.title}</span>
              <span className="font-display text-2xl font-bold" data-testid="variance">
                {variance > 0 ? "+ " : ""}
                {fcfa(variance)}
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="comment" className="text-sm font-semibold">
                Commentaire <span className="font-normal text-muted">{needsComment ? "(obligatoire : écart supérieur à " + fcfa(s.varianceThreshold) + ")" : "(facultatif)"}</span>
              </label>
              <textarea id="comment" rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Expliquez l’écart éventuel" className="rounded-xl border border-[#D6D3D1] p-3 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
            </div>
          </div>

          <ErrorBanner error={error} />
          {msg && <p className="font-semibold text-emerald-700">{msg}</p>}
          <p className="text-center text-sm text-muted">{isManager ? "En tant que manager, votre fermeture est validée tout de suite." : "Après la fermeture, un manager devra la valider : ici avec son code PIN, ou depuis l'application de gestion."}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void printX()} className="flex h-16 shrink-0 items-center gap-2 rounded-[14px] border border-[#D6D3D1] bg-white px-[18px] text-[15px] font-semibold hover:bg-ground">
              <Printer size={18} aria-hidden /> Imprimer le point
            </button>
            <button type="button" disabled={blocked || busy} onClick={() => void close()} className="flex h-16 flex-1 items-center justify-center rounded-[14px] bg-brand text-[18px] font-bold text-white hover:bg-brand-dark disabled:cursor-not-allowed disabled:bg-line disabled:text-muted">
              {isManager ? "Clôturer et valider" : "Clôturer la caisse"}
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}
