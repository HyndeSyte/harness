// Jobs that didn't finish: one push, once a job, in plain words. The probe's loop (main.ts) runs it every
// 5 minutes, as root, with no model call. No list of jobs is kept: each is read from what its own work leaves
// behind, and its due time worked out from that.
// - A Build or an install of Cain's: his hold marked "job" (a Build can't start without one, hooks/remote-trigger.ts),
//   BUILD_H or SHIP_H hours after his last word on it, or the Build's start if later. He often leaves a hold standing
//   when its job is over, so a hold alone proves nothing: the job is over once its item is off the open table, and a
//   Build also once none of his files of running cloud jobs (written at the start, gone once he has dealt with the
//   end) is as new as its start. One the usage guard refused, that never started, isn't late.
// - Work on the laptop: a session, not each item it holds, an hour before the keeper would end its newest hold. Its
//   last word is the newest sign of it: any of its holds renewed, or any request of its the record took.
// - The nightly check: NIGHT_H hours after the "Last run" in the record's state/stall-check.md.
// - A PC job the PC had begun: its file says failed, in doubt, or its lease is out. (One never begun is told by
//   the PC job keeper's own notices.)
// Hours are counted between moments, so a clock change moves nothing. While the keeper's file or the PC job queue
// can't be read, or the file has stopped moving, nothing is judged from it or forgotten; past an hour that is said, once.
// Only what was told is kept, once notice.sh says his bot took it. Each pass works out afresh what is late and not
// told: a restart repeats nothing, what didn't go goes at the next pass, and a job that finished meanwhile isn't
// late any more. A hold the keeper ended meanwhile is read back from the record's log for ENDED_H hours; when that
// can't be read, or its commit didn't go, that one is lost. An App that dies between the send and the save says it
// once more: twice is better than never.
import { openCell, openRows, parseHolds, type Downtime, type Hold } from "../record/core.ts";
import { SKEW_MS, STATES } from "../pcjobs/core.ts";
import { HOLD_DEDUPE_MS } from "../guard.ts";
import { WINDOW_MS } from "../other-cap.ts";

const H = 3_600_000;
export const BUILD_H = 4;     // no Build that was alive went longer without a word in December
export const SHIP_H = 3;      // his Ship tap itself lasts 2 hours, and healthy ones were quiet a little longer
export const LAPTOP_H = 23;   // seen while it still stands: the keeper ends a hold at 24
export const NIGHT_H = 30;    // a day, and 6 hours for GitHub to start it late
export const ENDED_H = 48;
const QUIET_MS = 30 * 60_000, BLIND_MS = H, PC_MS = 3 * 24 * H, KEEP_MS = 7 * 24 * H;
const BODY_MAX = 1700;        // one Discord message, with room for its title

interface Job { key: string; late: boolean; line: string }
interface Blind { since: number; told?: boolean }
// night: the nightly check's last run, or the first look while none is known. queue: a PC job queue was read once.
interface Kept { told: Record<string, number>; night?: number; queue?: true; record?: Blind; pc?: Blind }
export interface LateDeps {
  now: number; tz: string;                 // now in milliseconds
  read: (path: string) => string | null;   // "holds", "guard" (the usage guard's log), "starts", or a record path
  ended: () => [string, Hold][];           // the holds the keeper ended in the last ENDED_H hours, as they stood
  spoke: (holder: string) => number;       // when the record last took a request from this holder, 0 when none is known
  runs: () => number[] | null;             // when each of Cain's files of a running cloud job was written, null when unknown
  jobs: () => (string | null)[] | "missing";   // each file of the PC job queue's copy, null for one that can't be read
  kept: () => string | null; keep: (text: string) => void;
  say: (text: string) => boolean;          // true only once his bot took it
}

const parse = (t: string | null): any => { try { return JSON.parse(t ?? ""); } catch { return null; } };
const when = (at: number, now: number, tz: string): string => {
  const f = (o: Intl.DateTimeFormatOptions, t = at) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(t).replace(/\u202f/g, " ");
  const day: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  return `${f(day) === f(day, now) ? "" : `${f(day)} at `}${f({ hour: "numeric", minute: "2-digit" })}`;
};
// `ms` after `from`, the keeper's downtime not counted (record/core.ts idleMs, turned round).
export function dueAt(from: number, ms: number, downtime: Downtime): number {
  let due = from + ms;
  for (const [a, b] of downtime.map((d) => d.map(Date.parse)).sort((x, y) => x[0] - y[0])) if (a < due && b > from) due += b - Math.max(a, from);
  return due;
}
// One cell of an item's row, by its column's name.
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
// branches, paths, asides or marks, and never long: past 20 characters it ends at its first colon or semicolon.
// A one-word branch slug is a plain word, and stays.
export function plainName(s: string, branches: string[] = []): string {
  for (const b of branches) for (const x of [b, b.replace(/^.*\//, "")]) if (/[-/]/.test(x)) s = s.replace(new RegExp(`\\b${x.replace(/[^\w/-]/g, "\\$&")}\\b`, "gi"), " ");
  const t = s.replace(/\([^)]*\)?/g, " ").replace(/\b(pull requests?|PRs?)[\s#-]*\d+((\s*,\s*|\s+and\s+)#?\d+)*/gi, " ")
    .replace(/\S*[/_\\=]\S*|\b[A-Z]{1,3}-?\d+[a-z]?\b|#\d+|\bround \d+|\b(?=\w*\d)[0-9a-f]{7,40}\b|(?<![\w.,:$-])\d{3}(?![\w.,:%-])|[*~`<>@"[\]{}]/gi, " ")
    .replace(/\s+/g, " ").replace(/^ ?\w{0,8} ?:/, "").replace(/^(.{20,}?)[:;].*$/, "$1").replace(/ ([,.])/g, "$1").replace(/^[\s:,.;-]+|(?:[\s:,.;-]|\b(?:of|from|and|in|on|to|for|with|branch)\b)+$/gi, "");
  if ((t.match(/\p{L}{2,}/gu) ?? []).length < 2 || !/^[\p{L}\p{N}\s.,:;'’“”&%$+()?!–—-]+$/u.test(t)) return "";
  return t.length <= 80 ? t : `${t.slice(0, 80).replace(/\s+\S*$/, "")}...`;
}

// When a Build of this hold last started (0: no start on record), and whether the usage guard refused one with none
// started, by the link's start counts and the guard's log, both naming "Build on <branch>" (hooks/remote-trigger.ts; a
// job names one). A refusal counts only while a start after it would still be on record: with no starts to read, or
// past their WINDOW_MS, he hears of the job rather than not. Both are looked for from HOLD_DEDUPE_MS before the take,
// as the same refusal isn't logged twice within it.
function buildRun(d: LateDeps, h: Hold): { start: number; refused: boolean } {
  const last = (rows: [string, string][]) => Math.max(0, ...rows.filter(([at, what]) => Date.parse(at) > Date.parse(h.taken) - HOLD_DEDUPE_MS
    && h.branches.some((b) => `${what}:`.startsWith(`Build on ${b}:`))).map(([at]) => Date.parse(at)));
  const s = parse(d.read("starts")), start = last([...(s?.starts ?? []), ...(s?.urgent ?? [])].map((x: any) => [x.at, x.what]));
  return { start, refused: !!s && !start && last((d.read("guard") ?? "").split("\n").map((l) => l.split("\t")).filter((c) => c[1] === "other").map((c) => [c[0], c[2]])) > d.now - WINDOW_MS };
}

function recordJobs(d: LateDeps, holds: Record<string, Hold>, downtime: Downtime, kept: Kept): Job[] {
  const { now, tz } = d, out: Job[] = [];
  const surface = d.read("state/surface.md"), pending = d.read("state/PENDING.md"), open = openRows(pending), files = d.runs();
  const all = [...d.ended().filter(([id]) => !holds[id]), ...Object.entries(holds)];
  const name = (id: string, h: Hold) => plainName(cell(surface, id, "title"), h.branches) || plainName(openCell(pending, id, "Item") ?? "", h.branches);
  const add = (key: string, what: string, named: string, from: number, bound: number, more = "") => {
    const due = dueAt(from, bound * H, downtime);
    out.push({ key, late: now >= due, line: `${what}${named ? `: ${named}` : ", with no plain name on your list"}. ${more}No word since ${when(from, now, tz)}; due by ${when(due, now, tz)}.` });
  };
  for (const [id, h] of all) {
    if (h.holder.startsWith("laptop:") || !h.job || !open.has(id)) continue;
    const ship = /^ship\b/i.test(h.job), run = ship ? null : buildRun(d, h);
    // Its start on record, or, once one could have aged out of it, the take.
    const start = run ? run.start || (now - Date.parse(h.taken) > WINDOW_MS ? Date.parse(h.taken) : 0) : 0;
    if (run?.refused || (start && files && !files.some((t) => t >= start))) continue;
    add(`${id}|${h.taken}|${h.job}`, ship ? "An install" : "A build", name(id, h), Math.max(Date.parse(h.renewed), run?.start ?? 0), ship ? SHIP_H : BUILD_H, run && !start ? "It may not have started. " : "");
  }
  for (const holder of new Set(all.map(([, h]) => h.holder).filter((x) => x.startsWith("laptop:")))) {
    const its = all.filter(([, h]) => h.holder === holder), mine = its.filter(([id]) => open.has(id));
    const held = Math.max(...its.map(([, h]) => Date.parse(h.renewed)));
    if (!mine.length || now < held + LAPTOP_H * H) continue;
    const said = Math.max(held, d.spoke(holder)), n = mine.length - 1;
    let named = "";
    for (const [id, h] of mine) if (!named) named = name(id, h);
    add(`${holder}|${said}`, "Work on your laptop", named && n ? `${named}, and ${n} other thing${n > 1 ? "s" : ""} on your list` : named, said, LAPTOP_H);
  }
  const ran = Date.parse(/^Last run: (\S+)/m.exec(d.read("state/stall-check.md") ?? "")?.[1] ?? "");
  const night = kept.night = ran || (kept.night ?? now), due = night + NIGHT_H * H;
  out.push({ key: `nightly|${night}`, late: now > due, line: `The nightly check of your open list. ${ran ? `No run since ${when(night, now, tz)}` : "No run on record yet"}; due by ${when(due, now, tz)}.` });
  return out;
}

// A PC job's file, or null for one that isn't a job. Old ones stay in the queue: past PC_MS after its own time, one
// isn't told.
function pcJob(j: any, now: number): Job | null {
  if (typeof j?.id !== "string" || !STATES.includes(j.state) || !Date.parse(j.expires) || !/^[a-z0-9.-]+ [a-z0-9_]+$/.test(`${j.site} ${j.action}`)) return null;
  const dead = j.state === "failed" || j.state === "in_doubt" || (j.state === "claimed" && now - Date.parse(j.lease_until) > 5 * SKEW_MS);
  return { key: `pc|${j.id}`, late: dead && !!j.attempt && now - Date.parse(j.expires) < PC_MS,
    line: `A PC job, to ${j.action.replace(/_/g, " ")} on ${j.site}. ${j.state === "failed" ? "It started, then failed" : "It started, and nothing says it finished"}.` };
}

export function latePass(d: LateDeps): void {
  const { now, tz } = d;
  const k = parse(d.kept()), kept: Kept = k?.told ? k : { told: {} }, before = JSON.stringify(kept);
  const save = () => d.keep(JSON.stringify(kept));

  const st = parse(d.read("holds")), holds = parseHolds(JSON.stringify(st?.holds ?? null));
  const record = holds !== null && now - Date.parse(st.alive) < QUIET_MS && openRows(d.read("state/PENDING.md")).size > 0;
  const got = d.jobs(), files = got === "missing" ? [] : got.map((t) => pcJob(parse(t), now));
  const pc = got === "missing" ? !kept.queue : files.every(Boolean);   // missing: never set up, unless it was read before
  if (got !== "missing" && pc) kept.queue = true;
  for (const [name, ok] of [["record", record], ["pc", pc]] as const) if (ok) delete kept[name]; else kept[name] ??= { since: now };

  const jobs = [...(record ? recordJobs(d, holds, Array.isArray(st.downtime) ? st.downtime : [], kept) : []), ...files.filter((j) => j !== null)];
  const live = new Set(jobs.map((j) => j.key));
  for (const [key, at] of Object.entries(kept.told)) if (!live.has(key) && (key.startsWith("pc|") ? pc : record) && now - at > KEEP_MS) delete kept.told[key];
  let size = 0;
  const news = jobs.filter((j) => j.late && !(j.key in kept.told) && (size += j.line.length + 3) <= BODY_MAX);
  const blind = ([["record", "your list"], ["pc", "the list of jobs for your PC"]] as const).filter(([n]) => kept[n] && !kept[n]!.told && now - kept[n]!.since >= BLIND_MS);
  // Written before anything is sent: with nowhere to keep the mark nothing goes out, rather than the same every pass.
  if (news.length || blind.length || JSON.stringify(kept) !== before) save();
  if (news.length) {
    const head = news.length === 1 ? "A job didn't finish on time" : `${news.length} jobs didn't finish on time`;
    if (d.say(`**${head}**\n${news.map((j) => (news.length === 1 ? j.line : `- ${j.line}`)).join("\n")}`)) {
      for (const j of news) kept.told[j.key] = now;
      save();
    }
  }
  if (blind.length && d.say(`**Cain can't tell if a job is late**\n${blind.map(([n, what]) => `Cain hasn't been able to read ${what} since ${when(kept[n]!.since, now, tz)}.`).join(" ")} A job that doesn't finish won't be named here until it can.`)) {
    for (const [n] of blind) kept[n]!.told = true;
    save();
  }
}
