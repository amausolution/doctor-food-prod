import { createHash } from "node:crypto";

/**
 * Instantanés du suivi à distance : les réponses des écrans de gestion (direct, tickets, sessions, stock, achats…), publiées sur le
 * serveur en ligne pour que le gérant les lise depuis n'importe où. Seul ce qui a changé est envoyé (comparaison d'empreintes).
 */
export type Source = (url: string) => Promise<any>;
export type Send = (items: Record<string, { hash: string; data: unknown }>, remove: string[]) => Promise<void>;

const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex");
/** Une clé d'instantané ne contient que des caractères sûrs (mêmes règles que le serveur). */
const safe = (k: string) => k.replace(/[^A-Za-z0-9:_.-]/g, "_").slice(0, 120);

const DETAIL = { sessions: 15, tickets: 80, purchases: 30, z: 10, summaries: 14 };
const CHUNK_BYTES = 1_500_000;

export interface PublishResult {
  sent: number;
  removed: number;
  errors: string[];
}

export class SnapshotPublisher {
  private published = new Map<string, string>(); // clé → empreinte du dernier envoi réussi
  private fingerprints = new Map<string, string>(); // clé de détail → empreinte de sa ligne dans la liste (évite de relire le détail)
  private busy = false;
  lastPublishAt: string | null = null;
  lastError: string | null = null;

  constructor(
    private readonly source: Source,
    private readonly send: Send,
  ) {}

  get keys(): number {
    return this.published.size;
  }

  /** `full` : tout l'ensemble ; sinon seulement « live » (léger, toutes les quelques secondes). */
  async tick(full: boolean): Promise<PublishResult> {
    const res: PublishResult = { sent: 0, removed: 0, errors: [] };
    if (this.busy) return res;
    this.busy = true;
    try {
      const wanted = new Map<string, unknown>();
      const keep = new Set<string>(); // clés à conserver même si on ne les relit pas à ce tour
      const get = async (key: string, url: string) => {
        try {
          wanted.set(safe(key), await this.source(url));
        } catch (e) {
          res.errors.push(`${key}: ${(e as Error).message}`);
        }
      };
      await get("live", "/api/manager/live");
      await get("notifications", "/api/manager/notifications?raw=1");
      await get("cashpending", "/api/manager/movements/pending"); // sorties d'espèces à valider, décidées à distance si besoin
      await get("approvals", "/api/approval-requests"); // actions du caissier qui attendent la décision du gérant (annulation, remise, tiroir…)
      await get("refunds", "/api/refund-requests"); // remboursements demandés par les caissiers, validés à distance si besoin
      await get("kitchen", "/api/kitchen"); // écran de cuisine en ligne (tablette hors du restaurant)
      await get("kitchen-outages", "/api/kitchen/outages");
      await get("kitchen-ingredients", "/api/kitchen/ingredients"); // sorties d'ingrédients de la cuisine en ligne
      const kb = wanted.get("kitchen") as { now?: string } | undefined;
      if (kb) delete kb.now; // l'heure change à chaque lecture : on ne la publie pas, sinon l'envoi serait permanent
      await get("state", "/api/state"); // établissement, fuseau, fermetures à valider : sert d’« état » à la PWA distante
      if (full) {
        await Promise.all([
          get("summary", "/api/manager/summary"),
          get("summary-week", "/api/manager/summary?range=week"),
          get("summary-month", "/api/manager/summary?range=month"),
          get("sessions", "/api/manager/sessions?limit=60"),
          get("tickets", "/api/manager/tickets?day=all&limit=500"),
          get("stock", "/api/manager/stock"),
          get("movements", "/api/manager/stock/movements?limit=300"),
          get("purchases", "/api/manager/purchases?limit=100"),
          get("suppliers", "/api/manager/suppliers"),
          get("closings", "/api/closings"),
          get("z", "/api/manager/z"),
          get("mobile", "/api/manager/mobile-money"),
          get("audit", "/api/manager/audit?limit=300"), // journal d'activité, lu en ligne
          get("settings", "/api/manager/settings"), // lu par un nouveau poste à son installation
        ]);
        const days = ((wanted.get("summary") as { days?: string[] } | undefined)?.days ?? []).slice(0, DETAIL.summaries);
        const details: Promise<void>[] = [];
        const detail = (key: string, fingerprint: string, url: string) => {
          const k = safe(key);
          keep.add(k);
          if (this.fingerprints.get(k) === fingerprint && this.published.has(k)) return; // inchangé : rien à relire
          details.push(
            this.source(url).then(
              (d) => (wanted.set(k, d), void this.fingerprints.set(k, fingerprint)),
              (e) => void res.errors.push(`${key}: ${(e as Error).message}`),
            ),
          );
        };
        for (const d of days) detail(`summary:${d}`, `${d}:${sha(wanted.get("summary"))}`, `/api/manager/summary?day=${encodeURIComponent(d)}`);
        for (const s of ((wanted.get("sessions") as { sessions?: { id: string }[] })?.sessions ?? []).slice(0, DETAIL.sessions)) detail(`session:${s.id}`, sha(s), `/api/manager/sessions/${encodeURIComponent(s.id)}`);
        for (const t of ((wanted.get("tickets") as { tickets?: { id: string }[] })?.tickets ?? []).slice(0, DETAIL.tickets)) detail(`ticket:${t.id}`, sha(t), `/api/manager/tickets/${encodeURIComponent(t.id)}`);
        for (const p of ((wanted.get("purchases") as { purchases?: { id: string }[] })?.purchases ?? []).slice(0, DETAIL.purchases)) detail(`purchase:${p.id}`, p.id, `/api/manager/purchases/${encodeURIComponent(p.id)}`);
        for (const z of ((wanted.get("z") as { reports?: { number: number }[] })?.reports ?? []).slice(0, DETAIL.z)) detail(`z:${z.number}`, String(z.number), `/api/manager/z/${z.number}`);
        await Promise.all(details);
      }
      // ce qui a changé depuis le dernier envoi réussi
      const changed: [string, string, unknown][] = [];
      for (const [k, data] of wanted) {
        const h = sha(data);
        if (this.published.get(k) !== h) changed.push([k, h, data]);
      }
      const remove = full && res.errors.length === 0 ? [...this.published.keys()].filter((k) => !wanted.has(k) && !keep.has(k)) : [];
      let batch: Record<string, { hash: string; data: unknown }> = {};
      let size = 0;
      const flush = async (rm: string[] = []) => {
        if (!Object.keys(batch).length && !rm.length) return;
        await this.send(batch, rm);
        for (const [k, v] of Object.entries(batch)) this.published.set(k, v.hash);
        for (const k of rm) (this.published.delete(k), this.fingerprints.delete(k));
        res.sent += Object.keys(batch).length;
        res.removed += rm.length;
        batch = {};
        size = 0;
      };
      for (const [k, h, data] of changed) {
        const n = JSON.stringify(data).length;
        if (size + n > CHUNK_BYTES || Object.keys(batch).length >= 80) await flush();
        batch[k] = { hash: h, data };
        size += n;
      }
      await flush(remove.slice(0, 900));
      this.lastPublishAt = new Date().toISOString();
      this.lastError = res.errors[0] ?? null;
    } catch (e) {
      this.lastError = (e as Error).message;
      res.errors.push(this.lastError);
    } finally {
      this.busy = false;
    }
    return res;
  }
}
