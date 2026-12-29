// The house for his site: what Home Assistant posted (house-in.ts), as kept (house-store.ts), for the readings the record
// lists (state/house.json), sealed for the devices he added and sent to the site's Worker at /readings.
//
// What always holds:
// - The name and the room of a reading come from the record alone, never from what was posted.
// - It goes at most every 15 minutes, and only when something was heard since, the list changed, or the house fell silent.
// - With nothing at all from the house for 30 minutes no reading is as now, and that is one alarm, not one for each. The
//   App can't tell why: it can't ask the house anything.
// - Nothing logged or passed on holds a name, a key or a reading.
// How a parcel goes, is tried again, and shuts out a removed device is the calendar's own code (calendar.ts, SealedSender).
import { isMoment, momentOf } from "../surface/shared/calendar";
import { canonical } from "../surface/shared/canonical";
import { type House, HOUSE, HOUSE_V, houseList, type HouseList, type HouseParcel, QUARTER_MS, QUIET_MS, sealHouse } from "../surface/shared/house";
import { uploadBytes } from "../surface/shared/sealed";
import { AHEAD_MS, type Page, SealedSender, type SenderDeps } from "./calendar";
import type { Post } from "./house-in";
import type { HouseStore } from "./house-store";
import { ALARM_AFTER_MS } from "./site";

export const HOUSE_FILE = "state/house.json";
export const HOUSE_FILE_MAX = 256 * 1024;
export const HOUSE_REMOVED = "a device that is off your list may still open the last readings sent there";
export const HOUSE_UNSURE = "it can't be told whether a device that left your list can still open the last readings sent there";
export const HOUSE_LATE = "an update hasn't gone through for 30 minutes";
export const houseLine = (cause: string) => `The readings of his home on his site aren't updating: ${cause}. Your App tells him that itself. The Cain App's log says why (lines with "his home's readings on his site"); log a Build item with what it says unless one is open.`;
export const quietLine = (cause: string) => `Nothing has come from his Home Assistant for 30 minutes (${cause}). Your App tells him that itself, and nothing in the App can ask the house why. Home Assistant may be down, or what it sends the readings with is off or changed.`;

const PAGE: Page<House> = {
  path: HOUSE.path, name: "his home's readings", noRoute: "the site doesn't take his home's readings yet",
  removed: HOUSE_REMOVED, unsure: HOUSE_UNSURE, late: HOUSE_LATE,
  lateMs: 3 * ALARM_AFTER_MS,                      // after the calendar's and his open things': a site that is down is theirs to say
  none: (made) => ({ v: HOUSE_V, made, tz: "UTC", heard: null, q0: momentOf(Math.floor(Date.parse(made) / QUARTER_MS) * QUARTER_MS), d0: made.slice(0, 10), reads: [] }),
  seal: (inboxPriv, house, boxes, n) => sealHouse(inboxPriv, house, boxes, n),
  bytes: (parcel, key_id) => uploadBytes(HOUSE, parcel as HouseParcel, key_id),
};

export interface HouseDeps extends SenderDeps {
  read: () => string | null;                       // the list's text; null when there is none that can be read
  history: HouseStore;
  quiet: (cause: string) => void;                  // the house fell silent: one message while it lasts
  clearQuiet: () => void;
  tell?: (line: string) => void;                   // a line for Cain, who writes the list
}

export class SiteHouse extends SealedSender<House, HouseDeps> {
  private list: HouseList | null = null;           // the last whole one
  private text: string | null = null;
  private fault = "";                              // what was wrong at the last look
  private broken = "";                             // the fault last said, until the list is whole again
  private told = "";                               // the lines left out, last said
  private key = "";                                // what the last house made for the site was made of
  private silent: boolean | null = null;           // whether that alarm stands; null at the start: one may, from before
  private off = 0;                                 // readings posted that the list doesn't have, last said
  private wild = 0;
  private readonly began: number;                  // a house is silent only once this App has listened for as long
  constructor(d: HouseDeps) { super(d, PAGE); this.began = d.now(); }

  // A post that was taken. With no list yet there is nothing to know a reading by, so none is kept.
  take(post: Post): void {
    if (!this.list) this.readList();
    if (!this.list) return;
    const off = this.d.history.take(post, this.list, this.d.now());
    if (off !== this.off) { this.off = off; if (off) this.log(`${off} of the readings sent aren't on the record's list, so they are dropped`); }
    if (post.wild !== this.wild) { this.wild = post.wild; if (post.wild) this.log(`${post.wild} of the readings sent hold a number their kind can't have, so they count as silent`); }
    if (this.silent !== false) { this.silent = false; this.d.clearQuiet(); }
  }

  // Every minute, and at the start. Never throws.
  look(): void {
    try {
      this.readList();
      const { list, d: { history } } = this, now = this.d.now();
      if (!list) return;
      const heard = history.heard(now), quiet = heard === null || now - heard >= QUIET_MS;
      this.watchHouse(list, heard, now);
      const held = this.kept().at, soon = momentOf(now), key = canonical([quiet, heard, list]);
      if (key === this.key) return;
      // Just started: what came while the App was down or just before isn't known, so it doesn't say silent yet. The site
      // shows its last update's time meanwhile.
      if (quiet && heard !== null && now - Math.min(this.began, now) < QUIET_MS) return;
      // The 15 minutes, by the time the site holds, so a restart doesn't start them over. A time far ahead is an old clock's.
      const since = isMoment(held) ? now - Date.parse(held) : Infinity;
      if (since < QUARTER_MS && since >= -AHEAD_MS) return;
      this.days = history.house(list, now, isMoment(held) && held > soon ? held : soon, quiet);
      this.key = key;
      void this.send();
    } catch { this.wrong("an error of its own"); }
  }
  // Only for a house that was heard once: before Home Assistant is set to send, nothing has stopped.
  private watchHouse(list: HouseList, heard: number | null, now: number): void {
    if (this.silent || heard === null || !list.read.length || now - Math.max(heard, Math.min(this.began, now)) < QUIET_MS) return;
    this.silent = true;
    const cause = `the last came ${new Intl.DateTimeFormat("en-US", { timeZone: list.tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(heard).replaceAll("\u202F", " ")}`;
    this.log("the house has sent nothing for 30 minutes");
    this.d.quiet(cause);
  }
  private readList(): void {
    const text = this.d.read();
    if (text === null) return this.wrong("there is none to read");
    if (text === this.text) return this.whole();
    let f: unknown;
    try { f = JSON.parse(text); } catch { return this.wrong("not JSON"); }
    const got = houseList(f);
    if (!got) return this.wrong("not a list of readings with its v, tz and read");
    this.whole();
    this.text = text; this.list = got.list;
    const what = got.left.length ? `${got.left.length} left out: ${got.left.slice(0, 5).join("; ")}${got.left.length > 5 ? "; and more" : ""}` : "";
    if (what === this.told) return;
    this.told = what;
    if (!what) return;
    this.log(what);
    this.d.tell?.(`His site shows his home without some readings that ${HOUSE_FILE} in the record has wrong (${what}). Put those right; the App reads the file again every minute.`);
  }
  private whole(): void {
    this.fault = "";
    if (this.broken) { this.broken = ""; this.log("the record's list of readings can be read again"); }
  }
  // Said once, and only when it is so at two looks in a row: the record's copy is changed under us now and then.
  private wrong(what: string): void {
    if (this.fault !== what) { this.fault = what; return; }
    if (this.broken === what) return;
    this.broken = what;
    this.log(`the record's list of readings can't be used: ${what}`);
    if (what !== "there is none to read") this.d.tell?.(`The readings of his home on his site keep the last list that was whole: ${HOUSE_FILE} in the record can't be used (${what}). Put that right; the App reads it again every minute.`);
  }
}
