import { describe, expect, it } from "vitest";
import { computeLots, expiredByItem, type StockEvent } from "./stock.js";

let n = 0;
const ev = (kind: StockEvent["kind"], qty: number, extra: Partial<StockEvent> = {}): StockEvent => ({ id: `e${++n}`, kind, itemId: "pain", locationId: "main", qty, hlc: String(n).padStart(6, "0"), at: "2030-01-01T00:00:00.000Z", actorId: "u", ...(kind === "receipt" ? { value: 1000 } : {}), ...extra });

describe("lots et DLC : on ne touche jamais au périmé", () => {
  const events = [ev("receipt", 100, { lot: "A", dlc: "2030-01-05" }), ev("receipt", 100, { lot: "B", dlc: "2030-01-20" }), ev("receipt", 50)];

  it("repère les lots périmés, proches et valables", () => {
    const lots = computeLots(events, "2030-01-10");
    const a = lots.find((l) => l.lot === "A")!;
    expect(a).toMatchObject({ expired: true, remaining: 100, daysLeft: -5 });
    expect(lots.find((l) => l.lot === "B")).toMatchObject({ expired: false, daysLeft: 10 });
    expect(expiredByItem(lots).get("pain")).toBe(100);
    expect(expiredByItem(computeLots(events, "2030-01-05")).size).toBe(0); // le jour de la DLC, c'est encore bon
  });

  it("les ventes et sorties consomment les lots valides, pas le périmé", () => {
    const lots = computeLots([...events, ev("sale", -120)], "2030-01-10");
    expect(lots.find((l) => l.lot === "A")!.remaining).toBe(100); // intact : périmé
    expect(lots.find((l) => l.lot === "B")).toBeUndefined(); // lot valide épuisé d'abord (100)
    expect(lots.find((l) => l.lot === null)!.remaining).toBe(30); // puis le stock sans date (20 pris)
  });

  it("la perte « périmé » vide le lot périmé, sans entamer le bon stock", () => {
    const lots = computeLots([...events, ev("waste", -100, { reason: "expired", lot: "A", dlc: "2030-01-05" })], "2030-01-10");
    expect(expiredByItem(lots).size).toBe(0);
    expect(lots.find((l) => l.lot === "B")!.remaining).toBe(100);
  });
});
