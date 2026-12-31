// The month's spend file, read so that a damaged one is never taken for a zero. Shared by the runner (the only writer),
// review.sh and the security watch; the way back to a file that counts is here too.
import { readFileSync } from "node:fs";
import { isRow } from "../guard.ts";
import { SPEND_UNREAD } from "./core.ts";
import type { DayLedger, Ledger } from "./runner.ts";

// The last good copy: the runner writes it just before the file itself, so it is never behind it.
export const goodCopy = (file: string) => `${file}.good`;

// A trial's money set aside and given back can round to a hair below zero: that isn't damage.
const amount = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > -0.01;
// Read whole, as the runner writes it (months, or days, of seats with dollars and runs). undefined: no such file.
// null: it is there and can't be counted from (as ../guard.ts, only "not there" may read as nothing spent).
export function readSpend(file: string): Ledger | null | undefined {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e: any) { return e?.code === "ENOENT" ? undefined : null; }
  try {
    const v = JSON.parse(text);
    const good = isRow(v) && Object.values(v).every((m) => isRow(m) && Object.values(m).every((r) => isRow(r) && amount(r.usd) && amount(r.runs)));
    return good ? v as Ledger : null;
  } catch { return null; }
}

// The spend file is damaged or gone: what the month has spent, or why that can't be said (a string). The day-by-day record
// holds every day of the month and the good copy is never behind, so either is enough, and each seat gets the higher of
// the two. With neither, it is a zero only when no file is there at all: a fresh install.
export function rebuilt(file: string, daysFile: string, month: string): Ledger | string {
  const files = [file, goodCopy(file), daysFile], read = files.map(readSpend), [, good, days] = read;
  const there = files.filter((_, i) => read[i] !== undefined);
  if (!days && !good?.[month] && there.length) return howBack(there, false);
  const l: Ledger = good ?? {}, sums: Ledger[string] = {};
  for (const [day, seats] of Object.entries(days ?? {})) if (day.startsWith(`${month}-`)) for (const [s, r] of Object.entries(seats)) {
    const sum = sums[s as keyof typeof seats] ??= { usd: 0, runs: 0, findings: 0, searches: 0 };
    sum.usd = Number((sum.usd + r!.usd).toFixed(6)); sum.runs += r!.runs;
  }
  for (const [s, sum] of Object.entries(sums)) {
    const row = (l[month] ??= {})[s as keyof typeof sums] ??= { ...sum! };
    row.usd = Math.max(row.usd, sum!.usd); row.runs = Math.max(row.runs, sum!.runs);
  }
  return l;
}
// A day-by-day record that is damaged or gone starts again from what the month has so far, set on its 1st, so it still
// adds up to the whole month.
export const daysFrom = (seats: Ledger[string] | undefined, month: string): DayLedger =>
  seats ? { [`${month}-01`]: Object.fromEntries(Object.entries(seats).map(([s, r]) => [s, { usd: r!.usd, runs: r!.runs }])) } : {};
// Said to him once: what has to go, and what the count starts from then.
export const howBack = (files: string[], days: boolean) => `Outside reviews are paused: ${SPEND_UNREAD}, so nothing paid is sent. ` +
  `To start them again, on the Pi, remove ${files.join(" and ")} and restart Cain. ${days ? "The count then goes on from the day-by-day record."
    : "The count then starts at zero, so first check with each vendor what this month has cost."}`;
