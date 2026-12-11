/**
 * Journée commerciale (voir specs/13-fuseau-horaires.md).
 * Les instants sont en UTC ; on convertit dans le fuseau du restaurant puis on
 * soustrait l'heure de coupure : un service après minuit reste rattaché au jour d'ouverture.
 */
export function businessDayOf(instant: Date, cutoffHHmm: string, timeZone = "Africa/Dakar"): string {
  const m = /^(\d{2}):(\d{2})$/.exec(cutoffHHmm);
  if (!m) throw new Error(`Heure de coupure invalide : ${cutoffHHmm}`);
  const cutoffMinutes = Number(m[1]) * 60 + Number(m[2]);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const localMinutesOfDay = get("hour") * 60 + get("minute");
  const localDate = Date.UTC(get("year"), get("month") - 1, get("day"));
  const dayShift = localMinutesOfDay < cutoffMinutes ? -1 : 0;
  const d = new Date(localDate + dayShift * 86_400_000);
  return d.toISOString().slice(0, 10);
}
