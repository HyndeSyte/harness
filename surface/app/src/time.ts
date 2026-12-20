// Times in words, for the bar, the state line's date and each item.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const OLD_AFTER = 14 * DAY;
// Once the newest snapshot is older than this, the bar says so plainly ("Updated 3 hours ago") and a
// calm line offers one Retry. Ingest can stop without anyone seeing it (the exporter down, an upload
// refused) and the Worker keeps serving the last snapshot. 30 minutes is a few export cycles: long
// enough that a slow or retried upload doesn't raise it, short enough that a stop shows the same morning.
export const STALE_AFTER = 30 * MINUTE;

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export const word = (n: number) => WORDS[n] ?? String(n);
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export function ageInWords(ms: number): string {
  const days = Math.floor(ms / DAY);
  if (days < 21) return "over two weeks";
  if (days < 60) return `${word(Math.floor(days / 7))} weeks`;
  if (days < 365) return `${word(Math.floor(days / 30))} months`;
  const years = Math.floor(days / 365);
  return years === 1 ? "over a year" : `${word(years)} years`;
}

// Whole calendar days between the day of iso and the day of now, on this device's clock. A day (the asked
// date, written as midnight UTC of that day) is read as its own date, never shifted by the time zone.
export function calendarDays(iso: string, now: Date, asDay = false): number {
  const d = new Date(iso);
  const a = asDay ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((b - a) / DAY);
}

// An item's day in words, as the prototype says it: "today", "yesterday", "18 days ago"; past 59 days
// its age in words. A day ahead of this device's clock is "today", never a negative age.
export function daysAgo(iso: string, now: Date, asDay = false): string {
  const days = calendarDays(iso, now, asDay);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  return ageInWords(days * DAY) + " ago";
}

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

// How long before a reference time something happened, in elapsed time (never calendar days, so it
// reads the same on every phone): "within the hour", "an hour ago", "5 hours ago", "a day ago", "2 days
// ago", "3 days ago"; then "over 3 days ago" for anything past exactly three days but short of four, so a
// span just past the three-day mark never reads like one at it; past 59 days its age in words.
export function elapsedAgo(ms: number): string {
  if (ms < HOUR) return "within the hour";
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    return h === 1 ? "an hour ago" : `${h} hours ago`;
  }
  const days = Math.floor(ms / DAY);
  if (days === 1) return "a day ago";
  if (days === 3 && ms > 3 * DAY) return "over 3 days ago";
  if (days < 60) return `${days} days ago`;
  return ageInWords(ms) + " ago";
}

// "as of" a snapshot's time, in the bar's own words: "as of 2:02 PM", "as of yesterday at 2:02 PM", "as
// of Monday", "as of Nov 20".
export const asOf = (madeAt: string, now: Date) => `as of ${madeWhen(madeAt, now).replace(/^(at|on) /, "")}`;

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

// The date under the state line: "Thursday, December 3".
export function longDate(now: Date): string {
  return now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

// Whether a snapshot made at madeAt is stale at now. Exactly at the threshold is not yet stale; one dated
// ahead of this device's clock is not stale.
export function isStale(madeAt: string, now: Date): boolean {
  const made = Date.parse(madeAt);
  return Number.isFinite(made) && now.getTime() - made > STALE_AFTER;
}

// When a snapshot was made, said from now by calendar day on this device's clock, so it is always
// true: the same day "at 2:02 PM"; one calendar day back "yesterday at 2:02 PM"; two to six days back
// the weekday, "on Monday"; a week or more back the date, "on Nov 20" (with the year once it is another
// year's). A time ahead of this device's clock is said as a time, never a negative age.
export function madeWhen(iso: string, now: Date): string {
  const days = calendarDays(iso, now);
  const d = new Date(iso);
  if (days <= 0) return `at ${clock(iso)}`;
  if (days === 1) return `yesterday at ${clock(iso)}`;
  if (days < 7) return `on ${d.toLocaleDateString("en-US", { weekday: "long" })}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return `on ${d.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" })}`;
}

// How long there has been no new update, once stale, in one of three shapes:
//   under an hour: minutes ("45 minutes ago" / "for 45 minutes")
//   under a day: hours ("an hour", "3 hours"), true across midnight too
//   a day or more: no length at all, only when, by calendar day (madeWhen): "since yesterday at 2:02
//   PM", "since Monday", "since Nov 20". So 30 hours back across two midnights never says yesterday.
type Age = { kind: "span"; span: string } | { kind: "when"; when: string };
function ageOf(madeAt: string, now: Date): Age {
  const ms = now.getTime() - Date.parse(madeAt);
  if (ms < HOUR) {
    const m = Math.max(1, Math.floor(ms / MINUTE));
    return { kind: "span", span: plural(m, "minute") };
  }
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    return { kind: "span", span: h === 1 ? "an hour" : plural(h, "hour") };
  }
  return { kind: "when", when: madeWhen(madeAt, now) };
}

// The bar's words: "Updated 2:02 PM" while fresh; once stale, plainly how old: "Updated 45 minutes ago",
// "Updated 3 hours ago", "Updated yesterday at 2:02 PM", "Updated Monday", "Updated Nov 20".
export function updatedLabel(madeAt: string, now: Date): string {
  if (!isStale(madeAt, now)) return `Updated ${clock(madeAt)}`;
  const age = ageOf(madeAt, now);
  if (age.kind === "span") return `Updated ${age.span} ago`;
  return `Updated ${age.when.replace(/^on /, "")}`;
}

