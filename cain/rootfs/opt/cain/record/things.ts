// His open things (state/life.json, sent to his site by link/life.ts) kept in step with the record's own lists. No I/O.
//
// What always holds:
// - A missing file changes nothing, and nothing is owed for it. A file that can't be read stops no other change.
// - A thing that is missing, or says otherwise than its row, never stops a request: it is owed, and named.
// - No request makes the file one the site would not take whole: it is refused with the field and its place.
// - An item a request closes, or takes out of state/later.md, leaves no thing open.
// - Only the thing named changes: every other thing, and every field not named, stays as it was (`proof` too).
// - A mark (`shows`: what may be seen while his page is locked) stands only for the words it was set over (marks.ts), and
//   an op sets one only over words its writer read: a thing already there is left with none unless `over`, its words as
//   read, with the op's `set` laid over them, are its words now (for name, its title). The outcome names those with none.
// - A reason, a note or an owed line holds ids and this file's own field names: never a word of a list, nor a name sent.
// - Ids match in any case and stay as written, since the site knows a thing by a key made from its id.
//   An N id is given once: `last` keeps the highest given, when no thing shows it any more.
// - Only a thing that ended long ago is let go when the file is full, and it is named.
// - `over` with `set.steps` is the track as its writer read it, or none: if it is another by now (his tap ticked a step), nothing lands.
//   A track that is there is never written over with neither that nor a `base`.
// - An op with a `base` changes the thing as it was read, or fails its request: never done for one not changed.
import { createHash } from "node:crypto";
import { LATER_COLUMNS, markedPrivate, tables } from "../surface/export/lib.ts";
import { canonical } from "../surface/shared/canonical.ts";
import { unwritten } from "../surface/shared/act.ts";
import { cleanLife, LIFE_MORE_MAX, LIFE_V, THING_FIELDS, type Life } from "../surface/shared/life.ts";
import { momentOf } from "../surface/shared/calendar.ts";
import { dayAt } from "../surface/shared/sealed.ts";
import { sameWords, stamped, unstale } from "./marks.ts";

export const LIFE_PATH = "state/life.json";
export const NO_LIFE = `${LIFE_PATH} isn't in the record yet`;
const KEEP_ENDED_DAYS = 90;                         // an ended thing older than this goes first when the file is full
const MOVES = ["who", "when", "by", "back", "next", "end"];   // a change to one of these is a move, and dates it

type Fields = Record<string, unknown>;
type Thing = Fields & { id: string | number };
type List = Fields & { tz: string; things: Thing[] };
export type ThingOp = { op: "thing"; item: string; was?: string; base?: string; set: Fields; over?: Fields } | { op: "thing"; new: Fields };
// Where the items stand. sure: the open list could be read, so an id not in it really isn't open. later: null when
// state/later.md can't be read as one table.
export type Rows = { open: Set<string>; sure: boolean; private: Set<string>; later: Map<string, { area: string; line: number; private: boolean }> | null; areas: Map<string, string> };

const isObject = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
const idOf = (t: unknown) => (isObject(t) && (typeof t.id === "string" || Number.isSafeInteger(t.id)) ? String(t.id).trim().toUpperCase() : "");
const ID = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
// A thing as it stands, every field, its mark too: the `base` an op was read at. A mark that is off is worth none.
export const thingHash = (t: Fields): string => createHash("sha1").update(canonical(unstale(t))).digest("hex");
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const topN = (things: Thing[]) => Math.max(0, ...things.map((t) => Number(/^N(\d{1,9})$/.exec(idOf(t))?.[1] ?? 0)));
export const highestN = (list?: List) => (list ? Math.max(topN(list.things), isCount(list.last) ? list.last : 0) : 0);

// The rows of state/later.md, each under its id, or null when it isn't one table.
function rowsOf(text: string | null) {
  const found = text === null ? [] : tables(text).filter((t) => LATER_COLUMNS.every((c) => t.header.includes(c)));
  if (found.length !== 1) return null;
  return found[0].rows.map((r) => [r.cells.id.trim().toUpperCase(), { area: r.cells.area.trim().toLowerCase(), line: r.line - 1, private: markedPrivate(r.cells, r.raw) }] as const);
}
export function laterRows(text: string | null): Rows["later"] {
  const rows = rowsOf(text);
  return rows && new Map(rows);
}

// The rows there that owe a thing but whose Id is no id: by line, since the cell is somebody's words, and every one,
// since two may have the same.
export const noIdRows = (text: string | null): string =>
  (rowsOf(text) ?? []).filter(([id, r]) => !ID.test(id) && r.area !== "dock" && !r.private).slice(0, 20).map(([, r]) => r.line + 1).join(", ");

// What the site's own reading leaves out of these things and duties, first fault first; null when it takes them all.
// (cleanLife judges nothing when `made` is no moment of its kind: momentOf, not an ISO time with its parts of a second.)
function siteFault(tz: string, things: unknown[], duties: unknown[], at: Date): string | null {
  const life = { v: LIFE_V, made: momentOf(at.getTime()), tz, duties, more: 0, things: things.map((t, i) => (isObject(t) ? { ...t, k: String(i).padStart(22, "0") } : t)) };
  return cleanLife(life as Life).left[0] ?? null;
}

// The file, and what is wrong with it: no list when it can't be read at all.
export function readLife(text: string, at: Date): { list?: List; fault?: string } {
  let f: unknown;
  try { f = JSON.parse(text); } catch { return { fault: "not JSON" }; }
  if (!isObject(f)) return { fault: "not an object" };
  if (f.v !== undefined && f.v !== LIFE_V) return { fault: `v: not ${LIFE_V}` };
  if (typeof f.tz !== "string" || !dayAt(f.tz)) return { fault: "tz: not a time zone" };
  if (!Array.isArray(f.things)) return { fault: "things: not a list" };
  if (f.duties !== undefined && !Array.isArray(f.duties)) return { fault: "duties: not a list" };
  if (f.more !== undefined && !(Number.isSafeInteger(f.more) && Number(f.more) >= 0 && Number(f.more) <= LIFE_MORE_MAX)) return { fault: "more: not a count" };
  if (f.last !== undefined && !isCount(f.last)) return { fault: "last: not a count" };
  const seen = new Set<string>();
  let fault: string | null = null;
  for (const [i, t] of f.things.entries()) {
    const id = idOf(t);
    if (!ID.test(id)) fault ??= `things[${i}]: id: not one`;
    else if (seen.has(id)) fault ??= `things[${i}]: id: ${id} twice`;
    seen.add(id);
  }
  fault ??= siteFault(f.tz, f.things, (f.duties ?? []) as unknown[], at);
  return { list: { ...f, tz: f.tz, things: f.things }, ...(fault ? { fault } : {}) };
}

// The ids whose thing is missing or says otherwise than the record: an open item with none, or an ended one; one put off
// with none, or one shown as work of now; an open thing of an item that is neither. Dry dock, private rows, and items
// with no line yet (their area isn't known) owe none, but a thing they do have is held to the same.
export function thingsOff(list: List, rows: Rows): string[] {
  const things = new Map(list.things.filter((t) => idOf(t)).map((t) => [idOf(t), t])), off = new Set<string>();
  for (const id of rows.open) {
    const t = things.get(id), area = rows.areas.get(id);
    if (t ? t.end !== undefined : area !== undefined && area !== "dock" && !rows.private.has(id)) off.add(id);
  }
  for (const [id, r] of rows.later ?? []) {
    const t = things.get(id);
    if (rows.open.has(id) || !id) continue;
    if (t ? t.end !== undefined || !["parked", "later"].includes(String(t.when)) : r.area !== "dock" && !r.private) off.add(id);
  }
  if (rows.sure && rows.later) for (const [id, t] of things)
    if (t.end === undefined && !/^N\d+$/.test(id) && !rows.open.has(id) && !rows.later.has(id)) off.add(id);
  return [...off].filter((id) => ID.test(id));   // a cell that is no id is somebody's words
}

// The ids of Cain's open things that still hold the words a step he did left (surface/shared/act.ts).
// None he put off, until its day or its last day comes where he is, as his page has it.
export const stepsLeft = (list: List, at: Date): string[] => {
  const today = dayAt(list.tz)!(at.toISOString()), ahead = (d: unknown) => typeof d === "string" && d > today;
  const aside = (t: Thing) => (t.back ? ahead(t.back) : t.when === "parked") && (!t.by || !!t.guess || ahead(t.by));
  return list.things.filter((t) => t.end === undefined && t.who === "cain" && unwritten(t.next) && !aside(t)).map(idOf).filter((id) => ID.test(id));
};

// What is wrong with a thing op as sent, before the record is read.
export function thingOpProblem(o: Fields): string | null {
  const name = o.new === undefined ? `thing ${String(o.item)}` : "thing", set = o.new ?? o.set, over = o.over;
  if (o.new !== undefined && (o.item !== undefined || o.set !== undefined || o.was !== undefined || o.base !== undefined || over !== undefined)) return "thing: new goes with no item, set, was, base or over";
  if (o.new === undefined && o.item === undefined) return "thing: needs an item id, like P33, or new";
  if (!isObject(set) || !Object.keys(set).length) return `${name}: needs ${o.new === undefined ? "set" : "new"}, the fields of the thing`;
  if (o.was !== undefined && !(typeof o.was === "string" && ID.test(o.was.toUpperCase()) && o.was.toUpperCase() !== o.item)) return `${name}: was must be the id the thing had before`;
  if (o.base !== undefined && !(typeof o.base === "string" && /^[0-9a-f]{40}$/.test(o.base))) return `${name}: base must be the thing's hash as read`;
  if (over !== undefined && (!isObject(over) || (set.shows === undefined && set.steps === undefined))) return `${name}: over is the thing's words as read, and goes with shows or steps in set`;
  for (const [f, of] of [[set, "it"], [over ?? {}, "over"]] as [Fields, string][]) for (const [i, k] of Object.keys(f).entries())
    if (k === "k" || k === "slim" || (k !== "proof" && !THING_FIELDS.includes(k))) return `${name}: field ${i + 1} of ${of} isn't one a thing has`;
  return null;
}

// One thing with these fields set. null takes one out, and what only stands with it goes too.
function setFields(t: Thing, set: Fields, today: string): Thing {
  const out: Thing = { ...t, ...set };
  if (set.end === null) out.ended = null;
  else if (set.end !== undefined && set.ended === undefined && set.end !== t.end) out.ended = today;
  if (set.by === null && set.guess === undefined) out.guess = null;
  if (set.who !== undefined && set.who !== "wait" && set.whom === undefined) out.whom = null;
  for (const [k, v] of Object.entries(out)) if (v === null) delete out[k];
  if (set.moved === undefined && MOVES.some((k) => JSON.stringify(out[k]) !== JSON.stringify(t[k]))) out.moved = today;
  return set.shows === undefined ? unstale(out) : stamped(out);
}

// Why the mark an op sets can't stand, or null. One that is no mark is siteFault's to name.
function unread(next: Thing, set: Fields, over: Fields | undefined, today: string): string | null {
  if (set.shows !== "all" && set.shows !== "name") return null;
  if (!over) return "shows came without over, the words as read";
  const read = setFields({ ...over, id: next.id }, set, today);
  return (set.shows === "all" ? sameWords(next, read) : sameWords({ t: next.t }, { t: read.t })) ? null : "it has other words now than over says: read it again";
}

// The file as text again, in the layout it had.
export function layOut(list: List, was: string): string {
  const text = JSON.stringify(list, null, /^\s*\{\r?\n([ \t]+)"/.exec(was)?.[1] ?? "") + (/\n$/.test(was) ? "\n" : "");
  return /\r\n/.test(was) ? text.replace(/\n/g, "\r\n") : text;
}

export type Changed = { text?: string; made: string[]; ended: string[]; none: string[]; dropped: string[]; unmarked: string[] } | { rejected: string } | { conflict: string } | { full: true };
// The thing ops of a request, then an end for every thing whose item it closed. ended: the ids a thing op
// ended, that still stand so. dropped: those let go for room. highest: the highest N id before the request.
// unmarked: the ids they named whose thing has no mark now (with why, if one was sent), and any thing or duty whose mark was stale and is off.
// tap: the op is his, from his site (site.ts).
// none: those it would have ended with their row, but that never had a thing: nothing to do, and the rest lands.
export function changeThings(was: string, list: List, ops: ThingOp[], closed: (id: string) => boolean, rows: Rows, at: Date, max: number, highest = 0, tap = false): Changed {
  const today = dayAt(list.tz)!(at.toISOString()), made: string[] = [], none: string[] = [], dropped: string[] = [], named = new Set<string>(), lacks = new Map<string, string | null>();
  let changed = false, ended: string[] = [], last = Math.max(highest, highestN(list));
  const live = <T>(o: T, name: string): T => { const u = unstale(o); if (u !== o) { changed = true; named.add(name); } return u; };
  let things = list.things.map((t) => live(t, idOf(t)));
  const duties = Array.isArray(list.duties) ? list.duties.map((d, i) => live(d, `duty:${i}`)) : undefined;
  const find = (id: string) => things.findIndex((t) => idOf(t) === id);
  for (const o of ops) {
    let id: string, i: number, before: Thing;
    if ("new" in o) {
      id = `N${++last}`;
      i = -1; before = { id };
      made.push(id);
    } else {
      id = o.item; i = find(id);
      if (i < 0 && o.base === undefined && o.was === undefined && typeof o.set.end === "string" && Object.keys(o.set).every((k) => k === "end" || k === "proof") && closed(id)) { none.push(id); continue; }
      if ([id, o.was?.toUpperCase()].some((x) => x && things.filter((t) => idOf(t) === x).length > 1)) return { rejected: `thing ${id}: the list has it twice` };
      if (o.was !== undefined) {
        const from = find(o.was.toUpperCase());
        if (from < 0) return { rejected: `thing ${id}: ${o.was.toUpperCase()} has no thing` };
        if (i >= 0) return { rejected: `thing ${id}: it has a thing already, so ${o.was.toUpperCase()}'s can't become it` };
        i = from;
      }
      // After the move, so with `was` it is the thing as read under the id it had.
      if (o.base !== undefined && (i < 0 || thingHash(things[i]) !== o.base)) return { conflict: `thing ${id}: ${i < 0 ? "it isn't in the list" : "it changed since it was read"}` };
      if ((i < 0 || o.was !== undefined) && !rows.open.has(id) && !rows.later?.has(id)) return { rejected: `thing ${id}: it is neither an open item nor one put off (for a thing with no item, use new)` };
      const track = i >= 0 && o.set.steps !== undefined && o.base === undefined ? things[i].steps ?? null : undefined;
      if (track && o.over === undefined) return { rejected: `thing ${id}: it has steps, and these came without over, the steps as read` };
      if (track !== undefined && o.over !== undefined && canonical(o.over.steps ?? null) !== canonical(track)) return { conflict: `thing ${id}: its steps changed since they were read` };
      before = i < 0 ? { id } : { ...things[i], ...(o.was !== undefined ? { id } : {}) };
    }
    const set = "new" in o ? o.new : o.set;
    let next = setFields(before, set, today);
    const lack = unread(next, set, ("new" in o ? null : o.over) ?? (i < 0 ? {} : undefined), today);   // no thing there: every word is the op's
    if (lack) next = stamped({ ...next, shows: undefined });
    if (set.shows !== undefined) lacks.set(id, lack);
    // A track that was off before his tap is left as it was: his site showed the thing without it, and only Cain can mend it.
    const kept = tap && JSON.stringify(next.steps) === JSON.stringify(before.steps);
    const why = siteFault(list.tz, [kept ? { ...next, steps: undefined } : next], [], at);
    if (why) return { rejected: `thing ${id}: ${why.replace(/^things\[0\]: /, "")}` };
    named.add(id);
    if (next.end !== undefined && before.end === undefined) ended.push(id);
    if (i >= 0 && JSON.stringify(next) === JSON.stringify(things[i])) continue;
    things.splice(i < 0 ? things.length : i, i < 0 ? 0 : 1, next);
    changed = true;
  }
  things = things.map((t) => (t && idOf(t) && t.end === undefined && closed(idOf(t)) ? (changed = true, setFields(t, { end: "done" }, today)) : t));
  ended = ended.filter((id) => things[find(id)]?.end !== undefined);
  const unmarked = [...named].filter((id) => things[find(id)]?.shows === undefined && (id.startsWith("duty:") || find(id) >= 0)).map((id) => (lacks.get(id) ? `${id} (${lacks.get(id)})` : id));
  const kept = isCount(list.last) ? list.last : 0, count = () => (last > Math.max(kept, topN(things)) ? { last } : {});
  if (!changed && !("last" in count())) return { made, ended, none, dropped, unmarked };
  // A full file lets its oldest ended things go; the record's history has them.
  const oldest = things.filter((t) => typeof t?.end === "string" && typeof t.ended === "string" && Date.parse(today) - Date.parse(t.ended) > KEEP_ENDED_DAYS * 86_400_000)
    .sort((a, b) => (String(a.ended) < String(b.ended) ? -1 : 1));
  for (;;) {
    const text = layOut({ ...list, things, ...(duties ? { duties } : {}), ...count() }, was);
    if (Buffer.byteLength(text) <= max) return { text, made, ended, none, dropped, unmarked };
    const drop = oldest.shift();
    if (!drop) return { full: true };
    dropped.push(ID.test(idOf(drop)) ? idOf(drop) : "one with no id");
    things = things.filter((t) => t !== drop);
  }
}
