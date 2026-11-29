// The problem-finder's signals (Cain 0.20.0): what the record, GitHub and the review service's own files
// show went wrong over the last days, as numbers and short evidence lines. Pure functions, no I/O, so
// each is tested on fixtures (tests/improve.test.ts); main.ts reads the files and GitHub and hands them in.
//
// Why it exists: Dane found the harness's problems by pushing on them. About one in five of his
// messages from Nov 23 to 29 chased something stuck, slow, wasteful or repeated, and each of those was
// in this data days before he said it: made-up test keys failing the secrets check on PR after PR, the
// usage guard holding all ordinary work, changes stuck after their last review round once main moved.
// These signals are how the harness sees that itself.
import { cells, itemKnown, openRows } from "../record/core.ts";
import { privacyCheck, type Brief } from "../review/core.ts";
import { countedRounds, decisionOf, type Rounds } from "../review/rounds.ts";

export const HOUR = 3_600_000, DAY = 24 * HOUR;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// YYYY-MM-DD of an instant in his time zone.
export const ymd = (d: Date, tz: string) => d.toLocaleDateString("en-CA", { timeZone: tz });
// The day n days before a YYYY-MM-DD (calendar arithmetic at noon UTC, so no zone or DST shift matters).
export const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) - n * DAY).toISOString().slice(0, 10);
// The Monday that starts the week a day is in: the scoreboard keeps one row per week.
export function weekOf(day: string): string {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();   // 0 Sunday
  return daysBefore(day, (dow + 6) % 7);
}

// ---- His messages (state/intake.md) ----
// Rows are `| Nov 29 | channel, time | "his words" | what happened |`, newest at the bottom. The year
// isn't written: it is today's, or last year's when that date would be more than a day ahead.
export type IntakeRow = { day: string; channel: string; words: string };
export function intakeDay(cell: string, today: string): string | null {
  const m = /^([A-Z][a-z]{2})\s+(\d{1,2})$/.exec(cell.trim());
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1]);
  if (mo < 0) return null;
  let y = Number(today.slice(0, 4));
  const mk = (yy: number) => `${yy}-${String(mo + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  if (mk(y) > daysBefore(today, -1)) y--;
  return mk(y);
}
export function parseIntake(text: string | null, today: string): IntakeRow[] {
  const out: IntakeRow[] = [];
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    const c = cells(line);
    if (c.length < 3) continue;
    const day = intakeDay(c[0], today);
    if (!day) continue;
    out.push({ day, channel: c[1], words: c[2] });
  }
  return out;
}
export function inWindow(rows: IntakeRow[], today: string, days: number): IntakeRow[] {
  const from = daysBefore(today, days - 1);
  return rows.filter((r) => r.day >= from && r.day <= today);
}

// ---- The open list (state/PENDING.md) and the record's history (git log subjects) ----
export type PendingRow = { id: string; item: string; who: string; next: string; waits: string; done: string; since: string };
export function parsePending(text: string | null): PendingRow[] {
  if (!text) return [];
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^##\s+Open\s*$/i.test(l.replace(/\r$/, "")));
  const head = at < 0 ? -1 : lines.findIndex((l, i) => i > at && l.trim().startsWith("|"));
  if (head < 0) return [];
  const cols = cells(lines[head]);
  const col = (cs: string[], name: string) => cs[cols.indexOf(name)] ?? "";
  const out: PendingRow[] = [];
  for (const [id, rows] of openRows(text)) {
    const cs = cells(rows[0]);
    out.push({ id, item: col(cs, "Item"), who: col(cs, "Who"), next: col(cs, "Next step"), waits: col(cs, "Waits for"),
      done: col(cs, "Done when"), since: col(cs, "Since") || col(cs, "Added") });
  }
  return out;
}
// One commit: when (ms) and its subject. main.ts reads `git log --format=%ct%x09%s`.
export type Commit = { at: number; subject: string };
export function parseLog(text: string): Commit[] {
  const out: Commit[] = [];
  for (const line of text.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const s = Number(line.slice(0, tab));
    if (Number.isFinite(s) && s > 0) out.push({ at: s * 1000, subject: line.slice(tab + 1) });
  }
  return out;
}
// Whether a commit subject names an item: the id as a word (P193), or inside the request id the
// keeper appends ("request cain-2026-11-29-0958-p193-mrun"), where Cain writes it in lower case.
export const namer = (id: string) => new RegExp(`(?<![A-Za-z0-9])${id.replace(/[^A-Za-z0-9]/g, "")}(?![0-9])`, "i");
export function names(subject: string, id: string): boolean { return namer(id).test(subject); }
const BUILD_RUN = /\bBuild running\b/i;

// A row's "Waits for" that still holds: a date still ahead ("after Dec 8"), or an item still open
// ("P18", "after P07"). Such a row is waiting by design, not stuck.
export function waitsYet(waits: string, open: Set<string>, today: string): boolean {
  const w = waits.trim();
  if (!w) return false;
  const date = /([A-Z][a-z]{2}\s+\d{1,2})/.exec(w);
  if (date) {
    // This year's date, or next year's when that would be half a year back ("after Jan 5", read in December).
    let d = intakeDay(date[1], `${today.slice(0, 4)}-12-31`);
    if (d && d < daysBefore(today, 180)) d = `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`;
    if (d && d > today) return true;
  }
  for (const m of w.matchAll(/\bP\d{1,4}\b/gi)) if (open.has(m[0].toUpperCase())) return true;
  return false;
}

export type StuckItem = { id: string; item: string; who: string; idleHours: number };
export type ManyRuns = { id: string; item: string; runs: number };
// stale: open Build or Cain rows with no movement in the whole window, counted apart (the laptop, Nov 29:
// on the first dry run 70 rows showed as stuck, most of them backlog untouched for weeks, which drowned the
// few active items that had just stopped moving).
export type Stuck = { stuck: StuckItem[]; stale: number; manyRuns: ManyRuns[]; reopened: string[] };
// Rows Who Build or Cain whose last mention in the record's history is over 24 hours old (and that
// aren't waiting on a date or another open item); items with 3 or more Build runs over their life, or
// reopened in the window. A row never mentioned in the history counts from its Since date.
export function stuckItems(pending: PendingRow[], log: Commit[], now: Date, today: string, days: number): Stuck {
  const open = new Set(pending.map((p) => p.id.toUpperCase()));
  const from = now.getTime() - days * DAY;
  const stuck: StuckItem[] = [], manyRuns: ManyRuns[] = [], reopened: string[] = [];
  let stale = 0;
  for (const p of pending) {
    const re = namer(p.id);
    const mine = log.filter((c) => re.test(c.subject));
    const who = p.who.replace(/\*/g, "").trim();
    if (/^(build|cain)$/i.test(who) && !waitsYet(p.waits, open, today)) {
      let last = mine.reduce((m, c) => Math.max(m, c.at), 0);
      if (!last) { const d = intakeDay(p.since, today); if (d) last = Date.parse(`${d}T12:00:00Z`); }
      const idle = last ? (now.getTime() - last) / HOUR : Infinity;
      if (idle > days * 24) stale++;
      else if (idle > 24) stuck.push({ id: p.id, item: p.item, who, idleHours: Number.isFinite(idle) ? Math.round(idle) : -1 });
    }
    const runs = mine.filter((c) => BUILD_RUN.test(c.subject)).length;
    if (runs >= 3) manyRuns.push({ id: p.id, item: p.item, runs });
    if (mine.some((c) => c.at >= from && /\breopen/i.test(c.subject))) reopened.push(p.id);
  }
  stuck.sort((a, b) => (b.idleHours < 0 ? 1e9 : b.idleHours) - (a.idleHours < 0 ? 1e9 : a.idleHours));
  manyRuns.sort((a, b) => b.runs - a.runs);
  return { stuck, stale, manyRuns, reopened };
}

// The next free item id: one past the highest P number the open list, its Done table, the history or
// the finder's own filings have used, and not known to the record.
export function nextItemId(pendingText: string | null, log: Commit[], filed: string[]): string {
  let max = 0;
  const scan = (s: string) => { for (const m of s.matchAll(/(?<![A-Za-z0-9])p(\d{1,4})(?![0-9])/gi)) max = Math.max(max, Number(m[1])); };
  scan(pendingText ?? ""); for (const c of log) scan(c.subject); for (const f of filed) scan(f);
  let n = max + 1;
  while (itemKnown(pendingText, `P${n}`)) n++;
  return `P${n}`;
}

// ---- GitHub: pull requests, failed runs, check runs, commits ----
export type Pull = { number: number; title: string; body: string; created_at: string; merged_at: string | null;
  closed_at: string | null; state: string; head_sha: string; head_ref: string; bot: boolean; updated_at: string };
export type Run = { id: number; name: string; head_sha: string; head_branch: string; created_at: string; conclusion: string | null; event: string };
export type CheckRun = { name: string; conclusion: string | null; status: string };
export type PrCommit = { sha: string; at: string; message: string };

export function pullOf(j: any): Pull | null {
  if (!j || typeof j.number !== "number") return null;
  return { number: j.number, title: String(j.title ?? ""), body: String(j.body ?? ""), created_at: String(j.created_at ?? ""),
    merged_at: j.merged_at ? String(j.merged_at) : null, closed_at: j.closed_at ? String(j.closed_at) : null, state: String(j.state ?? ""),
    head_sha: String(j.head?.sha ?? ""), head_ref: String(j.head?.ref ?? ""), bot: j.user?.type === "Bot", updated_at: String(j.updated_at ?? "") };
}
// The pull requests the window is about: the harness's own (not a bot's), opened, merged or still open
// and touched in the window.
export function windowPulls(all: Pull[], now: Date, days: number): Pull[] {
  const from = new Date(now.getTime() - days * DAY).toISOString();
  return all.filter((p) => !p.bot && (p.created_at >= from || (p.merged_at ?? "") >= from || (p.state === "open" && p.updated_at >= from)));
}
export const mergedIn = (ps: Pull[], fromIso: string, toIso = "9999") => ps.filter((p) => p.merged_at && p.merged_at >= fromIso && p.merged_at < toIso);

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
export type CheckFail = { name: string; prs: number[]; heads: number };
// Per check name: the pull requests and heads it failed on. A head's check runs (read per head sha) say
// which checks failed; a failed run on a head whose check runs weren't read counts under its workflow's
// name. The same check failing on 2 or more pull requests is a repeat.
export function failedChecks(pulls: Pull[], runs: Run[], checks: Map<string, CheckRun[]>): { checks: CheckFail[]; repeats: CheckFail[]; heads: number } {
  const byRef = new Map(pulls.map((p) => [p.head_ref, p]));
  const seen = new Map<string, { prs: Set<number>; heads: Set<string> }>();
  const failedHeads = new Set<string>();
  const add = (name: string, pr: number, sha: string) => {
    const e = seen.get(name) ?? { prs: new Set(), heads: new Set() };
    e.prs.add(pr); e.heads.add(sha); seen.set(name, e); failedHeads.add(sha);
  };
  const done = new Set<string>();
  for (const r of runs) {
    if (!FAILED.has(String(r.conclusion))) continue;
    const p = byRef.get(r.head_branch);
    if (!p) continue;
    const cr = checks.get(r.head_sha);
    if (cr) {
      if (done.has(r.head_sha)) continue;
      done.add(r.head_sha);
      for (const c of cr) if (FAILED.has(String(c.conclusion))) add(c.name, p.number, r.head_sha);
    } else add(r.name, p.number, r.head_sha);
  }
  const list = [...seen].map(([name, e]) => ({ name, prs: [...e.prs].sort((a, b) => a - b), heads: e.heads.size }))
    .sort((a, b) => b.prs.length - a.prs.length || b.heads - a.heads || a.name.localeCompare(b.name));
  return { checks: list, repeats: list.filter((c) => c.prs.length >= 2), heads: failedHeads.size };
}

// Redo Builds per shipped change: commits pushed after the pull request opened, per merged one, with
// how many of them took main in again (a merge commit), the case where a finished change got stuck
// once main moved.
export type Redo = { pr: number; after: number; merges: number };
export function redoBuilds(merged: Pull[], commits: Map<number, PrCommit[]>): { per: Redo[]; mean: number | null; read: number } {
  const per: Redo[] = [];
  for (const p of merged) {
    const cs = commits.get(p.number);
    if (!cs) continue;
    const opened = Date.parse(p.created_at) + 60_000;
    const after = cs.filter((c) => Date.parse(c.at) > opened);
    per.push({ pr: p.number, after: after.length, merges: after.filter((c) => /^Merge (remote-tracking )?branch\b/.test(c.message)).length });
  }
  const mean = per.length ? per.reduce((s, r) => s + r.after, 0) / per.length : null;
  return { per: per.sort((a, b) => b.after - a.after), mean, read: per.length };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
// Ask to landed: hours from a pull request opening to its merge into main. Installed time isn't known
// here, so this is "landed", and the scoreboard says so.
export function askToLanded(merged: Pull[]): number | null {
  return median(merged.map((p) => (Date.parse(p.merged_at!) - Date.parse(p.created_at)) / HOUR).filter((h) => Number.isFinite(h) && h >= 0));
}

// ---- Review rounds and holds (the runner's rounds file, and its queue for heads) ----
export type QueueReview = { id: string; created_at: string; status: string; change?: string; head?: string | null };
export type RoundsSignal = { changes: number; rounds: number; perChange: number | null; atCap: string[]; held: string[]; movedAfterCap: string[] };
export function reviewRounds(r: Rounds | null, queue: QueueReview[], pulls: Pull[], cap: number, now: Date, days: number): RoundsSignal {
  const from = new Date(now.getTime() - days * DAY).toISOString();
  const out: RoundsSignal = { changes: 0, rounds: 0, perChange: null, atCap: [], held: [], movedAfterCap: [] };
  if (!r) return out;
  for (const key of Object.keys(r.changes)) {
    const rounds = countedRounds(r, key).filter((x) => x.key === key);
    if (!rounds.some((x) => x.at >= from)) continue;
    out.changes++; out.rounds += rounds.length;
    if (countedRounds(r, key).length >= cap) {
      out.atCap.push(key);
      if (decisionOf(r, key)) out.held.push(key);
      // At the cap, then the head moved: the change had to take main again (or more fixes) with no
      // round left to review the new head.
      const m = /^pr-(\d+)$/.exec(key);
      const p = m ? pulls.find((x) => x.number === Number(m[1])) : undefined;
      const lastId = rounds[rounds.length - 1]?.id;
      const head = queue.find((q) => q.id === lastId)?.head;
      if (p && head && p.head_sha && head.toLowerCase() !== p.head_sha.toLowerCase()) out.movedAfterCap.push(key);
    }
  }
  out.perChange = out.changes ? out.rounds / out.changes : null;
  return out;
}

// ---- Spend (the runner's day ledger, review-spend-days.json) ----
export function spendIn(days: Record<string, Record<string, { usd?: number }>>, today: string, n: number): number {
  const from = daysBefore(today, n - 1);
  let usd = 0;
  for (const [d, seats] of Object.entries(days ?? {})) if (d >= from && d <= today) for (const s of Object.values(seats ?? {})) usd += Number(s?.usd) || 0;
  return Number(usd.toFixed(4));
}

// ---- The privacy check before any text leaves the Pi ----
// The same check the review briefs pass (review/core.ts privacyCheck: the built-in email, phone,
// account and SSN patterns and the owner's private-terms list), one text at a time: a text that
// matches is replaced by "[private]" and still counted. With no usable list nothing may leave (ok false).
export const PRIVATE = "[private]";
export function redact(texts: string[], termsText: string | null): { ok: true; texts: string[]; redacted: number } | { ok: false; why: string } {
  const probe: Brief = { id: "improve-check", topic: "check", question: "check", body: "check", needs_facts: false, consequential: false };
  const first = privacyCheck(probe, termsText);
  if (!first.ok) return { ok: false, why: first.why.join("; ") };
  let n = 0;
  const out = texts.map((t) => {
    const body = String(t ?? "").slice(0, 50_000) || " ";
    const c = privacyCheck({ ...probe, body: body.trim() ? body : "empty" }, termsText);
    if (c.ok) return t;
    n++; return PRIVATE;
  });
  return { ok: true, texts: out, redacted: n };
}
// Whether one whole outbound text passes (the prompt as it will be sent, checked once more as a whole).
// A brief's body holds at most 60,000 characters, so a longer prompt is checked in pieces of whole lines;
// every piece must pass. A prompt over 200,000 characters doesn't (nothing the finder sends is near it).
export function passes(text: string, termsText: string | null): boolean {
  if (text.length > 200_000) return false;
  const pieces: string[] = [];
  let cur = "";
  for (const l of text.split("\n")) {
    if (cur && cur.length + l.length + 1 > 50_000) { pieces.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + l.slice(0, 50_000);
  }
  pieces.push(cur);
  const probe: Brief = { id: "improve-check", topic: "check", question: "check", body: "empty", needs_facts: false, consequential: false };
  return pieces.every((p) => privacyCheck({ ...probe, body: p.trim() ? p : "empty" }, termsText).ok);
}
