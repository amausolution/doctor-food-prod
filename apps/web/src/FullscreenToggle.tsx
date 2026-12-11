import { useEffect, useState } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { inDesktopApp, isFullscreen, toggleFullscreen } from "./fullscreen";

/** État du plein écran + touche F11 (poste caisse seulement). */
export function useFullscreen() {
  const [on, setOn] = useState<boolean | null>(null);
  const available = inDesktopApp();
  useEffect(() => {
    if (!available) return;
    void isFullscreen().then(setOn, () => setOn(null));
    const key = (e: KeyboardEvent) => {
      if (e.key !== "F11") return;
      e.preventDefault();
      void toggleFullscreen().then(setOn, () => undefined);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [available]);
  const toggle = () => toggleFullscreen().then(setOn, () => undefined);
  return { available, on, toggle };
}

/** Petit bouton rond (écran de connexion, etc.). */
export function FullscreenButton({ className = "" }: { className?: string }) {
  const { available, on, toggle } = useFullscreen();
  if (!available || on === null) return null;
  const label = on ? "Quitter le plein écran (F11)" : "Passer en plein écran (F11)";
  return (
    <button type="button" aria-label={label} title={label} onClick={() => void toggle()} className={`flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 ${className}`}>
      {on ? <Minimize2 size={20} aria-hidden /> : <Maximize2 size={20} aria-hidden />}
    </button>
  );
}
