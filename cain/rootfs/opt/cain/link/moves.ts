// His workouts for his site, from the training log in the record's copy (projects/train/log/): the day, which one and how long,
// and what follows in the round. It goes up inside his open things (link/life.ts), so it has no page or parcel of its own.
//
// What always holds:
// - All of the log or none of it. A session file that is missing or can't be used is named by its count, never passed over: a
//   gap would make the next one wrong and the history short.
// - The log is only as new as the date in its first line, the day it was last copied whole. No date, no history.
// - Only what surface/shared/life.ts names is read out. The kinds of workout named below go up and everything else in the
//   log stays home, unnamed: the site shows this without its lock.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readNoFollow } from "../feed/side";
import { type Did, DID_MAX, MOVES, type Moves, ROUND } from "../surface/shared/life";
import { dayAt, isDay } from "../surface/shared/sealed";

export const MOVES_DIR = "projects/train/log";
const FILE_MAX = 1024 * 1024, FILES_MAX = 2000;
const BEFORE = ["L1", "L2", "U1", "U2", "LP", "LS", "RP", "RPr", "RPush"]; // the kinds before today's round
const AEROBIC = "Engine"; // the training app's name for it
const NAMED = /^\d{4}-\d\d-\d\d-[\w-]+\.md$/;

interface Session { did: Did | null; core: string | null; at: string }
// One file's own facts, or null when they can't be used.
function sessionOf(text: string, tz: string): Session | "deleted" | null {
  let p: Record<string, unknown>;
  try { p = JSON.parse(/^## Properties\n+```json\n([\s\S]*?)\n```$/m.exec(text.replaceAll("\r", ""))![1]); } catch { return null; }
  if (!p || typeof p !== "object") return null;
  if (p.Deleted === "__YES__") return "deleted";
  const kind = String(p["Session Type"]), date = p["date:Date:start"], ended = p["date:Completed At:start"], m = p["Duration (min)"];
  if (p.Deleted !== "__NO__" || !isDay(date) || !["Completed", "Partial", "Stopped"].includes(String(p.Status))) return null;
  // Older sessions carry the day it was in London, one late for an evening here. The moment it ended settles that.
  const local = typeof ended === "string" && Number.isFinite(Date.parse(ended)) ? dayAt(tz)?.(ended) : undefined;
  const d = local && local === new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10) ? local : (date as string);
  const core = p["Core Complete"] === "__YES__", at = `${d} ${typeof ended === "string" ? ended : ""}`;
  const n = (MOVES as readonly string[]).includes(kind) && kind !== "old" && kind !== "aerobic" ? (kind as Did["n"]) : kind === AEROBIC ? "aerobic" : BEFORE.includes(kind) ? "old" : null;
  if (!n) return { did: null, core: null, at };
  // Done is only one whose main part was. The rest go up as part done, so none is missing without a word. The kinds before
  // today's round never had that mark and an aerobic one may not, so there the session's own Completed stands.
  const part = !core && !((n === "old" || n === "aerobic") && p.Status === "Completed");
  const did: Did = { d, n, ...(part && { part }), ...(Number.isSafeInteger(m) && (m as number) > 0 && (m as number) <= 300 && { m: m as number }) };
  return { did, core: core && (ROUND as readonly string[]).includes(n) ? n : null, at };
}

// The log, or why it can't be used; null when there is none.
// others is told how many entries are of a kind not named here, never which.
export function readMoves(dir: string, tz: string, others?: (n: number) => void): Moves | string | null {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const index = readNoFollow(join(dir, "log.md"), FILE_MAX);
  if (typeof index === "string") return `log.md: ${index}`;
  const text = index.toString("utf8"), whole = /^# .*\b(\d{4}-\d\d-\d\d)\s*$/.exec(text.split("\n", 1)[0])?.[1];
  if (!isDay(whole)) return "log.md: its first line doesn't end in the day it was copied";
  const listed = [...text.matchAll(/\]\(([^()\s]+\.md)\)/g)].map((x) => x[1]), here = readdirSync(dir).filter((n) => NAMED.test(n));
  if (here.length > FILES_MAX) return "more session files than it reads";
  const missing = new Set([...listed.filter((n) => !here.includes(n)), ...here.filter((n) => !listed.includes(n))]).size;
  if (missing) return `${missing} of its sessions are only in log.md or only a file`;
  const all: Session[] = [];
  let bad = 0;
  for (const name of here) {
    const b = readNoFollow(join(dir, name), FILE_MAX), s = typeof b === "string" ? null : sessionOf(b.toString("utf8"), tz);
    if (!s) bad++;
    else if (s !== "deleted") all.push(s);
  }
  if (bad) return `${bad} of its session files can't be used`;
  all.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  others?.(all.filter((s) => !s.did).length);
  const last = all.find((s) => s.core)?.core;
  return { whole: whole as string, next: last ? ROUND[(ROUND.indexOf(last as Moves["next"]) + 1) % ROUND.length] : ROUND[0], did: all.flatMap((s) => (s.did ? [s.did] : [])).slice(0, DID_MAX) };
}
