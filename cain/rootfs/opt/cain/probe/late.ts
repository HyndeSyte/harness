// Late cloud jobs (Cain 0.35.10): a Build or an install that hangs, or ends with nobody dealing with it, is
// said once to Cain, then once to the owner. The one sign read is the file Cain keeps in /data/jobs for each run
// (cse_<id>, "build | <title>" or "ship | <title>"): he writes it at the start and deletes it once he has dealt
// with the end, so a file still there is a job still open. No hold, record or start log is read.
// Its start is the oldest time seen for it, kept in root's own folder: writing the file again changes its
// time (and its birth time, when a new file is moved over it), and must not make the job young.
import { closeSync, constants, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";

const MIN = 60_000;
export const BUILD_MS = 240 * MIN;    // the longest real one took 229 minutes, his part included (Dec 9 to 23)
export const INSTALL_MS = 90 * MIN;   // the longest real one took 54
export const OWNER_MS = 120 * MIN;    // Cain's time to deal with it before the owner hears
const GAP_MS = 60 * MIN;              // between two lines to the owner: what is owed meanwhile joins the next
const DAY = [7, 22];                  // the owner's hours

// cain: when he was told. owner: how many sends to the owner may have gone; at 2 it is over. said: the last send.
export interface Job { start: number; cain?: number; owner?: number }
export interface Kept { jobs: Record<string, Job>; said?: number }
// What was kept, as it was written. Only a file that isn't there is a fresh start: one that can't be read, or isn't what
// this wrote, throws and is left as it is. Read as empty, it would tell every job again and lose what it held.
export function readKept(path: string): Kept {
  let t: string;
  try { t = readFileSync(path, "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return { jobs: {} }; throw e; }
  const k = JSON.parse(t), time = (v: unknown) => typeof v === "number" && v > 0;
  const ok = k && typeof k.jobs === "object" && k.jobs && !Array.isArray(k.jobs) && (k.said === undefined || time(k.said))
    && Object.values<any>(k.jobs).every((j) => j && time(j.start) && (j.cain === undefined || time(j.cain)) && [undefined, 0, 1, 2].includes(j.owner));
  if (!ok) throw new Error("what was told of late jobs isn't as it was written");
  return k;
}
export interface LateDeps {
  now: number; tz: string; dir: string;        // now in milliseconds
  kept: () => Kept; keep: (k: Kept) => void;
  stopped: boolean;                            // the App has his session stopped: nothing he could do now
  relay: (text: string) => void;               // a line into Cain's session
  say: (line: string) => number;               // notice.sh say: 0 it went, NOT_SENT it didn't, else it may have
  log: (m: string) => void;
}

const NOT_SENT = [1, 126, 127];   // 126 and 127: notice.sh itself couldn't be run

// An install's file starts with "ship". One that can't be read counts as a Build: told later, never not at all.
function isInstall(path: string): boolean {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return false; }
  try { const b = Buffer.alloc(64); return /^\s*ship\b/i.test(b.toString("utf8", 0, readSync(fd, b, 0, 64, 0))); } catch { return false; } finally { closeSync(fd); }
}

export function lateJobs(d: LateDeps): void {
  const { now, tz } = d;
  let names: string[];
  // No folder: nothing to judge, and nothing forgotten, as it may be back at the next pass.
  try { names = readdirSync(d.dir); } catch (e: any) { if (e?.code === "ENOENT") return; throw e; }
  const was = d.kept(), before = JSON.stringify(was);
  const jobs: Record<string, Job> = {}, install = new Set<string>();
  for (const name of names) {
    if (!/^cse_[\w-]{1,80}$/.test(name)) continue;
    const path = join(d.dir, name);
    let written = 0;
    try { const st = lstatSync(path); if (!st.isFile()) continue; written = Math.floor(st.mtimeMs); } catch (e: any) { if (e?.code === "ENOENT") continue; }
    // Only ever older: a pass with the clock behind finds nothing late and changes no time that was kept.
    jobs[name] = { ...was.jobs[name], start: Math.min(was.jobs[name]?.start ?? now, written > 0 ? written : Infinity) };
    if (isInstall(path)) install.add(name);
  }
  const fmt = (o: Intl.DateTimeFormatOptions, t: number) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(t).replace(/\u202f/g, " ");
  const day = (t: number) => fmt({ month: "short", day: "numeric" }, t);
  const when = (t: number) => `${day(t) === day(now) ? "" : `${day(t)} `}at ${fmt({ hour: "numeric", minute: "2-digit" }, t)}`;
  const hour = Number(fmt({ hour: "2-digit", hourCycle: "h23" }, now));

  const all = Object.keys(jobs);
  const k: Kept = { ...was, jobs }, open = hour >= DAY[0] && hour < DAY[1] && (!k.said || Math.abs(now - k.said) >= GAP_MS);
  const due = open ? all.filter((n) => jobs[n].cain && now - jobs[n].cain! >= OWNER_MS && (jobs[n].owner ?? 0) < 2) : [];
  const late = all.filter((n) => !jobs[n].cain && now - jobs[n].start >= (install.has(n) ? INSTALL_MS : BUILD_MS));
  // Kept before anything is sent: when that fails nothing goes out, rather than the same line every pass.
  for (const n of late) jobs[n].cain = now;
  for (const n of due) { jobs[n].owner = (jobs[n].owner ?? 0) + 1; k.said = now; }
  if (JSON.stringify(k) !== before) d.keep(k);

  const what = (ns: string[]) => ns.map((n) => `${join(d.dir, n).replace(/\\/g, "/")} (${install.has(n) ? "install" : "build"}, started ${when(jobs[n].start)})`).join(", ");
  // Never tried again: a line that failed part way may be in, and the owner's line doesn't wait on it.
  const tell = (text: string) => { try { d.relay(text); } catch (e: any) { d.log(`a late job's line to Cain failed: ${e?.code ?? e?.name}`); } };
  if (late.length) tell(`Past its time: ${what(late)}. Not a message from Dane. Look at the run now and do as "Past its time" in Cloud jobs says. If the file is still there in 2 hours, the App tells him (by day).`);
  if (due.length) {
    const ships = due.filter((n) => install.has(n)).length, builds = due.length - ships;
    const count = (n: number, one: string) => (n ? [`${n} ${one}${n > 1 ? "s" : ""}`] : []);
    const began = when(Math.min(...due.map((n) => jobs[n].start)));
    const one = due.length === 1, head = one ? `${ships ? "An install" : "A build"} that started ${began} still isn't done`
      : `${[...count(builds, "build"), ...count(ships, "install")].join(" and ")} still aren't done, the oldest started ${began}`;
    const it = one ? "it" : "them";
    const rc = d.say(d.stopped ? `${head}, and Cain is stopped right now. He gets to ${it} once he is back.`
      : `${head}, and Cain hasn't sorted ${it} out. Reply OK to have him try again.`);
    // Surely not sent: as if never tried, so the next pass does. May have gone (it ran out of time): once more at most.
    if (rc === 0) for (const n of due) jobs[n].owner = 2;
    else if (NOT_SENT.includes(rc)) { for (const n of due) jobs[n].owner!--; k.said = was.said; }
    else return;
    d.keep(k);
    if (rc === 0) tell(`Dane was just told this isn't done: ${what(due)}. This is not a message from him. If he answers OK, try once more.`);
  }
}
