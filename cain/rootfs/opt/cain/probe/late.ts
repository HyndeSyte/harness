// Late cloud jobs (Cain 0.35.8): a Build or an install that hangs, or ends with nobody dealing with it, is
// said once to Cain, then once to the owner. The one sign read is the file Cain keeps in /data/jobs for each run
// (cse_<id>, "build | <title>" or "ship | <title>"): he writes it at the start and deletes it once he has dealt
// with the end, so a file still there is a job still open. No hold, record or start log is read.
// Its start is the oldest time seen for it, kept in root's own folder: writing the file again changes its
// time (and its birth time, when a new file is moved over it), and must not make the job young.
import { closeSync, constants, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";

const MIN = 60_000;
export const BUILD_MS = 240 * MIN;    // the longest real one took 229 minutes, his part included (Dec 9 to 23)
export const INSTALL_MS = 90 * MIN;   // the longest real one took 54
export const OWNER_MS = 120 * MIN;    // Cain's time to deal with it before the owner hears
const DAY = [7, 22];                  // the owner's hours

// cain: when he was told. owner: how many sends to the owner may have gone; at 2 it is over.
export interface Kept { start: number; cain?: number; owner?: number }
export interface LateDeps {
  now: number; tz: string; dir: string;        // now in milliseconds
  kept: unknown;                               // what keep was given last, or anything at all
  keep: (jobs: Record<string, Kept>) => void;
  relay: (text: string) => void;               // a line into Cain's session
  say: (line: string) => number;               // notice.sh say: 0 it went, 1 it didn't, else it may have
  log: (m: string) => void;
}

// An install's file starts with "ship". One that can't be read counts as a Build: told later, never not at all.
function isInstall(path: string): boolean {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return false; }
  try { const b = Buffer.alloc(64); return /^\s*ship\b/i.test(b.toString("utf8", 0, readSync(fd, b, 0, 64, 0))); } catch { return false; } finally { closeSync(fd); }
}

export function lateJobs(d: LateDeps): void {
  const { now, tz } = d;
  let names: string[] = [];
  try { names = readdirSync(d.dir); } catch (e: any) { if (e?.code !== "ENOENT") throw e; }
  // A time as it may be used: never in the future, and none when it isn't one.
  const past = (v: unknown) => (typeof v === "number" && v > 0 ? Math.min(Math.floor(v), now) : undefined);
  const jobs: Record<string, Kept> = {}, install = new Set<string>();
  for (const name of names) {
    if (!/^cse_[\w-]{1,80}$/.test(name)) continue;
    const path = join(d.dir, name), was = (d.kept as any)?.[name];
    let written: number | undefined;
    try { const st = lstatSync(path); if (!st.isFile()) continue; written = st.mtimeMs; } catch (e: any) { if (e?.code === "ENOENT") continue; }
    jobs[name] = { start: Math.min(past(was?.start) ?? now, past(written) ?? now), cain: past(was?.cain), owner: past(was?.owner) };
    if (isInstall(path)) install.add(name);
  }
  const fmt = (o: Intl.DateTimeFormatOptions, t: number) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(t).replace(/\u202f/g, " ");
  const day = (t: number) => fmt({ month: "short", day: "numeric" }, t);
  const when = (t: number) => `${day(t) === day(now) ? "" : `${day(t)} `}at ${fmt({ hour: "numeric", minute: "2-digit" }, t)}`;
  const hour = Number(fmt({ hour: "2-digit", hourCycle: "h23" }, now));

  const all = Object.keys(jobs);
  const due = hour >= DAY[0] && hour < DAY[1] ? all.filter((n) => jobs[n].cain && now - jobs[n].cain! >= OWNER_MS && (jobs[n].owner ?? 0) < 2) : [];
  const late = all.filter((n) => !jobs[n].cain && now - jobs[n].start >= (install.has(n) ? INSTALL_MS : BUILD_MS));
  // Kept before anything is sent: when that fails nothing goes out, rather than the same line every pass.
  for (const n of late) jobs[n].cain = now;
  for (const n of due) jobs[n].owner = (jobs[n].owner ?? 0) + 1;
  if (JSON.stringify(jobs) !== JSON.stringify(d.kept)) d.keep(jobs);

  if (late.length) {
    const what = late.map((n) => `${join(d.dir, n).replace(/\\/g, "/")} (${install.has(n) ? "install" : "build"}, started ${when(jobs[n].start)})`).join(", ");
    // Never tried again: a line that failed part way may be in, and the owner's line doesn't wait on it.
    try { d.relay(`Past its time: ${what}. Not a message from Dane. Look at the run now and do as "Past its time" in Cloud jobs says. If the file is still there in 2 hours, the App tells him (by day), and his OK to that means try once more.`); }
    catch (e: any) { d.log(`a late job's line to Cain failed: ${e?.code ?? e?.name}`); }
  }
  if (due.length) {
    const ships = due.filter((n) => install.has(n)).length, builds = due.length - ships;
    const count = (n: number, one: string) => (n ? [`${n} ${one}${n > 1 ? "s" : ""}`] : []);
    const began = when(Math.min(...due.map((n) => jobs[n].start)));
    const rc = d.say(due.length === 1
      ? `${ships ? "An install" : "A build"} that started ${began} still isn't done, and Cain hasn't sorted it out. Reply OK to have him try again.`
      : `${[...count(builds, "build"), ...count(ships, "install")].join(" and ")} still aren't done, the oldest started ${began}, and Cain hasn't sorted them out. Reply OK to have him try again.`);
    // Surely not sent: as if never tried, so the next pass does. May have gone (it ran out of time): once more at most.
    if (rc === 0) for (const n of due) jobs[n].owner = 2;
    else if (rc === 1) for (const n of due) jobs[n].owner!--;
    if (rc === 0 || rc === 1) d.keep(jobs);
  }
}
