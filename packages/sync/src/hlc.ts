/**
 * Horloge logique hybride (HLC) : ordre causal entre postes malgré des horloges murales imparfaites.
 * Format texte triable lexicographiquement : `<wall 15 chiffres>-<compteur 5 chiffres>-<nœud>`.
 */
export interface Hlc {
  wall: number;
  counter: number;
  node: string;
}

export class ClockDriftError extends Error {
  constructor(public readonly driftMs: number) {
    super(`CLOCK_DRIFT: horloge distante en avance de ${driftMs} ms`);
  }
}

export const MAX_COUNTER = 99999;

export function encodeHlc(h: Hlc): string {
  return `${String(h.wall).padStart(15, "0")}-${String(h.counter).padStart(5, "0")}-${h.node}`;
}

export function decodeHlc(text: string): Hlc {
  const m = /^(\d{15})-(\d{5})-(.+)$/.exec(text);
  if (!m) throw new Error(`HLC invalide : ${text}`);
  return { wall: Number(m[1]), counter: Number(m[2]), node: m[3]! };
}

export function compareHlc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class HlcClock {
  private wall: number;
  private counter: number;

  constructor(
    public readonly node: string,
    private readonly now: () => number,
    initial?: string,
    /** Avance maximale tolérée d'une horloge distante (par défaut 5 min). */
    private readonly maxDriftMs = 5 * 60_000,
  ) {
    const h = initial ? decodeHlc(initial) : { wall: 0, counter: 0, node };
    this.wall = h.wall;
    this.counter = h.counter;
  }

  /** Événement local ou envoi : toujours strictement croissant. */
  tick(): string {
    const pt = this.now();
    if (pt > this.wall) {
      this.wall = pt;
      this.counter = 0;
    } else {
      this.counter += 1;
      if (this.counter > MAX_COUNTER) {
        this.wall += 1;
        this.counter = 0;
      }
    }
    return this.current();
  }

  /** Réception d'un horodatage distant : fusionne en gardant la monotonie. */
  receive(remote: string): string {
    const r = decodeHlc(remote);
    const pt = this.now();
    if (r.wall - pt > this.maxDriftMs) throw new ClockDriftError(r.wall - pt);
    const maxWall = Math.max(this.wall, r.wall, pt);
    if (maxWall === this.wall && maxWall === r.wall) this.counter = Math.max(this.counter, r.counter) + 1;
    else if (maxWall === this.wall) this.counter += 1;
    else if (maxWall === r.wall) this.counter = r.counter + 1;
    else this.counter = 0;
    this.wall = maxWall;
    if (this.counter > MAX_COUNTER) {
      this.wall += 1;
      this.counter = 0;
    }
    return this.current();
  }

  current(): string {
    return encodeHlc({ wall: this.wall, counter: this.counter, node: this.node });
  }
}
