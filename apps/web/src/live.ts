import { useEffect, useRef } from "react";
import { remoteConfig } from "./remote";
import { session } from "./api";

/**
 * Temps réel : le serveur de la caisse pousse « change » dès qu'une commande, un statut ou une rupture bouge.
 * Une seule connexion est partagée par tous les écrans (le navigateur limite les connexions par site).
 * L'actualisation périodique de chaque écran reste en secours (réseau coupé, site distant).
 */
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function connect() {
  const ctl = new AbortController();
  let off = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(() => listeners.forEach((l) => l()), 80); // regroupe les rafales
  };
  void (async () => {
    while (!off) {
      try {
        const headers: Record<string, string> = { "x-launch-token": localStorage.getItem("launchToken") ?? "" };
        const s = session.get();
        if (s) headers["x-session"] = s;
        const res = await fetch("/api/events", { headers, signal: ctl.signal });
        if (!res.ok || !res.body) throw new Error("flux indisponible");
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          const parts = buf.split("\n\n");
          buf = parts.pop() ?? "";
          if (parts.some((p) => p.includes("data: change"))) fire();
        }
      } catch {
        /* coupure : on retente */
      }
      if (!off) await new Promise((r) => setTimeout(r, 2000));
    }
  })();
  return () => {
    off = true;
    clearTimeout(timer);
    ctl.abort();
  };
}

export function useLive(onChange: () => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    if (remoteConfig()) return; // site distant : instantanés périodiques
    const l = () => cb.current();
    listeners.add(l);
    stop ??= connect();
    return () => {
      listeners.delete(l);
      if (!listeners.size) {
        stop?.();
        stop = null;
      }
    };
  }, []);
}
