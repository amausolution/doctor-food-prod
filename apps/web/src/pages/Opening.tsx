import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LockOpen, Check, TriangleAlert } from "lucide-react";
import { api } from "../api";
import { useApp } from "../App";
import { ClosuresList } from "./Closures";
import { CashEntry, ErrorBanner, countTotal, emptyEntry, entryCounts, entryFilled, entryTotal, errMsg, fcfa, type CashEntryState } from "../ui";

const dayMonth = (iso: string, tz: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: tz }).replace(/^1 /, "1er ");
const time = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: tz });

/** Ouverture de caisse (maquette « Ouverture »). Obligatoire avant toute vente. */
export function Opening() {
  const { state, refresh } = useApp();
  const nav = useNavigate();
  const [entry, setEntry] = useState<CashEntryState>(emptyEntry);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const usual = useMemo(() => Object.fromEntries(Object.entries(state.usualOpening).map(([d, n]) => [Number(d), n])) as Record<number, number>, [state.usualOpening]);
  const usualTotal = countTotal(usual);
  const total = entryTotal(entry);
  const gap = total - usualTotal;
  const date = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: state.timeZone });

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/session/open", { body: { openingFloat: total, ...(entryCounts(entry) ? { openingCount: entryCounts(entry) } : {}), ...(note.trim() ? { note: note.trim() } : {}) } });
      await refresh();
      nav("/caisse", { replace: true }); // la caisse ouverte, on arrive directement sur la prise de commande
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  const card = "rounded-[20px] border border-line bg-white p-6";
  const btn = "h-11 rounded-[10px] border border-line bg-white px-3.5 text-sm font-semibold hover:bg-ground";

  return (
    <main className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 px-6 py-8">
      <div className="flex flex-col gap-1.5">
        <h1 className="font-display text-[32px] font-bold">Ouverture de caisse</h1>
        <p className="text-[15px] text-muted">
          <span className="first-letter:uppercase">{date}</span> · Comptez le fond de caisse avant de prendre la première commande.
        </p>
      </div>

      <ClosuresList compact />

      <div className="flex flex-wrap items-start gap-6">
        <section aria-labelledby="comptage" className={`${card} flex min-w-0 flex-[999_1_560px] flex-col gap-5`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="comptage" className="font-display text-[20px] font-bold">
              Fond de caisse
            </h2>
            <div className="flex gap-2">
              <button type="button" className={`${btn} text-muted`} onClick={() => setEntry(emptyEntry())}>
                Remettre à zéro
              </button>
            </div>
          </div>
          <CashEntry entry={entry} onChange={setEntry} exact={usualTotal} exactLabel="Fond habituel" />
        </section>

        <aside aria-labelledby="recap" className={`${card} flex min-w-0 flex-[1_1_340px] flex-col gap-5`}>
          <h2 id="recap" className="font-display text-[20px] font-bold">
            Récapitulatif
          </h2>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-semibold">Caissier</span>
            <div className="flex h-12 items-center rounded-xl border border-[#D6D3D1] bg-ground px-3 text-[15px] font-semibold" data-testid="opening-cashier">
              {state.user.name}
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-[14px] bg-ground p-4">
            <span className="text-sm text-muted">Fond de caisse compté</span>
            <span className="font-display text-[36px] font-bold" data-testid="opening-total">
              {fcfa(total)}
            </span>
            {gap === 0 ? (
              <span className="flex items-center gap-1.5 text-sm font-semibold text-[#166534]">
                <Check size={16} strokeWidth={2.4} aria-hidden /> Conforme au fond habituel
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-sm font-semibold text-[#92400E]">
                <TriangleAlert size={16} aria-hidden /> {gap > 0 ? "Supérieur" : "Inférieur"} de {fcfa(Math.abs(gap))} au fond habituel
              </span>
            )}
          </div>

          <dl className="flex flex-col gap-2.5 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Fond habituel</dt>
              <dd className="font-semibold">{fcfa(usualTotal)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Dernière fermeture</dt>
              <dd className="font-semibold">{state.lastClosing ? `${dayMonth(state.lastClosing.closed_at, state.timeZone)} · ${time(state.lastClosing.closed_at, state.timeZone)}` : "—"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Fermée par</dt>
              <dd className="font-semibold">{state.lastClosing?.name ?? "—"}</dd>
            </div>
          </dl>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="note" className="text-sm font-semibold">
              Note <span className="font-normal text-muted">(facultatif)</span>
            </label>
            <textarea id="note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex. : manque de monnaie en pièces de 100" className="rounded-xl border border-[#D6D3D1] p-3 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
          </div>

          <ErrorBanner error={error} />
          <button type="button" disabled={busy || !entryFilled(entry)} onClick={() => void open()} className="flex h-16 items-center justify-center gap-2.5 rounded-[14px] bg-brand text-[18px] font-bold text-white hover:bg-brand-dark disabled:opacity-60">
            <LockOpen size={20} aria-hidden /> Ouvrir la caisse
          </button>
        </aside>
      </div>
    </main>
  );
}
