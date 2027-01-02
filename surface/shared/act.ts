// One tap of his on his own list (/life): what his device signs, what it does to the thing, and how it ended, in words.
// The page and Cain's App share these rules. tests/fixtures/site-acts.json holds the examples both are tested against.
//
// What always holds:
// - It goes only inside the sealed words of an ordinary message (talk.ts), padded to one length, with fixed words beside
//   it: the host can't tell which thing it was, nor what he did.
// - `shown` is a digest of the whole thing as home sent it, also of what an older page left out. A thing that has changed since is left as it is.
//   Without the track's notes, which no act goes by, any act counts. Without the track (`lighter` in life.ts) `later`, `back` and `pick` do. The rest (ACT_WHOLE) don't: he may not have seen all there is to do.
// - It changes the one thing it names. It never spends, books, writes to anyone or deletes.
// - An ended thing takes only `back` and `undo`. `step` ends nothing: he did his part, and what comes next is Cain's.
// - What goes to Cain leaves nothing of its old state behind: nobody it waited on, and after a step or a pick nothing
//   of what Cain could have done before. Only a take ends a wait on someone, as it hands the thing over whole: a pick says
//   nothing of whether they answered, so it is refused while they still owe one.
// - A mark (`shows`) stands for the words it was set over. A step keeps those, with ours around them or ours alone, so a
//   mark that can be true of the thing is set again with it, and so does giving Cain the step that is on. Every other act that changes words leaves it off.
// - A thing put off or parked can be stepped, picked and taken, and stays put off: only `back` brings it back, or its day.
//   One that its choice's last safe day brought back stays back once he picks: no answer of his puts a thing out of sight.
// - Its shape is its own, never a calendar tap's (tap.ts): neither can be read as the other.
// - The host may read only ACT_SAID of how it ended, which names neither. The fuller words (ACT_WHY) are the page's own.
import { signWithDevice } from "./answer";
import { canonical, hex, isPlainObject } from "./canonical";
import { dayNumber, isDay } from "./sealed";
import { asideOn, bindsOn, markFits, NEXT_MAX, saysSame, type Step, type Thing, whoOf } from "./life";
import { isText } from "./plain";
import { shownOf } from "./tap";

export const PURPOSE_ACT = "heycain-life-act";
export const ACTS = ["done", "step", "gone", "later", "take", "pick", "back", "undo"] as const;
export const ACT_WHOLE: readonly string[] = ["done", "gone", "step", "take"] satisfies (typeof ACTS)[number][];
export const ACT_DAYS_MAX = 731; // `later` reaches two years out, no farther
export const UNDO_DAYS = 30; // how long a tap can be undone

export interface Act {
  v: 1;
  purpose: typeof PURPOSE_ACT;
  device: string; // the device id (answer.ts deviceIdOf)
  at: string; // the device clock, ISO with milliseconds
  nonce: string; // 16 random bytes, hex: the tap's own name, for undo
  k: string; // the thing (life.ts)
  act: (typeof ACTS)[number];
  shown: string; // actShown(the thing as the page had it)
  day?: string; // with later: the day it comes back. With a pick of an option that asks for one: the day he named
  pick?: string; // with pick: the option's place in the list, from "0", or "none"
  undoes?: string; // with undo: the nonce of the tap it takes back
}
export interface SignedAct {
  t: Act;
  sig: string; // base64, the device key over canonical(t)
}

const HEX32 = /^[0-9a-f]{32}$/;
const SHAPES: Record<Exclude<keyof Act, "v" | "purpose" | "act" | "day" | "pick" | "undoes">, RegExp> = {
  device: /^[0-9a-f]{16}$/,
  at: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  nonce: HEX32,
  k: /^[A-Za-z0-9_-]{22}$/,
  shown: /^[0-9a-f]{64}$/,
};
// The one field that goes with some acts, and its shape.
export const ACT_WITH: Partial<Record<Act["act"], readonly [field: "day" | "pick" | "undoes", ok: (v: unknown) => boolean]>> = {
  later: ["day", isDay],
  pick: ["pick", (v) => typeof v === "string" && /^([0-3]|none)$/.test(v)],
  undo: ["undoes", (v) => typeof v === "string" && HEX32.test(v)],
};

/** Whether a day may go with this pick. */
export const dayGoes = (o: { act?: unknown; pick?: unknown; day?: unknown }): boolean => o.act === "pick" && o.pick !== "none" && isDay(o.day);

export function actProblem(s: unknown): string | null {
  if (!isPlainObject(s) || Object.keys(s).length !== 2 || typeof s.sig !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(s.sig)) return "not a signed act";
  const t = s.t;
  if (!isPlainObject(t) || t.v !== 1 || t.purpose !== PURPOSE_ACT) return "not a version 1 act";
  for (const [k, shape] of Object.entries(SHAPES)) if (typeof t[k] !== "string" || !shape.test(t[k] as string)) return `${k}: not one`;
  const act = ACTS.find((a) => a === t.act), more = act && ACT_WITH[act];
  if (!act) return "act: not one";
  if (more && !more[1](t[more[0]])) return `${more[0]}: not one`;
  return Object.keys(t).length === (more ? 9 : 8) + (dayGoes(t) ? 1 : 0) ? null : "a field that doesn't belong";
}

/** What an act says of what was shown: a digest of every field of the thing, as the page had it. */
export const actShown = (thing: Thing): Promise<string> => shownOf([canonical(thing)]);

export type ActOn = { act: "done" | "step" | "gone" | "take" | "back" } | { act: "later"; day: string } | { act: "pick"; pick: string; day?: string } | { act: "undo"; undoes: string };
export async function signAct(key: CryptoKey, device: string, on: ActOn, thing: Thing, now = new Date()): Promise<SignedAct> {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const t: Act = { v: 1, purpose: PURPOSE_ACT, device, at: now.toISOString(), nonce, k: thing.k, ...on, shown: await actShown(thing) };
  return { t, sig: await signWithDevice(key, new TextEncoder().encode(canonical(t))) };
}

// Why an act can't be done to a thing, in his words.
export const ACT_WHY = {
  ended: "This has ended. Bring it back first.",
  open: "This is on your list already.",
  past: "That day has passed.",
  far: "Pick a day in the next two years.",
  late: "That is after its last day.",
  decide: "That is after the last day to decide.",
  due: "A day on this is today or has gone by, so it can't be put off.",
  cant: "There is no part of this Cain can do.",
  his: "Cain has this already.",
  part: "Part of this is yours, so Cain can't take all of it.",
  option: "That choice isn't there any more.",
  day: "It needs a day. Pick one with it.",
  waits: "Someone still owes an answer on this. Pick once it is in.",
  choose: "This waits on your choice. Pick one first.",
  step: "There is no step of yours on this now.",
} as const;
export type ActNo = keyof typeof ACT_WHY;

// The next step once he did his: what he did stays in it where that fits, and is never cut.
export const STEP_NEXT = "Cain works out what comes next.";
const AFTER = "Cain works out what comes after: ";
export const afterStep = (did: string) => { const w = AFTER + did; return isText(w, NEXT_MAX) ? w : STEP_NEXT; };
/** Still the words a step he did left: nobody has written what comes next. */
export const unwritten = (next: unknown) => typeof next === "string" && (next === STEP_NEXT || next.startsWith(AFTER));

/**
 * His track once he did the step that is on: that one done today, and the one written after it on. The order is the
 * track's own, so nothing is guessed; whose move it is then, Cain still says. Undefined, and nothing moves, with no track,
 * or when what he tapped under (`did`) says anything else: that may be a part of it.
 */
function afterDone(steps: Thing["steps"], did: string, today: string): Step[] | undefined {
  const i = Array.isArray(steps) ? steps.findIndex((x) => x?.s === "now") : -1;
  if (i < 0 || !saysSame(did, steps![i].t)) return undefined;
  return steps!.map((x, n) => (n === i ? { ...x, s: "done", on: today } : n === i + 1 ? { ...x, s: "now" } : x));
}

// What the act changes: the fields to set, null for one that goes. `t` has no mark that isn't in force. `today` is the day
// in the list's time zone. An undo is not judged here: only the record keeper knows what the thing was before. No fields:
// nothing to write, Cain only hears of it.
export type ActSet = { [F in "who" | "whom" | "can" | "when" | "by" | "guess" | "back" | "next" | "mine" | "where" | "choice" | "end" | "ended" | "shows"]?: string | null } & { steps?: Step[] };
const CAINS = { who: "cain", whom: null } as const; // a thing that waits on nobody now
// The mark over words the act leaves as true as they were: his own with ours around them, or a step with another `who`.
const marked = (t: Thing): ActSet => (markFits(t) ? { shows: t.shows } : {});
// Where he found what the step before needed says nothing of the next one.
const placeless = (t: Thing): ActSet => (t.where ? { where: null } : {});
// The track of a thing that goes to `who` with `next`. Where its step would still say it is another's (whoOf), it is theirs too.
const given = (t: Thing, next = t.next, who: "cain" | "me" = "cain"): ActSet => (whoOf({ ...t, who, next, mine: undefined }) === who ? {} : { steps: t.steps!.map((x) => (x.s === "now" ? { ...x, who } : x)) });
const dayOut = (day: string, today: string): "past" | "far" | null => (!isDay(day) || day < today ? "past" : dayNumber(day) - dayNumber(today) > ACT_DAYS_MAX ? "far" : null);
// Why a day he named can't be the one. A last day that has gone holds none back.
const dayNo = (day: string, t: Thing, today: string): "past" | "far" | "late" | null =>
  dayOut(day, today) ?? (t.by !== undefined && t.by >= today && !t.guess && day > t.by ? "late" : null);
export function actSet(t: Thing, a: Pick<Act, "act" | "day" | "pick">, today: string): { no: ActNo } | { set: ActSet } {
  if (a.act === "back") return t.end === undefined && !asideOn(t, today) ? { no: "open" } : { set: { end: null, ended: null, back: null, when: "now" } };
  if (t.end !== undefined) return { no: "ended" };
  const who = whoOf(t);
  if (a.act === "done" || a.act === "gone") return { set: { end: a.act } };
  if (a.act === "step") {
    if (who === "cain") return { no: "his" };
    if (t.choice) return { no: "choose" };
    if (who !== "me" || t.next === undefined || unwritten(t.next)) return { no: "step" };
    const steps = afterDone(t.steps, t.next, today);
    return { set: { ...CAINS, next: afterStep(t.next), mine: null, can: null, ...placeless(t), ...(steps && { steps }), ...marked(t) } };
  }
  if (a.act === "take") {
    // The whole goes to Cain or none of it: never one with a part only he can do, be it a choice or a step that is still to come.
    const part = t.mine !== undefined || t.choice !== undefined || !!t.steps?.some((x) => x.s === "later" && x.who === "me");
    const track = given(t), no = who === "cain" ? "his" : t.can === undefined ? "cant" : part ? "part" : null;
    return no ? { no } : { set: { ...CAINS, ...placeless(t), ...track, ...((track.steps || t.where) && marked(t)) } };
  }
  if (a.act === "later") {
    const day = a.day ?? "", bind = bindsOn(t), no = dayOut(day, today) ?? (!bind || day <= bind ? null : bind <= today ? "due" : bind === t.by && !t.guess ? "late" : "decide");
    return no ? { no } : { set: { when: "later", back: day } };
  }
  if (a.act !== "pick" || !t.choice) return { no: "option" };
  if (a.pick === "none") return { set: {} };
  const o = t.choice.opts[Number(a.pick)];
  if (!o || (a.day !== undefined && !o.day)) return { no: "option" };
  if (who === "wait") return { no: "waits" };
  const no = !o.day ? null : a.day === undefined ? "day" : dayNo(a.day, t, today), to = o.who ?? "cain";
  if (no) return { no };
  // The day he named is its last one, and nothing holds it back past that, or for good.
  const on = o.day ? { by: a.day, guess: null, ...(t.when === "parked" || (t.when === "later" && !t.back) || (t.back ?? "") > a.day! ? { when: "now", back: null } : null) } : null;
  // What is left for him to do is in sight at once, however it was put off. What goes to Cain stays where he put it, unless the
  // choice's own day had brought it back already.
  const off = to === "me" ? t.back !== undefined || t.when === "later" || t.when === "parked" : !asideOn(t, today) && asideOn({ ...t, choice: undefined }, today);
  const back = off ? { when: "now", back: null } : null;
  return { set: { ...CAINS, who: to, ...given(t, o.t, to), next: o.t, choice: null, mine: null, can: null, ...placeless(t), ...back, ...on } };
}

// How it ended, as the host may read it. A tap with no word yet is still on its way (ACT_SENDING, then ACT_TRYING).
export const ACT_SAID = {
  changed: "It changed since you saw it",
  gone: "It is no longer there",
  not: "That can't be done now",
  home: "Not saved at home",
  lost: "Look at it, home can't tell if it was saved",
} as const;
export type ActSaid = keyof typeof ACT_SAID;
export const ACT_SENDING = "Sending";
export const ACT_TRYING = "Not taken yet, still trying";

// What goes with an act in its message, in place of words of his, and the length every act is padded to.
export const ACT_TEXT = "A tap on his list";
export const ACT_BYTES = 1024;
