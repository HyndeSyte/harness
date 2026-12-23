// Jobs that didn't finish: one push, once a job, in plain words. The probe's loop (main.ts) runs it every
// 5 minutes, as root, with no model call. No list of jobs is kept: each is read from what its own work leaves
// behind, and its due time worked out from that.
// - Work on the laptop: a session, not each item it holds, an hour before the keeper would end its newest hold. Its
//   last word is the newest sign of it: any of its holds renewed, or any request of its the record took.
// - The nightly check: NIGHT_H hours after the "Last run" in the record's state/stall-check.md.
// Builds and installs of Cain's are not judged yet. PC jobs are left to the PC job keeper's own notices.
// A job is named only by its item's line on his site (state/surface.md's Title, as the site's exporter takes it), or
// in general words when it has none: never by the open list's own text.
// Hours are counted between moments, so a clock change moves nothing. A file there but unreadable is never read as
// empty: nothing resting on it is judged or forgotten, and past an hour that is said, once. Only what was told is kept,
// once notice.sh says his bot took it; each pass works out afresh what is late and not told (a send out of time may have
// gone: once more, then told). A hold the keeper ended is read back from the record's log for ENDED_H hours. A note of
// what was told that can't be read is left as it is, and nothing is sent until it can (said once).
import { hasOpenTable, openRows, parseHolds, type Downtime, type Hold } from "../record/core.ts";
import { lineProblem, linePrivate, surfaceLines } from "../surface/export/lib.ts";

const H = 3_600_000;
export const LAPTOP_H = 23;   // seen while it still stands: the keeper ends a hold at 24
export const NIGHT_H = 30;    // a day, and 6 hours for GitHub to start it late
export const ENDED_H = 48;
const QUIET_MS = 30 * 60_000, BLIND_MS = H, KEEP_MS = 7 * 24 * H;
const BODY_MAX = 1700;        // one Discord message, with room for its title
// What a read gives when the file is there but can't be read: never taken as empty.
export const UNREADABLE = Symbol("unreadable");
type Or<T> = T | typeof UNREADABLE;

interface Job { key: string; late: boolean; line: string }
interface Blind { since: number; told?: boolean }
// night: the nightly check's last run, or the first look while none is known. maybe: what a send that ran out of time may
// have said, once.
interface Kept {
  told: Record<string, number>; maybe?: Record<string, number>;
  night?: number; record?: Blind; log?: Blind; check?: Blind;
}
// The kept note's shape, every field: "n" a number, "t" true, [x] a map of x, an object
// its fields ("N" always there). Anything else makes it a bad note.
const B = { since: "N", told: "t" }, SHAPE = { told: ["n"], maybe: ["n"], night: "n", record: B, log: B, check: B };
const fits = (v: any, s: any): boolean => typeof s === "string" ? (s === "t" ? v === true : Number.isFinite(v))
  : v?.constructor === Object && Object.entries(v).every(([k, x]) => Array.isArray(s) ? fits(x, s[0]) : Object.hasOwn(s, k) && fits(x, s[k])) && Object.entries(s).every(([k, t]) => t !== "N" || k in v);
export interface LateDeps {
  now: number; tz: string;                 // now in milliseconds
  // "holds", or a record path: null when there is no such file.
  read: (path: string) => Or<string | null>;
  ended: () => Or<[string, Hold][]>;       // the holds the keeper ended in the last ENDED_H hours, as they stood
  spoke: (holder: string) => Or<number>;   // when the record last took a request from this holder, 0 when none is known
  kept: () => Or<string | null>; keep: (text: string) => void;
  badTold: () => boolean; tellBad: (told: boolean) => void;   // whether a bad note of what was told has been said
  say: (text: string) => number;           // notice.sh say's exit: 0 once his bot took it, 28 when it may have
}

const parse = (t: Or<string | null>): any => { try { return typeof t === "string" ? JSON.parse(t) : null; } catch { return null; } };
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
// Each item's name as his site shows it: the Title of its one line in state/surface.md, only when the site's exporter
// would take that line (lineProblem) and it isn't marked private. No line, two lines, or a file that can't be read: none.
// Never the open list's own text.
export function siteTitles(text: Or<string | null>, now: number): Map<string, string> {
  const out = new Map<string, string>(), seen = new Set<string>();
  let lines;
  try { lines = typeof text === "string" ? surfaceLines(text) ?? [] : []; } catch { return out; }
  for (const l of lines) {
    const id = l.id.toUpperCase();
    if (seen.has(id)) { out.delete(id); continue; }
    seen.add(id);
    if (!lineProblem(l, now) && !linePrivate(l)) out.set(id, l.title);
  }
  return out;
}

function recordJobs(d: LateDeps, holds: Record<string, Hold>, pending: string, downtime: Downtime, kept: Kept): { jobs: Job[]; log: boolean; check: boolean } {
  const { now, tz } = d, out: Job[] = [], open = openRows(pending), titles = siteTitles(d.read("state/surface.md"), now);
  const ended = d.ended(), log = ended !== UNREADABLE;
  const all = [...(log ? ended.filter(([id]) => !holds[id]) : []), ...Object.entries(holds)];
  const add = (key: string, what: string, from: number, bound: number) => {
    const due = dueAt(from, bound * H, downtime);
    out.push({ key, late: now >= due, line: `${what}. No word since ${when(from, now, tz)}; due by ${when(due, now, tz)}.` });
  };
  const named = (ids: string[], what: string, generic: string) => { const n = ids.map((id) => titles.get(id)).find(Boolean); return n ? `${what}: ${n}` : generic; };

  // Work on the laptop: only while the record's log can be read, as its last word may be there.
  let spoke = log;
  if (log) for (const holder of new Set(all.map(([, h]) => h.holder).filter((x) => x.startsWith("laptop:")))) {
    const its = all.filter(([, h]) => h.holder === holder), mine = its.filter(([id]) => open.has(id));
    const held = Math.max(...its.map(([, h]) => Date.parse(h.renewed)));
    if (!mine.length || now < held + LAPTOP_H * H) continue;
    const word = d.spoke(holder);
    if (word === UNREADABLE) { spoke = false; continue; }
    const said = Math.max(held, word), n = mine.length - 1, ids = mine.map(([id]) => id), name = ids.map((id) => titles.get(id)).find(Boolean);
    add(`${holder}|${said}`, name && n ? `Work on your laptop: ${name}, and ${n} other thing${n > 1 ? "s" : ""} on your list` : named(ids, "Work on your laptop", "Work on your laptop"), said, LAPTOP_H);
  }
  const stall = d.read("state/stall-check.md"), check = stall !== UNREADABLE;
  if (check) {
    const ran = Date.parse(/^Last run: (\S+)/m.exec(stall ?? "")?.[1] ?? "");
    const night = kept.night = ran || (kept.night ?? now), due = night + NIGHT_H * H;
    out.push({ key: `nightly|${night}`, late: now > due, line: `The nightly check of your open list. ${ran ? `No run since ${when(night, now, tz)}` : "No run on record yet"}; due by ${when(due, now, tz)}.` });
  }
  return { jobs: out, log: log && spoke, check };
}

export const BAD_KEPT = "**Cain can't tell if a job is late**\nCain's note of the late jobs he already told you about can't be read, so none is named here until it can. The note is left as it is.";
export function latePass(d: LateDeps): void {
  const { now, tz } = d;
  // What was told, as kept. None yet: a fresh start. One that can't be read or isn't such a note, every field, is never
  // written over: nothing is sent while it stands, and that is said once.
  const raw = d.kept(), k = parse(raw);
  if (raw === UNREADABLE || (raw !== null && !(fits(k, SHAPE) && k.told))) {
    if (!d.badTold()) { d.tellBad(true); const rc = d.say(BAD_KEPT); if (rc !== 0 && rc !== 28) d.tellBad(false); }
    return;
  }
  if (d.badTold()) d.tellBad(false);
  const kept: Kept = k ?? { told: {} }, before = JSON.stringify(kept);
  const save = () => d.keep(JSON.stringify(kept));

  const st = parse(d.read("holds")), holds = parseHolds(JSON.stringify(st?.holds ?? null)), pending = d.read("state/PENDING.md");
  const record = holds !== null && now - Date.parse(st.alive) < QUIET_MS && typeof pending === "string" && hasOpenTable(pending);
  const r = record ? recordJobs(d, holds, pending as string, Array.isArray(st.downtime) ? st.downtime : [], kept) : null;
  // Each source's state: read (true), not (false), or not looked at this pass (undefined: left as it was).
  const state = { record, log: r?.log, check: r?.check };
  for (const [name, ok] of Object.entries(state) as [keyof typeof state, boolean | undefined][]) if (ok) delete kept[name]; else if (ok === false) kept[name] ??= { since: now };

  const jobs = r?.jobs ?? [], live = new Set(jobs.map((j) => j.key));
  const known = (key: string) => !!r && (key.startsWith("nightly|") ? r.check : r.log);
  const maybe = kept.maybe ??= {};
  for (const set of [kept.told, maybe]) for (const [key, at] of Object.entries(set)) if (!live.has(key) && known(key) && now - at > KEEP_MS) delete set[key];
  // Whether each of these counts as told, by its send's exit.
  const went = (rc: number, keys: string[]): string[] => keys.filter((key) => {
    if (rc === 28 && !(key in maybe)) { maybe[key] = now; return false; }
    return rc === 0 || rc === 28;
  });
  let size = 0;
  const news = jobs.filter((j) => j.late && !(j.key in kept.told) && (size += j.line.length + 3) <= BODY_MAX);
  const blind = ([["record", "your list"],
    ["log", "your list's history"], ["check", "the nightly check's last run"]] as const).filter(([n]) => kept[n] && !kept[n]!.told && now - kept[n]!.since >= BLIND_MS);
  // Written before anything is sent: with nowhere to keep the mark nothing goes out, rather than the same every pass.
  if (news.length || blind.length || JSON.stringify(kept) !== before) save();
  if (news.length) {
    const head = news.length === 1 ? "A job didn't finish on time" : `${news.length} jobs didn't finish on time`;
    const rc = d.say(`**${head}**\n${news.map((j) => (news.length === 1 ? j.line : `- ${j.line}`)).join("\n")}`);
    for (const key of went(rc, news.map((j) => j.key))) { kept.told[key] = now; delete maybe[key]; }
    if (rc === 0 || rc === 28) save();
  }
  if (blind.length) {
    const rc = d.say(`**Cain can't tell if a job is late**\n${blind.map(([n, what]) => `Cain hasn't been able to read ${what} since ${when(kept[n]!.since, now, tz)}.`).join(" ")} A job that doesn't finish won't be named here until it can.`);
    for (const [n] of blind) if (went(rc, [`${n}${kept[n]!.since}`]).length) kept[n]!.told = true;
    if (rc === 0 || rc === 28) save();
  }
}
