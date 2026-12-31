// A mark (`shows` in surface/shared/life.ts: what may be seen while his page is locked) and the words it was set over.
//
// What always holds:
// - A mark is worth something only beside `shows_of`, a short hash of the mark and of every word of its thing or duty as
//   they were when it was set. Missing or different: the mark is off.
// - Every field counts as words unless it is known to hold none, so one added later takes marks off by itself.
// - `shows_of` stays home, as `proof` does.
import { createHash } from "node:crypto";
import { NO_WORDS } from "../surface/shared/life.ts";

export const SHOWS_OF = "shows_of";
const ASIDE = new Set([...NO_WORDS, "sure", "id", "proof", SHOWS_OF]);

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
// The same words in another order of fields are the same words.
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]) : v);
export const wordsOf = (o: Fields): Fields => Object.fromEntries(Object.entries(o).filter(([k]) => !ASIDE.has(k)));
export const sameWords = (a: Fields, b: Fields) => JSON.stringify(sorted(wordsOf(a))) === JSON.stringify(sorted(wordsOf(b)));
const hashOf = (o: Fields) => createHash("sha256").update(JSON.stringify(["heycain-shows v1", o.shows, sorted(wordsOf(o))])).digest("base64url").slice(0, 16);

const bare = <T extends Fields>(o: T): T => { const { shows: _, [SHOWS_OF]: __, ...rest } = o; return rest as T; };
// The thing with its mark set over the words it has now; with no mark, with neither field.
export const stamped = <T extends Fields>(o: T): T => (o.shows === undefined ? bare(o) : { ...o, [SHOWS_OF]: hashOf(o) });
// The same thing, or one without a mark that isn't over its words. What is no thing is left alone.
export function unstale<T>(o: T): T {
  if (!isObject(o) || (o.shows === undefined && o[SHOWS_OF] === undefined) || (o.shows !== undefined && o[SHOWS_OF] === hashOf(o))) return o;
  return bare(o) as T;
}
// A list of things or duties with every stale mark off, and where each stood.
export function unstaleAll<T>(list: T[], name: "things" | "duties"): { list: T[]; left: string[] } {
  const out = list.map(unstale);
  return { list: out, left: out.flatMap((o, i) => (o === list[i] ? [] : [`${name === "duties" ? `duty:${i}` : `things[${i}]`}: shows: not set over the words it has now`])) };
}
