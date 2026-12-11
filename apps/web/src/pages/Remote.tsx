import { useEffect, useState } from "react";
import { Logo } from "../logo";
import QRCode from "qrcode";
import { api } from "../api";
import { Avatar, Btn, ErrorBanner, FIELD, Help, Numpad, PinDots, PoweredBy, errMsg } from "../ui";
import { remoteEnrollConfirm, remoteEnrollStart, remoteKitchenLink, remoteKitchenOperators, remoteKitchenPin, remoteLogin, remoteStatus, takeRevokedNotice, type RemoteStatus } from "../remote";

/** Connexion du gérant à distance : identifiant + mot de passe, puis code à 6 chiffres (première fois : activation avec un QR code). */
export function RemoteLogin({ onDone, kitchen = false }: { onDone: () => Promise<void>; kitchen?: boolean }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [step, setStep] = useState<"id" | "code" | "enroll">("id");
  const [setup, setSetup] = useState<{ token: string; secret: string; qr: string } | null>(null);
  const [error, setError] = useState<string | null>(() => takeRevokedNotice());
  const [busy, setBusy] = useState(false);
  const [trust, setTrust] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errMsg(e));
      setTotp("");
    } finally {
      setBusy(false);
    }
  };
  const login = (code?: string) =>
    run(async () => {
      const r = await remoteLogin(username.trim(), password, code, trust);
      if (r.kind === "ok") return onDone();
      if (r.kind === "totp") return setStep("code");
      const s = await remoteEnrollStart(r.setupToken);
      setSetup({ token: r.setupToken, secret: s.secret, qr: await QRCode.toDataURL(s.uri, { margin: 1, width: 220 }) });
      setStep("enroll");
    });
  const confirm = () =>
    run(async () => {
      await remoteEnrollConfirm(setup!.token, totp);
      setTotp("");
      setStep("code"); // le code change toutes les 30 s : on redemande un code frais pour entrer
    });

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 overflow-y-auto bg-ink p-4" style={{ paddingTop: "max(1rem, env(safe-area-inset-top))" }}>
      <Logo className="h-40 max-h-[16dvh] w-auto sm:max-h-[30dvh]" />
      <form
        className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 text-ink shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          if (step === "id") void login();
          else if (step === "code") void login(totp);
          else void confirm();
        }}
      >
        <h1 className="text-2xl font-bold">{kitchen ? "Écran de cuisine" : "Suivi à distance"}</h1>
        {step === "id" && (
          <>
            <p className="text-sm text-stone-500">{kitchen ? "Connectez-vous avec votre compte cuisine pour suivre les commandes en direct." : "Connectez-vous pour voir votre restaurant en direct, d'où que vous soyez."}</p>
            <input className={FIELD} aria-label="Identifiant" placeholder="Identifiant" autoCapitalize="none" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
            <input className={FIELD} aria-label="Mot de passe" placeholder="Mot de passe" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <Btn tone="primary" type="submit" className="w-full" disabled={busy || !username || !password}>
              Continuer
            </Btn>
          </>
        )}
        {step === "enroll" && setup && (
          <>
            <p className="text-sm text-stone-600">Première connexion : activez la double vérification. Scannez ce code avec une application « Authenticator » (Google Authenticator, Microsoft Authenticator, Authy…), puis tapez le code à 6 chiffres qu'elle affiche.</p>
            <img src={setup.qr} alt="QR code d'activation" className="mx-auto h-44 w-44" />
            <p className="break-all text-center text-xs text-stone-500">Ou saisissez cette clé : {setup.secret}</p>
            <input className={FIELD} aria-label="Code à 6 chiffres" inputMode="numeric" maxLength={6} placeholder="Code à 6 chiffres" value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} />
            <Btn tone="primary" type="submit" className="w-full" disabled={busy || totp.length !== 6}>
              Activer
            </Btn>
          </>
        )}
        {step === "code" && (
          <>
            <p className="text-sm text-stone-500">Tapez le code à 6 chiffres affiché par votre application « Authenticator ».</p>
            <input className={FIELD} aria-label="Code à 6 chiffres" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="Code à 6 chiffres" value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} />
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} /> Faire confiance à cet appareil pendant 30 jours
            </label>
            <Btn tone="primary" type="submit" className="w-full" disabled={busy || totp.length !== 6}>
              Entrer
            </Btn>
          </>
        )}
        <ErrorBanner error={error} />
      </form>
      <PoweredBy className="!text-stone-500" />
    </div>
  );
}

/** Connexion de la cuisine : on choisit son nom puis on tape son code PIN (comme à la caisse), sans identifiant ni mot de passe. */
export function KitchenPinLogin({ onDone }: { onDone: () => Promise<void> }) {
  const [ops, setOps] = useState<{ id: string; name: string }[] | null>(null);
  const [sel, setSel] = useState<{ id: string; name: string } | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  useEffect(() => {
    remoteKitchenOperators().then(setOps, (e) => (setOps([]), setError(errMsg(e))));
  }, []);
  const submit = async () => {
    if (!sel || busy) return;
    setBusy(true);
    setError(null);
    try {
      await remoteKitchenPin(sel.id, pin);
      await onDone();
    } catch (e) {
      setError(errMsg(e));
      setPin("");
      setShake((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 overflow-y-auto bg-ink p-4" style={{ paddingTop: "max(1rem, env(safe-area-inset-top))" }}>
      <Logo className={sel ? "h-24 max-h-[12dvh] w-auto" : "h-40 max-h-[16dvh] w-auto sm:max-h-[30dvh]"} />
      <div className="w-full max-w-md rounded-3xl bg-white p-5 text-ink shadow-2xl sm:p-7">
        {!sel ? (
          <>
            <h1 className="mb-1 text-2xl font-bold">Écran de cuisine</h1>
            <p className="mb-4 text-sm text-stone-500">Choisissez votre nom puis tapez votre code PIN.</p>
            {ops === null && <p className="text-sm text-stone-500">Chargement…</p>}
            {ops && ops.length === 0 && !error && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Aucun compte cuisine disponible. Le gérant doit en créer un dans « Équipe » avec l'accès PWA.</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(ops ?? []).map((o) => (
                <button key={o.id} type="button" onClick={() => (setSel(o), setError(null))} className="flex items-center gap-3 rounded-2xl border-2 border-stone-200 p-3.5 text-left transition hover:border-brand hover:bg-orange-50 active:scale-[0.98]">
                  <Avatar name={o.name} />
                  <span className="min-w-0 truncate text-lg font-bold">{o.name}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="mb-4 flex items-center gap-3">
              <Avatar name={sel.name} size="h-14 w-14 text-xl" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xl font-bold leading-tight">{sel.name}</div>
                <div className="text-sm font-semibold text-stone-500">Cuisine</div>
              </div>
              <Btn tone="ghost" className="!py-1" onClick={() => (setSel(null), setPin(""), setError(null))}>
                Changer
              </Btn>
            </div>
            <div className="mb-3">
              <PinDots length={pin.length} shake={shake > 0} key={shake} />
            </div>
            <Numpad value={pin} onChange={setPin} max={8} digits large />
            <Btn tone="primary" className="mt-3 w-full !py-3.5 text-lg" disabled={pin.length < 4 || busy} onClick={() => void submit()}>
              Entrer
            </Btn>
          </>
        )}
        <ErrorBanner error={error} />
      </div>
      <PoweredBy className="!text-stone-500" />
    </div>
  );
}

/** Tablette de cuisine : ouvre le lien du gérant, reste connectée, puis affiche l'écran de cuisine. */
export function KitchenLinkEntry({ token, onDone }: { token: string; onDone: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    remoteKitchenLink(token).then(() => onDone(), (e) => setError(errMsg(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 bg-ink p-4">
      <Logo className="h-32 w-auto" />
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 text-ink shadow-2xl">
        <h1 className="text-2xl font-bold">Écran de cuisine</h1>
        {error ? <ErrorBanner error={error} /> : <p className="text-sm text-stone-500" role="status">Ouverture de l'écran de cuisine…</p>}
      </div>
      <PoweredBy className="!text-stone-500" />
    </div>
  );
}

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Dakar" });

/** Bandeau : la caisse envoie-t-elle encore ses données ? Sinon on le dit clairement (ce qu'on voit date de la dernière fois). */
export function RemoteBanner() {
  const [s, setS] = useState<RemoteStatus | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let live = true;
    const tick = () =>
      remoteStatus().then(
        (r) => live && (setS(r), setOffline(false)),
        () => live && setOffline(true),
      );
    void tick();
    const t = setInterval(() => void tick(), 10_000);
    return () => ((live = false), clearInterval(t));
  }, []);
  if (offline) return <div className="bg-[#FEF3C7] px-3 py-2 text-center text-sm font-semibold text-[#78350F]">Pas de connexion internet sur ce téléphone : les chiffres affichés peuvent être anciens.</div>;
  if (!s) return null;
  if (!s.lastPublishAt) return <div className="bg-[#FEF3C7] px-3 py-2 text-center text-sm font-semibold text-[#78350F]">Aucune caisse reliée pour l'instant : les ventes apparaîtront ici dès que la caisse sera allumée et reliée.</div>;
  if (s.stale) return <div className="bg-[#FEE2E2] px-3 py-2 text-center text-sm font-semibold text-[#7F1D1D]">Caisse hors ligne depuis {hhmm(s.lastPublishAt)} : ces chiffres datent de ce moment.</div>;
  return <div className="bg-[#DCFCE7] px-3 py-1 text-center text-xs font-semibold text-[#14532D]">En direct · mis à jour à {hhmm(s.lastPublishAt)}</div>;
}

interface Dev {
  first_sync_at?: string | null;
  id: string;
  name: string;
  kind: string;
  paired_at: string;
  revoked_at: string | null;
  last_seen_at: string | null;
}
const KIND: Record<string, string> = { pos: "Caisse", kds: "Cuisine", manager: "Gérant" };
const stamp = (iso: string) => `${new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "Africa/Dakar" })} ${hhmm(iso)}`;

/** Appareils reliés au serveur : nouveau code d'appairage (nouvelle caisse ou PC de remplacement) sans passer par SSH, retrait d'un appareil perdu. */
export function DevicesPage() {
  const [devices, setDevices] = useState<Dev[] | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<{ devices: Dev[] }>("/admin/devices").then((r) => (setDevices(r.devices), setError(null)), (e) => setError(errMsg(e)));
  useEffect(() => void load(), []);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Appareils</h1>
      <section className="rounded-xl bg-white p-4 shadow-sm">
        <h2 className="mb-1 font-bold text-stone-700">Nouveau code d'appairage</h2>
        <p className="mb-3 text-sm text-stone-500">Pour relier une nouvelle caisse ou un PC de remplacement : tapez ce code dans « Sauvegarde en ligne » (ou dans l'assistant d'installation). Il est valable 15 minutes et ne sert qu'une fois.</p>
        <Btn tone="primary" disabled={busy} onClick={() => void act(async () => setCode(await api<{ code: string; expiresAt: string }>("/admin/devices/pairing-code", { body: { kind: "pos" } })))}>
          Générer un code
        </Btn>
        {code && (
          <div className="mt-3 rounded-xl bg-ground p-4 text-center" data-testid="pairing-code">
            <div className="font-mono text-4xl font-bold tracking-[0.3em]">{code.code}</div>
            <div className="mt-1 text-sm text-stone-500">valable jusqu'à {hhmm(code.expiresAt)}</div>
          </div>
        )}
      </section>
      <ErrorBanner error={error} />
      <SessionsSection />
      <section className="space-y-2">
        <h2 className="font-bold text-stone-700">Caisses et appareils reliés</h2>
        {(devices ?? []).map((d) => (
          <div key={d.id} className="flex items-center justify-between gap-3 rounded-xl bg-white p-3 shadow-sm">
            <div className="min-w-0">
              <div className="font-semibold">
                {d.name} <span className="text-sm font-normal text-stone-500">· {KIND[d.kind] ?? d.kind}</span>
              </div>
              <div className="text-sm text-stone-500">{d.revoked_at ? `retiré le ${stamp(d.revoked_at)}` : d.last_seen_at ? `vu le ${stamp(d.last_seen_at)}` : `relié le ${stamp(d.paired_at)}`}</div>
            </div>
            {!d.revoked_at && (
              <Btn tone="ghost" disabled={busy} onClick={() => confirm(`Retirer « ${d.name} » ? Il ne pourra plus envoyer de données au serveur.`) && void act(async () => void (await api(`/admin/devices/${d.id}/revoke`, { body: {} })))}>
                Retirer
              </Btn>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

interface Sess {
  id: string;
  user: string;
  role: string;
  ip: string | null;
  device: string;
  started_at: string;
  last_seen_at: string;
  trusted: boolean;
  current: boolean;
}

/** Comptes connectés à la PWA en ligne : l'administrateur peut couper une session à distance. */
function SessionsSection() {
  const [rows, setRows] = useState<Sess[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const load = () => api<{ sessions: Sess[] }>("/admin/sessions").then((r) => (setRows(r.sessions), setError(null)), (e) => setError(errMsg(e)));
  useEffect(() => void load(), []);
  const act = async (fn: () => Promise<unknown>, notify = false) => {
    setBusy(true);
    try {
      await fn();
      if (notify) setQueued(true);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const others = (rows ?? []).filter((r) => !r.current).length;
  return (
    <section className="space-y-2" data-testid="sessions">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-bold text-stone-700">Sessions connectées</h2>
        <Help title="À quoi ça sert ?">Chaque ligne est un appareil connecté à la PWA en ligne. « Déconnecter » coupe la session tout de suite : la personne doit se reconnecter (mot de passe + code). Utile si un téléphone est perdu ou si quelqu'un quitte l'équipe.</Help>
        {others > 0 && (
          <Btn tone="neutral" className="ml-auto !py-2 text-sm" disabled={busy} onClick={() => confirm(`Déconnecter les ${others} autres sessions ? Votre session reste ouverte.`) && void act(() => api("/admin/sessions/revoke-all", { body: {} }))}>
            Tout déconnecter
          </Btn>
        )}
      </div>
      <ErrorBanner error={error} />
      {queued && <div className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">Demande envoyée : le poste caisse fermera toutes ses sessions à sa prochaine synchronisation (quelques secondes).</div>}
      <div className="flex flex-col gap-3 rounded-xl bg-white p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-sm text-stone-600">Poste caisse : toutes les personnes connectées avec leur code PIN.</p>
        <Btn tone="neutral" className="w-full !py-2 text-sm sm:w-auto" disabled={busy} onClick={() => confirm("Déconnecter tout le monde sur le poste caisse ? Chacun devra retaper son code PIN. La session de caisse ouverte reste ouverte.") && void act(async () => void (await api("/admin/caisse-sessions/revoke", { body: {} })), true)}>
          Déconnecter le poste caisse
        </Btn>
      </div>
      {rows?.length === 0 && <div className="rounded-xl bg-white p-4 text-sm text-stone-500 shadow-sm">Aucune session ouverte.</div>}
      {(rows ?? []).map((r) => (
        <div key={r.id} data-testid="session-row" className="flex flex-col gap-3 rounded-xl bg-white p-3 shadow-sm">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-semibold">{r.user}</span>
              {r.current && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">Cet appareil</span>}
              {r.trusted && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-bold text-sky-800">De confiance</span>}
            </div>
            <div className="mt-0.5 text-sm text-stone-600">{r.device}</div>
            <div className="mt-1 break-all text-xs text-stone-500">{r.ip ?? "adresse inconnue"}</div>
            <div className="text-xs text-stone-500">
              Ouverte le {stamp(r.started_at)} · active à {hhmm(r.last_seen_at)}
            </div>
          </div>
          {(r.trusted || !r.current) && (
            <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-3">
              {r.trusted && (
                <Btn tone="neutral" className="flex-1 !py-2 text-sm" disabled={busy} onClick={() => confirm(`Retirer la confiance à ${r.user} (${r.device}) ? Le code à 6 chiffres sera de nouveau demandé.`) && void act(() => api(`/admin/sessions/${r.id}/untrust`, { body: {} }))}>
                  Retirer la confiance
                </Btn>
              )}
              {!r.current && (
                <Btn tone="danger" className="flex-1 !py-2 text-sm" disabled={busy} onClick={() => confirm(`Déconnecter ${r.user} (${r.device}) ?`) && void act(() => api(`/admin/sessions/${r.id}/revoke`, { body: {} }))}>
                  Déconnecter
                </Btn>
              )}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return `il y a ${Math.round(s / 86400)} j`;
};

/** Réglages : tous les appareils reliés au serveur (caisses, cuisines) avec leur état. Lecture seule ; l'administrateur les gère dans « Appareils ». */
export function ConnectedDevices({ canManage }: { canManage: boolean }) {
  const [devices, setDevices] = useState<Dev[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => api<{ devices: Dev[] }>("/admin/devices").then((r) => (setDevices(r.devices), setError(null)), (e) => setError(errMsg(e)));
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, []);
  const active = (devices ?? []).filter((d) => !d.revoked_at);
  return (
    <div data-testid="connected-devices">
      <ErrorBanner error={error} />
      {devices && active.length === 0 && <p className="text-sm text-stone-500">Aucun appareil relié pour le moment. {canManage ? "Générez un code dans « Appareils » pour relier une caisse." : ""}</p>}
      <ul className="divide-y">
        {active.map((d) => {
          const online = d.last_seen_at !== null && Date.now() - new Date(d.last_seen_at).getTime() < 150_000;
          return (
            <li key={d.id} data-testid="device-row" className="flex items-center gap-3 py-2.5">
              <span aria-hidden className={`h-3 w-3 shrink-0 rounded-full ${online ? "bg-emerald-500" : "bg-stone-300"}`} />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  {d.name} <span className="text-sm font-normal text-stone-500">· {KIND[d.kind] ?? d.kind}</span>
                </div>
                <div className="text-sm text-stone-500">
                  {online ? "En ligne" : d.last_seen_at ? `Vu ${ago(d.last_seen_at)}` : "Jamais vu"} · {d.first_sync_at ? `première synchro ${stamp(d.first_sync_at)}` : "pas encore synchronisé"} · relié le {stamp(d.paired_at)}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {canManage && (
        <a href="#/gestion/appareils" className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline">
          Gérer les appareils et les sessions
        </a>
      )}
    </div>
  );
}

interface KLink {
  id: string;
  label: string;
  userName: string;
  createdAt: string | null;
  lastUsedAt: string | null;
  revoked: boolean;
}

/** Réglages : écran de cuisine en ligne. Le gérant crée un lien (ou un QR code) pour une tablette ; elle reste connectée sans mot de passe. */
export function KitchenLinks() {
  const [users, setUsers] = useState<{ id: string; name: string; role: string; active: boolean; access: string[] }[]>([]);
  const [links, setLinks] = useState<KLink[]>([]);
  const [userId, setUserId] = useState("");
  const [label, setLabel] = useState("Tablette cuisine");
  const [created, setCreated] = useState<{ url: string; qr: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const load = () =>
    Promise.all([api<{ users: typeof users }>("/manager/users"), api<{ links: KLink[] }>("/admin/kitchen-links")]).then(
      ([u, l]) => (setUsers(u.users.filter((x) => x.role === "kitchen" && x.active && x.access.includes("pwa"))), setLinks(l.links), setError(null)),
      (e) => setError(errMsg(e)),
    );
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (!userId && users[0]) setUserId(users[0].id);
  }, [users, userId]);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>("/admin/kitchen-links", { body: { staffId: userId, label: label.trim() } });
      const url = `${location.origin}/#/k/${r.token}`;
      setCreated({ url, qr: await QRCode.toDataURL(url, { margin: 1, width: 240 }) });
      setCopied(false);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (l: KLink) => {
    if (!window.confirm(`Révoquer « ${l.label} » ? La tablette sera déconnectée.`)) return;
    try {
      await api(`/admin/kitchen-links/${l.id}/revoke`, { body: {} });
      await load();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const active = links.filter((l) => !l.revoked);
  return (
    <div data-testid="kitchen-links" className="space-y-3">
      <p className="text-sm text-stone-500">Écran de cuisine sur une tablette ou un téléphone, depuis n'importe où : ouvrez le lien (ou scannez le QR code) une seule fois, l'appareil reste connecté. Les commandes avancent et les ruptures se signalent comme sur l'écran du restaurant.</p>
      <ErrorBanner error={error} />
      {users.length === 0 ? (
        <p className="text-sm text-stone-500">Aucun compte cuisine avec accès PWA. Créez-en un dans « Équipe » (rôle Cuisine, case PWA cochée).</p>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row">
          <select className={FIELD} aria-label="Compte cuisine" value={userId} onChange={(e) => setUserId(e.target.value)}>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <input className={FIELD} aria-label="Nom de l'appareil" placeholder="Nom de l'appareil" value={label} onChange={(e) => setLabel(e.target.value)} />
          <Btn tone="primary" disabled={busy || !userId} onClick={() => void create()}>
            Créer le lien
          </Btn>
        </div>
      )}
      {created && (
        <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm" role="status">
          <p className="font-semibold">Lien créé : il ne sera plus affiché ensuite. Gardez-le secret (il ouvre la cuisine sans mot de passe).</p>
          <img src={created.qr} alt="QR code du lien de cuisine" className="h-40 w-40" />
          <input className={FIELD} readOnly aria-label="Lien de la cuisine" value={created.url} onFocus={(e) => e.currentTarget.select()} />
          <Btn
            tone="ghost"
            onClick={() => void navigator.clipboard.writeText(created.url).then(() => setCopied(true), () => undefined)}
          >
            {copied ? "Copié ✓" : "Copier le lien"}
          </Btn>
        </div>
      )}
      <ul className="divide-y">
        {active.map((l) => (
          <li key={l.id} data-testid="kitchen-link-row" className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">
                {l.label} <span className="text-sm font-normal text-stone-500">· {l.userName}</span>
              </div>
              <div className="text-sm text-stone-500">{l.lastUsedAt ? `Utilisé ${ago(l.lastUsedAt)}` : "Jamais utilisé"} · créé le {l.createdAt ? stamp(l.createdAt) : ""}</div>
            </div>
            <Btn tone="ghost" onClick={() => void revoke(l)}>
              Révoquer
            </Btn>
          </li>
        ))}
      </ul>
    </div>
  );
}
