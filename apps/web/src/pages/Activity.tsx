import { useMemo, useState } from "react";
import { ErrorBanner, fcfa } from "../ui";
import { useLoad } from "./Monitor";

/** Journal d'activité : qui a fait quoi et quand (caisse et serveur). Lecture seule : rien ne s'y efface. */

interface Entry {
  id: string;
  at: string;
  actor: string;
  action: string;
  entity: string;
  entityId: string;
  detail: string;
  source: "caisse" | "serveur";
}

const LABEL: Record<string, string> = {
  "cash.movement": "Mouvement d'espèces",
  "cash.no_sale": "Ouverture du tiroir sans vente",
  "cash.movement_validated": "Dépense validée",
  "cash.movement_rejected": "Dépense rejetée",
  "stock.receipt": "Réception de marchandises",
  "stock.waste": "Perte de stock",
  "stock.discard_expired": "Périmé jeté",
  "stock.kitchen_take": "Sortie d'ingrédient (cuisine)",
  "stock.inventory.validate": "Inventaire validé",
  "stock.item_archived": "Article de stock retiré",
  "stock.reverse_order": "Stock remis (commande annulée)",
  "stock.reverse_units": "Stock remis",
  "supplier.create": "Fournisseur créé",
  "supplier.update": "Fournisseur modifié",
  "supplier.save": "Fournisseur enregistré",
  "supplier.advance": "Acompte fournisseur",
  "supplier.payment": "Paiement fournisseur",
  "purchase.create": "Achat enregistré",
  "customer.create": "Client créé",
  "mobile.reconcile": "Rapprochement mobile money",
  "mobile.statement.import": "Relevé mobile money importé",
  "login.ok_kitchen_link": "Connexion cuisine (lien)",
  "login.ok_kitchen_pin": "Connexion cuisine (code PIN)",
  "login.failed": "Connexion refusée",
  "login.bad_totp": "Code de vérification refusé",
  "login.refused_role": "Connexion refusée (rôle)",
  "totp.enabled": "Vérification en deux étapes activée",
  "session.revoke": "Session déconnectée",
  "device.untrust": "Confiance retirée à un appareil",
  "device.trusted": "Appareil de confiance",
  "device.revoke": "Appareil retiré",
  "user.create": "Compte en ligne créé",
  "user.reset_totp": "Double vérification réinitialisée",
  "staff.create": "Membre de l'équipe créé",
  "staff.update": "Membre de l'équipe modifié",
  "config.update": "Réglages modifiés",
  "kitchen_link.create": "Lien de cuisine créé",
  "kitchen_link.revoke": "Lien de cuisine révoqué",
  "kitchen_link.refused": "Lien de cuisine refusé",
  "refresh.reuse_detected": "Session suspecte coupée",
  "login.ok": "Connexion",
  "login.ok_trusted": "Connexion (appareil de confiance)",
  "sale.paid": "Vente encaissée",
  "sale.refund": "Remboursement",
  "order.cancel": "Ticket annulé",
  "order.pending": "Commande mise en attente",
  "customer.block": "Client bloqué",
  "customer.unblock": "Client débloqué",
  "kitchen.bump": "Commande servie (cuisine)",
  "kitchen.status": "Statut cuisine modifié",
  "kitchen.outage.report": "Rupture signalée (cuisine)",
  "kitchen.outage.clear": "Rupture levée (cuisine)",
  "kitchen.ingredient.take": "Sortie d'ingrédient (cuisine)",
  "kitchen.ingredient.discard": "Ingrédient jeté (cuisine)",
  "user.activate": "Compte activé",
  "user.deactivate": "Compte désactivé",
};
const CATALOG: Record<string, string> = { create: "créé", update: "modifié", archive: "retiré", restore: "restauré", price: "prix modifié" };
const label = (a: string) => {
  if (LABEL[a]) return LABEL[a];
  const m = /^catalog\.([a-z_]+)\.?([a-z_]*)$/.exec(a);
  if (m) return `Catalogue : ${CATALOG[m[2] || m[1] || ""] ?? "modifié"}`;
  return "Autre action";
};
const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const when = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Dakar" });
const MET: Record<string, string> = { cash: "espèces", wave: "Wave", orange_money: "Orange Money", credit: "à crédit" };

/** Détail lisible : montant, mode, motif… (la caisse enregistre du JSON, le serveur du texte). */
function detailText(e: Entry): string {
  if (!e.detail) return "";
  try {
    const d = JSON.parse(e.detail) as Record<string, unknown>;
    const out: string[] = [];
    if (typeof d.amount === "number") out.push(fcfa(d.amount));
    if (typeof d.method === "string") out.push(MET[d.method] ?? d.method);
    for (const k of ["reason", "name", "note"]) if (typeof d[k] === "string" && d[k]) out.push(String(d[k]));
    if (typeof d.ticket === "string") out.unshift(`Ticket ${d.ticket}`);
    if (typeof d.refund === "string") out.push(`Avoir ${d.refund}`);
    if (d.partial === true) out.push("remboursement partiel");
    if (typeof d.qty === "number") out.push(`quantité ${d.qty}`);
    if (typeof d.lines === "number") out.push(`${d.lines} ligne${d.lines > 1 ? "s" : ""}`);
    return out.join(" · ");
  } catch {
    // Texte du serveur : on masque les identifiants techniques (UUID, empreintes) et on traduit les décisions.
    return e.detail
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
      .replace(/\b[0-9a-f]{20,}\b/gi, "")
      .replace(/\bvalidated\b/g, "validé")
      .replace(/\brejected\b/g, "rejeté")
      .replace(/\s+/g, " ")
      .trim();
  }
}


type Cat = "caisse" | "stock" | "achats" | "connexions" | "reglages";
const CATS: { key: "all" | Cat; label: string; color?: string; tint?: string }[] = [
  { key: "all", label: "Tout" },
  { key: "caisse", label: "Caisse", color: "#D7261E", tint: "#FDECEA" },
  { key: "stock", label: "Stock", color: "#B45309", tint: "#FEF3C7" },
  { key: "achats", label: "Achats", color: "#15803D", tint: "#DCFCE7" },
  { key: "connexions", label: "Connexions", color: "#1D4ED8", tint: "#DBEAFE" },
  { key: "reglages", label: "Réglages", color: "#6D28D9", tint: "#EDE9FE" },
];
const catOf = (a: string): Cat =>
  a.startsWith("stock.") || a.startsWith("kitchen.") ? "stock" : a.startsWith("supplier.") || a.startsWith("purchase.") ? "achats" : /^(login|totp|session|device|refresh)\./.test(a) ? "connexions" : /^(config|user|staff|catalog|kitchen_link)\./.test(a) ? "reglages" : "caisse";
const SENSITIVE = new Set(["cash.movement_rejected", "order.cancel", "sale.refund", "stock.waste", "stock.discard_expired", "stock.item_archived", "stock.inventory.validate", "supplier.payment", "supplier.advance", "login.failed", "login.bad_totp", "login.refused_role", "refresh.reuse_detected", "session.revoke", "device.revoke", "device.untrust", "user.create", "user.deactivate", "user.reset_totp", "staff.create", "staff.update", "config.update", "kitchen_link.create", "kitchen_link.revoke", "customer.block"]);
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("fr-CA", { timeZone: "Africa/Dakar" });
const dayTitle = (key: string) => {
  const today = dayKey(new Date().toISOString());
  const yest = dayKey(new Date(Date.now() - 86_400_000).toISOString());
  const text = new Date(`${key}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
  return key === today ? `Aujourd'hui · ${text}` : key === yest ? `Hier · ${text}` : text.charAt(0).toUpperCase() + text.slice(1);
};
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Dakar" });
const amountOf = (e: Entry): number | null => {
  try {
    const d = JSON.parse(e.detail) as Record<string, unknown>;
    return typeof d.amount === "number" ? d.amount : null;
  } catch {
    return null;
  }
};

export function ActivityPage() {
  const { data, error } = useLoad<{ entries: Entry[] }>("/manager/audit");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<"all" | Cat>("all");
  const [actor, setActor] = useState<string | null>(null);
  const [sensitive, setSensitive] = useState(false);
  const [people, setPeople] = useState(false);
  const entries = data?.entries ?? [];
  const actors = useMemo(() => [...new Set(entries.map((e) => e.actor))].sort((a, b) => a.localeCompare(b, "fr")), [entries]);
  const shown = useMemo(
    () => entries.filter((e) => (cat === "all" || catOf(e.action) === cat) && (!actor || e.actor === actor) && (!sensitive || SENSITIVE.has(e.action)) && norm(`${label(e.action)} ${e.actor} ${detailText(e)}`).includes(norm(q.trim()))),
    [entries, q, cat, actor, sensitive],
  );
  if (!data) return <ErrorBanner error={error} />;
  const sensitiveCount = entries.filter((e) => SENSITIVE.has(e.action)).length;
  const days: { key: string; rows: Entry[] }[] = [];
  for (const e of shown) {
    const k = dayKey(e.at);
    const last = days[days.length - 1];
    if (last?.key === k) last.rows.push(e);
    else days.push({ key: k, rows: [e] });
  }
  const catInfo = (k: Cat) => CATS.find((c) => c.key === k)!;
  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Journal</h1>
        <span className="flex items-center gap-1.5 rounded-full bg-stone-200 px-2.5 py-1 text-xs font-semibold text-stone-600">🔒 Lecture seule · rien ne s'efface</span>
      </div>
      <div className="mb-3 space-y-2">
        <input type="search" aria-label="Chercher dans le journal" placeholder="Personne, action, n° de ticket, montant" value={q} onChange={(e) => setQ(e.target.value)} className="h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
          <button type="button" onClick={() => setPeople(true)} aria-label="Filtrer par personne" className="flex h-11 min-w-0 items-center gap-2 rounded-xl border border-stone-300 bg-white px-3 text-left font-semibold">
            <span className="flex-1 truncate">{actor ?? "Toutes les personnes"}</span>
            <span aria-hidden>▾</span>
          </button>
          <button type="button" aria-pressed={sensitive} onClick={() => setSensitive(!sensitive)} className={`flex h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-sm font-semibold ${sensitive ? "border-amber-800 bg-amber-800 text-white" : "border-amber-200 bg-amber-100 text-amber-900"}`}>
            ⚠ Sensibles · {sensitiveCount}
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Catégorie">
          {CATS.map((c) => (
            <button key={c.key} type="button" aria-pressed={cat === c.key} onClick={() => setCat(c.key)} className={`flex h-10 items-center justify-center gap-1.5 rounded-xl border text-sm font-semibold ${cat === c.key ? "border-ink bg-ink text-white" : "border-stone-200 bg-white"}`}>
              {c.color && <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: c.color }} />}
              {c.label}
            </button>
          ))}
        </div>
      </div>
      <ErrorBanner error={error} />
      <div className="space-y-3.5" data-testid="activity">
        {days.length === 0 && <p className="rounded-2xl border border-dashed border-stone-300 p-8 text-center text-stone-500">Aucune action ne correspond.</p>}
        {days.map((d) => (
          <section key={d.key}>
            <div className="mb-1.5 flex items-baseline justify-between px-1">
              <h2 className="text-sm font-bold">{dayTitle(d.key)}</h2>
              <span className="text-[13px] text-stone-500">{d.rows.length} action{d.rows.length > 1 ? "s" : ""}</span>
            </div>
            <ol className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
              {d.rows.map((e) => {
                const c = catInfo(catOf(e.action));
                const amount = amountOf(e);
                const detail = detailText(e);
                return (
                  <li key={e.id} data-testid="activity-row" className="flex gap-3 border-b border-stone-100 px-3.5 py-3 last:border-0">
                    <span className="w-10 shrink-0 pt-0.5 text-[15px] font-bold">{hhmm(e.at)}</span>
                    <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-xs font-bold" style={{ background: c.tint, color: c.color }}>
                      {c.label.slice(0, 1)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-bold">{label(e.action)}</span>
                        {amount !== null && <span className="shrink-0 font-bold">{fcfa(amount)}</span>}
                      </span>
                      {detail && <span className="text-[13px] leading-snug text-stone-600 [overflow-wrap:anywhere]">{detail.replace(fcfa(amount ?? NaN), "").replace(/^ · /, "").replace(/ · $/, "") || detail}</span>}
                      <span className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                        {e.actor}
                        {SENSITIVE.has(e.action) && <span className="rounded-full bg-amber-100 px-2 py-px text-amber-900">Sensible</span>}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
      {people && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/45" role="dialog" aria-label="Choisir une personne">
          <button type="button" aria-label="Fermer" className="flex-1" onClick={() => setPeople(false)} />
          <div className="mx-auto w-full max-w-2xl space-y-2 rounded-t-3xl bg-white px-4 pb-6 pt-3">
            <span aria-hidden className="mx-auto block h-1 w-10 rounded-full bg-stone-300" />
            <div className="py-1.5 text-xl font-bold">Personne</div>
            {[null, ...actors].map((p) => (
              <button key={p ?? "all"} type="button" aria-pressed={actor === p} onClick={() => (setActor(p), setPeople(false))} className={`flex h-13 w-full items-center gap-2 rounded-xl px-3.5 font-semibold ${actor === p ? "border-2 border-brand bg-red-50" : "border border-stone-200"}`}>
                <span className="flex-1 text-left">{p ?? "Toutes les personnes"}</span>
                <span className="text-[13px] font-normal text-stone-500">{entries.filter((e) => !p || e.actor === p).length} actions</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
