// What a screen may say of his list while the lock is shut, and what stays short after it opened. The writer of a thing
// marks it (`shows` in surface/shared/life.ts): "all", nothing in it is an amount of money; "name", its name has none.
// No code here reads a word to guess. What has no mark is hidden whole, so a new way to write an amount shows nothing.
//
// What always holds:
// 1. Only a page that asks (useThings(true)) gets the whole of a thing not marked "all", and only while the lock is open.
//    Plan, the house page and what is read aloud never ask, so they have the short form, open or not. Today and Load ask for
//    the big projects alone, which are drawn whole or not at all; Today leaves out Money's and every amount (sumless, src/lock.ts).
// 2. The short form is built from the fields named in `hidden`, never by taking some away: a new field is hidden by itself.
//    None of them holds words but `t`, and that is his own only under "name". Shut, a thing has one day, the next
//    it has, and no word of whether a choice's last safe day set it or of a day before it: two that differ only in what is held
//    back draw the same page. Open but short, a choice's safe day passes too, when it is a day.
// 3. The question a thing asks is words of the whole thing: it is seen only on one marked "all". A question of Cain's is not
//    a thing and has no mark: src/asks.ts.
// 4. A tap is taken only on a thing that is drawn whole (isBlind here; asked again at the tap in src/acts.ts).
// 5. Of money while the lock is shut, and of health on every page that stays short, open or not, a mark changes nothing:
//    only which part of his life it is and when are said, never its name or another word of it, nor that it has steps (isOwn).
// A wrong mark shows an amount. Nothing here can tell.
import { type Duty, type Thing } from "../../shared/life";
import { isDay } from "../../shared/sealed";
import { bindDay, byDay, dangerLine, holder, isAside, isBlank, isOpen, isPrivate, nextDay, turnLine, type Cut, type Need, type One } from "./life";
import type { AreaId } from "./shapes";

// All that is said of a thing without a mark, from its part of life alone.
export const NO_NAME: Record<AreaId, string> = {
  family: "Something for the family",
  work: "Something for work",
  farm: "Something for the farm",
  money: "Something about money",
  home: "Something for the house",
  health: "Something private",
  self: "Something for yourself",
  cain: "Something about Cain",
};

// Its name may be read and the list holds nothing more of it, so there is nothing for the lock to open.
const MORE = ["whom", "about", "next", "mine", "can", "where", "cost", "time", "ends", "choice", "steps", "slim", "from"] as const satisfies readonly (keyof One)[];
const isBare = (t: One) => t.shows === "name" && MORE.every((f) => t[f] === undefined);
/** What a page counts as locked: no tap is taken on it here. Whether anything more is behind it is never told. */
export const isShut = (t: One) => t.cut === "shut";
const isOwn = (a: AreaId, cut: Cut) => a === "health" || (a === "money" && cut === "shut");
// Shut, a thing has one day at most, the next it has (nextDay), and nothing tells whether a choice or a last day set it. One gone by
// before it still puts the thing among what is for now, open or shut, and still brings it back from aside. A page's list always gives
// today (src/life-now.ts); without it the day is the one that binds, gone by or not.
export function hidden(t: One, cut: Cut = "shut", today?: string): One {
  const own = isOwn(t.a, cut);
  if (t.shows === "all" && !own) {
    // Where he finds it is for the open lock alone, so no page is handed it before.
    const { where, ...rest } = t;
    return where && cut === "shut" ? { ...rest, placed: true } : t;
  }
  const { k, a, row, when, back, moved, on, end, ended, danger } = t;
  const short = { ...t, choice: undefined, decideBy: isDay(t.choice?.safe) ? t.choice.safe : undefined };
  const bind = cut === "shut" ? bindDay(short) : null, next = bind && today ? nextDay(short, today) : bind, gone = !!today && bind !== next && bind! < today;
  const days = next ? { by: next } : { by: t.by, guess: t.guess, decideBy: cut === "shut" ? undefined : short.decideBy };
  // Whose it is is settled here, while what settles it is still on the thing: shut and open, every page counts the same.
  return { k, t: t.shows === "name" && !own ? t.t : NO_NAME[a], a, who: holder(t), row, when: gone ? "now" : when, ...days, back: gone ? undefined : back, moved, on, end, ended, danger, told: (cut === "open" && t.told === true) || undefined, blank: (cut === "open" && isBlank(t)) || undefined, bare: (cut === "open" && !own && isBare(t)) || undefined, cut };
}
// What could hurt someone and isn't asked of him above: who has it now. It is said and never counted, since it isn't his move.
// Of health and money neither its name nor who it waits on is said here, whatever its mark says. Health's are one row, with
// nothing of who has them, when they are back or how many there are; the row opens its page.
export interface Risk {
  t?: One; // none: Health's row
  title: string;
  line: string | null;
  shut: boolean;
}
export function risks(things: readonly One[], asked: readonly Need[], today: string): Risk[] {
  const left = things.filter((t) => dangerLine(t) && !asked.some((n) => n.hurts?.includes(t.k)));
  const health = left.filter((t) => t.a === "health");
  return left
    .filter((t) => t.a !== "health" || t === health[0])
    .map((t) =>
      t.a === "health"
        ? { title: NO_NAME.health, line: null, shut: health.some(isShut) }
        : { t, title: isPrivate(t.a) ? NO_NAME[t.a] : t.t, line: turnLine(isPrivate(t.a) ? hidden(t, "shut", today) : t, today), shut: isShut(t) },
    );
}
// `sure` is a yes or no, and the page says "none confirmed yet" without it.
export type Job = Duty & { cut?: Cut };
export function hiddenDuty(d: Duty, cut: Cut = "shut"): Job {
  return d.shows === "all" && !isOwn(d.a, cut) ? d : { a: d.a, t: NO_NAME[d.a], how: "", sure: d.sure, cut };
}
// Whether some of it isn't here. Nothing on it can be tapped then but what opens it.
export const isBlind = (t: One | Job): boolean => !!t.cut;

// --- what the list holds on money -----------------------------------------------------------------------------

export interface Money {
  choose: One[]; // a choice of money's that is still open
  dated: One[]; // a bill or anything else of money's with a day, whoever has it, the soonest first
  costs: One[]; // what else is open and has a cost noted, money's too, in any part but Health. None is known of while it is shut
}
const inOrder = (a: One, b: One) => byDay(a, b) || a.t.localeCompare(b.t);
export function moneyOf(things: readonly One[], today: string): Money {
  const open = things.filter((t) => isOpen(t) && !isAside(t, today));
  const mine = open.filter((t) => t.a === "money");
  const choose = mine.filter((t) => t.choice && !t.told).sort(inOrder);
  const dated = mine.filter((t) => (bindDay(t) ?? t.by) && !choose.includes(t)).sort(inOrder);
  const said = new Set([...choose, ...dated]);
  return { choose, dated, costs: open.filter((t) => t.a !== "health" && costLine(t) && !said.has(t)).sort(inOrder) };
}
// What a thing costs as its row says it. With a choice each option has its own, so the row says it hangs on that.
export const costLine = (t: One): string | null => (t.cost ? `Cost: ${t.cost}` : t.choice?.opts.some((o) => o.cost) ? "The cost depends on what you choose" : null);
