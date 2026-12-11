import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Phone } from "lucide-react";
import { api } from "../api";
import { remoteConfig } from "../remote";
import { Btn, ErrorBanner, FIELD, Modal, errMsg, fcfa, num } from "../ui";
import { useLoad } from "./Monitor";

/** Fournisseurs : un écran à eux, avec le solde de chacun, ses acomptes, ses paiements et le relevé de compte. */

interface Account {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
  balance: number;
  purchased: number;
  paid: number;
  lastPurchaseAt: string | null;
  lastPaymentAt: string | null;
}
interface Entry {
  type: "purchase" | "advance" | "payment";
  id: string;
  at: string;
  amount: number;
  owed?: number;
  status?: "paid" | "partial" | "unpaid";
  remaining?: number;
  method?: string | null;
  reference?: string | null;
  note?: string | null;
  deliveryNote?: string | null;
  actor?: string | null;
  balance: number;
}
interface Ledger {
  supplier: { id: string; name: string; phone: string | null; active: boolean };
  entries: Entry[];
  purchased: number;
  paid: number;
  balance: number;
  lastPurchaseAt: string | null;
  lastPaymentAt: string | null;
}

const METHOD: Record<string, string> = { cash: "Espèces", wave: "Wave", orange_money: "Orange Money", credit: "À crédit" };
const day = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Dakar" });
const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** « Nous devons 12 000 F », « Avance de 5 000 F » ou « Soldé ». */
function Balance({ value, big = false }: { value: number; big?: boolean }) {
  const cls = value > 0 ? "text-amber-700" : value < 0 ? "text-emerald-700" : "text-stone-500";
  return (
    <div className={`${big ? "text-3xl" : "text-lg"} font-bold ${cls}`} data-testid="supplier-balance">
      {fcfa(Math.abs(value))}
      <span className="ml-1 text-xs font-semibold">{value > 0 ? "à payer" : "d'avance"}</span>
    </div>
  );
}

export function SuppliersPage() {
  const { id } = useParams();
  if (id) return <SupplierDetail id={id} />;
  return <SupplierList />;
}

function SupplierList() {
  const { data, error, reload } = useLoad<{ accounts: Account[]; totalDue: number; totalAdvance: number }>("/manager/supplier-accounts");
  const [q, setQ] = useState("");
  const [f, setF] = useState<"all" | "due" | "advance" | "settled">("all");
  const [adding, setAdding] = useState(false);
  const shown = useMemo(
    () => (data?.accounts ?? []).filter((a) => (f === "all" ? a.active : f === "due" ? a.balance > 0 : f === "advance" ? a.balance < 0 : a.balance === 0 && a.active) && norm(a.name).includes(norm(q.trim()))),
    [data, q, f],
  );
  if (!data) return <ErrorBanner error={error} />;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Fournisseurs</h1>
        <Btn tone="primary" className="ml-auto" onClick={() => setAdding(true)}>
          + Fournisseur
        </Btn>
      </div>
      <div className="mb-3 grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-white p-3 shadow-sm">
          <div className="text-xs text-stone-500">Nous devons</div>
          <div className="text-xl font-bold text-amber-700" data-testid="total-due">
            {fcfa(data.totalDue)}
          </div>
        </div>
        <div className="rounded-xl bg-white p-3 shadow-sm">
          <div className="text-xs text-stone-500">Avances versées</div>
          <div className="text-xl font-bold text-emerald-700" data-testid="total-advance">
            {fcfa(data.totalAdvance)}
          </div>
        </div>
      </div>
      <div className="mb-3 space-y-2">
        <input type="search" aria-label="Chercher un fournisseur" placeholder="Rechercher un fournisseur…" value={q} onChange={(e) => setQ(e.target.value)} className="h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrer les fournisseurs">
          {([["all", "Tous"], ["due", "À payer"], ["advance", "Avec avance"], ["settled", "Soldés"]] as const).map(([k, t]) => (
            <button key={k} type="button" aria-pressed={f === k} onClick={() => setF(k)} className={`rounded-full px-3 py-2 text-sm font-semibold ${f === k ? "bg-stone-900 text-white" : "bg-white hover:bg-stone-100"}`}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <ErrorBanner error={error} />
      {data.accounts.length === 0 && <p className="rounded-xl bg-white px-4 py-8 text-center text-sm text-stone-500 shadow-sm">Aucun fournisseur. Ajoutez le premier avec « + Fournisseur ».</p>}
      {data.accounts.length > 0 && shown.length === 0 && <p className="rounded-xl bg-white px-4 py-8 text-center text-sm text-stone-500 shadow-sm">Aucun fournisseur ne correspond.</p>}
      <div className="space-y-2" data-testid="supplier-list">
        {shown.map((a) => (
          <Link key={a.id} to={`/gestion/fournisseurs/${a.id}`} data-testid="supplier-card" className="flex items-center justify-between gap-3 rounded-xl bg-white p-4 shadow-sm hover:bg-stone-50">
            <div className="min-w-0">
              <div className="truncate font-semibold">{a.name}</div>
              <div className="text-xs text-stone-500">
                {a.lastPurchaseAt ? `Dernier achat ${day(a.lastPurchaseAt)}` : "Aucun achat"}
                {a.lastPaymentAt ? ` · dernier paiement ${day(a.lastPaymentAt)}` : ""}
              </div>
            </div>
            <div className="shrink-0 text-right">
              {a.balance > 0 && <Balance value={a.balance} />}
            </div>
          </Link>
        ))}
      </div>
      {adding && <NewSupplierDialog onClose={() => setAdding(false)} onDone={() => (setAdding(false), void reload())} />}
    </div>
  );
}

function NewSupplierDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      await api("/manager/suppliers", { body: { name: name.trim(), phone: phone.trim() || null } });
      onDone();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  return (
    <Modal title="Nouveau fournisseur" onClose={onClose}>
      <ErrorBanner error={err} />
      <div className="space-y-2">
        <input aria-label="Nom du fournisseur" className={FIELD} placeholder="Nom du fournisseur" value={name} onChange={(e) => setName(e.target.value)} />
        <input aria-label="Téléphone du fournisseur" inputMode="tel" className={FIELD} placeholder="Téléphone (facultatif)" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <Btn tone="primary" className="w-full" disabled={!name.trim()} onClick={() => void save()}>
          Ajouter le fournisseur
        </Btn>
      </div>
    </Modal>
  );
}

/** Suppression : seulement un fournisseur soldé. Avec un historique, il quitte la liste mais son relevé est gardé. */
function RemoveSupplierDialog({ ledger, onClose, onDone }: { ledger: Ledger; onClose: () => void; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const blocked = ledger.balance > 0 ? `Il reste ${fcfa(ledger.balance)} à lui payer : réglez d'abord la dette.` : ledger.balance < 0 ? `Il a encore une avance de ${fcfa(-ledger.balance)} : faites-la rembourser ou utilisez-la d'abord.` : null;
  const remove = async () => {
    setBusy(true);
    try {
      await api(`/manager/suppliers/${ledger.supplier.id}`, { method: "DELETE" });
      onDone();
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`Supprimer ${ledger.supplier.name} ?`} onClose={onClose}>
      <ErrorBanner error={err} />
      {blocked ? (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{blocked}</p>
      ) : (
        <p className="text-sm text-stone-600">{ledger.entries.length ? "Il n'apparaîtra plus dans la liste ni dans les achats. Son relevé de compte est conservé." : "Il n'a aucun achat ni paiement : il sera effacé."}</p>
      )}
      <div className="mt-3 flex gap-2">
        <Btn tone="danger" className="flex-1" disabled={busy || !!blocked} onClick={() => void remove()}>
          Supprimer
        </Btn>
        <Btn className="flex-1" onClick={onClose}>
          Annuler
        </Btn>
      </div>
    </Modal>
  );
}

function SupplierDetail({ id }: { id: string }) {
  const nav = useNavigate();
  const { data, error, reload } = useLoad<Ledger>(`/manager/suppliers/${id}/ledger`);
  const [pay, setPay] = useState<"advance" | "payment" | null>(null);
  const [removing, setRemoving] = useState(false);
  if (!data) return <ErrorBanner error={error} />;
  const entries = [...data.entries].reverse(); // le plus récent en haut
  return (
    <div>
      <button type="button" onClick={() => nav("/gestion/fournisseurs")} className="mb-3 flex items-center gap-1 text-sm font-semibold text-stone-600 hover:text-stone-900">
        <ArrowLeft size={16} aria-hidden /> Tous les fournisseurs
      </button>
      <div className="mb-3 rounded-xl bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-bold" data-testid="supplier-name">
              {data.supplier.name}
            </h1>
            {data.supplier.phone && (
              <a href={`tel:${data.supplier.phone.replace(/\s/g, "")}`} className="mt-1 flex items-center gap-1 text-sm text-brand">
                <Phone size={14} aria-hidden /> {data.supplier.phone}
              </a>
            )}
          </div>
        </div>
        {data.balance > 0 && (
          <div className="mt-3 rounded-xl bg-amber-50 px-4 py-3">
            <div className="text-xs font-semibold text-amber-800">Nous lui devons</div>
            <Balance value={data.balance} big />
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-500">
          <span>Achats : {fcfa(data.purchased)}</span>
          <span>Versé : {fcfa(data.paid)}</span>
          {data.balance < 0 && (
            <span className="font-semibold text-emerald-700" data-testid="supplier-advance">
              Avance : {fcfa(-data.balance)}
            </span>
          )}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {data.balance > 0 && (
            <Btn tone="primary" onClick={() => setPay("payment")}>
              Payer le fournisseur
            </Btn>
          )}
          <Btn onClick={() => setPay("advance")}>Enregistrer un acompte</Btn>
          <Btn onClick={() => nav("/gestion/achats")}>Nouvel achat</Btn>
        </div>
        {data.supplier.active && (
          <button type="button" onClick={() => setRemoving(true)} className="mt-3 text-sm font-semibold text-red-700 hover:underline" data-testid="supplier-remove">
            Supprimer ce fournisseur
          </button>
        )}
        {!data.supplier.active && <p className="mt-3 text-sm text-stone-500">Fournisseur supprimé : son relevé reste consultable.</p>}
      </div>
      <h2 className="mb-2 font-bold text-stone-700">Relevé de compte</h2>
      <ErrorBanner error={error} />
      <div className="overflow-hidden rounded-xl bg-white shadow-sm" data-testid="ledger">
        {entries.length === 0 && <p className="p-4 text-sm text-stone-500">Aucun mouvement pour ce fournisseur.</p>}
        {entries.map((e) => (
          <div key={`${e.type}-${e.id}`} data-testid={`ledger-${e.type}`} className="flex items-start justify-between gap-3 border-t border-stone-100 px-4 py-3 first:border-0">
            <div className="min-w-0">
              <div className="font-semibold">
                {e.type === "purchase" ? "Achat" : e.type === "advance" ? "Acompte" : "Paiement"}
                {e.type === "purchase" && e.status && <StatusChip s={e.status} remaining={e.remaining ?? 0} />}
              </div>
              <div className="text-xs text-stone-500">
                {day(e.at)}
                {e.method ? ` · ${METHOD[e.method] ?? e.method}` : ""}
                {e.deliveryNote ? ` · BL ${e.deliveryNote}` : ""}
                {e.reference ? ` · réf. ${e.reference}` : ""}
                {e.actor ? ` · ${e.actor}` : ""}
              </div>
              {e.note && <div className="text-xs text-stone-500">{e.note}</div>}
            </div>
            <div className="shrink-0 text-right">
              <div className={`font-bold ${e.type === "purchase" ? "" : "text-emerald-700"}`}>
                {e.type === "purchase" ? fcfa(e.amount) : `− ${fcfa(e.amount)}`}
              </div>
              <div className="text-xs text-stone-500">Solde {e.balance === 0 ? "0 F" : e.balance > 0 ? fcfa(e.balance) : `avance ${fcfa(-e.balance)}`}</div>
            </div>
          </div>
        ))}
      </div>
      {removing && <RemoveSupplierDialog ledger={data} onClose={() => setRemoving(false)} onDone={() => nav("/gestion/fournisseurs")} />}
      {pay && <PaymentDialog kind={pay} ledger={data} onClose={() => setPay(null)} onDone={() => (setPay(null), void reload())} />}
    </div>
  );
}

function StatusChip({ s, remaining }: { s: "paid" | "partial" | "unpaid"; remaining: number }) {
  const m = { paid: ["Soldé", "bg-emerald-100 text-emerald-800"], partial: [`Reste ${fcfa(remaining)}`, "bg-amber-100 text-amber-800"], unpaid: [`Impayé ${fcfa(remaining)}`, "bg-red-100 text-red-700"] }[s];
  return <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-bold ${m[1]}`}>{m[0]}</span>;
}

function PaymentDialog({ kind, ledger, onClose, onDone }: { kind: "advance" | "payment"; ledger: Ledger; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<"cash" | "wave" | "orange_money">("wave");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const due = Math.max(0, ledger.balance);
  const label = kind === "advance" ? "Acompte" : "Paiement";
  // aperçu : même règle que le serveur (les paiements soldent d'abord les achats les plus anciens ; le surplus reste en avance)
  const amt = Number(amount) || 0;
  const preview = (() => {
    if (amt <= 0) return null;
    let credit = ledger.paid + amt;
    const lines = ledger.entries
      .filter((e) => e.type === "purchase" && (e.owed ?? 0) > 0)
      .map((e) => {
        const used = Math.min(e.owed ?? 0, credit);
        credit -= used;
        const left = (e.owed ?? 0) - used;
        return { id: e.id, at: e.at, deliveryNote: e.deliveryNote, left, was: e.remaining ?? 0, state: left === 0 ? "paid" : used > 0 ? "partial" : "unpaid" };
      })
      .filter((l) => l.was !== l.left);
    return { after: ledger.balance - amt, lines };
  })();
  const save = async () => {
    setBusy(true);
    try {
      await api(`/manager/suppliers/${ledger.supplier.id}/payments`, { body: { kind, amount: Number(amount), method, reference: reference.trim() || undefined, note: note.trim() || undefined } });
      onDone();
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal title={`${label} · ${ledger.supplier.name}`} onClose={onClose}>
      <ErrorBanner error={err} />
      <div className="space-y-3">
        {kind === "payment" && due > 0 && (
          <p className="text-sm text-stone-600">
            Reste à payer : <b>{fcfa(due)}</b>. Le paiement solde d'abord les achats les plus anciens ; l'excédent reste en avance.
          </p>
        )}
        {kind === "advance" && <p className="text-sm text-stone-600">Un acompte est une avance versée avant la livraison : elle vient en déduction des prochains achats.</p>}
        <div>
          <input aria-label="Montant" inputMode="numeric" className={`${FIELD} !h-12 text-lg`} placeholder="Montant (F)" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
          {kind === "payment" && due > 0 && (
            <button type="button" className="mt-1 text-sm font-semibold text-brand" onClick={() => setAmount(String(due))}>
              Solder : {num(due)} F
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Mode de paiement">
          {(["wave", "orange_money", "cash"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={method === m} onClick={() => setMethod(m)} className={`rounded-full border px-4 py-2 text-sm font-semibold ${method === m ? "border-brand bg-brand text-white" : "border-stone-200 bg-white"}`}>
              {METHOD[m]}
            </button>
          ))}
        </div>
        {method === "cash" && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">{remoteConfig() ? "En ligne, le paiement en espèces est noté mais ne sort pas du tiroir de la caisse." : "L'argent sort du tiroir : la caisse doit être ouverte. Une sortie d'espèces est enregistrée avec ce paiement."}</p>}
        {preview && (
          <div className="rounded-xl bg-stone-50 p-3 text-sm" data-testid="payment-preview">
            <div className="flex justify-between">
              <span className="text-stone-500">Solde actuel</span>
              <b>{ledger.balance === 0 ? "0 F" : ledger.balance > 0 ? `${fcfa(ledger.balance)} à payer` : `${fcfa(-ledger.balance)} d'avance`}</b>
            </div>
            <div className="flex justify-between">
              <span className="text-stone-500">{kind === "advance" ? "Acompte" : "Paiement"}</span>
              <b className="text-emerald-700">− {fcfa(amt)}</b>
            </div>
            <div className="mt-1 flex justify-between border-t border-stone-200 pt-1 text-base">
              <span className="font-semibold">Nouveau solde</span>
              <b data-testid="preview-after" className={preview.after > 0 ? "text-amber-700" : preview.after < 0 ? "text-emerald-700" : ""}>
                {preview.after === 0 ? "Soldé" : preview.after > 0 ? `${fcfa(preview.after)} à payer` : `${fcfa(-preview.after)} d'avance`}
              </b>
            </div>
            {preview.lines.length > 0 && (
              <ul className="mt-2 space-y-1 border-t border-stone-200 pt-2 text-xs text-stone-600">
                {preview.lines.map((l) => (
                  <li key={l.id} className="flex justify-between gap-2">
                    <span>Achat du {day(l.at)}{l.deliveryNote ? ` · BL ${l.deliveryNote}` : ""}</span>
                    <b className={l.state === "paid" ? "text-emerald-700" : "text-amber-700"}>{l.state === "paid" ? "soldé" : `reste ${fcfa(l.left)}`}</b>
                  </li>
                ))}
              </ul>
            )}
            {method === "cash" && !remoteConfig() && <p className="mt-2 text-xs text-stone-500">Sortie de {fcfa(amt)} du tiroir-caisse.</p>}
          </div>
        )}
        <input aria-label="Référence" className={FIELD} placeholder={method === "cash" ? "Reçu ou référence (facultatif)" : "Référence de la transaction (facultatif)"} value={reference} onChange={(e) => setReference(e.target.value)} />
        <input aria-label="Remarque" className={FIELD} placeholder="Remarque (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Btn tone="primary" className="w-full" disabled={busy || !Number(amount)} onClick={() => void save()}>
          Enregistrer {kind === "advance" ? "l'acompte" : "le paiement"}
        </Btn>
      </div>
    </Modal>
  );
}
