import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Logo, setCustomLogo } from "./logo";
import { BrowserRouter, HashRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { ApiError, api, session, type AppState, type Operator } from "./api";
import { ApprovalProvider, Avatar, Btn, ErrorBanner, Numpad, PinDots, PoweredBy, errMsg } from "./ui";
import { BottomNav, Header } from "./Header";
import { Caisse } from "./pages/Caisse";
import { Kitchen } from "./pages/Kitchen";
import { Manager } from "./pages/Manager";
import { SetupWizard } from "./pages/Setup";
import { FullscreenButton } from "./FullscreenToggle";
import { inDesktopApp, quitApp } from "./fullscreen";
import { LinkExpired } from "./pages/LinkExpired";
import { KitchenLinkEntry, KitchenPinLogin, RemoteBanner, RemoteLogin } from "./pages/Remote";
import { UpdateBanner } from "./updates";
import { remoteConfig, remoteKitchenLink, remoteSignOut, remoteSignedIn, remoteUser } from "./remote";

interface AppCtx {
  state: AppState;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  /** Verrouille l'écran sans fermer la commande en cours : seul le PIN de la même personne le rouvre. */
  lock: () => void;
}
const Ctx = createContext<AppCtx | null>(null);
export const useApp = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp hors fournisseur");
  return c;
};

const HOME: Record<string, string> = { cashier: "/caisse", kitchen: "/cuisine", manager: "/gestion", admin: "/gestion", accountant: "/gestion" };
const homeFor = (mode: string, role: string) => (mode === "remote" ? (role === "kitchen" ? "/cuisine" : "/gestion") : mode === "desktop" ? "/caisse" : HOME[role] ?? "/caisse");

function Shell() {
  const [state, setState] = useState<AppState | null>(null);
  const [checked, setChecked] = useState(false);
  const [setup, setSetup] = useState<{ needed: boolean; canRestore: boolean } | null>(null);
  const [expired, setExpired] = useState(false);
  const [locked, setLocked] = useState(false);
  const [closeAsk, setCloseAsk] = useState(false);
  const nav = useNavigate();
  const signedIn = state !== null; // l'actualisation périodique démarre dès la connexion (et pas seulement au chargement de la page)
  const stateRef = useRef<AppState | null>(null);
  stateRef.current = state;
  useEffect(() => {
    const h = () => setExpired(true);
    window.addEventListener("link-expired", h);
    return () => window.removeEventListener("link-expired", h);
  }, []);

  // Poste caisse (Windows) : pas de menu clic droit ni d'outils de développement (F12, Ctrl+Maj+I/J/C, Ctrl+U)
  useEffect(() => {
    if (!inDesktopApp()) return;
    const menu = (e: Event) => e.preventDefault();
    const keys = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (e.key === "F12" || (e.ctrlKey && e.shiftKey && ["i", "j", "c"].includes(k)) || (e.ctrlKey && k === "u")) e.preventDefault();
    };
    window.addEventListener("contextmenu", menu);
    window.addEventListener("keydown", keys);
    return () => (window.removeEventListener("contextmenu", menu), window.removeEventListener("keydown", keys));
  }, []);

  // Poste caisse (Windows) : la fenêtre ne se ferme pas d'un coup si la caisse est encore ouverte
  useEffect(() => {
    if (!inDesktopApp()) return;
    const h = () => {
      if (stateRef.current?.session) setCloseAsk(true);
      else void quitApp();
    };
    window.addEventListener("drfood-close-requested", h);
    return () => window.removeEventListener("drfood-close-requested", h);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const st = await api<AppState>("/state");
      setCustomLogo(st.establishment.logo);
      setState(st);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // session expirée en cours de travail : on verrouille l'écran (la commande reste en place) au lieu de tout fermer
        if (stateRef.current && !remoteConfig()) setLocked(true);
        else {
          session.set(null);
          setState(null);
        }
      } else throw e;
    }
  }, []);

  // le logo personnalisé s'affiche dès l'écran de connexion (avant d'avoir un état)
  useEffect(() => {
    if (!remoteConfig()) api<{ logo: string }>("/branding").then((b) => setCustomLogo(b.logo), () => undefined);
  }, []);

  // première utilisation du poste caisse : l'assistant d'installation précède tout
  useEffect(() => {
    api<{ needed: boolean; canRestore: boolean }>("/setup").then(setSetup, () => setSetup({ needed: false, canRestore: false }));
  }, []);

  useEffect(() => {
    if (remoteConfig() ? !remoteSignedIn() : !session.get()) return setChecked(true);
    refresh().finally(() => setChecked(true));
    // l'état (fermetures à valider, commandes en attente…) peut changer ailleurs, par exemple depuis la PWA
    const t = setInterval(() => void refresh().catch(() => undefined), 10_000);
    return () => clearInterval(t);
  }, [refresh, signedIn]);

  // PWA (gestion et cuisine) : l'interface reste ouvrable hors ligne. Le poste caisse (Tauri) n'en a pas besoin.
  useEffect(() => {
    if (state && state.mode !== "desktop" && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, [state?.mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Une session expirée (inactivité) renvoie à l'écran PIN.
  useEffect(() => {
    const h = (ev: PromiseRejectionEvent) => {
      if (ev.reason instanceof ApiError && ev.reason.code === "NOT_LOGGED_IN") {
        if (stateRef.current && !remoteConfig()) return setLocked(true);
        session.set(null);
        setState(null);
        nav("/");
      }
    };
    window.addEventListener("unhandledrejection", h);
    return () => window.removeEventListener("unhandledrejection", h);
  }, [nav]);

  const logout = useCallback(async () => {
    if (remoteConfig()) remoteSignOut();
    await api("/logout", { method: "POST", body: {} }).catch(() => undefined);
    session.set(null);
    setState(null);
    nav("/");
  }, [nav]);

  if (expired) return <LinkExpired />;
  if (!checked || !setup) return <div className="p-8 text-stone-500">Chargement…</div>;
  if (setup.needed) return <SetupWizard canRestore={setup.canRestore} onDone={() => setSetup({ needed: false, canRestore: false })} />;
  // tablette de cuisine : le lien généré par le gérant ouvre directement l'écran de cuisine, sans identifiant
  const kitchenLink = remoteConfig() ? /^#\/k\/([A-Za-z0-9._-]{10,200})$/.exec(location.hash)?.[1] : undefined;
  if (kitchenLink)
    return (
      <KitchenLinkEntry
        token={kitchenLink}
        onDone={async () => {
          await refresh();
          nav("/cuisine", { replace: true });
        }}
      />
    );
  if (!state && remoteConfig() && location.hash.startsWith("#/cuisine"))
    return (
      <KitchenPinLogin
        onDone={async () => {
          await refresh();
          nav("/cuisine", { replace: true });
        }}
      />
    );
  if (!state && remoteConfig())
    return (
      <RemoteLogin
        onDone={async () => {
          await refresh();
          nav(remoteUser()?.role === "kitchen" ? "/cuisine" : "/gestion");
        }}
      />
    );
  if (!state)
    return (
      <Login
        onDone={async (u) => {
          await refresh();
          nav(homeFor((await api<AppState>("/state")).mode, u.role));
        }}
      />
    );

  const role = state.user.role;

  return (
    <Ctx.Provider value={{ state, refresh, logout, lock: () => setLocked(true) }}>
      <ApprovalProvider>
        <div className="flex h-full flex-col">
          <Header />
          {state.mode === "remote" && role !== "kitchen" && <RemoteBanner />}
          {state.mode !== "remote" && <UpdateBanner />}
          <PullToRefresh>
            <Routes>
              {/* chaque application n'expose que ses écrans : le poste caisse n'a ni cuisine ni gestion, la PWA n'a pas de caisse */}
              {state.mode !== "pwa" && state.mode !== "remote" && ["cashier", "manager", "admin"].includes(role) && <Route path="/caisse/*" element={<Caisse />} />}
              {state.mode !== "desktop" && (state.mode !== "remote" || role === "kitchen") && role !== "accountant" && <Route path="/cuisine" element={<Kitchen />} />}
              {state.mode !== "desktop" && ["manager", "admin", "accountant"].includes(role) && <Route path="/gestion/*" element={<Manager />} />}
              <Route path="*" element={<Navigate to={homeFor(state.mode, role)} replace />} />
            </Routes>
          </PullToRefresh>
          <BottomNav />
        </div>
        {closeAsk && (
          <div role="alertdialog" aria-modal="true" aria-label="Caisse non fermée" className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
              <h2 className="text-xl font-bold">La caisse n'est pas fermée</h2>
              <p className="mt-2 text-sm text-stone-600">Une session de caisse est encore ouverte. Si vous quittez maintenant, elle restera ouverte : pensez à la fermer pour faire le comptage et le Z de la journée.</p>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row">
                <Btn tone="primary" className="flex-1" onClick={() => setCloseAsk(false)}>
                  Retourner à la caisse
                </Btn>
                <Btn tone="ghost" className="flex-1" onClick={() => void quitApp()}>
                  Quitter quand même
                </Btn>
              </div>
            </div>
          </div>
        )}
        {locked && (
          <LockScreen
            user={state.user}
            onUnlock={async () => {
              setLocked(false);
              await refresh();
            }}
            onSwitch={() => (setLocked(false), void logout())}
          />
        )}
      </ApprovalProvider>
    </Ctx.Provider>
  );
}

/** Tirer vers le bas depuis le haut d'un écran (téléphone) recharge l'application : le geste natif du navigateur est désactivé. */
function PullToRefresh({ children }: { children: React.ReactNode }) {
  const start = useRef<number | null>(null);
  const [pull, setPull] = useState(0);
  const [loading, setLoading] = useState(false);
  const THRESHOLD = 90; // distance de tirage (après résistance) à atteindre : un simple défilement ne suffit jamais
  const DEAD = 30; // zone morte : en dessous, c'est un défilement normal
  const shown = loading ? 56 : pull > 10 ? Math.min(pull, 100) * 0.6 : 0;
  return (
    <main
      className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden"
      onTouchStart={(e) => {
        // Le geste ne compte que si la page entière ET toute liste défilante touchée sont tout en haut
        let el = e.target as HTMLElement | null;
        let atTop = !loading && e.currentTarget.scrollTop <= 0;
        while (atTop && el && el !== e.currentTarget) {
          if (el.scrollTop > 0) atTop = false;
          el = el.parentElement;
        }
        start.current = atTop ? e.touches[0]!.clientY : null;
      }}
      onTouchMove={(e) => {
        if (start.current === null) return;
        if (e.currentTarget.scrollTop > 0) { // la page a défilé : ce n'est plus un tirage
          start.current = null;
          setPull(0);
          return;
        }
        const d = e.touches[0]!.clientY - start.current - DEAD;
        setPull(d > 0 ? Math.min(d * 0.7, 120) : 0);
      }}
      onTouchEnd={() => {
        if (pull >= THRESHOLD) {
          setLoading(true);
          setTimeout(() => location.reload(), 350); // le temps de voir le spinner
        }
        start.current = null;
        setPull(0);
      }}
    >
      {shown > 0 && (
        <div className="pointer-events-none sticky top-0 z-30 flex h-0 justify-center" aria-hidden={!loading} role={loading ? "status" : undefined} aria-label={loading ? "Actualisation en cours" : undefined}>
          <span
            data-testid="pull-indicator"
            className="mt-2 flex h-10 w-10 items-center justify-center rounded-full bg-white shadow-lg ring-1 ring-black/10 transition-transform"
            style={{ transform: `translateY(${shown - 20}px)`, opacity: loading ? 1 : Math.min(1, pull / THRESHOLD) }}
          >
            <RefreshCw size={20} className={`text-brand ${loading ? "animate-spin" : ""}`} style={loading ? undefined : { transform: `rotate(${pull * 3}deg)` }} />
          </span>
        </div>
      )}
      {children}
    </main>
  );
}

/** Écran de verrouillage : couvre tout, la commande en cours reste dessous, intacte. */
function LockScreen({ user, onUnlock, onSwitch }: { user: Operator; onUnlock: () => Promise<void>; onSwitch: () => void }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; persistent: boolean }>("/login", { body: { userId: user.id, pin } });
      session.set(r.token, r.persistent);
      await onUnlock();
    } catch (e) {
      setError(errMsg(e));
      setPin("");
      setShake((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="dialog" aria-modal="true" aria-label="Caisse verrouillée" className="fixed inset-0 z-[100] overflow-y-auto bg-ink">
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-4">
        <Logo alt="" className="h-28 max-h-[13dvh] w-auto sm:max-h-[26dvh]" />
        <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl">
          <div className="flex items-center gap-3">
            <Avatar name={user.name} size="h-14 w-14 text-xl" />
            <div className="min-w-0">
              <h1 className="text-2xl font-bold leading-tight">Caisse verrouillée</h1>
              <p className="truncate text-sm font-semibold text-stone-500">{user.name}</p>
            </div>
          </div>
          <p className="mb-4 mt-3 text-sm text-stone-600">
            Par sécurité, l'écran s'est verrouillé. <strong>{user.name}</strong>, tapez votre code PIN pour reprendre là où vous étiez : votre commande en cours est conservée. Pensez à refermer le tiroir-caisse.
          </p>
          <div className="mb-3">
            <PinDots length={pin.length} shake={shake > 0} key={shake} />
          </div>
          <Numpad value={pin} onChange={setPin} max={8} digits large />
          <Btn tone="primary" className="mt-3 w-full !py-3.5 text-lg" disabled={pin.length < 4 || busy} onClick={() => void submit()}>
            Déverrouiller
          </Btn>
          <ErrorBanner error={error} />
          <button type="button" onClick={onSwitch} className="mt-3 w-full text-center text-sm font-semibold text-stone-600 hover:text-brand">
            Ce n'est pas moi : changer d'opérateur
          </button>
        </div>
        <PoweredBy className="!text-stone-500" />
      </div>
    </div>
  );
}

function Login({ onDone }: { onDone: (u: Operator) => Promise<void> }) {
  const [ops, setOps] = useState<Operator[]>([]);
  const [sel, setSel] = useState<Operator | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const [place, setPlace] = useState("");
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    api<{ operators: Operator[] }>("/operators")
      .then((r) => setOps(r.operators))
      .catch((e) => setError(errMsg(e)));
    api<{ name?: string }>("/branding").then((b) => setPlace(b.name ?? ""), () => undefined);
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const submit = async (p: string) => {
    if (!sel || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string; user: Operator; persistent: boolean }>("/login", { body: { userId: sel.id, pin: p } });
      session.set(r.token, r.persistent);
      await onDone(r.user);
    } catch (e) {
      setError(errMsg(e));
      setPin("");
      setShake((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };

  const ROLE: Record<string, string> = { cashier: "Caissier", manager: "Manager", kitchen: "Cuisine", admin: "Admin", accountant: "Comptable" };

  return (
    <div className="relative h-full overflow-y-auto overflow-x-hidden bg-ink">
     <FullscreenButton className="absolute right-3 top-3 z-10" />
     <div className="flex min-h-full flex-col items-center justify-center gap-3 p-4" style={{ paddingTop: "max(1rem, env(safe-area-inset-top))", paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}>
      <Logo alt="Dr. Food, votre ordonnance gourmande" className={sel ? "h-28 max-h-[13dvh] w-auto sm:max-h-[20dvh]" : "h-48 max-h-[16dvh] w-auto sm:max-h-[40dvh] md:h-64"} />
      <div className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl sm:p-7">
        {!sel ? (
          <>
            <p className="text-sm font-semibold text-stone-400 first-letter:uppercase">
              {now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })} · {now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
            </p>
            <h1 className="mb-1 text-2xl font-bold">Qui êtes-vous ?</h1>
            <p className="mb-4 text-sm text-stone-500">{place ? `${place} : c` : "C"}hoisissez votre nom puis tapez votre code PIN.</p>
            <div className={`grid gap-3 ${ops.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"}`}>
              {ops.map((o) => (
                <button key={o.id} onClick={() => setSel(o)} className="flex items-center gap-3 rounded-2xl border-2 border-stone-200 p-3.5 text-left transition hover:border-brand hover:bg-orange-50 active:scale-[0.98]">
                  <Avatar name={o.name} />
                  <span className="min-w-0">
                    <span className="block truncate text-lg font-bold leading-tight">{o.name}</span>
                    <span className="mt-0.5 inline-block rounded-full bg-stone-100 px-2 py-0.5 text-xs font-bold text-stone-600">{ROLE[o.role] ?? o.role}</span>
                  </span>
                </button>
              ))}
            </div>
            {ops.length > 0 && !ops.some((o) => o.role === "manager" || o.role === "admin") && (
              <p className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900" role="note">
                Aucun gérant ni administrateur n'a de code PIN sur ce poste. Dans la PWA, page « Équipe », ajoutez-le avec l'accès « Poste caisse » : il apparaîtra ici en quelques secondes.
              </p>
            )}
          </>
        ) : (
          <>
            <div className="mb-4 flex items-center gap-3">
              <Avatar name={sel.name} size="h-14 w-14 text-xl" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xl font-bold leading-tight">{sel.name}</div>
                <div className="text-sm font-semibold text-stone-500">{ROLE[sel.role] ?? sel.role}</div>
              </div>
              <Btn tone="ghost" className="!py-1" onClick={() => (setSel(null), setPin(""), setError(null))}>
                Changer
              </Btn>
            </div>
            <div className="mb-3 [@media(max-height:760px)]:mb-2">
              <PinDots length={pin.length} shake={shake > 0} key={shake} />
            </div>
            <Numpad value={pin} onChange={setPin} max={8} digits large />
            <Btn tone="primary" className="mt-3 w-full !py-3.5 text-lg" disabled={pin.length < 4 || busy} onClick={() => void submit(pin)}>
              Entrer
            </Btn>
          </>
        )}
        <ErrorBanner error={error} />
      </div>
      <PoweredBy className="!text-stone-500" />
     </div>
    </div>
  );
}

export function App() {
  // Site en ligne : adresses « /#/gestion », le serveur web ne reçoit jamais que « / » (l'actualisation ne peut pas donner de 404).
  const Router = remoteConfig() ? HashRouter : BrowserRouter;
  return (
    <Router>
      <Shell />
    </Router>
  );
}
