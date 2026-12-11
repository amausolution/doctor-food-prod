import { useCallback, useEffect, useMemo, useState } from "react";
import type { CatalogItem, Category, ItemStatus, ItemType, ModifierGroup, Recipe, RecipeLine } from "@fastfood/core";
import { api } from "../api";
import { useApp } from "../App";
import { Btn, ErrorBanner, Help, ItemPicker, Modal, Req, ReqNote, errMsg, fcfa } from "../ui";
import { GROUPS, SIZES, SUPPLEMENTS, guessKind, norm } from "./menuSuggestions";

interface Full {
  categories: Category[];
  items: CatalogItem[];
  recipes: Recipe[];
  stockItems: { id: string; name: string; baseUnit: string }[];
}

const TYPE_LABEL: Record<ItemType, string> = { prepared: "Plat préparé", resold: "Produit revendu", menu: "Menu / combo", supplement: "Supplément", service: "Service" };
const STATUS_LABEL: Record<ItemStatus, string> = { active: "Disponible", out_of_stock: "Épuisé", hidden: "Masqué", archived: "Archivé" };
const STATUS_STYLE: Record<ItemStatus, string> = { active: "bg-emerald-100 text-emerald-800", out_of_stock: "bg-amber-100 text-amber-800", hidden: "bg-stone-200 text-stone-700", archived: "bg-red-100 text-red-800" };
const FAMILY_FOR: Partial<Record<ItemType, CatalogItem["family"]>> = { supplement: "supplement", menu: "menu", service: "service" };
const FAMILIES: [CatalogItem["family"], string][] = [["food", "Nourriture"], ["side", "Accompagnement"], ["drink", "Boisson"], ["dessert", "Dessert"]];
const CHANNELS: [CatalogItem["channels"][number], string][] = [["counter", "Comptoir"], ["phone", "Téléphone"], ["delivery", "Livraison"]];

const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "article";
const uid = (s: string) => `${slug(s)}-${Math.random().toString(36).slice(2, 6)}`;

export function MenuPage() {
  const [data, setData] = useState<Full | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<ItemStatus | "all">("all");
  const [catF, setCatF] = useState("all");
  const [typeF, setTypeF] = useState<ItemType | "all">("all");
  const [editing, setEditing] = useState<CatalogItem | "new" | null>(null);
  const [catEdit, setCatEdit] = useState<Category | "new" | null>(null);
  const [sheet, setSheet] = useState<CatalogItem | "cats" | "types" | null>(null);
  const { state: appState } = useApp();
  const canEdit = appState.mode === "remote" || !appState.catalogOnline;

  const load = useCallback(async () => {
    try {
      const c = await api<Full>("/manager/catalog");
      setData({ ...c, items: c.items.filter((i) => !i.deleted) }); // supprimés : nulle part, pas même dans les archives
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const [removing, setRemoving] = useState<CatalogItem | null>(null);
  const remove = async (it: CatalogItem) => {
    try {
      await api(`/manager/items/${it.id}`, { method: "DELETE" });
      setRemoving(null);
      await load();
    } catch (e) {
      setRemoving(null);
      setError(errMsg(e));
    }
  };
  const setStatus = async (id: string, status: ItemStatus) => {
    try {
      await api(`/manager/items/${id}/status`, { body: { status } });
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const groups = useMemo(() => {
    if (!data) return [];
    const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const match = (i: CatalogItem) => (filter === "all" ? i.status === "active" || i.status === "out_of_stock" : i.status === filter) && (typeF === "all" || i.type === typeF) && norm(i.name).includes(norm(q.trim()));
    const narrowed = q.trim() !== "" || typeF !== "all" || catF !== "all";
    return [...data.categories]
      .filter((c) => catF === "all" || c.id === catF)
      .sort((a, b) => a.sort - b.sort)
      .map((c) => ({ cat: c, items: data.items.filter((i) => i.categoryId === c.id && match(i)) }))
      .filter((g) => g.items.length > 0 || (!narrowed && filter === "all" && !g.cat.archived));
  }, [data, q, filter, catF, typeF]);

  if (!data) return <ErrorBanner error={error} />;

  const TILES = [["#FFEDD5", "#A81C15"], ["#FEF3C7", "#92400E"], ["#FEE2E2", "#991B1B"], ["#ECFCCB", "#3F6212"], ["#DBEAFE", "#1E40AF"], ["#FCE7F3", "#9D174D"], ["#EDE9FE", "#5B21B6"], ["#F4F4F5", "#3F3F46"]] as const;
  const catIdx = (id: string) => Math.max(0, [...data.categories].sort((x, y) => x.sort - y.sort).findIndex((c) => c.id === id)) % TILES.length;
  const initials = (n: string) => {
    const w = n.replace(/\(.*?\)/g, "").trim().split(/\s+/);
    return ((w[0]?.charAt(0) ?? "") + (w[1]?.charAt(0) ?? "")).toUpperCase();
  };
  const inStatus = (i: CatalogItem, f: ItemStatus | "all") => (f === "all" ? i.status === "active" || i.status === "out_of_stock" : i.status === f);
  const statusPills: [ItemStatus | "all", string][] = [["all", "En vente"], ["out_of_stock", "Épuisés"], ["hidden", "Masqués"], ["archived", "Archivés"]];
  const visibleCats = [...data.categories].filter((c) => !c.archived).sort((x, y) => x.sort - y.sort);
  const sheetItem = typeof sheet === "object" && sheet ? sheet : null;
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const optCls = (sel: boolean) => `flex min-h-12 w-full items-center gap-2 rounded-xl px-3.5 text-left font-semibold ${sel ? "border-2 border-brand bg-red-50" : "border border-stone-200 bg-white"}`;

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className="text-3xl font-bold leading-none">Menu</h1>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Btn onClick={() => setCatEdit("new")}>+ Catégorie</Btn>
            <Btn tone="primary" onClick={() => setEditing("new")}>
              + Nouvel article
            </Btn>
          </div>
        )}
      </div>
      <input type="search" aria-label="Rechercher un article" className="mb-2 h-11 w-full rounded-xl border border-stone-300 bg-white px-3 text-[15px] outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" placeholder="Rechercher un article" value={q} onChange={(e) => setQ(e.target.value)} />
      <div role="group" aria-label="Statut" className="mb-2 grid grid-cols-4 gap-1.5">
        {statusPills.map(([f, label]) => (
          <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f} className={`flex min-h-[52px] flex-col items-start justify-center rounded-xl border px-2 py-1.5 text-left ${filter === f ? "border-ink bg-ink text-white" : "border-stone-200 bg-white"}`}>
            <span className="text-lg font-bold leading-none">{data.items.filter((i) => inStatus(i, f)).length}</span>
            <span className="text-xs font-semibold leading-tight">{label}</span>
          </button>
        ))}
      </div>
      {!canEdit && <p data-testid="managed-online" className="mb-3 rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">Le menu se gère en ligne (site du gérant) : la caisse le reçoit à sa prochaine connexion.</p>}
      <div className="sticky top-0 z-10 -mx-1 mb-3 grid grid-cols-2 gap-2 border-b border-stone-200 bg-[#F5F3EE] px-1 pb-2.5 pt-0.5" data-testid="menu-filters">
        <button type="button" onClick={() => setSheet("cats")} className="flex h-11 min-w-0 items-center gap-2 rounded-xl border border-stone-300 bg-white px-3 text-left">
          <span className="min-w-0 flex-1 leading-tight"><span className="block text-[11px] text-stone-500">Catégorie</span><span className="block truncate text-sm font-semibold">{catF === "all" ? "Toutes" : (data.categories.find((c) => c.id === catF)?.name ?? "Toutes")}</span></span>
          <span aria-hidden>▾</span>
        </button>
        <button type="button" onClick={() => setSheet("types")} className="flex h-11 min-w-0 items-center gap-2 rounded-xl border border-stone-300 bg-white px-3 text-left">
          <span className="min-w-0 flex-1 leading-tight"><span className="block text-[11px] text-stone-500">Type</span><span className="block truncate text-sm font-semibold">{typeF === "all" ? "Tous" : TYPE_LABEL[typeF]}</span></span>
          <span aria-hidden>▾</span>
        </button>
      </div>
      <div className="mb-2 flex items-center gap-3 px-1 text-[13px] text-stone-500">
        <span data-testid="menu-count">{total} article{total > 1 ? "s" : ""}</span>
        {(q || catF !== "all" || typeF !== "all" || filter !== "all") && (
          <button type="button" className="font-semibold text-brand" onClick={() => (setQ(""), setCatF("all"), setTypeF("all"), setFilter("all"))}>
            Tout réinitialiser
          </button>
        )}
      </div>
      <ErrorBanner error={error} />
      {data && data.items.length > 0 && groups.every((g) => g.items.length === 0) && <p data-testid="menu-empty" className="rounded-2xl border border-dashed border-stone-300 px-4 py-8 text-center text-sm text-stone-500">Aucun article ne correspond.</p>}
      {data && !data.items.length && !error && <p className="rounded-xl bg-white px-4 py-8 text-center text-sm text-stone-500 shadow-sm">Aucun article au menu pour le moment.{canEdit ? " Commencez par « + Nouvel article »." : ""}</p>}
      <div className="space-y-4">
        {groups.map(({ cat, items }) => (
          <section key={cat.id} aria-label={cat.name}>
            <div className="mb-1.5 flex items-center justify-between pl-1">
              <h2 className="text-lg font-semibold">{cat.name} <span className="text-[13px] font-medium text-stone-500">· {items.length}</span></h2>
              {canEdit && (
                <button type="button" aria-label={`Modifier la catégorie ${cat.name}`} className="h-9 rounded-lg px-2.5 text-[13px] font-semibold text-stone-600" onClick={() => setCatEdit(cat)}>
                  ✎ Modifier
                </button>
              )}
            </div>
            <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
              {items.map((i) => {
                const [bg, fg] = TILES[catIdx(i.categoryId)]!;
                const saleable = i.status === "active" || i.status === "out_of_stock";
                const on = i.status === "active";
                return (
                  <div key={i.id} data-testid="menu-row" className="flex items-center gap-2.5 border-b border-stone-100 px-3 py-2.5 last:border-0">
                    <button type="button" aria-label={`Actions pour ${i.name}`} onClick={() => setSheet(i)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                      <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-base font-bold" style={{ background: bg, color: fg, opacity: on ? 1 : 0.55 }}>
                        {initials(i.name)}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className={`truncate font-semibold ${on || !saleable ? "" : "text-stone-600"}`}>{i.name}</span>
                        <span className="truncate text-[13px] text-stone-500">
                          <strong className="font-bold text-ink">{i.variants?.length ? `dès ${fcfa(Math.min(...i.variants.map((v) => v.price)))}` : fcfa(i.price)}</strong> · {TYPE_LABEL[i.type]}
                          {i.variants?.length ? ` · ${i.variants.length} tailles` : ""}
                        </span>
                      </span>
                      <span className="sr-only">{STATUS_LABEL[i.status]}</span>
                    </button>
                    {saleable ? (
                      <button type="button" aria-label={on ? `Désactiver ${i.name}` : `Réactiver ${i.name}`} onClick={() => void setStatus(i.id, on ? "out_of_stock" : "active")} className="flex w-16 shrink-0 flex-col items-center gap-0.5 py-1">
                        <span className={`relative block h-[26px] w-[46px] rounded-full ${on ? "bg-green-600" : "bg-stone-300"}`}>
                          <span className="absolute top-[3px] block h-5 w-5 rounded-full bg-white shadow" style={{ left: on ? 23 : 3 }} />
                        </span>
                        <span className={`text-[11px] font-bold ${on ? "text-green-800" : "text-red-700"}`}>{STATUS_LABEL[i.status]}</span>
                      </button>
                    ) : (
                      <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-bold text-zinc-600">{STATUS_LABEL[i.status]}</span>
                    )}
                  </div>
                );
              })}
              {!items.length && <p className="px-4 py-3 text-sm text-stone-500">Aucun article dans cette catégorie.</p>}
            </div>
          </section>
        ))}
      </div>
      {sheet && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/45" role="dialog" aria-label={sheetItem ? `Actions pour ${sheetItem.name}` : sheet === "cats" ? "Catégories" : "Type d'article"}>
          <button type="button" aria-label="Fermer" className="min-h-20 flex-1" onClick={() => setSheet(null)} />
          <div className="mx-auto max-h-[80dvh] w-full max-w-2xl space-y-2 overflow-y-auto rounded-t-3xl bg-white px-4 pb-6 pt-3">
            <span aria-hidden className="mx-auto block h-1 w-10 rounded-full bg-stone-300" />
            {sheetItem ? (
              <>
                <div className="py-1.5">
                  <div className="text-xl font-bold">{sheetItem.name}</div>
                  <div className="text-sm text-stone-500">{fcfa(sheetItem.price)} · {TYPE_LABEL[sheetItem.type]} · {data.categories.find((c) => c.id === sheetItem.categoryId)?.name}</div>
                </div>
                {canEdit && <Btn className="!h-13 w-full !justify-start" aria-label={`Modifier ${sheetItem.name}`} onClick={() => (setSheet(null), setEditing(sheetItem))}>Modifier l’article</Btn>}
                {sheetItem.status !== "archived" && (
                  <Btn className="!h-13 w-full !justify-start" onClick={() => (setSheet(null), void setStatus(sheetItem.id, sheetItem.status === "hidden" ? "active" : "hidden"))}>
                    {sheetItem.status === "hidden" ? "Réafficher à la caisse" : "Masquer à la caisse"}
                  </Btn>
                )}
                <Btn className="!h-13 w-full !justify-start !text-red-700" onClick={() => (setSheet(null), void setStatus(sheetItem.id, sheetItem.status === "archived" ? "active" : "archived"))}>
                  {sheetItem.status === "archived" ? "Restaurer l’article" : "Archiver l’article"}
                </Btn>
                {canEdit && (
                  <Btn className="!h-13 w-full !justify-start !text-red-700" aria-label={`Supprimer ${sheetItem.name}`} onClick={() => (setSheet(null), setRemoving(sheetItem))}>
                    Supprimer l’article
                  </Btn>
                )}
              </>
            ) : sheet === "cats" ? (
              <>
                <div className="py-1.5 text-xl font-bold">Catégories</div>
                {[{ id: "all", name: "Toutes les catégories" }, ...visibleCats].map((c) => (
                  <button key={c.id} type="button" aria-pressed={catF === c.id} onClick={() => (setCatF(c.id), setSheet(null))} className={optCls(catF === c.id)}>
                    <span className="flex-1">{c.name}</span>
                    <span className="text-[13px] font-normal text-stone-500">{data.items.filter((i) => (c.id === "all" || i.categoryId === c.id) && inStatus(i, filter)).length}</span>
                  </button>
                ))}
              </>
            ) : (
              <>
                <div className="py-1.5 text-xl font-bold">Type d’article</div>
                {(["all", ...(Object.keys(TYPE_LABEL) as ItemType[])] as const).map((t) => (
                  <button key={t} type="button" aria-pressed={typeF === t} onClick={() => (setTypeF(t), setSheet(null))} className={optCls(typeF === t)}>
                    <span className="flex-1">{t === "all" ? "Tous les types" : TYPE_LABEL[t]}</span>
                    <span className="text-[13px] font-normal text-stone-500">{data.items.filter((i) => (t === "all" || i.type === t) && inStatus(i, filter)).length}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      )}
      {removing && (
        <Modal
          title={`Supprimer « ${removing.name} » ?`}
          onClose={() => setRemoving(null)}
          footer={
            <div className="flex gap-2">
              <Btn className="flex-1" onClick={() => setRemoving(null)}>
                Annuler
              </Btn>
              <Btn tone="danger" className="flex-1" onClick={() => void remove(removing)}>
                Supprimer
              </Btn>
            </div>
          }
        >
          <p className="text-sm text-stone-600">L’article disparaît du menu, de la caisse et des archives. Les tickets déjà vendus gardent son nom et son prix. Pour le retirer seulement un temps, préférez « Masquer » ou « Archiver ».</p>
        </Modal>
      )}
      {editing && <ItemEditor full={data} item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), void load())} onArchive={(id) => (setEditing(null), void setStatus(id, "archived"))} />}
      {catEdit && <CategoryEditor full={data} cat={catEdit === "new" ? null : catEdit} onClose={() => setCatEdit(null)} onSaved={() => (setCatEdit(null), void load())} />}
    </div>
  );
}

function CategoryEditor({ full, cat, onClose, onSaved }: { full: Full; cat: Category | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(cat?.name ?? "");
  const [parentId, setParentId] = useState<string>(cat?.parentId ?? "");
  const [sort, setSort] = useState(cat?.sort ?? full.categories.length + 1);
  const [archived, setArchived] = useState(cat?.archived ?? false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const id = cat?.id ?? uid(name);
    try {
      await api(`/manager/categories/${id}`, { method: "PUT", body: { ...(cat ?? {}), id, name: name.trim(), parentId: parentId || null, sort, archived } });
      onSaved();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Modal title={cat ? "Modifier la catégorie" : "Nouvelle catégorie"} onClose={onClose}>
      <ReqNote />
      <label className="mt-2 block text-sm font-medium">
        Nom<Req />
        <input className="mt-1 w-full rounded-lg border p-3" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="mt-3 block text-sm font-medium">
        Dans la catégorie
        <select className="mt-1 w-full rounded-lg border p-3" value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">— Aucune (niveau principal) —</option>
          {full.categories.filter((c) => c.id !== cat?.id).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-3 block text-sm font-medium">
        Ordre d'affichage
        <input type="number" className="mt-1 w-32 rounded-lg border p-3" value={sort} onChange={(e) => setSort(Number(e.target.value))} />
      </label>
      {cat && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archivée (cachée à la caisse)
        </label>
      )}
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={!name.trim()} onClick={() => void save()}>
        Enregistrer
      </Btn>
    </Modal>
  );
}

const Section = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <section className="rounded-xl border bg-stone-50 p-4">
    <h3 className="font-bold">{title}</h3>
    {hint && <p className="mb-2 text-xs text-stone-500">{hint}</p>}
    {children}
  </section>
);
const input = "mt-1 w-full rounded-lg border bg-white p-2";

function RecipeEditor({ lines, onChange, stock }: { lines: RecipeLine[]; onChange: (l: RecipeLine[]) => void; stock: Full["stockItems"] }) {
  const set = (i: number, patch: Partial<RecipeLine>) => onChange(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-2">
      {lines.map((l, i) => {
        const unit = stock.find((s) => s.id === l.stockItemId)?.baseUnit ?? "";
        return (
          <div key={i} className="flex flex-wrap items-center gap-2" data-testid="recipe-line">
            <ItemPicker label="Ingrédient" placeholder="Choisir un ingrédient…" wrapClassName="min-w-44 flex-1" className="w-full rounded-lg border bg-white p-2" items={stock.map((s) => ({ id: s.id, name: s.name }))} value={l.stockItemId ?? ""} onChange={(id) => set(i, { stockItemId: id })} />
            <input aria-label="Quantité par portion" type="number" min={1} className="w-24 rounded-lg border bg-white p-2" value={l.qty || ""} onChange={(e) => set(i, { qty: Math.max(0, Math.floor(Number(e.target.value))) })} />
            <span className="w-8 text-sm text-stone-500">{unit}</span>
            <label className="flex items-center gap-1 text-xs" title="Si cet ingrédient manque, l'article devient indisponible">
              <input type="checkbox" checked={l.critical === true} onChange={(e) => set(i, { critical: e.target.checked })} /> clé
            </label>
            <button aria-label="Retirer l'ingrédient" className="text-red-600" onClick={() => onChange(lines.filter((_, k) => k !== i))}>
              ✕
            </button>
          </div>
        );
      })}
      <Btn className="!px-3 !py-1.5 text-sm" onClick={() => onChange([...lines, { qty: 1 }])}>
        + Ingrédient
      </Btn>
    </div>
  );
}

/** Ajout rapide : propositions adaptées à l'article, un clic pour les ajouter. */
function QuickAdd({ label, chips, testId }: { label: string; chips: { key: string; text: string; onAdd: () => void }[]; testId: string }) {
  if (!chips.length) return null;
  return (
    <div data-testid={testId} className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-white p-2 text-sm">
      <span className="font-semibold text-stone-600">💡 {label}</span>
      {chips.map((c) => (
        <button key={c.key} type="button" onClick={c.onAdd} className="rounded-full border border-dashed border-brand px-3 py-1 font-medium text-brand hover:bg-orange-50">
          + {c.text}
        </button>
      ))}
    </div>
  );
}

function ItemEditor({ full, item, onClose, onSaved, onArchive }: { full: Full; item: CatalogItem | null; onClose: () => void; onSaved: () => void; onArchive: (id: string) => void }) {
  const isNew = item === null;
  const [name, setName] = useState(item?.name ?? "");
  const [type, setType] = useState<ItemType>(item?.type ?? "prepared");
  const [family, setFamily] = useState<CatalogItem["family"]>(item?.family ?? "food");
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? full.categories.find((c) => !c.archived)?.id ?? "");
  const [price, setPrice] = useState(String(item?.price ?? ""));
  const [status, setStatus] = useState<ItemStatus>(item?.status ?? "active");
  const [channels, setChannels] = useState<CatalogItem["channels"]>(item?.channels ?? ["counter", "phone", "delivery"]);
  const [prep, setPrep] = useState(item?.prepStation ?? "");
  const [stockItemId, setStockItemId] = useState(item?.stockItemId ?? "");
  const [variants, setVariants] = useState(item?.variants ?? []);
  const [groups, setGroups] = useState<ModifierGroup[]>(item?.modifierGroups ?? []);
  const [supps, setSupps] = useState(item?.allowedSupplements ?? []);
  /** Suppléments proposés par l'ajout rapide : créés comme articles au moment d'enregistrer. */
  const [newSupps, setNewSupps] = useState<{ id: string; name: string; price: number }[]>([]);
  const [slots, setSlots] = useState(item?.slots ?? []);
  const [blockWhenOut, setBlockWhenOut] = useState(item?.blockWhenOut ?? false);
  const [composition, setComposition] = useState((item?.composition ?? []).join(", "));
  const recipeById = useMemo(() => new Map(full.recipes.map((r) => [r.id, r])), [full.recipes]);
  const [recipes, setRecipes] = useState<Record<string, RecipeLine[]>>(() => {
    const o: Record<string, RecipeLine[]> = {};
    const add = (id?: string) => id && recipeById.get(id) && (o[id] = recipeById.get(id)!.lines);
    add(item?.recipeId);
    for (const v of item?.variants ?? []) add(v.recipeId);
    return o;
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const generatedId = useMemo(() => uid(name || "article"), []); // eslint-disable-line react-hooks/exhaustive-deps
  const id = item?.id ?? generatedId;
  const supplementItems = full.items.filter((i) => i.type === "supplement" && i.status !== "archived");
  const otherItems = full.items.filter((i) => i.id !== item?.id && i.type !== "supplement" && i.type !== "menu" && i.status !== "archived");
  const prepared = type === "prepared";
  const kind = guessKind({ name, categoryName: full.categories.find((c) => c.id === categoryId)?.name ?? "", family, type });
  const looksLikeDrink = type === "prepared" && kind === "drink";
  const baseRecipeId = item?.recipeId ?? `r-${id}`;

  const onType = (t: ItemType) => {
    setType(t);
    const f = FAMILY_FOR[t];
    if (f) setFamily(f);
    else if (family === "supplement" || family === "menu" || family === "service") setFamily(t === "resold" ? "drink" : "food");
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // une ligne d'ingrédient sans quantité : on le dit clairement au lieu d'un refus « recette invalide »
      for (const lines of Object.values(recipes)) {
        const bad = lines.find((l) => l.stockItemId && !(l.qty >= 1));
        if (bad) throw new Error(`Recette : indiquez la quantité de « ${full.stockItems.find((x) => x.id === bad.stockItemId)?.name ?? bad.stockItemId} » (au moins 1).`);
      }
      const outRecipes: Recipe[] = [];
      const finalVariants = variants.map((v) => {
        if (!prepared) return { id: v.id, name: v.name, price: v.price };
        const rid = v.recipeId ?? `r-${id}-${v.id}`;
        outRecipes.push({ id: rid, portions: recipeById.get(rid)?.portions ?? 1, lines: (recipes[rid] ?? []).filter((l) => l.stockItemId) });
        return { ...v, recipeId: rid };
      });
      const useBase = prepared && finalVariants.length === 0 && (recipes[baseRecipeId] ?? []).some((l) => l.stockItemId);
      if (useBase) outRecipes.push({ id: baseRecipeId, portions: recipeById.get(baseRecipeId)?.portions ?? 1, lines: recipes[baseRecipeId]!.filter((l) => l.stockItemId) });
      const next: CatalogItem = {
        id,
        name: name.trim(),
        type,
        family,
        categoryId,
        price: finalVariants.length ? Math.min(...finalVariants.map((v) => v.price)) : Number(price),
        channels,
        status,
        ...(prep.trim() ? { prepStation: prep.trim() } : {}),
        ...(type === "resold" && stockItemId ? { stockItemId } : {}),
        ...(useBase ? { recipeId: baseRecipeId } : {}),
        ...(finalVariants.length ? { variants: finalVariants } : {}),
        ...(groups.length ? { modifierGroups: groups } : {}),
        ...(supps.length ? { allowedSupplements: supps } : {}),
        ...(type === "menu" && slots.length ? { slots } : {}),
        ...(composition.trim() ? { composition: composition.split(",").map((c) => c.trim()).filter(Boolean) } : {}),
        ...(blockWhenOut ? { blockWhenOut } : {}),
        ...(item?.channelPrices ? { channelPrices: item.channelPrices } : {}),
        ...(item?.availability ? { availability: item.availability } : {}),
      };
      const supCat = full.categories.find((c) => c.id === "c-sup" || /suppl/i.test(c.name))?.id ?? categoryId;
      for (const n of newSupps.filter((x) => supps.some((r) => r.itemId === x.id))) {
        const sup: CatalogItem = { id: n.id, name: n.name, type: "supplement", family: "supplement", categoryId: supCat, price: n.price, channels: ["counter", "phone", "delivery"], status: "active" };
        await api(`/manager/items/${n.id}`, { method: "PUT", body: { item: sup, recipes: [] } });
      }
      await api(`/manager/items/${id}`, { method: "PUT", body: { item: next, recipes: outRecipes } });
      onSaved();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  };

  const toggleChannel = (c: CatalogItem["channels"][number]) => setChannels(channels.includes(c) ? channels.filter((x) => x !== c) : [...channels, c]);
  const hasVariants = variants.length > 0;

  return (
    <Modal title={isNew ? "Nouvel article" : `Modifier : ${item.name}`} onClose={onClose} wide>
      <div className="space-y-4">
        <Section title="Informations">
          <ReqNote />
          <div className="mt-2 grid grid-cols-1 gap-3 text-sm font-medium sm:grid-cols-2">
            <label className="sm:col-span-2">
              Nom affiché à la caisse<Req />
              <input aria-label="Nom de l'article" className={input} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              Type<Req />
              <select aria-label="Type d'article" className={input} value={type} onChange={(e) => onType(e.target.value as ItemType)}>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Catégorie<Req />
              <select aria-label="Catégorie" className={input} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                {full.categories.filter((c) => !c.archived || c.id === categoryId).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {!FAMILY_FOR[type] && (
              <label>
                Famille (pour les rapports)
                <select className={input} value={family} onChange={(e) => setFamily(e.target.value as CatalogItem["family"])}>
                  {FAMILIES.map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Prix de vente (FCFA){hasVariants ? " — défini par taille" : <Req />}
              <input aria-label="Prix" inputMode="numeric" disabled={hasVariants} className={`${input} disabled:bg-stone-100`} value={hasVariants ? "" : price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ""))} />
            </label>
            <label>
              Poste de préparation
              <input className={input} placeholder="grill, friture, boissons…" value={prep} onChange={(e) => setPrep(e.target.value)} />
            </label>
            <label>
              Statut
              <select aria-label="Statut" className={input} value={status} onChange={(e) => setStatus(e.target.value as ItemStatus)}>
                {Object.entries(STATUS_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label className="sm:col-span-2">
              Composition affichée à la caisse <span className="font-normal text-stone-500">(séparée par des virgules)</span>
              <input aria-label="Composition" className={input} placeholder="pain, steak, salade, oignon, mayonnaise" value={composition} onChange={(e) => setComposition(e.target.value)} />
            </label>
            <div className="sm:col-span-2 flex flex-wrap items-center gap-4 font-normal">
              <span className="font-medium">Vendu sur :</span>
              {CHANNELS.map(([k, v]) => (
                <label key={k} className="flex items-center gap-1">
                  <input type="checkbox" checked={channels.includes(k)} onChange={() => toggleChannel(k)} /> {v}
                </label>
              ))}
              <label className="ml-auto flex items-center gap-1" title="Empêche la vente quand le stock théorique est à zéro">
                <input type="checkbox" checked={blockWhenOut} onChange={(e) => setBlockWhenOut(e.target.checked)} /> Bloquer si rupture
              </label>
            </div>
          </div>
          {looksLikeDrink && (
            <div role="note" data-testid="smart-drink" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm">
              <span>💡 Cela ressemble à une boisson : « Produit revendu » permet de suivre le stock à l'unité et de proposer des tailles.</span>
              <Btn className="ml-auto !px-3 !py-1.5 text-sm" onClick={() => (onType("resold"), setFamily("drink"))}>
                Passer en produit revendu
              </Btn>
            </div>
          )}
        </Section>

        {type === "resold" && (
          <Section title="Stock" hint="Produit revendu tel quel (canette, bouteille…) : chaque vente retire 1 unité de cet article de stock.">
            <ItemPicker label="Article de stock" emptyLabel="— Aucun (pas de suivi de stock) —" className={input} items={full.stockItems.map((s) => ({ id: s.id, name: s.name }))} value={stockItemId} onChange={setStockItemId} />
          </Section>
        )}

        {(prepared || type === "resold" || type === "supplement") && (
          <Section title="Tailles / variantes" hint="Ex. Petite / Grande, 33 cl / 50 cl. Chaque taille a son prix (et sa recette pour un plat).">
            {variants.map((v, i) => (
              <div key={v.id} className="mb-2 rounded-lg bg-white p-3" data-testid="variant">
                <div className="flex items-center gap-2">
                  <input aria-label="Nom de la taille" className="flex-1 rounded-lg border p-2" value={v.name} onChange={(e) => setVariants(variants.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))} />
                  <input aria-label="Prix de la taille" inputMode="numeric" className="w-28 rounded-lg border p-2" value={v.price || ""} onChange={(e) => setVariants(variants.map((x, k) => (k === i ? { ...x, price: Number(e.target.value.replace(/\D/g, "")) } : x)))} />
                  <button aria-label="Retirer la taille" className="text-red-600" onClick={() => setVariants(variants.filter((_, k) => k !== i))}>
                    ✕
                  </button>
                </div>
                {prepared && (
                  <div className="mt-2 border-t pt-2">
                    <div className="mb-1 text-xs font-semibold text-stone-500">Recette de cette taille</div>
                    <RecipeEditor stock={full.stockItems} lines={recipes[v.recipeId ?? `r-${id}-${v.id}`] ?? []} onChange={(l) => setRecipes({ ...recipes, [v.recipeId ?? `r-${id}-${v.id}`]: l })} />
                  </div>
                )}
              </div>
            ))}
            <QuickAdd
              label="Ajout rapide"
              testId="quick-sizes"
              chips={SIZES[kind]
                .filter((z) => !variants.some((v) => norm(v.name) === norm(z.name)))
                .map((z) => ({ key: z.name, text: z.name, onAdd: () => setVariants([...variants, { id: `v${variants.length + 1}-${Math.random().toString(36).slice(2, 5)}`, name: z.name, price: (Number(price) || variants[0]?.price || 0) + z.delta }]) }))}
            />
            <Btn className="!px-3 !py-1.5 text-sm" onClick={() => setVariants([...variants, { id: `v${variants.length + 1}-${Math.random().toString(36).slice(2, 5)}`, name: "", price: Number(price) || 0 }])}>
              + Taille
            </Btn>
          </Section>
        )}

        {prepared && !hasVariants && (
          <Section title="Recette" hint="Ce que consomme UNE portion. Le stock baisse automatiquement à chaque vente. « Clé » : si l'ingrédient manque, l'article devient indisponible.">
            <RecipeEditor stock={full.stockItems} lines={recipes[baseRecipeId] ?? []} onChange={(l) => setRecipes({ ...recipes, [baseRecipeId]: l })} />
          </Section>
        )}

        {(prepared || type === "menu" || type === "resold") && (
          <Section title="Choix du client" hint="Ce que le client peut demander pour cet article.">
            <div className="mb-2 flex flex-wrap items-center gap-x-1 text-sm text-stone-600">
              <span className="flex-1">Ex. « À enlever » (sans oignon), « Sauces », « Cuisson ».</span>
              <Help title="Comment ça marche ?">
                Chaque groupe est une question posée au client à la caisse.
                <br />« <b>Sans…</b> » : enlever un ingrédient (« À enlever » : sans oignon, sans tomate). Gratuit.
                <br />« <b>Ajout</b> » : ajouter quelque chose, avec un prix si c'est payant (fromage + 500 F).
                <br /><b>min</b> : nombre de choix obligatoires (0 = facultatif). <b>max</b> : nombre de choix possibles au plus.
              </Help>
            </div>
            {groups.map((g, gi) => (
              <div key={g.id} className="mb-2 rounded-lg bg-white p-3" data-testid="option-group">
                <div className="grid grid-cols-[1fr_auto_auto_2rem] items-center gap-2">
                  <input aria-label="Nom du groupe d'options" className="col-span-4 min-w-0 rounded-lg border p-2 sm:col-span-1" placeholder="Nom du groupe" value={g.name} onChange={(e) => setGroups(groups.map((x, k) => (k === gi ? { ...x, name: e.target.value } : x)))} />
                  <label className="col-start-2 flex items-center gap-1 text-xs text-stone-600">
                    min <input type="number" min={0} className="w-14 rounded-lg border p-2 text-sm" value={g.min} onChange={(e) => setGroups(groups.map((x, k) => (k === gi ? { ...x, min: Number(e.target.value) } : x)))} />
                  </label>
                  <label className="flex items-center gap-1 text-xs text-stone-600">
                    max <input type="number" min={1} className="w-14 rounded-lg border p-2 text-sm" value={g.max} onChange={(e) => setGroups(groups.map((x, k) => (k === gi ? { ...x, max: Number(e.target.value) } : x)))} />
                  </label>
                  <button aria-label="Retirer le groupe" className="h-9 text-red-600" onClick={() => setGroups(groups.filter((_, k) => k !== gi))}>
                    ✕
                  </button>
                </div>
                {g.options.map((o, oi) => {
                  const setO = (patch: Partial<typeof o>) => setGroups(groups.map((x, k) => (k === gi ? { ...x, options: x.options.map((y, l) => (l === oi ? { ...y, ...patch } : y)) } : x)));
                  return (
                    <div key={o.id} className="mt-2 grid grid-cols-[6.5rem_1fr_4.5rem_1.5rem] items-center gap-2">
                      <select aria-label="Type d'option" className="min-w-0 rounded-lg border p-2" value={o.kind} onChange={(e) => setO({ kind: e.target.value as "add" | "remove" })}>
                        <option value="remove">Sans…</option>
                        <option value="add">Ajout</option>
                      </select>
                      <input aria-label="Nom de l'option" className="min-w-0 rounded-lg border p-2" placeholder="ex. oignon" value={o.name} onChange={(e) => setO({ name: e.target.value })} />
                      <input aria-label="Supplément de prix" inputMode="numeric" className="min-w-0 rounded-lg border p-2" placeholder="+ FCFA" value={o.priceDelta || ""} onChange={(e) => setO({ priceDelta: Number(e.target.value.replace(/\D/g, "")) })} />
                      <button aria-label="Retirer l'option" className="h-9 text-red-600" onClick={() => setGroups(groups.map((x, k) => (k === gi ? { ...x, options: x.options.filter((_, l) => l !== oi) } : x)))}>
                        ✕
                      </button>
                    </div>
                  );
                })}
                <Btn className="mt-2 !px-3 !py-1 text-sm" onClick={() => setGroups(groups.map((x, k) => (k === gi ? { ...x, options: [...x.options, { id: `o-${Math.random().toString(36).slice(2, 7)}`, name: "", kind: "remove", priceDelta: 0 }] } : x)))}>
                  + Option
                </Btn>
              </div>
            ))}
            <QuickAdd
              label="Ajout rapide"
              testId="quick-groups"
              chips={GROUPS[kind]
                .filter((g) => !groups.some((x) => norm(x.name) === norm(g.group.name)))
                .map((g) => ({ key: g.key, text: g.label, onAdd: () => setGroups([...groups, { ...g.group, id: `g-${Math.random().toString(36).slice(2, 7)}`, options: g.group.options.map((o) => ({ ...o, id: `o-${Math.random().toString(36).slice(2, 7)}` })) }]) }))}
            />
            <Btn className="!px-3 !py-1.5 text-sm" onClick={() => setGroups([...groups, { id: `g-${Math.random().toString(36).slice(2, 7)}`, name: "", min: 0, max: 1, options: [] }])}>
              + Groupe d'options
            </Btn>
          </Section>
        )}

        {(prepared || type === "menu") && (
          <Section title="Suppléments proposés" hint="Les suppléments sont eux-mêmes des articles (type « Supplément ») avec leur prix et leur stock. L'ajout rapide les crée pour vous.">
            {supplementItems.map((s) => {
              const rule = supps.find((r) => r.itemId === s.id);
              return (
                <div key={s.id} className="flex items-center gap-3 py-1.5">
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input type="checkbox" className="shrink-0" checked={Boolean(rule)} onChange={(e) => setSupps(e.target.checked ? [...supps, { itemId: s.id, maxQty: 3 }] : supps.filter((r) => r.itemId !== s.id))} />
                    <span className="min-w-0 leading-snug">
                      {s.name} <span className="whitespace-nowrap text-sm text-stone-500">+{fcfa(s.price)}</span>
                    </span>
                  </label>
                  {rule && (
                    <label className="flex shrink-0 items-center gap-1 text-xs text-stone-600">
                      max
                      <input type="number" min={1} className="w-16 rounded-lg border p-2 text-base" value={rule.maxQty} onChange={(e) => setSupps(supps.map((r) => (r.itemId === s.id ? { ...r, maxQty: Math.max(1, Number(e.target.value)) } : r)))} />
                    </label>
                  )}
                </div>
              );
            })}
            {newSupps
              .filter((n) => supps.some((r) => r.itemId === n.id))
              .map((n) => {
                const rule = supps.find((r) => r.itemId === n.id)!;
                return (
                  <div key={n.id} data-testid="new-supplement" className="mb-2 rounded-lg bg-white p-3">
                    <div className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 font-medium leading-snug">
                        {n.name} <span className="ml-1 inline-block rounded-full bg-emerald-100 px-2 py-0.5 align-middle text-xs font-semibold text-emerald-800">nouveau</span>
                      </span>
                      <button type="button" aria-label={`Retirer ${n.name}`} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-red-600 hover:bg-red-50" onClick={() => (setSupps(supps.filter((r) => r.itemId !== n.id)), setNewSupps(newSupps.filter((x) => x.id !== n.id)))}>
                        ✕
                      </button>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-3 text-xs text-stone-600">
                      <label className="flex items-center gap-2">
                        <span className="shrink-0">Prix (F)</span>
                        <input aria-label={`Prix de ${n.name}`} inputMode="numeric" className="w-full min-w-0 rounded-lg border p-2 text-base" value={n.price || ""} onChange={(e) => setNewSupps(newSupps.map((x) => (x.id === n.id ? { ...x, price: Number(e.target.value.replace(/\D/g, "")) } : x)))} />
                      </label>
                      <label className="flex items-center gap-2">
                        <span className="shrink-0">Max par article</span>
                        <input type="number" min={1} className="w-full min-w-0 rounded-lg border p-2 text-base" value={rule.maxQty} onChange={(e) => setSupps(supps.map((r) => (r.itemId === n.id ? { ...r, maxQty: Math.max(1, Number(e.target.value)) } : r)))} />
                      </label>
                    </div>
                  </div>
                );
              })}
            <QuickAdd
              label="Ajout rapide"
              testId="quick-supplements"
              chips={SUPPLEMENTS.filter((p) => {
                const existing = supplementItems.find((x) => norm(x.name) === norm(p.name));
                return existing ? !supps.some((r) => r.itemId === existing.id) : !newSupps.some((x) => norm(x.name) === norm(p.name) && supps.some((r) => r.itemId === x.id));
              }).map((p) => ({
                key: p.name,
                text: `${p.name} +${fcfa(p.price)}`,
                onAdd: () => {
                  const existing = supplementItems.find((x) => norm(x.name) === norm(p.name));
                  if (existing) return setSupps([...supps, { itemId: existing.id, maxQty: 3 }]);
                  const old = newSupps.find((x) => norm(x.name) === norm(p.name));
                  const nid = old?.id ?? uid(p.name);
                  if (!old) setNewSupps([...newSupps, { id: nid, name: p.name, price: p.price }]);
                  setSupps([...supps, { itemId: nid, maxQty: 3 }]);
                },
              }))}
            />
          </Section>
        )}

        {type === "menu" && (
          <Section title="Composition du menu" hint="Un choix par « emplacement » (burger, boisson…). Le prix du menu est réparti automatiquement entre les composants.">
            {slots.map((sl, si) => (
              <div key={sl.id} className="mb-2 rounded-lg bg-white p-3">
                <div className="flex items-center gap-2">
                  <input aria-label="Nom de l'emplacement" className="flex-1 rounded-lg border p-2" placeholder="ex. Boisson" value={sl.name} onChange={(e) => setSlots(slots.map((x, k) => (k === si ? { ...x, name: e.target.value } : x)))} />
                  <button aria-label="Retirer l'emplacement" className="text-red-600" onClick={() => setSlots(slots.filter((_, k) => k !== si))}>
                    ✕
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {otherItems.map((o) => {
                    const on = sl.options.some((x) => x.itemId === o.id);
                    return (
                      <button key={o.id} aria-pressed={on} onClick={() => setSlots(slots.map((x, k) => (k === si ? { ...x, options: on ? x.options.filter((y) => y.itemId !== o.id) : [...x.options, { itemId: o.id, surcharge: 0 }] } : x)))} className={`rounded-full border px-3 py-1 text-sm ${on ? "border-brand bg-orange-50 font-semibold" : "bg-white"}`}>
                        {o.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <Btn className="!px-3 !py-1.5 text-sm" onClick={() => setSlots([...slots, { id: `s-${Math.random().toString(36).slice(2, 6)}`, name: "", options: [] }])}>
              + Emplacement
            </Btn>
          </Section>
        )}

        <ErrorBanner error={error} />
        <div className="flex gap-2 border-t pt-4">
          {!isNew && item.status !== "archived" && (
            <Btn tone="danger" onClick={() => onArchive(item.id)}>
              Archiver
            </Btn>
          )}
          <Btn className="ml-auto" onClick={onClose}>
            Annuler
          </Btn>
          <Btn tone="primary" disabled={busy || !name.trim() || (!hasVariants && !price)} onClick={() => void save()}>
            {isNew ? "Créer l'article" : "Enregistrer"}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
