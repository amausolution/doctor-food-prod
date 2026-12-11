import { Fragment, useState } from "react";
import { PackageMinus } from "lucide-react";
import { api } from "../api";
import { ErrorBanner, errMsg } from "../ui";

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

const STOCK_KIND: Record<string, string> = { ingredient: "Ingrédients", semi_finished: "Semi-finis", resold: "Produits revendus", packaging: "Emballages" };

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
