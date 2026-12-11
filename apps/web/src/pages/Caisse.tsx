import { useEffect, useState } from "react";
import { CircleCheck, Clock } from "lucide-react";
import { Navigate, Route, Routes } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../App";
import { Btn, ErrorBanner, errMsg, useApproved } from "../ui";
import { ClosuresPage } from "./Closures";
import { Deliveries } from "./Deliveries";
import { Order } from "./Order";
import { Closing, type CloseResult } from "./Closing";
import { Opening } from "./Opening";
import { Tickets } from "./Tickets";
import { IngredientsList, type Ingredient } from "./Ingredients";
import { PurchasesPage, useLoad } from "./Monitor";

export function Caisse() {
  const { state, refresh } = useApp();
  const [result, setResult] = useState<CloseResult | null>(null);

  if (result)
    return (
      <ClosureResult
        result={result}
        onDone={() => {
          setResult(null);
          void refresh();
        }}
      />
    );

  if (!state.session) return <Opening />;

  return (
    <>
      <Routes>
      <Route index element={<Order key="sale" phone={false} onSold={() => void refresh()} />} />
      <Route path="telephone" element={<Order key="phone" phone onSold={() => void refresh()} />} />
      <Route path="tickets" element={<Tickets onChanged={() => void refresh()} />} />
      <Route path="livraisons" element={<Deliveries onChanged={() => void refresh()} />} />
      <Route path="fermeture" element={<Closing onClosed={setResult} />} />
      <Route path="fermetures" element={<ClosuresPage />} />
      <Route path="stock" element={<CaisseStock />} />
      <Route
        path="achats"
        element={
          <div className="mx-auto max-w-5xl p-4">
            <PurchasesPage />
          </div>
        }
      />
      <Route path="*" element={<Navigate to="/caisse" replace />} />
      </Routes>
    </>
  );
}

/** Après la fermeture : Z définitif si un manager a validé, sinon fiche provisoire et bouton « Valider (manager) ». */
function ClosureResult({ result, onDone }: { result: CloseResult; onDone: () => void }) {
  const ask = useApproved();
  const [lines, setLines] = useState(result.lines);
  const [validated, setValidated] = useState(result.validated);
  const [elsewhere, setElsewhere] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // un manager peut valider depuis la PWA : le bouton disparaît alors tout seul
  useEffect(() => {
    if (validated) return;
    const t = setInterval(async () => {
      try {
        const r = await api<{ pending: { sessionId: string }[] }>("/closings");
        if (!r.pending.some((p) => p.sessionId === result.sessionId)) {
          setValidated(true);
          setElsewhere(true);
        }
      } catch {
        /* nouvel essai au prochain passage */
      }
    }, 4000);
    return () => clearInterval(t);
  }, [validated, result.sessionId]);

  const validate = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await ask((approval) => api<{ lines: string[] }>(`/closings/${result.sessionId}/validate`, { body: approval ? { approval } : {} }));
      setLines(r.lines);
      setValidated(true);
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center overflow-auto p-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
        {validated ? (
          <>
            <h1 className="mb-1 flex items-center gap-2 font-display text-2xl font-bold">
              <CircleCheck className="text-emerald-600" aria-hidden /> Fermeture validée
            </h1>
            <p className="mb-3 text-sm text-muted">{elsewhere ? "Un manager a validé la fermeture depuis l'application de gestion." : "Le Z est créé et imprimé."}</p>
            {!elsewhere && (
              <pre className="ticket max-h-[55vh] overflow-auto rounded-lg border bg-stone-50 p-3 text-sm" data-testid="z-ticket">
                {lines.join("\n")}
              </pre>
            )}
          </>
        ) : (
          <>
            <h1 className="mb-1 flex items-center gap-2 font-display text-2xl font-bold">
              <Clock className="text-amber-600" aria-hidden /> Fermeture en attente de validation
            </h1>
            <p className="mb-3 text-sm text-muted">Votre comptage est enregistré. Un manager doit maintenant valider la fermeture : ici avec son code PIN, ou depuis l'application de gestion. Le Z sera créé à ce moment.</p>
            <pre className="ticket max-h-[45vh] overflow-auto rounded-lg border bg-stone-50 p-3 text-sm" data-testid="closure-sheet">
              {lines.join("\n")}
            </pre>
            <ErrorBanner error={error} />
            <Btn tone="primary" className="mt-3 h-14 w-full text-[17px]" disabled={busy} onClick={() => void validate()}>
              Valider (manager)
            </Btn>
          </>
        )}
        <Btn className="mt-3 w-full" onClick={onDone}>
          Terminer
        </Btn>
      </div>
    </div>
  );
}

/** Stock vu de la caisse : quantités utilisables, dates limites et sorties de stock (lots valides d'abord). */
function CaisseStock() {
  const { data, error, reload } = useLoad<{ items: Ingredient[] }>("/kitchen/ingredients", 15000);
  return (
    <div className="mx-auto max-w-4xl p-4">
      <h1 className="mb-1 text-2xl font-bold">Stock</h1>
      <p className="mb-3 text-sm text-stone-500">Quantités disponibles et dates limites. « Sortir » enregistre une sortie de stock (on prend toujours le lot à la date la plus proche, jamais le périmé).</p>
      {data ? <IngredientsList items={data.items} onChange={() => void reload()} /> : <ErrorBanner error={error} />}
    </div>
  );
}
