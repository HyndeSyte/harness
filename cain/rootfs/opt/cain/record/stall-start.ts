// The nightly stall check, started on time (0.35.7). It is a GitHub workflow in the record repository, and
// GitHub starts this account's schedules hours late, so it missed the morning message. The record keeper's
// loop (main.ts, keep) calls this at every pass: from 3:20 AM local time, on a day with no run yet, it asks
// GitHub to start the check. GitHub's own schedule stays as the backup.
//
// How it asks: POST /repos/<record>/dispatches (a repository_dispatch named EVENT, which the workflow
// listens for). That needs only Contents write, which the keeper's token has. The workflow_dispatch call and
// the list of runs would need Actions, which it lacks and doesn't get. So whether a run happened is read
// from what a run leaves in the record: the "Last run" line of state/stall-check.md, applied by the keeper.
// A dry run leaves none. A run still going isn't seen; the check itself does no harm run twice.
//
// Nothing here is reachable from Cain's session: no request, file or command of his leads to it, the token
// is the keeper's own, and the event's name and the repository are fixed. The most his session could do is
// write a "Last run" of today into the record, which starts nothing.
import { readFileSync } from "node:fs";

export const REPORT = "state/stall-check.md";
export const EVENT = "stall-check";
export const FROM = "0320", SAY = "0500", UNTIL = "0800";   // local: first start, when a miss is told, no start from here on (the morning message is out)
export const WAIT_MS = 15 * 60_000;    // between tries, and what a started run gets to land
export const MAX_TRIES = 6, MAX_STARTED = 2;   // a day: starts asked for, and starts GitHub took

export type Post = (url: string, init: { method: string; headers: Record<string, string>; body: string; redirect: "error"; signal: AbortSignal }) =>
  Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
export type StallDeps = {
  remote: string; token?: string; tz: string; file: string;   // file: what was tried, root's, so a restart keeps the bound
  report: () => string | null;          // state/stall-check.md as the keeper has it
  say: (line: string) => void; log: (line: string) => void;
  save: (file: string, text: string) => void; post?: Post;
};
type Mem = { day: string; tries: number; started: number; last: number; why: string; told: boolean; refused: boolean };

const dayOf = (at: Date, tz: string) => at.toLocaleDateString("en-CA", { timeZone: tz });
const hmOf = (at: Date, tz: string) => at.toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(":", "");
export function ranOn(report: string | null, tz: string): string | null {
  const m = /^Last run: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)(?: |\r?$)/m.exec(report ?? "");
  return m && !Number.isNaN(Date.parse(m[1])) ? dayOf(new Date(m[1]), tz) : null;
}
export const repoOf = (remote: string) => /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}?)(?:\.git)?$/.exec(remote)?.[1] ?? null;

export const refusedLine = (status: number) => `GitHub refused to let the record keeper start the nightly stall check (HTTP ${status}), so it runs only on GitHub's own late schedule. `
  + "The keeper's github_token needs Contents: read and write on the record repository, and no other permission. This is said once, until a start is taken again.";
export const missedLine = (why: string) => `The nightly stall check has not run yet today: ${why}. GitHub's own schedule may still run it later today. `
  + "Look into why as your own work: the stall-check workflow's runs in the record repository.";

const fresh = (day: string, refused: boolean): Mem => ({ day, tries: 0, started: 0, last: 0, why: "", told: false, refused });
function load(file: string): Mem | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")), n = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;
    return typeof j.day === "string" && n(j.tries) && n(j.started) && n(j.last)
      ? { day: j.day, tries: j.tries, started: j.started, last: j.last, why: String(j.why ?? "").slice(0, 200), told: j.told === true, refused: j.refused === true } : null;
  } catch { return null; }   // none yet, or unreadable: the day starts over, still bounded
}

// One ask. Only the status is kept: nothing GitHub says goes into a line or the log.
async function ask(repo: string, token: string, post: Post): Promise<"started" | { refused: number } | { failed: string }> {
  try {
    const r = await post(`https://api.github.com/repos/${repo}/dispatches`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "cain-record-keeper", "content-type": "application/json" },
      body: JSON.stringify({ event_type: EVENT }) });
    if (r.status === 204) return "started";
    const limited = r.status === 429 || (r.status === 403 && (r.headers.get("retry-after") !== null || r.headers.get("x-ratelimit-remaining") === "0"
      || /rate limit/i.test(await r.text().catch(() => ""))));
    if (!limited && r.status >= 400 && r.status < 500 && r.status !== 408) return { refused: r.status };
    return { failed: limited ? "GitHub is limiting requests" : `GitHub answered HTTP ${r.status}` };
  } catch { return { failed: "GitHub couldn't be reached" }; }
}

// The keeper's part, called at every pass. It never throws.
export function stallStarter(d: StallDeps): (now: number) => Promise<void> {
  const repo = repoOf(d.remote), post = d.post ?? (fetch as unknown as Post);
  let mem: Mem | null = null, done = "";   // done: the day nothing is left to do
  const keep = (m: Mem) => {
    mem = m;
    try { d.save(d.file, JSON.stringify(m)); } catch (e) { d.log(`couldn't save what was tried for the stall check (${(e as Error).message}); kept in memory`); }
  };
  return async (nowMs) => {
    if (!repo || !d.token) return;
    const now = new Date(nowMs), day = dayOf(now, d.tz);
    if (done === day) return;
    const hm = hmOf(now, d.tz);
    if (hm < FROM) return;
    try {
      mem ??= load(d.file);
      let m = mem && mem.day === day ? mem : (mem = fresh(day, mem?.refused ?? false));
      if (m.told) { done = day; return; }
      // The clock may have been set back since the last try: then it isn't waited for.
      if (m.tries && nowMs >= m.last && nowMs - m.last < WAIT_MS) return;
      if (ranOn(d.report(), d.tz) === day) { done = day; return; }
      if (hm >= UNTIL && !m.tries) { done = day; return; }   // on again only now: the morning message says the check didn't run
      if (hm >= SAY && (m.tries >= 3 || m.started >= MAX_STARTED || hm >= UNTIL)) {
        keep({ ...m, told: true });
        d.say(missedLine(m.why));
        return;
      }
      if (hm >= UNTIL || m.tries >= MAX_TRIES || m.started >= MAX_STARTED) return;
      // Counted before it is asked, so an App that stops midway never asks without bound.
      keep(m = { ...m, tries: m.tries + 1, last: nowMs, why: "the App stopped while asking GitHub to start it" });
      const r = await ask(repo, d.token, post);
      if (r === "started") {
        d.log("asked GitHub to start the nightly stall check");
        keep({ ...m, started: m.started + 1, refused: false, why: "GitHub took the start, but no run has reached the record" });
      } else if ("refused" in r) {
        d.log(`GitHub refused to start the nightly stall check (HTTP ${r.refused})`);
        keep({ ...m, told: true, refused: true });   // no more tries today; one try a day from here on
        if (!m.refused) d.say(refusedLine(r.refused));
      } else {
        d.log(`the nightly stall check wasn't started: ${r.failed}`);
        keep({ ...m, why: r.failed });
      }
    } catch (e) { d.log(`starting the stall check: ${(e as Error).message}`); }
  };
}
