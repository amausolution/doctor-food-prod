import { useCallback, useEffect, useState } from "react";
import { api, type Approval } from "../api";
import { Btn, ErrorBanner, FIELD, Modal, errMsg, fcfa, hhmm } from "../ui";
import { PaymentDialog, ReceiptDialog, type PaymentInput } from "./Dialogs";

interface Order {
  orderId: string;
  number: string;
  callNumber: number | null;
  total: number;
  paid: boolean;
  status: "to_dispatch" | "out" | "delivered";
  createdAt: string;
  pickupAt: string | null;
  note: string | null;
  customerName: string | null;
  customerPhoneDisplay: string | null;
  address: string | null;
  riderId: string | null;
  riderName: string | null;
  dispatchedAt: string | null;
  kitchenStatus: string | null;
  lines: { name: string; qty: number }[];
}
interface Rider {
  id: string;
  name: string;
  phone: string | null;
}
interface Board {
  orders: Order[];
  riders: Rider[];
  outstanding: { riderId: string; riderName: string; count: number; amount: number }[];
}
interface Settled {
  paid: boolean;
  changeDue: number;
  receipt: string[] | null;
  /** Bon de livraison (au départ du livreur) et s'il a pu être imprimé. */
  slip?: string[];
  slipPrinted?: boolean;
}

const KITCHEN: Record<string, string> = { new: "En attente cuisine", preparing: "En préparation", ready: "Prête", served: "Remise" };

export function Deliveries({ onChanged }: { onChanged: () => void }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dispatching, setDispatching] = useState<Order | null>(null);
  const [settling, setSettling] = useState<Order | null>(null);
  const [receipt, setReceipt] = useState<string[] | null>(null);
  const [slip, setSlip] = useState<{ lines: string[]; printed: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setBoard(await api<Board>("/deliveries"));
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  const recall = async (o: Order) => {
    try {
      await api(`/deliveries/${o.orderId}/recall`, { body: {} });
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const reprint = async (o: Order) => {
    try {
      const r = await api<{ slip: string[]; printed: boolean }>(`/deliveries/${o.orderId}/slip`, { body: {} });
      setSlip({ lines: r.slip, printed: r.printed });
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const done = async (r: Settled | null) => {
    if (r?.receipt) setReceipt(r.receipt);
    // imprimante en panne : le bon s'affiche, à recopier ou réimprimer avant que le livreur parte
    if (r?.slip && r.slipPrinted === false) setSlip({ lines: r.slip, printed: false });
    setDispatching(null);
    setSettling(null);
    await load();
    onChanged();
  };

  if (!board) return <div className="p-4">{error ? <ErrorBanner error={error} /> : "Chargement…"}</div>;
  const cols: { key: Order["status"]; title: string; hint: string }[] = [
    { key: "to_dispatch", title: "À faire partir", hint: "Commandes prêtes ou en préparation" },
    { key: "out", title: "En route", hint: "Avec un livreur" },
    { key: "delivered", title: "Livrées (12 dernières heures)", hint: "" },
  ];

  return (
    <div className="flex h-full flex-col p-4">
      <ErrorBanner error={error} />
      {board.outstanding.length > 0 && (
        <div className="mb-3 rounded-2xl bg-amber-50 p-3 ring-1 ring-amber-200" data-testid="outstanding">
          <div className="text-sm font-bold text-amber-900">Argent chez les livreurs (à récupérer à leur retour)</div>
          <div className="mt-1 flex flex-wrap gap-3 text-sm">
            {board.outstanding.map((o) => (
              <span key={o.riderId} className="rounded-full bg-white px-3 py-1 font-semibold ring-1 ring-amber-200">
                {o.riderName} : {fcfa(o.amount)} <span className="font-normal text-stone-500">({o.count} commande{o.count > 1 ? "s" : ""})</span>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-3 gap-4">
        {cols.map((c) => {
          const list = board.orders.filter((o) => o.status === c.key);
          return (
            <section key={c.key} className="flex min-h-0 flex-col rounded-2xl bg-white/60 p-3 ring-1 ring-stone-200" aria-label={c.title}>
              <h2 className="mb-2 flex items-center justify-between font-bold">
                {c.title}
                <span className="rounded-full bg-stone-200 px-2.5 py-0.5 text-sm">{list.length}</span>
              </h2>
              <div className="flex-1 space-y-3 overflow-auto">
                {list.map((o) => (
                  <article key={o.orderId} data-testid="delivery-card" className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-stone-200">
                    <div className="flex items-baseline justify-between">
                      <span className="text-xl font-black">N° {o.callNumber ?? "–"}</span>
                      <span className="font-bold">{fcfa(o.total)}</span>
                    </div>
                    <div className="text-sm font-semibold">{o.customerName ?? "Client"}</div>
                    {o.customerPhoneDisplay && <div className="text-sm text-stone-600">📞 {o.customerPhoneDisplay}</div>}
                    {o.address && <div className="text-sm text-stone-600">📍 {o.address}</div>}
                    {o.pickupAt && <div className="text-sm text-stone-600">Pour {hhmm(o.pickupAt)}</div>}
                    <ul className="my-1 text-sm text-stone-700">
                      {o.lines.map((l, i) => (
                        <li key={i}>
                          {l.qty} × {l.name}
                        </li>
                      ))}
                    </ul>
                    {o.note && <p className="mb-1 rounded bg-yellow-100 px-2 py-1 text-sm">⚠ {o.note}</p>}
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${o.paid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{o.paid ? "Payée" : "À encaisser"}</span>
                      {o.status === "to_dispatch" && o.kitchenStatus && <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-bold text-sky-800">{KITCHEN[o.kitchenStatus] ?? o.kitchenStatus}</span>}
                      {o.riderName && <span className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-bold text-violet-800">🛵 {o.riderName}</span>}
                    </div>
                    {o.status === "to_dispatch" && (
                      <Btn tone="primary" className="w-full" onClick={() => setDispatching(o)}>
                        Partir avec un livreur
                      </Btn>
                    )}
                    {o.status === "out" && (
                      <button type="button" className="mb-2 text-sm font-semibold text-brand underline" onClick={() => void reprint(o)}>
                        Réimprimer le ticket de livraison
                      </button>
                    )}
                    {o.status === "out" && (
                      <div className="flex gap-2">
                        <Btn tone="ok" className="flex-1" onClick={() => setSettling(o)}>
                          {o.paid ? "Livrée" : "Livreur de retour : encaisser"}
                        </Btn>
                        <Btn tip="Le livreur revient sans avoir livré : la commande repasse en « à faire partir »" tipAlign="end" onClick={() => void recall(o)}>
                          Retour
                        </Btn>
                      </div>
                    )}
                  </article>
                ))}
                {!list.length && <p className="py-6 text-center text-sm text-stone-400">{c.hint || "Rien ici"}</p>}
              </div>
            </section>
          );
        })}
      </div>
      {dispatching && <DispatchDialog order={dispatching} riders={board.riders} onClose={() => setDispatching(null)} onDone={done} onRiderAdded={load} />}
      {settling && <SettleDialog order={settling} onClose={() => setSettling(null)} onDone={done} />}
      {receipt && <ReceiptDialog title="Ticket" lines={receipt} onClose={() => setReceipt(null)} />}
      {slip && !receipt && <ReceiptDialog title={slip.printed ? "Réimprimé" : "Imprimante indisponible"} lines={slip.lines} onClose={() => setSlip(null)} />}
    </div>
  );
}

function DispatchDialog({ order, riders, onClose, onDone, onRiderAdded }: { order: Order; riders: Rider[]; onClose: () => void; onDone: (r: Settled | null) => Promise<void>; onRiderAdded: () => Promise<void> }) {
  const [riderId, setRiderId] = useState(riders[0]?.id ?? "");
  const [newName, setNewName] = useState("");
  const [payNow, setPayNow] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addRider = async () => {
    try {
      const r = await api<{ rider: Rider }>("/riders", { body: { name: newName } });
      setNewName("");
      setRiderId(r.rider.id);
      await onRiderAdded();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const go = async (payments?: PaymentInput[], approval?: Approval) => {
    const r = await api<Settled>(`/deliveries/${order.orderId}/dispatch`, { body: { riderId, ...(payments ? { payments } : {}), ...(approval ? { approval } : {}) } });
    await onDone(r);
  };

  if (payNow)
    return (
      <PaymentDialog
        total={order.total}
        onClose={() => setPayNow(false)}
        onPay={async (payments, approval) => {
          await go(payments, approval);
        }}
      />
    );

  return (
    <Modal title={`Livraison N° ${order.callNumber ?? ""}`} onClose={onClose}>
      <p className="mb-3 text-sm text-stone-600">
        {order.customerName ?? "Client"} · {order.address ?? "adresse non renseignée"} · <b>{fcfa(order.total)}</b> {order.paid ? "(déjà payée)" : "(à encaisser)"}
      </p>
      <div className="mb-2 text-sm font-semibold">Livreur</div>
      <div className="mb-3 flex flex-wrap gap-2">
        {riders.map((r) => (
          <button key={r.id} onClick={() => setRiderId(r.id)} aria-pressed={riderId === r.id} className={`rounded-xl border-2 px-4 py-2 font-semibold ${riderId === r.id ? "border-brand bg-orange-50" : "border-stone-200"}`}>
            🛵 {r.name}
          </button>
        ))}
        {!riders.length && <span className="text-sm text-stone-500">Aucun livreur : ajoutez-en un ci-dessous.</span>}
      </div>
      <div className="mb-4 flex gap-2">
        <input aria-label="Nouveau livreur" className={FIELD} placeholder="Nom d'un nouveau livreur" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <Btn disabled={!newName.trim()} onClick={() => void addRider()}>
          Ajouter
        </Btn>
      </div>
      <p className="mb-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">🧾 Au départ, le <b>ticket de livraison</b> s'imprime (client, adresse, montant à payer). Le livreur encaisse, puis le remet au client.</p>
      <ErrorBanner error={error} />
      {order.paid ? (
        <Btn tone="primary" className="w-full" disabled={!riderId} onClick={() => void go().catch((e) => setError(errMsg(e)))}>
          Le livreur part
        </Btn>
      ) : (
        <div className="space-y-2">
          <Btn tone="primary" className="w-full" disabled={!riderId} tip="Le livreur encaisse chez le client et rapporte l'argent à la caissière" onClick={() => void go().catch((e) => setError(errMsg(e)))}>
            Part maintenant, paiement à son retour
          </Btn>
          <Btn className="w-full" disabled={!riderId} tip="Le client ou le livreur paie la caissière avant le départ (espèces ou mobile money)" onClick={() => setPayNow(true)}>
            Encaisser maintenant, puis il part
          </Btn>
        </div>
      )}
    </Modal>
  );
}

function SettleDialog({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: (r: Settled | null) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  if (!order.paid)
    return (
      <PaymentDialog
        total={order.total}
        onClose={onClose}
        onPay={async (payments, approval) => {
          const r = await api<Settled>(`/deliveries/${order.orderId}/settle`, { body: { payments, ...(approval ? { approval } : {}) } });
          await onDone(r);
        }}
      />
    );
  return (
    <Modal title="Livraison terminée ?" onClose={onClose}>
      <p className="mb-4">La commande N° {order.callNumber} est déjà payée. Confirmez que le client l'a reçue.</p>
      <ErrorBanner error={error} />
      <Btn
        tone="ok"
        className="w-full"
        onClick={async () => {
          try {
            await onDone(await api<Settled>(`/deliveries/${order.orderId}/settle`, { body: {} }));
          } catch (e) {
            setError(errMsg(e));
          }
        }}
      >
        Oui, livrée
      </Btn>
    </Modal>
  );
}
