export type TicketStyle = "classic" | "brand" | "compact" | "call" | "frame";

interface Props {
  style: TicketStyle;
  name: string;
  address?: string;
  footer?: string;
  logoGap?: number;
  logoSize?: number;
  /** Vignette : plus petit, pour les cartes de choix du modèle. */
  mini?: boolean;
}

const dash = "-".repeat(32);
const rule = "=".repeat(32);

/** Aperçu à l'écran d'un modèle de ticket (même structure que l'impression thermique, à titre indicatif). */
export function TicketPreview({ style, name, address, footer, logoGap = 4, logoSize = 100, mini = false }: Props) {
  const row = (l: string, r: string, strong = false, big = false) => (
    <div className={`flex justify-between gap-2 ${strong ? "font-bold" : ""} ${big ? "text-[1.25em] leading-tight" : ""}`}>
      <span>{l}</span>
      <span>{r}</span>
    </div>
  );
  const sep = <div className="overflow-hidden whitespace-nowrap text-stone-500">{dash}</div>;
  const filet = <div className="overflow-hidden whitespace-nowrap font-bold">{rule}</div>;
  const tight = style === "compact";
  const gapPx = Math.round(logoGap * (mini ? 0.5 : 1));
  return (
    <div
      data-testid={`ticket-preview-${style}`}
      aria-label={`Aperçu du modèle ${style}`}
      className={`mx-auto w-full rounded-sm border border-stone-300 bg-white font-mono text-stone-900 shadow-sm ${mini ? "max-w-[170px] p-2 text-[7.5px] leading-[1.25]" : "max-w-[300px] p-4 text-[11.5px] leading-[1.35]"}`}
    >
      {style === "call" && (
        <div className="mb-1 text-center font-black leading-none" style={{ fontSize: mini ? 26 : 52 }}>
          N° 12
        </div>
      )}
      {style === "frame" && filet}
      {style === "brand" && <img src="/logo-ticket.png" alt="" className="mx-auto block h-auto" style={{ width: `${logoSize}%`, marginBottom: gapPx }} />}
      <div className={`text-center ${style === "brand" ? "text-[1.3em] font-black leading-tight" : "font-bold"}`}>{name || "Dr. Food"}</div>
      {address && <div className="text-center text-stone-600">{address}</div>}
      {sep}
      {style === "frame" && filet}
      {row("Ticket T-0042", "N° 12")}
      <div className="text-stone-600">Mer 3 déc. 12:41 · Awa</div>
      {sep}
      {row("2 x Burger classic", "3 400")}
      {row("1 x Frites", "1 000")}
      {row("1 x Coca", "500")}
      {!tight && !mini && <div className="h-1" />}
      {sep}
      {style === "frame" && filet}
      {row("TOTAL FCFA", "4 900", true, style === "brand")}
      {style === "frame" && filet}
      {!mini && (
        <>
          {row("Espèces", "5 000")}
          {row("Rendu", "100")}
          {sep}
          <div className="text-center text-stone-600">{footer || "Merci de votre visite !"}</div>
        </>
      )}
      {!tight && <div className="h-3" />}
    </div>
  );
}
