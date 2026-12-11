import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowRight, Banknote, Minus, Pencil, Plus, ReceiptText, Search, Trash2 } from "lucide-react";
import type { CartLine, CatalogItem, PricedLine } from "@fastfood/core";
import { api, type Approval, type CatalogResponse, type CustomerInfo, type PriceResponse, type SaleResponse } from "../api";
import { useApp } from "../App";
import { CategoryIcon, TINTS, categoryKind } from "../icons";
import { ding } from "./Ingredients";
import { useLive } from "../live";
import { Btn, DateField, ErrorBanner, Modal, PayLogo, errMsg, fcfa, useApproved } from "../ui";
import { DiscountDialog, discountAmount, type Discount } from "./DiscountDialog";
import { ItemDialog, needsDialog, type Chosen } from "./ItemDialog";
import { PaymentDialog, ReceiptDialog, type PaymentInput } from "./Dialogs";

type ServiceType = "dine_in" | "takeaway" | "delivery";
type PayKey = "especes" | "wave" | "orange_money";

const TYPES: [ServiceType, string][] = [
  ["dine_in", "Sur place"],
  ["takeaway", "À emporter"],
  ["delivery", "Livraison"],
];
const PAYS: [PayKey, string][] = [
  ["especes", "Espèces"],
  ["wave", "Wave"],
  ["orange_money", "Orange Money"],
];

interface CartEntry extends Chosen {
  key: number;
}
interface Client {
  phone: string;
  name: string;
  address: string;
  landmark: string;
}
const NO_CLIENT: Client = { phone: "", name: "", address: "", landmark: "" };

interface HeldPayload {
  entries: Chosen[];
  serviceType: ServiceType;
  client: Client;
  pickup: string;
  note: string;
  phone: boolean;
  discount?: Discount | null;
}

function useCatalog(channel: "counter" | "phone") {
  const [data, setData] = useState<CatalogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<CatalogResponse>(`/catalog?channel=${channel}`));
    } catch (e) {
      setError(errMsg(e));
    }
  }, [channel]);
  useEffect(() => {
    void load();
    // Menu modifié par le manager et ruptures signalées par la cuisine apparaissent sans recharger la page.
    const t = setInterval(() => void load(), 4_000);
    return () => clearInterval(t);
  }, [load]);
  useLive(() => void load());
  // nouvelle rupture signalée par la cuisine : bip (pas au premier chargement)
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data) return;
    const ids = new Set((data.outages ?? []).map((o) => o.id));
    if (known.current && [...ids].some((id) => !known.current!.has(id))) ding();
    known.current = ids;
  }, [data]);
  return { data, error, reload: load };
}

const label = "mb-1 block text-[13px] font-semibold";
const input = "h-11 w-full rounded-[10px] border border-[#D6D3D1] bg-white px-3 text-[15px] text-ink outline-none placeholder:text-stone-400 focus:border-brand focus:ring-2 focus:ring-brand/20";
const Req = () => (
  <span aria-hidden className="text-brand">
    *
  </span>
);

interface Draft {
  cart?: CartEntry[];
  serviceType?: ServiceType;
  client?: Client;
  pickup?: string;
  note?: string;
  discount?: Discount | null;
}
function readDraft(key: string): Draft | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

/** Prise de commande (maquette « Main ») : menu à gauche, ticket en cours à droite. `phone` : commande reçue par téléphone. */
export function Order({ phone, onSold }: { phone: boolean; onSold: () => void }) {
  const { state, refresh } = useApp();
  const waiting = (state.session?.state.pendingOrderIds.length ?? 0) + state.heldCount;
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data, error: catError, reload } = useCatalog(phone ? "phone" : "counter");
  // Commande en cours conservée si on change de page ou qu'on recharge : elle n'est vidée qu'à l'encaissement, l'envoi, la mise en attente ou « Vider ».
  const draftKey = `fastfood.draft.${phone ? "phone" : "counter"}`;
  const saved = useRef<Draft | null>(null);
  if (saved.current === null) saved.current = readDraft(draftKey) ?? ({} as Draft);
  const dr = saved.current;
  const [cart, setCart] = useState<CartEntry[]>(dr.cart ?? []);
  const [priced, setPriced] = useState<PriceResponse | null>(null);
  const [cat, setCat] = useState<string>("all");
  const [q, setQ] = useState("");
  const [configuring, setConfiguring] = useState<CatalogItem | null>(null);
  const [editing, setEditing] = useState<{ key: number; item: CatalogItem; line: CartLine } | null>(null);
  const [paying, setPaying] = useState(false);
  const [payKey, setPayKey] = useState<PayKey>("especes");
  const [receipt, setReceipt] = useState<SaleResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [serviceType, setServiceType] = useState<ServiceType>(dr.serviceType ?? (phone ? "delivery" : "takeaway"));
  const [client, setClient] = useState<Client>(dr.client ?? NO_CLIENT);
  const [known, setKnown] = useState<CustomerInfo | null>(null);
  const [pickup, setPickup] = useState(dr.pickup ?? "");
  const [note, setNote] = useState(dr.note ?? "");
  const [placed, setPlaced] = useState(false);
  const [discount, setDiscount] = useState<Discount | null>(dr.discount ?? null);
  const [discounting, setDiscounting] = useState(false);
  const ask = useApproved();
  const keyRef = useRef(Math.max(0, ...(dr.cart ?? []).map((c) => c.key)));
  useEffect(() => {
    try {
      if (!cart.length && !client.phone && !note) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, JSON.stringify({ cart, serviceType, client, pickup, note, discount }));
    } catch {
      /* stockage indisponible : la commande reste simplement en mémoire */
    }
  }, [cart, serviceType, client, pickup, note, discount, draftKey]);

  const items = data?.catalog.items ?? [];
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const sellable = useMemo(() => items.filter((i) => i.type !== "supplement" && i.status !== "archived" && i.status !== "hidden"), [items]);
  const cats = useMemo(() => {
    if (!data) return [];
    const counts = new Map<string, number>();
    for (const i of sellable) counts.set(i.categoryId, (counts.get(i.categoryId) ?? 0) + 1);
    return data.catalog.categories.filter((c) => counts.has(c.id)).sort((a, b) => a.sort - b.sort).map((c) => ({ ...c, count: counts.get(c.id)! }));
  }, [data, sellable]);
  const catById = useMemo(() => new Map((data?.catalog.categories ?? []).map((c) => [c.id, c])), [data]);

  // Prix recalculés par le serveur à chaque changement du panier : une seule source de vérité.
  useEffect(() => {
    if (!cart.length) return setPriced(null);
    let alive = true;
    api<PriceResponse>("/price", { body: { cart: cart.map((c) => c.line), channel: phone ? "phone" : "counter" } })
      .then((r) => alive && (setPriced(r), setError(null)))
      .catch((e) => alive && setError(errMsg(e)));
    return () => {
      alive = false;
    };
  }, [cart, phone]);

  // Reprise d'une commande mise en attente (?reprise=ID).
  const resume = params.get("reprise");
  useEffect(() => {
    if (!resume) return;
    void (async () => {
      try {
        const r = await api<{ held: { id: string; payload: HeldPayload }[] }>("/held");
        const h = r.held.find((x) => x.id === resume);
        if (h) {
          setCart(h.payload.entries.map((e) => ({ ...e, key: ++keyRef.current })));
          setServiceType(h.payload.serviceType);
          setClient(h.payload.client);
          setPickup(h.payload.pickup);
          setNote(h.payload.note);
          setDiscount(h.payload.discount ?? null);
          await api(`/held/${h.id}`, { method: "DELETE" });
          void refresh();
        }
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setParams({}, { replace: true });
      }
    })();
  }, [resume, refresh, setParams]);

  const add = (c: Chosen) => setCart((prev) => [...prev, { ...c, key: ++keyRef.current }]);
  const tap = (it: CatalogItem) => {
    if (needsDialog(it)) return setConfiguring(it);
    // article simple : +1 sur la ligne existante
    const same = cart.find((c) => c.line.itemId === it.id && !c.line.variantId && !c.line.modifiers?.length && !c.line.supplements?.length);
    if (same) setQty(same.key, same.line.qty + 1);
    else add({ line: { itemId: it.id, qty: 1 }, label: it.name });
  };
  const setQty = (key: number, qty: number) => setCart((prev) => (qty <= 0 ? prev.filter((c) => c.key !== key) : prev.map((c) => (c.key === key ? { ...c, line: { ...c.line, qty } } : c))));
  const inCart = (id: string) => cart.filter((c) => c.line.itemId === id).reduce((n, c) => n + c.line.qty, 0);

  const tops = priced?.lines.filter((l) => l.parentId === null) ?? [];
  const children = (l: PricedLine) => priced?.lines.filter((x) => x.parentId === l.id) ?? [];
  const articles = cart.reduce((n, c) => n + c.line.qty, 0);
  const subtotal = priced?.total ?? 0;
  const discountValue = discountAmount(discount, subtotal);
  // une remise devenue invalide (panier réduit) est ignorée plutôt que de bloquer la vente
  const validDiscount = discount && discountValue >= 1 && discountValue < subtotal ? discount : null;
  const reduction = validDiscount ? discountValue : 0;
  const total = subtotal - reduction;

  const delivery = serviceType === "delivery";
  const digits = client.phone.replace(/\D/g, "");
  const clientOk = delivery ? Boolean(digits.length >= 9 && client.name.trim() && client.address.trim()) : phone ? digits.length >= 9 : true;
  const canPay = cart.length > 0 && Boolean(priced) && clientOk;
  const showClient = delivery || phone;

  const lookup = async () => {
    setKnown(null);
    if (digits.length < 9) return;
    try {
      const r = await api<{ customer: CustomerInfo | null }>(`/customers/lookup?phone=${encodeURIComponent(client.phone)}`);
      setKnown(r.customer);
      if (r.customer) setClient((c) => ({ ...c, name: c.name || r.customer!.name || "", address: c.address || r.customer!.address || "", landmark: c.landmark || r.customer!.notes || "" }));
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const reset = () => {
    setCart([]);
    setPriced(null);
    setClient(NO_CLIENT);
    setKnown(null);
    setNote("");
    setPickup("");
    setDiscount(null);
    // formulaire remis à zéro après chaque encaissement ou envoi : prochain client, écran propre
    setServiceType(phone ? "delivery" : "takeaway");
    setPayKey("especes");
    setQ("");
    setCat("all");
    setConfiguring(null);
    setEditing(null);
    setDiscounting(false);
    setError(null);
    void reload();
  };

  const orderBody = () => {
    const noteParts = [client.landmark.trim() && delivery ? `Repère : ${client.landmark.trim()}` : "", phone ? note.trim() : ""].filter(Boolean);
    return {
      cart: cart.map((c) => c.line),
      serviceType,
      channel: phone ? "phone" : "counter",
      ...(showClient && digits.length >= 9 ? { customer: { phone: client.phone, name: client.name, address: client.address, ...(client.landmark.trim() ? { notes: client.landmark.trim() } : {}) } } : {}),
      ...(phone && pickup ? { pickupAt: new Date(`${state.businessDay}T${pickup}:00`).toISOString() } : {}),
      ...(noteParts.length ? { note: noteParts.join(" · ") } : {}),
      ...(validDiscount ? { discount: validDiscount } : {}),
    };
  };

  const pay = async (payments: PaymentInput[], approval?: Approval) => {
    const r = await api<SaleResponse>("/orders/sell", { body: { ...orderBody(), payments, ...(approval ? { approval } : {}) } });
    setPaying(false);
    setReceipt(r);
    setPlaced(false);
    reset();
    onSold();
  };

  const sendToKitchen = async () => {
    setError(null);
    try {
      await ask((approval) => api("/orders/pending", { body: { ...orderBody(), ...(approval ? { approval } : {}) } }));
      setPlaced(true);
      reset();
      onSold();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const hold = async () => {
    setError(null);
    try {
      const payload: HeldPayload = { entries: cart.map(({ line, label: l }) => ({ line, label: l })), serviceType, client, pickup, note, phone, discount: validDiscount };
      await api("/held", { body: { label: `${TYPES.find(([k]) => k === serviceType)![1]} · ${articles} article${articles > 1 ? "s" : ""}`, total, payload } });
      reset();
      await refresh();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const visible = sellable.filter((i) => (cat === "all" || i.categoryId === cat) && i.name.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="flex h-full min-h-0 flex-col bg-ground lg:flex-row">
      <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-6">
        {state.session && state.session.operatorId !== state.user.id && (
          <p data-testid="other-cash-banner" className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
            Vous vendez sur la caisse ouverte par un autre opérateur. Vos ventes sont enregistrées à votre nom ({state.user.name}) et apparaissent séparément dans le Z.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-[28px] font-bold">{phone ? "Commande téléphone" : "Menu"}</h1>
            {waiting > 0 && (
              <button type="button" data-testid="waiting-orders" onClick={() => nav("/caisse/tickets?statut=attente")} className="rounded-full bg-charcoal-2 px-4 py-2 text-sm font-semibold text-white hover:bg-charcoal-3">
                {waiting} commande{waiting > 1 ? "s" : ""} en attente
              </button>
            )}
          </div>
          <div className="relative min-w-[220px] flex-[0_1_340px]">
            <label htmlFor="search" className="sr-only">
              Rechercher un produit
            </label>
            <Search size={20} aria-hidden className="absolute left-3.5 top-3.5 text-muted" />
            <input id="search" type="search" placeholder="Rechercher un produit" value={q} onChange={(e) => setQ(e.target.value)} className="h-12 w-full rounded-xl border border-[#D6D3D1] bg-white pl-11 pr-4 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
          </div>
        </div>

        <nav aria-label="Catégories" className="flex flex-wrap gap-2">
          {[{ id: "all", name: "Tout", count: sellable.length }, ...cats].map((c) => {
            const sel = cat === c.id;
            return (
              <button key={c.id} type="button" aria-pressed={sel} onClick={() => setCat(c.id)} className={`flex h-12 items-center gap-2 rounded-full border px-4 text-[15px] font-semibold ${sel ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:bg-stone-50"}`}>
                <span>{c.name}</span>
                <span className={`rounded-full px-2 py-0.5 text-[13px] font-semibold ${sel ? "bg-charcoal-3 text-white" : "bg-ground text-muted"}`}>{c.count}</span>
              </button>
            );
          })}
        </nav>
        <ErrorBanner error={catError} />
        {!!data?.outages?.length && (
          <div role="alert" data-testid="outage-banner" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-[14px] text-red-900">
            <AlertCircle size={18} aria-hidden />
            <b>Rupture signalée par la cuisine :</b>
            {data.outages.map((o) => (
              <span key={o.id} className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-bold text-white">{o.name}</span>
            ))}
          </div>
        )}

        {!visible.length && data && <div className="rounded-2xl border border-dashed border-[#D6D3D1] px-6 py-12 text-center text-[15px] text-muted">Aucun produit ne correspond à la recherche.</div>}

        <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(176px, 1fr))" }}>
          {visible.map((i) => {
            const ok = data?.availability[i.id]?.available !== false;
            const kind = categoryKind(catById.get(i.categoryId)?.name ?? i.name);
            const tint = TINTS[kind];
            const qty = inCart(i.id);
            const price = i.variants?.length ? `dès ${fcfa(Math.min(...i.variants.map((v) => v.price)))}` : fcfa(i.price);
            return (
              <button key={i.id} type="button" disabled={!ok} data-testid={`item-${i.id}`} aria-label={`Ajouter ${i.name}, ${price}`} onClick={() => tap(i)} className="relative flex flex-col gap-2.5 rounded-2xl border border-line bg-white p-3 text-left text-ink transition enabled:hover:border-stone-300 enabled:active:scale-[0.98] disabled:opacity-45 disabled:grayscale">
                <div className="flex h-24 items-center justify-center rounded-xl" style={{ background: tint.bg, color: tint.fg }}>
                  <CategoryIcon kind={kind} />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-[15px] font-semibold leading-snug">{i.name}</span>
                  <span className="flex items-center gap-2">
                    <span className="font-display text-[17px] font-bold">{price}</span>
                    {!ok && <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-bold text-red-800">{data?.availability[i.id]?.reasons.includes("kitchen_out") ? "Rupture" : "Épuisé"}</span>}
                  </span>
                </div>
                {qty > 0 && <span className="absolute right-2 top-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-brand px-2 text-sm font-bold text-white">{qty}</span>}
              </button>
            );
          })}
        </div>
      </main>

      <aside aria-label="Commande en cours" className="flex min-h-0 w-full shrink-0 flex-col border-l border-line bg-white lg:w-[420px] xl:w-[440px]">
        {/* haut fixe : numéro, vider, type de commande */}
        <div className="flex flex-col gap-4 px-6 pb-3 pt-6 [@media(max-height:800px)]:gap-2 [@media(max-height:800px)]:pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="font-display text-[22px] font-bold [@media(max-height:800px)]:text-lg">Commande n° {state.nextCallNumber}</h2>
            <span className="text-sm text-muted">{articles === 0 ? "Aucun article" : `${articles} article${articles > 1 ? "s" : ""}`}</span>
          </div>
          <button type="button" onClick={reset} disabled={!cart.length} className="flex h-11 items-center gap-1.5 rounded-[10px] border border-line bg-white px-3.5 text-sm font-semibold text-muted enabled:hover:bg-ground disabled:opacity-50">
            <Trash2 size={16} aria-hidden /> Vider
          </button>
        </div>

        <div role="group" aria-label="Type de commande" className="grid grid-cols-3 gap-1 rounded-xl bg-ground p-1">
          {TYPES.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={serviceType === k} onClick={() => setServiceType(k)} className={`h-11 rounded-[9px] text-sm font-semibold ${serviceType === k ? "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,.12)]" : "text-muted"}`}>
              {l}
            </button>
          ))}
        </div>
        </div>

        {/* milieu : client + articles, seul à défiler */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-3">
        {showClient && (
          <fieldset className="m-0 flex min-w-0 flex-col gap-3 rounded-[14px] border border-line px-4 pb-4 pt-3.5">
            <legend className="px-1.5 text-[13px] font-semibold uppercase tracking-[.06em] text-muted">{delivery ? "Client à livrer" : "Client au téléphone"}</legend>
            <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
              <div className="min-w-0">
                <label htmlFor="cl-phone" className={label}>
                  Téléphone <Req />
                </label>
                <div className="relative">
                  <span aria-hidden className="absolute left-3 top-[11px] text-[15px] text-muted">
                    +221
                  </span>
                  <input id="cl-phone" aria-label="Téléphone du client" type="tel" inputMode="tel" required placeholder="77 000 00 00" value={client.phone} onChange={(e) => setClient({ ...client, phone: e.target.value })} onBlur={() => void lookup()} className={`${input} pl-[54px]`} />
                </div>
              </div>
              <div className="min-w-0">
                <label htmlFor="cl-name" className={label}>
                  Nom {delivery && <Req />}
                </label>
                <input id="cl-name" aria-label="Nom du client" required={delivery} placeholder="Nom du client" value={client.name} onChange={(e) => setClient({ ...client, name: e.target.value })} className={input} />
              </div>
            </div>
            {known && (
              <p className="rounded-[10px] bg-ground px-3 py-2 text-sm" data-testid="known-customer">
                Client connu : <b>{known.name}</b> · {known.history?.length ?? 0} commande(s) récente(s)
                {known.cancelled ? <span className="font-bold text-red-700"> · {known.cancelled} annulation(s)</span> : null}
                {known.blocked && <span className="font-bold text-red-700"> · BLOQUÉ</span>}
              </p>
            )}
            <div>
              <label htmlFor="cl-address" className={label}>
                Adresse {delivery && <Req />}
              </label>
              <input id="cl-address" aria-label="Adresse" required={delivery} placeholder="Quartier, rue, n° de villa ou d’immeuble" value={client.address} onChange={(e) => setClient({ ...client, address: e.target.value })} className={input} />
            </div>
            <div>
              <label htmlFor="cl-landmark" className={label}>
                Point de repère <span className="font-normal text-muted">(facultatif)</span>
              </label>
              <input id="cl-landmark" aria-label="Point de repère" placeholder="Ex. : en face de la pharmacie, 2e étage" value={client.landmark} onChange={(e) => setClient({ ...client, landmark: e.target.value })} className={input} />
            </div>
            {phone && (
              <div className="grid gap-2.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
                <div>
                  <label htmlFor="cl-time" className={label}>
                    Heure promise <span className="font-normal text-muted">(facultatif)</span>
                  </label>
                  <DateField kind="time" label="Heure promise" value={pickup} onChange={setPickup} />
                </div>
                <div>
                  <label htmlFor="cl-note" className={label}>
                    Remarque <span className="font-normal text-muted">(facultatif)</span>
                  </label>
                  <input id="cl-note" aria-label="Remarque" placeholder="Sans piment, sonner…" value={note} onChange={(e) => setNote(e.target.value)} className={input} />
                </div>
              </div>
            )}
          </fieldset>
        )}

        <div className="flex min-h-[160px] flex-1 flex-col" data-testid="cart">
          {!cart.length && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 py-8 text-center text-muted">
              <ReceiptText size={40} strokeWidth={1.6} aria-hidden />
              <span className="text-[15px]">Aucun article. Touchez un produit pour l’ajouter.</span>
            </div>
          )}
          {cart.map((c, idx) => {
            const top = tops[idx];
            const unit = top && c.line.qty > 0 ? Math.round(top.lineTotal / c.line.qty) : 0;
            return (
              <div key={c.key} data-testid="cart-line" className="border-b border-[#F0EEEA] py-3">
                <div className="flex items-center gap-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-[15px] font-semibold">{c.label}</span>
                    {itemById.get(c.line.itemId) && needsDialog(itemById.get(c.line.itemId)!) && (
                      <button type="button" aria-label={`Modifier ${c.label}`} onClick={() => setEditing({ key: c.key, item: itemById.get(c.line.itemId)!, line: c.line })} className="flex w-fit items-center gap-1 text-[13px] font-semibold text-brand hover:underline">
                        <Pencil size={13} aria-hidden /> Modifier
                      </button>
                    )}
                    <span className="text-[13px] text-muted">{top ? `${fcfa(unit)} l’unité` : "…"}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" aria-label={`Retirer un ${c.label}`} onClick={() => setQty(c.key, c.line.qty - 1)} className="flex h-11 w-11 items-center justify-center rounded-[10px] border border-line bg-white hover:bg-ground">
                      <Minus size={18} aria-hidden />
                    </button>
                    <span className="min-w-[26px] text-center font-display text-[17px] font-bold">{c.line.qty}</span>
                    <button type="button" aria-label={`Ajouter un ${c.label}`} onClick={() => setQty(c.key, c.line.qty + 1)} className="flex h-11 w-11 items-center justify-center rounded-[10px] border border-line bg-white hover:bg-ground">
                      <Plus size={18} aria-hidden />
                    </button>
                  </div>
                  <span className="min-w-[76px] text-right text-[15px] font-bold">{top ? fcfa(top.lineTotal) : ""}</span>
                </div>
                {top &&
                  children(top).map((x) => (
                    <div key={x.id} className="ml-3 mt-0.5 flex justify-between text-[13px] text-muted">
                      <span>
                        {x.kind === "supplement" ? "+ " : "· "}
                        {x.qty > 1 ? `${x.qty} × ` : ""}
                        {x.name}
                      </span>
                      {x.lineTotal > 0 && <span>{fcfa(x.lineTotal)}</span>}
                    </div>
                  ))}
              </div>
            );
          })}
        </div>

        </div>

        {/* bas fixe : totaux, paiement, boutons — toujours visibles */}
        <div className="flex flex-col gap-3 border-t border-line bg-white px-6 pb-5 pt-3 [@media(max-height:800px)]:gap-1.5 [@media(max-height:800px)]:pb-3 shadow-[0_-6px_12px_-8px_rgba(0,0,0,.12)]">
        <div className="flex flex-col gap-2">
          <div className="flex justify-between text-[15px] text-muted">
            <span>Sous-total</span>
            <span>{fcfa(subtotal)}</span>
          </div>
          <div className="flex items-center justify-between text-[15px] text-muted">
            <button type="button" disabled={!cart.length} onClick={() => setDiscounting(true)} className="font-semibold text-brand underline-offset-2 enabled:hover:underline disabled:text-muted disabled:no-underline" aria-label="Remise">
              {validDiscount ? `Remise${validDiscount.kind === "percent" ? ` (${validDiscount.value} %)` : ""}` : "Ajouter une remise"}
            </button>
            <span data-testid="discount-line">{reduction ? `− ${fcfa(reduction)}` : "0 F"}</span>
          </div>
          <div className="flex items-baseline justify-between pt-1">
            <span className="text-[17px] font-semibold">Total</span>
            <span className="font-display text-[32px] font-bold" data-testid="cart-total">
              {fcfa(total)}
            </span>
          </div>
          {state.vat.mode !== "disabled" && priced && <p className="text-right text-xs text-muted">TVA incluse : {fcfa(Math.round((priced.lines.reduce((s, l) => s + l.vatAmount, 0) * total) / (subtotal || 1)))}</p>}
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-semibold uppercase tracking-[.06em] text-muted [@media(max-height:800px)]:hidden">Paiement</span>
          <div role="group" aria-label="Moyen de paiement" className="grid grid-cols-3 gap-2">
            {PAYS.map(([k, l]) => (
              <button key={k} type="button" aria-pressed={payKey === k} aria-label={l} onClick={() => setPayKey(k)} className={`flex h-[72px] items-center justify-center overflow-hidden rounded-xl bg-white transition [@media(max-height:800px)]:h-12 ${payKey === k ? "border-2 border-brand shadow-sm" : "border border-line hover:border-stone-300"}`}>
                {k === "especes" ? (
                  <span className="flex flex-col items-center gap-1 text-[15px] font-semibold [@media(max-height:800px)]:flex-row [@media(max-height:800px)]:gap-2">
                    <Banknote size={26} aria-hidden className="text-emerald-700" />
                    {l}
                  </span>
                ) : (
                  <span className={`flex h-full w-full items-center justify-center ${k === "wave" ? "" : "p-2"}`}>
                    <PayLogo kind={k} />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <ErrorBanner error={error} />
        {cart.length > 0 && !clientOk && (
          <p role="status" className="flex items-center gap-2 text-sm font-semibold text-amber-800">
            <AlertCircle size={16} aria-hidden />
            {delivery ? "Renseignez le téléphone, le nom et l’adresse du client." : "Renseignez le téléphone du client."}
          </p>
        )}
        {phone && (
          <Btn className="!h-12 w-full" disabled={!canPay} tip="La commande part en cuisine, le client paiera à la livraison ou au retrait" onClick={() => void sendToKitchen()}>
            Cuisine, payer plus tard
          </Btn>
        )}
        <div className="flex gap-2">
          <button type="button" disabled={!cart.length} onClick={() => void hold()} className="h-16 shrink-0 rounded-[14px] border border-[#D6D3D1] bg-white px-[18px] text-[15px] font-semibold enabled:hover:bg-ground disabled:opacity-50 [@media(max-height:800px)]:h-12">
            En attente
          </button>
          <button type="button" disabled={!canPay} onClick={() => setPaying(true)} className={`flex h-16 flex-1 items-center justify-center gap-2 rounded-[14px] text-[17px] font-bold [@media(max-height:800px)]:h-12 ${canPay ? "bg-brand text-white hover:bg-brand-dark" : "cursor-not-allowed bg-line text-muted"}`}>
            Encaisser {fcfa(total)}
            <ArrowRight size={20} aria-hidden />
          </button>
        </div>
        </div>
      </aside>

      {configuring && (
        <ItemDialog
          item={configuring}
          items={items}
          onCancel={() => setConfiguring(null)}
          onAdd={(c) => {
            add(c);
            setConfiguring(null);
          }}
        />
      )}
      {editing && (
        <ItemDialog
          item={editing.item}
          items={items}
          initial={editing.line}
          onCancel={() => setEditing(null)}
          onAdd={(c) => {
            setCart((prev) => prev.map((e) => (e.key === editing.key ? { ...e, ...c } : e)));
            setEditing(null);
          }}
        />
      )}
      {discounting && <DiscountDialog total={subtotal} current={validDiscount} approvalPercent={state.discountApprovalPercent} onClose={() => setDiscounting(false)} onApply={(d) => (setDiscount(d), setDiscounting(false))} />}
      {paying && <PaymentDialog total={total} initialMethod={payKey === "especes" ? "cash" : "mobile_money"} initialProvider={payKey === "orange_money" ? "orange_money" : "wave"} onClose={() => setPaying(false)} onPay={pay} />}
      {receipt && (
        <ReceiptDialog
          title={`Ticket ${receipt.ticketNumber}`}
          lines={receipt.receipt}
          onClose={() => setReceipt(null)}
          extra={
            <div className="mb-3 text-center">
              <div className="text-sm text-muted">Numéro d'appel</div>
              <div className="font-display text-5xl font-bold" data-testid="call-number">
                {receipt.callNumber}
              </div>
              {receipt.changeDue > 0 && <div className="mt-2 text-xl font-bold text-emerald-700">Rendre {fcfa(receipt.changeDue)}</div>}
              {receipt.openDrawer && <div className="text-sm text-muted">Tiroir-caisse ouvert</div>}
              {!receipt.printed && <div className="mt-1 text-sm font-semibold text-amber-700">Imprimante indisponible : le ticket peut être réimprimé depuis « Tickets ».</div>}
            </div>
          }
        />
      )}
      {placed && (
        <Modal title="Commande envoyée en cuisine" onClose={() => setPlaced(false)}>
          <p className="mb-4">La commande est en préparation. Retrouvez-la dans « Tickets » (en attente) ou « Livraisons » pour l'encaisser.</p>
          <Btn tone="primary" className="w-full" onClick={() => (setPlaced(false), nav("/caisse/telephone"))}>
            OK
          </Btn>
        </Modal>
      )}
    </div>
  );
}
