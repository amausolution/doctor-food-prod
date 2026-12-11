import { useCallback, useEffect, useState } from "react";
import { Check, Clock, TriangleAlert } from "lucide-react";
import { api } from "../api";
import { useApp } from "../App";
import { Btn, ErrorBanner, FIELD, Help, errMsg, fcfa, useApproved } from "../ui";
import { ReceiptDialog } from "./Dialogs";

export interface PendingClosure {
  sessionId: string;
  businessDay: string;
  operator: string;
  openedAt: string;
  closedAt: string;
  openingFloat: number;
  expectedCash: number;
  countedCash: number;
  variance: number;
  varianceReason: string | null;
  refusedReason?: string | null;
  openingNote: string | null;
  kpis: { total: number; paidTickets: number; refundsCount: number; refundsAmount: number; net: number; discounts: number };
  byMethod: { key: string; label: string; amount: number }[];
}

const hhmm = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: tz });
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });

/** Une fermeture « à valider » : de quoi décider (écart, commentaire, ventes) et le bouton Valider. */
export function ClosureCard({ c, tz, remote = false, onValidated, onChanged }: { c: PendingClosure; tz: string; remote?: boolean; onValidated: (zLines: string[]) => void; onChanged?: (sent?: string) => void }) {
  const [refusing, setRefusing] = useState(false);
  const [why, setWhy] = useState("");
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const ask = useApproved();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gap = c.variance === 0 ? { t: "Caisse juste", cls: "bg-[#DCFCE7] text-[#166534]", Icon: Check } : c.variance < 0 ? { t: "Manquant", cls: "bg-[#FEE2E2] text-[#991B1B]", Icon: TriangleAlert } : { t: "Excédent", cls: "bg-[#DBEAFE] text-[#1E40AF]", Icon: TriangleAlert };

  const validate = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await ask((approval) => api<{ lines: string[] }>(`/closings/${c.sessionId}/validate`, { body: approval ? { approval } : {} }));
      onValidated(r.lines);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  const refuse = async () => {
    setBusy(true);
    setError(null);
    try {
      await ask((approval) => api(`/closings/${c.sessionId}/refuse`, { body: { reason: why, ...(approval ? { approval } : {}) } }));
      setRefusing(false);
      setWhy("");
      onChanged?.(remote ? "Refus envoyé à la caisse : le caissier verra le motif et devra recompter." : undefined);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const recount = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/closings/${c.sessionId}/recount`, { body: { countedCash: Number(counted), ...(note.trim() ? { varianceReason: note } : {}) } });
      setCounted("");
      setNote("");
      onChanged?.();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article data-testid="closure-card" className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-bold capitalize">{dayLabel(c.businessDay)}</h3>
          <p className="text-sm text-muted">
            Caissier : <b className="text-ink">{c.operator}</b> · ouverte à {hhmm(c.openedAt, tz)} · fermée à {hhmm(c.closedAt, tz)}
          </p>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-[#FEF3C7] px-3 py-1 text-[13px] font-semibold text-[#92400E]">
          <Clock size={14} aria-hidden /> À valider
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {[
          ["Ventes nettes", fcfa(c.kpis.net)],
          ["Tickets payés", String(c.kpis.paidTickets)],
          ["Espèces attendues", fcfa(c.expectedCash)],
          ["Espèces comptées", fcfa(c.countedCash)],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl bg-ground px-3 py-2">
            <dt className="text-muted">{k}</dt>
            <dd className="font-bold">{v}</dd>
          </div>
        ))}
      </dl>
      <div className={`flex items-center justify-between rounded-xl px-4 py-2.5 ${gap.cls}`}>
        <span className="flex items-center gap-2 font-semibold">
          <gap.Icon size={16} aria-hidden /> {gap.t}
        </span>
        <span className="font-display text-xl font-bold" data-testid="closure-variance">
          {c.variance > 0 ? "+ " : ""}
          {fcfa(c.variance)}
        </span>
      </div>
      {c.varianceReason && <p className="text-sm">Commentaire du caissier : « {c.varianceReason} »</p>}
      {c.kpis.refundsCount > 0 && (
        <p className="text-sm text-[#5B21B6]">
          {c.kpis.refundsCount} remboursement(s) : {fcfa(c.kpis.refundsAmount)}
        </p>
      )}
      {c.kpis.discounts > 0 && <p className="text-sm text-muted">Remises accordées : {fcfa(c.kpis.discounts)}</p>}
      <ErrorBanner error={error} />
      {c.refusedReason ? (
        <div className="flex flex-col gap-2 rounded-xl bg-[#FEE2E2] p-4" data-testid="closure-refused">
          <b className="text-[#991B1B]">Fermeture refusée : « {c.refusedReason} »</b>
          {remote ? (
            <span className="text-sm">Le caissier doit recompter les espèces du tiroir à la caisse ; la fermeture reviendra ici à valider.</span>
          ) : (
            <>
          <span className="text-sm">Recomptez les espèces du tiroir et saisissez le nouveau total.</span>
          <input className={FIELD} inputMode="numeric" aria-label="Nouveau total compté (FCFA)" placeholder="Nouveau total compté (FCFA)" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ""))} />
          <input className={FIELD} aria-label="Commentaire sur l'écart" placeholder="Commentaire sur l'écart (si besoin)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Btn tone="primary" className="h-12" disabled={busy || counted === ""} onClick={() => void recount()}>
            Enregistrer le recomptage
          </Btn>
            </>
          )}
        </div>
      ) : refusing ? (
        <div className="flex flex-col gap-2 rounded-xl bg-ground p-4">
          <input className={FIELD} aria-label="Motif du refus" placeholder="Pourquoi ? (ex. écart trop grand, recomptez)" value={why} onChange={(e) => setWhy(e.target.value)} />
          <div className="flex gap-2">
            <Btn tone="danger" className="h-12 flex-1" disabled={busy || !why.trim()} onClick={() => void refuse()}>
              Refuser et demander un recomptage
            </Btn>
            <Btn className="h-12" onClick={() => setRefusing(false)}>
              Annuler
            </Btn>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Btn tone="primary" className="h-14 w-full text-[17px]" disabled={busy} onClick={() => void validate()}>
            Valider la fermeture
          </Btn>
          <Btn className="h-11 w-full" disabled={busy} onClick={() => setRefusing(true)}>
            Refuser (demander un recomptage)
          </Btn>
        </div>
      )}
    </article>
  );
}

/** Liste des fermetures à valider (poste caisse et PWA). `compact` : bandeau à l'ouverture de la caisse. */
export function ClosuresList({ compact = false }: { compact?: boolean }) {
  const { state, refresh } = useApp();
  const [items, setItems] = useState<PendingClosure[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [z, setZ] = useState<string[] | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const remote = state.mode === "remote";

  const load = useCallback(async () => {
    try {
      setItems((await api<{ pending: PendingClosure[] }>("/closings")).pending);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load, state.pendingClosures]);

  if (!items) return error ? <ErrorBanner error={error} /> : null;
  if (!items.length && compact) return null;

  return (
    <div className="flex flex-col gap-4">
      <ErrorBanner error={error} />
      {sent && (
        <div role="status" className="flex items-center gap-3 rounded-2xl bg-[#DBEAFE] p-3.5 text-[#1E40AF]" data-testid="closure-sent">
          <Clock size={20} aria-hidden />
          <span className="text-[14px] font-semibold">{sent}</span>
        </div>
      )}
      {!items.length && (
        <div role="status" className="flex items-center gap-3 rounded-2xl bg-[#DCFCE7] p-3.5 text-[#166534]">
          <Check size={20} aria-hidden />
          <span><span className="block font-bold">Tout est à jour</span><span className="block text-[13px]">Aucune fermeture en attente de validation.</span></span>
        </div>
      )}
      {compact && items.length > 0 && (
        <div role="alert" className="rounded-[14px] bg-[#FEF3C7] px-[18px] py-3.5 text-[15px] font-semibold text-[#78350F]">
          {items.length} fermeture{items.length > 1 ? "s" : ""} de caisse en attente de validation par un manager.
        </div>
      )}
      {items.map((c) => (
        <ClosureCard
          key={c.sessionId}
          c={c}
          tz={state.timeZone}
          remote={remote}
          onChanged={(msg) => {
            setSent(msg ?? null);
            void load();
          }}
          onValidated={async (lines) => {
            // à distance : la décision part vers la caisse, qui crée et imprime le Z dans les secondes qui suivent
            if (lines.length) setZ(lines);
            else setSent("Validation envoyée à la caisse : le Z sera créé et imprimé là-bas dans quelques secondes.");
            await load();
            await refresh();
          }}
        />
      ))}
      {z && <ReceiptDialog title="Fermeture validée — Z" lines={z} onClose={() => setZ(null)} />}
    </div>
  );
}

export function ClosuresPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 py-8">
      <div className="flex flex-wrap items-center gap-1">
        <h1 className="font-display text-[28px] font-bold">Fermetures à valider</h1>
        <Help title="À quoi ça sert ?">Chaque fermeture de caisse doit être validée par un manager. Le Z (avec son numéro) est créé à la validation.</Help>
      </div>
      <ClosuresList />
    </main>
  );
}
