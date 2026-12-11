import type { RepoDeps } from "./cashRepo.js";

export interface Notice {
  id: string;
  kind: string;
  severity: "info" | "warning" | "alert";
  title: string;
  body: string;
  at: string;
}

/** Journal des notifications du gérant (ruptures, ouverture et fermeture de caisse). */
export class NotificationRepo {
  constructor(private readonly d: RepoDeps) {}

  add(kind: string, severity: Notice["severity"], title: string, body = ""): string {
    const id = this.d.newId();
    this.d.db.run("INSERT INTO notification (id, kind, severity, title, body, created_at) VALUES (?,?,?,?,?,?)", [id, kind, severity, title, body, this.d.now()]);
    return id;
  }

  /** Les plus récentes d'abord. */
  list(limit = 100): Notice[] {
    return this.d.db
      .all<{ id: string; kind: string; severity: Notice["severity"]; title: string; body: string; created_at: string }>("SELECT id, kind, severity, title, body, created_at FROM notification ORDER BY created_at DESC, rowid DESC LIMIT ?", [limit])
      .map((r) => ({ id: r.id, kind: r.kind, severity: r.severity, title: r.title, body: r.body, at: r.created_at }));
  }

  /** Les notifications d'une personne : sans celles qu'elle a vidées ou supprimées. */
  listFor(userId: string, limit = 100): Notice[] {
    const pref = this.d.db.get<{ cleared_at: string | null; dismissed: string }>("SELECT cleared_at, dismissed FROM notification_pref WHERE user_id = ?", [userId]);
    const gone = new Set<string>(JSON.parse(pref?.dismissed ?? "[]") as string[]);
    return this.list(500)
      .filter((n) => (!pref?.cleared_at || n.at > pref.cleared_at) && !gone.has(n.id))
      .slice(0, limit);
  }

  /** « Vider » : tout ce qui existe maintenant disparaît pour cette personne. */
  clearFor(userId: string): void {
    this.d.db.run("INSERT INTO notification_pref (user_id, cleared_at, dismissed) VALUES (?, ?, '[]') ON CONFLICT(user_id) DO UPDATE SET cleared_at = excluded.cleared_at, dismissed = '[]'", [userId, this.d.now()]);
  }

  dismissFor(userId: string, id: string): void {
    const cur = this.d.db.get<{ dismissed: string }>("SELECT dismissed FROM notification_pref WHERE user_id = ?", [userId]);
    const list = [...new Set([...(JSON.parse(cur?.dismissed ?? "[]") as string[]), id])].slice(-500);
    this.d.db.run("INSERT INTO notification_pref (user_id, cleared_at, dismissed) VALUES (?, NULL, ?) ON CONFLICT(user_id) DO UPDATE SET dismissed = excluded.dismissed", [userId, JSON.stringify(list)]);
  }
}
