// The buttons a thing has and the words for how a tap stands. What can be done is asked of the shared rules
// (shared/act.ts), so nothing is offered here that home would turn down.
import { ACT_SAID, ACT_SENDING, ACT_TRYING, ACT_WHOLE, ACT_WHY, actSet, type ActOn } from "../../shared/act";
import { atCap, isUnseen, type Kept, NO_WORD, NOT_SENT, undone } from "./act-keep";
import { plusDays } from "./calendar";
import { backLine, CAIN_HAS, cainLine, holder, isAside, isBlank, isHis, moveLine, ON_CAIN, onDay, type Cut, type One } from "./life";
import { hidden, isBlind } from "./sums";
import type { Thing } from "../../shared/life";

const MIN = 60_000;
// On Today two steps with an amount in them read the same, so whose it is comes from before (`settled`), not from the words again.
const asked = ({ settled, blank, ...t }: One): Thing => (settled ? { ...t, who: settled.who, mine: undefined, next: blank ? undefined : t.next, steps: t.steps?.map(({ who: _, ...s }) => s) } : t);
// Nothing is on a thing that is short here: what would turn it down may be the very part that is held back. Nor, without its
// track, any of the four home takes only from all of it.
export const can = (t: One, on: ActOn, today: string): boolean => on.act !== "undo" && !isBlind(t) && !(t.slim && ACT_WHOLE.includes(on.act)) && !("no" in actSet(asked(t), on, today));

// His whole set, the likeliest first; of what is set aside, another day for it comes first. `later` is one button that opens the days. `apart`: what ends the whole thing, where he
// may have done only its next step: that comes first then, and these stand by themselves. So they do on anything with steps,
// whoever has it: they are drawn under the step that is on, and "Done" there would read as that step's.
export type Offer = "back" | "step" | "done" | "later" | "take" | "gone";
export const OFFER: Record<Offer, string> = { back: "Bring back", step: "I did this", done: "Done", later: "Later", take: "Take it, Cain", gone: "Let go" };
export const ALL_DONE = "All finished";
export const DID = "Did it"; // the same as "I did this", on a row
export const hasStep = (t: One, today: string): boolean => can(t, { act: "step" }, today);
export function offered(t: One, today: string): { first: Offer[]; apart: Offer[] } {
  const fits = (o: Offer) => (o === "later" ? soon(t, today).length > 0 : can(t, { act: o }, today));
  const aside = isAside(t, today);
  if (!t.end && (t.steps || hasStep(t, today))) return { first: (aside ? (["later", "back", "step", "take"] as const) : (["step", "later", "take"] as const)).filter(fits), apart: (["done", "gone"] as const).filter(fits) };
  const order: Offer[] = t.end ? ["back"] : aside ? ["later", "back", "gone", "done", "take"] : ["done", "later", "take", "gone"];
  return { first: order.filter(fits), apart: [] };
}
// A row's one button, or none: on what is his to do, Did it for its next step, or Done where it has none and is no thing of steps; Bring back on what he set aside. A question is answered where its
// options are, and what Cain or someone else has gets none.
export function rowOffer(t: One, today: string): "step" | "done" | "back" | null {
  // Set aside is set aside, whoever has it: each can be brought back.
  if (isAside(t, today)) return can(t, { act: "back" }, today) ? "back" : null;
  if (holder(t) !== "me") return null;
  if (!isHis(t, today) || t.choice) return null;
  return hasStep(t, today) ? "step" : !t.steps && can(t, { act: "done" }, today) ? "done" : null;
}
export const later = (day: string): ActOn => ({ act: "later", day });
// A few real days to put it off to, or to name with a pick. One past its own last day isn't among them.
export function soon(t: One, today: string, on: (day: string) => ActOn = later): { name: string; day: string }[] {
  const at = new Date(`${today}T12:00:00Z`).getUTCDay();
  const to = (n: number) => plusDays(today, (n - at + 7) % 7 || 7);
  const [y, m, d] = today.split("-").map(Number);
  // The same date next month, or that month's last day.
  const month = new Date(Date.UTC(y, m, Math.min(d, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()))).toISOString().slice(0, 10);
  const days = [...(on === later ? [] : [{ name: "Today", day: today }]), { name: "Tomorrow", day: plusDays(today, 1) }, { name: "Saturday", day: to(6) }, { name: "Next Monday", day: to(1) }, { name: "In a month", day: month }];
  return days.filter((x, i) => can(t, on(x.day), today) && days.findIndex((y) => y.day === x.day) === i);
}
/** Why a day he typed can't be the one, or null when it can. */
export function dayNo(t: Thing, day: string, today: string, on: (day: string) => ActOn = later): string | null {
  if (day === today && on === later) return "That is today. Pick a later day.";
  const got = actSet(t, on(day), today);
  return "no" in got ? ACT_WHY[got.no] : null;
}

/** Why it can't be put off at all, and what is left to do with it where it is his; null where it can, or is closed.
 *  `choose`: on the page with its options. */
export function noLater(t: One, today: string, choose = false): string | null {
  const got = actSet(t, { act: "later", day: plusDays(today, 1) }, today);
  if (isBlind(t) || !("no" in got) || got.no !== "due") return null;
  const left = !isHis(t, today) ? "" : !t.choice ? " Do it or let it go." : choose ? " Pick one or let it go." : " Pick one, do it or let it go.";
  return `${ACT_WHY.due}${left}`;
}

/** What he picked for a question that is closed by it, while the thing is still as that pick left it and whoever it went to has it. Not of
 *  one that is short here, nor once Cain or he has changed it since. `q`, what was asked, is this device's own copy and no
 *  longer among the thing's words: only with the lock open (`open`), whatever the thing's mark is by now. */
export function picked(t: One, all: readonly Kept[], open = false): { by: Kept; name: string; q?: string } | null {
  if (t.cut || t.end || t.choice) return null;
  const by = all.find((r) => r.thing.k === t.k && r.state === "applied" && r.on.act !== "undo" && !undone(r, all));
  const c = by?.on.act === "pick" && by.on.pick !== "none" ? by.thing.choice : undefined;
  const o = by?.on.act === "pick" ? c?.opts[Number(by.on.pick)] : undefined, name = o?.t;
  const day = by?.on.act === "pick" ? by.on.day : undefined; // still the day he named with it, and no guess
  return by && c && name && name === t.next && holder(t) === (o.who ?? "cain") && (!day || (day === t.by && !t.guess)) ? { by, name, q: open ? c.q : undefined } : null;
}

/** Where a thing is now, asked of the thing itself: what he tapped is older than it. Nothing of one that isn't whole here. */
const HAS = `${CAIN_HAS}.`, NEXT = "Cain works out what comes next.", TOLD = "Cain has been told.", WAITS = "It waits on Cain.";
function nowLine(t: One | undefined, today: string): string {
  if (!t || t.end || isBlind(t)) return "";
  const back = backLine(t, today), who = holder(t);
  if (back) return t.back ? `It is set aside and comes back ${onDay(t.back, today)}.` : "It is set aside, with no day to come back.";
  if (who === "wait") return `It waits on ${t.whom ?? "someone else"}.`;
  return t.told ? TOLD : who === "me" ? "It is yours to do now." : cainLine(t) === CAIN_HAS ? HAS : WAITS;
}
/** The day he named with a pick of his, and where the thing is now. */
export const afterPick = (r: Kept, today: string, t?: One): string =>
  [r.on.act === "pick" && r.on.day && t && !isBlind(t) ? `The day you picked is ${onDay(r.on.day, today)}.` : "", nowLine(t, today)].filter(Boolean).join(" ");

const OWN: readonly string[] = [NO_WORD, NOT_SENT, ACT_SAID.lost];
const stop = (s: string) => (/[.?!]$/.test(s) ? s : `${s}.`);
// What this device couldn't write down (src/acts.tsx, Fail), said beside its thing.
export const NOT_KEPT = "This device couldn't save a copy, so nothing was sent.";
export const NOT_BACK = "Not taken back. It may still go.";
export const NOT_UNDONE = "This device couldn't save the undo, so nothing changed.";
// Home can't say which it was: so what he can do.
const NOT_ALL = "It changed, or you didn't have all of it here. Look again, or tell Cain.";
export const NOT_TAKEN = "Not taken. See how it stands now.";
// Its thing isn't whole while the lock is shut, and that alone is in the way.
export const NO_UNDO = "Open the lock to undo it.";
export const FAILED = { missed: NOT_TAKEN, tap: NOT_KEPT, back: NOT_BACK, undo: NOT_UNDONE };
// A kept tap holds its thing as it came. Where its own page isn't, it is named only as far as its mark lets it be, open or
// shut (cut), as on any page that stays short.
export const named = (r: Kept, cut?: Cut): string => hidden(r.thing, cut).t;
const WENT = "Your tap went in.", GAVE = "You gave it to Cain.";
/** Where a tap stands, in words. Nothing is said to be done until home has said so. `t`: the thing as it is now, as
 *  far as this page may show it: what he picked is named only where that still says it. `open`: this is its own page with the
 *  lock open, so it is named anyway. `gone`: the lock is shut and the thing isn't on the list, so whether it is held back isn't known.
 *  While a thing is locked its tap reads the same whatever he tapped: a pick would tell that there was a choice. */
export function tapLine(r: Kept, all: readonly Kept[], now: number, today: string, t?: One, open = false, gone = false): string {
  const shut = gone || (!open && t?.cut === "shut");
  if (r.state === "waiting") {
    if (r.failed === "offline") return "You're offline. It goes once you're online with this site open.";
    if (r.failed === "signin") return "Your sign-in ran out. Reload the page to send it.";
    if (atCap(r)) return "No word from Cain after many tries. It is kept here.";
    return now - r.at < 2 * MIN ? ACT_SENDING : ACT_TRYING;
  }
  if (r.state === "refused") {
    // These say for themselves what is known. Any other is a no, in whatever words a home older or newer than this page has,
    // and while the thing is locked the no is all that is said: why would tell what it holds.
    if (OWN.includes(r.why ?? "")) return stop(r.why!);
    if (shut) return r.why ? "Not done." : "Not done. It didn't reach Cain.";
    const got = t && !isBlind(t) && r.on.act !== "undo" ? actSet(asked(t), r.on, today) : null;
    const why = got && "no" in got ? ACT_WHY[got.no] : r.why === ACT_SAID.changed && ACT_WHOLE.includes(r.on.act) ? NOT_ALL : r.why ? stop(r.why) : "It didn't reach Cain.";
    return `${r.on.act === "undo" ? "Not undone" : "Not done"}. ${why}`;
  }
  if (undone(r, all)) return "Undone.";
  if (shut) return WENT;
  const on = r.on, at = nowLine(t, today);
  switch (on.act) {
    case "step":
      // Said until Cain has written what comes next, or the thing is over or another's.
      return !t || (!t.end && holder(t) === "cain" && (isBlind(t) || isBlank(t))) ? `You did that. ${NEXT}` : `You did that. ${at}`.trim();
    case "done":
      return `${(open ? r.thing : hidden(r.thing)).steps ? ALL_DONE : "Done"}. ${at}`.trim();
    case "gone":
      return `Let go. ${at}`.trim(); // one that is over is nowhere else, so this is only said of one that came back
    case "take":
      return at === HAS ? at : `${GAVE} ${at}`.trim();
    case "back":
      return t && isHis(t, today) ? "Back on your list." : `Brought back. ${t && isAside(t, today) ? "" : at}`.trim();
    case "later":
      if (t && !t.end && t.back === on.day && !isAside(t, today)) return isHis(t, today) ? "It is back on your list." : `It is back already. ${at}`.trim();
      return !t || (!t.end && isAside(t, today) && t.back === on.day) ? `Put off. It comes back ${onDay(on.day, today)}.` : `You put it off. ${at}`.trim();
    case "undo":
      return "Undone. It is as it was.";
    case "pick": {
      // That it was a pick is a word of what isn't shown here.
      if (!open && (!t || isBlind(t))) return WENT;
      if (on.pick === "none") return `You said none of these. ${TOLD}`;
      const was = r.thing.choice?.opts[Number(on.pick)]?.t;
      const o = open || (was && (t?.next === was || t?.choice?.opts.some((x) => x.t === was))) ? was : undefined;
      return `${o ? `You picked: ${stop(o)}` : "You picked one."} ${afterPick(r, today, t)}`.trim();
    }
  }
}
/** The same where its thing is held back since that tap and the lock is shut: how the tap stands, and nothing of it is named. */
export const wentLine = (r: Kept, all: readonly Kept[], now: number, today: string): string =>
  `${tapLine(r, all, now, today, undefined, false, true)}${r.state === "waiting" ? "" : " Open the lock to see it."}`;
/** The same line under the thing itself, which says whose move it is now: so here it is only what his tap did. */
export function underLine(line: string, t: One, today: string): string {
  const move = moveLine(t, today);
  if (move === CAIN_HAS && line === HAS) return GAVE;
  const end = (t.told ? [TOLD] : move === CAIN_HAS ? [HAS] : move === ON_CAIN ? [NEXT, WAITS] : []).find((s) => line.endsWith(` ${s}`));
  return end ? line.slice(0, -end.length - 1) : line;
}
// How long a tap's line stays in sight: while it waits, two minutes once it went through. When it didn't, until he
// has seen it (ActKeep.drew), and ten minutes from then.
export const isFresh = (r: Kept, now: number): boolean => r.state === "waiting" || (r.state === "refused" ? isUnseen(r, now) || now - r.shown! < 10 * MIN : now - (r.heard ?? r.at) < 2 * MIN);
