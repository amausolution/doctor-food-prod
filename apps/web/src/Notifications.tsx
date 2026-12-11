import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "./api";
import { useLive } from "./live";
import { ding } from "./pages/Ingredients";

interface Notice {
  id: string;
  kind: string;
  severity: "info" | "warning" | "alert";
  title: string;
  body: string;
  at: string;
}

const SEEN = "fastfood.notifSeen";
const hm = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const ICON = { alert: CircleAlert, warning: TriangleAlert, info: CircleCheck };
const TONE = { alert: "text-red-600", warning: "text-amber-600", info: "text-emerald-600" };

/** Boîte de notifications du gérant : ruptures (produits, ingrédients), ouverture et fermeture de caisse, en temps réel. */
export function NotificationBell() {
  const [list, setList] = useState<Notice[]>([]);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(() => localStorage.getItem(SEEN) ?? "");
  const [toast, setToast] = useState<Notice | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const known = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ notifications: Notice[] }>("/manager/notifications");
      setList(r.notifications);
      const ids = new Set(r.notifications.map((n) => n.id));
      if (known.current) {
        const fresh = r.notifications.filter((n) => !known.current!.has(n.id));
        if (fresh.length) {
          setToast(fresh[0]!);
          if (fresh.some((n) => n.severity !== "info")) ding();
          setTimeout(() => setToast(null), 8000);
        }
      }
      known.current = ids;
    } catch {
      /* hors ligne : on garde la dernière liste */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
  }, [load]);
  useLive(() => void load());
  useEffect(() => {
    const h = () => void load();
    window.addEventListener("fastfood:notifications", h); // vidé ou supprimé depuis l'écran Notifications
    return () => window.removeEventListener("fastfood:notifications", h);
  }, [load]);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const unread = list.filter((n) => n.at > seen).length;
  // le panneau est posé sur l'écran (fixed) et recadré dans la fenêtre : jamais coupé par l'en-tête ni caché derrière le menu
  const [box, setBox] = useState<{ top: number; left: number; width: number }>({ top: 56, left: 8, width: 360 });
  const place = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(380, window.innerWidth - 16);
    setBox({ top: r.bottom + 8, left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)), width });
  };
  useEffect(() => {
    if (!open && !toast) return;
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, toast]);
  // la cloche ne montre que les notifications non lues : celles qui étaient non lues à l'ouverture restent affichées jusqu'à la fermeture
  const [since, setSince] = useState(seen);
  const toggle = () => {
    place();
    if (!open) setSince(seen);
    if (!open && list[0]) {
      localStorage.setItem(SEEN, list[0].at);
      setSeen(list[0].at);
    }
    setOpen(!open);
  };

  return (
    <div ref={ref} className="relative">
      <button type="button" data-testid="notif-bell" aria-label={`Notifications${unread ? `, ${unread} non lue${unread > 1 ? "s" : ""}` : ""}`} aria-expanded={open} onClick={toggle} className="relative flex h-10 w-10 items-center justify-center rounded-[10px] border border-charcoal-3 text-white hover:bg-charcoal-2">
        <Bell size={20} aria-hidden />
        {unread > 0 && (
          <span data-testid="notif-count" className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-[11px] font-bold text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {toast && !open && (
        <div role="status" style={{ top: box.top, left: box.left, width: Math.min(box.width, 288) }} className="fixed z-[100] rounded-xl bg-white p-3 text-left text-ink shadow-xl ring-1 ring-line">
          <div className="text-[14px] font-bold">{toast.title}</div>
          {toast.body && <div className="text-[13px] text-muted">{toast.body}</div>}
        </div>
      )}
      {open && (
        <div role="dialog" aria-label="Notifications" style={{ top: box.top, left: box.left, width: box.width }} className="fixed z-[100] flex max-h-[70vh] flex-col overflow-hidden rounded-xl bg-white text-ink shadow-xl ring-1 ring-line">
          <div className="flex items-center justify-between border-b border-line px-4 py-3 text-[15px] font-bold">
            Notifications
            <Link to="/gestion/notifications" onClick={() => setOpen(false)} className="text-[13px] font-semibold text-brand">
              Tout voir et vider
            </Link>
          </div>
          <ul className="overflow-auto" data-testid="notif-list">
            {!list.some((n) => n.at > since) && <li className="px-4 py-8 text-center text-[14px] text-muted">Aucune nouvelle notification.</li>}
            {list.filter((n) => n.at > since).map((n) => {
              const I = ICON[n.severity];
              return (
                <li key={n.id} className="flex gap-3 border-b border-line px-4 py-3 last:border-0">
                  <I size={20} className={`mt-0.5 flex-none ${TONE[n.severity]}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold">{n.title}</div>
                    {n.body && <div className="text-[13px] text-muted">{n.body}</div>}
                    <div className="mt-0.5 text-[12px] text-stone-500">{hm(n.at)}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
