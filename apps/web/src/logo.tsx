import { useSyncExternalStore } from "react";

/** Logo de l'établissement : image téléversée par le gérant, sinon le logo Dr. Food par défaut. */
const KEY = "customLogo";
let current = (() => {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
})();
const subs = new Set<() => void>();

export function setCustomLogo(logo: string | undefined): void {
  const next = logo ?? "";
  if (next === current) return;
  current = next;
  try {
    if (next) localStorage.setItem(KEY, next);
    else localStorage.removeItem(KEY);
  } catch {
    /* stockage plein ou refusé : le logo reste valable pour cette page */
  }
  subs.forEach((f) => f());
}

const useCustom = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => current,
  );

export function Logo({ variant = "full", alt = "Dr. Food", className }: { variant?: "full" | "header"; alt?: string; className?: string }) {
  const custom = useCustom();
  return <img src={custom || (variant === "header" ? "/logo-header.png" : "/logo.png")} alt={alt} className={className} />;
}

/** Réduit une image choisie à 400 px de large au plus (PNG, fond transparent conservé) pour rester léger. */
export async function resizeLogo(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Choisissez une image PNG, JPG ou WebP");
  if (file.size > 5_000_000) throw new Error("Image trop lourde (5 Mo maximum)");
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 400 / bmp.width);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  let out = c.toDataURL("image/png");
  if (out.length > 190_000) out = c.toDataURL("image/jpeg", 0.85); // PNG trop lourd (photo) : JPG
  if (out.length > 190_000) throw new Error("Image trop détaillée : choisissez un logo plus simple");
  return out;
}
