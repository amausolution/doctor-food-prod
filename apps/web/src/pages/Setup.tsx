import { useEffect, useState } from "react";
import { Logo } from "../logo";
import { ArrowLeft, CloudDownload, FlaskConical, Plug, RefreshCw, Store } from "lucide-react";
import { api } from "../api";
import { Btn, ErrorBanner, FIELD, errMsg } from "../ui";
import { FullscreenButton } from "../FullscreenToggle";

type Step = "load" | "welcome" | "connect" | "choose" | "new" | "restore" | "restoring" | "syncing";
interface FirstSync {
  phase: "idle" | "running" | "done" | "error";
  percent: number;
  label: string;
  error: string | null;
}
const ROLE_LABEL: Record<string, string> = { cashier: "Caissier(ère)", kitchen: "Cuisine", manager: "Manager", accountant: "Comptable", admin: "Administrateur" };
interface SetupStatus {
  requireConnection?: boolean;
  connected?: boolean;
  hasBackup?: boolean;
  /** Le serveur a déjà un compte manager : pas besoin d'en créer un ici. */
  serverManager?: boolean;
  staff?: number;
  team?: { name: string; role: string; desktop: boolean }[];
  config?: { establishment?: { name?: string; phone?: string; address?: string } | null } | null;
}

function Stepper({ at }: { at: number }) {
  return (
    <ol className="flex w-full max-w-lg items-center justify-between gap-2 text-xs font-semibold text-white" aria-label="Étapes de l'installation">
      {["Connexion", "Restaurant", "Synchronisation"].map((t, i) => (
        <li key={t} aria-current={i === at ? "step" : undefined} className={`flex flex-1 items-center justify-center gap-1.5 rounded-full py-1.5 ${i === at ? "bg-brand" : i < at ? "bg-emerald-600" : "bg-white/15 text-white/70"}`}>
          <span>{i < at ? "✓" : i + 1}</span> {t}
        </li>
      ))}
    </ol>
  );
}

/** Assistant du premier lancement du poste caisse : nouvelle installation, restauration depuis le serveur, ou essai avec données de démonstration. */
export function SetupWizard({ canRestore, onDone }: { canRestore: boolean; onDone: () => void }) {
  const [step, setStep] = useState<Step>("load");
  const [st, setSt] = useState<SetupStatus>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needKey, setNeedKey] = useState(false);
  const [key, setKey] = useState("");
  // nouvelle installation
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [manager, setManager] = useState("");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [withMenu, setWithMenu] = useState(false);
  const [showMgr, setShowMgr] = useState(false);
  const [sync, setSync] = useState<FirstSync>({ phase: "running", percent: 0, label: "", error: null });
  // restauration
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  // Premier lancement : tant que ce PC n'est pas connecté au serveur, il ne peut rien installer (configuration et sauvegarde viennent du serveur).
  const applyStatus = (r: SetupStatus) => {
    setSt(r);
    const est = r.config?.establishment;
    if (est) (setName((n) => n || est.name || ""), setPhone((n) => n || est.phone || ""), setAddress((n) => n || est.address || ""));
    if (r.requireConnection && !r.connected) setStep((s) => (s === "load" ? "welcome" : "connect"));
    else if (r.requireConnection && r.hasBackup) setStep("choose");
    else if (r.requireConnection) setStep("new");
    else setStep("choose");
  };
  useEffect(() => {
    api<SetupStatus>("/setup").then(applyStatus, () => setStep("choose"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // relit le serveur sans nouveau code : réglages et comptes créés en ligne depuis la connexion
  const refreshFromServer = () =>
    run(async () => {
      const r = await api<SetupStatus>("/setup/refresh", { body: {} });
      setSt((prev) => ({ ...prev, ...r }));
      const est = r.config?.establishment;
      if (est) (setName(est.name || ""), setPhone(est.phone || ""), setAddress(est.address || ""));
    });
  useEffect(() => {
    if (step === "new" && st.connected) void refreshFromServer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // premier chargement : la caisse récupère réglages, comptes, menu et stock ; on affiche la progression puis l'écran de connexion
  useEffect(() => {
    if (step !== "syncing") return;
    let stop = false;
    const t = setInterval(async () => {
      try {
        const r = await api<FirstSync>("/setup/sync");
        if (stop) return;
        setSync(r);
        if (r.phase === "done") {
          stop = true;
          clearInterval(t);
          setTimeout(onDone, 1200);
        } else if (r.phase === "error") {
          stop = true;
          clearInterval(t);
        }
      } catch {
        /* la caisse locale répond dans un instant */
      }
    }, 600);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [step, onDone]);

  // après une restauration le serveur local redémarre : on attend qu'il réponde et qu'il soit installé
  useEffect(() => {
    if (step !== "restoring") return;
    let stop = false;
    const started = Date.now();
    const t = setInterval(async () => {
      try {
        const r = await api<{ needed: boolean }>("/setup");
        if (!r.needed && !stop) {
          stop = true;
          onDone();
        }
      } catch {
        /* serveur en train de redémarrer */
      }
      if (!stop && Date.now() - started > 90_000) {
        stop = true;
        setStep("restore");
        setError("Le redémarrage prend trop de temps. Fermez puis rouvrez la caisse : la restauration est peut-être déjà terminée.");
      }
    }, 1500);
    return () => clearInterval(t);
  }, [step, onDone]);

  const pinOk = /^\d{4,8}$/.test(pin) && pin === pin2;
  const hasStaff = (st.staff ?? 0) > 0;
  const mgrTouched = manager.trim() !== "" || pin !== "" || pin2 !== "";
  // le gérant n'est exigé que si le serveur n'a aucun compte ; sinon il est facultatif (rempli = il faut qu'il soit valide)
  const formOk = name.trim() && (hasStaff ? !mgrTouched || (manager.trim() && pinOk) : manager.trim() && pinOk);

  const back = (
    <button type="button" className="mb-3 flex items-center gap-1 text-sm font-semibold text-stone-500" onClick={() => (setStep("choose"), setError(null))}>
      <ArrowLeft size={16} aria-hidden /> Retour
    </button>
  );

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-ink" data-testid="setup">
      <FullscreenButton className="absolute right-3 top-3 z-10" />
      <div className="flex min-h-full flex-col items-center justify-center gap-3 p-4" style={{ paddingTop: "max(1rem, env(safe-area-inset-top))", paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
        <Logo className="h-40 max-h-[14dvh] w-auto sm:max-h-[30dvh]" />
        {["connect", "choose", "new", "restore", "restoring", "syncing"].includes(step) && st.requireConnection && <Stepper at={step === "connect" ? 0 : step === "syncing" ? 2 : 1} />}
        <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
          {step === "welcome" && (
            <div className="text-center" data-testid="setup-welcome">
              <h1 className="mb-2 text-2xl font-bold">Bienvenue sur Dr. Food Caisse</h1>
              <p className="mb-4 text-sm text-stone-600">Installons cette caisse en trois étapes. Une connexion internet est nécessaire pour récupérer votre restaurant depuis le serveur.</p>
              <ol className="mb-5 space-y-2 text-left text-sm">
                {[["Connexion au serveur", "avec l'adresse et un code d'appairage"], ["Votre restaurant", "informations et équipe reprises du serveur"], ["Synchronisation", "menu, stock et comptes téléchargés"]].map(([t, d], i) => (
                  <li key={t} className="flex items-start gap-3 rounded-xl bg-stone-50 p-3">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-white">{i + 1}</span>
                    <span>
                      <span className="block font-semibold">{t}</span>
                      <span className="text-stone-500">{d}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <Btn tone="primary" className="w-full" onClick={() => setStep("connect")}>
                Commencer
              </Btn>
            </div>
          )}

          {step === "connect" && (
            <>
              <h1 className="mb-1 text-2xl font-bold">Connexion au serveur</h1>
              <p className="mb-3 text-sm text-stone-600">
                Pour installer cette caisse, une connexion internet est nécessaire : elle récupère la configuration de votre restaurant (et vos données s'il y en a déjà) depuis le serveur. L'administrateur génère un code d'appairage valable 15 minutes (<code className="rounded bg-stone-100 px-1">php artisan fastfood:pairing-code pos</code>, ou « Appareils » dans Gestion).
              </p>
              <div className="space-y-2">
                <input aria-label="Adresse du serveur" className={FIELD} inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://api.votredomaine.com" value={url} onChange={(e) => setUrl(e.target.value)} />
                <input aria-label="Code d'appairage" className={`${FIELD} font-mono uppercase tracking-widest`} autoCapitalize="characters" autoCorrect="off" maxLength={9} placeholder="CODE À 8 CARACTÈRES" value={code} onChange={(e) => setCode(e.target.value)} />
              </div>
              <ErrorBanner error={error} />
              <Btn
                tone="primary"
                className="mt-4 w-full"
                disabled={busy || code.replace(/[^A-Za-z0-9]/g, "").length < 8 || url.trim().length < 8}
                onClick={() => void run(async () => applyStatus(await api<SetupStatus>("/setup/connect", { body: { url, code } }).then(async () => api<SetupStatus>("/setup"))))}
              >
                <Plug size={18} aria-hidden className="mr-2 inline" />
                {busy ? "Connexion…" : "Se connecter"}
              </Btn>
            </>
          )}

          {step === "choose" && (
            <>
              <h1 className="mb-1 text-2xl font-bold">Bienvenue</h1>
              <p className="mb-4 text-sm text-stone-500">Cette caisse n'a pas encore de données. Que voulez-vous faire ?</p>
              <div className="space-y-3">
                <button type="button" onClick={() => setStep("new")} className="flex w-full items-start gap-3 rounded-xl border-2 border-stone-200 p-4 text-left hover:border-brand">
                  <Store size={26} aria-hidden className="mt-0.5 shrink-0 text-brand" />
                  <span>
                    <span className="block text-lg font-bold">Nouvelle installation</span>
                    <span className="text-sm text-stone-500">Premier restaurant : nom, compte du gérant, menu.</span>
                  </span>
                </button>
                {canRestore && (st.hasBackup || !st.requireConnection) && (
                  <button type="button" onClick={() => setStep("restore")} className="flex w-full items-start gap-3 rounded-xl border-2 border-stone-200 p-4 text-left hover:border-brand">
                    <CloudDownload size={26} aria-hidden className="mt-0.5 shrink-0 text-brand" />
                    <span>
                      <span className="block text-lg font-bold">Restaurer depuis le serveur</span>
                      <span className="text-sm text-stone-500">Nouveau PC après une panne ou un vol : retrouvez toutes vos données.</span>
                    </span>
                  </button>
                )}
                {!st.requireConnection && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(async () => (await api("/setup/demo", { body: {} }), onDone()))}
                  className="flex w-full items-start gap-3 rounded-xl border-2 border-dashed border-stone-300 p-4 text-left hover:border-brand"
                >
                  <FlaskConical size={26} aria-hidden className="mt-0.5 shrink-0 text-stone-400" />
                  <span>
                    <span className="block text-lg font-bold">Essayer avec des données de démonstration</span>
                    <span className="text-sm text-stone-500">Comptes et ventes fictifs, pour découvrir. À ne pas utiliser en service.</span>
                  </span>
                </button>
                )}
              </div>
            </>
          )}

          {step === "new" && (
            <>
              {back}
              <h1 className="mb-3 text-2xl font-bold">Nouvelle installation</h1>
              {st.connected && (
                <div className="mb-3 rounded-lg bg-sky-50 p-3 text-sm text-sky-900">
                  {st.config?.establishment?.name || st.serverManager ? "Repris du serveur : les informations du restaurant et les comptes déjà créés en ligne." : "Le serveur ne contient encore ni réglages ni comptes. Créez-les dans la PWA (Réglages, Équipe), puis actualisez ; ou remplissez ci-dessous."}
                  <button type="button" disabled={busy} onClick={() => void refreshFromServer()} className="mt-2 flex min-h-11 items-center gap-2 font-semibold underline disabled:opacity-50">
                    <RefreshCw size={16} aria-hidden /> {busy ? "Lecture…" : "Actualiser depuis le serveur"}
                  </button>
                </div>
              )}
              <div className="space-y-2">
                <div className="text-sm font-semibold text-stone-600">Le restaurant</div>
                <input aria-label="Nom du restaurant" className={FIELD} placeholder="Nom du restaurant *" value={name} onChange={(e) => setName(e.target.value)} />
                <input aria-label="Téléphone du restaurant" className={FIELD} inputMode="tel" placeholder="Téléphone (imprimé sur le ticket)" value={phone} onChange={(e) => setPhone(e.target.value)} />
                <input aria-label="Adresse du restaurant" className={FIELD} placeholder="Adresse (imprimée sur le ticket)" value={address} onChange={(e) => setAddress(e.target.value)} />
                {hasStaff && (
                  <div data-testid="server-team" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
                    <div className="mb-1 font-semibold">Équipe reprise du serveur ({st.staff}) : aucun compte à créer ici.</div>
                    <ul className="space-y-0.5">
                      {(st.team ?? []).map((u) => (
                        <li key={u.name + u.role}>
                          {u.name} <span className="text-emerald-700">· {ROLE_LABEL[u.role] ?? u.role}{u.desktop ? "" : " · PWA seulement"}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {hasStaff && !st.serverManager && (
                  <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                    Aucun manager n'a accès au poste caisse : personne ne pourra valider les sorties de caisse ni les clôtures ici. Créez-en un dans la PWA (Équipe) puis actualisez, ou ajoutez-en un maintenant.
                    {!showMgr && (
                      <button type="button" className="mt-1 block min-h-11 font-semibold underline" onClick={() => setShowMgr(true)}>
                        Créer un gérant ici
                      </button>
                    )}
                  </p>
                )}
                {(!hasStaff || (showMgr && !st.serverManager)) && (<>
                <div className="pt-2 text-sm font-semibold text-stone-600">{hasStaff ? "Le gérant à ajouter" : "Le gérant (premier compte)"}</div>
                <input aria-label="Nom du gérant" className={FIELD} placeholder="Prénom ou nom du gérant *" value={manager} onChange={(e) => setManager(e.target.value)} />
                <div className="grid grid-cols-2 gap-2">
                  <input aria-label="Code PIN" className={FIELD} type="password" inputMode="numeric" autoComplete="off" maxLength={8} placeholder="Code PIN (4 à 8 chiffres) *" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
                  <input aria-label="Confirmer le code PIN" className={FIELD} type="password" inputMode="numeric" autoComplete="off" maxLength={8} placeholder="Confirmer le PIN *" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ""))} />
                </div>
                {pin2 && pin !== pin2 && <p className="text-sm text-red-700">Les deux codes ne sont pas identiques.</p>}
                </>)}
                <label className="flex items-start gap-2 pt-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={withMenu} onChange={(e) => setWithMenu(e.target.checked)} />
                  <span>
                    Charger le menu Dr. Food (burgers, menus, boissons…) avec son stock à zéro. Vous pourrez tout modifier ensuite.
                  </span>
                </label>
              </div>
              <ErrorBanner error={error} />
              <Btn
                tone="primary"
                className="mt-4 w-full"
                disabled={!formOk || busy}
                onClick={() =>
                  void run(async () => {
                    const r = await api<{ syncing?: boolean }>("/setup/new", { body: { establishment: { name, phone, address }, manager: hasStaff && !mgrTouched ? undefined : { name: manager, pin }, withMenu } });
                    if (r.syncing) (setSync({ phase: "running", percent: 0, label: "Démarrage…", error: null }), setStep("syncing"));
                    else onDone();
                  })
                }
              >
                {busy ? "Création…" : "Créer et commencer"}
              </Btn>
              <p className="mt-2 text-xs text-stone-500">Les caissiers, la cuisine, l'imprimante et la sauvegarde en ligne se règlent ensuite depuis la caisse.</p>
            </>
          )}

          {step === "restore" && (
            <>
              {back}
              <h1 className="mb-1 text-2xl font-bold">Restaurer depuis le serveur</h1>
              <p className="mb-3 text-sm text-stone-600">
                Sur le serveur, l'administrateur génère un code d'appairage (<code className="rounded bg-stone-100 px-1">php artisan fastfood:pairing-code pos</code>), valable 15 minutes. La dernière sauvegarde remplace les données de ce PC.
              </p>
              {!st.connected && (
                <div className="space-y-2">
                  <input aria-label="Adresse du serveur" className={FIELD} inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder="https://api.votredomaine.com" value={url} onChange={(e) => setUrl(e.target.value)} />
                  <input aria-label="Code d'appairage" className={`${FIELD} font-mono uppercase tracking-widest`} autoCapitalize="characters" autoCorrect="off" maxLength={9} placeholder="CODE À 8 CARACTÈRES" value={code} onChange={(e) => setCode(e.target.value)} />
                </div>
              )}
              {st.connected && <p className="mb-2 text-sm font-semibold text-emerald-700">Connecté au serveur : une sauvegarde est disponible.</p>}
              {needKey && <input aria-label="Clé de récupération" className={`${FIELD} mt-2 font-mono uppercase tracking-widest`} autoCapitalize="characters" autoCorrect="off" autoComplete="off" placeholder="CLÉ DE RÉCUPÉRATION (30 caractères)" value={key} onChange={(e) => setKey(e.target.value)} />}
              <ErrorBanner error={error} />
              <Btn
                tone="primary"
                className="mt-4 w-full"
                disabled={busy || (!st.connected && (code.replace(/[^A-Za-z0-9]/g, "").length < 8 || url.trim().length < 8)) || (needKey && key.replace(/[^A-Za-z0-9]/g, "").length < 30)}
                onClick={() =>
                  void run(async () => {
                    try {
                      await api("/setup/restore", { body: { ...(st.connected ? {} : { url, code }), ...(key.trim() ? { key } : {}) } });
                      setStep("restoring");
                    } catch (e) {
                      const c = (e as { code?: string }).code;
                      if (c === "KEY_REQUIRED" || c === "WRONG_KEY") setNeedKey(true);
                      throw e;
                    }
                  })
                }
              >
                {busy ? "Téléchargement…" : "Restaurer"}
              </Btn>
            </>
          )}

          {step === "syncing" && (
            <div data-testid="setup-syncing" role="status">
              <h1 className="mb-1 text-2xl font-bold">{sync.phase === "done" ? "Caisse prête" : sync.phase === "error" ? "Synchronisation interrompue" : "Synchronisation en cours…"}</h1>
              <p className="mb-3 text-sm text-stone-600">{sync.phase === "done" ? "Tout est récupéré : vous allez voir l'équipe pour vous connecter." : sync.phase === "error" ? "La caisse est installée, mais le téléchargement n'est pas terminé." : "Ne fermez pas cette fenêtre : la caisse télécharge votre restaurant depuis le serveur."}</p>
              <div className="h-4 overflow-hidden rounded-full bg-stone-200" aria-label="Progression" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={sync.percent}>
                <div className={`h-full rounded-full transition-all duration-500 ${sync.phase === "error" ? "bg-red-500" : "bg-brand"}`} style={{ width: `${sync.percent}%` }} />
              </div>
              <div className="mt-1 flex justify-between text-sm text-stone-600">
                <span>{sync.label}</span>
                <span className="font-semibold">{sync.percent} %</span>
              </div>
              <ul className="mt-3 space-y-1 text-sm">
                {[["Réglages du restaurant", 20], ["Comptes de l'équipe", 35], ["Menu, stock et données du serveur", 100]].map(([t, at]) => (
                  <li key={t as string} className={sync.percent >= (at as number) ? "text-emerald-700" : "text-stone-400"}>
                    {sync.percent >= (at as number) ? "✓" : "○"} {t}
                  </li>
                ))}
              </ul>
              {sync.phase === "error" && (
                <>
                  <ErrorBanner error={sync.error} />
                  <div className="mt-3 flex gap-2">
                    <Btn className="flex-1" onClick={() => (setSync({ ...sync, phase: "running", error: null }), void api("/setup/sync/retry", { body: {} }).catch(() => undefined))}>
                      Réessayer
                    </Btn>
                    <Btn tone="primary" className="flex-1" onClick={onDone}>
                      Continuer quand même
                    </Btn>
                  </div>
                </>
              )}
            </div>
          )}

          {step === "restoring" && (
            <div className="py-6 text-center" role="status" data-testid="setup-restoring">
              <h1 className="mb-2 text-2xl font-bold">Restauration en cours…</h1>
              <p className="text-stone-600">Les données sont remplacées puis la caisse redémarre. Ne fermez pas cette fenêtre.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
