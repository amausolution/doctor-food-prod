import { beforeEach, describe, expect, it } from "vitest";
import { makeWorld, type World } from "./testing/kit.js";

let w: World;
beforeEach(() => {
  w = makeWorld();
});

describe("comptes fournisseurs", () => {
  it("acompte, achats à crédit, paiement : le solde et l'imputation suivent", () => {
    const sup = w.stock.saveSupplier({ name: "Grossiste", phone: null, paymentTerms: "credit", leadDays: 1 }, "u-mgr");
    const buy = (cost: number, paymentMethod: "credit" | "cash", paidAmount?: number) => w.stock.receive({ actorId: "u-mgr", supplierId: sup, paymentMethod, ...(paidAmount !== undefined ? { paidAmount } : {}), lines: [{ itemId: "bread", qty: 10, totalCost: cost }] });

    w.stock.addSupplierPayment({ supplierId: sup, kind: "advance", amount: 5000, method: "wave", actorId: "u-mgr" });
    expect(w.stock.supplierLedger(sup)!.balance).toBe(-5000);

    buy(8000, "credit");
    buy(4000, "credit");
    buy(3000, "cash"); // payé comptant : ne change pas le solde
    buy(2000, "cash", 500); // payé en partie : 1 500 restent dus
    let l = w.stock.supplierLedger(sup)!;
    expect(l.balance).toBe(-5000 + 8000 + 4000 + 1500);
    expect(l.entries.filter((e) => e.type === "purchase").map((e) => e.status)).toEqual(["partial", "unpaid", "paid", "unpaid"]);
    expect(l.entries.find((e) => e.type === "purchase" && e.amount === 8000)!.remaining).toBe(3000);

    w.stock.addSupplierPayment({ supplierId: sup, kind: "payment", amount: 8500, method: "cash", reference: "REC-1", actorId: "u-mgr" });
    l = w.stock.supplierLedger(sup)!;
    expect(l.balance).toBe(0);
    expect(l.entries.filter((e) => e.type === "purchase").every((e) => e.status === "paid")).toBe(true);

    // trop-perçu : reste une avance
    w.stock.addSupplierPayment({ supplierId: sup, kind: "payment", amount: 700, method: "orange_money", actorId: "u-mgr" });
    expect(w.stock.supplierLedger(sup)!.balance).toBe(-700);
    expect(w.stock.supplierAccounts().find((a) => a.id === sup)).toMatchObject({ balance: -700, purchased: 17000, paid: 14200 });
  });

  it("refuse un fournisseur inconnu, un montant invalide ou un mode inconnu", () => {
    const sup = w.stock.saveSupplier({ name: "X", phone: null, paymentTerms: "cash", leadDays: 1 }, "u-mgr");
    const pay = (o: Partial<Parameters<World["stock"]["addSupplierPayment"]>[0]>) => () => w.stock.addSupplierPayment({ supplierId: sup, kind: "payment", amount: 100, method: "wave", actorId: "u-mgr", ...o });
    expect(pay({ supplierId: "nope" })).toThrow(/inconnu/);
    expect(pay({ amount: 0 })).toThrow(/Montant/);
    expect(pay({ amount: 1.5 })).toThrow(/Montant/);
    expect(pay({ method: "troc" as never })).toThrow(/Mode/);
    expect(w.stock.supplierLedger("nope")).toBeUndefined();
  });

  it("supprime un fournisseur soldé : effacé sans historique, masqué avec (relevé gardé)", () => {
    const vide = w.stock.saveSupplier({ name: "Vide", phone: null, paymentTerms: "cash", leadDays: 1 }, "u-mgr");
    expect(w.stock.removeSupplier(vide, "u-mgr")).toBe("deleted");
    expect(w.stock.supplierLedger(vide)).toBeUndefined();

    const sup = w.stock.saveSupplier({ name: "Grossiste", phone: null, paymentTerms: "credit", leadDays: 1 }, "u-mgr");
    w.stock.receive({ actorId: "u-mgr", supplierId: sup, paymentMethod: "credit", lines: [{ itemId: "bread", qty: 10, totalCost: 3000 }] });
    expect(() => w.stock.removeSupplier(sup, "u-mgr")).toThrow(/à payer/);
    w.stock.addSupplierPayment({ supplierId: sup, kind: "payment", amount: 4000, method: "cash", actorId: "u-mgr" });
    expect(() => w.stock.removeSupplier(sup, "u-mgr")).toThrow(/avance/);
    w.stock.receive({ actorId: "u-mgr", supplierId: sup, paymentMethod: "credit", lines: [{ itemId: "bread", qty: 3, totalCost: 1000 }] });
    expect(w.stock.removeSupplier(sup, "u-mgr")).toBe("archived");
    expect(w.stock.listSuppliers().some((x) => x.id === sup)).toBe(false);
    expect(w.stock.supplierLedger(sup)!.entries).toHaveLength(3);
    expect(() => w.stock.removeSupplier("nope", "u-mgr")).toThrow(/inconnu/);
  });
});
