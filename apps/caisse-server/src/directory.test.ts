import { pbkdf2Sync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createContext } from "./context.js";
import { applyDirectory, configToPush, staffToPush, type ServerUser } from "./directory.js";
import { seedNew } from "./seed.js";
import { hashPin, verifyPin } from "./pin.js";

const hash = (pin: string) => {
  const salt = randomBytes(16);
  return `pbkdf2$${salt.toString("hex")}$${pbkdf2Sync(pin, salt, 210_000, 32, "sha256").toString("hex")}`;
};
const at = (min: number) => new Date(Date.UTC(2020, 0, 1, 12, min)).toISOString();
const user = (id: string, name: string, role: ServerUser["role"], pin: string, updatedAt: string, active = true): ServerUser => ({ id, name, role, pinHash: hash(pin), access: role === "kitchen" ? ["pwa"] : ["desktop"], active, updatedAt });
const fresh = () => {
  const ctx = createContext({ dbPath: ":memory:" });
  seedNew(ctx, { establishment: { name: "Dr. Food" }, manager: null, withMenu: false });
  return ctx;
};
const pinOf = (ctx: ReturnType<typeof fresh>, id: string) => ctx.db.get<{ pin_hash: string }>("SELECT pin_hash FROM app_user WHERE id = ?", [id])!.pin_hash;

describe("annuaire commun poste ↔ serveur (deux sens, le plus récent gagne)", () => {
  it("serveur → poste : création, modification plus récente, ignorée si plus ancienne ; PIN PBKDF2 utilisable ; la config suit sa date", () => {
    const ctx = fresh();
    const awa = user("srv-awa", "Awa", "cashier", "1111", at(1));
    const ibou = user("srv-ibou", "Ibou", "kitchen", "3333", at(1));
    const cfg = { establishment: { name: "Dr. Food", ninea: "N-1" }, receiptFooter: "Merci !", printer: { style: "brand", logoGap: 9, name: "AUTRE" } };
    expect(applyDirectory(ctx, { users: [awa, ibou], config: { settings: cfg }, configUpdatedAt: at(5) }, { force: true })).toEqual({ users: 2, configApplied: true }); // installation : le serveur fait foi
    expect(verifyPin("1111", pinOf(ctx, awa.id))).toBe(true);
    expect(verifyPin("2222", pinOf(ctx, awa.id))).toBe(false);
    expect(ctx.settings.get()).toMatchObject({ receiptFooter: "Merci !", printer: { style: "brand", logoGap: 9, name: "" } });

    // même version : rien ; réglage local plus récent : la config du serveur n'écrase pas
    expect(applyDirectory(ctx, { users: [awa, ibou], config: { settings: cfg }, configUpdatedAt: at(5) })).toEqual({ users: 0, configApplied: false });
    ctx.settings.update({ receiptFooter: "Réglé ici" }, "test");
    expect(applyDirectory(ctx, { users: [], config: { settings: cfg }, configUpdatedAt: at(5) }).configApplied).toBe(false);
    expect(ctx.settings.get().receiptFooter).toBe("Réglé ici");
    // le serveur modifie après : il reprend la main
    expect(applyDirectory(ctx, { users: [], config: { settings: cfg }, configUpdatedAt: "2099-01-01T00:00:00.000Z" }).configApplied).toBe(true);
    expect(ctx.settings.get().receiptFooter).toBe("Merci !");

    // compte modifié plus récemment en ligne : appliqué ; plus ancien : ignoré
    const awa2 = { ...awa, name: "Awa D.", pinHash: hash("5555"), updatedAt: at(9) };
    expect(applyDirectory(ctx, { users: [awa2], config: null, configUpdatedAt: null }).users).toBe(1);
    expect(verifyPin("5555", pinOf(ctx, awa.id))).toBe(true);
    expect(applyDirectory(ctx, { users: [{ ...awa, name: "Vieux nom", updatedAt: at(2) }], config: null, configUpdatedAt: null }).users).toBe(0);
    expect(ctx.db.get<{ display_name: string }>("SELECT display_name FROM app_user WHERE id = ?", [awa.id])!.display_name).toBe("Awa D.");
    // absent du serveur : jamais supprimé ni désactivé ; id invalide ignoré
    applyDirectory(ctx, { users: [{ ...awa, id: "pas valide!" }], config: null, configUpdatedAt: null });
    expect(ctx.db.get<{ active: number }>("SELECT active FROM app_user WHERE id = ?", [ibou.id])!.active).toBe(1);
    expect(ctx.db.get("SELECT 1 FROM app_user WHERE id = 'pas valide!'")).toBeUndefined();
    ctx.db.close();
  });

  it("poste → serveur : un compte créé ou modifié ici part ; ce qui vient du serveur n'est pas renvoyé", () => {
    const ctx = fresh();
    const est = ctx.db.get<{ id: string }>("SELECT id FROM establishment")!.id;
    // compte créé sur le poste (la date de modification se pose toute seule)
    ctx.db.run("INSERT INTO app_user (id, establishment_id, display_name, role, pin_hash, access, created_at) VALUES ('u-mariama', ?, 'Mariama', 'cashier', ?, '[\"desktop\"]', '2020-01-01T00:00:00.000Z')", [est, hashPin("7777")]);
    const awa = user("srv-awa", "Awa", "cashier", "1111", at(1));
    applyDirectory(ctx, { users: [awa], config: null, configUpdatedAt: null });

    // le serveur ne connaît que Awa : Mariama part, Awa (même date) ne repart pas
    let push = staffToPush(ctx, { users: [awa], config: null, configUpdatedAt: null });
    expect(push.map((u) => u.id)).toEqual(["u-mariama"]);
    expect(push[0]).toMatchObject({ name: "Mariama", role: "cashier", access: ["desktop"], active: true });
    expect(verifyPin("7777", push[0]!.pinHash)).toBe(true);
    expect(Date.parse(push[0]!.updatedAt)).toBeGreaterThan(Date.parse("2025-01-01"));

    // une fois connue du serveur à jour, plus rien à envoyer ; si elle est modifiée ici ensuite (nouveau PIN), elle repart
    const known = { ...awa, id: "u-mariama", name: "Mariama", updatedAt: push[0]!.updatedAt, pinHash: push[0]!.pinHash };
    expect(staffToPush(ctx, { users: [awa, known], config: null, configUpdatedAt: null })).toEqual([]);
    ctx.db.run("UPDATE app_user SET pin_hash = ?, updated_at = ? WHERE id = 'u-mariama'", [hashPin("8888"), known.updatedAt]); // état aligné sur le serveur
    ctx.db.run("UPDATE app_user SET active = 0 WHERE id = 'u-mariama'"); // modification locale : la date se met à jour seule
    expect(staffToPush(ctx, { users: [awa, known], config: null, configUpdatedAt: null }).map((u) => [u.id, u.active])).toEqual([["u-mariama", false]]);

    // réglages : partent seulement s'ils sont plus récents ici, sans le nom d'imprimante
    expect(configToPush(ctx, { users: [], config: null, configUpdatedAt: "2099-01-01T00:00:00.000Z" })).toBeNull();
    ctx.settings.update({ receiptFooter: "Depuis le poste", printer: { name: "MON-IMPRIMANTE" } as never }, "test");
    const cfg = configToPush(ctx, { users: [], config: null, configUpdatedAt: "2000-01-01T00:00:00.000Z" })!;
    expect(cfg.settings).toMatchObject({ receiptFooter: "Depuis le poste" });
    expect(JSON.stringify(cfg.settings)).not.toContain("MON-IMPRIMANTE");
    ctx.db.close();
  });

  it("PIN changé au poste alors que l'horloge du PC retarde sur le serveur : il part, et l'ancien ne revient pas", () => {
    const ctx = fresh();
    const ahead = new Date(Date.now() + 5 * 60_000).toISOString().replace(/\.\d+Z$/, ".000Z"); // serveur 5 min « en avance » sur ce PC
    const awa = user("srv-awa", "Awa", "cashier", "1111", ahead);
    const dir = { users: [awa], config: null, configUpdatedAt: null };
    applyDirectory(ctx, dir);
    ctx.db.run("UPDATE app_user SET pin_hash = ? WHERE id = 'srv-awa'", [hashPin("2222")]); // changement fait à la caisse
    const pushed = staffToPush(ctx, dir);
    expect(pushed.map((u) => u.id)).toEqual(["srv-awa"]);
    expect(Date.parse(pushed[0]!.updatedAt)).toBeGreaterThanOrEqual(Date.parse(ahead) + 1000);
    expect(applyDirectory(ctx, dir).users).toBe(0); // la version du serveur (plus ancienne) n'écrase pas
    expect(verifyPin("2222", pinOf(ctx, "srv-awa"))).toBe(true);
    // le serveur a enregistré le nouveau PIN (sans millisecondes) : plus rien à échanger
    const saved = { ...awa, pinHash: pushed[0]!.pinHash, updatedAt: pushed[0]!.updatedAt.replace(/\.\d+Z$/, ".000Z") };
    expect(staffToPush(ctx, { ...dir, users: [saved] })).toEqual([]);
    expect(applyDirectory(ctx, { ...dir, users: [saved] }).users).toBe(0);
    ctx.db.close();
  });

  it("suppression : faite en ligne, elle s'applique au poste (même face à une modif locale) ; faite au poste, elle part au serveur", () => {
    const ctx = fresh();
    const awa = user("srv-awa", "Awa", "cashier", "1111", at(1));
    const moussa = user("srv-moussa", "Moussa", "cashier", "2222", at(1));
    applyDirectory(ctx, { users: [awa, moussa], config: null, configUpdatedAt: null }, { force: true });
    ctx.db.run("UPDATE app_user SET display_name = 'Awa D.' WHERE id = 'srv-awa'"); // modif locale plus récente
    expect(applyDirectory(ctx, { users: [{ ...awa, active: false, deleted: true, updatedAt: at(2) }, moussa], config: null, configUpdatedAt: null }).users).toBe(1);
    expect(ctx.db.get("SELECT active, deleted, access FROM app_user WHERE id = 'srv-awa'")).toEqual({ active: 0, deleted: 1, access: "[]" });
    // supprimé au poste : part avec deleted
    ctx.db.run("UPDATE app_user SET active = 0, access = '[]', deleted = 1 WHERE id = 'srv-moussa'");
    const out = staffToPush(ctx, { users: [{ ...awa, active: false, deleted: true, updatedAt: at(2) }, moussa], config: null, configUpdatedAt: null });
    expect(out.find((u) => u.id === "srv-moussa")).toMatchObject({ deleted: true, active: false });
    // un serveur plus récent ne le fait pas revivre
    expect(applyDirectory(ctx, { users: [{ ...moussa, updatedAt: "2099-01-01T00:00:00.000Z" }], config: null, configUpdatedAt: null }).users).toBe(0);
    expect(ctx.db.get<{ deleted: number }>("SELECT deleted FROM app_user WHERE id = 'srv-moussa'")!.deleted).toBe(1);
  });
});
