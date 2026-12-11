export interface WireOp {
  idempotencyKey: string;
  opType: string;
  entity: string;
  entityId: string;
  payload: string;
  hlc: string | null;
  createdAt: string;
}

export interface PushRequest {
  deviceId: string;
  ops: WireOp[];
}
export type OpStatus = "accepted" | "duplicate" | "rejected" | "retry";
export interface PushResponse {
  /** Heure du serveur (ms epoch) pour mesurer la dérive d'horloge. */
  serverTime: number;
  results: { idempotencyKey: string; status: OpStatus; error?: string }[];
}

export interface PullRequest {
  deviceId: string;
  cursor: number;
  limit: number;
}
export interface RemoteOp extends WireOp {
  serverSeq: number;
  originDevice: string;
}
export interface PullResponse {
  serverTime: number;
  ops: RemoteOp[];
  nextCursor: number;
  hasMore: boolean;
  /** Dernier numéro du journal du serveur (progression du premier chargement) ; absent des anciens serveurs. */
  latestSeq?: number;
}

/** Transport HTTP (PHP mutualisé) ou simulé en test. Lève une exception en cas de réseau indisponible. */
export interface SyncTransport {
  push(req: PushRequest): Promise<PushResponse>;
  pull(req: PullRequest): Promise<PullResponse>;
}
