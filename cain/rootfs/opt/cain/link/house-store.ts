// What his home said, kept at home: for each reading, one value a quarter hour for 8 days and a low, high and mean a day
// for 400 days, in the App's own data (root's alone). surface/shared/house.ts has the shape his devices get.
//
// What always holds:
// - A gap is null. Nothing fills one, and a silent reading has no value now.
// - It is bounded: 768 quarter hours, 400 days, and at most SERIES_MAX readings, those off the list the first to go.
// - A file that can't be used is set aside with a line in the log, and a new one started. No reading or key is logged.
import { existsSync, renameSync } from "node:fs";
import { type DaySpan, DAYS_SENT, fitsKind, type House, HOUSE_V, type HouseKind, type HouseList, type HouseRead, isHouseKey, isHouseKind, isUnitState, QUARTER_MS, QUARTERS_SENT, READS_MAX, tenth } from "../surface/shared/house";
import { momentOf } from "../surface/shared/calendar";
import { dayAt, dayNumber } from "../surface/shared/sealed";
import type { Post } from "./house-in";
import { writeSecret } from "./site";

export const QUARTERS_KEPT = 8 * 96;
export const DAYS_KEPT = 400;
export const SERIES_MAX = 2 * READS_MAX;
export const HOUSE_STORE_MAX = 8 * 1024 * 1024;
export const SAVE_MS = QUARTER_MS;                 // a crash loses at most this much
const OFF_LIST_MS = 8 * 86_400_000;                // a reading taken off the list by mistake is whole again within this

type Day = [low: number, high: number, mean: number, n: number];
interface Series {
  kind: HouseKind;
  at: number;                                      // its last real word
  now: { val: number | null; state?: HouseRead["state"] } | null;   // null: silent
  q0: number; q: (number | null)[];                // quarter hours since 1970
  d0: number; d: (Day | null)[];                   // days since 1970, by his clock
}
interface Kept { v: 1; heard: number | null; reads: Record<string, Series> }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
function isSeries(s: unknown): s is Series {
  if (!isObject(s) || !isHouseKind(s.kind) || !isWhole(s.at) || !isWhole(s.q0) || !isWhole(s.d0) || !Array.isArray(s.q) || !Array.isArray(s.d)) return false;
  const kind = s.kind, n = s.now;
  return s.q.length <= QUARTERS_KEPT && s.d.length <= DAYS_KEPT && s.q.every((v) => v === null || fitsKind(kind, v))
    && s.d.every((d) => d === null || (Array.isArray(d) && d.length === 4 && d.slice(0, 3).every((v) => fitsKind(kind, v)) && isWhole(d[3]) && d[3] > 0))
    && (n === null || (isObject(n) && (n.val === null ? kind === "unit" : fitsKind(kind, n.val)) && (n.state === undefined || (kind === "unit" && isUnitState(n.state)))));
}
const isKept = (k: unknown): k is Kept => isObject(k) && k.v === 1 && (k.heard === null || isWhole(k.heard)) && isObject(k.reads)
  && Object.keys(k.reads).length <= SERIES_MAX && Object.entries(k.reads).every(([name, s]) => isHouseKey(name) && isSeries(s));

// The value put at place i of a row that starts at `from`, the skipped places null, the oldest past `max` gone. Before the
// start the clock was wrong then or is now, and the row starts over.
function put<T>(row: (T | null)[], from: number, i: number, v: T, max: number): { from: number; row: (T | null)[] } {
  if (i < from || i - from >= row.length + max) return { from: i, row: [v] };
  const r = [...row];
  while (r.length <= i - from) r.push(null);
  r[i - from] = v;
  const gone = Math.max(0, r.length - max);
  return { from: from + gone, row: r.slice(gone) };
}
const span = <T, U>(row: (T | null)[], from: number, a: number, b: number, to: (v: T) => U): (U | null)[] =>
  Array.from({ length: b - a + 1 }, (_, i) => { const v = row[a + i - from]; return v === undefined || v === null ? null : to(v); });

export class HouseStore {
  private kept: Kept = { v: 1, heard: null, reads: {} };
  private saved = -Infinity;
  private stuck = false;
  constructor(private path: string, read: (path: string, max: number) => Buffer | string, private log: (line: string) => void) {
    if (!existsSync(path)) return;
    try {
      const b = read(path, HOUSE_STORE_MAX), k: unknown = typeof b === "string" ? null : JSON.parse(b.toString("utf8"));
      if (isKept(k)) { this.kept = k; return; }
    } catch { /* not whole: below */ }
    try { renameSync(path, `${path}.bad`); this.log("the history of his home couldn't be used. It is set aside, and a new one starts"); }
    catch { this.log("the history of his home couldn't be used or set aside. A new one starts in its place"); }
  }
  // When Home Assistant last sent anything. After a clock set back, never later than now.
  heard(now: number): number | null { return this.kept.heard === null ? null : Math.min(this.kept.heard, now); }

  // One post. Only what is on the list, with the kind the list has, is kept; the number of the rest comes back.
  take(post: Post, list: HouseList, now: number): number {
    this.kept.heard = now;
    const { reads } = this.kept, day = dayAt(list.tz), listed = new Set<string>();
    let kept = 0;
    for (const { k, kind } of list.read) {
      listed.add(k);
      const h = post.read.get(k);
      const old = Object.hasOwn(reads, k) && reads[k].kind === kind ? reads[k] : null;
      if (h?.kind === kind) kept++;
      if (h?.kind !== kind || !h.said) { if (old) old.now = null; continue; }
      const s: Series = old ?? { kind, at: now, now: null, q0: 0, q: [], d0: 0, d: [] };
      s.at = now;
      s.now = { val: h.val, ...(h.state ? { state: h.state } : {}) };
      reads[k] = s;
      const v = h.val;
      if (v === null || !day) continue;
      const i = Math.floor(now / QUARTER_MS), q = put(s.q, s.q0, i, v, QUARTERS_KEPT);
      [s.q0, s.q] = [q.from, q.row];
      const n = dayNumber(day(momentOf(now))), was = s.d[n - s.d0];
      const d = put<Day>(s.d, s.d0, n, was ? [Math.min(was[0], v), Math.max(was[1], v), Math.round((was[2] + (v - was[2]) / (was[3] + 1)) * 1e4) / 1e4, was[3] + 1] : [v, v, v, 1], DAYS_KEPT);
      [s.d0, s.d] = [d.from, d.row];
    }
    const off = Object.keys(reads).filter((k) => !listed.has(k)).sort((a, b) => reads[a].at - reads[b].at);
    let over = Object.keys(reads).length - SERIES_MAX;
    for (const k of off) if (over-- > 0 || now - reads[k].at > OFF_LIST_MS) delete reads[k];
    if (Math.abs(now - this.saved) >= SAVE_MS) this.save(now);
    return post.read.size - kept;
  }
  private save(now: number): void {
    try { writeSecret(this.path, JSON.stringify(this.kept)); this.saved = now; this.stuck = false; }
    catch { if (!this.stuck) { this.stuck = true; this.log("the history of his home can't be saved. It is kept in memory and tried again"); } }
  }

  // The house as his devices get it: each reading on the list, in its order. `quiet`: nothing at all has come for a while,
  // so none is as now. Histories start where the first of them does.
  house(list: HouseList, now: number, made: string, quiet: boolean): House {
    const of = (k: string, kind: HouseKind) => (Object.hasOwn(this.kept.reads, k) && this.kept.reads[k].kind === kind ? this.kept.reads[k] : null);
    const all = list.read.map((i) => of(i.k, i.kind)), q1 = Math.floor(now / QUARTER_MS), heard = this.heard(now);
    const day = dayAt(list.tz), d1 = dayNumber(day ? day(momentOf(now)) : momentOf(now).slice(0, 10));
    const first = (last: number, sent: number, from: (s: Series) => number | null) => Math.min(last, Math.max(last - sent + 1, Math.min(last, ...all.flatMap((s) => (s ? from(s) ?? [] : [])))));
    const qa = first(q1, QUARTERS_SENT, (s) => (s.q.length ? s.q0 : null)), da = first(d1, DAYS_SENT, (s) => (s.d.length ? s.d0 : null));
    const reads = list.read.map((item, i): HouseRead => {
      const s = all[i], is = quiet ? null : (s?.now ?? null), { k, name, room, kind, low, high } = item;
      return {
        k, name, ...(room ? { room } : {}), kind, ...(low === undefined ? {} : { low }), ...(high === undefined ? {} : { high }),
        val: is?.val ?? null, ...(is?.state ? { state: is.state } : {}), at: s ? momentOf(Math.min(s.at, now)) : null, ...(is ? {} : { silent: true }),
        qs: span(s?.q ?? [], s?.q0 ?? 0, qa, q1, (v: number) => v),
        days: span(s?.d ?? [], s?.d0 ?? 0, da, d1, ([low, high, mean]: Day): DaySpan => [low, high, Math.min(high, Math.max(low, tenth(mean)))]),
      };
    });
    return { v: HOUSE_V, made, tz: list.tz, ...(list.deg ? { deg: list.deg } : {}), heard: heard === null ? null : momentOf(heard), q0: momentOf(qa * QUARTER_MS), d0: new Date(da * 86_400_000).toISOString().slice(0, 10), reads };
  }
}
