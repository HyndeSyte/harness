// The nightly stall check, started on time (0.35.7). It is a GitHub workflow in the record repository, and
// GitHub starts this account's schedules hours late, so it missed the morning message. The record keeper's
// loop (main.ts, keep) calls this at every pass: from 3:20 AM local time, on a day with no run yet, it asks
// GitHub to start the check. GitHub's own schedule stays as the backup.
//
// How it asks: POST /repos/<record>/dispatches (a repository_dispatch named EVENT, which the workflow
// listens for). That needs only Contents write, which the keeper's token has. The workflow_dispatch call and
// the list of runs would need Actions, which it lacks and doesn't get. So whether a run happened is read
// from what a run leaves in the record: the "Last run" line at the top of state/stall-check.md, which only the
// workflow writes, directly on main (no request may write that file, core.ts). It counts for tonight only from
// 2 AM local. A dry run leaves none. A run still going isn't seen.
//
// Once GitHub takes a start (204), no other is sent that night: the workflow's concurrency group and early exit
// keep a second run away, and the 5 AM line says if nothing landed. Only answers that leave it open whether a
// start was taken (no answer, 5xx, a rate limit, another 4xx) are tried again, within the bound.
//
// Nothing here is reachable from Cain's session: no request, file or command of his leads to it, the token
// is the keeper's own, and the event's name and the repository are fixed.
import { readFileSync } from "node:fs";

export const REPORT = "state/stall-check.md";
export const EVENT = "stall-check";
export const FROM = "0320", SAY = "0500", UNTIL = "0800";   // local: first start, when a miss is told, no start from here on (the morning message is out)
export const TONIGHT = "0200";         // local: a Last run counts for tonight only from here on
export const WAIT_MS = 15 * 60_000;    // between tries
export const SETTLE_MS = 30 * 60_000;  // what a start GitHub took gets to land before a miss is told
export const ASK_MS = 5_000;           // one ask's timeout, so the keeper's loop is never held long
export const MAX_TRIES = 6;            // a day: starts asked for. One GitHub took is the last that night.

export type Post = (url: string, init: { method: string; headers: Record<string, string>; body: string; redirect: "error"; signal: AbortSignal }) =>
  Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
export type StallDeps = {
  remote: string; token?: string; tz: string; file: string;   // file: what was tried, root's, so a restart keeps the bound
  report: () => string | null;          // state/stall-check.md as the keeper has it
  say: (line: string) => void;          // throws when the line didn't reach Cain
  log: (line: string) => void;
  save: (file: string, text: string) => void; post?: Post;
};
// halt: no more starts today. quiet: no miss line today (told, or a refusal day). refused: a refusal was told
// and no start taken since. prev404: the last try was answered 404. pending: a line not yet through to Cain.
type Pending = { kind: "refused" | "missed"; line: string };
type Mem = { day: string; tries: number; last: number; why: string; startedAt: number; halt: boolean; quiet: boolean;
  refused: boolean; prev404: boolean; pending: Pending | null };

const dayOf = (at: Date, tz: string) => at.toLocaleDateString("en-CA", { timeZone: tz });
const hmOf = (at: Date, tz: string) => at.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(":", "");
// The Last run line exactly as the workflow writes it, at the top of the file: after the title and blank
// lines only. A "Last run" anywhere else in the file is not read.
export function lastRun(report: string | null): Date | null {
  for (const line of (report ?? "").split("\n").map((l) => l.replace(/\r$/, ""))) {
    if (line.trim() === "" || /^# /.test(line)) continue;
    const m = /^Last run: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)(?: \([^()\n]{1,80}\))?$/.exec(line);
    return m && !Number.isNaN(Date.parse(m[1])) ? new Date(m[1]) : null;
  }
  return null;
}
// It ran tonight: a Last run of today, at or after 2 AM local.
export function ranTonight(report: string | null, tz: string, now: Date): boolean {
  const t = lastRun(report);
  return t !== null && dayOf(t, tz) === dayOf(now, tz) && hmOf(t, tz) >= TONIGHT;
}
export const repoOf = (remote: string) => /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}?)(?:\.git)?$/.exec(remote)?.[1] ?? null;

export const refusedLine = (status: number) => `GitHub refused to let the record keeper start the nightly stall check (HTTP ${status}), so it runs only on GitHub's own late schedule. `
  + "The keeper's github_token needs Contents: read and write on the record repository, and no other permission. This is said once, until a start is taken again.";
export const missedLine = (why: string) => `The nightly stall check has not run yet today: ${why}. GitHub's own schedule may still run it later today. `
  + "Look into why as your own work: the stall-check workflow's runs in the record repository.";
export const takenLine = "The nightly stall check has not run yet today: GitHub took the record keeper's start, but nothing ran. "
  + `Check that the stall-check workflow in the record repository listens for repository_dispatch ${EVENT} (types: [${EVENT}]). `
  + "GitHub's own schedule may still run it later today. Look into it as your own work.";

const fresh = (day: string, was: Mem | null): Mem => ({ day, tries: 0, last: 0, why: "", startedAt: 0, halt: false, quiet: false,
  refused: was?.refused ?? false, prev404: false, pending: was?.pending?.kind === "refused" ? was.pending : null });   // a stale miss line is dropped
function load(file: string): Mem | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")), n = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;
    const p = j.pending, pending = p && (p.kind === "refused" || p.kind === "missed") && typeof p.line === "string" ? { kind: p.kind, line: p.line.slice(0, 600) } as Pending : null;
    return typeof j.day === "string" && n(j.tries) && n(j.last) && n(j.startedAt)
      ? { day: j.day, tries: j.tries, last: j.last, why: String(j.why ?? "").slice(0, 200), startedAt: j.startedAt, halt: j.halt === true,
        quiet: j.quiet === true, refused: j.refused === true, prev404: j.prev404 === true, pending } : null;
  } catch { return null; }   // none yet, or unreadable: the day starts over, still bounded
}

// One ask. Only the status is kept: nothing GitHub says goes into a line or the log.
// refused: an answer that says the keeper may not (401, a 403 that isn't a rate limit, a 404 twice).
// failed: anything that leaves it open whether a start was taken, or another 4xx; tried again within the bound.
type Answer = "started" | { refused: number } | { failed: string; status?: number };
async function ask(repo: string, token: string, post: Post): Promise<Answer> {
  try {
    const r = await post(`https://api.github.com/repos/${repo}/dispatches`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(ASK_MS),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "cain-record-keeper", "content-type": "application/json" },
      body: JSON.stringify({ event_type: EVENT }) });
    if (r.status === 204) return "started";
    const limited = r.status === 429 || (r.status === 403 && (r.headers.get("retry-after") !== null || r.headers.get("x-ratelimit-remaining") === "0"
      || /rate limit/i.test(await r.text().catch(() => ""))));
    if (r.status === 401 || (r.status === 403 && !limited)) return { refused: r.status };
    return { failed: limited ? "GitHub is limiting requests" : `GitHub answered HTTP ${r.status}`, status: r.status };
  } catch { return { failed: "GitHub couldn't be reached" }; }
}

// The keeper's part, called at every pass. It never throws, and it never holds the pass: while a start is
// being asked, a pass returns at once (the keeper doesn't wait for it, main.ts).
export function stallStarter(d: StallDeps): (now: number) => Promise<void> {
  const repo = repoOf(d.remote), post = d.post ?? (fetch as unknown as Post);
  let mem: Mem | null = null, done = "", asking = false;   // done: the day nothing is left to do
  const keep = (m: Mem) => {
    mem = m;
    try { d.save(d.file, JSON.stringify(m)); } catch (e) { d.log(`couldn't save what was tried for the stall check (${(e as Error).message}); kept in memory`); }
    return m;
  };
  // A line is kept as pending until Cain's queue took it; a failed relay is tried again next pass.
  const tell = (m: Mem): Mem => {
    if (!m.pending) return m;
    try { d.say(m.pending.line); } catch (e) { d.log(`couldn't tell Cain about the stall check (${(e as Error).message}); trying again next pass`); return m; }
    return keep({ ...m, pending: null });
  };
  return async (nowMs) => {
    if (!repo || !d.token || asking) return;
    const now = new Date(nowMs), day = dayOf(now, d.tz);
    if (done === day) return;
    const hm = hmOf(now, d.tz);
    if (hm < FROM) return;
    try {
      mem ??= load(d.file);
      let m: Mem = mem && mem.day === day ? mem : keep(fresh(day, mem));
      const ran = ranTonight(d.report(), d.tz, now);
      // Checked again just before it is said: a miss line for a run that has since landed is dropped.
      if (m.pending?.kind === "missed" && ran) m = keep({ ...m, pending: null });
      m = tell(m);
      if (m.pending) return;
      if (ran) { done = day; return; }
      if (m.quiet && (m.halt || hm >= UNTIL)) { done = day; return; }
      if (hm >= UNTIL && !m.tries) { done = day; return; }   // on again only now: the morning message says the check didn't run
      // The clock may have been set back since the last try: then it isn't waited for.
      if (m.tries && !m.startedAt && nowMs >= m.last && nowMs - m.last < WAIT_MS) return;
      if (!m.quiet && hm >= SAY) {
        const settled = m.startedAt ? nowMs - m.startedAt >= SETTLE_MS || nowMs < m.startedAt : m.tries >= 3 || (m.tries > 0 && hm >= UNTIL);
        if (settled) {
          m = tell(keep({ ...m, quiet: true, halt: true, pending: { kind: "missed", line: m.startedAt ? takenLine : missedLine(m.why) } }));
          return;
        }
      }
      if (m.halt || hm >= UNTIL || m.tries >= MAX_TRIES) return;
      // Counted before it is asked, so an App that stops midway never asks without bound.
      const at = nowMs;
      m = keep({ ...m, tries: m.tries + 1, last: at, why: "the App stopped while asking GitHub to start it" });
      asking = true;
      let r: Answer;
      try { r = await ask(repo, d.token, post); } finally { asking = false; }
      if (r === "started") {
        d.log("asked GitHub to start the nightly stall check");   // and no more starts tonight: the miss line says if nothing ran
        keep({ ...m, startedAt: at, halt: true, refused: false, prev404: false, why: "GitHub took the start, but no run has reached the record" });
      } else if ("refused" in r || (r.status === 404 && m.prev404)) {
        const status = "refused" in r ? r.refused : 404;
        d.log(`GitHub refused to start the nightly stall check (HTTP ${status})`);
        const told = m.refused || m.startedAt > 0;   // told before, or a start was taken today: no refusal line
        tell(keep({ ...m, halt: true, quiet: true, refused: true, prev404: false, pending: told ? m.pending : { kind: "refused", line: refusedLine(status) } }));
      } else {
        d.log(`the nightly stall check wasn't started: ${r.failed}`);
        keep({ ...m, why: r.failed, prev404: r.status === 404 });
      }
    } catch (e) { d.log(`starting the stall check: ${(e as Error).message}`); }
  };
}
