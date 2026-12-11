import { useState } from "react";
import { Btn, FIELD, Modal, fcfa } from "../ui";

export interface Discount {
  kind: "percent" | "amount";
  value: number;
  reason: string;
}

/** Montant de la remise en FCFA (même arrondi que le serveur : demi vers le haut). */
export const discountAmount = (d: Discount | null, total: number) => (!d ? 0 : d.kind === "percent" ? Math.round((total * d.value) / 100) : d.value);

const PERCENTS = [5, 10, 15, 20, 25, 50];
const REASONS = ["Client fidèle", "Geste commercial", "Erreur de service", "Promotion", "Repas du personnel"];

/** Remise sur la commande en cours : pourcentage ou montant, avec motif. Au-delà du seuil, un manager valide à l'encaissement. */
export function DiscountDialog({ total, current, approvalPercent, onClose, onApply }: { total: number; current: Discount | null; approvalPercent: number; onClose: () => void; onApply: (d: Discount | null) => void }) {
  const [kind, setKind] = useState<Discount["kind"]>(current?.kind ?? "percent");
  const [value, setValue] = useState(current ? String(current.value) : "");
  const [reason, setReason] = useState(current?.reason ?? "");

  const v = Number(value || 0);
  const amount = discountAmount(v ? { kind, value: v, reason } : null, total);
  const valid = v > 0 && amount >= 1 && amount < total && reason.trim().length > 0;
  const pct = total ? (amount * 100) / total : 0;
  const needsManager = approvalPercent < 100 && pct > approvalPercent;

  return (
    <Modal title="Remise" onClose={onClose}>
      <div className="mb-3 grid grid-cols-2 gap-2">
        <Btn tone={kind === "percent" ? "primary" : "neutral"} onClick={() => (setKind("percent"), setValue(""))}>
          En %
        </Btn>
        <Btn tone={kind === "amount" ? "primary" : "neutral"} onClick={() => (setKind("amount"), setValue(""))}>
          En FCFA
        </Btn>
      </div>
      {kind === "percent" && (
        <div className="mb-3 flex flex-wrap gap-2">
          {PERCENTS.map((p) => (
            <button key={p} type="button" aria-pressed={value === String(p)} onClick={() => setValue(String(p))} className={`h-11 rounded-full border px-4 font-semibold ${value === String(p) ? "border-brand bg-brand-soft" : "border-line bg-white"}`}>
              {p} %
            </button>
          ))}
        </div>
      )}
      <label className="block text-sm font-medium">
        {kind === "percent" ? "Pourcentage" : "Montant de la remise (FCFA)"}
        <input aria-label="Valeur de la remise" inputMode="numeric" className={`${FIELD} mt-1 text-lg font-bold`} value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, "").slice(0, 7))} />
      </label>
      <div className="mt-3 text-sm font-medium">Motif (obligatoire)</div>
      <div className="mb-2 mt-1 flex flex-wrap gap-2">
        {REASONS.map((r) => (
          <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={`rounded-full border px-3 py-1.5 text-sm ${reason === r ? "border-brand bg-brand-soft font-semibold" : "border-line bg-white"}`}>
            {r}
          </button>
        ))}
      </div>
      <input aria-label="Motif de la remise" className={FIELD} placeholder="ou saisissez un motif" value={reason} onChange={(e) => setReason(e.target.value)} />

      <div className="mt-4 rounded-xl bg-ground p-3 text-sm" data-testid="discount-preview">
        {v > 0 && amount >= total ? (
          <span className="font-semibold text-red-700">La remise doit rester inférieure au total ({fcfa(total)}).</span>
        ) : (
          <>
            Remise : <b>{fcfa(amount)}</b> → nouveau total <b>{fcfa(total - amount)}</b>
          </>
        )}
        {needsManager && valid && <div className="mt-1 font-semibold text-amber-800">Au-delà de {approvalPercent} %, un manager devra valider au moment de l'encaissement.</div>}
      </div>
      <div className="mt-4 flex gap-2">
        {current && (
          <Btn className="flex-1" onClick={() => onApply(null)}>
            Retirer la remise
          </Btn>
        )}
        <Btn tone="primary" className="flex-1" disabled={!valid} onClick={() => onApply({ kind, value: v, reason: reason.trim() })}>
          Appliquer
        </Btn>
      </div>
    </Modal>
  );
}
