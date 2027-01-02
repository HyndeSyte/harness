// A tap on his own list (surface/shared/act.ts), as the link files it once checked: the sender `site`, with one thing op
// read at a base. Pure: the keeper (core.ts plan) reads and writes.
//
// What must always be true:
//   - Only this machine's own queue speaks for `site`, and it says which thing, as read when, and what he tapped: never
//     what becomes of it. That is worked out here, by the rules his page has too (act.ts), today being the keeper's own.
//   - It changes that one thing and that item's own row: closed when he ends it, put back when he takes that tap back.
//   - A row that can't move with the thing (held, a commitment still out, moved since) stays as it is, and whoever has it
//     is told. No row is ever lost, copied twice, or put over a newer one.
//   - Taking a tap back names that tap's request, and restores the fields and the row that tap changed, all of them and no
//     other, from what the record kept of it, while the thing is as it left it but for its mark: Cain is told to set that
//     again. The mark goes back with the words it was over. A Done row goes only when it is the very
//     one the tap wrote. Taking one back is not itself taken back: the row it put back would not move with it.
//   - What a thing was (Tapped) stays in the record's own log: never in an outcome file, nor in what a process logs.
//   - What Cain is told names the item and the tap, never the thing's words. Words of his part (`mine`) that a step or a
//     choice cleared and no field still says are never lost in silence: he hears it, and where the record has them.
import { momentOf } from "../surface/shared/calendar.ts";
import { ACT_WHY, ACT_WITH, ACTS, type Act, actSet, dayGoes, STEP_NEXT } from "../surface/shared/act.ts";
import { canonical } from "../surface/shared/canonical.ts";
import { cleanLife, LIFE_V, type Life } from "../surface/shared/life.ts";
import { dayAt } from "../surface/shared/sealed.ts";
import { closeRow, headOf, inDone, openAnyCase, putBack, shortDate, type Commitments, type Holds, type Outcome } from "./core.ts";
import { sameWords, SHOWS_OF, stamped, unstale } from "./marks.ts";
import { laterRows, type readLife, siteFault, thingHash, type ThingOp } from "./things.ts";

export const SITE = "site";
export const SITE_ID = /^site-/i;                       // its request ids
// The keeper takes one by this one rename, before it reads it; the link takes one back by removing its first name
// (link/act.ts). So only one of the two can happen.
export const takenName = (file: string) => file.replace(/(\.taken)?\.json$/, ".taken.json");
export const TAP_EVIDENCE = "his tap on his site, ";
const ITEM_THING = /^P\d+$/;                            // one put off (L) or with no item (N) has no open row

type Fields = Record<string, unknown>;
const unmarked = (t: Fields) => thingHash(stamped({ ...t, shows: undefined }));   // its hash but for its mark
type List = NonNullable<ReturnType<typeof readLife>["list"]>;
// The row a tap moved, as its line stood under which columns (head), and the Done row that tap wrote.
export type RowWas = { list: "open" | "later"; line: string; head: string; done?: string };
// For taking a tap back: the thing's hash as it now stands (unmarked), each field the tap changed as it was (null: not there), and that row.
export type Tapped = { now: string; was: Fields; row?: RowWas };
export type SiteOp = Pick<Act, "act" | "at" | "day" | "pick"> & { op: "thing"; item: string; base: string; undoes?: string };   // undoes: the request of the tap it takes back

export const siteSummary = (act: string) => `A tap on his site: ${act}`;

const SENT = ["id", "from", "kind", "summary", "ops"], ASKED = ["op", "item", "base", "act", "at"];
// The op's item is judged as any other's is (core.ts parseRequest).
export function siteProblem(j: any): string | null {
  const o = j.ops?.[0], act = ACTS.find((a) => a === o?.act), more = act && ACT_WITH[act];
  if (j.kind !== "change" || !Array.isArray(j.ops) || j.ops.length !== 1 || o?.op !== "thing") return "site may send one thing op and nothing else";
  if (!act || j.summary !== siteSummary(act)) return "site names the tap, and says no more";   // the summary is logged
  const odd = Object.keys(j).find((k) => !SENT.includes(k)) ?? Object.keys(o).find((k) => !ASKED.includes(k) && k !== more?.[0] && !(k === "day" && dayGoes(o)));
  if (odd !== undefined) return `site can't send ${/^[A-Za-z]{1,20}$/.test(odd) ? odd : "that"}`;
  if (typeof o.base !== "string" || !/^[0-9a-f]{40}$/.test(o.base)) return "site changes one thing, at its base";
  if (typeof o.at !== "string" || new Date(Date.parse(o.at) || 0).toISOString() !== o.at) return "site gives the tap's time";
  if (more && !(act === "undo" ? typeof o.undoes === "string" && SITE_ID.test(o.undoes) : more[1](o[more[0]]))) return `site gives the ${more[0]} of ${act}`;
  return null;
}

export const thingOf = (list: List, id: string) => list.things.find((t) => String(t?.id).trim().toUpperCase() === id);
// One thing as his site has it: what he saw when he tapped it (link/act.ts), and what his tap is judged on here.
// None: no device would take it, so he never saw it.
export const asShown = (t: Fields, tz: string, at: Date, k = "0".repeat(22)) =>
  cleanLife({ v: LIFE_V, made: momentOf(at.getTime()), tz, things: [{ ...unstale(t), k }], duties: [], more: 0 } as unknown as Life).list.things.at(0);

// What a tap changes: its thing op, and the thing before it. tapped: for one taken back, what the record kept of that tap.
export function siteChange(o: SiteOp, list: List, tapped: Tapped | undefined, at: Date): { op: ThingOp & { set: Fields }; was: Fields } | { conflict: string } | { rejected: string } {
  const t = thingOf(list, o.item), id = o.item;
  if (!t || (o.act !== "undo" && thingHash(t) !== o.base)) return { conflict: `thing ${id}: ${t ? "it changed since it was read" : "it isn't in the list"}` };
  const was: Fields = unstale(t), op = (set: Fields) => ({ op: { op: "thing" as const, item: id, base: thingHash(t), set, over: was }, was });
  if (o.act === "undo") {
    if (!tapped?.was) return { rejected: `thing ${id}: nothing is kept to put it back to` };
    if (tapped.now !== unmarked(t)) return { conflict: `thing ${id}: it changed since that tap` };
    // Every field it has now is named, so none is filled in or dated anew (things.ts setFields).
    const { id: _, [SHOWS_OF]: __, ...now } = was;
    return op({ ...now, ...tapped.was });
  }
  const shown = asShown(t, list.tz, at), r = shown && actSet(shown, o, dayAt(list.tz)!(at.toISOString()));
  return !r ? { rejected: `thing ${id}: his site can't show it as it is` } : "no" in r ? { rejected: `thing ${id}: ${ACT_WHY[r.no]}` } : op(r.set);
}

// What of a thing his site could show before his tap and can't after it. What was unsound before is none of the tap's doing.
export const brokeBy = (was: Fields, now: Fields, tz: string, at: Date): string | null =>
  siteFault(tz, [was], [], at) ? null : siteFault(tz, [now], [], at)?.replace(/^things\[0\]: /, "") ?? null;

// What the record keeps of a tap. It may have changed nothing: none of the choices, or the day it had.
export function tappedOf(was: Fields, now: Fields, row?: RowWas): Tapped {
  const other = (f: string) => (f === "shows" ? !sameWords(was, now) : f !== SHOWS_OF && canonical(was[f] ?? null) !== canonical(now[f] ?? null));
  const fields = Object.keys({ shows: 0, ...was, ...now }).filter(other);
  return { now: unmarked(now), was: Object.fromEntries(fields.map((f) => [f, was[f] ?? null])), ...(row ? { row } : {}) };
}

const when = (iso: string, tz: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz })
  .format(new Date(iso)).replace(/\u202f/g, " ");

export type SiteRows = {
  pending?: string; later?: string; row?: RowWas;   // the lists with the row moved, and that row
  note?: string; tell?: string;                     // for the session that holds the item; for Cain
};

// The row that goes with a tap. req: its request. first: the tap it takes back. store null: it can't be read.
// set: what it changes (siteChange). was: the thing before the tap.
export function siteRows(o: SiteOp, set: Fields, req: string, first: Outcome | undefined, pending: string | null, later: string | null, holds: Holds, store: Commitments | null, now: Date, tz: string, was: Fields): SiteRows {
  const id = o.item, h = holds[id], held = h ? ` ${id} is held by ${h.holder}.` : "";
  // What the holder does now; and for Cain, when that is a session, what is left to it.
  const holder = (said: string, now: string, left = "") => h?.holder === "cain" ? { tell: `${said}. ${now}` } : { note: `${said}. ${now}`, tell: `${said}.${held} ${left}They have a note.` };
  const open = openAnyCase(pending, id), off = laterRows(later)?.get(id);
  if (o.act === "take") return { tell: `Dane gave you ${id} with a tap on his site.${held} Read it in state/life.json and start on it.` };
  const at = `the record's commit of this tap shows it (git log -1 -p --grep="request ${req}," -- state/life.json)`;
  // A step keeps the words it was shown by (next), so his part is said to be gone only where it said something else.
  const words = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const part = was.mine !== undefined && (o.act === "pick" || words(was.mine) !== words(was.next)) ? ` His own part (mine) was there too and was cleared; ${at}.` : "";
  if (o.act === "pick" && o.pick === "none") return { tell: `Dane wants none of the choices for ${id} on his site.${held} Its question stays open: find him others, or ask him what is missing.` };
  // What he is told is what his page said: whose it is now, and that a day came with it.
  if (o.act === "pick") return { tell: `Dane chose an answer for ${id} on his site.${held} Its next step in state/life.json is his choice${o.day ? ", for the day he named (by)" : ""}: ${set.who === "me" ? "his own to do, so leave it with him" : "start on it"}.${part}` };
  if (o.act === "step") {
    const said = `Dane did the step of ${id} with a tap on his site`;
    const did = set.next !== STEP_NEXT ? "What he did is in its next step in state/life.json"
      : `What he did didn't fit in its next step in state/life.json; ${at}`;
    const todo = `${did}: write the next step and whose it is there${open.length || off ? ", and bring its row along (its step and Who are still the old ones)" : ""}, or end it if that was the last one.${part}`;
    return h ? holder(said, todo, "What comes next is theirs to write. ") : { tell: `${said}. ${todo}` };
  }
  if (o.act === "done" || o.act === "gone") {
    // One put off: its line leaves state/later.md with the thing's end (core.ts).
    if (!open.length) return off ? { row: { list: "later", line: later!.split("\n")[off.line].replace(/\r$/, ""), head: headOf(later!, "later") } } : {};
    const said = `Dane ended ${id} on his site (${o.act})`;
    if (h) return holder(said, "Its row is still open because you hold it: stop, and close it.", "Its row stays open until they close it. ");
    const why = !store ? "its commitments can't be read" : store.list.some((c) => c.item === id && c.state === "outstanding") ? "it still holds a commitment" : "";
    const evidence = `${TAP_EVIDENCE}${when(o.at, tz)}`, e = why ? null : closeRow(pending!, id, evidence, shortDate(now, tz));
    if (!e || !("text" in e)) return { tell: `${said}, but its row is still open: ${why || "the keeper couldn't close it"}. Settle that and close it.` };
    const done = e.text.split("\n").find((l) => l.startsWith(`| ${id} `) && l.includes(evidence));   // newest first
    return { pending: e.text, row: { list: "open", line: open[0], head: headOf(pending!, "open"), ...(done ? { done: done.replace(/\r$/, "") } : {}) } };
  }
  if (o.act === "undo") {
    const { was: had, row } = first!.tapped!;
    if (first!.summary === siteSummary("pick") && !Object.keys(had).length) return { tell: `Dane took back "none of the choices" for ${id} on his site.${held} Its question is open again as it was: stop looking for others, it is his to answer.` };
    const said = `Dane took back his tap on ${id} on his site: it is as it was before.`, read = " Read it again before your next step on it.";
    if (!row) return { tell: said + held + read, ...(h && h.holder !== "cain" ? { note: said + read } : {}) };
    if (!open.length && !off) {
      const e = putBack(row.list === "open" ? pending : later, id, row);
      if (e !== null) return { [row.list === "open" ? "pending" : "later"]: e, tell: said + read };
    }
    return { tell: `${said} Its row had moved since, so it was left: put it right.` };
  }
  if (o.act === "later") return h ? holder(`Dane put ${id} off until ${o.day} on his site`, "You hold it: stop until then.") : {};
  // back: a thing of an item needs its row among the open ones.
  if (off) return { tell: `Dane brought ${id} back on his site. It's still among those put off: start it.` };
  if (ITEM_THING.test(id) && !open.length) return { tell: `Dane brought ${id} back on his site. Its row isn't open${inDone(pending, id) ? " (it's in Done)" : ""}: open it again.` };
  return {};
}
