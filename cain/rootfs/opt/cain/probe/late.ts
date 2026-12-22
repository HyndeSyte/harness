// Jobs that didn't finish: one push, once a job, in plain words. Read by the probe's loop (main.ts) every
// 5 minutes, as root, with no model call. There is no list of jobs here and nobody adds to one: each job is
// read from what its own work already leaves behind, and its due time is worked out from that.
//   a Build or an install of Cain's   his hold marked "job" in the record keeper's own file. A Build can't
//                                     start without one (hooks/remote-trigger.ts). Late: BUILD_H or SHIP_H
//                                     hours with no word from him on the item.
//   work on the laptop                a laptop session's hold, late an hour before the keeper would end it for a
//                                     day without a word, and only while that session is quiet on everything
//                                     it holds: a closed laptop is no alarm before that.
//   the nightly stall check           its "Last run" in the record's state/stall-check.md: NIGHT_H hours.
//   a PC job the PC had begun         its file in the PC job queue's copy: failed, in doubt, or its lease out.
//                                     (One never begun is told by the PC job keeper's own notices.)
// Hours are counted between moments, never on a wall clock, so a clock change moves nothing, and time the
// record keeper itself was down isn't counted (record/core.ts idleMs). While the keeper's file can't be read
// or has stopped moving, nothing is judged from it, and past an hour that is said, once.
// A job found late is owed to him, in /data, until notice.sh says his bot took the message: a restart repeats
// nothing, and a message that didn't go is tried again at each pass, even once the job's own trace is gone.
import { idleMs, parseHolds, type Downtime, type Hold } from "../record/core.ts";
import { SKEW_MS } from "../pcjobs/core.ts";

const H = 3_600_000;
export const BUILD_H = 4;     // a Build says something within about an hour; none that was alive went past 4 in December
export const SHIP_H = 2;      // an install takes minutes, and his Ship tap itself lasts 2 hours
export const LAPTOP_H = 23;   // the keeper ends a hold at 24 (HOLD_IDLE_MS), so it is seen while it still stands
export const NIGHT_H = 30;    // a day, and 6 hours for GitHub to start it late
const QUIET_MS = 30 * 60_000, BLIND_MS = H, KEEP_MS = 3 * 24 * H;
const BODY_MAX = 1700;        // one Discord message, with room for its title

interface Kept { told: Record<string, number>; owed: Record<string, string>; nightly?: number; blind?: { since: number; told?: boolean } }
export interface LateDeps {
  now: number; tz: string;                              // now in milliseconds
  read: (path: string) => string | null;
  jobs: () => string[];                                 // the text of each job file in the PC job queue's copy
  kept: () => string | null; keep: (text: string) => void;
  say: (text: string) => boolean;                       // true only once his bot took it
  log: (m: string) => void;
}

const when = (at: number, now: number, tz: string): string => {
  const f = (o: Intl.DateTimeFormatOptions, t = at) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(t).replace(/\u202f/g, " ");
  const day: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  return `${f(day) === f(day, now) ? "" : `${f(day)} at `}${f({ hour: "numeric", minute: "2-digit" })}`;
};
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
// A name as he may read it: no item codes, pull request numbers, branches, asides or marks, and never long.
// A row's own words often run on: past 20 characters, only what stands before its first colon or semicolon.
export function plainName(s: string): string {
  const t = s.replace(/\([^)]*\)?|(\bbranch )?\S+\/\S+[./-]\S+|\b[A-Z]{1,3}-?\d+\b|#\d+|\b[0-9a-f]{8,40}\b|[*_~`<>@"\\[\]]/g, " ").replace(/\bpull requests? \d+/gi, " ")
    .replace(/\s+/g, " ").replace(/^ ?\w{0,8} ?:/, "").replace(/^(.{20,}?)[:;].*$/, "$1").replace(/ ([,.])/g, "$1").replace(/^[\s:,.;-]+|(?:[\s:,.;-]|\b(?:of|from|and|in|for)\b)+$/g, "");
  return t.length <= 80 ? t : `${t.slice(0, 80).replace(/\s+\S*$/, "")}...`;
}

interface Late { key: string; line: string }
// What is late now, and every key a job that still stands has (its told mark is kept while it does).
function judge(d: LateDeps, holds: Record<string, Hold> | null, downtime: Downtime, kept: Kept): { late: Late[]; live: Set<string> } {
  const { now, tz } = d, late: Late[] = [], live = new Set<string>();
  const add = (key: string, isLate: boolean, line: () => string) => { live.add(key); if (isLate) late.push({ key, line: line() }); };
  if (holds) {
    const surface = d.read("state/surface.md"), open = d.read("state/PENDING.md");
    const idle = (h: Hold) => idleMs(h, new Date(now), downtime);
    const all = Object.entries(holds);
    for (const [id, h] of all) {
      const laptop = h.holder.startsWith("laptop:");
      if (!laptop && !h.job) continue;
      const ship = !laptop && /^ship\b/i.test(h.job!), bound = (laptop ? LAPTOP_H : ship ? SHIP_H : BUILD_H) * H;
      const quiet = (x: Hold) => idle(x) >= bound;
      add(laptop ? `${id}|${h.renewed}` : `${id}|${h.taken}|${h.job}`, quiet(h) && (!laptop || all.every(([, x]) => x.holder !== h.holder || quiet(x))), () => {
        const name = plainName(cell(surface, id, "title")) || plainName(cell(open, id, "item"));
        const what = `${laptop ? "Work on your laptop" : ship ? "An install" : "A build"}${name ? `: ${name}` : ", with no plain name on your list"}`;
        const from = Date.parse(h.renewed);
        return `${what}. No word since ${when(from, now, tz)}; due by ${when(from + bound, now, tz)}.`;
      });
    }
    const ran = Date.parse(/^Last run: (\S+)/m.exec(d.read("state/stall-check.md") ?? "")?.[1] ?? "");
    if (!Number.isFinite(ran)) kept.nightly ??= now;      // never run yet, as far as the record says: counted from the first look
    const base = Number.isFinite(ran) ? ran : kept.nightly!;
    add(`nightly|${base}`, now - base > NIGHT_H * H, () =>
      `The nightly check of your open list. ${Number.isFinite(ran) ? `It last finished ${when(ran, now, tz)}` : "It hasn't finished once yet"}; due by ${when(base + NIGHT_H * H, now, tz)}.`);
  }
  for (const text of d.jobs()) {
    let j: any;
    try { j = JSON.parse(text); } catch { continue; }
    // Old ones stay in the queue for good: only a job whose own time ran out less than a day ago counts.
    if (!j?.attempt || !(now - Date.parse(j.expires) < 24 * H) || !/^[a-z0-9.-]{3,100}$/.test(j.site) || !/^[a-z][a-z0-9_]{2,39}$/.test(j.action)) continue;
    const out = j.state === "claimed" && now - Date.parse(j.lease_until) > 5 * SKEW_MS;
    add(`pc|${j.id}`, out || j.state === "failed" || j.state === "in_doubt", () => `A PC job, to ${j.action.replace(/_/g, " ")} on ${j.site}. It started and didn't finish.`);
  }
  return { late, live };
}

export function latePass(d: LateDeps): void {
  const { now, tz } = d;
  let kept: Kept = { told: {}, owed: {} };
  try { const k = JSON.parse(d.kept() ?? ""); if (k?.told && k.owed) kept = k; } catch { /* the first pass */ }
  const before = JSON.stringify(kept);
  const save = () => d.keep(JSON.stringify(kept));

  let st: any = null;
  try { st = JSON.parse(d.read("holds") ?? ""); } catch { /* unreadable, below */ }
  const holds = parseHolds(JSON.stringify(st?.holds ?? null));
  const seeing = holds !== null && now - Date.parse(st.alive) < QUIET_MS;
  if (seeing) delete kept.blind; else kept.blind ??= { since: now };

  const { late, live } = judge(d, seeing ? holds : null, Array.isArray(st?.downtime) ? st.downtime : [], kept);
  for (const [k, at] of Object.entries(kept.told)) if (!live.has(k) && now - at > KEEP_MS) delete kept.told[k];

  for (const l of late) if (!(l.key in kept.told)) kept.owed[l.key] = l.line;
  let size = 0;
  const news = Object.entries(kept.owed).filter(([, line]) => (size += line.length + 3) <= BODY_MAX);
  const blind = !!kept.blind && !kept.blind.told && now - kept.blind.since >= BLIND_MS;
  // Written before anything is sent: with nowhere to keep the mark nothing goes out, rather than the same
  // message every pass (a /data that can't be written fails the probe's own pass, which has its own alarm).
  if (news.length || blind || JSON.stringify(kept) !== before) save();
  if (news.length) {
    const head = news.length === 1 ? "A job didn't finish on time" : `${news.length} jobs didn't finish on time`;
    if (d.say(`**${head}**\n${news.map(([, line]) => (news.length === 1 ? line : `- ${line}`)).join("\n")}`)) {
      for (const [key] of news) { kept.told[key] = now; delete kept.owed[key]; }
      save();
      d.log(`${news.length} late job(s) told`);
    } else d.log("a message about late jobs didn't go: tried again at the next pass");
  }
  if (blind && d.say(`**Cain can't tell if a job is late**\nHis App hasn't been able to read your record since ${when(kept.blind!.since, now, tz)}. A job that doesn't finish won't be named here until it can.`)) {
    kept.blind!.told = true;
    save();
  }
}
