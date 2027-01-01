// His workouts as the site says them: which is next, what he did, and where Start leads. His training app is its own app and
// knows all of this first. What is here is home's copy of its log, which carries its day and not its hour. So nothing is said as
// true of now: what he did this week is "as of" that day, and which one is next is
// what today's log says, said as that: he may have trained since, or picked another in the app, which settles it. Nothing here is late, counted against him or said to be missed.
import type { DaysAhead } from "../../shared/calendar";
import type { Did, Moves } from "../../shared/life";
import { systemOf } from "./answers";
import { dayOf, entries, late, longDay, missing, over, plusDays, stamp, todayAt, weekday, whole } from "./calendar";
import { config } from "./config";
import { word } from "./time";
import { isTrainLink } from "./train-link";

export const MOVE_NAMES: Record<Did["n"], string> = { A: "Squat and pull", B: "Hinge and press", C: "Lateral and push", MVS: "Short workout", aerobic: "Aerobic", old: "Earlier workout", other: "Another session" };

// The one place that says where a workout opens. The training app shows the asked one, or the one he is in the middle of, and
// begins nothing by itself. A setting train-link.ts refuses is no link.
export const trainLink = (start: "next" | "MVS", base = config.trainUrl): string | null => (isTrainLink(base) ? `${base}?start=${start}` : null);

// His training app is on his iPhone alone. An iPhone that asks for the desktop site calls itself a Mac with a touch screen, as
// an iPad does: the screen tells them apart (the widest iPhone is 440 points across, the smallest iPad 744).
export function onIphone(): boolean {
  const { userAgent: ua, maxTouchPoints } = navigator;
  const system = systemOf(ua, maxTouchPoints);
  return system === "iPhone" || (system === "iPad" && !/iPad/.test(ua) && Math.min(window.screen.width, window.screen.height) < 600);
}

export interface Told {
  today: Did | null; // done today, the longest
  asOf: string | null; // the copy's day. null: none, or one that hasn't come yet, so how new it is isn't known
  week: string | null; // what he did since Monday, in one line. null: nothing done, or that day isn't known or is before this week
  all: Did[]; // up to the copy's day, or today where that isn't known: the newest first
  next: Did["n"] | null; // what its log says is next, on the copy's own day alone: a day later he may have done it
  ahead: number; // how many are dated after that
}
// A workout done: finished, and of a kind known to be one. What another session was isn't known, so it stands in the history alone.
const counts = (x: Did) => !x.part && x.n !== "other";
export function toldOf(moves: Moves | undefined, today: string): Told {
  const asOf = moves && moves.whole <= today ? moves.whole : null;
  const did = moves?.did ?? [];
  const all = did.filter((x) => x.d <= (asOf ?? today)).sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  const monday = plusDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  return {
    today: all.filter((x) => x.d === today && asOf === today && counts(x)).sort((a, b) => (b.m ?? 0) - (a.m ?? 0))[0] ?? null,
    asOf,
    week: asOf && asOf >= monday ? weekLine(all.filter((x) => x.d >= monday).reverse(), asOf) : null,
    all,
    next: (asOf === today && all.length === did.length && moves?.next) || null,
    ahead: did.length - all.length,
  };
}
// None is not said: by the evening it may be false, and it would only nag.
function weekLine(since: Did[], asOf: string): string | null {
  const did = since.filter(counts);
  if (!did.length) return null;
  const days = [...new Set(did.map((x) => weekday(x.d)))];
  const on = days.length > 1 ? `${days.slice(0, -1).join(", ")} and ${days.at(-1)}` : days[0];
  return `As of ${weekday(asOf)}, ${word(did.length)} ${did.length === 1 ? "workout" : "workouts"} this week, ${on}.`;
}
export const nextLine = (told: Told) => told.next && `Next by today's log: ${MOVE_NAMES[told.next]}`;
export const didLine = (x: Did) => [MOVE_NAMES[x.n], x.part && "part done", x.m && `${x.m} ${x.m === 1 ? "minute" : "minutes"}`].filter(Boolean).join(", ");
const dated = (d: string, today: string) => `${longDay(d)}${d.slice(0, 4) === today.slice(0, 4) ? "" : `, ${d.slice(0, 4)}`}`;
export const dayAlone = (d: string, today: string) => dated(d, today).replace(/^\w+day, /, "");
export const didDay = (d: string, today: string) => (d === today ? "Today" : dated(d, today));

// Room for one before the next thing he has to be at or leave for. Said only over a calendar that is all here and fresh, and
// only when it fits: a full day takes nothing from the row.
const FULL = 60, SHORT = 20; // minutes, with changing
export function fits(days: DaysAhead | null, now: Date): string | null {
  if (!days || late(days, now) || missing(days, now).length) return null;
  const day = dayOf(days, entries(days), todayAt(days, now), now);
  if (!day) return null;
  const next = Math.min(...day.list.filter((e) => e.his && !over(e, now) && !whole(e, day)).map((e) => e.leave ?? e.from));
  const room = (next - now.getTime()) / 60_000;
  if (!Number.isFinite(next) || room < SHORT) return null;
  return `${room < FULL ? "The short one fits" : "Fits"} before ${stamp(next, day)}`;
}
