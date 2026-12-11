import { WifiOff } from "lucide-react";
import { Logo } from "../logo";
import { useState } from "react";
import { Btn, ErrorBanner } from "../ui";

/** Le jeton du lien n'est plus accepté (la caisse a été relancée, ou ce lien est ancien). Explication simple, sans jargon. */
export function LinkExpired() {
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const pair = async () => {
    try {
      const r = await fetch("/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
      const d = (await r.json().catch(() => null)) as { token?: string; error?: { message?: string } } | null;
      if (!r.ok || !d?.token) throw new Error(d?.error?.message ?? "Code refusé");
      localStorage.setItem("launchToken", d.token);
      location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Code refusé");
    }
  };
  return (
    <div className="h-full overflow-y-auto bg-ink" data-testid="link-expired">
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-4">
        <Logo className="h-32 max-h-[16dvh] w-auto" />
        <div className="w-full max-w-md rounded-2xl bg-white p-6 text-ink shadow-2xl">
          <div className="mb-3 flex items-center gap-3">
            <WifiOff size={28} aria-hidden className="shrink-0 text-brand" />
            <h1 className="text-xl font-bold">Connexion à la caisse perdue</h1>
          </div>
          <p className="mb-3 text-stone-700">La caisse a été redémarrée, ou ce lien n'est plus valable. Vos données ne sont pas perdues.</p>
          <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-stone-700">
            <li>Appuyez sur « Réessayer ».</li>
            <li>Si le message revient : sur le PC de la caisse, demandez le lien ou le QR code de la gestion, et ouvrez-le sur ce téléphone.</li>
            <li>Vérifiez que le téléphone est sur le même Wi-Fi que la caisse.</li>
          </ol>
          <Btn tone="primary" className="w-full" onClick={() => location.reload()}>
            Réessayer
          </Btn>
          {!asking ? (
            <button type="button" className="mt-3 w-full text-center text-sm font-semibold text-brand" onClick={() => setAsking(true)}>
              Saisir le code de connexion
            </button>
          ) : (
            <div className="mt-4 space-y-2" data-testid="pair-form">
              <p className="text-sm text-stone-700">Sur le PC de la caisse : menu Cuisine/tablette (adresse réseau) › « Générer un code ». Tapez-le ici.</p>
              <input inputMode="numeric" aria-label="Code de connexion" maxLength={6} className="w-full rounded-lg border p-3 text-center font-mono text-2xl tracking-[0.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              <ErrorBanner error={error} />
              <Btn tone="primary" className="w-full" disabled={code.length !== 6} onClick={() => void pair()}>
                Connecter ce téléphone
              </Btn>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
