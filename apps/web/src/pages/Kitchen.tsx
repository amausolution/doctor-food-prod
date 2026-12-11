import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Ban, Check, Hand, PackageMinus, Skull, Undo2, Volume2, VolumeX } from "lucide-react";
import { api, type KitchenTicket, type Outage } from "../api";
import { useLive } from "../live";
import { Btn, ErrorBanner, Modal, errMsg, hhmm } from "../ui";

/** Petit « ding » (Web Audio) pour une nouvelle commande : aucun fichier à charger, marche hors ligne. */
export function ding() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ac = new Ctx();
    const now = ac.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.15);
      g.gain.exponentialRampToValueAtTime(0.3, now + i * 0.15 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.15 + 0.4);
      o.connect(g).connect(ac.destination);
      o.start(now + i * 0.15);
      o.stop(now + i * 0.15 + 0.45);
    });
    setTimeout(() => void ac.close(), 1200);
  } catch {
    /* pas de son possible (navigateur) : l'écran suffit */
  }
}

const WARN_MIN = 5;
const LATE_MIN = 10;
const SERVICE: Record<string, string> = {
  dine_in: "Sur place",
  takeaway: "À emporter",
  delivery: "Livraison",
  drive: "Drive",
};

type KLine = KitchenTicket["lines"][number];
const subClass = (x: KLine) => (x.kind === "supplement" ? "font-bold text-amber-300" : x.kind === "modifier" ? (x.name.startsWith("Sans") ? "font-black text-red-300" : "font-black text-emerald-300") : "text-stone-200");

const subClassLight = (x: KLine) =>
  x.kind === "supplement" ? "font-bold text-amber-700" : x.kind === "modifier" ? (x.name.startsWith("Sans") ? "font-black text-[#A81C15]" : "font-black text-emerald-700") : "text-stone-600";

/** Composants d'un menu, puis leurs « Sans … » / « Avec … » : la cuisine voit tout ce que le client a demandé ou refusé. */
function Sub({ lines, parentId, light = false }: { lines: KLine[]; parentId: string; light?: boolean }) {
  const kids = lines.filter((x) => x.parentId === parentId);
  if (!kids.length) return null;
  return (
    <ul className="ml-6 text-base">
      {kids.map((x) => (
        <li key={x.id} className={light ? subClassLight(x) : subClass(x)}>
          {x.kind === "supplement" ? "+ " : x.kind === "menu_component" ? "› " : x.kind === "modifier" ? (x.name.startsWith("Sans") ? "✕ " : "✚ ") : "• "}
          {x.qty > 1 ? `${x.qty} × ` : ""}
          {x.name}
          <Sub lines={lines} parentId={x.id} light={light} />
        </li>
      ))}
    </ul>
  );
}

const STOCK_KIND: Record<string, string> = { ingredient: "Ingrédients", semi_finished: "Semi-finis", resold: "Produits revendus", packaging: "Emballages" };

/** Déclarer un produit ou un ingrédient épuisé : la caisse ne le vend plus tant que la cuisine ne l'a pas réactivé. */
function OutageDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [opts, setOpts] = useState<{
    items: { id: string; name: string; category?: string }[];
    stock: { id: string; name: string; kind?: string }[];
  } | null>(null);
  const [kind, setKind] = useState<"item" | "stock">("stock");
  const [target, setTarget] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<{
      items: { id: string; name: string; category?: string }[];
      stock: { id: string; name: string; kind?: string }[];
    }>("/kitchen/outages").then(setOpts, (e) => setErr(errMsg(e)));
  }, []);
  const list = (kind === "item" ? opts?.items : opts?.stock) ?? [];
  // regroupé : produits par catégorie du menu, ingrédients par famille de stock
  const groupOf = (x: { category?: string; kind?: string }) => (kind === "item" ? x.category || "Autres produits" : STOCK_KIND[x.kind ?? "ingredient"] ?? "Ingrédients");
  const groups = [...new Set(list.map(groupOf))].map((g) => ({ g, rows: list.filter((x) => groupOf(x) === g) }));
  const save = async () => {
    try {
      await api("/kitchen/outages", {
        body: { kind, targetId: target, note: note.trim() || null },
      });
      onDone();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  return (
    <Modal
      title="Signaler une rupture"
      onClose={onClose}
      footer={
        <Btn tone="danger" disabled={!target} onClick={() => void save()}>
          Déclarer la rupture
        </Btn>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={err} />
        <div role="tablist" className="grid grid-cols-2 gap-2">
          {(
            [
              ["stock", "Un ingrédient"],
              ["item", "Un produit"],
            ] as const
          ).map(([k, t]) => (
            <button key={k} role="tab" aria-selected={kind === k} onClick={() => (setKind(k), setTarget(""))} className={`min-h-11 rounded-xl text-sm font-bold ${kind === k ? "bg-ink text-white" : "bg-stone-100"}`}>
              {t}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted">{kind === "stock" ? "Tous les produits qui utilisent cet ingrédient seront bloqués à la caisse." : "Ce produit ne pourra plus être commandé."}</p>
        <select aria-label="Élément en rupture" value={target} onChange={(e) => setTarget(e.target.value)} className="h-11 w-full rounded-[10px] border border-[#D6D3D1] bg-white px-3 text-[15px]">
          <option value="">— choisir —</option>
          {groups.map(({ g, rows }) => (
            <optgroup key={g} label={g}>
              {rows.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <input aria-label="Remarque" placeholder="Remarque (facultatif)" value={note} onChange={(e) => setNote(e.target.value)} className="h-11 w-full rounded-[10px] border border-[#D6D3D1] px-3 text-[15px]" />
      </div>
    </Modal>
  );
}

export interface Ingredient {
  id: string;
  kind?: string;
  name: string;
  unit: string;
  usable: number;
  expired: number;
  nextDlc: string | null;
  daysLeft: number | null;
  status: "expired" | "soon" | "ok";
}
const dlcText = (i: Ingredient) => (i.nextDlc ? `DLC ${i.nextDlc.split("-").reverse().join("/")}${i.daysLeft === 0 ? " · aujourd'hui" : i.daysLeft !== null ? ` · ${i.daysLeft} j` : ""}` : "sans date");

/** Sorties d'ingrédients de la cuisine : on prend toujours dans les lots valides (DLC la plus proche), jamais dans le périmé. */
function IngredientsDialog({ items, onClose, onChange }: { items: Ingredient[]; onClose: () => void; onChange: () => void }) {
  return (
    <Modal title="Ingrédients : sorties et dates limites" size="xl" onClose={onClose}>
      <IngredientsList items={items} onChange={onChange} />
    </Modal>
  );
}

/** Stock et sorties : quantités utilisables, dates limites, sortie (lots valides d'abord) et périmé à jeter. Cuisine et caisse. */
export function IngredientsList({ items, onChange }: { items: Ingredient[]; onChange: () => void }) {
  const [qty, setQty] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [kindF, setKindF] = useState("all");
  const take = async (i: Ingredient) => {
    setErr(null);
    setMsg(null);
    try {
      const r = await api<{ taken: { lot: string | null; dlc: string | null; qty: number }[] }>(`/kitchen/ingredients/${i.id}/take`, { body: { qty: Number(qty[i.id]) } });
      setMsg(`${i.name} : ${r.taken.map((t) => `${t.qty} ${i.unit}${t.dlc ? ` (DLC ${t.dlc.split("-").reverse().join("/")}${t.lot ? `, lot ${t.lot}` : ""})` : ""}`).join(" + ")} à prendre`);
      setQty((m) => ({ ...m, [i.id]: "" }));
      onChange();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const discard = async (i: Ingredient) => {
    setErr(null);
    try {
      const r = await api<{ discarded: number }>(`/kitchen/ingredients/${i.id}/discard`, { body: {} });
      setMsg(`${i.name} : ${r.discarded} ${i.unit} périmé(s) jeté(s)`);
      onChange();
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const kindsPresent = Object.keys(STOCK_KIND).filter((k) => items.some((i) => (i.kind ?? "ingredient") === k));
  const order = Object.keys(STOCK_KIND);
  const rows = items
    .filter((i) => (kindF === "all" || (i.kind ?? "ingredient") === kindF) && norm(i.name).includes(norm(q.trim())))
    .sort((a, b) => order.indexOf(a.kind ?? "ingredient") - order.indexOf(b.kind ?? "ingredient"));
  return (
    <>
      <div className="space-y-3" data-testid="ingredients">
        <ErrorBanner error={err} />
        {msg && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">{msg}</p>}
        <input aria-label="Chercher un ingrédient" placeholder="Chercher…" value={q} onChange={(e) => setQ(e.target.value)} className="h-11 w-full rounded-[10px] border border-[#D6D3D1] px-3 text-[15px]" />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Catégorie">
          {["all", ...kindsPresent].map((k) => (
            <button key={k} type="button" aria-pressed={kindF === k} onClick={() => setKindF(k)} className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-bold ${kindF === k ? "bg-ink text-white" : "bg-stone-100"}`}>
              {k === "all" ? "Tout" : STOCK_KIND[k]}
            </button>
          ))}
        </div>
        {items.length > 0 && items.every((i) => !((i as { lots?: unknown[] }).lots?.length) && !i.nextDlc) && (
          <p data-testid="dates-unavailable" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Dates limites indisponibles pour le moment (la caisse ne les a pas encore envoyées). Les quantités viennent du stock du serveur ; vos sorties sont transmises à la caisse.</p>
        )}
        {items.length === 0 && <p className="rounded-lg bg-stone-100 p-3 text-sm text-stone-600">Aucun ingrédient reçu pour le moment. Si le restaurant vient d'ouvrir, patientez quelques secondes.</p>}
        {items.length > 0 && rows.length === 0 && <p className="text-sm text-stone-500">Aucun résultat.</p>}
        <ul className="divide-y divide-stone-200">
          {rows.map((i, idx) => (
            <Fragment key={i.id}>
              {kindF === "all" && (idx === 0 || (rows[idx - 1]!.kind ?? "ingredient") !== (i.kind ?? "ingredient")) && <li className="bg-stone-100 px-2 py-1 text-xs font-bold uppercase tracking-wide text-stone-600">{STOCK_KIND[i.kind ?? "ingredient"] ?? "Ingrédients"}</li>}
            <li data-testid={`ingredient-${i.id}`} className={`flex flex-wrap items-center gap-2 py-2 ${i.status === "expired" ? "bg-red-50" : ""}`}>
              <div className="min-w-0 flex-1">
                <div className="font-bold">{i.name}</div>
                <div className="text-xs text-stone-600">
                  {i.usable} {i.unit} utilisable · {dlcText(i)}
                </div>
                {i.status === "expired" && (
                  <div className="text-sm font-bold text-red-700">
                    PÉRIMÉ : {i.expired} {i.unit}. Ne pas utiliser.
                  </div>
                )}
                {i.status === "soon" && <div className="text-sm font-bold text-amber-700">À utiliser en priorité</div>}
              </div>
              {i.status === "expired" && (
                <button type="button" onClick={() => void discard(i)} className="min-h-11 rounded-lg bg-red-600 px-3 font-bold text-white hover:bg-red-700">
                  Jeter le périmé
                </button>
              )}
              <input aria-label={`Quantité à sortir de ${i.name}`} inputMode="numeric" placeholder={i.unit} value={qty[i.id] ?? ""} onChange={(e) => setQty((m) => ({ ...m, [i.id]: e.target.value.replace(/\D/g, "") }))} className="h-11 w-24 rounded-[10px] border border-[#D6D3D1] px-3 text-[15px]" />
              <button type="button" disabled={!Number(qty[i.id])} onClick={() => void take(i)} className="flex min-h-11 items-center gap-1 rounded-lg bg-ink px-3 font-bold text-white disabled:opacity-40">
                <PackageMinus size={16} aria-hidden /> Sortir
              </button>
            </li>
            </Fragment>
          ))}
        </ul>
      </div>
    </>
  );
}

export function Kitchen() {
  const [outages, setOutages] = useState<Outage[]>([]);
  const [outDialog, setOutDialog] = useState(false);
  const [ingr, setIngr] = useState<Ingredient[]>([]);
  const [ingDialog, setIngDialog] = useState(false);
  const expiredSeen = useRef<string>("");
  const [tickets, setTickets] = useState<KitchenTicket[]>([]);
  const [nowIso, setNowIso] = useState(() => new Date().toISOString());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string[]>>({}); // lignes déjà préparées, par commande
  const [sound, setSound] = useState(() => localStorage.getItem("kitchenSound") !== "off");
  const [fresh, setFresh] = useState<Set<string>>(new Set()); // commandes arrivées à l'instant : cadre qui clignote
  const seen = useRef<Set<string> | null>(null);
  const soundRef = useRef(sound);
  soundRef.current = sound;

  const load = useCallback(async () => {
    try {
      const r = await api<{ tickets: KitchenTicket[]; now: string }>("/kitchen");
      setOutages((await api<{ outages: Outage[] }>("/kitchen/outages")).outages);
      const ing = (await api<{ items: Ingredient[] }>("/kitchen/ingredients")).items;
      setIngr(ing);
      const exp = ing.filter((i) => i.status === "expired").map((i) => i.id).sort().join(",");
      if (exp && exp !== expiredSeen.current && soundRef.current) ding(); // un périmé apparaît : alerte sonore
      expiredSeen.current = exp;
      setTickets(r.tickets);
      setNowIso(r.now);
      setError(null);
      // nouvelle commande : son + cadre qui clignote (pas au premier chargement)
      const ids = new Set(r.tickets.filter((t) => t.status === "new").map((t) => t.orderId));
      if (seen.current) {
        const added = [...ids].filter((id) => !seen.current!.has(id));
        if (added.length) {
          if (soundRef.current) ding();
          setFresh((f) => new Set([...f, ...added]));
          setTimeout(() => setFresh((f) => new Set([...f].filter((x) => !added.includes(x)))), 8000);
        }
      }
      seen.current = new Set([...(seen.current ?? []), ...ids]);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);
  useLive(() => void load());

  const move = async (id: string, path: "bump" | "status", status?: string) => {
    try {
      await api(`/kitchen/${id}/${path}`, { body: status ? { status } : {} });
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const clear = async (id: string) => {
    try {
      await api(`/kitchen/outages/${id}/clear`, { body: {} });
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const minutes = (t: KitchenTicket) => Math.max(0, (new Date(nowIso).getTime() - new Date(t.createdAt).getTime()) / 60000);
  const mmss = (ms: number) => {
    const sec = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  };
  const age = (t: KitchenTicket) => mmss(new Date(nowIso).getTime() - new Date(t.createdAt).getTime());
  const top = (t: KitchenTicket) => t.lines.filter((l) => l.parentId === null);
  const isDone = (t: KitchenTicket, id: string) => (done[t.orderId] ?? []).includes(id);
  const toggle = (t: KitchenTicket, id: string) =>
    setDone((d) => ({
      ...d,
      [t.orderId]: isDone(t, id) ? (d[t.orderId] ?? []).filter((x) => x !== id) : [...(d[t.orderId] ?? []), id],
    }));
  const take = (t: KitchenTicket) => void move(t.orderId, "bump"); // nouvelle → en préparation
  const bumpReady = async (t: KitchenTicket) => {
    await move(t.orderId, "bump"); // en préparation → prête
    setDone((d) => ({ ...d, [t.orderId]: top(t).map((l) => l.id) }));
  };

  const byAge = (a: KitchenTicket, b: KitchenTicket) => a.createdAt.localeCompare(b.createdAt);
  const news = tickets.filter((t) => t.status === "new").sort(byAge);
  const preps = tickets.filter((t) => t.status === "preparing").sort(byAge);
  const readys = tickets.filter((t) => t.status === "ready").sort((a, b) => (b.readyAt ?? "").localeCompare(a.readyAt ?? ""));
  const waiting = [...news, ...preps];
  const avg = waiting.length ? Math.round(waiting.reduce((n, t) => n + minutes(t), 0) / waiting.length) : 0;
  const late = waiting.filter((t) => minutes(t) >= LATE_MIN).length;

  /** Bandeau d'une commande : gris à l'heure, jaune en attention, rouge en retard (repères de la maquette). */
  const Band = ({ t, ready = false }: { t: KitchenTicket; ready?: boolean }) => {
    const m = minutes(t);
    const level = ready ? "ok" : m >= LATE_MIN ? "late" : m >= WARN_MIN ? "warn" : "ok";
    const tone = level === "late" ? "bg-[#D7261E] text-white" : level === "warn" ? "bg-[#FACC15] text-ink" : "bg-[#E7E5E4] text-ink";
    return (
      <div className={`flex items-center justify-between gap-3 px-4 py-3 ${tone}`}>
        <div className="flex flex-col gap-0.5">
          <span className="font-display text-[26px] font-bold leading-none">N° {t.callNumber ?? "–"}</span>
          <span className="text-[13px] font-semibold">
            {SERVICE[t.serviceType] ?? t.serviceType}
            {t.channel === "phone" ? " · Téléphone" : ""} · reçue à {hhmm(t.createdAt)}
            {t.pickupAt ? ` · pour ${hhmm(t.pickupAt)}` : ""}
          </span>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          <span className="font-display text-[26px] font-bold leading-none" data-testid="ticket-timer">
            {age(t)}
          </span>
          <span className="text-[13px] font-bold">{level === "late" ? "Retard" : level === "warn" ? "Attention" : "À l’heure"}</span>
        </div>
      </div>
    );
  };
  const Notes = ({ t }: { t: KitchenTicket }) =>
    t.note || t.customerName ? (
      <p className="mx-4 mb-1.5 mt-1.5 rounded-[10px] bg-amber-100 px-3 py-2.5 text-[15px] font-semibold text-amber-900">
        {t.note ? `Note : ${t.note}` : ""}
        {t.note && t.customerName ? " · " : ""}
        {t.customerName ?? ""}
      </p>
    ) : null;
  const laneTitle = "font-display text-[22px] font-semibold";
  const empty = "rounded-2xl border border-dashed border-[#4A4444] px-4 py-8 text-center text-[15px] text-zinc-300";

  return (
    <div className="flex h-full flex-col overflow-auto bg-ink text-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-charcoal-3 bg-charcoal-2 px-4 py-2 text-sm md:px-6" data-testid="kitchen-summary">
        <span className="rounded-full bg-charcoal-3 px-3 py-1.5 font-semibold">
          {waiting.length} en cours · attente moyenne {Math.floor(avg)} min
        </span>
        {late > 0 && (
          <span className="animate-pulse rounded-full bg-red-600 px-3 py-1.5 font-bold">
            {late} en retard ({LATE_MIN} min et +)
          </span>
        )}
        <button type="button" data-testid="outage-open" onClick={() => setOutDialog(true)} className="ml-auto flex min-h-11 items-center gap-2 rounded-full bg-red-600 px-4 font-bold hover:bg-red-700">
          <Ban size={18} aria-hidden /> Signaler une rupture
        </button>
        <button type="button" data-testid="ingredients-open" onClick={() => setIngDialog(true)} className="flex min-h-11 items-center gap-2 rounded-full bg-charcoal-3 px-4 font-semibold hover:bg-[#4A4444]">
          <PackageMinus size={18} aria-hidden /> Ingrédients
        </button>
        <button
          type="button"
          aria-pressed={sound}
          aria-label={sound ? "Couper le son des nouvelles commandes" : "Activer le son des nouvelles commandes"}
          onClick={() => (localStorage.setItem("kitchenSound", sound ? "off" : "on"), setSound(!sound), !sound && ding())}
          className="flex min-h-11 items-center gap-2 rounded-full bg-charcoal-3 px-4 font-semibold hover:bg-[#4A4444]"
        >
          {sound ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />} Son {sound ? "activé" : "coupé"}
        </button>
      </div>
      <div className="px-4 pt-3 md:px-6">
        <ErrorBanner error={error} />
        {ingr.some((i) => i.status !== "ok") && (
          <ul data-testid="expiry-list" className="mb-2 space-y-1.5 rounded-xl border border-amber-500/60 bg-amber-950/50 p-2">
            {ingr
              .filter((i) => i.status !== "ok")
              .map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <Skull size={16} className={i.status === "expired" ? "text-red-400" : "text-amber-400"} aria-hidden />
                  <span className="font-bold">{i.name}</span>
                  <span className={i.status === "expired" ? "font-bold text-red-300" : "text-amber-200"}>{i.status === "expired" ? `PÉRIMÉ (${i.expired} ${i.unit}) : NE PAS UTILISER` : `DLC proche : ${dlcText(i)}`}</span>
                  {i.status === "expired" && (
                    <button type="button" onClick={() => setIngDialog(true)} className="ml-auto min-h-11 rounded-lg bg-red-600 px-3 font-bold text-white hover:bg-red-700">
                      Jeter
                    </button>
                  )}
                </li>
              ))}
          </ul>
        )}
        {outages.length > 0 && (
          <ul data-testid="outage-list" className="space-y-1.5 rounded-xl border border-red-500/60 bg-red-950/60 p-2">
            {outages.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2 text-sm">
                <Ban size={16} className="text-red-400" aria-hidden />
                <span className="font-bold">{o.name}</span>
                <span className="text-stone-300">
                  {o.kind === "stock" ? "ingrédient épuisé" : "produit épuisé"}
                  {o.note ? ` · ${o.note}` : ""} · {hhmm(o.at)}
                </span>
                <button type="button" onClick={() => void clear(o.id)} className="ml-auto min-h-11 rounded-lg bg-emerald-500 px-3 font-bold text-white hover:bg-emerald-600">
                  Disponible de nouveau
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {ingDialog && <IngredientsDialog items={ingr} onClose={() => setIngDialog(false)} onChange={() => void load()} />}
      {outDialog && <OutageDialog onClose={() => setOutDialog(false)} onDone={() => (setOutDialog(false), void load())} />}

      <div className="flex flex-1 flex-wrap items-start gap-5 px-4 py-4 md:px-6">
        <section aria-labelledby="lane-new" className="flex min-w-0 flex-[2_1_340px] flex-col gap-3.5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="lane-new" className={laneTitle}>
              Nouvelles
            </h2>
            <span className="flex h-8 min-w-8 items-center justify-center rounded-full bg-brand px-2.5 text-base font-bold">{news.length}</span>
          </div>
          {!news.length && <div className={empty}>Aucune nouvelle commande.</div>}
          {news.map((t) => (
            <article
              key={t.orderId}
              data-testid="kitchen-ticket"
              aria-label={`Commande ${t.callNumber ?? t.number}`}
              className={`flex flex-col overflow-hidden rounded-2xl bg-white text-charcoal-2 ${fresh.has(t.orderId) ? "animate-pulse ring-4 ring-bun" : ""}`}
            >
              <Band t={t} />
              <ul className="flex flex-col px-4 py-1.5">
                {top(t).map((l) => (
                  <li key={l.id} className="border-b border-[#F0EEEA] py-2 last:border-0">
                    <div className="flex items-baseline gap-2.5">
                      <span className="min-w-[34px] font-display text-xl font-bold">{l.qty}×</span>
                      <span className="text-lg font-semibold">{l.name}</span>
                    </div>
                    <Sub lines={t.lines} parentId={l.id} light />
                  </li>
                ))}
              </ul>
              <Notes t={t} />
              <div className="px-4 pb-4 pt-3">
                <button type="button" onClick={() => take(t)} className="flex h-[60px] w-full items-center justify-center gap-2.5 rounded-xl bg-brand text-lg font-bold text-white hover:bg-brand/90">
                  <Hand size={22} aria-hidden /> Prendre en charge
                </button>
              </div>
            </article>
          ))}
        </section>

        <section aria-labelledby="lane-prep" className="flex min-w-0 flex-[3_1_420px] flex-col gap-3.5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="lane-prep" className={laneTitle}>
              En préparation
            </h2>
            <span className="flex h-8 min-w-8 items-center justify-center rounded-full bg-[#4A4444] px-2.5 text-base font-bold">{preps.length}</span>
          </div>
          {!preps.length && <div className={empty}>Rien en préparation.</div>}
          <div
            className="grid gap-3.5"
            style={{
              gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))",
            }}
          >
            {preps.map((t) => {
              const lines = top(t);
              const n = lines.filter((l) => isDone(t, l.id)).length;
              return (
                <article key={t.orderId} data-testid="kitchen-ticket" aria-label={`Commande ${t.callNumber ?? t.number}`} className="flex flex-col overflow-hidden rounded-2xl bg-white text-charcoal-2">
                  <Band t={t} />
                  <ul className="flex flex-col px-3 py-1">
                    {lines.map((l) => {
                      const d = isDone(t, l.id);
                      return (
                        <li key={l.id} className="border-b border-[#F0EEEA] last:border-0">
                          <button type="button" aria-pressed={d} onClick={() => toggle(t, l.id)} className="flex min-h-14 w-full items-center gap-3 px-1 py-1.5 text-left">
                            <span className={`flex h-8 w-8 flex-none items-center justify-center rounded-lg border-2 ${d ? "border-[#166534] bg-[#166534]" : "border-[#A8A29E] bg-white"}`}>
                              {d && <Check size={20} strokeWidth={3} className="text-white" aria-hidden />}
                            </span>
                            <span className="min-w-[30px] font-display text-xl font-bold">{l.qty}×</span>
                            <span className="flex-1">
                              <span className={`text-lg font-semibold ${d ? "text-stone-500 line-through" : ""}`}>{l.name}</span>
                              <Sub lines={t.lines} parentId={l.id} light />
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <Notes t={t} />
                  <div className="flex items-center gap-3 px-4 pb-4 pt-3">
                    <span className="whitespace-nowrap text-sm font-semibold text-stone-600">
                      {n}/{lines.length} prêts
                    </span>
                    <button
                      type="button"
                      onClick={() => void bumpReady(t)}
                      className={`flex h-14 flex-1 items-center justify-center gap-2 rounded-xl text-lg font-bold text-white ${n === lines.length ? "bg-[#166534]" : "bg-charcoal-2"}`}
                    >
                      <Check size={22} strokeWidth={2.5} aria-hidden /> Prête
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <aside aria-labelledby="lane-ready" className="flex min-w-0 flex-[1_1_260px] flex-col gap-3.5">
          <h2 id="lane-ready" className={laneTitle}>
            Prêtes à servir
          </h2>
          {!readys.length && <div className={empty}>Aucune commande prête.</div>}
          {readys.map((t) => (
            <div key={t.orderId} data-testid="kitchen-ready" className="flex items-center gap-3 rounded-[14px] border border-charcoal-3 bg-charcoal-2 px-3.5 py-3">
              <div className="flex flex-1 flex-col gap-0.5">
                <span className="font-display text-[22px] font-bold">N° {t.callNumber ?? "–"}</span>
                <span className="text-[13px] text-zinc-300">
                  {SERVICE[t.serviceType] ?? t.serviceType} · prête en {mmss(new Date(t.readyAt ?? nowIso).getTime() - new Date(t.createdAt).getTime())}
                </span>
                {t.note && <span className="text-[13px] font-semibold text-amber-300">{t.note}</span>}
              </div>
              <button
                type="button"
                aria-label={`Rappeler la commande ${t.callNumber ?? t.number}`}
                onClick={() => void move(t.orderId, "status", "preparing")}
                className="flex min-h-11 items-center gap-1.5 rounded-[10px] border border-[#4A4444] px-3.5 text-sm font-semibold hover:bg-charcoal-3"
              >
                <Undo2 size={16} aria-hidden /> Rappeler
              </button>
              <button
                type="button"
                aria-label={`Remise au client, commande ${t.callNumber ?? t.number}`}
                onClick={() => void move(t.orderId, "bump")}
                className="min-h-11 rounded-[10px] bg-emerald-500 px-3.5 text-sm font-bold text-white hover:bg-emerald-600"
              >
                Remise
              </button>
            </div>
          ))}
          <div className="mt-2 flex flex-col gap-2 rounded-[14px] bg-charcoal-2 p-3.5 text-sm text-zinc-300">
            <span className="font-semibold text-white">Repères de délai</span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="h-3.5 w-3.5 rounded bg-[#E7E5E4]" />À l’heure : moins de {WARN_MIN} min
            </span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="h-3.5 w-3.5 rounded bg-[#FACC15]" />
              Attention : {WARN_MIN} à {LATE_MIN} min
            </span>
            <span className="flex items-center gap-2">
              <span aria-hidden className="h-3.5 w-3.5 rounded bg-[#D7261E]" />
              Retard : plus de {LATE_MIN} min
            </span>
          </div>
        </aside>
      </div>
    </div>
  );
}
