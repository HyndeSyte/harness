// His workouts for his site, from the training log in the record's copy (projects/train/log/): the day, which one and how
// long, and which one the log says is next. It goes up inside his open things (link/life.ts), so it has no page or parcel of its own.
//
// What always holds:
// - All of the log or none of it. A session file that is missing or can't be used is named by its count, never passed over: a
//   gap would make the history short.
// - The log is only as new as the date in its first line, the day it was last copied whole. No date, no history.
// - Which is next is told by the training app's own rule, from the log alone: what follows the last of the round whose main
//   part was done. It is said only when every other that may have turned the round surely came before. A pick he made in the app is in no log.
// - Only what surface/shared/life.ts names is read out: the site shows this without its lock. A session of a kind not named
//   below goes as "old" from before the round's first day, else as "other", so none is missing without a word. The log's own word for it is in nothing sent or logged.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readNoFollow } from "../feed/side";
import { type Did, DID_MAX, type Moves, ROUND } from "../surface/shared/life";
import { dayAt, isDay } from "../surface/shared/sealed";

export const MOVES_DIR = "projects/train/log";
const INDEX_MAX = 1024 * 1024, SESSION_MAX = 64 * 1024, FILES_MAX = 2000; // a read sets its whole limit aside, for every session file, every minute
const AEROBIC = "Engine"; // the training app's name for it
const NAMED = /^\d{4}-\d\d-\d\d-[\w-]+\.md$/;

// A moment with its time and its own offset. Without one it would be read as this machine's, and could move the day.
const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/;
// One that turned the round, or a deleted one that may have: kind is null then. Without the moment it ended, its day is
// one of three: one late (below), its own, or the day after for one that ran past midnight.
interface Turn { kind: (typeof ROUND)[number] | null; end: string; from: string; to: string }
interface Session { did?: Did; at: string; odd: boolean; turn?: Turn } // no did: deleted
const dayOff = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// One file's own facts, or null when they can't be used.
function sessionOf(text: string, tz: string): Session | null {
  let p: Record<string, unknown>;
  try { p = JSON.parse(/^## Properties\n+```json\n([\s\S]*?)\n```$/m.exec(text.replaceAll("\r", ""))![1]); } catch { return null; }
  if (!p || typeof p !== "object") return null;
  const kind = p["Session Type"], mark = p["Core Complete"], date = p["date:Date:start"], ended = p["date:Completed At:start"], m = p["Duration (min)"];
  // Older sessions carry their day in another time zone, one late for an evening here. The moment it ended settles that,
  // unless it is more than a day from it: then one of the two is wrong, and the day may be any from the one to the other.
  const moment = typeof ended === "string" && MOMENT.test(ended) && Number.isFinite(Date.parse(ended)) ? new Date(ended).toISOString() : "";
  const local = moment ? dayAt(tz)?.(moment) : undefined, round = ROUND.find((r) => r === kind), named = typeof kind === "string" && !!kind.trim();
  const days = isDay(date) ? [dayOff(date, -1), date, dayOff(date, 1)] : ["", "9999-12-31"], near = isDay(date) && !!local && days.includes(local), end = near ? moment : "";
  const span = near ? [local] : [...days, ...(local ? [local] : [])].sort();
  const turn = (k: Turn["kind"]): Turn => ({ kind: k, end, from: span[0]!, to: span.at(-1)! });
  // The app's round stays where it was when one is deleted. Of no kind that can be read, it may have been one of it.
  if (p.Deleted === "__YES__") return { at: "", odd: false, ...(mark !== "__NO__" && (round || !named) && { turn: turn(null) }) };
  if (!named) return null;
  if (p.Deleted !== "__NO__" || !isDay(date) || !["Completed", "Partial", "Stopped"].includes(String(p.Status))) return null;
  const d = local && local === dayOff(date, -1) ? local : date;
  const n: Did["n"] = round ?? (kind === "MVS" ? kind : kind === AEROBIC ? "aerobic" : "other");
  const marked = !!round || n === "MVS", core = mark === "__YES__";
  if (marked && !core && mark !== "__NO__") return null;
  // Done is only one whose main part was. The rest go up as part done, so none is missing without a word. Only the
  // round and the short one always have that mark, so for any other the session's own Completed stands.
  const part = !core && (marked || p.Status !== "Completed");
  // Minutes no workout has are left out, and said: the day and the name still stand.
  const odd = m !== undefined && m !== null && !(typeof m === "number" && m >= 0 && m <= 300), whole = odd ? 0 : Math.round((m as number | null) ?? 0);
  const did: Did = { d, n, ...(part && { part }), ...(whole && { m: whole }) };
  return { did, at: `${d} ${end}`, odd, ...(core && round && { turn: turn(round) }) };
}

// What follows the last that turned the round, or its first while none has: the app starts there. Said only when one of them
// surely came after all the others: by the moments both ended, else by days that can't be the same.
function nextOf(turns: Turn[]): Moves["next"] {
  if (!turns.length) return ROUND[0];
  const before = (a: Turn, b: Turn) => (a.end && b.end ? a.end < b.end : a.to < b.from);
  const last = turns.find((t) => turns.every((x) => x === t || before(x, t)))?.kind;
  return last ? ROUND[(ROUND.indexOf(last) + 1) % ROUND.length] : undefined;
}

// The log, or why it can't be used; null when there is none. odd: told the files of a whole log whose minutes were left out.
export function readMoves(dir: string, tz: string, odd?: (files: string[]) => void): Moves | string | null {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const index = readNoFollow(join(dir, "log.md"), INDEX_MAX);
  if (typeof index === "string") return `log.md: ${index}`;
  const text = index.toString("utf8"), whole = /^# .*\b(\d{4}-\d\d-\d\d)\s*$/.exec(text.split("\n", 1)[0])?.[1];
  if (!isDay(whole)) return "log.md: its first line doesn't end in the day it was copied";
  const listed = [...text.matchAll(/\]\(([^()\s]+\.md)\)/g)].map((x) => x[1]), here = readdirSync(dir).filter((n) => NAMED.test(n)).sort(); // disks list in any order
  if (here.length > FILES_MAX) return "more session files than it reads";
  const missing = new Set([...listed.filter((n) => !here.includes(n)), ...here.filter((n) => !listed.includes(n))]).size;
  if (missing) return `${missing} of its sessions are only in log.md or only a file`;
  const all: (Session & { did: Did })[] = [], turns: Turn[] = [], odds: string[] = [];
  let bad = 0;
  for (const name of here) {
    const b = readNoFollow(join(dir, name), SESSION_MAX), s = typeof b === "string" ? null : sessionOf(b.toString("utf8"), tz);
    if (!s) { bad++; continue; }
    if (s.turn) turns.push(s.turn);
    if (s.odd) odds.push(name);
    if (s.did) all.push({ ...s, did: s.did });
  }
  if (bad) return `${bad} of its session files can't be used`;
  all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const first = all.findLast((s) => ROUND.some((r) => r === s.did.n))?.did.d;
  for (const { did } of all) if (did.n === "other" && first && did.d < first) did.n = "old";
  odd?.(odds);
  const next = nextOf(turns);
  return { whole: whole as string, ...(next && { next }), did: all.map((s) => s.did).slice(0, DID_MAX) };
}
