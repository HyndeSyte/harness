// The one check of a time, for the app (its proof that an item moved) and the exporter's tests (that every
// time it signs is one the app reads). Plain TypeScript with no imports.
//
// An instant, only when the string names one: an ISO date and time with its offset ("Z" or "+02:00").
// One without an offset ("2026-12-03T14:02:00") is read by Date.parse in this device's own time zone, so
// the same text would be a different instant on another phone: it is not an instant, and gives NaN, as
// does anything Date.parse can't read.
// Nor is a date the calendar doesn't hold ("2026-02-30", which some engines roll into March), nor a time
// or offset the clock doesn't ("T24:00", "T23:59:60", "+05:60", "+24:00"): each part is checked here,
// never left to the engine's Date.parse, which differs between engines.
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;
export function instant(iso: unknown): number {
  const m = typeof iso === "string" ? INSTANT.exec(iso) : null;
  if (!m) return NaN;
  const [y, mo, d, h, mi, sec] = m.slice(1, 7).map((v) => Number(v ?? 0));
  const [offH, offM] = [m[8], m[9]].map((v) => Number(v ?? 0));
  // Years 0000 to 0099 are refused on purpose: nothing Cain or the exporter writes is that old, so such a
  // time is a mistake, not a step, and reads as can't be checked. (Date.UTC would also take them as 1900
  // plus the year, so the calendar check below could never confirm the day.)
  if (y < 100) return NaN;
  const day = new Date(Date.UTC(y, mo - 1, d));
  const realDay = day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d;
  const realTime = h <= 23 && mi <= 59 && sec <= 59;
  const realOffset = offH <= 23 && offM <= 59;
  return realDay && realTime && realOffset ? Date.parse(m[0]) : NaN;
}
