// Jobs that didn't finish: one push, once a job, in plain words. Read by the probe's loop (main.ts) every
// 5 minutes, as root, with no model call. There is no list of jobs here and nobody adds to one: each job is
// read from what its own work already leaves behind, and its due time is worked out from that.
//   a Build or an install of Cain's   his hold marked "job" in the record keeper's own file. A Build can't
//                                     start without one (hooks/remote-trigger.ts). Late: BUILD_H or SHIP_H
//                                     hours after his last word on it, or after the Build's start if later.
//                                     One the usage guard refused and nothing started since isn't late.
//   work on the laptop                a laptop session's hold, late an hour before the keeper would end it for a
//                                     day without a word, and only while that session is quiet on everything
//                                     it holds: a closed laptop is no alarm before that.
//   the nightly stall check           its "Last run" in the record's state/stall-check.md: NIGHT_H hours.
//   a PC job the PC had begun         its file in the PC job queue's copy: failed, in doubt, or its lease out.
//                                     (One never begun is told by the PC job keeper's own notices.)
// Hours are counted between moments, never on a wall clock, so a clock change moves nothing, and time the
// record keeper itself was down puts the due time off (dueAt). While the keeper's file or the PC job queue
// can't be read, or the file has stopped moving, nothing is judged from it and nothing about it forgotten,
// and past an hour that is said, once.
// A job found late is owed to him, in /data, until notice.sh says his bot took the message: a restart repeats
// nothing, and a message that didn't go is tried again at each pass, even once the job's own trace is gone.
// Dropped when the job finishes first. An App that dies between the send and the save says it once more:
// twice is better than never.
import { HOLD_IDLE_MS, parseHolds, type Downtime, type Hold } from "../record/core.ts";
import { SKEW_MS } from "../pcjobs/core.ts";

const H = 3_600_000;
export const BUILD_H = 4;     // a Build says something within about an hour; none that was alive went past 4 in December
export const SHIP_H = 2;      // an install takes minutes, and his Ship tap itself lasts 2 hours
export const LAPTOP_H = 23;   // the keeper ends a hold at 24 (HOLD_IDLE_MS), so it is seen while it still stands
export const NIGHT_H = 30;    // a day, and 6 hours for GitHub to start it late
const QUIET_MS = 30 * 60_000, BLIND_MS = H, KEEP_MS = 3 * 24 * H;
const BODY_MAX = 1700;        // one Discord message, with room for its title

// end: when the job's trace goes by itself. Gone sooner, the job finished.
interface Job { key: string; late: boolean; line: string; end: number }
interface Blind { since: number; told?: boolean }
// night: the nightly check's last run (ran), or the first look. queue: when the PC job queue was last read whole.
interface Kept { told: Record<string, number>; owed: Record<string, { line: string; end: number }>; night?: { at: number; ran: boolean };
  queue?: number; record?: Blind; pc?: Blind }
export interface LateDeps {
  now: number; tz: string;                              // now in milliseconds
  read: (path: string) => string | null;                // "holds", "guard" (the usage guard's log), "starts", or a record path
  jobs: () => (string | null)[] | "missing";            // each file of the PC job queue's copy, null for one that can't be read
  kept: () => string | null; keep: (text: string) => void;
  say: (text: string) => boolean;                       // true only once his bot took it
  log: (m: string) => void;
}

const parse = (t: string | null): any => { try { return JSON.parse(t ?? ""); } catch { return null; } };
const when = (at: number, now: number, tz: string): string => {
  const f = (o: Intl.DateTimeFormatOptions, t = at) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(t).replace(/\u202f/g, " ");
  const day: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  return `${f(day) === f(day, now) ? "" : `${f(day)} at `}${f({ hour: "numeric", minute: "2-digit" })}`;
};
// The moment `from` has gone `ms` without counting the keeper's downtime (record/core.ts idleMs, turned round):
// the one time both the rule and his message use.
export function dueAt(from: number, ms: number, downtime: Downtime): number {
  let due = from + ms;
  for (const [a, b] of downtime.map((d) => d.map(Date.parse)).sort((x, y) => x[0] - y[0])) if (a < due && b > from) due += b - Math.max(a, from);
  return due;
}
// One cell of an item's row, by its column's name, in the first table that has both. "" when there is none.
function cell(text: string | null, id: string, column: string): string {
  let at = -1;
  for (const l of (text ?? "").split("\n")) {
    const c = l.split("|").map((x) => x.trim());
    if (c[1]?.toLowerCase() === "id") at = c.findIndex((x) => x.toLowerCase() === column);
    else if (at > 0 && c[1]?.toUpperCase() === id) return c[at] ?? "";
  }
  return "";
}
// A name as he may read it, or "" when what is left isn't plainly words: no item codes, pull request numbers,
// branches (the hold's own, by name), paths, asides or marks, and never long. A row's own words often run on:
// past 20 characters, only what stands before its first colon or semicolon.
export function plainName(s: string, branches: string[] = []): string {
  for (const b of branches) for (const x of [b, b.replace(/^.*\//, "")]) if (/[-/]/.test(x)) s = s.replaceAll(x, " ");
  const t = s.replace(/\([^)]*\)?/g, " ").replace(/\b(pull requests?|PRs?)[\s#-]*\d+((\s*,\s*|\s+and\s+)#?\d+)*/gi, " ")
    .replace(/\bbranch(es)?\s+\S*[-/._]\S*|\S*[/_\\=]\S*|\b[A-Z]{1,3}-?\d+[a-z]?\b|#\d+|\bround \d+|\b(?=\w*\d)[0-9a-f]{7,40}\b|(?<![\w.,:$-])\d{3}(?![\w.,:%-])|[*~`<>@"[\]{}]/gi, " ")
    .replace(/\s+/g, " ").replace(/^ ?\w{0,8} ?:/, "").replace(/^(.{20,}?)[:;].*$/, "$1").replace(/ ([,.])/g, "$1").replace(/^[\s:,.;-]+|(?:[\s:,.;-]|\b(?:of|from|and|in|on|to|for|with|branch)\b)+$/gi, "");
  if ((t.match(/\p{L}{2,}/gu) ?? []).length < 2 || !/^[\p{L}\p{N}\s.,:;'’“”&%$+()?!–—-]+$/u.test(t)) return "";
  return t.length <= 80 ? t : `${t.slice(0, 80).replace(/\s+\S*$/, "")}...`;
}

// When a Build of this hold last started since it was taken (0: no start on record), and whether the usage guard
// refused it after that: the guard's log and the link's start counts, both naming "Build on <branch>"
// (hooks/remote-trigger.ts). Starts that can't be read refuse nothing: he hears of the job rather than not.
function buildRun(d: LateDeps, h: Hold): { start: number; refused: boolean } {
  const last = (rows: [string, string][]) => Math.max(0, ...rows.filter(([at, what]) => Date.parse(at) >= Date.parse(h.taken)
    && h.branches.some((b) => `${what}:`.startsWith(`Build on ${b}:`))).map(([at]) => Date.parse(at)));
  const s = parse(d.read("starts")), start = last([...(s?.starts ?? []), ...(s?.urgent ?? [])].map((x: any) => [x.at, x.what]));
  const refused = last((d.read("guard") ?? "").split("\n").map((l) => l.split("\t")).filter((c) => c[1] === "other").map((c) => [c[0], c[2]]));
  return { start, refused: !!s && refused > start };
}

function recordJobs(d: LateDeps, holds: Record<string, Hold>, downtime: Downtime, kept: Kept): Job[] {
  const { now, tz } = d, out: Job[] = [];
  const surface = d.read("state/surface.md"), open = d.read("state/PENDING.md"), all = Object.entries(holds);
  for (const [id, h] of all) {
    const laptop = h.holder.startsWith("laptop:"), said = Date.parse(h.renewed);
    if (!laptop && !h.job) continue;
    const ship = !laptop && /^ship\b/i.test(h.job!), bound = (laptop ? LAPTOP_H : ship ? SHIP_H : BUILD_H) * H;
    const run = laptop || ship ? null : buildRun(d, h), from = Math.max(said, run?.start ?? 0), due = dueAt(from, bound, downtime);
    const name = plainName(cell(surface, id, "title"), h.branches) || plainName(cell(open, id, "item"), h.branches);
    out.push({ key: laptop ? `${id}|${h.renewed}` : `${id}|${h.taken}|${h.job}`, end: dueAt(said, HOLD_IDLE_MS, downtime),
      late: now >= due && !run?.refused && (!laptop || all.every(([, x]) => x.holder !== h.holder || now >= dueAt(Date.parse(x.renewed), bound, downtime))),
      line: `${laptop ? "Work on your laptop" : ship ? "An install" : "A build"}${name ? `: ${name}` : ", with no plain name on your list"}. ${
        run && !run.start ? "It may not have started. " : ""}No word since ${when(from, now, tz)}; due by ${when(due, now, tz)}.` });
  }
  const ran = Date.parse(/^Last run: (\S+)/m.exec(d.read("state/stall-check.md") ?? "")?.[1] ?? "");
  if (Number.isFinite(ran)) kept.night = { at: ran, ran: true };
  const n = kept.night ??= { at: now, ran: false }, due = n.at + NIGHT_H * H;      // never run yet: counted from the first look
  out.push({ key: `nightly|${n.at}`, late: now > due, end: Number.MAX_SAFE_INTEGER,
    line: `The nightly check of your open list. ${n.ran ? `It last finished ${when(n.at, now, tz)}` : "It hasn't finished once yet"}; due by ${when(due, now, tz)}.` });
  return out;
}

function pcJobs(d: LateDeps, files: any[], kept: Kept): Job[] {
  // Old ones stay in the queue for good: only a job whose own time ran out less than a day before the queue was
  // last read counts, so one that failed while it couldn't be is still told.
  const since = Math.min(d.now, kept.queue ?? d.now) - 24 * H;
  return files.filter((j) => j?.attempt && Date.parse(j.expires) > since && /^[a-z0-9.-]{3,100}$/.test(j.site) && /^[a-z][a-z0-9_]{2,39}$/.test(j.action)).map((j) => {
    const failed = j.state === "failed" || j.state === "in_doubt";
    return { key: `pc|${j.id}`, late: failed || (j.state === "claimed" && d.now - Date.parse(j.lease_until) > 5 * SKEW_MS), end: 0,
      line: `A PC job, to ${j.action.replace(/_/g, " ")} on ${j.site}. ${failed ? "It started and didn't finish" : "It started, and nothing says it finished"}.` };
  });
}

export function latePass(d: LateDeps): void {
  const { now, tz } = d;
  const k = parse(d.kept()), kept: Kept = k?.told && k.owed ? k : { told: {}, owed: {} }, before = JSON.stringify(kept);
  const save = () => d.keep(JSON.stringify(kept));

  const st = parse(d.read("holds")), holds = parseHolds(JSON.stringify(st?.holds ?? null));
  const record = holds !== null && now - Date.parse(st.alive) < QUIET_MS;
  const got = d.jobs(), files = got === "missing" ? [] : got.map(parse);       // missing: no queue set up, unless it was read before
  const pc = got === "missing" ? kept.queue === undefined : files.every(Boolean);
  for (const [name, ok] of [["record", record], ["pc", pc]] as const) if (ok) delete kept[name]; else kept[name] ??= { since: now };

  const jobs = [...(record ? recordJobs(d, holds, Array.isArray(st.downtime) ? st.downtime : [], kept) : []), ...pcJobs(d, files, kept)];
  if (pc && got !== "missing" && !(now - kept.queue! < H)) kept.queue = now;      // within the hour is near enough: no write a pass
  const live = new Set(jobs.map((j) => j.key)), seen = (key: string) => (key.startsWith("pc|") ? pc : record);
  for (const [key, at] of Object.entries(kept.told)) if (!live.has(key) && seen(key) && now - at > KEEP_MS) delete kept.told[key];
  for (const j of jobs) if (j.late && !(j.key in kept.told)) kept.owed[j.key] = { line: j.line, end: j.end }; else delete kept.owed[j.key];
  for (const [key, o] of Object.entries(kept.owed)) if (!live.has(key) && seen(key) && now < o.end) delete kept.owed[key];

  let size = 0;
  const news = Object.entries(kept.owed).filter(([, o]) => (size += o.line.length + 3) <= BODY_MAX);
  const blind = ([["record", "your record"], ["pc", "the list of jobs for your PC"]] as const).filter(([n]) => kept[n] && !kept[n]!.told && now - kept[n]!.since >= BLIND_MS);
  // Written before anything is sent: with nowhere to keep the mark nothing goes out, rather than the same
  // message every pass (a /data that can't be written fails the probe's own pass, which has its own alarm).
  if (news.length || blind.length || JSON.stringify(kept) !== before) save();
  if (news.length) {
    const head = news.length === 1 ? "A job didn't finish on time" : `${news.length} jobs didn't finish on time`;
    if (d.say(`**${head}**\n${news.map(([, o]) => (news.length === 1 ? o.line : `- ${o.line}`)).join("\n")}`)) {
      for (const [key] of news) { kept.told[key] = now; delete kept.owed[key]; }
      save();
      d.log(`${news.length} late job(s) told`);
    } else d.log("a message about late jobs didn't go: tried again at the next pass");
  }
  if (blind.length && d.say(`**Cain can't tell if a job is late**\n${blind.map(([n, what]) => `His App hasn't been able to read ${what} since ${when(kept[n]!.since, now, tz)}.`).join(" ")} A job that doesn't finish won't be named here until it can.`)) {
    for (const [n] of blind) kept[n]!.told = true;
    save();
  }
}
