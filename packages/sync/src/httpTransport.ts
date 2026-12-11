import type { PullRequest, PullResponse, PushRequest, PushResponse, SyncTransport } from "./transport.js";

/** Le serveur a refusé les identifiants du poste (clé révoquée, poste inconnu) : inutile de réessayer sans intervention. */
export class DeviceAuthError extends Error {
  constructor(message: string) {
    super(`DEVICE_AUTH: ${message}`);
  }
}
/** Réseau indisponible, délai dépassé, serveur occupé : l'opération sera rejouée plus tard (idempotent). */
export class TransientSyncError extends Error {
  constructor(message: string) {
    super(`TRANSIENT: ${message}`);
  }
}

export interface HttpTransportOptions {
  /** URL de base de l'API (ex. https://api.monresto.com). */
  baseUrl: string;
  deviceId: string;
  deviceKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Transport HTTPS vers le serveur PHP mutualisé. Requêtes courtes, sans WebSocket. */
export class HttpTransport implements SyncTransport {
  private readonly f: typeof fetch;
  constructor(private readonly o: HttpTransportOptions) {
    this.f = o.fetchImpl ?? fetch;
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 20_000);
    let res: Response;
    try {
      res = await this.f(this.o.baseUrl.replace(/\/$/, "") + path, {
        method,
        headers: {
          Authorization: `Device ${this.o.deviceId}.${this.o.deviceKey}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: ctl.signal,
      });
    } catch (e) {
      throw new TransientSyncError(ctl.signal.aborted ? "délai dépassé" : (e as Error).message);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new DeviceAuthError(`HTTP ${res.status}`);
    if (res.status === 429 || res.status >= 500) throw new TransientSyncError(`HTTP ${res.status}`);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new TransientSyncError(`réponse illisible (HTTP ${res.status})`);
    }
    if (!res.ok) throw new TransientSyncError(`HTTP ${res.status}: ${JSON.stringify((json as { error?: unknown }).error ?? json)}`);
    return json;
  }

  async push(req: PushRequest): Promise<PushResponse> {
    const r = (await this.call("POST", "/sync/push", { ops: req.ops })) as Partial<PushResponse>;
    if (typeof r.serverTime !== "number" || !Array.isArray(r.results)) throw new TransientSyncError("réponse push invalide");
    return r as PushResponse;
  }

  async pull(req: PullRequest): Promise<PullResponse> {
    const r = (await this.call("GET", `/sync/pull?cursor=${req.cursor}&limit=${req.limit}`)) as Partial<PullResponse>;
    if (typeof r.serverTime !== "number" || !Array.isArray(r.ops) || typeof r.nextCursor !== "number" || typeof r.hasMore !== "boolean") {
      throw new TransientSyncError("réponse pull invalide");
    }
    return r as PullResponse;
  }
}

/** Appairage initial d'un poste avec le code à 8 caractères donné par l'administrateur. */
export async function pairDevice(baseUrl: string, code: string, name: string, fetchImpl: typeof fetch = fetch): Promise<{ deviceId: string; deviceKey: string; kind: string }> {
  const res = await fetchImpl(baseUrl.replace(/\/$/, "") + "/devices/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ code, name }),
  });
  const json = (await res.json()) as { deviceId?: string; deviceKey?: string; kind?: string; error?: { code?: string; message?: string } };
  if (res.status !== 201 || !json.deviceId || !json.deviceKey || !json.kind) {
    throw new DeviceAuthError(json.error?.message ?? `appairage refusé (HTTP ${res.status})`);
  }
  return { deviceId: json.deviceId, deviceKey: json.deviceKey, kind: json.kind };
}
