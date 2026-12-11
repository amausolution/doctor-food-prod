import { useMemo, useState } from "react";
import type { CartLine, CartMenuChoice, CartModifier, CatalogItem, ModifierGroup } from "@fastfood/core";
import { Btn, Modal, fcfa } from "../ui";

export interface Chosen {
  line: CartLine;
  label: string;
}

/** Les articles simples s'ajoutent d'un toucher ; les autres demandent des choix (taille, options, suppléments, menu). */
export const needsDialog = (it: CatalogItem) => Boolean(it.variants?.length || it.modifierGroups?.length || it.allowedSupplements?.length || it.slots?.length);

/** « Sans salade » / « Avec moutarde » : le libellé suit le groupe (Sans… / Avec…) ou le type d'option. */
const optionLabel = (group: string, kind: "add" | "remove", name: string) => (kind === "remove" ? `Sans ${name}` : group.startsWith("Avec") ? `Avec ${name}` : name);

/**
 * Composition à cocher. « Sans… » : tout est coché d'office, on décoche ce que le client ne veut pas.
 * « Avec… » (piment, sauces) : rien n'est coché d'office, on coche ce que le client demande.
 * Ce que la cuisine voit : « Sans X » et « Avec Y ».
 */
function Checklist({ group, picked, onToggle, title, hint, testId }: { group: ModifierGroup; picked: string[]; onToggle: (optionId: string) => void; title: string; hint: string; testId: string }) {
  return (
    <fieldset data-testid={testId}>
      <legend className="mb-1 font-semibold">{title}</legend>
      <p className="mb-2 text-sm text-stone-500">{hint}</p>
      <div className="flex flex-wrap gap-2">
        {group.options.map((o) => {
          const chosen = picked.includes(o.id);
          const checked = o.kind === "remove" ? !chosen : chosen;
          return (
            <label key={o.id} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border-2 px-3 py-2 ${checked ? "border-brand bg-brand-soft font-semibold" : "border-stone-200 bg-white text-stone-500 line-through decoration-stone-400"}`}>
              <input type="checkbox" className="h-5 w-5 accent-[#d7261e]" checked={checked} onChange={() => onToggle(o.id)} aria-label={`${o.name}${o.kind === "remove" ? " (compris)" : ""}`} />
              <span className={checked ? "" : "no-underline"}>{o.name}</span>
              {o.priceDelta > 0 && <span className="text-sm font-normal text-stone-500">+{fcfa(o.priceDelta)}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const isChecklist = (g: ModifierGroup) => g.options.length > 0 && g.options.every((o) => o.kind === "remove" || o.kind === "add") && g.min === 0;

export function ItemDialog({ item, items, initial, onCancel, onAdd }: { item: CatalogItem; items: CatalogItem[]; initial?: CartLine; onCancel: () => void; onAdd: (c: Chosen) => void }) {
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const [variantId, setVariantId] = useState<string | undefined>(initial?.variantId ?? item.variants?.[0]?.id);
  const [picked, setPicked] = useState<Record<string, string[]>>(() => {
    const r: Record<string, string[]> = {};
    for (const m of initial?.modifiers ?? []) (r[m.groupId] ??= []).push(m.optionId);
    return r;
  }); // groupId → optionIds
  const [supp, setSupp] = useState<Record<string, number>>(() => Object.fromEntries((initial?.supplements ?? []).map((x) => [x.itemId, x.qty])));
  type SlotChoice = { itemId: string; variantId?: string; mods: Record<string, string[]> };
  const [slots, setSlots] = useState<Record<string, SlotChoice>>(() =>
    Object.fromEntries(
      (item.slots ?? []).map((s) => {
        const ch = initial?.menuChoices?.find((c) => c.slotId === s.id);
        if (!ch) return [s.id, { itemId: s.options[0]?.itemId ?? "", mods: {} }];
        const mods: Record<string, string[]> = {};
        for (const m of ch.modifiers ?? []) (mods[m.groupId] ??= []).push(m.optionId);
        return [s.id, { itemId: ch.itemId, ...(ch.variantId ? { variantId: ch.variantId } : {}), mods }];
      }),
    ),
  );
  const [qty, setQty] = useState(initial?.qty ?? 1);

  const groupError = (item.modifierGroups ?? []).find((g) => (picked[g.id]?.length ?? 0) < g.min);

  const toggle = (gid: string, oid: string, max: number) => {
    const cur = picked[gid] ?? [];
    if (cur.includes(oid)) return setPicked({ ...picked, [gid]: cur.filter((x) => x !== oid) });
    const next = max === 1 ? [oid] : [...cur, oid];
    if (next.length <= max) setPicked({ ...picked, [gid]: next });
  };

  const toggleSlotMod = (slotId: string, gid: string, oid: string, max: number) => {
    const cur = slots[slotId]!;
    const list = cur.mods[gid] ?? [];
    const next = list.includes(oid) ? list.filter((x) => x !== oid) : max === 1 ? [oid] : [...list, oid];
    if (next.length > max) return;
    setSlots({ ...slots, [slotId]: { ...cur, mods: { ...cur.mods, [gid]: next } } });
  };

  const add = () => {
    const modifiers: CartModifier[] = Object.entries(picked).flatMap(([groupId, ids]) => ids.map((optionId) => ({ groupId, optionId })));
    const supplements = Object.entries(supp)
      .filter(([, q]) => q > 0)
      .map(([itemId, q]) => ({ itemId, qty: q }));
    const menuChoices: CartMenuChoice[] = (item.slots ?? []).map((s) => {
      const c = slots[s.id]!;
      const mods: CartModifier[] = Object.entries(c.mods).flatMap(([groupId, ids]) => ids.map((optionId) => ({ groupId, optionId })));
      return { slotId: s.id, itemId: c.itemId, ...(c.variantId ? { variantId: c.variantId } : {}), ...(mods.length ? { modifiers: mods } : {}) };
    });
    const line: CartLine = {
      itemId: item.id,
      qty,
      ...(variantId ? { variantId } : {}),
      ...(modifiers.length ? { modifiers } : {}),
      ...(supplements.length ? { supplements } : {}),
      ...(menuChoices.length ? { menuChoices } : {}),
    };
    const vname = item.variants?.find((v) => v.id === variantId)?.name;
    onAdd({ line, label: vname ? `${item.name} (${vname})` : item.name });
  };

  return (
    <Modal title={item.name} onClose={onCancel} wide>
      <div className="space-y-5">
        {item.composition?.length ? (
          <p className="rounded-xl bg-ground px-4 py-3 text-sm" data-testid="composition">
            <span className="font-semibold">Composition : </span>
            {item.composition.join(", ")}.
          </p>
        ) : null}
        {item.variants && item.variants.length > 0 && (
          <fieldset>
            <legend className="mb-2 font-semibold">Taille</legend>
            <div className="flex flex-wrap gap-2">
              {item.variants.map((v) => (
                <button key={v.id} onClick={() => setVariantId(v.id)} aria-pressed={variantId === v.id} className={`rounded-xl border-2 px-4 py-3 font-semibold ${variantId === v.id ? "border-brand bg-orange-50" : "border-stone-200"}`}>
                  {v.name}
                  <div className="text-sm font-normal text-stone-500">{fcfa(v.price)}</div>
                </button>
              ))}
            </div>
          </fieldset>
        )}

        {(item.slots ?? []).map((s) => {
          const chosen = byId.get(slots[s.id]?.itemId ?? "");
          return (
            <fieldset key={s.id}>
              <legend className="mb-2 font-semibold">{s.name}</legend>
              <div className="flex flex-wrap gap-2">
                {s.options.map((o) => {
                  const it = byId.get(o.itemId);
                  const on = slots[s.id]?.itemId === o.itemId;
                  return (
                    <button key={o.itemId} onClick={() => setSlots({ ...slots, [s.id]: { itemId: o.itemId, mods: {}, ...(it?.variants?.[0] ? { variantId: it.variants[0].id } : {}) } })} aria-pressed={on} className={`rounded-xl border-2 px-4 py-3 font-semibold ${on ? "border-brand bg-brand-soft" : "border-stone-200"}`}>
                      {it?.name ?? o.itemId}
                      {o.surcharge > 0 && <div className="text-sm font-normal text-stone-500">+ {fcfa(o.surcharge)}</div>}
                    </button>
                  );
                })}
              </div>
              {chosen?.composition?.length ? <p className="mt-2 text-xs text-muted">{chosen.name} : {chosen.composition.join(", ")}.</p> : null}
              {chosen?.modifierGroups?.map((g) => (
                <div key={g.id} className="mt-2 rounded-xl bg-ground p-3" data-testid="slot-options">
                  <div className="mb-1.5 text-sm font-semibold">
                    {chosen.name} — {g.name}
                  </div>
                  {isChecklist(g) ? (
                    <div className="flex flex-wrap gap-1.5">
                      {g.options.map((o) => {
                        const sel = slots[s.id]?.mods[g.id]?.includes(o.id) ?? false;
                        const checked = o.kind === "remove" ? !sel : sel;
                        return (
                          <label key={o.id} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${checked ? "border-brand bg-brand-soft font-semibold" : "border-stone-300 bg-white text-stone-500 line-through"}`}>
                            <input type="checkbox" className="h-4 w-4 accent-[#d7261e]" checked={checked} onChange={() => toggleSlotMod(s.id, g.id, o.id, g.max)} aria-label={`${chosen.name} : ${o.name}${o.kind === "remove" ? " (compris)" : ""}`} />
                            {o.name}
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {g.options.map((o) => {
                        const on = slots[s.id]?.mods[g.id]?.includes(o.id) ?? false;
                        return (
                          <button key={o.id} onClick={() => toggleSlotMod(s.id, g.id, o.id, g.max)} aria-pressed={on} className={`rounded-full border px-3 py-1.5 text-sm ${on ? "border-brand bg-brand-soft font-semibold" : "border-stone-300 bg-white"}`}>
                            {optionLabel(g.name, o.kind, o.name)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </fieldset>
          );
        })}

        {(item.modifierGroups ?? []).map((g) =>
          isChecklist(g) ? (
            <Checklist
              key={g.id}
              group={g}
              picked={picked[g.id] ?? []}
              onToggle={(oid) => toggle(g.id, oid, g.max)}
              testId={g.options[0]?.kind === "remove" ? "checklist-sans" : "checklist-avec"}
              title={g.options[0]?.kind === "remove" ? "Composition — décochez ce que le client ne veut pas" : "Ajouter — cochez ce que le client demande"}
              hint={g.options[0]?.kind === "remove" ? "Tout est compris. Un ingrédient décoché est noté « Sans … » pour la cuisine." : "Rien n'est mis d'office. Un élément coché est noté « Avec … » pour la cuisine."}
            />
          ) : (
            <fieldset key={g.id}>
              <legend className="mb-2 font-semibold">
                {g.name}
                <span className="ml-2 text-sm font-normal text-stone-500">{g.min > 0 ? "obligatoire" : "facultatif"}{g.max > 1 ? ` · jusqu'à ${g.max}` : ""}</span>
              </legend>
              <div className="flex flex-wrap gap-2">
                {g.options.map((o) => {
                  const on = picked[g.id]?.includes(o.id) ?? false;
                  return (
                    <button key={o.id} onClick={() => toggle(g.id, o.id, g.max)} aria-pressed={on} className={`rounded-xl border-2 px-4 py-2 ${on ? "border-brand bg-orange-50" : "border-stone-200"}`}>
                      {optionLabel(g.name, o.kind, o.name)}
                      {o.priceDelta > 0 && <span className="ml-1 text-sm text-stone-500">+{fcfa(o.priceDelta)}</span>}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ),
        )}

        {(item.allowedSupplements ?? []).length > 0 && (
          <fieldset>
            <legend className="mb-2 font-semibold">Suppléments</legend>
            <div className="space-y-2">
              {item.allowedSupplements!.map((r) => {
                const s = byId.get(r.itemId);
                if (!s) return null;
                const q = supp[r.itemId] ?? 0;
                return (
                  <div key={r.itemId} className="flex items-center justify-between rounded-xl bg-stone-50 px-3 py-2">
                    <span>
                      {s.name} <span className="text-sm text-stone-500">+{fcfa(r.priceByVariant?.[variantId ?? ""] ?? s.price)}</span>
                    </span>
                    <span className="flex items-center gap-3">
                      <button aria-label={`Moins de ${s.name}`} className="h-9 w-9 rounded-full bg-stone-200 text-xl font-bold" onClick={() => setSupp({ ...supp, [r.itemId]: Math.max(0, q - 1) })}>
                        −
                      </button>
                      <span className="w-5 text-center font-bold">{q}</span>
                      <button aria-label={`Plus de ${s.name}`} className="h-9 w-9 rounded-full bg-stone-200 text-xl font-bold" onClick={() => setSupp({ ...supp, [r.itemId]: Math.min(r.maxQty, q + 1) })}>
                        +
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}

        <div className="flex items-center justify-between border-t pt-4">
          <span className="flex items-center gap-3">
            <button aria-label="Moins" className="h-10 w-10 rounded-full bg-stone-200 text-xl font-bold" onClick={() => setQty(Math.max(1, qty - 1))}>
              −
            </button>
            <span className="w-6 text-center text-xl font-bold">{qty}</span>
            <button aria-label="Plus" className="h-10 w-10 rounded-full bg-stone-200 text-xl font-bold" onClick={() => setQty(qty + 1)}>
              +
            </button>
          </span>
          <Btn tone="primary" disabled={Boolean(groupError)} onClick={add}>
            {groupError ? `Choisir : ${groupError.name}` : initial ? "Enregistrer les modifications" : "Ajouter à la commande"}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
