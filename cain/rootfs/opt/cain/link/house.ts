// The house for his site: what Home Assistant posted (house-in.ts), for the readings the record lists (state/house.json),
// sealed for the devices he added and sent to the site's Worker at /readings.
//
// What always holds:
// - The name and the room of a reading come from the record alone, never from what was posted.
// - No reading is saved here. Home Assistant keeps the history and sends it whole: each reading's last is held in memory, and
//   its next replaces it, unless that shows nothing. It goes when the reading leaves the list, or its kind there or its degrees change.
// - After a start the site keeps the page it has until each reading has a history, or one has after FIRST_MS. Units have none,
//   so with units alone a post is enough. Only a site that holds no page gets one without. Posts that go on coming with no
//   history raise the page's own alarm.
// - What came before never makes a reading look current: its own time and value now decide that alone. A gap stays null.
//   Home Assistant carries a dead sensor's last value on, so the past of one that is silent ends when it last spoke,
//   and once it speaks again that silence stays a gap. Its own time tells that over a stop in the posts too.
//   Only when that moved, or it is gone since, may it have spoken unheard in the stop: then what its past holds of the stop stands.
//   A restart of Home Assistant may give a dead sensor a new time. Nothing sent tells that from a word of its own, so it counts as one.
// - A temperature shows only in the list's degrees, and a unit's only when a listed temperature in the same post is in them
//   and none is in others. What the unit is doing shows either way.
// - It goes once in each quarter hour of the clock, whether or not anything changed or came: when it goes says nothing
//   of the house. Only a removed device is shut out at once.
// - A list that was whole once is kept for a restart, and stands until the record has another whole one.
// - When no reading on the list says anything for 30 minutes the page says so, or shows its own age, and no alarm is sent for
//   it. No list, no port or secret, posts that all are refused, none with a history, or an error of this code's own, for 20
//   minutes: the page's own alarm. A house never set up is quiet.
// - Nothing logged or passed on holds a name, a key or a reading.
// How a parcel goes, is tried again, and shuts out a removed device is the calendar's own code (calendar.ts, SealedSender).
import { isMoment, momentOf } from "../surface/shared/calendar";
import { canonical } from "../surface/shared/canonical";
import { DAYS_SENT, type DaySpan, type House, HOUSE, HOUSE_LIST_V, HOUSE_V, type HouseItem, houseList, type HouseList, type HouseParcel, type HouseRead, isStale, QUARTER_MS, QUARTERS_SENT, QUIET_MS, sealHouse, tenth } from "../surface/shared/house";
import { dayAt, dayNumber, uploadBytes } from "../surface/shared/sealed";
import { AHEAD_MS, type Page, SealedSender, type SenderDeps } from "./calendar";
import { readNoFollow } from "../feed/side";
import { type Before, FIVE_MS, type Heard, type HouseIn, isGone, type Post, REFUSED_GAP_MS } from "./house-in";
import { ALARM_AFTER_MS } from "./site";

export const HOUSE_FILE = "state/house.json";
export const HOUSE_FILE_MAX = 256 * 1024;
export const FIRST_MS = 30 * 60_000;              // how long after a start a page waits for the history of every reading
export const NONE = "there is none";
const OWN = "an error of its own";
export const SHUT = "nothing can be taken";
export const REFUSED = "nothing sent is taken";
export const REFUSED_LAST = "what came last was refused, and nothing has come since";
const DAY_MS = 86_400_000;
const BROKEN_MS = 2 * ALARM_AFTER_MS;
export const HOUSE_REMOVED = "a device that is off your list may still open the last readings sent there";
export const HOUSE_UNSURE = "it can't be told whether a device that left your list can still open the last readings sent there";
export const HOUSE_LATE = "an update hasn't gone through for 30 minutes";
export const HOUSE_BROKEN = "they can't be put together at home";
export const HOUSE_BLANK = "your home sends readings but no history";
// What the log says of each, once while it lasts.
const LINES: Readonly<Record<string, string>> = {
  [OWN]: "", [SHUT]: "nothing his home sends can be taken: the port or the secret for it isn't there",
  [REFUSED]: "all his home has sent for 20 minutes was refused: the line on readings not taken says why. A post to a wrong path is only in that line, and one to a wrong address or port only in Home Assistant's own log",
  [REFUSED_LAST]: "nothing has come from his home since the last posts, which were refused: Home Assistant's automation that sends the readings, or its log, says why",
  [HOUSE_BLANK]: "his home sends readings but no history for any on the list, so the page from before this start stays: Home Assistant's statistics, or a line here on readings left out, say why",
};
export const houseLine = (cause: string) => `The readings of his home on his site aren't updating: ${cause}. Your App tells him that itself. The Cain App's log says why (lines with "his home's readings on his site"); log a Build item with what it says unless one is open.`;
// The list or its copy, or why it can't be read: NONE only when nothing has its name.
export const readHouse = (path: string): Uint8Array | string => (isGone(path) ? NONE : readNoFollow(path, HOUSE_FILE_MAX));
// The page, or nothing when it can't be set up. The rest of the link goes on, and so does each way of saying so.
export function startHouse(make: () => SiteHouse, ...failed: (() => void)[]): SiteHouse | undefined {
  try { return make(); } catch { for (const say of failed) try { say(); } catch { /* the rest goes on */ } return undefined; }
}
// The way in, tried again each minute until it is open. While it isn't, has no secret or refuses
// all that comes, the page is told. `quiet` looks each time, page or not. Never throws.
export function houseTick(page: SiteHouse | undefined, door: () => HouseIn, open: (door: HouseIn) => unknown, log: (line: string) => void, quiet?: Pick<import("./house-quiet").HouseQuiet, "look">): () => void {
  let at: HouseIn | null = null, is = false, said = false;
  return () => {
    if (!page) return quiet?.look(false, []);
    let ready = false, refused: number | null = null;
    try {
      at ??= door();
      if (!is) { open(at); is = true; }
      at.report();
      ready = at.keyed(); refused = at.refusedAt();
    } catch { if (!said) { said = true; log("the port his home's readings come to can't be opened. It is tried again each minute"); } }
    page.look(ready ? "" : SHUT, refused);
    quiet?.look(ready, at?.strays() ?? []);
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

// at: when one last spoke, by its own time; null when that isn't known. While it stays the same it was silent all through, posts
// or none. from: since when it is known to be silent: that time, or the post that first missed it after a stop. seen: the last post,
// and t: when that came by the steady clock. holes: its silences before, in order.
interface Spoke { kind: Heard["kind"]; at: number | null; from: number; seen: number; t: number; holes: [number, number][] }
// What the house said, for the readings on the list alone.
export interface Said {
  heard: number | null;                            // the last post in which one of them said something current
  on: number;                                      // when that came, by the steady clock
  now: Map<string, Heard>;                         // as of the last post
  spoke: Map<string, Spoke>;                       // when each last said anything
  past: Map<string, Before>;                       // each one's last history with anything to show
}
const some = (l: readonly unknown[]) => l.some((v) => v !== null);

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
// A past without what was carried on through silences. A day goes too when several cover it together: where two only touch, or one starts with the day, it spoke.
const without = (b: Before, holes: [number, number][]): Before => ({ ...b,
  m5: b.m5.map((v, i) => { const start = b.from + i * FIVE_MS; return holes.some(([from, to]) => start > from && start + FIVE_MS <= to) ? null : v; }),
  day: b.day.filter(([start]) => holes.reduce((till, [from, to]) => (from < till ? Math.max(till, to) : till), start) < start + DAY_MS) });
// The page's first quarter hour and day as of `now`, and what day starts at a moment. `skew`: the starts asked for that are no midnight.
function frameOf(tz: string, now: number) {
  const day = dayAt(tz), dayIs = (ms: number) => { const at = momentOf(ms); return dayNumber(day ? day(at) : at.slice(0, 10)); };
  const starts = new Map<number, number | null>(), dayOf = (ms: number) => {
    if (!starts.has(ms)) starts.set(ms, dayIs(ms - 1000) === dayIs(ms) ? null : dayIs(ms));
    return starts.get(ms) ?? null;
  };
  return { q0: Math.floor(now / QUARTER_MS) - QUARTERS_SENT + 1, d0: dayIs(now) - DAYS_SENT + 1, dayOf, skew: () => [...starts.values()].filter((d) => d === null).length };
}
// The house as his devices get it, in the list's order.
export function pageOf(said: Said, list: HouseList, now: number, made: string): House {
  const { q0, d0, dayOf } = frameOf(list.tz, now), shown = Math.max(now, Date.parse(made)), { deg } = list;
  const heard = said.heard === null ? null : Math.min(said.heard, now), quiet = heard === null || now - heard >= QUIET_MS;
  const of = <T extends { kind: string; deg?: "F" | "C" }>(x: T | undefined, item: HouseItem) => (x && x.kind === item.kind && (!x.deg || x.deg === deg) ? x : null);
  const reads = list.read.map((item): HouseRead => {
    const got = said.now.get(item.k), h = of(got?.kind === "unit" && got.deg !== deg ? noNumber(got) : got, item);
    const spoke = of(said.spoke.get(item.k), item), held = of(said.past.get(item.k), item);
    const is = quiet || !h?.said || isStale(item.kind, momentOf(h.at), shown) ? null : h;
    // With no posts at all, one that spoke till then keeps its past up to there.
    const dead = !h?.said || isStale(item.kind, momentOf(h.at), quiet ? heard ?? shown : shown);
    const holes = [...spoke?.holes ?? [], ...(spoke && dead ? [[spoke.from, Infinity] as [number, number]] : [])], past = held && without(held, holes);
    // One silent since before this App's start was last heard when its last five minutes with a value began.
    const last = past ? past.m5.findLastIndex((v) => v !== null) : -1, then = past && last >= 0 ? past.from + last * FIVE_MS : null;
    const at = spoke?.at ?? then;
    return {
      ...item, val: is?.val ?? null, ...(is?.state ? { state: is.state } : {}), at: at === null ? null : momentOf(Math.min(at, now)), ...(is ? {} : { silent: true }),
      qs: past ? quarters(past, q0) : Array(QUARTERS_SENT).fill(null), days: past ? daysOf(past, d0, dayOf) : Array(DAYS_SENT).fill(null),
    };
  });
  return { v: HOUSE_V, made, tz: list.tz, ...(list.deg ? { deg: list.deg } : {}), heard: heard === null ? null : momentOf(heard), q0: momentOf(q0 * QUARTER_MS), d0: new Date(d0 * DAY_MS).toISOString().slice(0, 10), reads };
}
// A unit whose number can't be told: what it is doing is all it says.
const noNumber = (h: Heard): Heard => ({ kind: h.kind, val: null, ...(h.state ? { state: h.state } : {}), said: !!h.state, at: h.at });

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
  private cause = HOUSE_BROKEN;                    // and what
  private logged = new Set<string>();              // the reasons in the log for it
  private ends = false;                            // that alarm ends once a page can be made
  private slot: number;                            // the quarter hour that is done
  private home: Said = { heard: null, on: 0, now: new Map(), spoke: new Map(), past: new Map() };
  private began: number;                           // this start, by the steady clock
  private fed: number | null = null;               // when a post was last taken since the start, by that clock
  private notes: Record<string, number> = {};
  constructor(d: HouseDeps) {
    super(d, PAGE);
    this.slot = Math.floor(d.now() / QUARTER_MS); this.began = d.steady();
    // While no page can be made, nothing that goes up ends that alarm (life.ts has the same).
    this.d = { ...d, clearAlarm: () => { if (this.since === null) { this.ends = false; return d.clearAlarm(); } this.ends = true; if (this.out) d.alarm(this.cause); } };
    const b = d.copy();
    this.setUp = b !== NONE;
    const got = typeof b === "string" ? null : listOf(textOf(b));
    if (got && typeof got !== "string") { this.list = got.list; this.kepts = textOf(b as Uint8Array); }
  }

  // A post that was taken. With no list yet there is nothing to know a reading by, so none is kept.
  take(post: Post): void {
    const now = this.d.now(), { list, home: said } = this;
    this.fed = this.d.steady();
    let { odd } = post, off = list ? post.read.size : 0;
    const past = new Map<string, Before>(), spoke = new Map<string, Spoke>(), frame = frameOf(list?.tz ?? "UTC", now), degs = new Set<"F" | "C">();
    for (const { k, kind } of list?.read ?? []) { const h = post.read.get(k); if (kind === "temp" && h?.kind === kind && h.deg) degs.add(h.deg); }
    const deg = list?.deg, sure = degs.size > 0 && [...degs].every((d) => d === deg);
    said.now = new Map();
    for (const { k, kind } of list?.read ?? []) {
      let h = post.read.get(k);
      const b = post.past?.get(k), was = said.past.get(k), old = was?.kind === kind && (h?.kind !== kind || !h.deg || h.deg === was.deg) ? was : undefined;
      if (old) past.set(k, old);
      // What the clock showed at the last post, as it runs now: earlier than it did once it was set back. A time past that is from
      // before, and says nothing now; silences that began by then stay known, up to there.
      const t = this.fed, w = said.spoke.get(k), mine = w?.kind === kind ? w : undefined, seen = mine ? Math.min(mine.seen, post.at - (t - mine.t)) : post.at, late = seen + AHEAD_MS;
      const holes = (mine?.holes ?? []).map(([from, end]): [number, number] => [from, Math.min(end, seen)]).filter(([from, end]) => end > Math.max(from, post.at - DAYS_SENT * DAY_MS)), at = mine && mine.at !== null && mine.at <= late ? mine.at : null;
      const s: Spoke = mine && at === mine.at && mine.from <= late ? { ...mine, seen, holes } : { kind, at, from: post.at, seen: post.at, t, holes };
      const gone = h?.kind !== kind || !h.said;
      // Posts went on since the last, or this one says by the sensor's own time that it is unavailable since before that.
      const on = (post.at - s.seen <= REFUSED_GAP_MS && t - s.t <= REFUSED_GAP_MS) || (gone && h?.kind === kind && h.at > 0 && h.at <= s.seen);
      // The one place a silence becomes a gap, however it ended: only one long enough that the page said so.
      const ended = (to: number) => { if (to > s.from && isStale(kind, momentOf(s.from), to)) holes.push([s.from, to]); };
      if (gone) { if (!on) { ended(s.seen); s.from = post.at; } Object.assign(s, { seen: post.at, t }); }
      spoke.set(k, s);
      if (h?.kind !== kind) continue;
      off--;
      if (h.deg && h.deg !== deg) { odd++; continue; }
      // A unit's number comes without its degrees: only a temperature beside it can say what they are.
      if (kind === "unit") { if (sure) h = { ...h, deg }; else { if (h.val !== null) odd++; h = noNumber(h); } }
      said.now.set(k, h);
      // Each half of its history by itself: one with nothing to show, as when Home Assistant's statistics fail, leaves what is held.
      if (b) past.set(k, { ...(!old || some(quarters(b, frame.q0)) ? b : old), day: (some(daysOf(b, frame.d0, frame.dayOf)) || !old ? b : old).day });
      if (!h.said) continue;
      if (h.at > (s.at ?? 0)) ended(on ? h.at : Math.min(h.at, s.seen));   // it spoke again
      const last = Math.max(s.at ?? 0, h.at);
      spoke.set(k, { kind, at: last, from: last, seen: post.at, t, holes });
      if (!isStale(kind, momentOf(h.at), now)) { said.heard = post.at; said.on = this.d.steady(); }
    }
    said.past = past; said.spoke = spoke;
    if (post.past) this.note(post.wildPast, "of the past values sent can't be what their kind says, or come from a later time than their post, so they are left out", true);
    if (post.past) this.note(frame.skew(), "of the past days sent start at no midnight of the list's time zone, so they are left out", true);
    this.note(off, "of the readings sent aren't on the record's list, so they are dropped");
    this.note(post.wild, "of the values sent can't be what their kind says, or come from a later time than their post, so they are left out");
    this.note(odd, "of the readings sent come from another sort of device than their kind's, or in degrees the page isn't in, or are a unit's number with no temperature on the list beside it to say its degrees, so they are left out");
  }
  // `once`: for the past, whose count moves as it goes by, so only its start is said.
  private note(n: number, what: string, once = false): void {
    const was = this.notes[what] ?? 0;
    if (n && (once ? !was : was !== n)) this.log(`${n} ${what}`);
    this.notes[what] = n;
  }
  // Every minute, and at the start. `shut`: why nothing his home sends can be taken now, or "". `refused`: when the last of the posts
  // that all are refused came (HouseIn.refusedAt). Never throws.
  look(shut = "", refused: number | null = null): void {
    let why = OWN;
    try {
      const own = this.step(), no = shut || (refused === null ? "" : this.d.steady() - refused <= REFUSED_GAP_MS ? REFUSED : REFUSED_LAST);
      why = own && own !== HOUSE_BLANK ? own : (!this.never() && no) || own;
    } catch { /* counted below; its own words might hold a reading */ }
    try { this.stand(why); } catch { this.log("couldn't raise the alarm"); }
  }
  // Why no page can be made now, or "".
  private step(): string {
    this.readList();
    const { list } = this, now = this.d.now(), slot = Math.floor(now / QUARTER_MS);
    if (!list) return this.never() ? "" : this.fault;
    if (slot === this.slot) return "";
    const kept = this.kept(), t = this.d.steady();
    // Never behind the time the site holds: after a clock set back it would take nothing. Nor is what was heard any younger
    // than the steady clock says, so a clock set back keeps nothing current.
    const held = kept.at, soon = momentOf(now), { heard, on } = this.home;
    const house = pageOf({ ...this.home, heard: heard === null ? null : Math.min(heard, now - (t - on)) }, list, now, isMoment(held) && held > soon ? held : soon);
    const wait = this.days ? null : this.holdsBack(house, kept.none || kept.for?.length === 0, t);
    if (wait !== null) { this.slot = -1; return wait; }   // no quarter hour is done, so a clock set back ends nothing
    this.days = house;
    void this.send();
    this.slot = slot;
    return "";
  }
  // Null once this start's first page may go, else why it can't be, or "" for what the page's own age says. `bare`: the site
  // holds none for a device. One it holds stays while the new one would have blank graphs, since it shows when it was made and
  // last heard. It waits for each reading that can have a history, but after FIRST_MS one is enough, so a sensor Home Assistant
  // keeps no statistics of holds up nothing. From the first page on, what no history covers is a gap.
  private holdsBack(house: House, bare: boolean, t: number): string | null {
    const early = t - this.began < FIRST_MS, came = this.fed !== null, want = house.reads.filter((r) => r.kind !== "unit"), have = want.filter((r) => some(r.qs) || some(r.days)).length;
    const all = want.length ? have === want.length : came || !house.reads.length, any = want.length ? have > 0 : all;
    if (all || (early ? bare && any : bare || any)) return null;
    // Posts go on coming and none can end this. Once he was told, of this or of posts refused before it, only a page that can go ends it.
    const blank = want.length > 0 && this.fed !== null && (this.out || (!early && t - this.fed < QUIET_MS));
    return blank ? HOUSE_BLANK : "";
  }
  // Nothing was ever set up here: no list, no copy of one, no post taken, and nothing on the site.
  private never(): boolean { return this.fault === NONE && !this.setUp && this.fed === null && this.kept().none; }
  private stand(why: string): void {
    const now = this.d.now();
    if (why !== OWN) this.errors = 0;
    else if (++this.errors === 2) this.log("no page can be made: an error of its own");
    if (why) {
      this.since = Math.min(this.since ?? now, now);
      const told = this.out, had = why === REFUSED || why === REFUSED_LAST;   // these have had their 20 minutes (house-in.ts)
      if (!told && !had && now - this.since < BROKEN_MS) return;
      if (LINES[why] && !this.logged.has(why)) { this.logged.add(why); this.log(LINES[why]); }
      if (told) return;
      this.out = this.ends = true; this.cause = why === HOUSE_BLANK ? HOUSE_BLANK : HOUSE_BROKEN;
      this.d.alarm(this.cause);
      return;
    }
    // One from before a restart ends with the next update the site takes (SealedSender), never by a look alone.
    const over = this.ends, own = this.stands();   // the sender's own ends when it sends
    this.since = null; this.out = false; this.logged.clear();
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
  // Without its degrees a temperature could be shown as what it isn't, and the posts can't say which are right.
  if (!got.list.deg && got.list.read.some((r) => r.kind === "temp" || r.kind === "unit")) return "it has a temperature or a unit, and no deg that is F or C";
  return !got.list.read.length && got.left.some((l) => l.startsWith("read[")) ? `nothing in it can be used: ${got.left[0]}` : got;
}
