/**
 * Plein écran du poste caisse (programme Windows). La fenêtre démarre en plein écran ; le gérant peut en sortir (F11 ou bouton) pour
 * utiliser une fenêtre normale (réduire, déplacer), et y retourner. Hors programme Windows (navigateur, PWA), ces fonctions ne font rien.
 */
type Ipc = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
export const ipc = (): Ipc | undefined => (window as unknown as { __TAURI_INTERNALS__?: Ipc }).__TAURI_INTERNALS__;

export const inDesktopApp = () => typeof ipc()?.invoke === "function";
export const isFullscreen = async () => Boolean(await ipc()!.invoke("plugin:window|is_fullscreen", { label: "main" }));
export const setFullscreen = (value: boolean) => ipc()!.invoke("plugin:window|set_fullscreen", { label: "main", value }).then(() => undefined);
export const toggleFullscreen = async () => {
  const next = !(await isFullscreen());
  await setFullscreen(next);
  return next;
};

/** Ferme vraiment la fenêtre du poste caisse (après confirmation éventuelle : la demande de fermeture est interceptée par le programme). */
export const quitApp = () => ipc()!.invoke("plugin:window|destroy", { label: "main" }).then(() => undefined);
