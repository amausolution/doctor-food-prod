import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Btn, ErrorBanner, FIELD, errMsg, fcfa, num } from "../ui";

interface Row {
  id: string;
  name: string;
  baseUnit: string;
  theoretical: number;
  counted: number | null;
  delta: number | null;
  value: number | null;
}
interface Inv {
  count: { id: string; startedAt: string } | null;
  items: Row[];
  history: { id: string; at: string; by: string; adjustments: number; value: number }[];
  threshold: number;
}

/** Inventaire : on compte ce qu'il y a vraiment en rayon ; le stock n'est corrigé qu'à la validation (écritures d'ajustement tracées). */
export function InventoryPanel({ onDone }: { onDone?: () => void }) {
  const [inv, setInv] = useState<Inv | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [just, setJust] = useState<Record<string, string>>({});
  const [needJust, setNeedJust] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setInv(await api<Inv>("/manager/inventory"));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const save = async () => {
    const counts = Object.fromEntries(Object.entries(typed).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]));
    if (!Object.keys(counts).length) return;
    setBusy(true);
    try {
      setInv(await api<Inv>("/manager/inventory/count", { body: { counts } }));
      setTyped({});
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const validate = async () => {
    setBusy(true);
    try {
      const r = await api<{ adjustments: number; totalValue: number }>("/manager/inventory/validate", { body: { justifications: just } });
      setDone(`Inventaire validé : ${r.adjustments} correction(s), valeur ${fcfa(r.totalValue)}.`);
      setNeedJust(false);
      setJust({});
      await load();
      onDone?.();
    } catch (e) {
      if ((e as { code?: string }).code === "JUSTIFICATION_REQUIRED") setNeedJust(true);
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    if (!confirm("Abandonner cet inventaire ? Les quantités comptées seront oubliées (le stock n'a pas été modifié).")) return;
    setBusy(true);
    try {
      setInv(await api<Inv>("/manager/inventory/discard", { body: {} }));
      setNeedJust(false);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  if (!inv) return <ErrorBanner error={error} />;
  const counted = inv.items.filter((i) => i.counted !== null);
  const gaps = counted.filter((i) => (i.delta ?? 0) !== 0);
  const big = (i: Row) => Math.abs(i.value ?? 0) > inv.threshold;
  return (
    <div className="space-y-3" data-testid="inventory">
      <p className="text-sm text-stone-500">Comptez ce qu'il y a vraiment, saisissez les quantités (même une partie des articles), puis validez : le stock sera corrigé et chaque écart gardé dans l'historique.</p>
      {done && <div className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{done}</div>}
      <ErrorBanner error={error} />
      <div className="overflow-hidden rounded-xl bg-white shadow-sm">
        {inv.items.map((i) => (
          <div key={i.id} className="flex flex-wrap items-center gap-3 border-t px-4 py-2.5 first:border-0">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{i.name}</div>
              <div className="text-xs text-stone-500">
                théorique : {num(i.theoretical)} {i.baseUnit}
                {i.counted !== null && (
                  <>
                    {" "}
                    · compté : <b>{num(i.counted)}</b> ·{" "}
                    <b className={(i.delta ?? 0) < 0 ? "text-red-700" : (i.delta ?? 0) > 0 ? "text-blue-700" : "text-emerald-700"}>
                      {(i.delta ?? 0) > 0 ? "+" : ""}
                      {num(i.delta ?? 0)} ({fcfa(i.value ?? 0)})
                    </b>
                  </>
                )}
              </div>
              {needJust && big(i) && <input className={`${FIELD} mt-1`} aria-label={`Justification ${i.name}`} placeholder="Pourquoi cet écart ?" value={just[i.id] ?? ""} onChange={(e) => setJust({ ...just, [i.id]: e.target.value })} />}
            </div>
            <input className={`${FIELD} !w-28`} inputMode="numeric" aria-label={`Quantité comptée ${i.name}`} placeholder={`en ${i.baseUnit}`} value={typed[i.id] ?? ""} onChange={(e) => setTyped({ ...typed, [i.id]: e.target.value.replace(/\D/g, "") })} />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Btn tone="primary" disabled={busy || !Object.values(typed).some((v) => v !== "")} onClick={() => void save()}>
          Enregistrer le comptage
        </Btn>
        <Btn tone="primary" disabled={busy || !inv.count || counted.length === 0} onClick={() => void validate()}>
          Valider l'inventaire ({gaps.length} écart{gaps.length > 1 ? "s" : ""})
        </Btn>
        {inv.count && (
          <Btn tone="ghost" disabled={busy} onClick={() => void discard()}>
            Abandonner
          </Btn>
        )}
      </div>
      {inv.history.length > 0 && (
        <section className="rounded-xl bg-white p-4 shadow-sm">
          <h3 className="mb-2 font-bold text-stone-700">Derniers inventaires</h3>
          {inv.history.map((h) => (
            <div key={h.id} className="flex justify-between border-t py-1.5 text-sm first:border-0">
              <span>{new Date(h.at).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Dakar" })}</span>
              <span className="text-stone-500">
                {h.adjustments} correction(s) · {fcfa(h.value)}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
