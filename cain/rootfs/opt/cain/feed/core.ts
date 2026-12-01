// The surface feed's decisions (Cain 0.21.0): when an upload is due, and what a run's outcome means
// for the status line, Cain's queue and Dane. No I/O here; main.ts does that.
//
// Debounce: a change to the open list (state/PENDING.md, state/holds.json or state/notes/) makes an
// upload due SETTLE_MS after the newest change, and never sooner than MIN_GAP_MS after the last run, so
// a burst of changes is one upload of the record as the last of them left it. A run that couldn't tell
// whether it landed, or found the record moving, tries again RETRY_MS later.

export const SETTLE_MS = 10_000;
export const MIN_GAP_MS = 60_000;
export const RETRY_MS = 5 * 60_000;
// Dane hears one line when the same refusal class comes this many uploads in a row.
export const TELL_DANE_AFTER = 3;
// The App options the feed needs; with any empty, the feed is off.
export const OPTION_NAMES = ["surface_access_client_id", "surface_access_client_secret", "surface_publisher_token"] as const;
// The paths in the record whose change makes an upload due.
export const WATCHED = ["state/PENDING.md", "state/holds.json", "state/notes"] as const;

// The exporter's refusal classes it may name (surface/export/index.ts, REFUSAL_CLASSES). Anything else
// it says is "unknown".
export const CLASSES = [
  "usage", "config", "key", "revision", "history", "record", "preflight",
  "unknown-word", "capitalised-word", "row-warning", "private-term", "gate",
  "rejected", "unknown-outcome", "unresolved", "unknown",
] as const;
export type FeedClass = (typeof CLASSES)[number];
// Refusals about the words in the record: Cain fixes them with a term, an allowed word or the row.
export const WORD_CLASSES: readonly FeedClass[] = ["unknown-word", "capitalised-word", "row-warning", "private-term", "gate"];
// Refusals that may clear by themselves: tried again RETRY_MS later.
export const TRANSIENT: readonly FeedClass[] = ["revision", "unknown-outcome", "unresolved", "preflight"];

// Plain words for each class, for Cain and the status line. Never a word of the record.
export const PLAIN: Record<FeedClass, string> = {
  "usage": "the exporter was called the wrong way",
  "config": "the exporter config or the private terms file can't be used",
  "key": "the signing key can't be read",
  "revision": "the record or the exporter's inputs weren't committed and at their tip",
  "history": "the last upload's record commit doesn't lead to this one, or the store already holds a snapshot this machine has no record of",
  "record": "the record couldn't be read",
  "preflight": "the upload's own checks stopped it before sending",
  "unknown-word": "a lower-case word that isn't on the word list",
  "capitalised-word": "a capitalised word that isn't on the allow list",
  "row-warning": "a row that is too long or can't be read",
  "private-term": "a private term, number, amount, account shape or stem in an exported text",
  "gate": "the signer's own checks refused it",
  "rejected": "the site refused the upload",
  "unknown-outcome": "the site's answer was lost, so whether it landed is unknown",
  "unresolved": "the site holds a different snapshot than this one",
  "unknown": "the exporter stopped for a reason the feed doesn't know",
};

export interface Streak { cls: FeedClass; n: number; tasked: boolean; told: boolean }
export interface FeedState {
  seen: string | null;          // the record commit last looked at (origin/main of the keeper's copy)
  lastChange: number | null;    // the newest change not yet uploaded, ms
  lastRun: number | null;       // ms
  retryAt: number | null;       // ms
  lastGood: string | null;      // ISO time of the last stored upload
  lastRefusal: { cls: FeedClass; at: string } | null;
  streak: Streak | null;
}
export const fresh = (): FeedState => ({ seen: null, lastChange: null, lastRun: null, retryAt: null, lastGood: null, lastRefusal: null, streak: null });

// A change seen at `now`: the last change in a burst wins (the due time moves with it).
export function noteChange(st: FeedState, now: number): FeedState {
  return { ...st, lastChange: now };
}

// When the next upload is due, or null when nothing is.
export function dueAt(st: FeedState): number | null {
  const gap = st.lastRun === null ? -Infinity : st.lastRun + MIN_GAP_MS;
  const fromChange = st.lastChange === null ? null : Math.max(st.lastChange + SETTLE_MS, gap);
  const fromRetry = st.retryAt === null ? null : Math.max(st.retryAt, gap);
  if (fromChange === null) return fromRetry;
  if (fromRetry === null) return fromChange;
  return Math.min(fromChange, fromRetry);
}

export type RunResult = { stored: true } | { stored: false; cls: FeedClass };

export interface AfterRun { state: FeedState; cain?: string; dane?: string; log: string }

// What a run at `now` changes, and who hears. The run took the record as it stood when it started, so
// a change that came during the run (lastChange after `startedAt`) stays due.
export function afterRun(st: FeedState, startedAt: number, now: number, r: RunResult): AfterRun {
  const changeLeft = st.lastChange !== null && st.lastChange > startedAt ? st.lastChange : null;
  const base: FeedState = { ...st, lastRun: now, lastChange: changeLeft, retryAt: null };
  if (r.stored) {
    return { state: { ...base, lastGood: new Date(now).toISOString(), streak: null }, log: "uploaded a fresh snapshot" };
  }
  const cls = r.cls;
  const prev = st.streak && st.streak.cls === cls ? st.streak : null;
  const streak: Streak = { cls, n: (prev?.n ?? 0) + 1, tasked: prev?.tasked ?? false, told: prev?.told ?? false };
  const state: FeedState = {
    ...base,
    lastRefusal: { cls, at: new Date(now).toISOString() },
    streak,
    retryAt: TRANSIENT.includes(cls) ? now + RETRY_MS : null,
  };
  const out: AfterRun = { state, log: `nothing uploaded: refused (${cls})` };
  if (!streak.tasked) {
    out.cain = cainTask(cls);
    streak.tasked = true;
  }
  if (streak.n >= TELL_DANE_AFTER && !streak.told) {
    out.dane = daneLine(cls);
    streak.told = true;
  }
  return out;
}

// Cain's task, once a streak of one class. It names the class only: never a word, a row or the report.
export function cainTask(cls: FeedClass): string {
  const head = `The surface feed didn't upload: ${PLAIN[cls]} (${cls}). Nothing was sent; his site keeps its last snapshot and shows its age.`;
  if (WORD_CLASSES.includes(cls))
    return `${head} /data/cain/surface/last-run.txt names each place it refused (the file and line, and the field), never the word: read that line in /data/record yourself and find the word. Anything of his that must stay home goes in /data/cain/surface/private-terms.txt (its row is then left out); an ordinary word goes in allow_words in /data/cain/surface/exporter.json; a person's name goes in names there. Or fix the row in the record. Then run /opt/cain/surface-feed.sh rerun. Never put the word, the row or the snapshot in a message, the record, a review or a job. Nothing to tell him.`;
  if (TRANSIENT.includes(cls))
    return `${head} The feed tries again in 5 minutes by itself. /opt/cain/surface-feed.sh status says how it stands. Nothing to tell him.`;
  return `${head} /opt/cain/surface-feed.sh status and /data/cain/surface/last-run.txt say more; fix what you can, then run /opt/cain/surface-feed.sh rerun. If it needs the App changed, log it as a Build item. Nothing to tell him.`;
}

// The one line for Dane, through Cain (he decides what Dane sees). The class in plain words only.
export function daneLine(cls: FeedClass): string {
  return `The surface feed has been refused the same way ${TELL_DANE_AFTER} uploads in a row: ${PLAIN[cls]}. Tell Dane in one line, in your own plain words, that his site isn't updating and why; no words from the record or the report. Keep working the fix.`;
}

// The status line Cain reads: the last good upload, the last refusal's class, and when the next is due.
export function statusLine(st: FeedState, off: string | null, now: number): string {
  if (off) return `surface feed: off (${off})`;
  const due = dueAt(st);
  const next = due === null ? "nothing due" : due <= now ? "now" : new Date(due).toISOString();
  const refusal = st.lastRefusal ? `${st.lastRefusal.cls} at ${st.lastRefusal.at}${st.streak ? `, ${st.streak.n} in a row` : ", since cleared"}` : "none";
  return `surface feed: last good upload ${st.lastGood ?? "never"}; last refusal ${refusal}; next due ${next}`;
}

// The exporter's last stderr line naming its outcome: "unattended: stored." or "unattended: refused
// (<class>); nothing sent.". Only that line is read; nothing else of its output is kept here.
export function parseOutcome(stderr: string, code: number | null): RunResult {
  const lines = stderr.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (l === "unattended: stored." && code === 0) return { stored: true };
    const m = /^unattended: refused \(([a-z-]+)\); nothing sent\.$/.exec(l);
    if (m) return { stored: false, cls: (CLASSES as readonly string[]).includes(m[1]) ? (m[1] as FeedClass) : "unknown" };
  }
  return { stored: false, cls: "unknown" };
}

// Which of the App options are empty (the feed is off while any is).
export function emptyOptions(env: Record<string, string | undefined>): string[] {
  return OPTION_NAMES.filter((n) => !(env[envName(n)] ?? "").trim());
}
// The option's variable as the run script hands it to the feed, and as the exporter reads it.
export const envName = (option: (typeof OPTION_NAMES)[number]) => option.toUpperCase();
