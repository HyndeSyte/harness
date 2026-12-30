// Everything the screens say that is worked out from the data: the state line in Cain's voice, which
// items go where, each area tile's line, and Dry dock's themes. Plain functions, so the tests read the
// words exactly as he will.
import type { Area, Move, Theme } from "../../shared/v4";
import type { Board, Item, Reason } from "./snapshot";
import { isLocked, told } from "./lock";
import { asOf, daysAgo, elapsedAgo, instant, madeWhen, word } from "./time";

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
// The chip of an item with no recorded step in three days, whatever its Move says (a parked one keeps
// "Parked": it is meant to sit, and the word claims no motion).
export const NOT_MOVING = "Not moving";
export const UNKNOWN = "Unknown";

// Dry dock's themes, in plain words, with what each one covers.
export const THEME_LABEL: Record<Theme, { title: string; about: string }> = {
  installs: { title: "Installing and recovering on his own", about: "Updates, backups, restarts and safety, so he never needs the laptop or you." },
  checks: { title: "How his work gets checked", about: "Reviews, tests and watching for better ways of working." },
  calendars: { title: "Your calendars", about: "Getting the right things onto the right calendar, and easy to read." },
  discord: { title: "Talking with you on Discord", about: "How Cain's messages to you arrive and read." },
  app: { title: "This app", about: "How this app shows where everything stands." },
  other: { title: "Other fixes", about: "Smaller fixes that don't fit the others." },
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// "one thing", "two things", "13 things".
export const things = (n: number) => `${word(n)} thing${n === 1 ? "" : "s"}`;

// Needs you (Cain 0.27.0): first what waits on his tap in Discord now (live, from the link: liveAsks), then
// the hand-kept lines whose Move is "you", things to do rather than taps (needsYou). An item that also has a
// live ask shows once, as the ask.
export const liveAsks = (b: Board) => b.waiting ?? [];
// A live ask's id: its Discord message's, the last part of its link.
export const askId = (w: { link: string }) => w.link.split("/").pop()!;
const asked = (b: Board) => new Set(liveAsks(b).map((w) => w.item).filter((x): x is string => !!x));
export const needsYou = (b: Board) => {
  const live = asked(b);
  return lateFirst(b, b.items.filter((i) => i.move === "you" && !live.has(i.id)));
};
// Rows past the ones sent (round 1 of review: waiting_more), shown as one line with a link to his DM.
export const moreAsks = (b: Board) => (b.dmLink ? (b.waitingMore ?? 0) : 0);
// Those as a share of all that need him, said after how many that is, so they are never heard as more on top.
export const shareLine = (n: number, all: number) =>
  n < all ? `${cap(word(n))} of them ${n === 1 ? "waits" : "wait"} in Discord.` : n === 1 ? "It is in Discord." : `${n === 2 ? "Both" : `All ${word(n)}`} are in Discord.`;
// On the screen they stand under the others, and are more only when there are others.
export const moreLine = (n: number, all: number) => (n < all ? `${cap(things(n))} more ${n === 1 ? "waits" : "wait"} on your tap in Discord.` : shareLine(n, all));
// How many things need him: the live asks (those past the rows sent too) and the things to do.
export const needCount = (b: Board) => liveAsks(b).length + moreAsks(b) + needsYou(b).length;
// Dec 18 ("I cannot prove the status"): an item is moving only with proof, a recorded step (a note, a
// hold, a change to its row) in the last three days before the snapshot was made. Who has it, or a Move
// of "cain", is not proof: most of the open items sat for weeks under those words while the app called
// them in motion. Everything else that doesn't need him is not moving, each with its last move shown.
//
// One clock: every measure here is against the snapshot's made_at (board.madeAt), never this device's
// time, so a row's section and its proof line can't disagree however old the snapshot is.
export const MOVING_WITHIN_MS = 3 * 24 * 60 * 60_000;
// A last_moved a little after made_at (the exporter's and Cain's clocks are a few seconds apart) still
// counts as a step "now"; anything later than this is not believed, and is not proof.
export const CLOCK_SKEW_MS = 5 * 60_000;
// How long before made_at the item last moved, in ms (0 for a step inside the skew allowance), or null
// when that can't be proven: made_at or last_moved missing or not an instant with an offset (time.ts,
// instant), or last_moved more than CLOCK_SKEW_MS after made_at. An unreadable made_at proves nothing,
// so every item is then not moving.
export function movedAgoMs(b: Board, i: Item): number | null {
  const made = instant(b.madeAt);
  const moved = instant(i.last_moved);
  if (!Number.isFinite(made) || !Number.isFinite(moved)) return null;
  const ms = made - moved;
  if (ms < -CLOCK_SKEW_MS) return null;
  return Math.max(0, ms);
}
// The proof rule, the one place it lives. "moved": a recorded step no more than three days before made_at.
// "idle": an older one, the only verified idleness. "future": one dated past the allowance. "unknown":
// none, or unreadable. The last two are never drawn as moving or idle.
export function proofOf(b: Board, i: Item): "moved" | "idle" | "future" | "unknown" {
  const ago = instant(b.madeAt) - instant(i.last_moved);
  if (!Number.isFinite(ago)) return "unknown";
  return ago < -CLOCK_SKEW_MS ? "future" : ago <= MOVING_WITHIN_MS ? "moved" : "idle";
}
// Whether an item is drawn as moving, everywhere an item is drawn (rows, chips, the sheet, the counts):
// it doesn't need him, has its proof and isn't parked. An item that fails this never says "Cain's on it".
export const isMoving = (b: Board, i: Item) => i.move !== "you" && i.move !== "parked" && proofOf(b, i) === "moved";
// A row's proof line, from the same difference against made_at as the section it sits in, so nothing
// under Moving now reads more than three days and nothing under Not moving reads three days or less:
// "Last moved 5 hours ago", "Last moved 3 days ago", "Last moved over 3 days ago", "Last moved 18 days
// ago". With no step: "No recorded step"; with one, or a made_at, that can't be read: "Last move can't be
// checked"; a future step has its own line. `now`: an old snapshot's reads "... 5 hours before this update".
export const NO_STEP = "No recorded step";
export const UNCHECKED = "Last move can't be checked";
export const FUTURE_STEP = "Last step is dated after this update";
export function movedLine(b: Board, i: Item, now?: Date): string {
  if (!Number.isFinite(instant(b.madeAt))) return UNCHECKED;
  if (typeof i.last_moved !== "string" || !i.last_moved.trim()) return NO_STEP;
  const ms = movedAgoMs(b, i);
  if (ms === null) return proofOf(b, i) === "future" ? FUTURE_STEP : UNCHECKED;
  return now && motionAsOf(b, now) ? `Last moved ${elapsedAgo(ms).replace(/ ago$/, "")} before this update` : `Last moved ${elapsedAgo(ms)}`;
}
// Moving: doesn't need him and moved in the last three days, in the order shown.
export const inMotion = (b: Board) => b.items.filter((i) => isMoving(b, i));
// The same in few words, for a row of one line: when it last moved, and only for one that has stood still for three days.
export const agoOf = (b: Board, i: Item) => {
  const ms = movedAgoMs(b, i);
  return ms === null ? null : elapsedAgo(ms);
};
export const idleFor = (b: Board, i: Item) => (proofOf(b, i) === "idle" ? (agoOf(b, i)?.replace(/ ago$/, "") ?? null) : null);
// Whether an item's last step can't be told: none, unreadable, or dated past the allowance.
const unproven = (b: Board, i: Item) => ["future", "unknown"].includes(proofOf(b, i));
// Can't be checked: doesn't need him and its last step can't be told, parked ones included (a parked one
// keeps its Parked chip, listed here). Home counts the same items as unknown (unknownCount), so Home and
// In motion agree on one board.
export const isUnchecked = (b: Board, i: Item) => i.move !== "you" && unproven(b, i);
export const unchecked = (b: Board) => b.items.filter((i) => isUnchecked(b, i));
// Not moving: doesn't need him, and is parked with its last step known, or known to have sat over three
// days. With inMotion and unchecked this covers every item that isn't his move exactly once.
export const notMoving = (b: Board) => b.items.filter((i) => i.move !== "you" && !isMoving(b, i) && !isUnchecked(b, i));
// Not moving and not parked: what the state line counts as standing still. A parked item is meant to
// sit; it is still listed under Not moving with its proof line, but it raises no alarm.
export const stalled = (b: Board) => notMoving(b).filter((i) => i.move !== "parked");
// Dec 20: a parked item whose last step can't be told keeps its Parked chip (with "Last move can't be
// checked"), but it is counted with the unknown ones and listed under Can't be checked, never as parked:
// its history is not known.
const parkedCount = (b: Board) => b.items.filter((i) => i.move === "parked" && !unproven(b, i)).length;
// Every item that isn't his move and whose last step can't be told, parked ones included: exactly the rows
// In motion lists under Can't be checked.
export const unknownCount = (b: Board) => unchecked(b).length;
// A count said in a word up to twelve, past that "many", as the asks line never counts a long list out.
const countWord = (n: number) => (n > 12 ? "many" : word(n));
// "Five haven't moved in three days."; "Many haven't moved in three days." past twelve.
export const stalledLine = (n: number, more = false, old = false) =>
  `${cap(countWord(n))}${more ? " more" : ""} ${n === 1 ? "hasn't" : "haven't"} moved in ${old ? "the three days before this update" : "three days"}.`;
export const uncheckedLine = (n: number, more = false, at: string | null = null) => `${cap(countWord(n))}${more ? " more" : ""} can't be checked${at ? ` ${at}` : ""}.`;
// When the snapshot is more than a few hours older than this device's clock, the In motion titles say
// which time they are true at ("Moving as of Monday"), since "now" would not be.
export const AS_OF_AFTER = 3 * 60 * 60_000;
export function motionAsOf(b: Board, now: Date): string | null {
  const made = instant(b.madeAt);
  return Number.isFinite(made) && now.getTime() - made > AS_OF_AFTER ? asOf(b.madeAt, now) : null;
}
// The In motion screen's two section titles.
export const motionTitles = (b: Board, now: Date) => {
  const at = motionAsOf(b, now);
  return { moving: at ? `Moving ${at}` : "Moving now", still: at ? `Not moving ${at}` : "Not moving" };
};
// The empty Moving section, worded by the items that could be under it (not his move, not parked): a parked
// row may show a recent move below, so then it is "Nothing that isn't parked ...". Any item whose last step
// can't be told, parked ones included, makes it "is known to have".
export const motionEmpty = (b: Board) => {
  const parkedMoved = b.items.some((i) => i.move === "parked" && proofOf(b, i) === "moved");
  return `Nothing ${parkedMoved ? "that isn't parked " : ""}${unknownCount(b) ? "is known to have" : "has"} moved in the three days before this update.`;
};
// What Cain is really working on (his by its Move, with a step in the last three days) and what waits: the rest that
// isn't parked, Cain's own that stand still first, then the longest unmoved. One of Cain's whose last step can't be told
// is in neither, and said to be so. His own move, or one with a live ask, is under his questions and in none.
export const workingOn = (b: Board) => {
  const live = asked(b);
  const rest = b.items.filter((i) => i.move !== "you" && i.move !== "parked" && !live.has(i.id));
  const on = (i: Item) => i.move === "cain" && isMoving(b, i);
  const unknown = (i: Item) => i.move === "cain" && unproven(b, i);
  const moved = (i: Item) => (unproven(b, i) ? Infinity : instant(i.last_moved));
  const waiting = rest.filter((i) => !on(i) && !unknown(i)).sort((x, y) => +(y.move === "cain") - +(x.move === "cain") || (moved(x) === moved(y) ? 0 : moved(x) - moved(y)));
  return { working: rest.filter(on), waiting, unknown: rest.filter(unknown) };
};
// Whether what the board says a waiting one waits for holds: it is known to wait (queued, or idle for three days) and the
// words were written since it last moved. The words come only from lock.ts (told).
export const waitKnown = (b: Board, i: Item) => i.fresh && (i.move === "queued" || proofOf(b, i) === "idle");
// The Roadmap: every item that isn't his move, each in exactly one of three. Next and Later run oldest first
// by the age each row shows (ageLine: the day he asked, else since), a tie by code number, one with neither last.
export function roadmap(b: Board): { moving: Item[]; next: Item[]; later: Item[] } {
  const code = (i: Item) => Number(/\d+$/.exec(i.id)?.[0] ?? 0);
  const at = (i: Item) => {
    const day = instant(i.asked);
    if (Number.isNaN(day)) return i.since ? instant(i.since) : Infinity;
    const d = new Date(day);   // midnight UTC of its day: read as that day here, as the row does
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
  };
  const listed = [...b.items].sort((x, y) => at(x) - at(y) || code(x) - code(y));
  return {
    moving: inMotion(b),
    next: listed.filter((i) => i.move !== "you" && i.move !== "parked" && !isMoving(b, i)),
    later: listed.filter((i) => i.move === "parked"),
  };
}
// Only the areas with something in them: the parked items, then the ideas put off (Board.later).
export const laterByArea = (b: Board) => {
  const { later } = roadmap(b);
  const off = b.later?.list ?? [];
  return AREA_LIST.map((a) => ({ ...a, items: later.filter((i) => i.area === a.id), putOff: off.filter((r) => r.area === a.id) })).filter((a) => a.items.length + a.putOff.length);
};
// Later counts every saved idea, unwritten and held back too; an unread list says so instead of a number.
export function roadmapLine(b: Board, now: Date): string {
  const { moving, next, later: parked } = roadmap(b);
  const at = motionAsOf(b, now);
  const when = at ? `, ${at}.` : ".";
  const going = `${moving.length} in motion, ${next.length} next`;
  const some = moving.length + next.length > 0;
  if (!b.later) return `${some ? going : "Nothing in motion or next"}${when} Can't tell how many are for later.`;
  const later = parked.length + b.later.list.length + b.later.unwritten + b.later.excluded;
  return `${some || later ? `${going}, ${later} later` : "Nothing in motion, next or later"}${when}`;
}
// What the Roadmap counts but doesn't list.
export const needsLine = (b: Board) => {
  const n = needCount(b);
  return n ? `${cap(things(n))} ${n === 1 ? "needs" : "need"} you, up top on Home.` : null;
};
export const fixesLine = (b: Board) => {
  const n = fixesTotal(b);
  return n ? `Cain also has ${n} of his own ${n === 1 ? "fix" : "fixes"} open, counted in Dry dock.` : null;
};
// Said beside Later's lists. A missing or unread list is never said to be empty.
export function laterNotes(b: Board): string[] {
  const l = b.later;
  if (!l) return [`Ideas saved for later that aren't on the open list can't be shown ${l === null ? "right now" : "yet"}.`];
  const n = (count: number, one: string, many: string) => (count ? [`${count} more for later ${count === 1 ? one : many}.`] : []);
  const notes = [...n(l.unwritten, "is being written up", "are being written up"), ...n(l.excluded, "isn't shown here", "aren't shown here")];
  return notes.length || laterByArea(b).length ? notes : ["Nothing is saved for later."];
}
export const inArea = (b: Board, area: Area) => b.items.filter((i) => i.area === area);

// The state line, in Cain's voice, from the data alone. Many asks are not counted out loud: one is
// named, two to five are "a few", more are "several", with the first one up top. Dry dock's themes count
// too: with no items but Cain's own fixes open, it is not "all clear".
export const OWN_FIXES = "Cain is working on his own fixes.";
//
// Dec 18: "Cain has it in hand" / "Cain has the rest" only when every item that isn't his move has its
// proof (nothing idle, parked included) and no rows are still being written up, since those carry no
// proof either. Otherwise: how many stand still (parked not counted), or neutral words for what is left.
// Dec 19: one that can't be checked isn't counted as still and bars "in hand"; many asks keep the stalled
// count; an old snapshot (`now`) says so: "..., as of Monday."
// Dec 20: the unknown count is never dropped beside the stalled one ("One hasn't moved in three days. Three
// can't be checked."), on every branch; and every branch of an old snapshot is dated, the asks alone and
// "All clear" included.
export function stateLine(b: Board, now?: Date): string {
  const you = needCount(b);
  const still = stalled(b).length;
  const unknown = unknownCount(b);
  const moving = inMotion(b).length;
  const parked = parkedCount(b);
  const unwritten = b.unwritten;
  const fixes = fixesTotal(b) > 0;
  const late = overdueOf(b)?.count ?? 0;
  const at = now ? motionAsOf(b, now) : null;
  const dated = (line: string) => (at ? `${line.slice(0, -1)}, ${at}.` : line);
  const unsure = unknown ? uncheckedLine(unknown) : null;
  // What stands still, and what can't be told beside it.
  const idle = still ? [stalledLine(still), unsure].filter(Boolean).join(" ") : null;
  const known = (whole: string | null) =>
    moving && whole && !parked && !unwritten
      ? whole
      : moving
        ? `${cap(countWord(moving))} ${moving === 1 ? "is" : "are"} moving.`
        : parked
          ? `${cap(countWord(parked))} ${parked === 1 ? "is" : "are"} parked.`
          : unwritten
            ? `${cap(countWord(unwritten))} ${unwritten === 1 ? "is" : "are"} being written up.`
            : null;
  // Never "in hand" or "all clear" above an overdue promise, nor when the count couldn't be made.
  const broken = late ? `${cap(countWord(late))} ${late === 1 ? "promise is" : "promises are"} overdue.` : null;
  const cant = overdueKnown(b) && !overdueOf(b);
  const rest = (whole: string) => idle ?? unsure ?? known(broken ?? (cant ? null : whole)) ?? broken;
  if (you === 0) {
    const tail = rest("Cain has it in hand.") ?? (fixes ? OWN_FIXES : null);
    return dated(tail ? `Nothing needs you. ${tail}` : cant ? "Nothing is open." : "All clear. Nothing is open.");
  }
  // Many asks: the stalled count with the unknown one beside it, or the unknown one alone (Dec 20, second
  // review: it was dropped when nothing was known to stand still).
  const counts = idle ?? unsure;
  if (you > 5) return dated(`Several things need you. The first is up top.${counts ? ` ${counts}` : ""}`);
  const lead = you === 1 ? "One thing needs you." : "A few things need you.";
  const tail = rest("Cain has the rest.") ?? (fixes ? OWN_FIXES : null);
  return dated(tail ? `${lead} ${tail}` : lead);
}

// How many Needs you cards Home shows in full; past that, one "Show all N" row.
export const CARDS_ON_HOME = 3;

// The In motion row on Home: how many are moving, how many stand still ("more" only beside some that
// move), how many can't be checked, how many are parked, and rows still being written up in neutral words.
// Measured against made_at; with an old snapshot every title and the unchecked line say when they were
// true ("2 moving as of Monday", "Can't tell what's moving as of Monday").
// Dec 20: "Can't tell what's moving" only when nothing is moving and nothing is known to stand still; with
// some known still, the title counts both ("2 not moving, 1 unknown").
export function motionSummary(b: Board, now?: Date): { title: string; line: string } {
  const n = inMotion(b).length;
  const still = stalled(b).length;
  const unknown = unknownCount(b);
  const parked = parkedCount(b);
  const at = now ? motionAsOf(b, now) : null;
  const parts: string[] = [];
  if (n) parts.push(at ? "Each moved in the three days before this update." : "Each moved in the last three days.");
  if (still) parts.push(stalledLine(still, n > 0, !!at));
  if (unknown) parts.push(uncheckedLine(unknown, n > 0, at));
  if (parked) parts.push(`${cap(countWord(parked))} ${parked === 1 ? "is" : "are"} parked.`);
  const more = unwrittenLine(b);
  if (more) parts.push(more);
  const when = at ? ` ${at}` : " now";
  const dated = (title: string) => (at ? `${title} ${at}` : title);
  const title = n
    ? `${n} moving${when}`
    : unknown && still
      ? dated(`${still} not moving, ${unknown} unknown`)
      : unknown
        ? dated("Can't tell what's moving")
        : still || parked
          ? `Nothing moving${when}`
          : dated("More on the way");
  return { title, line: parts.join(" ") };
}

// The record's own count of overdue promises, or null when this update can't say. Only a real zero is a zero.
export const overdueOf = (b: Board) => (Number.isFinite(instant(b.madeAt)) ? (b.overdue ?? null) : null);
// False for an update from before the count (version 7 and older): Home then says nothing about it.
export const overdueKnown = (b: Board) => b.overdue !== undefined;
const daysLate = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
export function overdueLine(b: Board, now: Date): string {
  const o = overdueOf(b);
  if (!o) return "Can't tell what's overdue right now.";
  const at = motionAsOf(b, now);
  return `${o.count || "No"} overdue promise${o.count === 1 ? "" : "s"}${at ? ` ${at}` : ""}${o.count ? "" : "."}`;
}
const oldest = (days: number[]) => daysLate(Math.max(...days));
export function overdueOldest(b: Board, now: Date): string | null {
  const o = overdueOf(b);
  if (!o?.count) return null;
  const at = motionAsOf(b, now);
  return `${o.count === 1 ? "It" : "The oldest"} ${at ? "was" : "is"} ${oldest(o.list.map((e) => e.days))} late${at ? ` ${at}` : ""}.`;
}
const lateDays = (b: Board, i: Item) => (overdueOf(b)?.list ?? []).filter((e) => e.item === i.id).map((e) => e.days);
const mostLate = (b: Board, i: Item) => Math.max(0, ...lateDays(b, i));
// Most days late first; the rest keep their order.
const lateFirst = (b: Board, items: Item[]) => [...items].sort((x, y) => mostLate(b, y) - mostLate(b, x));
// "5 days late", dated like the count; null for an item with no overdue promise.
export function lateNote(b: Board, i: Item, now: Date): string | null {
  const days = lateDays(b, i);
  const at = motionAsOf(b, now);
  if (!days.length) return null;
  return (days.length === 1 ? `${oldest(days)} late` : `${days.length} promises late, the oldest by ${oldest(days)}`) + (at ? ` ${at}` : "");
}
// The items those promises are on, and how many promises are on something not shown.
export const overdueItems = (b: Board) => ({ items: lateFirst(b, b.items.filter((i) => mostLate(b, i))), elsewhere: (overdueOf(b)?.list ?? []).filter((e) => !e.item).length });
export const elsewhereLine = (n: number, more: boolean) => `${n}${more ? " more" : ""} ${n === 1 ? "is on something" : "are on things"} not shown here.`;

// Rows still being written up, counted in words; "more" whenever other items of the board are listed above
// the line (every item that isn't his move is, on In motion and in the row's counts).
export const unwrittenLine = (b: Board) =>
  b.unwritten
    ? `${cap(countWord(b.unwritten))}${b.items.some((i) => i.move !== "you") ? " more" : ""} ${b.unwritten === 1 ? "is" : "are"} being written up.`
    : null;

// Rows the snapshot left out, or that couldn't be drawn: counted in one quiet line, never named.
export const hiddenLine = (b: Board) => (b.hidden > 0 ? `${b.hidden} more ${b.hidden === 1 ? "isn't" : "aren't"} shown here.` : null);

export const fixesTotal = (b: Board) => b.themes.reduce((n, t) => n + t.count, 0);

// One area tile: its one line, how a screen reader says it, whether it needs him (the dot), and whether
// it is quiet (nothing in it).
export function tile(b: Board, area: Area, open = false): { line: string; spoken: string; needsYou: boolean; quiet: boolean } {
  if (isLocked(area) && !open) return { line: "Locked", spoken: "locked", needsYou: false, quiet: true };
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
  if (its.length === 1) {
    const { title } = told(its[0], open);
    return { line: title, spoken: title, needsYou: false, quiet: false };
  }
  return { line: `${its.length} things`, spoken: `${its.length} things`, needsYou: false, quiet: false };
}

export const tileLabel = (b: Board, area: Area, open = false) => `${areaName(area)}, ${tile(b, area, open).spoken}`;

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

// His own items' last move, by calendar day; one that can't be read says so, never an age made from nothing.
const lastMove = (item: Item, now: Date) => (Number.isFinite(instant(item.last_moved)) ? `moved ${daysAgo(item.last_moved, now)}` : "last move can't be checked");

// The sheet's line under the title: "Outdoors · You asked 18 days ago · moved 2 days ago". `withMoved`
// false leaves out the moved part: the sheet of an item that isn't his move shows its proof line instead
// (movedLine, against made_at), so the two can't disagree.
export function whenLine(item: Item, now: Date, withMoved = true): string {
  const moved = withMoved && (!item.since || item.last_moved !== item.since) ? lastMove(item, now) : null;
  return [areaName(item.area), ageLine(item, now), moved].filter(Boolean).join(" · ");
}

// That he asked, and when if that day can be read; null for what he didn't ask for.
export const askedLine = (asked: string | null, now: Date) => asked && (Number.isFinite(instant(asked)) ? `You asked ${daysAgo(asked, now, true)}` : "You asked");

// How old an item is: "You asked 18 days ago", else "On the list 18 days" (after "You asked" when only that day can't be
// read); null when it says neither.
export function ageLine(item: Item, now: Date): string | null {
  const asked = askedLine(item.asked, now);
  if (!Number.isFinite(instant(item.since)) || Number.isFinite(instant(item.asked))) return asked;
  const since = daysAgo(item.since, now);
  const listed = since === "today" || since === "yesterday" ? `Added ${since}` : `On the list ${since.replace(/ ago$/, "")}`;
  return asked ? `${asked} · ${listed[0].toLowerCase()}${listed.slice(1)}` : listed;
}

// The Needs you card's small line: "Outdoors · you asked 18 days ago".
export function askLine(item: Item, now: Date): string {
  const asked = askedLine(item.asked, now);
  return asked ? `${areaName(item.area)} · y${asked.slice(1)}` : `${areaName(item.area)} · ${lastMove(item, now)}`;
}

// A live ask's small line (Cain 0.27.0): "In Discord · asked today".
export const waitLine = (posted: string, now: Date) => (Number.isFinite(instant(posted)) ? `In Discord · asked ${daysAgo(posted, now)}` : "In Discord");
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
      if (reason === "slow") return { text: `The site is taking too long to answer.${shown}`, action: "retry" };
      return { text: `Couldn't get the newest update.${shown}`, action: "retry" };
  }
}
