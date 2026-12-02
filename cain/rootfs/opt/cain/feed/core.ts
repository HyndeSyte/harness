// The surface feed's decisions (Cain 0.21.0; round 1 of pull request 130): when an upload is due, which
// record commit it exports, and what a run's outcome means for the status line, Cain and Dane. No I/O
// here; main.ts does that.
//
// Debounce: a change to the open list (state/PENDING.md, state/holds.json or state/notes/) or to the
// filter config makes an upload due SETTLE_MS after the newest change, and never sooner than MIN_GAP_MS
// after the last run, so a burst of changes is one upload. Each run exports exactly the record commit
// the watcher last confirmed (item 4); a change that comes during a run stays pending for the next.
//
// Refusals (item 5): a transient one (the record moving, an unknown outcome, the store holding another
// snapshot) is tried again RETRY_MS later, at most MAX_TRIES times for one commit; after an unknown
// outcome the next run reads the store back first. A deterministic one is not tried again until the
// record commit or the filter config changes. A history or preflight refusal turns the feed off, which
// the status says, with one line to Cain. Every task and streak lives in the feed's own state, never in
// the open list, holds or notes, so a refusal never makes another upload due.

export const SETTLE_MS = 10_000;
export const MIN_GAP_MS = 60_000;
export const RETRY_MS = 5 * 60_000;
export const MAX_TRIES = 3;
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
// Refusals about the words in the record: Cain proposes a term or fixes the row.
export const WORD_CLASSES: readonly FeedClass[] = ["unknown-word", "capitalised-word", "row-warning", "private-term", "gate"];
// Refusals that may clear by themselves: tried again on a timer, at most MAX_TRIES times for one commit.
export const TRANSIENT: readonly FeedClass[] = ["revision", "unknown-outcome", "unresolved"];
// Refusals that turn the feed off until the owner clears it.
export const SELF_OFF_CLASSES: readonly FeedClass[] = ["history", "preflight"];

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
// A deterministic refusal (or a transient one past MAX_TRIES): no run again until the record commit or
// the filter config differs from these.
export interface Blocked { commit: string; policy: string; cls: FeedClass }
export interface FeedState {
  seen: string | null;          // the record commit the watcher last confirmed (the keeper's origin/main)
  policySeen: string | null;    // the filter config's digest last looked at
  lastChange: number | null;    // the newest change not yet uploaded, ms
  lastRun: number | null;       // ms
  retryAt: number | null;       // ms
  tries: number;                // transient refusals in a row for the commit in triedCommit
  triedCommit: string | null;
  afterUnknown: boolean;        // the last outcome was unknown: read the store back first
  blocked: Blocked | null;
  exported: string | null;      // the record commit of the last stored upload
  lastGood: string | null;      // ISO time of the last stored upload
  lastRefusal: { cls: FeedClass; at: string } | null;
  streak: Streak | null;
}
export const fresh = (): FeedState => ({
  seen: null, policySeen: null, lastChange: null, lastRun: null, retryAt: null, tries: 0, triedCommit: null, afterUnknown: false,
  blocked: null, exported: null, lastGood: null, lastRefusal: null, streak: null,
});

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

// Whether a refusal holds this commit and config back (item 5).
export function heldBack(st: FeedState, commit: string, policy: string): boolean {
  return !!st.blocked && st.blocked.commit === commit && st.blocked.policy === policy;
}

export type RunResult = { stored: true } | { stored: false; cls: FeedClass };

export interface AfterRun { state: FeedState; cain?: string; dane?: string; selfOff?: FeedClass; log: string }

// What a run at `now` of `commit` under config `policy` changes, and who hears. The run took the record
// as it stood when it started, so a change that came during the run (lastChange after `startedAt`)
// stays due.
export function afterRun(st: FeedState, startedAt: number, now: number, r: RunResult, commit = "", policy = ""): AfterRun {
  const changeLeft = st.lastChange !== null && st.lastChange > startedAt ? st.lastChange : null;
  const base: FeedState = { ...st, lastRun: now, lastChange: changeLeft, retryAt: null };
  if (r.stored) {
    return {
      state: { ...base, lastGood: new Date(now).toISOString(), streak: null, blocked: null, tries: 0, triedCommit: null, afterUnknown: false, exported: commit || st.exported },
      log: "uploaded a fresh snapshot",
    };
  }
  const cls = r.cls;
  const prev = st.streak && st.streak.cls === cls ? st.streak : null;
  const streak: Streak = { cls, n: (prev?.n ?? 0) + 1, tasked: prev?.tasked ?? false, told: prev?.told ?? false };
  const state: FeedState = { ...base, lastRefusal: { cls, at: new Date(now).toISOString() }, streak };
  const out: AfterRun = { state, log: `nothing uploaded: refused (${cls})` };
  if (SELF_OFF_CLASSES.includes(cls)) {
    out.selfOff = cls;
    out.cain = selfOffLine(cls);
    streak.tasked = true;
    out.log += "; the feed turned itself off";
    return out;
  }
  if (TRANSIENT.includes(cls)) {
    const tries = st.triedCommit === commit ? st.tries + 1 : 1;
    state.tries = tries;
    state.triedCommit = commit;
    state.afterUnknown = cls === "unknown-outcome" || st.afterUnknown;
    if (tries < MAX_TRIES) state.retryAt = now + RETRY_MS;
    else {
      state.blocked = { commit, policy, cls };
      out.log += `; tried ${tries} times, waiting for a change to the record or the filter config`;
    }
  } else {
    state.blocked = { commit, policy, cls };
    state.tries = 0;
    state.triedCommit = null;
  }
  if (!streak.tasked) {
    out.cain = cainTask(cls);
    streak.tasked = true;
  } else if (state.blocked && TRANSIENT.includes(cls)) {
    out.cain = gaveUpLine(cls);
  }
  if (streak.n >= TELL_DANE_AFTER && !streak.told) {
    out.dane = daneLine(cls);
    streak.told = true;
  }
  return out;
}

const KEEP_OUT = "Keep this out of the open list, holds and notes: a change there starts another upload.";

// Cain's task, once a streak of one class. It names the class only: never a word, a row or the report.
export function cainTask(cls: FeedClass): string {
  const head = `The surface feed didn't upload: ${PLAIN[cls]} (${cls}). Nothing was sent; his site keeps its last snapshot and shows its age.`;
  if (WORD_CLASSES.includes(cls))
    return `${head} /data/surface-feed/diag/rejected-tokens.txt lists the refused words alone, and /data/surface-feed/diag/last-run.txt the places (file, line, field). A word of his that must stay home goes in /data/cain/surface/pending-terms.txt, one a line: the feed adds it to the private terms by itself and the row is then left out. Or fix the row in the record. A word that should show as it is needs the allow list, which is the owner's to change, not yours. The feed tries again once the record or the terms change. Never put a word, a row or the snapshot in a message, the record, a review or a job. ${KEEP_OUT} Nothing to tell him.`;
  if (TRANSIENT.includes(cls))
    return `${head} The feed tries again by itself in 5 minutes, at most ${MAX_TRIES} times for this record. /opt/cain/surface-feed.sh status says how it stands. ${KEEP_OUT} Nothing to tell him.`;
  return `${head} It won't be tried again until the record or the filter config changes. /opt/cain/surface-feed.sh status and /data/surface-feed/diag/last-run.txt say more. ${KEEP_OUT} Nothing to tell him.`;
}

// After MAX_TRIES transient refusals for one commit.
export function gaveUpLine(cls: FeedClass): string {
  return `The surface feed tried ${MAX_TRIES} times and still couldn't upload: ${PLAIN[cls]} (${cls}). It waits now for the next change to the record or the filter config. ${KEEP_OUT} Nothing to tell him.`;
}

// A history or preflight refusal: the feed is off until the owner clears it.
export function selfOffLine(cls: FeedClass): string {
  return `The surface feed turned itself off: ${PLAIN[cls]} (${cls}). It stays off until the owner clears it at the Pi; /opt/cain/surface-feed.sh status says so. ${KEEP_OUT} Mention it to him once, in one plain line, in your next summary.`;
}

// The one line for Dane, through Cain (he decides what Dane sees). The class in plain words only.
export function daneLine(cls: FeedClass): string {
  return `The surface feed has been refused the same way ${TELL_DANE_AFTER} uploads in a row: ${PLAIN[cls]}. Tell Dane in one line, in your own plain words, that his site isn't updating and why; no words from the record or the report. Keep working the fix.`;
}

// The status line Cain reads: the last good upload, the last refusal's class, and when the next is due.
export function statusLine(st: FeedState, off: string | null, now: number): string {
  if (off) return `surface feed: off (${off})`;
  const due = dueAt(st);
  const next = st.blocked && (st.seen === null || heldBack(st, st.seen, st.policySeen ?? ""))
    ? "waiting for a change to the record or the filter config"
    : due === null ? "nothing due" : due <= now ? "now" : new Date(due).toISOString();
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
