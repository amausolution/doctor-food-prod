import { useCallback, useEffect, useState } from "react";
import { Cloud, CloudOff } from "lucide-react";
import { api } from "../api";
import { Btn, ErrorBanner, FIELD, Modal, errMsg, hhmm, num } from "../ui";

interface Status {
  linked: boolean;
  baseUrl: string | null;
  encrypted?: boolean;
  remote?: { active: boolean; lastPublishAt: string | null; lastError: string | null };
  sync: { pending: number; dead: number; lastError: string | null; clockDriftMs: number | null; driftAlert: boolean } | null;
  lastSyncAt: string | null;
  lastBackup: { at: string; localFile: string | null; bytes: number; cloud: "ok" | "failed" | "not_linked"; error: string | null } | null;
  localBackups: { name: string; bytes: number }[];
  backupDir: string;
}

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  if (m < 1440) return `il y a ${Math.round(m / 60)} h`;
  return `le ${new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} à ${hhmm(iso)}`;
};

/** Sauvegarde et synchronisation en ligne : état, appairage avec le serveur, sauvegarde immédiate. */
export function CloudPanel() {
  const [st, setSt] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState(() => localStorage.getItem("cloudUrl") ?? "");
  const [code, setCode] = useState("");
  const [key, setKey] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setSt(await api<Status>("/cloud/status"));
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load]);
  const run = async (what: string, path: string, body?: unknown) => {
    setBusy(what);
    try {
      const r = await api<{ recoveryKey?: string; key?: string }>(path, { method: "POST", ...(body !== undefined ? { body } : {}) });
      if (r?.recoveryKey ?? r?.key) setKey((r.recoveryKey ?? r.key)!);
      setError(null);
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  if (!st) return <ErrorBanner error={error} />;
  const b = st.lastBackup;
  const bad = !st.linked || b?.cloud === "failed" || (st.sync?.pending ?? 0) > 50;
  return (
    <div className="space-y-3 text-sm" data-testid="cloud-panel">
      <div className={`flex items-start gap-3 rounded-xl p-3 ${st.linked && !bad ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
        {st.linked ? <Cloud size={22} aria-hidden className="mt-0.5 shrink-0" /> : <CloudOff size={22} aria-hidden className="mt-0.5 shrink-0" />}
        <div className="min-w-0">
          <div className="font-bold" data-testid="cloud-state">
            {!st.linked ? "Données uniquement sur ce PC : à relier au serveur" : b?.cloud === "failed" ? "Dernière copie en ligne échouée" : "Copie en ligne active"}
          </div>
          <div className="break-words">
            {st.linked ? `Serveur : ${st.baseUrl}` : "Si ce PC tombe en panne ou est volé, les données seraient perdues. Reliez-le au serveur pour les protéger."}
          </div>
        </div>
      </div>
      <ErrorBanner error={error} />

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-stone-500">Dernière sauvegarde</dt>
        <dd data-testid="cloud-last">{b ? `${ago(b.at)} · ${num(Math.round(b.bytes / 1024))} Ko · ${b.cloud === "ok" ? "copie en ligne ✔" : b.cloud === "failed" ? `en ligne ✘ (${b.error ?? "erreur"})` : "sur ce PC seulement"}` : "aucune"}</dd>
        {st.linked && (
          <>
            <dt className="text-stone-500">Suivi à distance</dt>
            <dd data-testid="cloud-remote">{st.remote?.lastError ? `incident : ${st.remote.lastError}` : st.remote?.lastPublishAt ? `actif · envoyé ${ago(st.remote.lastPublishAt)}` : "en attente du premier envoi"}</dd>
            <dt className="text-stone-500">Synchronisation</dt>
            <dd>
              {st.sync?.pending ? `${st.sync.pending} opération(s) en attente` : "à jour"}
              {st.lastSyncAt ? ` · ${ago(st.lastSyncAt)}` : ""}
              {st.sync?.lastError ? ` · ${st.sync.lastError}` : ""}
            </dd>
          </>
        )}
        {st.sync?.driftAlert && (
          <>
            <dt className="text-stone-500">Horloge</dt>
            <dd className="font-semibold text-red-700">L'heure de ce PC est décalée : corrigez-la.</dd>
          </>
        )}
        <dt className="text-stone-500">Copies sur ce PC</dt>
        <dd className="break-all">
          {st.localBackups.length} (les 14 dernières) · {st.backupDir}
        </dd>
      </dl>

      <div className="flex flex-wrap gap-2">
        <Btn tone="primary" disabled={busy !== null} onClick={() => void run("backup", "/cloud/backup")}>
          {busy === "backup" ? "Sauvegarde…" : "Sauvegarder maintenant"}
        </Btn>
        {st.linked && (
          <>
            <Btn disabled={busy !== null} onClick={() => void run("sync", "/cloud/sync")}>
              {busy === "sync" ? "Synchronisation…" : "Synchroniser"}
            </Btn>
            <Btn tone="ghost" disabled={busy !== null} onClick={() => window.confirm("Délier ce PC du serveur ? Les copies en ligne existantes sont conservées.") && void run("unlink", "/cloud/unlink")}>
              Délier
            </Btn>
          </>
        )}
      </div>

      {st.linked && (
        <div className="space-y-2 rounded-xl border border-stone-200 p-3" data-testid="cloud-encryption">
          <div className="font-semibold">{st.encrypted ? "Copies en ligne chiffrées 🔒" : "Copies en ligne non chiffrées"}</div>
          <p className="text-stone-600">{st.encrypted ? "Le serveur ne peut pas lire vos sauvegardes. Pour restaurer sur un nouveau PC, il faudra la clé de récupération : gardez-la hors de ce PC (papier, coffre)." : "Chiffrez vos sauvegardes : même avec l'accès au serveur, personne ne peut les lire sans votre clé."}</p>
          {key ? (
            <div className="rounded-xl bg-amber-50 p-3 text-center" data-testid="recovery-key">
              <div className="font-mono text-xl font-bold tracking-wider">{key}</div>
              <div className="mt-1 text-xs font-semibold text-amber-900">Notez cette clé maintenant. Sans elle, la copie en ligne est inutilisable.</div>
              <Btn tone="ghost" className="mt-1" onClick={() => setKey(null)}>
                J'ai noté la clé
              </Btn>
            </div>
          ) : st.encrypted ? (
            <Btn disabled={busy !== null} onClick={() => void api<{ key: string }>("/cloud/recovery-key").then((r) => setKey(r.key), (e) => setError(errMsg(e)))}>
              Afficher la clé de récupération
            </Btn>
          ) : (
            <Btn tone="primary" disabled={busy !== null} onClick={() => void run("encrypt", "/cloud/encrypt")}>
              Activer le chiffrement
            </Btn>
          )}
        </div>
      )}

      {!st.linked && (
        <div className="space-y-2 rounded-xl border border-stone-200 p-3">
          <div className="font-semibold">Relier au serveur</div>
          <p className="text-stone-600">
            Sur le serveur, l'administrateur génère un code : <code className="rounded bg-stone-100 px-1">php artisan fastfood:pairing-code pos</code>
            <br />
            Essai sur ce PC (dépôt du projet) : <code className="rounded bg-stone-100 px-1">pnpm cloud:code</code> (ou <code className="rounded bg-stone-100 px-1">pnpm cloud:code --mysql dr-food</code>)
          </p>
          <input aria-label="Adresse du serveur" className={FIELD} inputMode="url" autoCapitalize="none" autoCorrect="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.votredomaine.com" />
          <input aria-label="Code d'appairage" className={`${FIELD} font-mono uppercase tracking-widest`} autoCapitalize="characters" autoCorrect="off" maxLength={9} value={code} onChange={(e) => setCode(e.target.value)} placeholder="CODE À 8 CARACTÈRES" />
          <Btn
            tone="primary"
            className="w-full"
            disabled={busy !== null || code.replace(/[^A-Za-z0-9]/g, "").length < 8 || url.trim().length < 8}
            onClick={() => (localStorage.setItem("cloudUrl", url), void run("pair", "/cloud/pair", { url, code }).then(() => setCode("")))}
          >
            {busy === "pair" ? "Appairage…" : "Relier ce PC"}
          </Btn>
        </div>
      )}
    </div>
  );
}

export function CloudDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Sauvegarde en ligne" onClose={onClose} wide>
      <CloudPanel />
    </Modal>
  );
}
