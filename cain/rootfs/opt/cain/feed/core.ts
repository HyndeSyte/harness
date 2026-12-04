// The surface feed's rules (Cain 0.21.0, DOCS.md "The surface feed"): pure functions, no files, no
// network. feed/main.ts (root) runs them; cain/tests/surface-feed.test.ts tests them.

export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// The key listed active on main when this was built; its private half was in Cain's folder.
export const OLD_KEY_ID = "6cb795b5feece885";
export const OLD_KEY_PATH = "/data/cain/surface/key/surface.key";
export const PUT_HOST = "ingest.heycain.com";
export const PROBE_AGE = 30 * DAY;
export const TOO_OLD = "made_at is more than 24 hours old";
export const SIGNATURE = "signature does not verify under an active key";
// The longest single step of a tick (an exporter run as the uploader); the feed touches its status before
// each long step, and notice.sh alarms when the status is older than FEED_STALE_S (above this plus the
// minute's sleep). A spawn as the assistant or of notice.sh has CHILD_MS.
export const STEP_MS = 6 * MIN, CHILD_MS = 60_000, FEED_STALE_S = 900;
// A blocked prerequisite (the key list, the record, the owner's files) alarms after this long.
export const SETUP_GRACE = DAY;
export const WATCHED = [/^state\/PENDING\.md$/, /^state\/holds\.json$/, /^state\/notes\//];

// The Worker's answer to a probe. "worker" only with the Worker's own JSON body; "access" only with no
// JSON body at all and a refusal Access gives (a redirect, 401 or 403); anything else is unknown.
export interface Answer { from: "worker" | "access" | "unknown"; status: number; error?: string; stored?: boolean }
export function answerOf(status: number, body: string): Answer {
  let j: unknown = undefined;
  try { j = JSON.parse(body); } catch { /* not JSON */ }
  const o = j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  if (o && typeof o.error === "string") return { from: "worker", status, error: o.error.slice(0, 200) };
  if (o && status === 200 && "stored" in o) return { from: "worker", status, stored: true };
  if (j === undefined && (status === 401 || status === 403 || (status >= 300 && status < 400))) return { from: "access", status };
  return { from: "unknown", status };
}
// A probe's verdict: pass, fail (the Worker answered otherwise), or unknown (try again).
export type Want = "fresh" | "refused";
export function verdict(want: Want, a: Answer): "pass" | "fail" | "unknown" {
  if (a.from !== "worker") return "unknown";
  if (want === "fresh") return a.status === 400 && a.error?.startsWith(TOO_OLD) ? "pass" : "fail";
  return a.status === 403 && a.error?.startsWith(SIGNATURE) ? "pass" : "fail";
}

// The key list's active entries (the image's vendored surface/public-keys.txt).
export const activeKeys = (text: string) =>
  text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.endsWith(":retired"));

// Terms the assistant proposes (point 14): plain words only, appended to added-terms.txt by root.
export const TERM_RE = /^[A-Za-z][A-Za-z' -]{1,47}$/;
export const TERMS_MAX_LINES = 200, TERMS_MAX_BYTES = 16 * 1024;
// The added terms file root keeps (the exporter's --added-terms takes up to 64 KB): a merge past it is refused.
export const ADDED_MAX = 64 * 1024;
export function proposedTerms(text: string, have: Set<string>): { add: string[]; bad: number[] } {
  const add: string[] = [], bad: number[] = [];
  if (Buffer.byteLength(text) > TERMS_MAX_BYTES || text.includes("\0")) return { add, bad: [0] };
  text.split("\n").slice(0, TERMS_MAX_LINES).forEach((raw, i) => {
    const t = raw.trim().replace(/\s+/g, " ");
    if (!t) return;
    if (!TERM_RE.test(t)) return void bad.push(i + 1);
    if (!have.has(t.toLowerCase()) && !add.some((a) => a.toLowerCase() === t.toLowerCase())) add.push(t);
  });
  return { add, bad };
}

// The exporter's counts line (surface/export --unattended --dry-run).
// vocab: of the rows up, those that pass only because of the exporter's large word list; allow: those a
// name-like word would have left out but for the owner's allow list (round 2, point 5).
export interface Counts { rowsIn: number; term: number; word: number; other: number; up: number; vocab: number; allow: number }
export function countsOf(stderr: string): Counts | null {
  const m = /^unattended: (\d+) in, (\d+) term, (\d+) word, (\d+) other, (\d+) up, (\d+) by the vocabulary, (\d+) by the allow list\.$/m.exec(stderr);
  if (!m) return null;
  const [rowsIn, term, word, other, up, vocab, allow] = m.slice(1).map(Number);
  return rowsIn === term + word + other + up && vocab <= up && allow <= up ? { rowsIn, term, word, other, up, vocab, allow } : null;
}
export const leftOf = (c: Counts) => c.term + c.word + c.other;
export const approvalOf = (stderr: string) => /--approved (\S+) --approve ([0-9a-f]{64})/.exec(stderr)?.slice(1) ?? null;

// The gate between check and put (design section 6): a jump in rows left out, a jump in new rows up only
// through the vocabulary or the allow list (Cain 0.24.0), or an empty list.
export const isJump = (left: number, base: number) => left >= base + 5 && left >= 2 * base;
// The row digests from the exporter's private report (Cain 0.24.0): digests only, never row text. Null when the
// report has no such line (an exporter from before 0.24.0).
export const ROW_PRINTS = "row digests (rows up only through the large word list or the allow list): ";
export function printsOf(report: string): string[] | null {
  const line = report.split("\n").find((l) => l.startsWith(ROW_PRINTS));
  if (line === undefined) return null;
  const ps = line.slice(ROW_PRINTS.length).split(" ").filter(Boolean);
  return ps.every((x) => /^[0-9a-f]{16}$/.test(x)) ? ps : null;
}
// The rows up only through a word list that are new: not among the known digests (the approved dry run's and
// the last upload's). They hold the upload only when they jump against the reference (the newer of the two),
// in isJump's shape: at least 5 new, and at least as many as the reference had.
export function newRows(prints: string[], known: string[]): number {
  const k = new Set(known);
  return new Set(prints.filter((x) => !k.has(x))).size;
}
// The open rows not up, from the same report (Cain 0.25.2): ids in upper case, or "line:N" for a row with
// no valid id. Null when the report has no such line (an exporter from before 0.25.2) or a token isn't one.
export const ROW_OUT = "rows not up, by id: ";
export function outOf(report: string): string[] | null {
  const line = report.split("\n").find((l) => l.startsWith(ROW_OUT));
  if (line === undefined) return null;
  const ids = line.slice(ROW_OUT.length).split(" ").filter(Boolean);
  return ids.every((x) => /^(?:[A-Z]{1,3}\d+|line:\d+)$/.test(x)) ? [...ids].sort() : null;
}
// Carrying an approval across a new exporter (Cain 0.25.2). The owner's dry run approves his filter and the
// exporter's code together, so a new exporter alone used to need his tap again. Now the feed first runs the
// new exporter on the very commit and filter of the last upload: when it passes and holds back exactly the
// rows that upload held back, with the same counts, the approval carries. Why it doesn't, or null.
export interface Last { commit: string; owner: string; added: string; left: number; up: number; prints?: string[]; policy?: string; out?: string[] }
const same = (a: string[], b: string[]) => { const x = [...a].sort(), y = [...b].sort(); return x.length === y.length && x.every((v, i) => v === y[i]); };
export function carryable(last: Last, policy: string, added: string): string | null {
  if (!last.out) return "the last upload has no list of rows not up";
  if (last.policy !== policy) return "the filter changed since the last upload";
  if (last.added !== added) return "the added terms changed since the last upload";
  return null;
}
export interface Replay { code: number; counts: Counts | null; approval: string[] | null; prints: string[] | null; out: string[] | null }
export function carries(r: Replay, last: Last): string | null {
  if (r.code !== 0 || !r.counts || !r.approval || !r.prints || !r.out) return "the new exporter's check of the last upload failed";
  if (r.counts.rowsIn === 0 || r.counts.up === 0) return "nothing to upload";
  if (leftOf(r.counts) !== last.left || r.counts.up !== last.up) return "other counts than the last upload";
  if (!same(r.out, last.out ?? [])) return "other rows held back than the last upload";
  if (!same(r.prints, last.prints ?? [])) return "other rows up only through a word list than the last upload";
  return null;
}
export function gate(c: Counts, base: number, prints: string[], known: string[], ref: number): "ok" | "jump" | "vocab" | "empty" {
  if (c.rowsIn === 0 || c.up === 0) return "empty";
  if (isJump(leftOf(c), base)) return "jump";
  return isJump(ref + newRows(prints, known), ref) ? "vocab" : "ok";
}

// The notice groups of the feed's alarms (notice.sh's group_of), and the ones a good upload clears together
// ("notice.sh clear surface"). The lock failure has its own group (Cain 0.24.0).
export const GROUPS: Record<string, string> = {
  "surface-off": "surfaceoff", "surface-dropped": "surfacedrop", "surface-empty": "surfaceempty", "surface-rotation": "surfacerot",
  "surface-lock": "surfacelock", "surface-stale": "surfacestale", "surface-setup": "surfacesetup", "surface-ready": "surfaceready",
  "surface-dryrun": "surfacedry", "surface-stopped": "surfacewd",
};
export const FAILURES = ["surface-off", "surface-dropped", "surface-empty", "surface-rotation", "surface-lock"];
// At most one dry run ask a day because of the word-list gate.
export const ASK_GAP = DAY;

// Whether a diff between the last uploaded commit and the tip touches what the exporter reads.
export const touches = (names: string[]) => names.some((n) => WATCHED.some((r) => r.test(n)));

// The mirror's cadence (point 15): ls-remote every minute, 5 minutes after an error.
export const nextLook = (now: number, ok: boolean) => now + (ok ? MIN : 5 * MIN);
// A failed dry run is tried again on the next relevant change, or after 1, 2, 4 ... hours (at most a day).
export const dryBackoff = (n: number) => Math.min(HOUR * 2 ** Math.max(0, n - 1), DAY);

// The rotation's state, kept in rotation.json (answers, times; never a token).
export interface Probe { at: number; answer: Answer; verdict: string }
export interface Rotation {
  a?: Probe;                                   // Phase A: the old key with the new tokens, "fresh"
  b?: { at: number; key: string; opts: string; b0: Probe; b1: Probe; pass: boolean };
  bSince?: number;                             // first Phase B attempt not yet passed
  bTried?: number;                             // the last attempt: at most one an hour
}
// Whether Phase B stands for uploads now (point 9): passed under 25 hours ago, for this key and options.
export const bStands = (r: Rotation, key: string, opts: string, now: number) =>
  !!r.b && r.b.pass && r.b.key === key && r.b.opts === opts && now - r.b.at < 25 * HOUR;
// Whether Phase B runs this tick: never passed (hourly), other key or options, or a day since.
export function bDue(r: Rotation, key: string, opts: string, now: number): boolean {
  if (!r.b || r.b.key !== key || r.b.opts !== opts) return true;
  return now - r.b.at >= (r.b.pass ? DAY : HOUR);
}

// The rotation alarms (points 5, 8): why surface-rotation stands now, or null.
export interface Setup { firstStart: number; optsOk: boolean; expires?: string; aPassed: boolean; bFailedSince?: number }
export function rotationAlarm(s: Setup, now: number): string | null {
  if (!s.optsOk && now - s.firstStart >= DAY) return "the feed's options are not set";
  if (!s.aPassed && now - s.firstStart >= DAY) return "the old key has not been checked live";
  if (s.bFailedSince !== undefined && now - s.bFailedSince >= DAY) return "the rotation is not proven";
  const exp = s.expires ? Date.parse(s.expires + "T00:00:00Z") : NaN;
  if (s.optsOk && now >= exp - 30 * DAY) return "the Access service token expires within 30 days";
  return null;
}
