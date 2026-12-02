// The surface feed's decisions (Cain 0.21.0; round 1 of pull request 130): when an upload is due, which
// record commit it exports, and what a run's outcome means for the status line and the owner's alarms (round 2: never a line typed to Cain). No I/O
// here; main.ts does that.
//
// Debounce: a change to the open list (state/PENDING.md, state/holds.json or state/notes/) or to the
// filter config makes an upload due SETTLE_MS after the newest change, and never sooner than MIN_GAP_MS
// after the last run, so a burst of changes is one upload. Each run exports exactly the record commit
// the watcher last confirmed (item 4); a change that comes during a run stays pending for the next.
//
// Refusals: a transient one (the record moving, an unknown outcome, the store holding another snapshot)
// is tried again RETRY_MS later, at most MAX_TRIES times for one commit; after an unknown outcome the next
// run reads the store back first. A deterministic one (round 2 of pull request 130, item 3) is tried again
// only when the filter config's digest changes or once every DAY_MS, never because the record got a new
// commit. A history or preflight refusal turns the feed off. Feedback for Cain lives only in the feed's own
// status files: nothing is typed into his session, and nothing goes in the record.
//
// Round 2, item 1: a row holding an unknown word or matching a term is left out of the upload by the
// exporter; the status gives only the counts by reason. Item 2: no upload before a dry run (the whole gate
// on the current record and policy, nothing sent) passed for the current policy digest. Item 4: the owner
// hears directly, through the App's notice script (group "surface"), once per episode: the feed turning
// itself off, the transient retries running out, or no good upload within DAY_MS of a pending change;
// the next good upload clears it.

export const SETTLE_MS = 10_000;
export const MIN_GAP_MS = 60_000;
export const RETRY_MS = 5 * 60_000;
export const MAX_TRIES = 3;
// A deterministic refusal, or a failed dry run, is tried again at most this often unless the filter
// config changes; and the owner hears when a pending change hasn't been uploaded within it.
export const DAY_MS = 24 * 60 * 60_000;
// The owner's alarms (notice.sh, group "surface").
export const ALARMS = { off: "surface-off", retries: "surface-retries", stale: "surface-stale" } as const;
export type AlarmName = keyof typeof ALARMS;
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

export interface Streak { cls: FeedClass; n: number }
// A deterministic refusal (until: when it may be tried again, unless the filter config changes first), or a
// transient one past MAX_TRIES (until null: held for this commit and config).
export interface Blocked { commit: string; policy: string; cls: FeedClass; until: number | null }
// The rows the exporter left out of the last run, by reason. Counts only.
export interface LeftOut { term: number; unknown: number }
// The last dry run (item 2): for which filter config digest, and whether it passed.
export interface DryRun { policy: string; passed: boolean; at: number; cls: FeedClass | null }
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
  leftOut: LeftOut | null;      // the last run's rows left out, by reason
  dry: DryRun | null;
  pendingSince: number | null;  // the oldest change not yet uploaded (while on), ms
  alarms: Record<AlarmName, boolean>;  // raised this episode
}
export const fresh = (): FeedState => ({
  seen: null, policySeen: null, lastChange: null, lastRun: null, retryAt: null, tries: 0, triedCommit: null, afterUnknown: false,
  blocked: null, exported: null, lastGood: null, lastRefusal: null, streak: null, leftOut: null, dry: null, pendingSince: null,
  alarms: { off: false, retries: false, stale: false },
});

// A change seen at `now`: the last change in a burst wins (the due time moves with it).
export function noteChange(st: FeedState, now: number): FeedState {
  return { ...st, lastChange: now, pendingSince: st.pendingSince ?? now };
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

// Whether a refusal holds this commit and config back (item 3): a deterministic one until its time or a
// new filter config, whatever the record does; one past its transient tries for this commit and config.
export function heldBack(st: FeedState, commit: string, policy: string, now: number): boolean {
  const b = st.blocked;
  if (!b || b.policy !== policy) return false;
  return b.until !== null ? now < b.until : b.commit === commit;
}

// Whether a dry run passed for this filter config (item 2), and whether one is due now.
export const dryOk = (st: FeedState, policy: string) => !!st.dry && st.dry.passed && st.dry.policy === policy;
export function dryDue(st: FeedState, policy: string, now: number): boolean {
  if (!st.dry || st.dry.policy !== policy) return true;
  return !st.dry.passed && now >= st.dry.at + DAY_MS;
}
export function afterDry(st: FeedState, now: number, r: RunResult, policy: string): { state: FeedState; log: string } {
  const passed = r.stored;
  return {
    state: { ...st, dry: { policy, passed, at: now, cls: r.stored ? null : r.cls }, leftOut: r.leftOut ?? st.leftOut },
    log: passed ? "a dry run on the current record and filter config passed; uploads may start" : `a dry run on the current record and filter config was refused (${r.stored ? "" : r.cls}); nothing uploads until one passes`,
  };
}

export type RunResult = ({ stored: true } | { stored: false; cls: FeedClass }) & { leftOut?: LeftOut };

export interface AfterRun { state: FeedState; selfOff?: FeedClass; alarm?: { name: AlarmName; cause: string }; clear?: boolean; log: string }

// What a run at `now` of `commit` under config `policy` changes, and whether the owner hears. The run took
// the record as it stood when it started, so a change that came during the run (lastChange after
// `startedAt`) stays due.
export function afterRun(st: FeedState, startedAt: number, now: number, r: RunResult, commit = "", policy = ""): AfterRun {
  const changeLeft = st.lastChange !== null && st.lastChange > startedAt ? st.lastChange : null;
  const base: FeedState = { ...st, lastRun: now, lastChange: changeLeft, retryAt: null, leftOut: r.leftOut ?? st.leftOut };
  if (r.stored) {
    const raised = Object.values(st.alarms).some(Boolean);
    return {
      state: {
        ...base, lastGood: new Date(now).toISOString(), streak: null, blocked: null, tries: 0, triedCommit: null, afterUnknown: false,
        exported: commit || st.exported, pendingSince: changeLeft, alarms: { off: false, retries: false, stale: false },
      },
      clear: raised,
      log: "uploaded a fresh snapshot",
    };
  }
  const cls = r.cls;
  const prev = st.streak && st.streak.cls === cls ? st.streak : null;
  const streak: Streak = { cls, n: (prev?.n ?? 0) + 1 };
  const state: FeedState = { ...base, lastRefusal: { cls, at: new Date(now).toISOString() }, streak };
  const out: AfterRun = { state, log: `nothing uploaded: refused (${cls})` };
  if (SELF_OFF_CLASSES.includes(cls)) {
    out.selfOff = cls;
    out.log += "; the feed turned itself off";
    if (!st.alarms.off) {
      out.alarm = { name: "off", cause: PLAIN[cls] };
      state.alarms = { ...st.alarms, off: true };
    }
    return out;
  }
  if (TRANSIENT.includes(cls)) {
    const tries = st.triedCommit === commit ? st.tries + 1 : 1;
    state.tries = tries;
    state.triedCommit = commit;
    state.afterUnknown = cls === "unknown-outcome" || st.afterUnknown;
    if (tries < MAX_TRIES) state.retryAt = now + RETRY_MS;
    else {
      state.blocked = { commit, policy, cls, until: null };
      out.log += `; tried ${tries} times, waiting for the next change`;
      if (!st.alarms.retries) {
        out.alarm = { name: "retries", cause: PLAIN[cls] };
        state.alarms = { ...st.alarms, retries: true };
      }
    }
  } else {
    // Deterministic: the same record and config would only be refused again. Tried again once a day,
    // or when the filter config changes; never because the record moved.
    state.blocked = { commit, policy, cls, until: now + DAY_MS };
    state.retryAt = now + DAY_MS;
    state.tries = 0;
    state.triedCommit = null;
  }
  return out;
}

// The owner's alarm for a pending change that hasn't reached the site within DAY_MS (once an episode).
export function staleDue(st: FeedState, now: number): boolean {
  return st.pendingSince !== null && now - st.pendingSince >= DAY_MS && !st.alarms.stale;
}

const counts = (n: LeftOut | null) => (n ? `; last run left out ${n.term + n.unknown} row(s) (${n.term} for a term, ${n.unknown} for an unknown word)` : "");

// The status line Cain and the owner read: the last good upload, the last refusal's class, the rows the
// last run left out by reason (counts only, never a word or a row), and when the next is due.
export function statusLine(st: FeedState, off: string | null, now: number): string {
  if (off) return `surface feed: off (${off})`;
  const policy = st.policySeen ?? "";
  if (!dryOk(st, policy)) {
    const last = st.dry && st.dry.policy === policy ? `the last one was refused (${st.dry.cls}) at ${new Date(st.dry.at).toISOString()}, next at ${new Date(st.dry.at + DAY_MS).toISOString()} or when the filter config changes` : "one runs now";
    return `surface feed: no upload until a dry run on the current record and filter config passes; ${last}${counts(st.leftOut)}`;
  }
  const due = dueAt(st);
  const b = st.blocked;
  const held = b && b.policy === policy && (b.until !== null ? now < b.until : st.seen === null || b.commit === st.seen);
  const next = held
    ? b!.until !== null ? `${new Date(b!.until).toISOString()}, or when the filter config changes` : "waiting for the next change"
    : due === null ? "nothing due" : due <= now ? "now" : new Date(due).toISOString();
  const refusal = st.lastRefusal ? `${st.lastRefusal.cls} at ${st.lastRefusal.at}${st.streak ? `, ${st.streak.n} in a row` : ", since cleared"}` : "none";
  return `surface feed: last good upload ${st.lastGood ?? "never"}; last refusal ${refusal}${counts(st.leftOut)}; next due ${next}`;
}

// The exporter's last stderr line naming its outcome: "unattended: stored." (or, for a dry run, "unattended:
// checked.") or "unattended: refused (<class>); nothing sent.", and its counts line "unattended: left out
// <n> row(s) for a term, <m> for an unknown word.". Only those lines are read; nothing else is kept here.
export function parseOutcome(stderr: string, code: number | null, check = false): RunResult {
  const lines = stderr.split("\n").map((l) => l.trim());
  let leftOut: LeftOut | undefined;
  for (const l of lines) {
    const m = /^unattended: left out (\d+) row\(s\) for a term, (\d+) for an unknown word\.$/.exec(l);
    if (m) leftOut = { term: Number(m[1]), unknown: Number(m[2]) };
  }
  const withCounts = (r: RunResult): RunResult => (leftOut ? { ...r, leftOut } : r);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l === (check ? "unattended: checked." : "unattended: stored.") && code === 0) return withCounts({ stored: true });
    const m = /^unattended: refused \(([a-z-]+)\); nothing sent\.$/.exec(l);
    if (m) return withCounts({ stored: false, cls: (CLASSES as readonly string[]).includes(m[1]) ? (m[1] as FeedClass) : "unknown" });
  }
  return withCounts({ stored: false, cls: "unknown" });
}

// Which of the App options are empty (the feed is off while any is).
export function emptyOptions(env: Record<string, string | undefined>): string[] {
  return OPTION_NAMES.filter((n) => !(env[envName(n)] ?? "").trim());
}
// The option's variable as the run script hands it to the feed, and as the exporter reads it.
export const envName = (option: (typeof OPTION_NAMES)[number]) => option.toUpperCase();
