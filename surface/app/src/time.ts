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

// "<this> ago" to the minute: for how old the snapshot is.
export function relative(iso: string, now: Date): string {
  const ms = now.getTime() - Date.parse(iso);
  // Dated ahead of this device's clock: labelled, never a negative age.
  if (ms < -MINUTE) return "ahead of this device's clock";
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return plural(Math.floor(ms / MINUTE), "minute") + " ago";
  if (ms < DAY) return plural(Math.floor(ms / HOUR), "hour") + " ago";
  if (ms < 2 * DAY) return "yesterday";
  if (ms <= OLD_AFTER) return `${Math.floor(ms / DAY)} days ago`;
  return ageInWords(ms) + " ago";
}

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

// The bar's words: "Updated 2:02 PM" while fresh; once stale, how long ago, plainly.
export function updatedLabel(madeAt: string, now: Date): string {
  if (!isStale(madeAt, now)) return `Updated ${clock(madeAt)}`;
  return `Updated ${relative(madeAt, now)}`;
}
