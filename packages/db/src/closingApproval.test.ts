import { describe, expect, it } from "vitest";
import { renderZ, type Approver } from "@fastfood/core";
import { makeWorld } from "./testing/kit.js";

const mgr: Approver = { userId: "u-mgr", role: "manager" };
const cashier: Approver = { userId: "dev1-cashier", role: "cashier" };
const message = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("fermeture en deux temps : le caissier ferme, un manager valide", () => {
  it("après la fermeture : comptage figé, aucun Z ; la validation crée le Z définitif et garde sa trace", () => {
    const w = makeWorld();
    const s = w.openSession();
    w.cash.closeSession(s, { countedCash: 19800, varianceReason: "monnaie rendue en trop" }, "dev1-cashier");

    // fermée mais pas validée : pas de Z, listée à valider, plus aucune écriture
    expect(w.db.get("SELECT id FROM z_report")).toBeUndefined();
    const pending = w.cash.pendingClosures();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ sessionId: s, operator: "dev1-cashier", expectedCash: 20000, countedCash: 19800, variance: -200, varianceReason: "monnaie rendue en trop" });
    expect(message(() => w.cash.addMovement(s, { kind: "out", amount: 100, reason: "x", by: mgr }))).toMatch(/SESSION_NOT_OPEN/);
    // le comptage d'une fermeture à valider ne peut plus être retouché, même directement en base
    expect(message(() => w.db.run("UPDATE cash_session SET counted_cash = 20000 WHERE id = ?", [s]))).toMatch(/SESSION_CLOSED_IMMUTABLE/);

    // le caissier ne se valide pas
    expect(message(() => w.cash.validateClosure(s, cashier))).toMatch(/APPROVAL_REQUIRED/);
    expect(w.cash.pendingClosures()).toHaveLength(1);

    const v = w.cash.validateClosure(s, mgr);
    expect(v).toMatchObject({ zNumber: 1, alreadyValidated: false });
    expect(v.z).toMatchObject({ approvedBy: "u-mgr", variance: -200, countedCash: 19800 });
    expect(w.cash.pendingClosures()).toHaveLength(0);
    expect(w.db.get<{ closing_approved_by: string; closing_validated_at: string }>("SELECT closing_approved_by, closing_validated_at FROM cash_session WHERE id = ?", [s])).toMatchObject({ closing_approved_by: "u-mgr" });
    const zd = w.reports.zData(1, "Test")!;
    expect(renderZ(zd, 32).join("\n")).toMatch(/Fermeture validée par\s+u-mgr/);

    // la validation ne se rejoue pas : même Z, pas de second numéro (poste caisse et PWA en même temps)
    expect(w.cash.validateClosure(s, { userId: "autre", role: "manager" })).toMatchObject({ zNumber: 1, alreadyValidated: true });
    expect(w.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM z_report")!.n).toBe(1);
    // une fois validée, plus rien ne change
    expect(message(() => w.db.run("UPDATE cash_session SET closing_approved_by = 'x' WHERE id = ?", [s]))).toMatch(/SESSION_CLOSED_IMMUTABLE/);
  });

  it("une fermeture à valider n'empêche pas d'ouvrir la caisse le lendemain ; les Z sont numérotés dans l'ordre de validation", () => {
    const w = makeWorld();
    const a = w.openSession();
    w.cash.closeSession(a, { countedCash: 20000 }, "dev1-cashier");
    const b = w.openSession("dev1-cashier2", "dev1-drawer-2"); // nouvelle session pendant que la précédente attend
    w.cash.closeSession(b, { countedCash: 20000 }, "dev1-cashier2");
    expect(w.cash.pendingClosures().map((p) => p.sessionId)).toEqual([a, b]);
    expect(w.cash.validateClosure(b, mgr).zNumber).toBe(1); // validée en premier : Z n° 1
    expect(w.cash.validateClosure(a, mgr).zNumber).toBe(2);
  });

  it("un manager qui ferme sa propre caisse ferme et valide d'un coup", () => {
    const w = makeWorld();
    const s = w.openSession();
    const { z, zNumber } = w.cash.closeAndValidate(s, { countedCash: 20000, approvedBy: mgr }, "u-mgr");
    expect(zNumber).toBe(1);
    expect(z.approvedBy).toBe("u-mgr");
    expect(w.cash.pendingClosures()).toHaveLength(0);
  });

  it("la reconstruction depuis le journal retrouve l'état « fermée, à valider » puis « validée »", () => {
    const w = makeWorld();
    const s = w.openSession();
    w.cash.closeSession(s, { countedCash: 20000 }, "dev1-cashier");
    expect(w.cash.loadState(s)).toMatchObject({ status: "closed" });
    expect(w.cash.loadState(s)!.closedApprovedBy).toBeUndefined();
    w.cash.validateClosure(s, mgr);
    expect(w.cash.loadState(s)).toMatchObject({ status: "closed", closedApprovedBy: "u-mgr" });
  });
});
