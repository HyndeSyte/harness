// The overdue promises on Home: the record's own count (Cain's record/core.ts `overdue`: promises past their
// date and not kept, on open and closed items alike), oldest first. An optional signed field of a version 7
// snapshot: the app reads a snapshot with it and one without it. No exporter sends it yet; the one that does
// sends null when the count can't be worked out or is stale, never a zero.
//
// A promise carries only what the site shows: the record code of the snapshot's own item it is on (null when
// that item isn't in the snapshot) and how many days past its date it was at made_at. Its words are not sent.
import { isCount, isPlainObject } from "./canonical";

export interface Overdue {
  count: number;
  list: { item: string | null; days: number }[];
}

const only = (o: Record<string, unknown>, fields: readonly string[]) => {
  const keys = Object.keys(o);
  return keys.length === fields.length && keys.every((k) => fields.includes(k));
};

// Its problem, or null: null, or exactly {count, list} with one entry for each promise counted, each exactly
// {item, days}. A count that disagrees with its list is no count.
export function overdueProblem(v: unknown): string | null {
  if (v === null) return null;
  if (!isPlainObject(v) || !only(v, ["count", "list"])) return "not null or exactly a count and its list";
  if (!isCount(v.count) || !Array.isArray(v.list) || v.list.length !== v.count) return "count: not the length of its list";
  for (const e of v.list) {
    if (!isPlainObject(e) || !only(e, ["item", "days"])) return "list: not exactly an item and its days";
    if (e.item !== null && (typeof e.item !== "string" || !e.item)) return "list: not null or an item's code";
    if (!isCount(e.days) || e.days < 1) return "list: not a day or more";
  }
  return null;
}
