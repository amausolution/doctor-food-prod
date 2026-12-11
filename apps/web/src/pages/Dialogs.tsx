import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Banknote, Check } from "lucide-react";
import { api, type Approval } from "../api";
import { Btn, CashCounter, ErrorBanner, FIELD, Modal, PayLogo, Numpad, TicketPreview, cleanCounts, countTotal, errMsg, fcfa, num, useApproved } from "../ui";

export interface PaymentInput {
  method: "cash" | "mobile_money";
  amount: number;
  provider?: string;
  reference?: string;
  tendered?: number;
}

type PayKey = "cash" | "wave" | "orange_money";
const PAY_ORDER: PayKey[] = ["cash", "wave", "orange_money"];
const PAY_LABEL: Record<PayKey, string> = { cash: "Espèces", wave: "Wave", orange_money: "Orange Money" };

/**
 * Encaissement. Un ou plusieurs moyens cumulables (espèces, Wave, Orange Money) : on touche les moyens voulus, puis on saisit le montant de
 * chacun au pavé numérique (ou au clavier). Espèces = le reste du total une fois les paiements mobiles déduits ; Wave / Orange Money = montant exact.
 */
export function PaymentDialog({ total, initialMethod = "cash", initialProvider = "wave", onClose, onPay }: { total: number; initialMethod?: "cash" | "mobile_money"; initialProvider?: string; onClose: () => void; onPay: (p: PaymentInput[], approval?: Approval) => Promise<void> }) {
  const first: PayKey = initialMethod === "cash" ? "cash" : initialProvider === "orange_money" ? "orange_money" : "wave";
  const [amounts, setAmounts] = useState<Partial<Record<PayKey, string>>>(first === "cash" ? { cash: "" } : { [first]: String(total) });
  const [active, setActive] = useState<PayKey>(first);
  const [fresh, setFresh] = useState<PayKey | null>(first === "cash" ? null : first); // montant pré-rempli : le premier chiffre tapé le remplace
  const [refs, setRefs] = useState<Partial<Record<PayKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = useApproved();

  const selected = PAY_ORDER.filter((k) => k in amounts);
  const amountOf = (k: PayKey) => Number(amounts[k] || 0);
  const mobileKeys = selected.filter((k) => k !== "cash");
  const mobileSum = mobileKeys.reduce((n, k) => n + amountOf(k), 0);
  const cashSelected = "cash" in amounts;
  const cashDue = cashSelected ? Math.max(0, total - mobileSum) : 0;
  const given = amountOf("cash");
  const change = Math.max(0, given - cashDue);
  const over = mobileSum > total; // les paiements mobiles dépassent le total : refusé, jamais arrondi en silence
  const short = !cashSelected ? total - mobileSum : 0; // sans espèces, il faut couvrir exactement le total
  const valid = !over && (cashDue > 0 ? given >= cashDue : mobileSum === total);
  const restFor = (k: PayKey) => Math.max(0, total - (mobileSum - (k === "cash" ? 0 : amountOf(k))));
  const quick = active === "cash" && cashDue > 0 ? [...new Set([cashDue, ...[500, 1000, 2000, 5000, 10000].map((v) => Math.ceil(cashDue / v) * v)])].filter((v) => v >= cashDue).slice(0, 5) : [];

  const set = (k: PayKey, v: string) => setAmounts((a) => ({ ...a, [k]: v }));
  /** Saisie d'un chiffre (pavé ou clavier) ou effacement sur le montant sélectionné. */
  const typeInto = (k: PayKey, cur: string, next: string) => {
    const added = next.length === cur.length + 1 && next.startsWith(cur) ? next.slice(-1) : null;
    set(k, added !== null && fresh === k ? added.replace(/^0+(?=\d)/, "") : next);
    setFresh(null);
  };
  const activate = (k: PayKey) => (setActive(k), setFresh(amounts[k] ? k : null));
  const toggle = (k: PayKey) => {
    if (k in amounts) {
      if (selected.length === 1) return; // au moins un moyen
      const next = { ...amounts };
      delete next[k];
      setAmounts(next);
      if (active === k) setActive(PAY_ORDER.find((x) => x in next) ?? first);
      return;
    }
    // un nouveau moyen mobile reprend ce qui reste à payer, sauf si des espèces couvrent déjà le reste
    const pre = k === "cash" || cashSelected ? "" : String(Math.max(0, total - mobileSum));
    set(k, pre);
    setActive(k);
    setFresh(pre ? k : null);
  };

  // Clavier physique : les chiffres vont au montant sélectionné (sauf quand on écrit dans la référence).
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((document.activeElement as HTMLElement | null)?.tagName === "INPUT") return;
      const cur = amounts[active] ?? "";
      if (/^\d$/.test(e.key)) typeInto(active, cur, (cur + e.key).replace(/^0+(?=\d)/, "").slice(0, 9));
      else if (e.key === "Backspace") typeInto(active, cur, cur.slice(0, -1));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [active, amounts, fresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const payments: PaymentInput[] = [];
      for (const k of mobileKeys) {
        const n = amountOf(k);
        if (n > 0) payments.push({ method: "mobile_money", amount: n, provider: k, ...(refs[k]?.trim() ? { reference: refs[k]!.trim() } : {}) });
      }
      if (cashDue > 0) payments.push({ method: "cash", amount: cashDue, tendered: given });
      await ask((approval) => onPay(payments, approval));
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  const tile = (k: PayKey) => {
    const on = k in amounts;
    return (
      <button key={k} type="button" aria-pressed={on} aria-label={PAY_LABEL[k]} onClick={() => toggle(k)} className={`relative flex h-[64px] items-center justify-center overflow-hidden rounded-xl bg-white text-[15px] font-semibold ${on ? "border-2 border-brand shadow-sm" : "border border-line hover:border-stone-300"}`}>
        {k === "cash" ? (
          <span className="flex flex-col items-center gap-0.5">
            <Banknote size={24} aria-hidden className="text-emerald-700" />
            Espèces
          </span>
        ) : (
          <span className={`flex h-full w-full items-center justify-center ${k === "wave" ? "" : "p-1.5"}`}>
            <PayLogo kind={k} />
          </span>
        )}
        {on && (
          <span aria-hidden className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-brand text-white">
            <Check size={13} strokeWidth={3} />
          </span>
        )}
      </button>
    );
  };

  return (
    <Modal
      title="Encaisser"
      size="xl"
      onClose={busy ? undefined : onClose}
      footer={
        <>
          <ErrorBanner error={error} />
          <Btn tone="ok" className="w-full !py-3.5 text-lg" disabled={!valid || busy} onClick={() => void pay()}>
            {busy ? "Validation…" : "Valider le paiement"}
          </Btn>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-3">
          <div className="text-center">
            <div className="text-sm text-stone-500">Total à payer</div>
            <div className="text-4xl font-black" data-testid="pay-total">
              {fcfa(total)}
            </div>
          </div>

          <div role="group" aria-label="Moyens de paiement (plusieurs possibles)">
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">Moyens de paiement · plusieurs possibles</div>
            <div className="grid grid-cols-3 gap-2">{PAY_ORDER.map(tile)}</div>
          </div>

          <div className="space-y-2" aria-label="Répartition du paiement">
            {selected.map((k) => {
              const isActive = active === k;
              const val = amountOf(k);
              return (
                <div key={k} className={`rounded-xl border-2 p-2.5 ${isActive ? "border-brand bg-brand-soft/40" : "border-line bg-white"}`}>
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-[15px] font-semibold">{PAY_LABEL[k]}</span>
                    {k !== "cash" && restFor(k) > 0 && val !== restFor(k) && (
                      <button type="button" aria-label={`Montant exact ${PAY_LABEL[k]}`} onClick={() => (set(k, String(restFor(k))), setActive(k), setFresh(k))} className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-sm font-semibold hover:bg-ground">
                        Exact
                      </button>
                    )}
                    <button type="button" aria-label={k === "cash" ? "Montant remis" : `Montant ${PAY_LABEL[k]}`} aria-pressed={isActive} onClick={() => activate(k)} className="min-w-[120px] rounded-lg bg-stone-100 px-3 py-1.5 text-right text-xl font-bold">
                      {amounts[k] ? num(val) : "0"}
                    </button>
                  </div>
                  {k === "cash" && cashSelected && mobileSum > 0 && <div className="mt-1 text-right text-xs text-stone-500">Part en espèces à régler : {fcfa(cashDue)}</div>}
                  {k !== "cash" && isActive && (
                    <label className="mt-2 block text-xs font-medium text-stone-600">
                      Référence de la transaction <span className="font-normal text-stone-500">(facultatif)</span>
                      <input className={`${FIELD} mt-1 uppercase`} value={refs[k] ?? ""} onChange={(e) => setRefs((r) => ({ ...r, [k]: e.target.value.replace(/[^A-Za-z0-9._-]/g, "") }))} placeholder="ex. T240310ABC" />
                    </label>
                  )}
                </div>
              );
            })}
          </div>

          <div className="space-y-1.5">
            {cashSelected && mobileSum > 0 && !over && (
              <div className="rounded-xl bg-amber-50 p-2.5 text-center text-sm font-semibold text-amber-900" data-testid="cash-rest">
                Reste à payer en espèces : {fcfa(cashDue)}
              </div>
            )}
            {over && (
              <div className="rounded-xl bg-red-50 p-2.5 text-center text-sm font-semibold text-red-800" role="alert">
                Les paiements mobiles dépassent le total de {fcfa(mobileSum - total)}
              </div>
            )}
            {short > 0 && !over && (
              <div className="rounded-xl bg-amber-50 p-2.5 text-center text-sm font-semibold text-amber-900" data-testid="mobile-short">
                Il manque {fcfa(short)} : ajoutez un moyen ou complétez un montant
              </div>
            )}
            {cashDue > 0 && !over && (
              <div className={`rounded-xl p-2.5 text-center text-lg font-bold ${given >= cashDue ? "bg-emerald-50 text-emerald-800" : "bg-stone-50 text-stone-400"}`} data-testid="change">
                Monnaie à rendre : {fcfa(change)}
              </div>
            )}
          </div>
        </div>

        <div className="min-w-0">
          <div className="mb-2 flex items-baseline justify-between text-sm text-stone-500">
            <span>Montant saisi : {PAY_LABEL[active]}</span>
          </div>
          {quick.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {quick.map((v) => (
                <button key={v} type="button" onClick={() => (set("cash", String(v)), setFresh("cash"))} className="rounded-lg bg-stone-100 px-3 py-2 font-semibold hover:bg-stone-200">
                  {v === cashDue ? "Compte juste" : num(v)}
                </button>
              ))}
            </div>
          )}
          <Numpad value={amounts[active] ?? ""} onChange={(v) => typeInto(active, amounts[active] ?? "", v)} />
        </div>
      </div>
    </Modal>
  );
}

/** Fenêtre d'aperçu d'un ticket : papier centré sur fond gris, Partager et Fermer en pied (plein écran en bas sur téléphone). */
export function TicketSheet({ title, status, meta, lines, style = "classic", logo = "", testId = "receipt", children, onClose }: { title: string; status?: React.ReactNode; meta?: React.ReactNode; lines: string[]; style?: string; logo?: string; testId?: string; children?: React.ReactNode; onClose: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  const share = async () => {
    const text = lines.join("\n");
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title, text });
        return;
      }
      await navigator.clipboard.writeText(text);
      setNote("Ticket copié : collez-le dans votre messagerie.");
    } catch (e) {
      if ((e as Error).name !== "AbortError") setNote("Partage impossible sur cet appareil.");
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 sm:items-center sm:p-4" role="dialog" aria-label={title}>
      <div className="flex h-[calc(100dvh-40px)] w-full max-w-lg flex-col overflow-hidden rounded-t-[22px] bg-white text-ink shadow-2xl sm:h-auto sm:max-h-[92dvh] sm:rounded-2xl">
        <div className="shrink-0 space-y-2 border-b border-stone-200 px-4 pb-3 pt-2.5">
          <span aria-hidden className="mx-auto block h-1 w-10 rounded-full bg-stone-300 sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-2xl font-bold">{title}</h2>
            <button type="button" aria-label="Fermer" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-[10px] bg-[#F5F3EE] text-xl">
              ×
            </button>
          </div>
          {(status || meta) && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-stone-600">
              {status}
              {meta && <span>{meta}</span>}
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto bg-[#EDEAE4] px-3 py-5">
          {children}
          <TicketPreview lines={lines} style={style} logo={logo} className="!rounded-none shadow-[0_2px_10px_rgba(47,43,42,0.14)]" testId={testId} />
        </div>
        <div className="shrink-0 border-t border-stone-200 bg-white px-4 pb-5 pt-3">
          {note && <p role="status" className="mb-2 text-center text-sm font-semibold text-emerald-800">{note}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => void share()} className="h-[52px] rounded-xl border border-stone-300 bg-white font-semibold">
              Partager
            </button>
            <button type="button" onClick={onClose} className="h-[52px] rounded-xl bg-brand font-bold text-white">
              Fermer
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ReceiptDialog({ title, lines, extra, onClose }: { title: string; lines: string[]; extra?: React.ReactNode; onClose: () => void }) {
  // modèle de ticket choisi sur ce poste (absent sur téléphone : aperçu classique)
  const [fmt, setFmt] = useState<{ style: string; logo: string }>({ style: "classic", logo: "" });
  useEffect(() => {
    let alive = true;
    void api<{ style?: string }>("/printer")
      .then((r) => alive && setFmt((f) => ({ ...f, style: r.style ?? "classic" })))
      .catch(() => undefined);
    void api<{ logo?: string }>("/printer/sample")
      .then((r) => alive && setFmt((f) => ({ ...f, logo: r.logo ?? "" })))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return (
    <TicketSheet title={title} lines={lines} style={fmt.style} logo={fmt.logo} onClose={onClose}>
      {extra}
    </TicketSheet>
  );
}

export function MovementDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<"in" | "out">("out");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api("/session/movement", { body: { kind, amount: Number(amount), reason } });
      onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title="Entrée / sortie d'espèces" onClose={onClose}>
      <div className="mb-3 grid grid-cols-2 gap-2">
        <Btn tone={kind === "out" ? "primary" : "neutral"} onClick={() => setKind("out")}>
          Sortie
        </Btn>
        <Btn tone={kind === "in" ? "primary" : "neutral"} onClick={() => setKind("in")}>
          Entrée
        </Btn>
      </div>
      <p className="mb-3 rounded-lg bg-stone-100 p-2.5 text-sm text-stone-700">{kind === "out" ? "La sortie s'enregistre tout de suite. Le gérant la valide ou la rejette ensuite, même à distance." : "Une entrée n'a pas besoin de validation : l'argent est encaissé."}</p>
      <div className="mb-2 rounded-lg bg-stone-100 p-3 text-right text-3xl font-bold">{amount ? num(Number(amount)) : "0"}</div>
      <Numpad value={amount} onChange={setAmount} />
      <label className="mt-3 block text-sm font-medium">
        Motif (obligatoire)
        <input className="mt-1 w-full rounded-lg border p-3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. achat de glace" />
      </label>
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={!amount || Number(amount) < 1 || !reason.trim()} onClick={() => void save()}>
        Enregistrer
      </Btn>
    </Modal>
  );
}

export function NoSaleDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const ask = useApproved();
  const save = async () => {
    try {
      await ask((approval) => api("/session/no-sale", { body: { reason, ...(approval ? { approval } : {}) } }));
      onDone();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title="Ouvrir le tiroir sans vente" onClose={onClose}>
      <p className="mb-3 text-sm text-stone-600">Chaque ouverture sans vente est enregistrée avec son motif et le manager qui l'a autorisée.</p>
      <label className="block text-sm font-medium">
        Motif
        <input className="mt-1 w-full rounded-lg border p-3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="ex. échange de monnaie" />
      </label>
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={!reason.trim()} onClick={() => void save()}>
        Ouvrir le tiroir
      </Btn>
    </Modal>
  );
}

interface PrinterInfo {
  current: string;
  codePage: number | "ascii";
  drawerPin: number;
  style?: string;
  logoError?: string | null;
  description: string;
  printers: { name: string; default: boolean }[];
  listError: string | null;
  supported: boolean;
}

export function PrinterDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<PrinterInfo | null>(null);
  const [choice, setChoice] = useState("");
  const [codePage, setCodePage] = useState<string>("19");
  const [pin, setPin] = useState("0");
  const [style, setStyle] = useState("classic");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState<{ lines: string[]; logo: string }>({ lines: [], logo: "" });
  const ask = useApproved();

  const load = async () => {
    try {
      void api<{ lines: string[]; logo: string }>("/printer/sample").then(setSample, () => undefined);
      const r = await api<PrinterInfo>("/printer");
      setInfo(r);
      setChoice(r.current);
      setCodePage(String(r.codePage));
      setPin(String(r.drawerPin));
      setStyle(r.style ?? "classic");
    } catch (e) {
      setError(errMsg(e));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const save = async () => {
    setError(null);
    try {
      await ask((approval) => api("/printer", { method: "PUT", body: { name: choice, codePage: codePage === "ascii" ? "ascii" : Number(codePage), drawerPin: Number(pin), style, ...(approval ? { approval } : {}) } }));
      setMsg("Réglages enregistrés : le modèle choisi sera utilisé pour tous les prochains tickets");
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const test = async (drawer: boolean) => {
    setBusy(true);
    setMsg(null);
    setError(null);
    try {
      const r = await api<{ ok: boolean; error: string | null }>("/printer/test", { body: { drawer } });
      if (r.ok) setMsg(drawer ? "Ticket d'essai envoyé, le tiroir doit s'ouvrir" : "Ticket d'essai envoyé");
      else setError(`Échec : ${r.error}`);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Imprimante et tiroir-caisse" onClose={onClose}>
      {!info ? (
        <ErrorBanner error={error} />
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-stone-600">Imprimante Xprinter ou autre : branchez-la en USB et installez son pilote Windows, puis choisissez-la ici. Le tiroir-caisse se branche sur l'imprimante : il s'ouvre tout seul après une vente en espèces.</p>
          {!info.supported ? (
            <p className="rounded-lg bg-amber-50 p-3 text-sm">Le choix d'imprimante n'est disponible que sur le poste Windows. Ici les tickets s'affichent à l'écran.</p>
          ) : (
            <>
              <label className="block text-sm font-medium">
                Imprimante
                <select aria-label="Imprimante" className="mt-1 w-full rounded-lg border p-3" value={choice} onChange={(e) => setChoice(e.target.value)}>
                  <option value="">— Aucune (ticket à l'écran seulement) —</option>
                  {info.printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                      {p.default ? " (par défaut Windows)" : ""}
                    </option>
                  ))}
                  {choice && !info.printers.some((p) => p.name === choice) && <option value={choice}>{choice} (introuvable)</option>}
                </select>
              </label>
              {info.listError && <p className="text-sm text-red-700">Impossible de lister les imprimantes : {info.listError}</p>}
              <label className="block text-sm font-medium">
                Modèle de ticket
                <select aria-label="Modèle de ticket" className="mt-1 w-full rounded-lg border p-3" value={style} onChange={(e) => setStyle(e.target.value)}>
                  <option value="classic">Classique : texte, TOTAL en gras</option>
                  <option value="call">Numéro d'appel : numéro en très grand</option>
                  <option value="frame">Cadre : filets autour de l'en-tête et du TOTAL</option>
                  <option value="brand">Avec logo : logo en tête, nom et TOTAL en grand</option>
                  <option value="compact">Compact : moins de papier</option>
                </select>
              </label>
              {info.logoError && style === "brand" && <p className="text-sm text-red-700" data-testid="logo-error">{info.logoError}</p>}
              <div>
                <p className="mb-1 text-sm font-medium">Aperçu du modèle</p>
                <TicketPreview lines={sample.lines} style={style} logo={sample.logo} className="max-h-60 overflow-auto" testId="style-preview" />
              </div>
              <div className="grid grid-cols-2 gap-3 text-sm font-medium">
                <label>
                  Accents (table de caractères)
                  <select aria-label="Table de caractères" className="mt-1 w-full rounded-lg border p-2" value={codePage} onChange={(e) => setCodePage(e.target.value)}>
                    <option value="19">Standard (CP858)</option>
                    <option value="2">Variante (CP850)</option>
                    <option value="16">Variante (Windows-1252)</option>
                    <option value="0">Variante (CP437)</option>
                    <option value="ascii">Sans accents</option>
                  </select>
                </label>
                <label>
                  Tiroir-caisse (broche)
                  <select aria-label="Broche du tiroir" className="mt-1 w-full rounded-lg border p-2" value={pin} onChange={(e) => setPin(e.target.value)}>
                    <option value="0">Standard (broche 2)</option>
                    <option value="1">Variante (broche 5)</option>
                  </select>
                </label>
              </div>
              <Btn tone="primary" className="w-full" disabled={choice === info.current && codePage === String(info.codePage) && pin === String(info.drawerPin) && style === (info.style ?? "classic")} onClick={() => void save()}>
                Enregistrer ces réglages
              </Btn>
              <div className="grid grid-cols-2 gap-2 border-t pt-3">
                <Btn disabled={busy || !info.current} onClick={() => void test(false)}>
                  Imprimer un ticket d'essai
                </Btn>
                <Btn disabled={busy || !info.current} onClick={() => void test(true)}>
                  Essai + ouvrir le tiroir
                </Btn>
              </div>
            </>
          )}
          {msg && <p className="font-semibold text-emerald-700">{msg}</p>}
          <ErrorBanner error={error} />
        </div>
      )}
    </Modal>
  );
}

export function XReportDialog({ onClose }: { onClose: () => void }) {
  const [lines, setLines] = useState<string[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ lines: string[] }>("/session/x")
      .then((r) => setLines(r.lines))
      .catch((e) => setError(errMsg(e)));
  }, []);
  const print = async () => {
    const r = await api<{ printed: boolean }>("/session/x/print", { body: {} });
    setMsg(r.printed ? "Envoyé à l'imprimante" : "Imprimante indisponible");
  };
  return (
    <Modal title="Rapport X (point en cours)" onClose={onClose}>
      <p className="mb-2 text-sm text-stone-600">Le X ne clôture rien : la caisse reste ouverte.</p>
      <ErrorBanner error={error} />
      {lines && (
        <pre className="ticket max-h-[50vh] overflow-auto rounded-lg border bg-stone-50 p-3 text-sm" data-testid="x-report">
          {lines.join("\n")}
        </pre>
      )}
      {msg && <p className="mt-2 font-semibold text-emerald-700">{msg}</p>}
      <div className="mt-4 flex gap-2">
        <Btn className="flex-1" onClick={onClose}>
          Fermer
        </Btn>
        <Btn tone="primary" className="flex-1" disabled={!lines} onClick={() => void print()}>
          Imprimer
        </Btn>
      </div>
    </Modal>
  );
}

/** Adresse de l'écran de cuisine à ouvrir sur la tablette (réseau local du restaurant, sans internet). */
/** Code à 6 chiffres pour reconnecter un téléphone (icône installée qui affiche « Connexion à la caisse perdue »). */
function PairCode() {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="rounded-xl bg-ground p-4" data-testid="pair-code-box">
      <div className="font-semibold">Un téléphone affiche « Connexion perdue » ?</div>
      <p className="mt-1 text-sm text-stone-700">Générez un code, puis tapez-le sur le téléphone (« Saisir le code de connexion »). Il est valable 10 minutes et ne sert qu'une fois.</p>
      {code && (
        <div className="mt-3 text-center font-mono text-4xl font-bold tracking-[0.3em]" data-testid="pair-code">
          {code}
        </div>
      )}
      <ErrorBanner error={error} />
      <Btn className="mt-3" onClick={() => api<{ code: string }>("/lan/code", { method: "POST", body: {} }).then((r) => (setCode(r.code), setError(null)), (e) => setError(errMsg(e)))}>
        {code ? "Nouveau code" : "Générer un code"}
      </Btn>
    </div>
  );
}

export function LanDialog({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<{ enabled: boolean; urls: string[] } | null>(null);
  const [qr, setQr] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ enabled: boolean; urls: string[] }>("/lan")
      .then(async (r) => {
        setInfo(r);
        const entries = await Promise.all(r.urls.map(async (u) => [u, await QRCode.toDataURL(u, { margin: 1, width: 220 })] as const));
        setQr(Object.fromEntries(entries));
      })
      .catch((e) => setError(errMsg(e)));
  }, []);
  return (
    <Modal title="Cuisine sur tablette" onClose={onClose} wide>
      <ErrorBanner error={error} />
      <div className="space-y-4 text-[15px]">
        <p>
          La tablette de cuisine se connecte directement à ce PC par le Wi-Fi du restaurant. <strong>Internet n'est pas nécessaire</strong> : une coupure ne change rien.
        </p>
        {info && !info.enabled && <p className="rounded-xl bg-amber-50 p-3 text-amber-900">L'accès tablette est désactivé sur ce poste.</p>}
        {info?.enabled && info.urls.length === 0 && (
          <p className="rounded-xl bg-amber-50 p-3 text-amber-900" data-testid="lan-none">
            Ce PC n'est connecté à aucun réseau local. Branchez-le au Wi-Fi ou au routeur du restaurant, puis rouvrez cette fenêtre.
          </p>
        )}
        {info?.urls.map((u) => (
          <div key={u} className="flex flex-wrap items-center gap-4 rounded-xl bg-ground p-4" data-testid="lan-url">
            {qr[u] && <img src={qr[u]} alt="QR code de la cuisine" className="h-[160px] w-[160px] rounded-lg bg-white p-1" />}
            <div className="min-w-0 flex-1">
              <div className="text-sm text-muted">Sur la tablette, scannez le code ou ouvrez cette adresse :</div>
              <div className="mt-1 break-all font-mono text-[15px] font-semibold">{u}</div>
              <Btn className="mt-2" onClick={() => void navigator.clipboard?.writeText(u)}>
                Copier l'adresse
              </Btn>
            </div>
          </div>
        ))}
        <ol className="list-decimal space-y-1 pl-5 text-sm text-stone-700">
          <li>Connectez la tablette au même Wi-Fi que ce PC.</li>
          <li>Ouvrez l'adresse ci-dessus dans le navigateur de la tablette, puis connectez-vous avec un compte « Cuisine ».</li>
          <li>Ajoutez la page à l'écran d'accueil pour la rouvrir d'un geste. La tablette reste connectée.</li>
          <li>Si rien ne s'affiche : autorisez l'accès sur « Réseau privé » quand Windows le demande, et réservez une adresse fixe à ce PC dans le routeur pour que l'adresse ne change pas.</li>
        </ol>
        <PairCode />
        <p className="text-sm text-muted">Seuls les appareils du réseau du restaurant peuvent ouvrir cette page, et seul l'écran de cuisine y est disponible (ni caisse, ni chiffres).</p>
      </div>
    </Modal>
  );
}
