// What his home said, kept at home: for each reading, one value a quarter hour for 8 days and a low, high and mean a day
// for 400 days, in the App's own data (root's alone). surface/shared/house.ts has the shape his devices get.
//
// What always holds:
// - A gap is null. Nothing fills one, and a silent reading has no value now.
// - It is bounded: 768 quarter hours, 400 days, and at most SERIES_MAX readings, those off the list the first to go.
// - A damaged history loses only what is damaged: each reading's is judged alone, and the file as it was is set aside.
// - Setting aside is a second name for the same file, and a save replaces the first name whole: at no moment is the
//   history under neither. The newest set aside is never the one that goes.
// - A clock that moved, back by more than the way in lets pass (POST_SKEW_MS) or far on, is said once, a copy first.
// - Nothing is saved over a file that couldn't be read, or couldn't be set aside. Both are tried again at each post.
// - A device whose last word is too old for its kind is silent, and adds nothing: no quarter hour, no day.
// - The house is heard from only by a listed reading that isn't silent: a post where every one is adds nothing to that.
// - No reading or key is logged.
import { linkSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { type DaySpan, DAYS_SENT, fitsKind, type House, HOUSE_V, type HouseKind, type HouseList, type HouseRead, isHouseKey, isHouseKind, isStale, isUnitState, QUARTER_MS, QUARTERS_SENT, READS_MAX, tenth } from "../surface/shared/house";
import { momentOf } from "../surface/shared/calendar";
import { dayAt, dayNumber } from "../surface/shared/sealed";
import { isGone, type Post, POST_SKEW_MS } from "./house-in";
import { writeSecret } from "./site";

export const QUARTERS_KEPT = 8 * 96;
export const DAYS_KEPT = 400;
export const SERIES_MAX = 2 * READS_MAX;
export const HOUSE_STORE_MAX = 8 * 1024 * 1024;
export const SAVE_MS = QUARTER_MS;                 // a crash loses at most this much; a stop too, unless flush() is called at it
export const ASIDE_MAX = 5;                        // files set aside: the first and the newest four
const JUMP_ON_MS = QUARTERS_KEPT * QUARTER_MS;     // a clock set on past the quarter hours kept
const OFF_LIST_MS = 8 * 86_400_000;                // a reading taken off the list by mistake is whole again within this

type Day = [low: number, high: number, mean: number, n: number];
interface Series {
  kind: HouseKind;
  at: number;                                      // its device's last real word
  now: { val: number | null; state?: HouseRead["state"] } | null;   // null: silent
  q0: number; q: (number | null)[];                // quarter hours since 1970
  d0: number; d: (Day | null)[];                   // days since 1970, by his clock
}
interface Kept { v: 1; heard: number | null; taken: number | null; reads: Record<string, Series> }   // heard: the last post with something on the list; taken: the last of any

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
function isSeries(s: unknown): s is Series {
  if (!isObject(s) || !isHouseKind(s.kind) || !isWhole(s.at) || !isWhole(s.q0) || !isWhole(s.d0) || !Array.isArray(s.q) || !Array.isArray(s.d)) return false;
  const kind = s.kind, n = s.now;
  return s.q.length <= QUARTERS_KEPT && s.d.length <= DAYS_KEPT && s.q.every((v) => v === null || fitsKind(kind, v))
    && s.d.every((d) => d === null || (Array.isArray(d) && d.length === 4 && d.slice(0, 3).every((v) => fitsKind(kind, v)) && isWhole(d[3]) && d[3] > 0 && d[0] <= d[2] && d[2] <= d[1]))
    && (n === null || (isObject(n) && (n.val === null ? kind === "unit" : fitsKind(kind, n.val)) && (n.state === undefined || (kind === "unit" && isUnitState(n.state)))));
}
const isEntry = (e: [string, unknown]): e is [string, Series] => isHouseKey(e[0]) && isSeries(e[1]);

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
  private kept: Kept = { v: 1, heard: null, taken: null, reads: {} };
  private saved = -Infinity;
  private stuck = false;
  private unread = false;                          // the file is there and couldn't be read
  private aside = false;                           // the file is to be set aside before the next save
  private fresh = false;                           // something came since the last save
  constructor(private path: string, private read: (path: string, max: number) => Buffer | string, private log: (line: string) => void) { this.load(); }
  // What came while it couldn't be read stays a gap, and the log says so.
  private load(): void {
    const was = this.unread;
    let b: Buffer | string, k: unknown = null;
    try {
      if (isGone(this.path)) {
        this.unread = false;
        if (this.asides().length) this.log("the history of his home is gone, though copies of it were set aside before. A new one starts");
        return;
      }
      b = this.read(this.path, HOUSE_STORE_MAX);
    } catch { b = "not read"; }
    this.unread = typeof b === "string" && b !== "too large";
    if (this.unread) { if (!was) this.log("the history of his home can't be read just now. Nothing is saved over it, readings meanwhile are not kept, and it is tried again"); return; }
    try { k = typeof b === "string" ? null : JSON.parse(b.toString("utf8")); } catch { /* not whole: below */ }
    const all = isObject(k) && k.v === 1 && isObject(k.reads) ? Object.entries(k.reads) : null, good = (all ?? []).filter(isEntry).slice(0, SERIES_MAX);
    const whole = isObject(k) && [k.heard, k.taken].every((t) => t === null || isWhole(t));
    const heard = isObject(k) && isWhole(k.heard) ? k.heard : good.length ? Math.max(...good.map(([, s]) => s.at)) : null;
    this.kept = { v: 1, heard, taken: isObject(k) && isWhole(k.taken) ? k.taken : heard, reads: Object.fromEntries(good) };
    if (all && whole && good.length === all.length) return;
    this.aside = this.fresh = true;
    this.log(all ? `part of the history of his home couldn't be used (${all.length - good.length} of ${all.length} readings). The rest is kept, and the file as it was is set aside` : "the history of his home couldn't be used. It is set aside, and a new one starts");
  }
  // When Home Assistant last sent anything on the list. A time still to come is an old clock's, and is now until the next
  // post puts it right. It changes nothing here: only take() may, or a look would hide that the clock was set back.
  heard(now: number): number | null { return this.kept.heard === null ? null : Math.min(this.kept.heard, now); }
  // The last post's time, whatever was in it: what the way in starts from (HouseInDeps.since).
  taken(): number | null { return this.kept.taken; }

  // One post. Only what is on the list, with the kind the list has, is kept. `kept`: how many of those said something now;
  // a post with none isn't the house heard from. `off`: how many aren't on the list.
  take(post: Post, list: HouseList, clock: number): { kept: number; off: number } {
    if (this.unread) this.load();
    const now = Math.min(post.at, clock), was = this.kept.taken, day = dayAt(list.tz), today = day ? dayNumber(day(momentOf(now))) : null;
    if (was !== null && (now < was - POST_SKEW_MS || now > was + JUMP_ON_MS)) {
      this.save(now);
      this.aside = true; this.saved = -Infinity;
      this.log("the time moved a long way since his home's last readings, so a copy of their history is set aside first");
    }
    const { reads } = this.kept, listed = new Set<string>(), slot = Math.floor(now / QUARTER_MS);
    // A clock set back: what it wrote ahead of now isn't so. After a step too small for a copy that is the last minutes alone.
    if (was !== null && now < was) for (const s of Object.values(reads)) {
      s.at = Math.min(s.at, now);
      s.q = s.q.slice(0, Math.max(0, slot - s.q0 + 1));
      if (today !== null) s.d = s.d.slice(0, Math.max(0, today - s.d0 + 1));
    }
    let kept = 0, on = 0;
    for (const { k, kind } of list.read) {
      listed.add(k);
      const h = post.read.get(k);
      const old = Object.hasOwn(reads, k) && reads[k].kind === kind ? reads[k] : null;
      if (h?.kind === kind) on++;
      if (h?.kind !== kind || !h.said) { if (old) old.now = null; continue; }
      const s: Series = old ?? { kind, at: h.at, now: null, q0: 0, q: [], d0: 0, d: [] }, v = h.val, dead = isStale(kind, momentOf(h.at), now);
      s.at = Math.min(h.at, now);
      s.now = dead ? null : { val: v, ...(h.state ? { state: h.state } : {}) };
      reads[k] = s;
      if (!dead) kept++;
      if (dead || v === null || today === null) continue;
      const q = put(s.q, s.q0, slot, v, QUARTERS_KEPT);
      [s.q0, s.q] = [q.from, q.row];
      const a = s.d[today - s.d0];
      const d = put<Day>(s.d, s.d0, today, a ? [Math.min(a[0], v), Math.max(a[1], v), Math.round((a[2] + (v - a[2]) / (a[3] + 1)) * 1e4) / 1e4, a[3] + 1] : [v, v, v, 1], DAYS_KEPT);
      [s.d0, s.d] = [d.from, d.row];
    }
    const off = Object.keys(reads).filter((k) => !listed.has(k)).sort((a, b) => reads[a].at - reads[b].at);
    let over = Object.keys(reads).length - SERIES_MAX;
    for (const k of off) { reads[k].now = null; if (over-- > 0 || now - reads[k].at > OFF_LIST_MS) delete reads[k]; }
    if (kept) this.kept.heard = now;
    this.kept.taken = now; this.fresh = true;
    if (Math.abs(now - this.saved) >= SAVE_MS) this.save(now);
    return { kept, off: post.read.size - on };
  }
  // At a stop: what came since the last save.
  flush(now: number): void { if (this.fresh) this.save(now); }
  private save(now: number): void {
    if (this.unread) return;
    try {
      if (this.aside) { this.setAside(); this.aside = false; }
      writeSecret(this.path, JSON.stringify(this.kept));
      this.saved = now; this.stuck = this.fresh = false;
    } catch { if (!this.stuck) { this.stuck = true; this.log("the history of his home can't be saved. It is kept in memory and tried again"); } }
  }
  // The numbers of the files set aside, the first to the newest.
  private asides(): number[] {
    const start = `${basename(this.path)}.bad-`;
    try { return readdirSync(dirname(this.path)).filter((f) => f.startsWith(start)).map((f) => Number(f.slice(start.length))).filter(isWhole).sort((a, b) => a - b); } catch { return []; }
  }
  // Under the next number, never over another: the clock may be what is wrong. Of too many the first stays, from before
  // the trouble, and the newest.
  private setAside(): void {
    if (isGone(this.path)) return;
    const all = this.asides(), to = (n: number) => `${this.path}.bad-${n}`;
    for (const n of all.slice(1, 2 - ASIDE_MAX)) rmSync(to(n), { force: true });
    linkSync(this.path, to((all.at(-1) ?? 0) + 1));
  }

  // The house as his devices get it: each reading on the list, in its order. `quiet`: nothing at all has come for a while,
  // so none is as now. Histories start where the first of them does.
  house(list: HouseList, now: number, made: string, quiet: boolean): House {
    const of = (k: string, kind: HouseKind) => (Object.hasOwn(this.kept.reads, k) && this.kept.reads[k].kind === kind ? this.kept.reads[k] : null);
    const all = list.read.map((i) => of(i.k, i.kind)), q1 = Math.floor(now / QUARTER_MS), heard = this.heard(now);
    const day = dayAt(list.tz), d1 = dayNumber(day ? day(momentOf(now)) : momentOf(now).slice(0, 10));
    const first = (last: number, sent: number, from: (s: Series) => number | null) => Math.min(last, Math.max(last - sent + 1, Math.min(last, ...all.flatMap((s) => (s ? from(s) ?? [] : [])))));
    const qa = first(q1, QUARTERS_SENT, (s) => (s.q.length ? s.q0 : null)), da = first(d1, DAYS_SENT, (s) => (s.d.length ? s.d0 : null));
    const shown = Math.max(now, Date.parse(made));
    const reads = list.read.map((item, i): HouseRead => {
      const s = all[i], is = quiet || !s || isStale(s.kind, momentOf(Math.min(s.at, shown)), shown) ? null : s.now, { k, name, room, kind, low, high } = item;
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
