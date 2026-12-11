import { useEffect, useRef, useState } from "react";
import { Logo } from "./logo";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { Bell, ScrollText, Download, Maximize2, Minimize2, Cloud, Activity, ShoppingBasket, ArrowLeftRight, ChevronDown, ChefHat, ClipboardCheck, Clock, FileText, Inbox, LayoutDashboard, Lock, LogOut, MoreHorizontal, RotateCcw, Package, Phone, Printer, Receipt, ReceiptText, Settings, ShoppingCart, Tablet, Truck, User, UtensilsCrossed, Users, Wallet, X } from "lucide-react";
import { useApp } from "./App";
import { CloudDialog } from "./pages/Cloud";
import { useFullscreen } from "./FullscreenToggle";
import { inDesktopApp } from "./fullscreen";
import { UpdatesCard } from "./updates";
import { Btn, ErrorBanner, Modal, PoweredBy, errMsg } from "./ui";
import { api } from "./api";
import { LanDialog, MovementDialog, NoSaleDialog, PrinterDialog, XReportDialog } from "./pages/Dialogs";
import { NotificationBell } from "./Notifications";

const linkBase = "flex h-11 items-center rounded-[10px] px-3 text-[14.5px] font-semibold no-underline transition whitespace-nowrap";

function Clock24({ tz }: { tz: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return <>{now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: tz })}</>;
}

/** En-tête commun (maquette Dr. Food) : logo, slogan, navigation, caissier, heure, commandes en attente. */
export function Header() {
  const { state, refresh, logout, lock } = useApp();
  const nav = useNavigate();
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<"x" | "printer" | "movement" | "nosale" | "lan" | "cloud" | "update" | "reset" | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const fs = useFullscreen();

  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setMenu(false);
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const role = state.user.role;
  const remote = state.mode === "remote";
  const caisseOk = state.mode !== "pwa" && !remote && (role === "cashier" || role === "manager" || role === "admin");
  const canSettings = state.mode !== "desktop" && (role === "manager" || role === "admin"); // en ligne aussi : les réglages sont enregistrés sur le serveur
  const open = Boolean(state.session);

  const links: { to: string; label: string; end?: boolean }[] = [];
  if (caisseOk && open) {
    links.push({ to: "/caisse", label: "Prise de commande", end: true }, { to: "/caisse/telephone", label: "Commande téléphone" }, { to: "/caisse/livraisons", label: "Livraisons" }, { to: "/caisse/tickets", label: "Tickets" }, { to: "/caisse/stock", label: "Stock" }, { to: "/caisse/achats", label: "Achats" }, { to: "/caisse/fermeture", label: "Fermer la caisse" });
  } else if (caisseOk) {
    links.push({ to: "/caisse", label: "Caisse", end: true });
  }
  if (state.mode !== "desktop" && role === "kitchen") links.push({ to: "/cuisine", label: "Cuisine" }); // écran de cuisine retiré : seuls d'anciens comptes cuisine y arrivent encore
  if (state.mode !== "desktop" && (role === "manager" || role === "admin" || role === "accountant")) links.push({ to: "/gestion", label: "Gestion" });

  // dans Gestion, le menu de gauche suffit : en haut on ne garde que les retours vers la caisse et la cuisine
  const inGestion = useLocation().pathname.startsWith("/gestion");
  const topLinks = inGestion ? links.filter((l) => l.to === "/cuisine" || l.to === "/caisse" || l.to === "/gestion" || l.label === "Prise de commande").map((l) => (l.label === "Prise de commande" ? { ...l, label: "Caisse" } : l)) : links;

  const item = "flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[14px] font-semibold hover:bg-ground";

  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-ink px-3 py-2 text-white md:px-5" style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top))" }}>
      <div className="flex items-center gap-3">
        <Logo variant="header" className="block h-10 w-auto md:h-12" />
        <div className="hidden flex-col gap-0.5 border-l border-charcoal-3 pl-3 md:flex">
          <div className="font-display text-[15px] font-semibold text-bun">Votre ordonnance gourmande</div>
          <div className="text-[13px] text-zinc-300">
            {state.deviceName}
            {caisseOk ? " · Comptoir" : ""}
          </div>
        </div>
      </div>

      {topLinks.length > 0 && (
        <nav aria-label="Navigation" className="hidden flex-wrap gap-1 lg:flex">
          {topLinks.map((l) => (
            <NavLink key={l.to} to={l.to} {...(l.end ? { end: true } : {})} className={({ isActive }) => `${linkBase} ${isActive ? "bg-charcoal-3 text-white" : "text-zinc-300 hover:bg-charcoal-2"}`}>
              {l.label}
            </NavLink>
          ))}
        </nav>
      )}

      <div className="flex items-center gap-x-3 gap-y-2 text-[14px] text-zinc-300 lg:flex-wrap lg:gap-x-5">
        {caisseOk && !open && (
          <span className="flex items-center gap-2 rounded-full bg-charcoal-2 px-3 py-1.5 font-semibold text-white">
            <Lock size={16} aria-hidden /> Caisse fermée
          </span>
        )}
        {state.mode !== "desktop" && (role === "manager" || role === "admin") && <NotificationBell />}
        {state.mode === "desktop" && (
          <span className="flex items-center gap-2">
            <User size={18} aria-hidden />
            <span className="sr-only">Caissier :</span>
            <strong className="font-semibold text-white">{state.user.name}</strong>
          </span>
        )}
        <span className="hidden items-center gap-2 lg:flex">
          <Clock size={18} aria-hidden />
          <strong className="font-semibold text-white">
            <Clock24 tz={state.timeZone} />
          </strong>
        </span>
        {caisseOk && open && state.pendingClosures > 0 && (
          <button type="button" onClick={() => nav("/caisse/fermetures")} className="rounded-full bg-[#FEF3C7] px-3 py-1.5 font-semibold text-[#78350F] hover:bg-[#FDE68A]">
            {state.pendingClosures} fermeture{state.pendingClosures > 1 ? "s" : ""} à valider
          </button>
        )}
        {caisseOk && (
          <div ref={ref} className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} className="flex h-10 items-center gap-1.5 rounded-[10px] border border-charcoal-3 px-3 font-semibold text-white hover:bg-charcoal-2">
              Caisse <ChevronDown size={16} aria-hidden />
            </button>
            {menu && (
              <div role="menu" className="absolute right-0 top-12 z-50 w-64 rounded-xl bg-white p-1.5 text-ink shadow-xl ring-1 ring-line">
                {open && (
                  <>
                <button role="menuitem" className={item} onClick={() => (setMenu(false), setDialog("x"))}>
                  <FileText size={18} aria-hidden /> Rapport X (point en cours)
                </button>
                <button role="menuitem" className={item} onClick={() => (setMenu(false), setDialog("movement"))}>
                  <ArrowLeftRight size={18} aria-hidden /> Entrée / sortie d'espèces
                </button>
                <button role="menuitem" className={item} onClick={() => (setMenu(false), setDialog("nosale"))}>
                  <Inbox size={18} aria-hidden /> Ouvrir le tiroir sans vente
                </button>
                  </>
                )}
                <button role="menuitem" className={item} onClick={() => (setMenu(false), setDialog("printer"))}>
                  <Printer size={18} aria-hidden /> Imprimante et tiroir
                </button>
                {fs.available && fs.on !== null && (
                  <button role="menuitem" className={item} onClick={() => (setMenu(false), void fs.toggle())}>
                    {fs.on ? <Minimize2 size={18} aria-hidden /> : <Maximize2 size={18} aria-hidden />} {fs.on ? "Quitter le plein écran (F11)" : "Passer en plein écran (F11)"}
                  </button>
                )}
                {(role === "manager" || role === "admin") && (
                  <button role="menuitem" className={item} onClick={() => (setMenu(false), setDialog("cloud"))}>
                    <Cloud size={18} aria-hidden /> Sauvegarde en ligne
                  </button>
                )}
                {role === "admin" && (
                  <button role="menuitem" className={`${item} text-red-700`} onClick={() => (setMenu(false), setDialog("reset"))}>
                    <RotateCcw size={18} aria-hidden /> Repartir de zéro (production)
                  </button>
                )}
                {(role === "manager" || role === "admin") && inDesktopApp() && (
                  <button role="menuitem" className={item} onClick={() => (setMenu(false), setDialog("update"))}>
                    <Download size={18} aria-hidden /> Version et mises à jour
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {state.mode === "remote" && (
          <button type="button" aria-label="Mon compte" title="Mon compte : identifiant et mot de passe" onClick={() => nav("/gestion/compte")} className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-charcoal-3 text-white hover:bg-charcoal-2">
            <User size={20} aria-hidden />
          </button>
        )}
        {canSettings && (
          <button type="button" aria-label="Réglages" onClick={() => nav("/gestion/reglages")} className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-charcoal-3 text-white hover:bg-charcoal-2 lg:hidden">
            <Settings size={20} aria-hidden />
          </button>
        )}
        {state.mode === "remote" ? (
          <button type="button" aria-label="Se déconnecter" title="Se déconnecter" onClick={() => void logout()} className="flex h-10 items-center gap-2 rounded-[10px] border border-charcoal-3 px-3 font-semibold text-white hover:bg-charcoal-2">
            <LogOut size={18} aria-hidden /> <span className="hidden sm:inline">Se déconnecter</span>
          </button>
        ) : (
          <button type="button" onClick={() => lock()} className="hidden h-10 rounded-[10px] border border-charcoal-3 px-3 font-semibold text-white hover:bg-charcoal-2 lg:block">
            Verrouiller
          </button>
        )}
      </div>

      {dialog === "cloud" && <CloudDialog onClose={() => setDialog(null)} />}
      {dialog === "reset" && <ResetLocalDialog onClose={() => setDialog(null)} />}
      {dialog === "update" && (
        <Modal title="Version et mises à jour" onClose={() => setDialog(null)}>
          <UpdatesCard />
          <PoweredBy className="mt-4" />
        </Modal>
      )}
      {dialog === "lan" && <LanDialog onClose={() => setDialog(null)} />}
      {dialog === "x" && <XReportDialog onClose={() => setDialog(null)} />}
      {dialog === "printer" && <PrinterDialog onClose={() => setDialog(null)} />}
      {dialog === "movement" && <MovementDialog onClose={() => setDialog(null)} onDone={() => (setDialog(null), void refresh())} />}
      {dialog === "nosale" && <NoSaleDialog onClose={() => setDialog(null)} onDone={() => (setDialog(null), void refresh())} />}
    </header>
  );
}

interface NavItem {
  to: string;
  label: string;
  icon: typeof Lock;
  end?: boolean;
  main?: boolean;
  badge?: number;
}

/** Entrées de navigation du téléphone : les principales en bas, le reste sous « Plus » (les réglages sont dans la barre du haut). */
function mobileItems(state: ReturnType<typeof useApp>["state"]): NavItem[] {
  const role = state.user.role;
  const items: NavItem[] = [];
  const remote = state.mode === "remote";
  const caisseOk = state.mode !== "pwa" && !remote && (role === "cashier" || role === "manager" || role === "admin");
  if (caisseOk && state.session) {
    items.push(
      { to: "/caisse", label: "Commande", icon: ShoppingCart, end: true, main: true },
      { to: "/caisse/telephone", label: "Téléphone", icon: Phone, main: true },
      { to: "/caisse/livraisons", label: "Livraisons", icon: Truck, main: true },
      { to: "/caisse/tickets", label: "Tickets", icon: Receipt, main: true },
      { to: "/caisse/stock", label: "Stock", icon: Package },
      { to: "/caisse/achats", label: "Achats", icon: ShoppingBasket },
      { to: "/caisse/fermeture", label: "Fermer la caisse", icon: Wallet },
    );
  } else if (caisseOk) items.push({ to: "/caisse", label: "Caisse", icon: Wallet, end: true, main: true });
  const gestion = state.mode !== "desktop" && (role === "manager" || role === "admin" || role === "accountant");
  if (gestion) {
    items.push(
      { to: "/gestion", label: "Accueil", icon: LayoutDashboard, end: true, main: true },
      { to: "/gestion/direct", label: "Direct", icon: Activity, main: true },
      { to: "/gestion/tickets", label: "Ventes", icon: Receipt, main: true },
      { to: "/gestion/stock", label: "Stock", icon: Package, main: true },
      { to: "/gestion/fermetures", label: "Caisse", icon: ClipboardCheck, badge: state.pendingClosures + (state.pendingApprovals ?? 0) },
      { to: "/gestion/sessions", label: "Sessions", icon: Clock },
      { to: "/gestion/achats", label: "Achats", icon: ShoppingBasket },
      { to: "/gestion/fournisseurs", label: "Fournisseurs", icon: Truck },
      { to: "/gestion/notifications", label: "Notifications", icon: Bell },
      { to: "/gestion/journal", label: "Journal d'activité", icon: ScrollText },
      ...(remote ? (role === "admin" || role === "manager" ? [{ to: "/gestion/menu", label: "Menu", icon: UtensilsCrossed }, { to: "/gestion/equipe", label: "Équipe", icon: Users }] : []) : [{ to: "/gestion/menu", label: "Menu", icon: UtensilsCrossed }, { to: "/gestion/equipe", label: "Équipe", icon: Users }]),
      ...(remote && role === "admin" ? [{ to: "/gestion/appareils", label: "Appareils", icon: Tablet }] : []),
      { to: "/gestion/mobile", label: "Mobile money", icon: Wallet },
      ...(remote ? [{ to: "/gestion/compte", label: "Mon compte", icon: User }] : []),
    );
  }
  if (state.mode !== "desktop" && role === "kitchen") items.push({ to: "/cuisine", label: "Cuisine", icon: ChefHat, main: true });
  return items;
}

/** Barre du bas sur téléphone : boutons principaux + « Plus ». Invisible sur ordinateur et quand il n'y a qu'un seul écran. */
export function BottomNav() {
  const { state, logout } = useApp();
  const [more, setMore] = useState(false);
  const loc = useLocation();
  useEffect(() => setMore(false), [loc.pathname]);
  const items = mobileItems(state);
  if (items.length < 2) return null;
  const main = items.filter((i) => i.main).slice(0, 4);
  const rest = items.filter((i) => !main.includes(i));
  const cell = "relative flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold";
  return (
    <>
      <nav aria-label="Navigation principale" className="flex shrink-0 border-t border-line bg-white lg:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
        {main.map((i) => (
          <NavLink key={i.to} to={i.to} {...(i.end ? { end: true } : {})} className={({ isActive }) => `${cell} ${isActive ? "text-brand" : "text-stone-500"}`}>
            <i.icon size={22} aria-hidden />
            {i.label}
            {i.badge ? <span className="absolute right-[22%] top-1.5 min-w-[18px] rounded-full bg-brand px-1 text-center text-[11px] leading-[18px] text-white">{i.badge}</span> : null}
          </NavLink>
        ))}
        <button type="button" aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(!more)} className={`${cell} ${more ? "text-brand" : "text-stone-500"}`}>
          <MoreHorizontal size={22} aria-hidden />
          Plus
        </button>
      </nav>
      {more && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-label="Plus">
          <button type="button" aria-label="Fermer" className="absolute inset-0 bg-black/40" onClick={() => setMore(false)} />
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl bg-white p-3 pb-6 shadow-2xl">
            <div className="mb-1 flex items-center justify-between px-2">
              <span className="font-semibold">Plus</span>
              <button type="button" aria-label="Fermer le menu" onClick={() => setMore(false)} className="rounded-lg p-2 text-stone-500">
                <X size={20} aria-hidden />
              </button>
            </div>
            {rest.map((i) => (
              <NavLink key={i.to} to={i.to} className="flex min-h-12 items-center gap-3 rounded-xl px-3 font-semibold hover:bg-ground">
                <i.icon size={20} aria-hidden /> {i.label}
              </NavLink>
            ))}
            <button type="button" onClick={() => void logout()} className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3 font-semibold hover:bg-ground">
              {state.mode === "remote" ? <LogOut size={20} aria-hidden /> : <Lock size={20} aria-hidden />} {state.mode === "remote" ? "Se déconnecter" : "Verrouiller"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Remise à zéro de la caisse avant la production : ventes, sessions, stock, achats, clients et équipe repartent de zéro. */
function ResetLocalDialog({ onClose }: { onClose: () => void }) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/admin/reset-local", { body: { confirm } });
      setDone(true);
      // la caisse redémarre neuve : on revient à l'accueil (assistant d'installation)
      setTimeout(() => location.assign(`/${location.search}`), 4000);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  };
  return (
    <Modal title="Repartir de zéro" onClose={done ? undefined : onClose}>
      {done ? (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 font-semibold text-emerald-800">
          Caisse remise à zéro. Elle redémarre sur l'assistant d'installation : connectez-la au serveur avec un code d'appairage (Gestion en ligne › Appareils).
        </p>
      ) : (
        <div className="space-y-3 text-sm">
          <p>
            Avant de commencer pour de vrai : <b>toutes les ventes, sessions, Z, stock, achats, fournisseurs, clients et comptes de cette caisse sont effacés</b>. La caisse redémarre neuve, puis reprend depuis le serveur l'équipe, les réglages et le menu (s'il a été gardé en ligne).
          </p>
          <p className="text-stone-600">L'ancienne base est gardée à côté sur ce PC (rien n'est détruit). Faites d'abord la remise à zéro du serveur (Gestion en ligne › Réglages, case « Garder le menu » décochée pour un menu vide), sinon la caisse récupère l'ancien menu en se reconnectant.</p>
          <label className="block font-medium">
            Tapez REMISE A ZERO pour confirmer
            <input className="mt-1 w-full rounded-lg border p-2" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <ErrorBanner error={err} />
          <div className="flex gap-2">
            <Btn tone="danger" className="flex-1" disabled={busy || confirm.trim() !== "REMISE A ZERO"} onClick={() => void go()}>
              Tout effacer et repartir de zéro
            </Btn>
            <Btn className="flex-1" onClick={onClose}>
              Annuler
            </Btn>
          </div>
        </div>
      )}
    </Modal>
  );
}
