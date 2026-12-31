// The house for his site: what Home Assistant posted (house-in.ts), for the readings the record lists (state/house.json),
// sealed for the devices he added and sent to the site's Worker at /readings.
//
// What always holds:
// - The name and the room of a reading come from the record alone, never from what was posted.
// - No reading is saved here. Home Assistant keeps the history and sends it whole: what came last is held in memory, and the
//   next replaces it, unless it is blank. After a start the site keeps the page it has until a history has come: only a
//   site that holds none gets one without, after FIRST_MS.
// - What came before never makes a reading look current: its own time and value now decide that alone. A gap stays null.
// - A temperature shows only in the page's degrees, and a unit's only while no temperature that came with it is in others.
// - It goes once in each quarter hour of the clock, whether or not anything changed or came: when it goes says nothing
//   of the house. Only a removed device is shut out at once.
// - A list that was whole once is kept for a restart, and stands until the record has another whole one.
// - When no reading on the list says anything for 30 minutes the page says so, or shows its own age, and no alarm is sent for
//   it. No list, no port or secret, posts that all are refused, or an error of this code's own, for 20 minutes: the page's own
//   alarm. A house never set up is quiet.
// - Nothing logged or passed on holds a name, a key or a reading.
// How a parcel goes, is tried again, and shuts out a removed device is the calendar's own code (calendar.ts, SealedSender).
import { isMoment, momentOf } from "../surface/shared/calendar";
import { canonical } from "../surface/shared/canonical";
import { DAYS_SENT, type DaySpan, type House, HOUSE, HOUSE_LIST_V, HOUSE_V, type HouseItem, houseList, type HouseList, type HouseParcel, type HouseRead, isStale, QUARTER_MS, QUARTERS_SENT, QUIET_MS, sealHouse, tenth } from "../surface/shared/house";
import { dayAt, dayNumber, uploadBytes } from "../surface/shared/sealed";
import { AHEAD_MS, type Page, SealedSender, type SenderDeps } from "./calendar";
import { readNoFollow } from "../feed/side";
import { type Before, FIVE_MS, type Heard, type HouseIn, isGone, type Post } from "./house-in";
import { ALARM_AFTER_MS } from "./site";

export const HOUSE_FILE = "state/house.json";
export const HOUSE_FILE_MAX = 256 * 1024;
export const FIRST_MS = 30 * 60_000;              // how long after a start a site with no page waits for a history
export const NONE = "there is none";
const OWN = "an error of its own";
export const SHUT = "nothing can be taken";
export const REFUSED = "nothing sent is taken";
const DAY_MS = 86_400_000;
const BROKEN_MS = 2 * ALARM_AFTER_MS;
export const HOUSE_REMOVED = "a device that is off your list may still open the last readings sent there";
export const HOUSE_UNSURE = "it can't be told whether a device that left your list can still open the last readings sent there";
export const HOUSE_LATE = "an update hasn't gone through for 30 minutes";
export const HOUSE_BROKEN = "they can't be put together at home";
export const houseLine = (cause: string) => `The readings of his home on his site aren't updating: ${cause}. Your App tells him that itself. The Cain App's log says why (lines with "his home's readings on his site"); log a Build item with what it says unless one is open.`;
// The list or its copy, or why it can't be read: NONE only when nothing has its name.
export const readHouse = (path: string): Uint8Array | string => (isGone(path) ? NONE : readNoFollow(path, HOUSE_FILE_MAX));
// The page, or nothing when it can't be set up. The rest of the link goes on, and so does each way of saying so.
export function startHouse(make: () => SiteHouse, ...failed: (() => void)[]): SiteHouse | undefined {
  try { return make(); } catch { for (const say of failed) try { say(); } catch { /* the rest goes on */ } return undefined; }
}
// The way in, tried again each minute until it is open. While it isn't, has no secret or refuses
// all that comes, the page is told. Never throws.
export function houseTick(page: SiteHouse | undefined, door: () => HouseIn, open: (door: HouseIn) => unknown, log: (line: string) => void): () => void {
  let at: HouseIn | null = null, is = false, said = false;
  return () => {
    if (!page) return;
    let ready = false, refused = false;
    try {
      at ??= door();
      if (!is) { open(at); is = true; }
      at.report();
      ready = at.keyed(); refused = at.refusing();
    } catch { if (!said) { said = true; log("the port his home's readings come to can't be opened. It is tried again each minute"); } }
    page.look(!ready ? SHUT : refused ? REFUSED : "");
  };
}

const PAGE: Page<House> = {
  path: HOUSE.path, name: "his home's readings", noRoute: "the site doesn't take his home's readings yet",
  removed: HOUSE_REMOVED, unsure: HOUSE_UNSURE, late: HOUSE_LATE,
  lateMs: 3 * ALARM_AFTER_MS,                      // after the calendar's and his open things', which say a site that is down
  none: (made) => ({ v: HOUSE_V, made, tz: "UTC", heard: null, q0: momentOf(Math.floor(Date.parse(made) / QUARTER_MS) * QUARTER_MS), d0: made.slice(0, 10), reads: [] }),
  seal: (inboxPriv, house, boxes, n) => sealHouse(inboxPriv, house, boxes, n),
  bytes: (parcel, key_id) => uploadBytes(HOUSE, parcel as HouseParcel, key_id),
};

// What the house said, for the readings on the list alone.
export interface Said {
  heard: number | null;                            // the last post in which one of them said something current
  on: number;                                      // when that came, by the steady clock
  deg?: "F" | "C";                                 // the page's degrees: the list's, else those all temperatures last came in
  now: Map<string, Heard>;                         // as of the last post
  spoke: Map<string, { kind: Heard["kind"]; at: number }>;   // when each last said anything
  past: Map<string, Before> | null;                // the last history that came with anything in it
}
// Whether a history holds anything, a number or a day.
const holds = (b: Before) => b.day.length > 0 || b.m5.some((v) => v !== null);

// Each quarter hour from `q0` on: the mean of the five-minute values that start in it, or where a meter stood at its last.
function quarters({ kind, from, m5 }: Before, q0: number): (number | null)[] {
  const got = Array.from({ length: QUARTERS_SENT }, (): number[] => []);
  m5.forEach((v, i) => { if (v !== null) got[Math.floor((from + i * FIVE_MS) / QUARTER_MS) - q0]?.push(v); });
  return got.map((vs) => (!vs.length ? null : tenth(kind === "energy" ? vs[vs.length - 1] : vs.reduce((a, b) => a + b, 0) / vs.length)));
}
// Each day from `d0` on. `dayOf`: the day that starts at that moment in the list's time zone, null when none does. A meter
// comes as its total at each day's end: a day goes from the total before it, and is null without that or when it fell.
function daysOf({ kind, day }: Before, d0: number, dayOf: (start: number) => number | null): (DaySpan | null)[] {
  const by = new Map<number | null, number[]>(day.map(([start, ...vs]) => [dayOf(start), vs]));
  return Array.from({ length: DAYS_SENT }, (_, i): DaySpan | null => {
    const [low, high, mean] = by.get(d0 + i) ?? [], before = by.get(d0 + i - 1)?.[0];
    if (low === undefined) return null;
    if (kind === "energy") return before === undefined || before > low ? null : [before, low, low];
    return [low, high, mean];
  });
}
// The house as his devices get it, in the list's order. `skew`: days that came and start at no midnight of its time zone.
export function pageOf(said: Said, list: HouseList, now: number, made: string): { house: House; skew: number } {
  const day = dayAt(list.tz), dayIs = (ms: number) => { const at = momentOf(ms); return dayNumber(day ? day(at) : at.slice(0, 10)); };
  const starts = new Map<number, number | null>(), dayOf = (ms: number) => {
    if (!starts.has(ms)) starts.set(ms, dayIs(ms - 1000) === dayIs(ms) ? null : dayIs(ms));
    return starts.get(ms) ?? null;
  };
  const q0 = Math.floor(now / QUARTER_MS) - QUARTERS_SENT + 1, d0 = dayIs(now) - DAYS_SENT + 1, shown = Math.max(now, Date.parse(made));
  const heard = said.heard === null ? null : Math.min(said.heard, now), quiet = heard === null || now - heard >= QUIET_MS;
  const of = <T extends { kind: string; deg?: "F" | "C" }>(x: T | undefined, item: HouseItem) => (x && x.kind === item.kind && (!x.deg || x.deg === (list.deg ?? said.deg)) ? x : null);
  const reads = list.read.map((item): HouseRead => {
    const h = of(said.now.get(item.k), item), spoke = of(said.spoke.get(item.k), item), past = of(said.past?.get(item.k), item);
    const is = quiet || !h?.said || isStale(item.kind, momentOf(h.at), shown) ? null : h;
    // One silent since before this App's start was last heard when its last five minutes with a value began.
    const last = past ? past.m5.findLastIndex((v) => v !== null) : -1, at = spoke?.at ?? (past && last >= 0 ? past.from + last * FIVE_MS : null);
    return {
      ...item, val: is?.val ?? null, ...(is?.state ? { state: is.state } : {}), at: at === null ? null : momentOf(Math.min(at, now)), ...(is ? {} : { silent: true }),
      qs: past ? quarters(past, q0) : Array(QUARTERS_SENT).fill(null), days: past ? daysOf(past, d0, dayOf) : Array(DAYS_SENT).fill(null),
    };
  });
  const house: House = { v: HOUSE_V, made, tz: list.tz, ...(list.deg ? { deg: list.deg } : {}), heard: heard === null ? null : momentOf(heard), q0: momentOf(q0 * QUARTER_MS), d0: new Date(d0 * DAY_MS).toISOString().slice(0, 10), reads };
  return { house, skew: [...starts.values()].filter((d) => d === null).length };
}

export interface HouseDeps extends SenderDeps {
  read: () => Uint8Array | string;                 // the record's list (readHouse)
  copy: () => Uint8Array | string;                 // the last whole one, as kept
  keep: (text: string) => void;
  steady: () => number;                            // a clock nobody can set, for the wait after a start
  tell?: (line: string) => void;                   // a line for Cain, who writes the list
}

export class SiteHouse extends SealedSender<House, HouseDeps> {
  private list: HouseList | null = null;           // the last whole one
  private text: string | null = null;              // the record's, as last read whole
  private kepts: string | null = null;             // the copy's: the list's checked fields alone
  private setUp = false;                           // there is a copy, whole or not
  private unkept = false;
  private fault = "";                              // what was wrong with the list at the last look
  private broken = "";                             // the fault last said, until the list is whole again
  private told = "";                               // the lines left out, last said
  private errors = 0;                              // looks in a row that ended in an error
  private since: number | null = null;             // since when no page can be made
  private out = false;                             // he was told
  private ends = false;                            // that alarm ends once a page can be made
  private slot: number;                            // the quarter hour that is done
  private home: Said = { heard: null, on: 0, now: new Map(), spoke: new Map(), past: null };
  private began: number;                           // this start, by the steady clock
  private posted = false;                          // something was sent here since the start
  private notes: Record<string, number> = {};
  constructor(d: HouseDeps) {
    super(d, PAGE);
    this.slot = Math.floor(d.now() / QUARTER_MS); this.began = d.steady();
    // While no page can be made, nothing that goes up ends that alarm (life.ts has the same).
    this.d = { ...d, clearAlarm: () => { if (this.since === null) { this.ends = false; return d.clearAlarm(); } this.ends = true; if (this.out) d.alarm(HOUSE_BROKEN); } };
    const b = d.copy();
    this.setUp = b !== NONE;
    const got = typeof b === "string" ? null : listOf(textOf(b));
    if (got && typeof got !== "string") { this.list = got.list; this.kepts = textOf(b as Uint8Array); }
  }

  // A post that was taken. With no list yet there is nothing to know a reading by, so none is kept.
  take(post: Post): void {
    const now = this.d.now(), { list, home: said } = this;
    this.posted = true;
    let { odd } = post, off = list ? post.read.size : 0;
    const past = new Map<string, Before>(), degs = new Set<"F" | "C">();
    for (const { k, kind } of list?.read ?? []) { const h = post.read.get(k); if (kind === "temp" && h?.kind === kind && h.deg) degs.add(h.deg); }
    const deg = list?.deg ?? (degs.size === 1 ? [...degs][0] : undefined), mixed = [...degs].some((d) => d !== deg);
    if (degs.size) said.deg = deg;
    said.now = new Map();
    for (const { k, kind } of list?.read ?? []) {
      const h = post.read.get(k), b = post.past?.get(k);
      if (!list || h?.kind !== kind) continue;
      off--;
      // A unit's number comes without its degrees, so with a temperature in others beside it nobody can say what it is.
      if (kind === "unit" ? mixed && h.said : h.deg && h.deg !== deg) { odd++; continue; }
      said.now.set(k, kind === "unit" ? { ...h, deg } : h);
      if (b) past.set(k, b);
      if (!h.said) continue;
      said.spoke.set(k, { kind, at: h.at });
      if (!isStale(kind, momentOf(h.at), now)) { said.heard = post.at; said.on = this.d.steady(); }
    }
    // A blank one, as when Home Assistant's statistics fail, never takes the place of one that says something.
    if ([...past.values()].some(holds)) said.past = past;
    this.note(off, "of the readings sent aren't on the record's list, so they are dropped");
    this.note(post.wild, "of the values sent can't be what their kind says, or come from a later time than their post, so they are left out");
    this.note(odd, "of the readings sent come from another sort of device than their kind's, or in degrees the page isn't in, so they count as silent");
  }
  private note(n: number, what: string): void {
    if ((this.notes[what] ?? 0) !== n && n) this.log(`${n} ${what}`);
    this.notes[what] = n;
  }
  // Every minute, and at the start. `shut`: why nothing his home sends is taken now, or "". Never throws.
  look(shut = ""): void {
    let why = OWN;
    try { why = this.step() || (this.never() ? "" : shut); } catch { /* counted below; its own words might hold a reading */ }
    try { this.stand(why); } catch { this.log("couldn't raise the alarm"); }
  }
  // Why no page can be made now, or "".
  private step(): string {
    this.readList();
    const { list } = this, now = this.d.now(), slot = Math.floor(now / QUARTER_MS);
    if (!list) return this.never() ? "" : this.fault;
    if (slot === this.slot) return "";
    const kept = this.kept(), t = this.d.steady();
    // With no history since the start, a page the site holds for a device stays: it shows when it was made and last heard, so
    // a home whose statistics fail while its values come sees the old page grow old, never blank graphs or old values as new.
    // A site with none gets the values that come and empty graphs. One history is enough: from then on, or once this run
    // has put a page up, pages go each quarter hour, and what no history covers is a gap.
    if (!this.home.past && !this.days && (t - this.began < FIRST_MS || !(kept.none || kept.for?.length === 0))) return "";
    // Never behind the time the site holds: after a clock set back it would take nothing. Nor is what was heard any younger
    // than the steady clock says, so a clock set back keeps nothing current.
    const held = kept.at, soon = momentOf(now), { heard, on } = this.home;
    const { house, skew } = pageOf({ ...this.home, heard: heard === null ? null : Math.min(heard, now - (t - on)) }, list, now, isMoment(held) && held > soon ? held : soon);
    this.note(skew, "of the past days sent start at no midnight of the list's time zone, so they are left out");
    this.days = house;
    void this.send();
    this.slot = slot;
    return "";
  }
  // Nothing was ever set up here: no list, no copy of one, nothing posted, and nothing on the site.
  private never(): boolean { return this.fault === NONE && !this.setUp && !this.posted && this.kept().none; }
  private stand(why: string): void {
    const now = this.d.now();
    if (why !== OWN) this.errors = 0;
    else if (++this.errors === 2) this.log("no page can be made: an error of its own");
    if (why) {
      this.since = Math.min(this.since ?? now, now);
      if (!this.out && (why === REFUSED || now - this.since >= BROKEN_MS)) {   // REFUSED has had its 20 minutes (house-in.ts)
        this.out = this.ends = true;
        if (why === SHUT) this.log("nothing his home sends can be taken: the port or the secret for it isn't there");
        if (why === REFUSED) this.log("all his home has sent for 20 minutes was refused: the line on readings not taken says why");
        this.d.alarm(HOUSE_BROKEN);
      }
      return;
    }
    // One from before a restart ends with the next update the site takes (SealedSender), never by a look alone.
    const over = this.ends, own = this.stands();   // the sender's own ends when it sends
    this.since = null; this.out = false;
    if (over || own) this.ends = false;
    if (over && !own) this.d.clearAlarm();
  }
  private readList(): void {
    const b = this.d.read();
    if (typeof b === "string") return this.wrong(b);
    const text = textOf(b);
    if (text !== this.text) {
      const got = listOf(text);
      if (typeof got === "string") return this.wrong(got);
      this.text = text; this.list = got.list;
      this.leftOut(got.left);
    }
    const whole = JSON.stringify({ v: HOUSE_LIST_V, ...this.list });
    if (this.kepts !== whole) try { this.d.keep(whole); this.kepts = whole; this.setUp = true; this.unkept = false; } catch { if (!this.unkept) { this.unkept = true; this.log("the list of readings can't be kept for a restart. It is tried again"); } }
    this.fault = "";
    if (this.broken) { this.broken = ""; this.log("the record's list of readings can be read again"); }
  }
  private leftOut(left: string[]): void {
    const what = left.length ? `${left.length} left out: ${left.slice(0, 5).join("; ")}${left.length > 5 ? "; and more" : ""}` : "";
    if (what === this.told) return;
    this.told = what;
    if (!what) return;
    this.log(what);
    this.d.tell?.(`His site shows his home without some readings that ${HOUSE_FILE} in the record has wrong (${what}). ${RIGHT}`);
  }
  // Said once, and only when it is so at two looks in a row: the record's copy is changed under us now and then.
  private wrong(what: string): void {
    if (this.fault !== what) { this.fault = what; return; }
    if (this.broken === what) return;
    if (!this.list && this.never()) { this.broken = what; this.log("the record has no list of readings yet"); return; }
    this.broken = what;
    this.log(`the record's list of readings can't be used: ${what}`);
    this.d.tell?.(`The readings of his home on his site ${this.list ? "go on by the last list that was whole" : "can't be shown"}: ${HOUSE_FILE} in the record can't be used (${what}). ${RIGHT}`);
  }
}
const RIGHT = "Put that right; the App reads it again every minute.";
const textOf = (b: Uint8Array) => Buffer.from(b).toString("utf8");
// The list, or what is wrong with the whole of it. One with lines and none of them right is no list: his page never empties by a slip.
function listOf(text: string): { list: HouseList; left: string[] } | string {
  let f: unknown;
  try { f = JSON.parse(text); } catch { return "not JSON"; }
  const got = houseList(f);
  if (!got) return "not a list of readings with its v, tz and read";
  return !got.list.read.length && got.left.some((l) => l.startsWith("read[")) ? `nothing in it can be used: ${got.left[0]}` : got;
}
