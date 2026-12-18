// Everything the screens say that is worked out from the data: the state line in Cain's voice, which
// items go where, each area tile's line, and Dry dock's themes. Plain functions, so the tests read the
// words exactly as he will.
import type { Area, Move, Theme } from "../../shared/v4";
import type { Board, Item, Reason } from "./snapshot";
import { WIDE_AT } from "./theme";
import { daysAgo, madeWhen, word } from "./time";

// The nine areas, in the fixed order of the tiles. Their places never move.
export const AREA_LIST: { id: Area; name: string }[] = [
  { id: "farm", name: "Farm" },
  { id: "family", name: "Family" },
  { id: "home", name: "Home" },
  { id: "money", name: "Money" },
  { id: "health", name: "Health" },
  { id: "vehicles", name: "Vehicles" },
  { id: "outdoors", name: "Outdoors" },
  { id: "dock", name: "Dry dock" },
  { id: "else", name: "Everything else" },
];

export const areaName = (id: Area) => AREA_LIST.find((a) => a.id === id)?.name ?? "Everything else";
export const isArea = (v: unknown): v is Area => AREA_LIST.some((a) => a.id === v);

export const MOVE_LABEL: Record<Move, string> = {
  you: "Your move",
  cain: "Cain's on it",
  queued: "Queued",
  parked: "Parked",
};
// The chip of an item with no recorded step in three days, whatever its Move says.
export const NOT_MOVING = "Not moving";
// A row's proof line on the In motion screen: "Last moved today", "Last moved 12 days ago".
export const movedLine = (item: Item, now: Date) => `Last moved ${daysAgo(item.last_moved, now)}`;

// Dry dock's themes, in plain words, with what each one covers.
export const THEME_LABEL: Record<Theme, { title: string; about: string }> = {
  installs: { title: "Installing and recovering on his own", about: "Updates, backups, restarts and safety, so he never needs the laptop or you." },
  checks: { title: "How his work gets checked", about: "Reviews, tests and watching for better ways of working." },
  calendars: { title: "Your calendars", about: "Getting the right things onto the right calendar, and easy to read." },
  discord: { title: "Talking with you on Discord", about: "How Cain's messages to you arrive and read." },
  app: { title: "This app", about: "How this app shows where everything stands." },
  other: { title: "Other fixes", about: "Smaller fixes that don't fit the others." },
};

// Area tiles: three columns; two when text is large or the screen is narrow.
export function tileColumns(width: number, fontScale: number): number {
  return fontScale >= 1.2 || Math.min(width, 440) < 360 ? 2 : 3;
}

// How many Next from Cain rows Home shows.
export const NEXT_ON_HOME = 3;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// "one thing", "two things", "13 things".
export const things = (n: number) => `${word(n)} thing${n === 1 ? "" : "s"}`;

// Needs you (Cain 0.27.0): first what waits on his tap in Discord now (live, from the link: liveAsks), then
// the hand-kept lines whose Move is "you", things to do rather than taps (needsYou). An item that also has a
// live ask shows once, as the ask.
export const liveAsks = (b: Board) => b.waiting ?? [];
const asked = (b: Board) => new Set(liveAsks(b).map((w) => w.item).filter((x): x is string => !!x));
export const needsYou = (b: Board) => {
  const live = asked(b);
  return b.items.filter((i) => i.move === "you" && !live.has(i.id));
};
// Rows past the ones sent (round 1 of review: waiting_more), shown as one line with a link to his DM.
export const moreAsks = (b: Board) => (b.dmLink ? (b.waitingMore ?? 0) : 0);
export const moreLine = (n: number) => `${cap(things(n))} more ${n === 1 ? "waits" : "wait"} on your tap in Discord.`;
// How many things need him: the live asks (those past the rows sent too) and the things to do.
export const needCount = (b: Board) => liveAsks(b).length + moreAsks(b) + needsYou(b).length;
// What Cain will bring him next: his own items Cain is working on now, outside Dry dock (Cain's own work).
export const nextFromCain = (b: Board) => b.items.filter((i) => i.move === "cain" && i.area !== "dock").slice(0, NEXT_ON_HOME);
// Dec 18 ("I cannot prove the status"): an item is moving only with proof, a recorded step (a note, a
// hold, a change to its row) in the last three days before the snapshot was made. Who has it, or a Move
// of "cain", is not proof: most of the open items sat for weeks under those words while the app called
// them in motion. Everything else that doesn't need him is not moving, each with its last move shown.
export const MOVING_WITHIN_MS = 3 * 24 * 60 * 60_000;
const movedRecently = (b: Board, i: Item) => Date.parse(b.madeAt) - Date.parse(i.last_moved) <= MOVING_WITHIN_MS;
// Moving: doesn't need him and moved in the last three days, in the order shown.
export const inMotion = (b: Board) => b.items.filter((i) => i.move !== "you" && movedRecently(b, i));
// Not moving: doesn't need him and has no recorded step in three days, in the order shown.
export const notMoving = (b: Board) => b.items.filter((i) => i.move !== "you" && !movedRecently(b, i));
// "Five haven't moved in three days."
export const stalledLine = (n: number) => `${cap(word(n))} ${n === 1 ? "hasn't" : "haven't"} moved in three days.`;
export const inArea = (b: Board, area: Area) => b.items.filter((i) => i.area === area);

// The state line, in Cain's voice, from the data alone. Many asks are not counted out loud: one is
// named, two to five are "a few", more are "several", with the first one up top. Dry dock's themes count
// too: with no items but Cain's own fixes open, it is not "all clear".
export const OWN_FIXES = "Cain is working on his own fixes.";
export function stateLine(b: Board): string {
  const you = needCount(b);
  const stalled = notMoving(b).length;
  const rest = inMotion(b).length + b.unwritten;
  const fixes = fixesTotal(b) > 0;
  // "Cain has it" only when nothing of his is standing still; otherwise the line says how many are.
  if (you === 0) return stalled ? `Nothing needs you. ${stalledLine(stalled)}` : rest ? "Nothing needs you. Cain has it in hand." : fixes ? `Nothing needs you. ${OWN_FIXES}` : "All clear. Nothing is open.";
  if (you > 5) return "Several things need you. The first is up top.";
  const lead = you === 1 ? "One thing needs you." : "A few things need you.";
  return stalled ? `${lead} ${stalledLine(stalled)}` : rest ? `${lead} Cain has the rest.` : fixes ? `${lead} ${OWN_FIXES}` : lead;
}

// How many Needs you cards Home shows in full; past that, one "Show all N" row.
export const CARDS_ON_HOME = 3;

// Home's layout from the content width Screen gives it (contentWidth): on a desktop (WIDE_AT and up) two
// columns, what needs him on the left and the rest on the right, SPLIT_GAP apart; the tiles fill their column.
export const SPLIT_GAP = 40;
export function homeLayout(window: number, content: number, fontScale: number) {
  const twoUp = window >= WIDE_AT;
  const side = twoUp ? Math.floor((content - SPLIT_GAP) * 0.44) : content;
  const main = twoUp ? content - SPLIT_GAP - side : content;
  const cols = tileColumns(side, fontScale);
  return { twoUp, main, side, cols, tileW: Math.floor((side - 8 * (cols - 1)) / cols) };
}

// The In motion row on Home: how many, and that none of them needs him; rows still being written up
// are said in neutral words.
export function motionSummary(b: Board): { title: string; line: string } {
  const n = inMotion(b).length;
  const stalled = notMoving(b).length;
  const parts: string[] = [];
  if (n) parts.push("Each moved in the last three days.");
  if (stalled) parts.push(stalledLine(stalled).replace(/^(\S+)/, (w) => `${w} more`));
  if (b.unwritten) parts.push(`${b.unwritten} more being written up.`);
  const title = n ? `${n} moving now` : stalled ? "Nothing moving now" : "More on the way";
  return { title, line: parts.join(" ") };
}

export const unwrittenLine = (b: Board) => (b.unwritten ? `${b.unwritten} more being written up.` : null);

// Rows the snapshot left out, or that couldn't be drawn: counted in one quiet line, never named.
export const hiddenLine = (b: Board) => (b.hidden > 0 ? `${b.hidden} more ${b.hidden === 1 ? "isn't" : "aren't"} shown here.` : null);

export const fixesTotal = (b: Board) => b.themes.reduce((n, t) => n + t.count, 0);

// One area tile: its one line, how a screen reader says it, whether it needs him (the dot), and whether
// it is quiet (nothing in it).
export function tile(b: Board, area: Area): { line: string; spoken: string; needsYou: boolean; quiet: boolean } {
  const its = inArea(b, area);
  const you = its.some((i) => i.move === "you");
  if (area === "dock") {
    const fixes = fixesTotal(b);
    const asked = its.length;
    const parts = [fixes ? `${fixes} ${fixes === 1 ? "fix" : "fixes"}` : "", asked ? `${asked} you asked for` : ""].filter(Boolean);
    if (you) return { line: "Needs you", spoken: "needs you", needsYou: true, quiet: false };
    if (!parts.length) return { line: "Nothing open", spoken: "nothing open", needsYou: false, quiet: true };
    const line = parts.join(", ");
    return { line, spoken: line, needsYou: false, quiet: false };
  }
  if (you) return { line: "Needs you", spoken: "needs you", needsYou: true, quiet: false };
  if (!its.length) return { line: "Nothing open", spoken: "nothing open", needsYou: false, quiet: true };
  if (its.length === 1) return { line: its[0].title, spoken: its[0].title, needsYou: false, quiet: false };
  return { line: `${its.length} things`, spoken: `${its.length} things`, needsYou: false, quiet: false };
}

export const tileLabel = (b: Board, area: Area) => `${areaName(area)}, ${tile(b, area).spoken}`;

// The line under an area's title.
export function areaSub(b: Board, area: Area): string {
  const n = inArea(b, area).length;
  if (!n) return "Nothing open here right now.";
  return `${cap(things(n))} on the list.`;
}

export function dockSub(b: Board): string {
  const you = inArea(b, "dock").filter((i) => i.move === "you").length;
  if (!you) return "Where Cain gets better. Nothing here needs you.";
  return `Where Cain gets better. ${cap(things(you))} here need${you === 1 ? "s" : ""} you.`;
}

// "18 · 3 paused"
export const themeCount = (t: { count: number; paused: number }) => (t.paused > 0 ? `${t.count} · ${t.paused} paused` : String(t.count));
export const themeCountSpoken = (t: { count: number; paused: number }) =>
  `${t.count} open${t.paused > 0 ? `, ${t.paused} paused` : ""}`;

// The sheet's line under the title: "Outdoors · You asked 18 days ago · moved 2 days ago".
export function whenLine(item: Item, now: Date): string {
  const days = (iso: string) => daysAgo(iso, now);
  const start = item.asked
    ? `You asked ${daysAgo(item.asked, now, true)}`
    : days(item.since) === "today"
      ? "Added today"
      : days(item.since) === "yesterday"
        ? "Added yesterday"
        : `On the list ${days(item.since).replace(/ ago$/, "")}`;
  const moved = item.last_moved !== item.since ? ` · moved ${days(item.last_moved)}` : "";
  return `${areaName(item.area)} · ${start}${moved}`;
}

// The Needs you card's small line: "Outdoors · you asked 18 days ago".
export function askLine(item: Item, now: Date): string {
  return item.asked ? `${areaName(item.area)} · you asked ${daysAgo(item.asked, now, true)}` : `${areaName(item.area)} · moved ${daysAgo(item.last_moved, now)}`;
}

// A live ask's small line (Cain 0.27.0): "In Discord · asked today".
export const waitLine = (posted: string, now: Date) => `In Discord · asked ${daysAgo(posted, now)}`;
// A hand-kept Needs you card's small line: a thing to do, not a tap.
export const toDoLine = (item: Item, now: Date) => `To do · ${askLine(item, now)}`;

// What Send copies for Cain: the item pinned, then his words.
export function talkText(title: string | null, message: string): string {
  const m = message.trim();
  return title ? `About ${title}: ${m}` : m;
}

// The one calm line under a screen's title when something is off, and its one action. Never red or
// amber, never an apology: what happened and what he can do.
export type NoticeAction = "retry" | "signin" | null;
export function notice(
  condition: "loading" | "ready" | "stale" | "offline" | "problem" | "failed",
  reason: Reason | null,
  madeAt: string | null,
  now: Date,
): { text: string; action: NoticeAction } | null {
  const shown = madeAt ? ` Showing what came in ${madeWhen(madeAt, now)}.` : "";
  switch (condition) {
    case "loading":
    case "ready":
    // Dec 5: no notice for an old snapshot. A new one comes only when his list changes, so a quiet hour read
    // as "No new update" with Retry, as if something were wrong and his tap could fix it. The bar's
    // "Updated 3 hours ago" says the age; an upload that stops is the assistant's to fix, not his.
    case "stale":
      return null;
    case "offline":
      return { text: madeAt ? `You're offline.${shown}` : "You're offline, so there's nothing to show yet.", action: "retry" };
    case "problem":
    case "failed":
      if (reason === "signin") return { text: `Your sign-in ran out.${shown}`, action: "signin" };
      if (reason === "notallowed") return { text: `This account can't read Cain's updates.${shown}`, action: null };
      if (reason === "unsupported") return { text: `The newest update is in a format this app doesn't know yet.${shown}`, action: "retry" };
      if (reason === "unverified") return { text: `The newest update couldn't be checked, so it isn't shown.${shown}`, action: "retry" };
      if (reason === "offline") return { text: madeAt ? `You're offline.${shown}` : "You're offline, so there's nothing to show yet.", action: "retry" };
      return { text: `Couldn't get the newest update.${shown}`, action: "retry" };
  }
}
