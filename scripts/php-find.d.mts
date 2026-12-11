export function candidates(opts?: { env?: Record<string, string | undefined>; platform?: string; list?: (p: string) => string[] }): string[];
export function findPhp(opts?: {
  env?: Record<string, string | undefined>;
  platform?: string;
  list?: (p: string) => string[];
  exists?: (p: string) => boolean;
  probe?: (bin: string) => string | null;
}): { path: string; version: string; onPath: boolean } | null;

export function findComposer(opts?: {
  env?: Record<string, string | undefined>;
  platform?: string;
  php?: { path: string; version: string; onPath: boolean } | null;
  exists?: (p: string) => boolean;
  probe?: (cmd: string, args: string[]) => boolean;
}): { cmd: string; args: string[]; label: string } | null;
