import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Btn, ErrorBanner, Help, Modal, Switch, errMsg } from "../ui";
import { remoteConfig } from "../remote";
import { useApp } from "../App";

interface User {
  id: string;
  name: string;
  role: string;
  active: boolean;
  access: string[];
}

const ROLES: [string, string][] = [
  ["cashier", "Caissier(ère)"],
  ["kitchen", "Cuisine (ancien)"],
  ["manager", "Manager"],
  ["accountant", "Comptable"],
  ["admin", "Administrateur"],
];
const roleLabel = (r: string) => ROLES.find(([k]) => k === r)?.[1] ?? r;
const ROLE_AVATAR: Record<string, [string, string]> = { admin: ["#2F2B2A", "#FFFFFF"], manager: ["#2F2B2A", "#FFFFFF"], cashier: ["#FDECEA", "#A81C15"], kitchen: ["#FFEDD5", "#9A3412"], accountant: ["#DBEAFE", "#1E40AF"] };
const initialsOf = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0)).join("").toUpperCase();
const DEFAULT_ACCESS: Record<string, string[]> = { cashier: ["desktop"], kitchen: ["pwa"], accountant: ["pwa"], manager: ["desktop", "pwa"], admin: ["desktop", "pwa"] };

export function TeamPage() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<User | "new" | "mine" | null>(null);
  const [asking, setAsking] = useState<User | null>(null);
  const [removing, setRemoving] = useState<User | null>(null);
  const [pinFor, setPinFor] = useState<User | null>(null);
  const [sheet, setSheet] = useState<User | null>(null);
  const [onlyActive, setOnlyActive] = useState(true);
  const { state } = useApp();

  const load = useCallback(async () => {
    try {
      setUsers((await api<{ users: User[] }>("/manager/users")).users);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const setActive = async (u: User, active: boolean) => {
    try {
      await api(`/manager/users/${u.id}`, { method: "PUT", body: { name: u.name, role: u.role, access: u.access, active } });
      setAsking(null);
      await load();
    } catch (e) {
      setAsking(null);
      setError(errMsg(e));
    }
  };
  const remove = async (u: User) => {
    try {
      await api(`/manager/users/${u.id}/remove`, { method: "POST" });
      setRemoving(null);
      await load();
    } catch (e) {
      setRemoving(null);
      setError(errMsg(e));
    }
  };
  if (!users) return <ErrorBanner error={error} />;
  const shown = (onlyActive ? users.filter((u) => u.active) : users).slice().sort((a, b) => Number(b.active) - Number(a.active));
  const hidden = users.length - users.filter((u) => u.active).length;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-2">
        <div className="mr-auto"><h1 className="text-3xl font-bold leading-none">Équipe</h1><div className="mt-1 text-[13px] text-stone-500">{users.length} compte{users.length > 1 ? "s" : ""} · {users.filter((u) => u.active).length} actif{users.filter((u) => u.active).length > 1 ? "s" : ""}</div></div>
        <Help title="Comment ça marche ?">Chaque compte n'entre que dans les applications cochées : le <b>poste caisse</b> (Windows) et/ou la <b>PWA</b> (gestion). Un compte sans accès ne peut se connecter nulle part. Les comptes sont synchronisés avec le serveur dans les deux sens (le plus récent gagne) : un compte créé ici apparaît dans la PWA en ligne, et inversement.</Help>
        <Btn tone="primary" className="ml-auto" onClick={() => setEditing("new")}>
          + Compte
        </Btn>
      </div>
      <ErrorBanner error={error} />
      {state?.user?.role === "admin" && !users.some((u) => u.role === "admin" && u.active && u.access.includes("desktop")) && (
        <div data-testid="admin-caisse-hint" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-sky-50 p-3 text-sm text-sky-950">
          <span className="min-w-0 flex-1">Vous n'avez pas encore d'accès à la caisse : sans code PIN, vous n'apparaissez pas sur l'écran de connexion du poste.</span>
          <Btn tone="primary" onClick={() => setEditing("mine")}>
            Créer mon accès à la caisse
          </Btn>
        </div>
      )}
      {hidden > 0 && (
        <button type="button" className="mb-3 min-h-11 text-sm font-semibold text-stone-600 underline" onClick={() => setOnlyActive(!onlyActive)}>
          {onlyActive ? `Afficher aussi les ${hidden} compte(s) désactivé(s)` : "Masquer les comptes désactivés"}
        </button>
      )}
      <div className="mb-2 px-1">
        <h2 className="text-lg font-semibold">Caisse et appareils</h2>
        <p className="text-[13px] leading-snug text-stone-500">Connexion avec un code PIN sur le poste caisse ou l'appli mobile.</p>
      </div>
      <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
        {shown.map((u) => {
          const av = ROLE_AVATAR[u.role] ?? ROLE_AVATAR.cashier!;
          const access = u.access.length ? u.access.map((a) => (a === "desktop" ? "Poste caisse" : "Appli mobile")).join(" + ") : "Aucun accès";
          return (
            <div key={u.id} data-testid="team-row" className="flex items-center gap-2.5 border-b border-stone-100 py-3 pl-3.5 pr-3 last:border-0">
              <button type="button" aria-label={`Actions pour ${u.name}`} onClick={() => setSheet(u)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-base font-bold" style={{ background: av[0], color: av[1], opacity: u.active ? 1 : 0.5 }}>
                  {initialsOf(u.name)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={`truncate font-semibold ${u.active ? "" : "text-stone-500"}`}>{u.name}</span>
                  <span className="truncate text-[13px] text-stone-500">{roleLabel(u.role)} · {access}</span>
                  {!u.active && <span className="text-xs font-semibold text-red-700">Désactivé · ne peut plus se connecter</span>}
                </span>
              </button>
              {u.role === "admin" ? (
                <span data-testid="admin-protected" className="flex w-16 shrink-0 flex-col items-center gap-0.5 text-xs font-bold text-green-800" title="Le compte Administrateur ne peut pas être désactivé">
                  <span aria-hidden>🛡</span>Protégé
                </span>
              ) : (
                <button type="button" aria-label={`${u.active ? "Désactiver" : "Activer"} ${u.name}`} onClick={() => (u.active ? setAsking(u) : void setActive(u, true))} className="flex w-16 shrink-0 flex-col items-center gap-0.5 py-1">
                  <span className={`relative block h-[26px] w-[46px] rounded-full ${u.active ? "bg-green-600" : "bg-stone-300"}`}>
                    <span className="absolute top-[3px] block h-5 w-5 rounded-full bg-white shadow" style={{ left: u.active ? 23 : 3 }} />
                  </span>
                  <span className={`text-[11px] font-bold ${u.active ? "text-green-800" : "text-red-700"}`}>{u.active ? "Actif" : "Désactivé"}</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {sheet && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/45" role="dialog" aria-label={`Actions pour ${sheet.name}`}>
          <button type="button" aria-label="Fermer" className="flex-1" onClick={() => setSheet(null)} />
          <div className="mx-auto w-full max-w-2xl space-y-2 rounded-t-3xl bg-white px-4 pb-6 pt-3">
            <span aria-hidden className="mx-auto block h-1 w-10 rounded-full bg-stone-300" />
            <div className="py-1.5">
              <div className="text-xl font-bold">{sheet.name}</div>
              <div className="text-sm text-stone-500">{roleLabel(sheet.role)}</div>
            </div>
            <Btn className="!h-13 w-full !justify-start" aria-label={`Modifier ${sheet.name}`} onClick={() => (setEditing(sheet), setSheet(null))}>Modifier le compte</Btn>
            {(sheet.role === "cashier" || sheet.role === "kitchen") && (
              <Btn className="!h-13 w-full !justify-start" aria-label={`Réinitialiser le PIN de ${sheet.name}`} onClick={() => (setPinFor(sheet), setSheet(null))}>Réinitialiser le code PIN</Btn>
            )}
            {sheet.role === "admin" ? (
              <span className="block rounded-xl bg-green-100 px-3.5 py-3 text-sm font-semibold text-green-800">Compte protégé : il ne peut pas être désactivé.</span>
            ) : sheet.active ? (
              <Btn className="!h-13 w-full !justify-start !text-red-700" onClick={() => (setAsking(sheet), setSheet(null))}>Désactiver le compte</Btn>
            ) : (
              <Btn className="!h-13 w-full !justify-start !text-green-800" onClick={() => (setSheet(null), void setActive(sheet, true))}>Réactiver le compte</Btn>
            )}
            {sheet.role !== "admin" && state?.user?.role === "admin" && sheet.id !== state?.user?.id && (
              <Btn className="!h-13 w-full !justify-start !text-red-700" aria-label={`Supprimer ${sheet.name}`} onClick={() => (setRemoving(sheet), setSheet(null))}>Supprimer le compte</Btn>
            )}
          </div>
        </div>
      )}
      {remoteConfig() && state?.user?.role === "admin" && <OnlineAccounts />}
      {pinFor && <PinReset user={pinFor} onClose={() => setPinFor(null)} />}
      {asking && (
        <Modal title={`Désactiver ${asking.name} ?`} onClose={() => setAsking(null)}>
          <p className="text-sm text-stone-600">{asking.name} ne pourra plus se connecter (ni au poste caisse, ni à la PWA) et sera déconnecté(e) tout de suite. Ses ventes et son historique sont conservés. Vous pourrez le/la réactiver à tout moment.</p>
          <div className="mt-4 flex gap-3">
            <Btn className="flex-1" onClick={() => setAsking(null)}>
              Annuler
            </Btn>
            <Btn tone="danger" className="flex-1" onClick={() => void setActive(asking, false)}>
              Désactiver
            </Btn>
          </div>
        </Modal>
      )}
      {removing && (
        <Modal title={`Supprimer ${removing.name} ?`} onClose={() => setRemoving(null)}>
          <p className="text-sm text-stone-600">Le compte de {removing.name} disparaît de l'équipe, sur ce poste comme en ligne, et ne pourra plus se connecter. Ses ventes et son historique restent dans les rapports. Cette action est définitive.</p>
          <div className="mt-4 flex gap-3">
            <Btn className="flex-1" onClick={() => setRemoving(null)}>
              Annuler
            </Btn>
            <Btn tone="danger" className="flex-1" onClick={() => void remove(removing)}>
              Supprimer
            </Btn>
          </div>
        </Modal>
      )}
      {editing && <UserEditor user={editing === "new" || editing === "mine" ? null : editing} preset={editing === "mine" ? { name: state?.user?.name ?? "", role: "admin", access: ["desktop", "pwa"] } : undefined} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), void load())} />}
    </div>
  );
}

function UserEditor({ user, preset, onClose, onSaved }: { user: User | null; preset?: { name: string; role: string; access: string[] } | undefined; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(user?.name ?? preset?.name ?? "");
  const [role, setRole] = useState(user?.role ?? preset?.role ?? "cashier");
  const [access, setAccess] = useState<string[]>(user?.access ?? preset?.access ?? DEFAULT_ACCESS.cashier!);
  const [active, setActive] = useState(user?.active ?? true);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  const toggle = (a: string) => setAccess(access.includes(a) ? access.filter((x) => x !== a) : [...access, a]);
  const changeRole = (r: string) => {
    setRole(r);
    if (!user) setAccess(DEFAULT_ACCESS[r] ?? []);
  };
  const save = async () => {
    try {
      if (user) await api(`/manager/users/${user.id}`, { method: "PUT", body: { name, role, access, active, ...(pin ? { pin } : {}) } });
      else await api("/manager/users", { body: { name, role, access, pin } });
      onSaved();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const pinOk = user ? pin === "" || /^\d{4,8}$/.test(pin) : /^\d{4,8}$/.test(pin);

  return (
    <Modal title={user ? `Modifier ${user.name}` : "Nouveau compte"} onClose={onClose}>
      <label className="block text-sm font-medium">
        Nom affiché
        <input aria-label="Nom du compte" className="mt-1 w-full rounded-lg border p-3" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="mt-3 block text-sm font-medium">
        Rôle
        <select aria-label="Rôle" className="mt-1 w-full rounded-lg border p-3" value={role} onChange={(e) => changeRole(e.target.value)}>
          {ROLES.filter(([k]) => k !== "kitchen" || role === "kitchen").map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="mt-3">
        <legend className="text-sm font-medium">Peut se connecter à</legend>
        <label className="mt-2 flex items-center gap-3">
          <input type="checkbox" checked={access.includes("desktop")} onChange={() => toggle("desktop")} /> Poste caisse (Windows)
        </label>
        <label className="flex items-center gap-3">
          <input type="checkbox" checked={access.includes("pwa")} onChange={() => toggle("pwa")} /> PWA (gestion)
        </label>
      </fieldset>
      <label className="mt-3 block text-sm font-medium">
        {user ? "Nouveau code PIN (laisser vide pour ne pas changer)" : "Code PIN (4 à 8 chiffres)"}
        <input aria-label="Code PIN" inputMode="numeric" autoComplete="off" className="mt-1 w-full rounded-lg border p-3 tracking-widest" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
      </label>
      {user && role !== "admin" && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Compte actif
        </label>
      )}
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={!name.trim() || !pinOk} onClick={() => void save()}>
        {user ? "Enregistrer" : "Créer le compte"}
      </Btn>
    </Modal>
  );
}

interface Online {
  id: string;
  username: string;
  display_name: string;
  role: string;
  active: boolean;
}

/** Comptes qui se connectent au site en ligne (mot de passe + code) : l'administrateur les active ou les coupe. */
function OnlineAccounts() {
  const [rows, setRows] = useState<Online[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Online | null>(null);
  const load = useCallback(() => api<{ users: Online[] }>("/admin/users").then((r) => (setRows(r.users), setError(null)), (e) => setError(errMsg(e))), []);
  useEffect(() => void load(), [load]);
  const set = async (u: Online, active: boolean) => {
    try {
      await api(`/admin/users/${u.id}/active`, { body: { active } });
      setError(null);
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
    setAsking(null);
  };
  return (
    <section className="mt-6" data-testid="online-accounts">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-lg font-bold">Accès au site en ligne</h2>
        <Help title="Qui est-ce ?">Ce sont les comptes qui ouvrent ce site avec un identifiant, un mot de passe et un code. Les désactiver les empêche de se connecter et coupe leur session aussitôt. Le compte Administrateur est protégé : il ne peut jamais être désactivé.</Help>
      </div>
      <ErrorBanner error={error} />
      <div className="overflow-hidden rounded-xl bg-white shadow-sm">
        {(rows ?? []).map((u) => (
          <div key={u.id} data-testid="online-row" className="flex items-center gap-3 border-b px-4 py-3 last:border-0">
            <div className={`min-w-0 flex-1 ${u.active ? "" : "opacity-50"}`}>
              <div className="font-semibold">{u.display_name}</div>
              <div className="text-xs text-stone-500">
                {u.username} · {roleLabel(u.role)}
                {!u.active && " · désactivé"}
              </div>
            </div>
            {u.role === "admin" ? (
              <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800" title="Le compte Administrateur ne peut pas être désactivé">
                Protégé
              </span>
            ) : (
              <Switch checked={u.active} label={`${u.active ? "Désactiver" : "Activer"} le compte en ligne ${u.username}`} onChange={(v) => (v ? void set(u, true) : setAsking(u))} />
            )}
          </div>
        ))}
      </div>
      {asking && (
        <Modal title={`Désactiver ${asking.display_name} ?`} onClose={() => setAsking(null)}>
          <p className="text-sm text-stone-600">Ce compte ne pourra plus se connecter au site en ligne, et ses sessions ouvertes sont coupées tout de suite.</p>
          <div className="mt-4 flex gap-3">
            <Btn className="flex-1" onClick={() => setAsking(null)}>
              Annuler
            </Btn>
            <Btn tone="danger" className="flex-1" onClick={() => void set(asking, false)}>
              Désactiver
            </Btn>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** Nouveau PIN pour un caissier ou un cuisinier : tiré au hasard (affiché une seule fois) ou choisi par le responsable. */
function PinReset({ user, onClose }: { user: User; onClose: () => void }) {
  const [pin, setPin] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const generate = () => {
    const n = new Uint32Array(1);
    crypto.getRandomValues(n);
    setPin(String(n[0]! % 10000).padStart(4, "0"));
  };
  const save = async () => {
    setBusy(true);
    try {
      await api(`/manager/users/${user.id}`, { method: "PUT", body: { name: user.name, role: user.role, access: user.access, active: user.active, pin } });
      setDone(pin);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <Modal title="PIN réinitialisé" onClose={onClose}>
        <p className="text-sm text-stone-600">Nouveau PIN de {user.name}. Notez-le et donnez-le à la personne : il ne sera plus affichable ensuite.</p>
        <div data-testid="new-pin" className="my-4 rounded-xl bg-ground p-4 text-center font-mono text-5xl font-bold tracking-[0.3em]">
          {done}
        </div>
        <p className="text-sm text-stone-500">Ses sessions ouvertes sont fermées et un éventuel blocage est levé. Le poste caisse reçoit le changement à sa prochaine synchronisation.</p>
        <Btn tone="primary" className="mt-4 w-full" onClick={onClose}>
          Terminé
        </Btn>
      </Modal>
    );
  return (
    <Modal title={`Réinitialiser le PIN de ${user.name}`} onClose={onClose}>
      <Btn className="w-full" onClick={generate}>
        Générer un PIN au hasard
      </Btn>
      <label className="mt-3 block text-sm font-medium">
        Ou choisissez-le (4 à 8 chiffres)
        <input aria-label="Nouveau PIN" inputMode="numeric" autoComplete="off" className="mt-1 w-full rounded-lg border p-3 text-center text-2xl tracking-[0.3em]" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
      </label>
      <ErrorBanner error={error} />
      <Btn tone="primary" className="mt-4 w-full" disabled={busy || !/^\d{4,8}$/.test(pin)} onClick={() => void save()}>
        Enregistrer le nouveau PIN
      </Btn>
    </Modal>
  );
}
