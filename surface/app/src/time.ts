// Times in words, for the state line and each row.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const STALE_AFTER = 6 * HOUR;
export const OLD_AFTER = 14 * DAY;
// The stale banner (pull request 109's follow-up, item 2): once the newest snapshot is older than this,
// the app says so in a banner above everything. Ingest can stop without anyone seeing it (an unreadable
// rotation record, a hostname mismatch, the exporter down), and the Worker keeps serving the last
// snapshot; the only signals otherwise are Worker logs and the exporter's own log. 30 minutes is a few
// export cycles once uploads run after each change: long enough that a slow or retried upload doesn't
// raise it, short enough that a stop shows the same morning, well inside the 6-hour line in the state
// line and the Worker's 24-hour limit on a PUT's made_at.
export const STALE_BANNER_AFTER = 30 * MINUTE;

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const word = (n: number) => WORDS[n] ?? String(n);
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

// "moved <this>". Up to 14 days in figures; older, its age in words.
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

export function isOld(iso: string, now: Date): boolean {
  return now.getTime() - Date.parse(iso) > OLD_AFTER;
}

function clock(d: Date, now: Date): string {
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}, ${time}`;
}

// The one line at the top.
export function stateLine(madeAt: string, now: Date): string {
  const made = new Date(madeAt);
  const age = now.getTime() - made.getTime();
  // A snapshot dated in the future is labelled, never given a negative age. A minute of
  // difference between clocks is ignored.
  if (age < -MINUTE) return `As of ${clock(made, now)}, dated ahead of this device's clock`;
  if (age > STALE_AFTER) return `as of ${clock(made, now)}, ${plural(Math.floor(age / HOUR), "hour")} old`;
  return `As of ${clock(made, now)}`;
}

// Whether a snapshot made at madeAt is stale at now: older than STALE_BANNER_AFTER. Exactly at the
// threshold is not yet stale; one dated ahead of this device's clock is not stale.
export function isStale(madeAt: string, now: Date): boolean {
  const made = Date.parse(madeAt);
  return Number.isFinite(made) && now.getTime() - made > STALE_BANNER_AFTER;
}

// The snapshot's age, always shown under the state line: "Snapshot made 12 minutes ago".
export function snapshotAge(madeAt: string, now: Date): string {
  return `Snapshot made ${relative(madeAt, now)}`;
}

// The stale banner's words.
export function staleBanner(madeAt: string, now: Date): string {
  return `Stale: the newest snapshot was made ${relative(madeAt, now)}. Updates may have stopped.`;
}
