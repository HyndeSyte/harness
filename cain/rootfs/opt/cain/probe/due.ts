// Late jobs (Cain 0.35.14): one of the App's own repeating jobs that hasn't finished well in the time it may take, hung,
// failing or gone (due.ts). The probe looks at every mark after each pass. It starts a late job again by itself, twice;
// Cain hears once if that didn't help, or once that it did; Dane hears 2 hours later, by day, only of a job whose mark
// says what stops for him. Each who heard hears once more when it runs again. No list here: a job is known by its mark.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { markOf, type Mark } from "../due";
import { DAY, GAP_MS, NOT_SENT, OWNER_MS } from "./late";

// at: found late. tries: times started again, did: there was something to stop. cain: when it was his to hear, heard: he
// did. asked: when Dane was told; owner: 1 it may have gone, 2 it did. over: it runs again and Cain knows, Dane not yet.
// stopped: what the first try stopped. mended: how often it was mended before Cain had to hear, since when: he hears of two a day.
interface Told { at: number; tries: number; did?: boolean; stopped?: string[]; cain?: number; heard?: boolean; owner?: number; asked?: number; over?: boolean; mended?: [number, number] }
export interface DueDeps {
  now: number; upMs: number; tz: string; marks: string; kept: string;
  file: string; write: (path: string, text: string) => void;   // what was told, written whole
  clock: { off?: number; since?: number };                     // this process's: when the machine started, and when the clock was last set
  self?: string;                                               // the job that looks, which plainly runs: never judged or stopped
  out: boolean;                                                // Cain can't answer now: his line waits, Dane's doesn't
  restart: (m: Mark, left?: string[]) => string[];             // what it stopped; with `left`, by force and only what is left of those
  relay: (text: string) => void; say: (line: string) => number; log: (m: string) => void;
}

// One that can't be read is started anew: at worst a job is told once more, and never without the new one written first.
function readTold(file: string): Record<string, Told> {
  try {
    const t = JSON.parse(readFileSync(file, "utf8"));
    if (t && typeof t === "object" && !Array.isArray(t) && Object.values<any>(t).every((j) => j && j.at > 0 && j.tries >= 0)) return t;
  } catch (e: any) { if (e?.code === "ENOENT") return {}; }
  rmSync(file, { recursive: true, force: true });
  return {};
}

export function dueJobs(d: DueDeps): void {
  const { now, clock } = d;
  let names: string[];
  try { names = readdirSync(d.marks).sort(); } catch (e: any) { if (e?.code === "ENOENT") return; throw e; }
  // The clock was set since the last look, or since the run script wrote the marks: each job gets its whole time anew.
  // Kept beside the marks too, for a probe started again.
  const off = now - d.upMs, kept = `${d.marks}/.clock`;
  if (clock.off === undefined) try { const [o, s] = readFileSync(kept, "utf8").split(" ").map(Number); if (o > 0) { clock.off = o * 1000; clock.since = (s || 0) * 1000; } } catch { /* from this look on */ }
  if (clock.off !== undefined && Math.abs(off - clock.off) > 60_000) {
    clock.since = now;
    try { writeFileSync(kept, `${Math.floor(off / 1000)} ${Math.floor(now / 1000)}\n`); } catch { /* this process knows */ }
  }
  clock.off = off;
  const told = readTold(d.file), before = JSON.stringify(told), marks: Record<string, Mark> = {};
  for (const n of names) { const m = /^[a-z][a-z-]*$/.test(n) && n !== d.self ? markOf(n, now, d.marks, d.kept) : null; if (m) marks[n] = m; }
  for (const n of Object.keys(told)) if (!marks[n]) delete told[n];   // switched off, or not run any more

  const fmt = (o: Intl.DateTimeFormatOptions, t: number) => new Intl.DateTimeFormat("en-US", { timeZone: d.tz, ...o }).format(t).replace(/\u202f/g, " ");
  const when = (t: number) => `${fmt({ month: "short", day: "numeric" }, t)} at ${fmt({ hour: "numeric", minute: "2-digit" }, t)}`;
  const hour = Number(fmt({ hour: "2-digit", hourCycle: "h23" }, now)), open = hour >= DAY[0] && hour < DAY[1];
  const all = Object.keys(marks), late = all.filter((n) => now >= Math.max(marks[n].due, (clock.since ?? 0) + marks[n].allow));
  for (const n of late) if (!told[n] || told[n].over) told[n] = { at: now, tries: 0, owner: told[n]?.owner, asked: told[n]?.asked, mended: told[n]?.mended };
  const again = late.filter((n) => marks[n].pid && told[n].tries < 2);
  for (const n of late) if (!again.includes(n)) told[n].cain ??= now;
  const cain = late.filter((n) => !d.out && told[n].cain && !told[n].heard);
  // One line for all that are late once the first has been for 2 hours, and an hour between any two.
  const his = late.filter((n) => marks[n].words && told[n].cain && (told[n].owner ?? 0) < 2);
  const quiet = Object.values(told).every((t) => now - (t.asked ?? 0) >= GAP_MS);
  const due = open && quiet && his.some((n) => now - told[n].cain! >= OWNER_MS) ? his : [];
  const back = all.filter((n) => told[n] && !late.includes(n) && marks[n].ran > told[n].at);
  // A failed round is a round done, but nothing for Dane is mended by it: his end waits for one that works.
  const failing = (n: string) => existsSync(`${d.kept}/${n}.failing`);
  const news = back.filter((n) => !told[n].over), end = back.filter((n) => told[n].owner && open && !failing(n));
  const old = (n: string) => Math.abs(now - (told[n].mended?.[0] ?? 0)) >= 24 * 3_600_000;
  for (const n of news) if (!told[n].heard) told[n].mended = old(n) ? [now, 1] : [told[n].mended![0], told[n].mended![1] + 1];
  const healed = d.out ? [] : news.filter((n) => !told[n].heard && told[n].mended![1] <= 2), known = news.filter((n) => told[n].heard);

  // Kept before anything is done or said: when that fails nothing is, rather than the same every pass.
  for (const n of again) told[n].tries++;
  for (const n of cain) told[n].heard = true;
  for (const n of due) { told[n].owner = (told[n].owner ?? 0) + 1; told[n].asked = now; }
  const did = Object.fromEntries(back.map((n) => [n, told[n].did]));
  for (const n of back) if (told[n].owner || !old(n)) told[n].over = true; else delete told[n];
  const keep = () => d.write(d.file, JSON.stringify(told));
  if (JSON.stringify(told) !== before) keep();

  for (const n of again) {
    const stopped = d.restart(marks[n], told[n].stopped);
    if (stopped.length) { told[n].did = true; told[n].stopped = stopped; d.log(`the job ${n} is late: started again`); }
  }
  if (again.some((n) => told[n].did)) keep();
  const last = (n: string) => (marks[n].ran ? `last finished ${when(marks[n].ran)}` : "never finished yet");
  const lines: string[] = [];
  if (cain.length) lines.push(`Late in your App: ${cain.map((n) => `${n} (${last(n)}${!marks[n].pid ? "" : told[n].did ? "; the App started it again, and it hasn't finished since" : "; the App couldn't start it again"})`).join(", ")}. `
    + `Log it as a Build item with this line (Cloud jobs), so its cause is fixed. ${cain.some((n) => told[n].owner) ? "Dane was told." : cain.some((n) => marks[n].words) ? "If it is still late in 2 hours, the App tells Dane (by day)." : "Nothing to tell Dane."}`);
  const named = (ns: string[]) => ns.map((n) => n + (failing(n) ? " (its rounds still fail)" : "")).join(", ");
  if (healed.length) lines.push(`${named(healed)} in your App was late and runs again${healed.every((n) => did[n]) ? ": the App started it again" : ""}. Nothing to tell Dane. The second time in a week, log it as a Build item.`);
  if (known.length) lines.push(`${named(known)} in your App runs again. Close its Build item only once its cause is known.`);
  const tell = (text: string) => { try { d.relay(`${text} Not a message from Dane.`); } catch (e: any) { d.log(`a late job's line to Cain failed: ${e?.code ?? e?.name}`); } };
  lines.forEach(tell);

  const does = (ns: string[]) => ns.map((n) => marks[n].words).join(", and ");
  if (due.length) {
    const rc = d.say(`Cain's App stopped ${does(due)}${due.every((n) => told[n].did) ? ", and starting that again didn't help" : ""}. ${d.out ? "Cain can't work right now and gets to it once he is back" : "Cain has it on his list to fix"}. `
      + "Restarting the Cain App in Home Assistant (Settings > Apps > Cain) may bring it back sooner.");
    if (rc === 0) for (const n of due) told[n].owner = 2;
    else if (NOT_SENT.includes(rc)) for (const n of due) { told[n].owner!--; delete told[n].asked; }
    keep();
    if (!d.out && !NOT_SENT.includes(rc)) tell(`Dane ${rc === 0 ? "was just told" : "may just have been told"} that ${due.join(", ")} in your App is late and that it is on your list to fix.`);
  }
  if (end.length && !NOT_SENT.includes(d.say(`Cain's App is ${does(end)} again.`))) { for (const n of end) { delete told[n].owner; delete told[n].asked; if (old(n)) delete told[n]; } keep(); }
}
