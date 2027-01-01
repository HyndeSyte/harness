// What needs him, worked out in one place for every page that says it: Today, Needs you, Cain's corner and Load. So the number
// is one number. His list is what counts. Of the older rows those are kept that it doesn't have: a question of Cain's, which
// is one entry with the one thing of his it is about (life.ts, about) and says that thing's day; and a row of his with no thing for
// it that says so (`row`, rowsLeft), so nothing of his is left out without a word. With no list here, the older rows are all there is.
import type { MailOwed } from "../../shared/mail";
import { useActs } from "./acts";
import { inDiscord, needLine } from "./asks";
import { stale, todayAt } from "./calendar";
import { useCalendar } from "./calendar-live";
import { useBoard } from "./data";
import { askLine, counted, holder, needs, type Need, type One, type Waiting } from "./life";
import { useThings } from "./life-now";
import { useLock } from "./lock";
import { askId, liveAsks, moreAsks, needsYou } from "./model";
import { useOwed } from "./owed-live";
import type { Board } from "./snapshot";
import { needsHead, uncheckedLine } from "./today";

export const LOCKED = "locked"; // no question's id: those are all digits or an item's own

/** A tap of his that went through: on which thing, and when home did it. */
export interface Tapped {
  k: string;
  at: number;
}
/** The older rows that still stand for something of his. A row with a thing is told by that thing only while it says the same:
 *  it is his: in the count, among what can wait, or put off by him and named with its day. Where the thing has ended, or Cain or
 *  someone else has it, put off or not, the row stays, as one of the two is wrong. Only what he tapped since the board was made is newer than it. */
export function rowsLeft(board: Board, things: readonly One[] | null, today: string, taps: readonly Tapped[] = []) {
  const told = (t: One) => (!t.end && holder(t) === "me") || taps.some((r) => r.k === t.k && r.at > Date.parse(board.madeAt));
  return needsYou(board).filter((i) => board.asks?.[i.id] || !things?.some((t) => t.row === i.id && told(t)));
}
// The count and what is in it, from what is here alone.
export interface From {
  board: Board | null;
  things: readonly One[] | null;
  mail?: MailOwed | null;
  unlocked: boolean;
  today: string;
  taps?: readonly Tapped[];
}
export function gather({ board, things, mail = null, unlocked, today, taps }: From) {
  const rows = board ? liveAsks(board) : [];
  const plain = unlocked ? rows : [];
  const more = board ? moreAsks(board) : 0; // these are only in Discord
  const isAsk = (id: string) => !!board?.asks?.[id];
  // Those that can't be read on Today, open or not: a question of Cain's with no words here, and a row of his that nothing on
  // his list stands for.
  const old = board ? rowsLeft(board, things, today, taps) : [];
  const older = old.length;
  const todo = old.filter((i) => !isAsk(i.id)).length; // no question of Cain's
  const locked = (unlocked ? 0 : rows.length + more) + older;
  const asks: Waiting[] = plain.map((r) => ({ id: askId(r), title: r.text, ...(r.item ? { rows: [r.item] } : null) }));
  // Those that can't be read here are one line, which leads to where they can.
  const afar = !unlocked && more > 0 && more === locked; // all of them are only in Discord, so opening the lock shows none. Open, those have their own row
  if (locked) asks.push({ id: LOCKED, title: needLine(locked - todo, todo), line: afar ? inDiscord(more, locked) : null, bare: true, many: locked, rows: [...(unlocked ? [] : rows.flatMap((r) => r.item ?? [])), ...old.map((i) => i.id)] });
  const listed: Need[] = needs({ things: things ?? [], asks, mail, today });
  const joined = listed.flatMap((n) => n.with ?? []); // his things that are counted in a question
  const count = counted(listed) + (unlocked ? more : 0);
  return { rows, plain, more, old, todo, joined, locked, afar, listed, count };
}

export function useNeeds() {
  const state = useBoard();
  const calendar = useCalendar();
  const owed = useOwed();
  const { live, things } = useThings();
  const unlocked = useLock() === "open";
  const { board, now } = state;
  const today = todayAt(live?.body ?? calendar.days ?? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now);

  const { all } = useActs();
  // Mail he may have answered since is not said to need him.
  const mail = owed.body && !stale(owed.body, now) ? owed.body : null;
  const taps = all.flatMap((r) => (r.state === "applied" ? [{ k: r.thing.k, at: r.did ?? r.heard ?? r.at }] : []));
  const got = gather({ board, things, mail, unlocked, today, taps });
  // What could hold something for him and wasn't looked at, or is more than a day old. A part this site doesn't have is none, and
  // so is his mail while no list of it ever came and nothing went wrong: that isn't turned on.
  const missed = [
    (!board || (state.condition !== "ready" && state.condition !== "stale") || stale({ made: board.madeAt }, now)) && "Cain's questions",
    live && live.state !== "off" && (!live.body || stale(live.body, now)) && "your list",
    owed.state !== "off" && !owed.never && !mail && "your mail",
  ].filter((m): m is string => !!m);
  const unchecked = uncheckedLine(missed);
  const known = !!board || !!things;
  const about = (row: string | null | undefined): One | undefined => (row ? (things?.find((t) => t.row === row && got.joined.includes(t.k)) ?? things?.find((t) => t.row === row)) : undefined);
  const under = (rows: readonly (string | null | undefined)[], many?: number) => askLine(things ?? [], got.joined, rows, today, many);
  return { state, calendar, live, things, unlocked, today, ...got, unchecked, known, about, under, finding: needsHead(got.count, known, !unchecked) };
}
