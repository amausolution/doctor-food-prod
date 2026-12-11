import { NO_DATA } from "./remote";
import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, Clock, Info, Minus, Plus, X } from "lucide-react";
import { ticketBlocks } from "@fastfood/core";
import { ApiError, api, type Approval, type Operator } from "./api";

export const fcfa = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, " ")} F`;
export const num = (n: number) => n.toLocaleString("fr-FR").replace(/[  ]/g, " ");
export const hhmm = (iso: string, tz = "Africa/Dakar") => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: tz });

type Tone = "primary" | "neutral" | "danger" | "ok" | "ghost";
const TONES: Record<Tone, string> = {
  primary: "bg-brand text-white hover:bg-brand-dark",
  neutral: "bg-white text-stone-800 border border-stone-300 hover:bg-stone-50",
  danger: "bg-red-600 text-white hover:bg-red-700",
  ok: "bg-emerald-600 text-white hover:bg-emerald-700",
  ghost: "text-stone-600 hover:bg-stone-200",
};

/** Logos des moyens de paiement mobile (Wave, Orange Money) : image dans une tuile de hauteur fixe. */
export const PAY_LOGO: Record<string, { src: string; name: string }> = {
  wave: { src: "/pay/wave.png", name: "Wave" },
  orange_money: { src: "/pay/orange-money.png", name: "Orange Money" },
};
export function PayLogo({ kind, className = "h-full w-auto max-w-full" }: { kind: "wave" | "orange_money"; className?: string }) {
  return <img src={PAY_LOGO[kind]!.src} alt={PAY_LOGO[kind]!.name} draggable={false} className={`${className} select-none object-contain`} />;
}

/** Style commun des champs de saisie (bordure douce, anneau de focus). */
export const FIELD = "w-full rounded-xl border border-stone-200 bg-white px-3 py-2.5 text-sm outline-none transition placeholder:text-stone-400 focus:border-brand focus:ring-2 focus:ring-orange-200";

/** `tip` : infobulle au survol (et au clavier). */
export function Tip({ text, align }: { text: string; align?: "start" | "end" }) {
  return (
    <span aria-hidden="true" className="tip" {...(align ? { "data-align": align } : {})}>
      {text}
    </span>
  );
}

export function Btn({ tone = "neutral", className = "", tip, tipAlign, children, ...p }: { tone?: Tone; tip?: string; tipAlign?: "start" | "end" } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...p} className={`rounded-xl px-4 py-3 font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${tip ? "tip-host" : ""} ${TONES[tone]} ${className}`}>
      {children}
      {tip && <Tip text={tip} {...(tipAlign ? { align: tipAlign } : {})} />}
    </button>
  );
}

export function Modal({ title, onClose, children, footer, wide = false, size }: { title: string; onClose?: (() => void) | undefined; children: ReactNode; footer?: ReactNode; wide?: boolean; size?: "xl" }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  // Titre en haut et bouton principal en bas restent en place ; seul le contenu défile si l'écran est petit.
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4" role="dialog" aria-label={title}>
      <div className={`flex max-h-[96dvh] w-full flex-col overflow-hidden rounded-2xl bg-white text-ink shadow-2xl ${size === "xl" ? "max-w-4xl" : wide ? "max-w-3xl" : "max-w-lg"}`}>
        <div className="flex shrink-0 items-center justify-between px-5 pb-2 pt-4 sm:px-6">
          <h2 className="text-xl font-bold">{title}</h2>
          {onClose && (
            <button aria-label="Fermer" onClick={onClose} className="-mr-2 flex h-11 w-11 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100">
              <X size={22} aria-hidden />
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 pb-4 sm:px-6">{children}</div>
        {footer && <div className="shrink-0 border-t border-line bg-white px-5 py-3 sm:px-6">{footer}</div>}
      </div>
    </div>
  );
}

export function ErrorBanner({ error }: { error: string | null }) {
  if (!error) return null;
  // rien reçu pour l'instant : ce n'est pas une erreur, simplement « aucune donnée »
  if (error === NO_DATA) return <div className="my-2 rounded-lg border border-stone-200 bg-white px-4 py-6 text-center text-sm font-medium text-stone-500">Aucune donnée pour le moment.</div>;
  return (
    <div role="alert" className="my-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
      {error}
    </div>
  );
}

export const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));

/** Pavé numérique tactile. `value` est une chaîne de chiffres. */
/** `digits` : suite de chiffres brute (PIN) — les zéros de tête sont conservés ; sinon c'est un montant. */
export function Numpad({ value, onChange, max = 9, digits = false, large = false }: { value: string; onChange: (v: string) => void; max?: number; digits?: boolean; large?: boolean }) {
  const press = (k: string) => {
    if (k === "⌫") return onChange(value.slice(0, -1));
    if (k === "C") return onChange("");
    const next = digits ? value + k : (value + k).replace(/^0+(?=\d)/, "");
    if (next.length <= max) onChange(next);
  };
  const key = large
    ? "rounded-2xl bg-stone-100 py-4 text-2xl font-bold shadow-sm ring-1 ring-black/5 transition active:scale-95 active:bg-stone-300 hover:bg-stone-200 [@media(max-height:760px)]:py-2.5"
    : "rounded-xl bg-stone-100 py-4 text-xl font-bold hover:bg-stone-200 active:bg-stone-300 [@media(max-height:760px)]:py-2.5";
  return (
    <div className={`grid grid-cols-3 ${large ? "gap-2.5" : "gap-2"}`} aria-label="Pavé numérique">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"].map((k) => (
        <button key={k} type="button" onClick={() => press(k)} className={key}>
          {k}
        </button>
      ))}
    </div>
  );
}

/** Code PIN saisi : des points qui se remplissent (au moins 4 emplacements), secousse en cas d'erreur. */
export function PinDots({ length, shake = false }: { length: number; shake?: boolean }) {
  const slots = Math.max(4, length);
  return (
    <div role="img" aria-label={`Code PIN saisi : ${length} chiffre${length > 1 ? "s" : ""}`} className={`flex h-14 items-center justify-center gap-3.5 rounded-2xl bg-stone-100 ${shake ? "animate-[pin-shake_0.4s]" : ""}`}>
      {Array.from({ length: slots }, (_, i) => (
        <span key={i} aria-hidden className={`h-4 w-4 rounded-full transition-all duration-150 ${i < length ? "scale-110 bg-brand" : "bg-stone-300"}`} />
      ))}
    </div>
  );
}

const AVATAR = ["bg-orange-500", "bg-emerald-600", "bg-sky-600", "bg-violet-600", "bg-rose-500", "bg-amber-600", "bg-teal-600"];
/** Rond d'initiales : la couleur dépend du nom, toujours la même pour une même personne. */
export function Avatar({ name, size = "h-12 w-12 text-lg" }: { name: string; size?: string }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-full font-bold text-white ${size} ${AVATAR[h % AVATAR.length]}`}>
      {initials || "?"}
    </span>
  );
}

// ───────────── validation par un manager ─────────────
type Ask = <T>(run: (approval?: Approval) => Promise<T>) => Promise<T>;
const ApprovalCtx = createContext<Ask>(() => Promise.reject(new Error("pas de fournisseur")));
export const useApproved = () => useContext(ApprovalCtx);

type PendingAsk = { run: (approval?: Approval) => Promise<unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void };

export function ApprovalProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingAsk | null>(null);
  const ask: Ask = useCallback(async (run) => {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "APPROVAL_REQUIRED") throw e;
      return new Promise((resolve, reject) => setPending({ run: run as PendingAsk["run"], resolve: resolve as PendingAsk["resolve"], reject }));
    }
  }, []);
  const finish = (p: PendingAsk, approval: Approval) => {
    setPending(null);
    p.run(approval).then(p.resolve, p.reject);
  };
  return (
    <ApprovalCtx.Provider value={ask}>
      {children}
      {pending && (
        <ApprovalDialog
          onPin={(a) => finish(pending, a)}
          onRemote={async () => {
            // la demande part au gérant ; si elle n'était plus nécessaire, l'action est déjà faite
            const id = `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
            try {
              const v = await pending.run({ remote: id });
              setPending(null);
              pending.resolve(v);
              return null;
            } catch (e) {
              if (e instanceof ApiError && e.code === "APPROVAL_PENDING") return id;
              throw e;
            }
          }}
          onApproved={(id) => finish(pending, { requestId: id })}
          onCancel={(id) => {
            if (id) void api(`/approval-requests/${id}/cancel`, { body: {} }).catch(() => undefined);
            pending.reject(new Error("Validation annulée"));
            setPending(null);
          }}
        />
      )}
    </ApprovalCtx.Provider>
  );
}

function ApprovalDialog({ onPin, onRemote, onApproved, onCancel }: { onPin: (a: Approval) => void; onRemote: () => Promise<string | null>; onApproved: (id: string) => void; onCancel: (waitingId?: string) => void }) {
  const [managers, setManagers] = useState<Operator[]>([]);
  const [userId, setUserId] = useState("");
  const [pin, setPin] = useState("");
  const [waiting, setWaiting] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    void api<{ operators: Operator[] }>("/operators").then((r) => {
      const m = r.operators.filter((o) => o.role === "manager" || o.role === "admin");
      setManagers(m);
      if (m[0]) setUserId(m[0].id);
    });
  }, []);
  // en attente : on regarde la décision du gérant toutes les 2 secondes
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api<{ status: string; note: string | null; decidedBy: string | null }>(`/approval-requests/${waiting}`);
        if (stop) return;
        if (r.status === "approved") return onApproved(waiting);
        if (r.status === "refused") {
          setWaiting(null);
          setRefused(`Refusé par ${r.decidedBy ?? "le gérant"}${r.note ? ` : ${r.note}` : ""}`);
          return;
        }
      } catch {
        /* réseau : on réessaie */
      }
      if (!stop) timer = setTimeout(() => void tick(), 2000);
    };
    let timer = setTimeout(() => void tick(), 1500);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setSending(true);
    setError(null);
    setRefused(null);
    try {
      const id = await onRemote();
      if (id) setWaiting(id);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSending(false);
    }
  };
  if (waiting)
    return (
      <Modal title="Demande envoyée au gérant" onClose={() => onCancel(waiting)}>
        <div className="flex flex-col items-center gap-3 py-4 text-center" role="status" data-testid="approval-waiting">
          <span className="h-10 w-10 animate-spin rounded-full border-4 border-stone-200 border-t-brand" aria-hidden />
          <p className="font-semibold">En attente de la décision du gérant…</p>
          <p className="text-sm text-stone-600">Il valide ou refuse depuis son téléphone (Gestion › Fermetures et validations). L'action se fera toute seule dès qu'il aura validé.</p>
        </div>
        <Btn className="w-full" onClick={() => onCancel(waiting)}>
          Annuler la demande
        </Btn>
      </Modal>
    );
  return (
    <Modal title="Validation d'un manager" onClose={() => onCancel()}>
      <p className="mb-3 text-sm text-stone-600">Cette action doit être validée par un manager.</p>
      <Btn tone="primary" className="mb-2 w-full" disabled={sending} onClick={() => void send()}>
        Demander au gérant (à distance)
      </Btn>
      {refused && <p className="mb-2 rounded-lg bg-red-50 p-2 text-sm font-semibold text-red-800">{refused}</p>}
      <ErrorBanner error={error} />
      <p className="my-3 text-center text-xs font-semibold uppercase tracking-wide text-stone-400">ou code d'un manager présent</p>
      <label className="mb-1 block text-sm font-medium" htmlFor="appr-user">
        Manager
      </label>
      <select id="appr-user" className="mb-3 w-full rounded-lg border p-3" value={userId} onChange={(e) => setUserId(e.target.value)}>
        {managers.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <div className="mb-3 rounded-lg bg-stone-100 p-3 text-center text-3xl tracking-[0.5em]" aria-label="Code PIN">
        {"•".repeat(pin.length) || " "}
      </div>
      <Numpad value={pin} onChange={setPin} max={8} digits />
      <div className="mt-4 flex gap-2">
        <Btn className="flex-1" onClick={() => onCancel()}>
          Annuler
        </Btn>
        <Btn className="flex-1" disabled={pin.length < 4 || !userId} onClick={() => onPin({ userId, pin })}>
          Valider avec le code
        </Btn>
      </div>
    </Modal>
  );
}

// ───────────── comptage des espèces par coupures (maquette) ─────────────
export const BILLS = [10000, 5000, 2000, 1000, 500];
export const COINS = [250, 200, 100, 50, 25];
export const DENOMINATIONS = [...BILLS, ...COINS];

/** Comptage billets + pièces : ligne par coupure avec − quantité + et sous-total. Utilisé à l'ouverture et à la fermeture. */
export function CashCounter({ counts, onChange }: { counts: Record<number, number>; onChange: (c: Record<number, number>) => void }) {
  const set = (d: number, n: number) => onChange({ ...counts, [d]: Math.max(0, Math.min(9999, Math.floor(n) || 0)) });
  const btn = "flex h-11 w-11 items-center justify-center rounded-[10px] border border-line bg-white text-ink hover:bg-ground";
  return (
    <div className="flex flex-col gap-5" aria-label="Comptage des espèces">
      {[
        ["Billets", BILLS],
        ["Pièces", COINS],
      ].map(([title, list]) => (
        <div key={title as string} className="flex flex-col gap-1">
          <span className="pb-1 text-[13px] font-semibold uppercase tracking-[.06em] text-muted">{title as string}</span>
          {(list as number[]).map((d) => (
            <div key={d} className="flex items-center gap-4 border-b border-[#F0EEEA] py-2">
              <span className="flex-1 font-display text-[17px] font-semibold">{num(d)} F</span>
              <div className="flex items-center gap-1.5">
                <button type="button" aria-label={`Retirer un ${d}`} onClick={() => set(d, (counts[d] ?? 0) - 1)} className={btn}>
                  <Minus size={18} aria-hidden />
                </button>
                <input aria-label={`Nombre de ${d}`} inputMode="numeric" className="h-11 w-14 rounded-[10px] border border-transparent text-center text-[17px] font-bold outline-none focus:border-brand" value={counts[d] ? String(counts[d]) : "0"} onFocus={(e) => e.target.select()} onChange={(e) => set(d, Number(e.target.value.replace(/\D/g, "")))} />
                <button type="button" aria-label={`Ajouter un ${d}`} onClick={() => set(d, (counts[d] ?? 0) + 1)} className={btn}>
                  <Plus size={18} aria-hidden />
                </button>
              </div>
              <span className="min-w-24 text-right text-[15px] font-semibold text-muted">{fcfa((counts[d] ?? 0) * d)}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
export const countTotal = (c: Record<number, number>) => Object.entries(c).reduce((sum, [d, n]) => sum + Number(d) * n, 0);
export const cleanCounts = (c: Record<number, number>) => Object.fromEntries(Object.entries(c).filter(([, n]) => n > 0));

/** Saisie des espèces : un montant direct (avec bouton « Exact »), ou le comptage détaillé des billets et pièces au choix. */
export interface CashEntryState {
  mode: "amount" | "count";
  amount: string;
  counts: Record<number, number>;
}
export const emptyEntry = (): CashEntryState => ({ mode: "amount", amount: "", counts: {} });
export const entryTotal = (e: CashEntryState) => (e.mode === "count" ? countTotal(e.counts) : Number(e.amount || 0));
/** Détail des coupures, seulement si on a compté (sinon rien n'est envoyé). */
export const entryCounts = (e: CashEntryState) => (e.mode === "count" ? cleanCounts(e.counts) : undefined);
export const entryFilled = (e: CashEntryState) => (e.mode === "count" ? true : e.amount !== "");

export function CashEntry({ entry, onChange, exact, exactLabel = "Exact" }: { entry: CashEntryState; onChange: (e: CashEntryState) => void; exact: number; exactLabel?: string }) {
  const btn = "h-11 rounded-[10px] border border-line bg-white px-3.5 text-sm font-semibold hover:bg-ground";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Mode de saisie">
        <button type="button" aria-pressed={entry.mode === "amount"} onClick={() => onChange({ ...entry, mode: "amount" })} className={`${btn} ${entry.mode === "amount" ? "!border-brand !bg-brand !text-white" : ""}`}>
          Saisir le montant
        </button>
        <button type="button" aria-pressed={entry.mode === "count"} onClick={() => onChange({ ...entry, mode: "count" })} className={`${btn} ${entry.mode === "count" ? "!border-brand !bg-brand !text-white" : ""}`}>
          Compter les billets
        </button>
      </div>
      {entry.mode === "amount" ? (
        <div className="flex flex-wrap items-center gap-3">
          <input aria-label="Montant en espèces" data-testid="cash-amount" inputMode="numeric" placeholder="0" value={entry.amount === "" ? "" : num(Number(entry.amount))} onFocus={(e) => e.target.select()} onChange={(e) => onChange({ ...entry, amount: e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 9) })} className="h-14 min-w-0 flex-1 rounded-xl border-2 border-line px-4 text-right font-display text-[28px] font-bold outline-none focus:border-brand" />
          <span className="font-display text-[20px] font-bold text-muted">F</span>
          <button type="button" data-testid="cash-exact" onClick={() => onChange({ ...entry, amount: String(exact) })} className="h-14 rounded-xl bg-ink px-6 text-[16px] font-bold text-white hover:bg-charcoal-2">
            {exactLabel} · {fcfa(exact)}
          </button>
        </div>
      ) : (
        <CashCounter counts={entry.counts} onChange={(counts) => onChange({ ...entry, counts })} />
      )}
    </div>
  );
}

/** Vrai quand la requête CSS correspond (ex. « (min-width: 640px) ») : permet de choisir une disposition sans doubler le contenu. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const h = () => setOn(m.matches);
    h();
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, [query]);
  return on;
}

/**
 * Bouton ⓘ qui déplie une aide courte (au lieu d'un long paragraphe permanent). À placer dans une ligne `flex flex-wrap` :
 * l'aide s'affiche pleine largeur sous la ligne, sans bulle qui déborde sur petit écran.
 */
export function Help({ title = "Aide", children }: { title?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={title} aria-expanded={open} onClick={() => setOpen(!open)} className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${open ? "bg-sky-100 text-sky-800" : "text-stone-500 hover:bg-stone-200"}`}>
        <Info size={22} aria-hidden />
      </button>
      {open && (
        <div role="note" className="order-last basis-full rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">
          {children}
        </div>
      )}
    </>
  );
}

/**
 * Champ date ou heure qui garde la même allure partout (Safari sur iPhone affiche sinon une fine barre vide) :
 * texte lisible, icône, bouton « effacer » ; au toucher, le sélecteur natif s'ouvre.
 */
export function DateField({ value, onChange, kind = "date", min, label, placeholder, className = "" }: { value: string; onChange: (v: string) => void; kind?: "date" | "time"; min?: string; label: string; placeholder?: string; className?: string }) {
  const shown = !value ? "" : kind === "date" ? new Date(`${value}T00:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" }) : value;
  const Icon = kind === "date" ? CalendarDays : Clock;
  return (
    <div className={`relative mt-1 ${className}`}>
      <div aria-hidden className={`${FIELD} flex min-h-12 items-center justify-between gap-2 ${value ? "" : "text-stone-400"}`}>
        <span className="truncate">{shown || placeholder || (kind === "date" ? "Choisir une date" : "Choisir une heure")}</span>
        {!value && <Icon size={20} className="shrink-0 text-stone-500" />}
      </div>
      <input
        type={kind}
        aria-label={label}
        {...(min ? { min } : {})}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => void (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.()}
        className={`absolute inset-0 h-full w-full cursor-pointer opacity-0 ${value ? "w-[calc(100%-3rem)]" : ""}`}
      />
      {value && (
        <button type="button" aria-label={`Effacer : ${label}`} onClick={() => onChange("")} className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-stone-500 hover:bg-stone-100">
          <X size={18} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Interrupteur actif / inactif, zone tactile de 44 px. */
export function Switch({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className="flex h-11 w-14 shrink-0 items-center justify-center disabled:opacity-40">
      <span className={`flex h-7 w-12 items-center rounded-full px-0.5 transition ${checked ? "bg-emerald-600" : "bg-stone-300"}`}>
        <span className={`h-6 w-6 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : ""}`} />
      </span>
    </button>
  );
}

/** Signature discrète de l'éditeur de l'application. */
export function PoweredBy({ className = "" }: { className?: string }) {
  return (
    <p data-testid="powered-by" className={`select-none text-center text-xs font-medium text-stone-400 ${className}`}>
      Powered by AMA Universal Solution
    </p>
  );
}

const BLOCK_STYLE: Record<string, string> = {
  normal: "",
  bold: "font-bold",
  // agrandissement en hauteur seulement (comme l'imprimante) : la largeur du papier reste celle des caractères
  big: "font-bold origin-top-left [transform:scaleY(1.6)] mb-[0.7em]",
  huge: "font-bold origin-top-left [transform:scaleY(2.4)] mb-[1.4em]",
};

/** Aperçu à l'écran d'un ticket, avec la mise en forme du modèle choisi (logo, gras, grandes lignes, filets). */
export function TicketPreview({ lines, style = "classic", logo = "", className = "", testId }: { lines: readonly string[]; style?: string; logo?: string; className?: string; testId?: string }) {
  const st = (["classic", "brand", "compact", "call", "frame"].includes(style) ? style : "classic") as "classic" | "brand" | "compact" | "call" | "frame";
  const blocks = ticketBlocks(lines, st);
  const cols = Math.max(1, ...lines.map((l) => l.length));
  return (
    <div style={{ containerType: "inline-size" }} className="w-full">
    <div className={`ticket mx-auto box-border rounded-lg border bg-white p-3 ${className}`} style={{ fontSize: `min(14px, calc((100cqw - 26px) / ${cols * 0.62}))`, width: `calc(${cols}ch + 26px)`, maxWidth: "100%" }} data-testid={testId} data-style={st}>
      {blocks.map((b, i) =>
        b.logo ? (
          <div key={i} data-testid="ticket-logo" className="mb-1 flex justify-center">
            <img src={logo || "/logo-ticket.png"} alt="Logo du ticket" className={`max-h-20 object-contain ${logo ? "rounded bg-ink p-1" : ""}`} />
          </div>
        ) : (
          <pre key={i} data-weight={b.weight} className={`m-0 whitespace-pre font-[inherit] ${BLOCK_STYLE[b.weight]} ${b.center ? "text-center" : ""} ${b.rule ? "text-stone-400" : ""}`}>
            {b.text || " "}
          </pre>
        ),
      )}
      {st === "compact" ? null : <div className="h-2" />}
    </div>
    </div>
  );
}

/** Barre de pages : « 26–50 sur 120 » avec Précédent / Suivant. Rien n'est affiché quand tout tient sur une page. */
export function Pager({ page, size, total, onPage, className = "" }: { page: number; size: number; total: number; onPage: (p: number) => void; className?: string }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return null;
  const from = page * size + 1;
  const to = Math.min(total, (page + 1) * size);
  return (
    <nav aria-label="Pages" className={`mt-3 flex items-center justify-between gap-2 ${className}`} data-testid="pager">
      <Btn className="!py-2" disabled={page <= 0} onClick={() => onPage(page - 1)}>
        ‹ Précédent
      </Btn>
      <span className="text-center text-sm text-stone-600" aria-live="polite">
        {from}–{to} sur {total}
        <span className="block text-xs text-stone-400">
          page {page + 1} / {pages}
        </span>
      </span>
      <Btn className="!py-2" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
        Suivant ›
      </Btn>
    </nav>
  );
}

const fold = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/**
 * Choix d'un article dans une longue liste : UN seul champ. On clique ou on tape quelques lettres (sans accents ni majuscules) :
 * la liste filtrée s'ouvre dessous ; ↑/↓ puis Entrée, ou un clic, choisissent. S'il ne reste qu'un article, il est choisi tout seul.
 */
export function ItemPicker({ items, value, onChange, label, placeholder = "Choisir un article…", className = FIELD, emptyLabel, wrapClassName = "w-full" }: { items: { id: string; name: string; hint?: string }[]; value: string; onChange: (id: string) => void; label: string; searchLabel?: string; placeholder?: string | null; className?: string; /** choix « aucun » en tête de liste (champ facultatif ou filtre « tous ») */ emptyLabel?: string; wrapClassName?: string }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const listId = useId();
  const needle = fold(q.trim());
  const found = needle ? items.filter((i) => fold(i.name).includes(needle)) : items;
  const shown = emptyLabel !== undefined && !needle ? [{ id: "", name: emptyLabel }, ...found] : found;
  const cur = items.find((i) => i.id === value);
  const text = (i: { name: string; hint?: string }) => `${i.name}${i.hint ? ` (${i.hint})` : ""}`;
  // la liste des articles peut arriver après la saisie : on choisit aussi l'unique article trouvé à ce moment-là
  const only = needle && found.length === 1 ? found[0]!.id : null;
  useEffect(() => {
    if (only && only !== value) onChange(only);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [only, items.length]);
  const choose = (id: string) => {
    onChange(id);
    setQ("");
    setOpen(false);
  };
  return (
    <div className={`relative ${wrapClassName}`}>
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        data-value={value}
        autoComplete="off"
        placeholder={cur ? text(cur) : (emptyLabel ?? placeholder ?? "Rechercher…")}
        className={`${className} pr-9`}
        value={open ? q : cur ? text(cur) : ""}
        onFocus={() => (setOpen(true), setQ(""), setHi(0))}
        onBlur={() => setOpen(false)}
        onChange={(e) => (setQ(e.target.value), setOpen(true), setHi(0))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setOpen(true), setHi((h) => Math.min(h + 1, shown.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
          else if (e.key === "Enter" && open && shown[hi]) (e.preventDefault(), choose(shown[hi]!.id));
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      <ChevronDown size={18} aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-stone-500" />
      {open && (
        <ul id={listId} role="listbox" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-auto rounded-xl border border-stone-200 bg-white py-1 shadow-lg">
          {shown.map((i, n) => (
            <li
              key={i.id}
              role="option"
              aria-selected={i.id === value}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setHi(n)}
              onClick={() => choose(i.id)}
              className={`cursor-pointer px-3 py-2.5 text-[15px] ${n === hi ? "bg-stone-100" : ""} ${i.id === value ? "font-semibold" : ""} ${i.id === "" ? "text-stone-500" : ""}`}
            >
              {text(i)}
            </li>
          ))}
          {shown.length === 0 && <li className="px-3 py-2.5 text-sm text-amber-700">Aucun résultat pour « {q.trim()} ».</li>}
        </ul>
      )}
    </div>
  );
}

/** Astérisque des champs obligatoires (n'entre pas dans le nom lu par les lecteurs d'écran). */
export function Req() {
  return (
    <span className="text-red-600" aria-hidden>
      {" "}*
    </span>
  );
}

export function ReqNote() {
  return (
    <p className="text-xs text-stone-500">
      <span className="text-red-600">*</span> champ obligatoire
    </p>
  );
}
