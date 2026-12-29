// The house for his site: what Home Assistant posted (house-in.ts), as kept (house-store.ts), for the readings the record
// lists (state/house.json), sealed for the devices he added and sent to the site's Worker at /readings.
//
// What always holds:
// - The name and the room of a reading come from the record alone, never from what was posted.
// - It goes once in each quarter hour of the clock, whether or not anything changed: when it goes says nothing of the house.
//   Only a removed device is shut out at once.
// - A list that was whole once is kept beside the history, and stands until the record has another whole one.
// - Readings never stop without a word. No reading on the list for 30 minutes, whether nothing comes or only others do: no
//   reading is as now, and that is one alarm for the house, ended by a reading on the list alone. No list to go by, or an
//   error of this code's own, for 20 minutes: the page's own alarm. Quiet is only a house that was never set up.
// - Nothing logged or passed on holds a name, a key or a reading.
// How a parcel goes, is tried again, and shuts out a removed device is the calendar's own code (calendar.ts, SealedSender).
import { isMoment, momentOf } from "../surface/shared/calendar";
import { canonical } from "../surface/shared/canonical";
import { type House, HOUSE, HOUSE_V, houseList, type HouseList, type HouseParcel, QUARTER_MS, QUIET_MS, sealHouse } from "../surface/shared/house";
import { uploadBytes } from "../surface/shared/sealed";
import { AHEAD_MS, type Page, SealedSender, type SenderDeps } from "./calendar";
import { readNoFollow } from "../feed/side";
import { type HouseIn, isGone, type Post } from "./house-in";
import type { HouseStore } from "./house-store";
import { ALARM_AFTER_MS } from "./site";

export const HOUSE_FILE = "state/house.json";
export const HOUSE_FILE_MAX = 256 * 1024;
export const NONE = "there is none";
const OWN = "an error of its own";
const BROKEN_MS = 2 * ALARM_AFTER_MS;
export const HOUSE_REMOVED = "a device that is off your list may still open the last readings sent there";
export const HOUSE_UNSURE = "it can't be told whether a device that left your list can still open the last readings sent there";
export const HOUSE_LATE = "an update hasn't gone through for 30 minutes";
export const HOUSE_BROKEN = "they can't be put together at home";
export const NO_MATCH = "what it sends isn't on the list of readings";
export const houseLine = (cause: string) => `The readings of his home on his site aren't updating: ${cause}. Your App tells him that itself. The Cain App's log says why (lines with "his home's readings on his site"); log a Build item with what it says unless one is open.`;
export const quietLine = (cause: string) => `None of the readings ${HOUSE_FILE} lists has come from his Home Assistant for 30 minutes (${cause}). Your App tells him that itself, and nothing in the App can ask the house why. ${cause === NO_MATCH ? "It does send: its keys and kinds and the list's no longer agree" : "Home Assistant may be down, or what it sends the readings with is off or changed"}.`;
// The list or its copy, or why it can't be read: NONE only when nothing has its name.
export const readHouse = (path: string): Uint8Array | string => (isGone(path) ? NONE : readNoFollow(path, HOUSE_FILE_MAX));
// The page, or nothing when it can't even be set up: that never takes the rest of the link down.
export function startHouse(make: () => SiteHouse, failed: () => void): SiteHouse | undefined {
  try { return make(); } catch { failed(); return undefined; }
}
// The way in, opened with the first call and tried again each minute until it is. Never throws.
export function houseTick(page: SiteHouse | undefined, door: () => HouseIn, open: (door: HouseIn) => unknown, log: (line: string) => void): () => void {
  let at: HouseIn | null = null, is = false, said = false;
  return () => {
    if (!page) return;
    try {
      at ??= door();
      if (!is) { open(at); is = true; }
      at.report();
    } catch { if (!said) { said = true; log("the port his home's readings come to can't be opened. It is tried again each minute"); } }
    page.look();
  };
}

const PAGE: Page<House> = {
  path: HOUSE.path, name: "his home's readings", noRoute: "the site doesn't take his home's readings yet",
  removed: HOUSE_REMOVED, unsure: HOUSE_UNSURE, late: HOUSE_LATE,
  lateMs: 3 * ALARM_AFTER_MS,                      // after the calendar's and his open things': a site that is down is theirs to say
  none: (made) => ({ v: HOUSE_V, made, tz: "UTC", heard: null, q0: momentOf(Math.floor(Date.parse(made) / QUARTER_MS) * QUARTER_MS), d0: made.slice(0, 10), reads: [] }),
  seal: (inboxPriv, house, boxes, n) => sealHouse(inboxPriv, house, boxes, n),
  bytes: (parcel, key_id) => uploadBytes(HOUSE, parcel as HouseParcel, key_id),
};

export interface HouseDeps extends SenderDeps {
  read: () => Uint8Array | string;                 // the record's list (readHouse)
  copy: () => Uint8Array | string;                 // the last whole one, as kept
  keep: (text: string) => void;
  history: HouseStore;
  quiet: (cause: string) => void;                  // the house fell silent: one message while it lasts
  clearQuiet: () => void;
  tell?: (line: string) => void;                   // a line for Cain, who writes the list
}

export class SiteHouse extends SealedSender<House, HouseDeps> {
  private list: HouseList | null = null;           // the last whole one
  private text: string | null = null;              // the record's, as last read whole
  private kepts: string | null = null;             // the copy's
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
  private silent: boolean | null = null;           // whether the house's alarm stands; null at the start: one may, from before
  private stray: { first: number; last: number } | null = null;   // posts with nothing on the list, since the last that had
  private notes: Record<string, number> = {};
  private readonly began: number;                  // a house is silent only once this App has listened for as long
  constructor(d: HouseDeps) {
    super(d, PAGE);
    this.began = d.now(); this.slot = Math.floor(this.began / QUARTER_MS);
    // While no page can be made, nothing that goes up ends that alarm (life.ts has the same).
    this.d = { ...d, clearAlarm: () => { if (this.since === null) return d.clearAlarm(); this.ends = true; if (this.out) d.alarm(HOUSE_BROKEN); } };
    const b = d.copy();
    this.setUp = b !== NONE;
    const got = typeof b === "string" ? null : listOf(textOf(b));
    if (got && typeof got !== "string") { this.list = got.list; this.kepts = textOf(b as Uint8Array); }
  }

  // A post that was taken. With no list yet there is nothing to know a reading by, so none is kept.
  take(post: Post): void {
    const now = this.d.now();
    const { kept, off } = this.list ? this.d.history.take(post, this.list, now) : { kept: 0, off: 0 };
    this.note(off, "aren't on the record's list, so they are dropped");
    this.note(post.odd, "don't come from the sort of device their kind says, so they count as silent", true);
    this.note(post.wild, "hold a number their kind can't have, so they count as silent");
    if (!kept) { this.stray = { first: Math.min(this.stray?.first ?? now, now), last: now }; return; }
    this.stray = null;
    this.loud();
  }
  private note(n: number, what: string, tell = false): void {
    if ((this.notes[what] ?? 0) !== n && n) {
      this.log(`${n} of the readings sent ${what}`);
      if (tell) this.d.tell?.(`${n} of the readings his Home Assistant sends ${what}. The App's documentation has what each kind must come from (Your home's readings).`);
    }
    this.notes[what] = n;
  }
  private loud(): void { if (this.silent !== false) { this.silent = false; this.d.clearQuiet(); } }
  // At a stop.
  flush(): void { this.d.history.flush(this.d.now()); }

  // Every minute, and at the start. Never throws.
  look(): void {
    let why = OWN;
    try { why = this.step(); } catch { /* counted below; its own words might hold a reading */ }
    try { this.stand(why); } catch { this.log("couldn't raise the alarm"); }
  }
  // Why no page can be made now, or "".
  private step(): string {
    this.readList();
    const { list, d: { history } } = this, now = this.d.now(), slot = Math.floor(now / QUARTER_MS);
    if (!list) return this.never() ? "" : this.fault;
    const heard = history.heard(now), quiet = heard === null || now - heard >= QUIET_MS;
    this.watchHouse(list, heard, now);
    if (slot === this.slot) return "";
    // Just started: what came while the App was down isn't known, so it doesn't say silent yet. The site shows its last
    // update's time meanwhile.
    if (!quiet || heard === null || now - Math.min(this.began, now) >= QUIET_MS) {
      // Never behind the time the site holds: after a clock set back it would take nothing.
      const held = this.kept().at, soon = momentOf(now);
      this.days = history.house(list, now, isMoment(held) && held > soon ? held : soon, quiet);
      void this.send();
    }
    this.slot = slot;
    return "";
  }
  // Nothing was ever set up here: no list, no copy of one, no reading, nothing posted, and nothing on the site.
  private never(): boolean { return this.fault === NONE && !this.setUp && !this.stray && this.d.history.heard(this.d.now()) === null && this.kept().none; }
  private stand(why: string): void {
    const now = this.d.now();
    if (why !== OWN) this.errors = 0;
    else if (++this.errors === 2) {
      this.log("no page can be made: an error of its own");
      this.d.tell?.("The readings of his home on his site stopped updating: the App's own code for them fails every minute (link/house.ts). Log a Build item with that unless one is open.");
    }
    if (why) {
      this.since = Math.min(this.since ?? now, now);
      if (!this.out && now - this.since >= BROKEN_MS) { this.out = this.ends = true; this.d.alarm(HOUSE_BROKEN); }
      return;
    }
    const ends = this.ends && !this.stands();      // the sender's own ends when it sends
    this.since = null; this.out = this.ends = false;
    if (ends) this.d.clearAlarm();
  }
  // Only for a house that sent once: before Home Assistant is set to send, nothing has stopped. A list with nothing on it
  // waits for nothing.
  private watchHouse(list: HouseList, heard: number | null, now: number): void {
    if (!list.read.length) return this.loud();
    const { stray } = this, from = heard ?? stray?.first ?? null;
    if (this.silent || from === null || now - Math.max(Math.min(from, now), Math.min(this.began, now)) < QUIET_MS) return;
    this.silent = true;
    const sends = !!stray && now - stray.last < QUIET_MS;
    this.log(`no reading on the record's list has come for 30 minutes${sends ? ", though the house does send" : ""}`);
    this.d.quiet(sends ? NO_MATCH : `the last came ${new Intl.DateTimeFormat("en-US", { timeZone: list.tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(heard ?? stray?.last).replaceAll("\u202F", " ")}`);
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
    if (this.kepts !== text) try { this.d.keep(text); this.kepts = text; this.setUp = true; this.unkept = false; } catch { if (!this.unkept) { this.unkept = true; this.log("the list of readings can't be kept for a restart. It is tried again"); } }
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
