import { useCallback, useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { useApp } from "./App";
import { Btn } from "./ui";
import { inDesktopApp, ipc } from "./fullscreen";

/**
 * Mises à jour du poste caisse (programme Windows). La vérification, le téléchargement, le contrôle de la signature et l'installation
 * sont faits par le programme ; la page ne fait que demander et afficher l'avancement. Hors programme Windows, rien n'est proposé.
 */
interface Found {
  version: string;
  notes: string | null;
}
interface Progress {
  phase: "idle" | "downloading" | "installing" | "error";
  downloaded: number;
  total: number;
  error: string | null;
}
const call = <T,>(cmd: string): Promise<T> => ipc()!.invoke(cmd) as Promise<T>;
const SIX_HOURS = 6 * 3600_000;

export function useUpdate(auto: boolean) {
  const [version, setVersion] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  const check = useCallback(async () => {
    if (!inDesktopApp()) return;
    setChecking(true);
    try {
      setFound(await call<Found | null>("check_update"));
      setCheckError(null);
      setChecked(true);
    } catch (e) {
      // hors ligne ou serveur injoignable : jamais bloquant
      setCheckError(typeof e === "string" ? e : "Impossible de joindre le serveur de mises à jour");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!inDesktopApp()) return;
    void call<string>("app_version").then(setVersion, () => undefined);
    if (!auto) return;
    const first = setTimeout(() => void check(), 5_000);
    const every = setInterval(() => void check(), SIX_HOURS);
    return () => (clearTimeout(first), clearInterval(every));
  }, [auto, check]);

  const install = async () => {
    setProgress({ phase: "downloading", downloaded: 0, total: 0, error: null });
    timer.current = setInterval(() => void call<Progress>("update_progress").then(setProgress, () => undefined), 500);
    try {
      await call<void>("install_update"); // relance l'application à la fin
    } catch (e) {
      setProgress({ phase: "error", downloaded: 0, total: 0, error: typeof e === "string" ? e : "La mise à jour a échoué" });
    } finally {
      clearInterval(timer.current);
    }
  };
  return { version, found, checking, checked, checkError, progress, check, install };
}

function Bar({ p }: { p: Progress }) {
  const pct = p.phase === "installing" ? 100 : p.total > 0 ? Math.min(100, Math.round((p.downloaded / p.total) * 100)) : 0;
  return (
    <div data-testid="update-progress">
      <div className="h-3 overflow-hidden rounded-full bg-black/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 text-xs">{p.phase === "installing" ? "Installation… la caisse va redémarrer." : `Téléchargement ${pct} %`}</div>
    </div>
  );
}

/** Contenu commun : nouveautés, bouton d'installation (bloqué tant qu'une session de caisse est ouverte), progression, erreur. */
function Offer({ u, session }: { u: ReturnType<typeof useUpdate>; session: boolean }) {
  const busy = u.progress !== null && u.progress.phase !== "error";
  return (
    <div className="space-y-2">
      <div className="font-semibold">Nouvelle version {u.found!.version} disponible</div>
      {u.found!.notes && <p className="whitespace-pre-line text-sm opacity-80">{u.found!.notes}</p>}
      {busy ? (
        <Bar p={u.progress!} />
      ) : (
        <>
          {session && <p className="text-sm font-semibold">Fermez la caisse d'abord : la mise à jour redémarre l'application et ne doit pas couper une vente.</p>}
          {u.progress?.phase === "error" && <p className="text-sm text-red-700">{u.progress.error} L'ancienne version continue de fonctionner.</p>}
          <Btn tone="primary" className="!py-2" disabled={session} onClick={() => void u.install()}>
            <Download size={16} aria-hidden className="mr-2 inline" /> Mettre à jour maintenant
          </Btn>
        </>
      )}
    </div>
  );
}

/** Bandeau sous l'en-tête pour le gérant : visible seulement dans le programme Windows, quand une version plus récente existe. */
export function UpdateBanner() {
  const { state } = useApp();
  const u = useUpdate(true);
  const [later, setLater] = useState<string | null>(() => sessionStorage.getItem("fa-update-later"));
  if (!inDesktopApp() || !state || !["manager", "admin"].includes(state.user.role) || !u.found || later === u.found.version) return null;
  const busy = u.progress !== null && u.progress.phase !== "error";
  return (
    <div role="status" data-testid="update-banner" className="bg-sky-100 px-4 py-3 text-sky-950">
      <div className="mx-auto flex max-w-5xl items-start gap-3">
        <div className="min-w-0 flex-1">
          <Offer u={u} session={state.session !== null} />
        </div>
        {!busy && (
          <button type="button" className="min-h-11 shrink-0 px-2 text-sm font-semibold underline" onClick={() => (sessionStorage.setItem("fa-update-later", u.found!.version), setLater(u.found!.version))}>
            Plus tard
          </button>
        )}
      </div>
    </div>
  );
}

/** Réglages : version installée et recherche manuelle d'une mise à jour. */
export function UpdatesCard() {
  const { state } = useApp();
  const u = useUpdate(false);
  if (!inDesktopApp()) return null;
  return (
    <div data-testid="updates-card" className="space-y-3">
      <div className="text-sm">
        Version installée : <b>{u.version ?? "…"}</b>
      </div>
      {u.found ? (
        <div className="rounded-xl bg-sky-50 p-3 text-sky-950">
          <Offer u={u} session={state?.session != null} />
        </div>
      ) : (
        <>
          <Btn disabled={u.checking} onClick={() => void u.check()}>
            {u.checking ? "Recherche…" : "Rechercher une mise à jour"}
          </Btn>
          {u.checked && !u.checkError && <p className="text-sm text-emerald-700">Vous avez la dernière version.</p>}
          {u.checkError && <p className="text-sm text-stone-600">Impossible de vérifier pour l'instant (pas de connexion ?). Réessayez plus tard.</p>}
        </>
      )}
    </div>
  );
}
