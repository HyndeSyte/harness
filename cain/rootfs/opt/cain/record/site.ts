// A tap on his own list (surface/shared/act.ts), as the link files it once checked: the sender `site`, with one thing op
// read at a base. Pure: the keeper (core.ts plan) reads and writes.
//
// What must always be true:
//   - Only the folder root alone can write speaks for `site` (main.ts taps). It says which thing, as read when, and what he
//     tapped; what becomes of it is worked out here, by his page's own rules (act.ts), today being the keeper's.
//   - It changes that one thing and that item's own row. Done and Let go close the row as it stands, even if it
//     changed after he tapped: it is kept whole, and whoever changed it last is told. One that is held, or has a
//     commitment still out, stays, and whoever has it is told.
//   - Taking a tap back names its request, and restores what that tap changed and no more, while the thing is as it left
//     it but for its mark. Only the very Done row it wrote goes, and a row goes back only under the columns it had. No
//     undo is itself taken back.
//   - What a thing was (Tapped) stays in the record's log: never in an outcome file or a process's log.
//   - Cain is told the item and the tap, never the thing's words; and of words of his part (`mine`) that no field still
//     says, where the record has them.
import { dirname, join } from "node:path";
import { momentOf } from "../surface/shared/calendar.ts";
import { ACT_WHY, ACT_WITH, ACTS, type Act, actSet, STEP_NEXT } from "../surface/shared/act.ts";
import { canonical } from "../surface/shared/canonical.ts";
import { cleanLife, LIFE_V, type Life } from "../surface/shared/life.ts";
import { dayAt } from "../surface/shared/sealed.ts";
import { closeRow, headOf, inDone, openAnyCase, putBack, shortDate, type Commitments, type Holds, type Outcome } from "./core.ts";
import { sameWords, SHOWS_OF, stamped, unstale } from "./marks.ts";
import { laterRows, type readLife, thingHash, type ThingOp } from "./things.ts";

export const SITE = "site";
export const SITE_ID = /^site-/i; // its request ids
// Where the link files them: root's alone (0700; c1/lock.sh opens to him only what it names). He can write in his own queue.
export const siteDir = (queue: string) => join(dirname(queue), "record-site");
// The keeper takes one by this rename, before it reads it; the link takes one back by removing its first name (link/act.ts):
// only one of the two can happen.
export const takenName = (file: string) => file.replace(/(\.taken)?\.json$/, ".taken.json");
export const TAP_EVIDENCE = "his tap on his site, ";
const ITEM_THING = /^P\d+$/;   // no other has an open row

type Fields = Record<string, unknown>;
const unmarked = (t: Fields) => thingHash(stamped({ ...t, shows: undefined }));   // but for its mark
type List = NonNullable<ReturnType<typeof readLife>["list"]>;
// The row a tap moved: its line, the line over its columns, and the Done row that tap wrote.
export type RowWas = { list: "open" | "later"; line: string; head: string; done?: string };
// For taking a tap back: the thing's hash as the tap left it (unmarked), the fields it changed as they were (null: not there), its row.
export type Tapped = { now: string; was: Fields; row?: RowWas };
export type SiteOp = Pick<Act, "act" | "at" | "day" | "pick"> & { op: "thing"; item: string; base: string; undoes?: string };   // undoes: that tap's request

export const siteSummary = (act: string) => `A tap on his site: ${act}`;

export const NOT_SENT = "that isn't a tap as his site sends one";
const SENT = ["id", "from", "kind", "summary", "ops"], ASKED = ["op", "item", "base", "act", "at"];
export function siteProblem(j: any): string | null {
  const o = j.ops?.[0], act = ACTS.find((a) => a === o?.act), more = act && ACT_WITH[act];
  if (j.kind !== "change" || !Array.isArray(j.ops) || j.ops.length !== 1 || o?.op !== "thing") return "site may send one thing op and nothing else";
  return act && j.summary === siteSummary(act)   // the summary is logged
    && Object.keys(j).every((k) => SENT.includes(k)) && Object.keys(o).every((k) => ASKED.includes(k) || k === more?.[0])
    && typeof o.base === "string" && /^[0-9a-f]{40}$/.test(o.base)
    && typeof o.at === "string" && new Date(Date.parse(o.at) || 0).toISOString() === o.at
    && (!more || (act === "undo" ? typeof o.undoes === "string" && SITE_ID.test(o.undoes) : more[1](o[more[0]]))) ? null : NOT_SENT;
}

export const thingOf = (list: List, id: string) => list.things.find((t) => String(t?.id).trim().toUpperCase() === id);
// One thing as his site has it: what he saw (link/act.ts), and what his tap is judged on. None: no device would take it.
export const asShown = (t: Fields, tz: string, at: Date, k = "0".repeat(22)) =>
  cleanLife({ v: LIFE_V, made: momentOf(at.getTime()), tz, things: [{ ...unstale(t), k }], duties: [], more: 0 } as unknown as Life).list.things.at(0);

// A tap's thing op, and the thing before it. tapped: of the one taken back.
export function siteChange(o: SiteOp, list: List, tapped: Tapped | undefined, at: Date): { op: ThingOp & { set: Fields }; was: Fields } | { conflict: string } | { rejected: string } {
  const t = thingOf(list, o.item), id = o.item;
  if (!t || (o.act !== "undo" && thingHash(t) !== o.base)) return { conflict: `thing ${id}: ${t ? "it changed since it was read" : "it isn't in the list"}` };
  const was: Fields = unstale(t), op = (set: Fields) => ({ op: { op: "thing" as const, item: id, base: thingHash(t), set, over: was }, was });
  if (o.act === "undo") {
    if (!tapped?.was) return { rejected: `thing ${id}: nothing is kept to put it back to` };
    if (tapped.now !== unmarked(t)) return { conflict: `thing ${id}: it changed since that tap` };
    // Every field is named, so none is filled in or dated anew (things.ts setFields).
    const { id: _, [SHOWS_OF]: __, ...now } = was;
    return op({ ...now, ...tapped.was });
  }
  const shown = asShown(t, list.tz, at), r = shown && actSet(shown, o, dayAt(list.tz)!(at.toISOString()));
  return !r ? { rejected: `thing ${id}: his site can't show it as it is` } : "no" in r ? { rejected: `thing ${id}: ${ACT_WHY[r.no]}` } : op(r.set);
}

export function tappedOf(was: Fields, now: Fields, row?: RowWas): Tapped {
  const other = (f: string) => (f === "shows" ? !sameWords(was, now) : f !== SHOWS_OF && canonical(was[f] ?? null) !== canonical(now[f] ?? null));
  const fields = Object.keys({ shows: 0, ...was, ...now }).filter(other);
  return { now: unmarked(now), was: Object.fromEntries(fields.map((f) => [f, was[f] ?? null])), ...(row ? { row } : {}) };
}

const when = (iso: string, tz: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz })
  .format(new Date(iso)).replace(/\u202f/g, " ");

// For whoever changed the row after he tapped.
export const closedOver = (o: SiteOp, req: string, by: string): SiteRows => {
  const tell = `His tap on his site (${o.act}) closed the row of ${o.item}, which ${by} had changed since. The row is in that tap's commit (git log -1 -p --grep="request ${req},"): what is still to do there needs a row of its own.`;
  return by === "cain" ? { tell } : { note: tell, tell: `${tell} They have a note.` };
};

const START = "It's still among those put off: start it.";
export type SiteRows = {
  pending?: string; later?: string; row?: RowWas;   // the lists with the row moved
  note?: string; tell?: string;                     // for its holder; for Cain
};

// The row that goes with a tap. set, was: of siteChange. req: its request. first: the tap it takes back. store null: unreadable.
export function siteRows(o: SiteOp, set: Fields, req: string, first: Outcome | undefined, pending: string | null, later: string | null, holds: Holds, store: Commitments | null, now: Date, tz: string, was: Fields): SiteRows {
  const id = o.item, h = holds[id], held = h ? ` ${id} is held by ${h.holder}.` : "";
  const holder = (said: string, now: string, left = "") => h?.holder === "cain" ? { tell: `${said}. ${now}` } : { note: `${said}. ${now}`, tell: `${said}.${held} ${left}They have a note.` };
  const open = openAnyCase(pending, id), off = laterRows(later)?.get(id), shut = `Its row isn't open${inDone(pending, id) ? " (it's in Done)" : ""}: open it again.`;
  if (o.act === "take") return { tell: `Dane gave you ${id} with a tap on his site.${held} Read it in state/life.json and start on it.` };
  const at = `the record's commit of this tap shows it (git log -1 -p --grep="request ${req}," -- state/life.json)`;
  // A step keeps the words it was shown by (next): his part is gone only where it said something else.
  const words = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const part = was.mine !== undefined && (o.act === "pick" || words(was.mine) !== words(was.next)) ? ` His own part (mine) was there too and was cleared; ${at}.` : "";
  if (o.act === "pick" && o.pick === "none") return { tell: `Dane wants none of the choices for ${id} on his site.${held} Its question stays open: find him others, or ask him what is missing.` };
  if (o.act === "pick") return { tell: `Dane chose an answer for ${id} on his site.${held} Its next step in state/life.json is his choice: start on it.${part}` };
  if (o.act === "step") {
    const said = `Dane did the step of ${id} with a tap on his site`;
    const did = set.next !== STEP_NEXT ? "What he did is in its next step in state/life.json"
      : `What he did didn't fit in its next step in state/life.json; ${at}`;
    const todo = `${did}: write the next step and whose it is there${open.length || off ? ", and bring its row along (its step and Who are still the old ones)" : ""}, or end it if that was the last one.${part}`;
    return h ? holder(said, todo, "What comes next is theirs to write. ") : { tell: `${said}. ${todo}` };
  }
  if (o.act === "done" || o.act === "gone") {
    // One put off: core.ts takes its line out.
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
    const { was: had, row } = first!.tapped!, late = row?.list === "later";
    if (first!.summary === siteSummary("pick") && !Object.keys(had).length) return { tell: `Dane took back "none of the choices" for ${id} on his site.${held} Its question is open again as it was: stop looking for others, it is his to answer.` };
    const put = row && !open.length && !off ? putBack(row.list === "open" ? pending : later, id, row) : null;
    const fix = put !== null ? "" : set.end ? (open.length ? "Its row is open: close it." : off ? "It's still among those put off: take it out." : "")
      : off ? (set.when === "later" ? "" : START) : open.length || !(row || ITEM_THING.test(id)) ? "" : late ? "Its row isn't among those put off: put it back." : shut;
    const said = `Dane took back his tap on ${id} on his site${fix ? "" : row && put === null ? ", but its row had moved since, so it was left" : ": it is as it was before"}`, now = fix || "Read it again before your next step on it.";
    return { ...(put === null ? {} : { [late ? "later" : "pending"]: put }), ...(h ? holder(said, now) : { tell: `${said}. ${now}` }) };
  }
  if (o.act === "later") return h ? holder(`Dane put ${id} off until ${o.day} on his site`, "You hold it: stop until then.") : {};
  if (off) return { tell: `Dane brought ${id} back on his site. ${START}` };
  if (ITEM_THING.test(id) && !open.length) return { tell: `Dane brought ${id} back on his site. ${shut}` };
  return {};
}
