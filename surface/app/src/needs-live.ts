// What needs him, worked out in one place for every page that says it: Today, Needs you, Cain's corner and Load. So the number
// is one number. His list is what counts. The older rows are kept only for what it can't know, a question of Cain's, and where
// that is about a thing on his list the question is the row and the thing isn't a second one. With no list here, the older
// rows are all there is.
import { asksLine, inDiscord } from "./asks";
import { stale, todayAt } from "./calendar";
import { useCalendar } from "./calendar-live";
import { useBoard } from "./data";
import { counted, needs, type Need, type One, type Waiting } from "./life";
import { useThings } from "./life-now";
import { useLock } from "./lock";
import { askId, liveAsks, moreAsks, needsYou } from "./model";
import { useOwed } from "./owed-live";
import { needsHead, uncheckedLine } from "./today";

export const LOCKED = "locked"; // no question's id: those are all digits or an item's own

export function useNeeds() {
  const state = useBoard();
  const calendar = useCalendar();
  const owed = useOwed();
  const { live, things } = useThings();
  const unlocked = useLock() === "open";
  const { board, now } = state;
  const today = todayAt(calendar.days ?? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now);

  const rows = board ? liveAsks(board) : [];
  const plain = unlocked ? rows : [];
  const more = board ? moreAsks(board) : 0; // these are only in Discord
  const isAsk = (id: string) => !!board?.asks?.[id];
  const old = board ? needsYou(board).filter((i) => !things || isAsk(i.id)) : []; // these can't be read on Today, open or not
  const older = old.length;
  const todo = old.filter((i) => !isAsk(i.id)).length; // no question of Cain's
  const locked = (unlocked ? 0 : rows.length + more) + older;
  const asks: Waiting[] = plain.map((r) => ({ id: askId(r), title: r.text }));
  // Those that can't be read here are one line, which leads to where they can.
  const afar = !unlocked && more > 0 && more === locked; // all of them are only in Discord, so opening the lock shows none. Open, those have their own row
  if (locked) asks.push({ id: LOCKED, title: asksLine(locked), line: afar ? inDiscord(more, locked) : null, bare: true, many: locked });
  // Mail he may have answered since is not said to need him.
  const mail = owed.body && !stale(owed.body, now) ? owed.body : null;
  const joined = [...rows.flatMap((r) => (r.item ? [r.item] : [])), ...old.map((i) => i.id)];
  const listed: Need[] = needs({ things: things ?? [], asks, joined, mail, today });
  const count = counted(listed) + (unlocked ? more : 0);
  // What could hold something for him and wasn't looked at, or is more than a day old. A part this site doesn't have is none, and
  // so is his mail while no list of it ever came and nothing went wrong: that isn't turned on.
  const missed = [
    (!board || (state.condition !== "ready" && state.condition !== "stale") || stale({ made: board.madeAt }, now)) && "Cain's questions",
    live && live.state !== "off" && (!live.body || stale(live.body, now)) && "your list",
    owed.state !== "off" && !owed.never && !mail && "your mail",
  ].filter((m): m is string => !!m);
  const unchecked = uncheckedLine(missed);
  const known = !!board || !!things;
  const about = (row: string | null | undefined): One | undefined => (row ? things?.find((t) => t.row === row) : undefined);
  return { state, calendar, live, things, unlocked, today, rows, plain, more, old, todo, locked, afar, listed, count, unchecked, known, about, finding: needsHead(count, known, !unchecked) };
}
