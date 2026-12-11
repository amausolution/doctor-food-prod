import { useState } from "react";
import { CircleAlert, CircleCheck, TriangleAlert, X } from "lucide-react";
import { api } from "../api";
import { Btn, ErrorBanner, errMsg } from "../ui";
import { useLoad } from "./Monitor";

/** Écran des notifications : toutes celles de la personne connectée, avec filtres. « Vider » ne vide que SES notifications. */

interface Notice {
  id: string;
  kind: string;
  severity: "info" | "warning" | "alert";
  title: string;
  body: string;
  at: string;
}
const ICON = { alert: CircleAlert, warning: TriangleAlert, info: CircleCheck };
const TONE = { alert: "text-red-600", warning: "text-amber-600", info: "text-emerald-600" };
const SEV: [string, string][] = [
  ["all", "Toutes"],
  ["alert", "Alertes"],
  ["warning", "À valider"],
  ["info", "Infos"],
];
const hm = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Dakar" });

export function NotificationsPage() {
  const { data, error, reload } = useLoad<{ notifications: Notice[] }>("/manager/notifications");
  const [sev, setSev] = useState("all");
  const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setErr(null);
      void reload();
      window.dispatchEvent(new Event("fastfood:notifications"));
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  if (!data) return <ErrorBanner error={error} />;
  const shown = data.notifications.filter((n) => sev === "all" || n.severity === sev);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Notifications</h1>
        {data.notifications.length > 0 && (
          <div className="ml-auto">
            <Btn
              onClick={() =>
                window.confirm(`Vider vos ${data.notifications.length} notifications ? Les autres gérants gardent les leurs.`) && void act(() => api("/manager/notifications/clear", { body: {} }))
              }
            >
              Tout vider
            </Btn>
          </div>
        )}
      </div>
      <p className="mb-3 text-sm text-stone-500">Vider ou supprimer ne concerne que votre compte : les autres gérants gardent les leurs.</p>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Niveau">
        {SEV.map(([k, t]) => (
          <button key={k} type="button" aria-pressed={sev === k} onClick={() => setSev(k)} className={`rounded-full px-3 py-2 text-sm font-semibold ${sev === k ? "bg-stone-900 text-white" : "bg-white hover:bg-stone-100"}`}>
            {t}
          </button>
        ))}
      </div>
      <ErrorBanner error={error ?? err} />
      <div className="overflow-hidden rounded-xl bg-white shadow-sm" data-testid="notif-page-list">
        {shown.length === 0 && <p className="p-8 text-center text-sm text-stone-500">{data.notifications.length === 0 ? "Aucune notification." : "Aucune notification de ce niveau."}</p>}
        {shown.map((n) => {
          const I = ICON[n.severity];
          return (
            <div key={n.id} data-testid="notif-row" className="flex gap-3 border-t border-stone-100 px-4 py-3 first:border-0">
              <I size={20} className={`mt-0.5 flex-none ${TONE[n.severity]}`} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{n.title}</div>
                {n.body && <div className="text-sm text-stone-600">{n.body}</div>}
                <div className="mt-0.5 text-xs text-stone-500">{hm(n.at)}</div>
              </div>
              <button type="button" aria-label={`Supprimer : ${n.title}`} onClick={() => void act(() => api(`/manager/notifications/${encodeURIComponent(n.id)}/dismiss`, { body: {} }))} className="flex h-10 w-10 flex-none items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700">
                <X size={18} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
