// The month's spend file: a damaged one is never read as zero. Shared by the runner (the only writer), review.sh and the
// security watch.
import { existsSync, linkSync, readFileSync, renameSync, statSync } from "node:fs";
import { isRow, monthOf } from "../guard.ts";
import type { DayLedger, Ledger } from "./runner.ts";

// The last good copy, written just before the file itself, so never behind it.
export const goodCopy = (file: string) => `${file}.good`;

// A trial's money set aside and given back can round to a hair below zero: that isn't damage.
const amount = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > -0.01;
// Months (or days) of seats with dollars and runs. undefined: no such file. null: it is there and can't be counted from.
// A month that is null (only a month) is one whose spend was lost for good: never a zero, and the other months still count.
export function readSpend(file: string): Ledger | null | undefined {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e: any) { return e?.code === "ENOENT" ? undefined : null; }
  try {
    const v = JSON.parse(text);
    const good = isRow(v) && Object.entries(v).every(([k, m]) => (m === null && k.length === 7) || isRow(m) && Object.values(m).every((r) => isRow(r) && amount(r.usd) && amount(r.runs)));
    return good ? v as Ledger : null;
  } catch { return null; }
}

// The day-by-day record as months. A month with no row in it isn't there: a record that only reads proves nothing of it.
export function byMonth(days: Ledger | null | undefined): Ledger {
  const sums: Ledger = {};
  for (const [day, seats] of Object.entries(days ?? {})) for (const [s, r] of Object.entries(seats ?? {})) {
    const sum = (sums[day.slice(0, 7)] ??= {})[s as keyof typeof seats] ??= { usd: 0, runs: 0, findings: 0, searches: 0 };
    sum.usd = Number((sum.usd + r!.usd).toFixed(6)); sum.runs += r!.runs;
  }
  return sums;
}
// Each seat at the highest any record says, for every month: the clock may go back. A lost month stays lost.
export function highest(l: Ledger, ...more: (Ledger | null | undefined)[]): Ledger {
  for (const o of more) for (const [m, seats] of Object.entries(o ?? {})) {
    if (seats === null && !(m in l)) l[m] = null!;
    if (l[m] !== null) for (const [s, r] of Object.entries(seats ?? {})) {
      const row = (l[m] ??= {})[s as keyof typeof seats] ??= { ...r! };
      for (const k of ["usd", "runs", "findings", "searches"] as const) row[k] = Math.max(row[k] ?? 0, r![k] ?? 0);
    }
  }
  return l;
}
// The spend file is damaged or gone: what the month has spent, or null when that can't be said. This month in the day-by-day
// record or the good copy is enough. With neither, it is zero only on a fresh install (no file, and no refusal held), or
// when the copy reads and is from before the month, and no refusal said the month is lost or knows of a cost in it: each
// damaged file was last written in an earlier month that the copy has too; for a file that is gone, which has no age,
// both others read, have an earlier month and were last written in one.
export function rebuilt(file: string, daysFile: string, month: string, h: Refusal | undefined, tz: string): Ledger | null {
  const [main, good, days] = [file, goodCopy(file), daysFile].map(readSpend), sums = byMonth(days);
  if (good?.[month] === null) return null;
  if (!sums[month] && !good?.[month] && (h || [main, good, days].some((l) => l !== undefined))) {
    const wrote = (f: string) => { try { return monthOf(statSync(f).mtime, tz); } catch { return "unknown"; } };   // sorts after any month, as a time still to come does
    const before = (f: string) => wrote(f) < month && good![wrote(f)] !== undefined;
    const older = (f: string, l: Ledger) => wrote(f) < month && Object.keys(l).some((m) => m < month);
    if (!good || days === null && !before(daysFile)) return null;
    if (main === null ? !before(file) : !older(goodCopy(file), good) || !older(daysFile, sums)) return null;
    if (h && (h.told.join() !== SAID.unsaved || h.late?.[month])) return null;
    good[month] = {};
  }
  return highest(good ?? {}, sums);
}
// What others may show: a file that is gone, with anything beside it that knows of spend, can't be read either.
export function shownSpend(file: string, daysFile: string): Ledger | null | undefined {
  const l = readSpend(file);
  return l === undefined && [refusalFile(file), goodCopy(file), daysFile].some((f) => existsSync(f)) ? null : l;
}
// A damaged or missing day-by-day record starts again with the month so far on its 1st: it still adds up to the month.
export const daysFrom = (seats: Ledger[string] | undefined, month: string): DayLedger =>
  seats ? { [`${month}-01`]: Object.fromEntries(Object.entries(seats).map(([s, r]) => [s, { usd: r!.usd, runs: r!.runs }])) } : {};
// A refusal, kept beside the file so a restart neither forgets it nor says it again. month: the one whose spend can't be
// said. turn: since when the clock has shown a later month. late: what calls that were still out cost after it began.
export type Refusal = { month: string; told: string[]; turn?: number; late?: Ledger };
export const refusalFile = (file: string) => `${file}.refused`;
export function readRefusal(file: string, month: string): Refusal | undefined {
  let text: string;
  try { text = readFileSync(refusalFile(file), "utf8"); } catch (e: any) { if (e?.code === "ENOENT") return undefined; text = ""; }
  try { const h = JSON.parse(text); if (/^\d{4}-\d\d$/.test(h.month) && Array.isArray(h.told)) return h; } catch { /* below */ }
  return { month, told: [] };                                                    // damaged too: it begins again now
}
// Nothing paid is sent while it holds, so a month that begins meanwhile starts at zero. The clock may be wrong, so:
// it has to show a later month for an hour without once going back (time is set right from the network at least every
// 34 minutes); and a damaged file last written in that month has spend of it, so that month is held too.
const HOUR = 3_600_000;
export function turned(h: Refusal, files: string[], now: Date, tz: string): boolean {
  const month = monthOf(now, tz), at = now.getTime();
  const wrote = (f: string) => { try { return readSpend(f) === null && monthOf(statSync(f).mtime, tz) === month; } catch { return false; } };
  if (month > h.month && files.some(wrote)) Object.assign(h, { month, told: [] });
  if (month <= h.month) { delete h.turn; return false; }
  if (h.turn === undefined || at < h.turn) h.turn = at;
  return at - h.turn >= HOUR;
}
// Each damaged file also gets a name of its own, before a new one takes its place: nothing is deleted, and at no moment is
// a file missing. A link keeps the owner and mode of the one that is replaced; a folder can't be linked, so it is moved.
export function setAside(files: string[], month: string): void {
  for (const f of files.filter((x) => readSpend(x) === null)) {
    const at = statSync(f), folder = at.isDirectory();
    if (!folder && at.nlink > 1) continue;                                       // it has one already
    let n = 1, to = "";
    do to = `${f}.damaged-${month}${n > 1 ? `-${n}` : ""}`; while (existsSync(to) && ++n);
    if (folder) renameSync(f, to); else linkSync(f, to);
  }
}
const next = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
// What he is told, each once: no file names and nothing for him to do. The names go to the log.
export const SAID = {
  back: "The count of this month's review spend was damaged and has been put right.",
  lost: (month: string) => `The count of this month's review spend is damaged and can't be put back, so paid checks wait. They start again by themselves on ${next(month)} 1.`,
  unsaved: "The count of this month's review spend can't be saved right now, so paid checks wait. They start again by themselves once it can.",
  again: "Paid checks are running again. A new month has begun, with a new count of its review spend.",
};
