/** Petites icônes SVG (traits arrondis) : plus lisibles que des émojis, elles prennent la couleur du texte. */
const P: Record<string, React.ReactNode> = {
  printer: (
    <>
      <path d="M6 9V2h12v7" />
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <rect width="12" height="8" x="6" y="14" />
    </>
  ),
  report: (
    <>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" />
    </>
  ),
  swap: <path d="M8 3 4 7l4 4M4 7h16M16 21l4-4-4-4M20 17H4" />,
  drawer: (
    <>
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </>
  ),
  lock: (
    <>
      <rect width="18" height="11" x="3" y="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ),
  power: <path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04" />,
  trash: <path d="M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />,
  chef: <path d="M6 13.9V20h12v-6.1M6 13.9A4 4 0 0 1 7 6a5 5 0 0 1 10 0 4 4 0 0 1 1 7.9" />,
};

export function Icon({ name, className = "h-5 w-5" }: { name: keyof typeof P; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}>
      {P[name]}
    </svg>
  );
}

/** Catégories de la maquette : icône en traits + teinte (fond / encre). Déduites du nom de la catégorie. */
export type CategoryKind = "burgers" | "chawarma" | "poulet" | "accomp" | "boissons" | "desserts" | "autre";

const KINDS: [RegExp, CategoryKind][] = [
  [/burger|pizza|menu/i, "burgers"],
  [/chawarma|fataya|tacos|wrap|sandwich/i, "chawarma"],
  [/poulet|chicken|nugget|ailes|dibi|grillade|brochette|merguez/i, "poulet"],
  [/accomp|frite|alloco|salade/i, "accomp"],
  [/boisson|soda|jus|bissap|eau/i, "boissons"],
  [/dessert|glace|thiakry|beignet/i, "desserts"],
  [/suppl/i, "accomp"],
];
export const categoryKind = (name: string): CategoryKind => KINDS.find(([re]) => re.test(name))?.[1] ?? "autre";

export const TINTS: Record<CategoryKind, { bg: string; fg: string }> = {
  burgers: { bg: "#FFEDD5", fg: "#A81C15" },
  chawarma: { bg: "#FEF3C7", fg: "#92400E" },
  poulet: { bg: "#FEE2E2", fg: "#991B1B" },
  accomp: { bg: "#ECFCCB", fg: "#3F6212" },
  boissons: { bg: "#DBEAFE", fg: "#1E40AF" },
  desserts: { bg: "#FCE7F3", fg: "#9D174D" },
  autre: { bg: "#F5F5F4", fg: "#44403C" },
};

const CAT_PATHS: Record<CategoryKind, React.ReactNode> = {
  burgers: <><path d="M4 11c0-4 3.6-6 8-6s8 2 8 6z" /><path d="M3 14.5h18" /><path d="M5 18h14v.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z" /></>,
  chawarma: <><path d="M7 3h10l-5 18z" /><path d="M8.6 8.5h6.8" /><path d="M10 13.5h4" /></>,
  poulet: <><path d="M14.5 3.5a6 6 0 0 1 6 6c0 3.3-2.7 6-6 6-1 0-1.6.4-2.3 1.1l-2.4 2.4" /><path d="M14.5 3.5a6 6 0 0 0-6 6c0 1-.4 1.6-1.1 2.3L5 14.2" /><path d="M5 14.2a2 2 0 1 0 2.4 2.9 2 2 0 1 0 2.4 2" /></>,
  accomp: <><path d="M5.5 10h13l-2 11h-9z" /><path d="M8 10V4" /><path d="M11 10V2.5" /><path d="M14 10V3.5" /><path d="M17 10V5.5" /></>,
  boissons: <><path d="M6.5 7.5h11L16 21H8z" /><path d="M12 7.5 14 3h3" /><path d="M7.2 12h9.6" /></>,
  desserts: <><path d="M7.5 11a4.5 4.5 0 1 1 9 0" /><path d="M7 11h10l-5 10z" /></>,
  autre: <><path d="M6 3v7a2 2 0 0 0 2 2v9" /><path d="M10 3v7" /><path d="M14 3c0 0 4 2 4 7h-4z" /><path d="M16 12v9" /></>,
};

export function CategoryIcon({ kind, size = 44 }: { kind: CategoryKind; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {CAT_PATHS[kind]}
    </svg>
  );
}
