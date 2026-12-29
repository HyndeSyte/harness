// His open things for his site: the record's list (state/life.json in the copy the App keeps), sealed for the devices he
// added and sent to the site's Worker at /life (surface/shared/life.ts has the shape, the checks and the sealing).
//
// What always holds:
// - The private `id` and the `proof` of a thing stay home. The site knows a thing by `k`, made here from the id under a
//   key that never leaves the Pi: the same for the same id, and nothing about it can be told without that key.
// - A file that is missing or broken sends nothing: the site keeps the last list with its time showing. It is said once.
// - The time on a list is when its file was read whole, so a list that stopped coming shows its age.
// - Nothing logged or passed on holds a word of the list: only a field's name and its place.
// - Only one whole file makes a list. The record's copy is changed under us now and then, so a fault counts once it is
//   seen twice in a row.
// How a parcel goes, is tried again, and shuts out a removed device is the calendar's own code (calendar.ts, SealedSender).
import { createHmac } from "node:crypto";
import { isMoment, momentOf } from "../surface/shared/calendar";
import { cleanLife, LIFE, LIFE_MORE_MAX, LIFE_V, type Life, type LifeParcel, sealLife } from "../surface/shared/life";
import { dayAt, uploadBytes } from "../surface/shared/sealed";
import { AHEAD_MS, type Page, SealedSender, type SenderDeps } from "./calendar";
import { ALARM_AFTER_MS } from "./site";

export const LIFE_FILE = "state/life.json";
export const LIFE_FILE_MAX = 1024 * 1024;          // far past what the record takes; only so a wrong file can't fill memory
export const LOOK_MS = 60_000;
export const AGAIN_MS = 55 * 60_000;               // the same list goes again this often, so its time is never over an hour old
export const LIFE_REMOVED = "a device that is off your list may still open the last list sent there";
export const LIFE_UNSURE = "it can't be told whether a device that left your list can still open the last list sent there";
export const LIFE_LATE = "an update hasn't gone through for 20 minutes";
export const lifeLine = (cause: string) => `His open things on his site aren't updating: ${cause}. Your App tells him that itself. The Cain App's log says why (lines with "his open things on his site"); log a Build item with what it says. It tries again by itself and he hears when it works.`;

export const keyOf = (key: Uint8Array, id: string) => createHmac("sha256", key).update(`heycain-life-k v1\n${id}`).digest().subarray(0, 16).toString("base64url");

const PAGE: Page<Life> = {
  path: LIFE.path, name: "his open things", noRoute: "the site doesn't take his open things yet",
  removed: LIFE_REMOVED, unsure: LIFE_UNSURE, late: LIFE_LATE,
  // Twice the calendar's: when both are stuck, the site itself is, and the calendar's alarm says so first (SenderDeps.hush).
  lateMs: 2 * ALARM_AFTER_MS,
  none: (made) => ({ v: LIFE_V, made, tz: "UTC", things: [], duties: [], more: 0 }),
  seal: (inboxPriv, list, boxes, n) => sealLife(inboxPriv, list, boxes, n),
  bytes: (parcel, key_id) => uploadBytes(LIFE, parcel as LifeParcel, key_id),
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// The file as a list, or what is wrong with the whole of it. A thing in it is checked later, and costs only itself
// (cleanLife); one with no id has no `k`, so it is left out there and counted.
export function listOf(text: string, key: Uint8Array, made: string): Life | string {
  let f: unknown;
  try { f = JSON.parse(text); } catch { return "not JSON"; }
  if (!isObject(f)) return "not an object";
  if (f.v !== undefined && f.v !== LIFE_V) return `v: not ${LIFE_V}`;
  if (typeof f.tz !== "string" || !dayAt(f.tz)) return "tz: not a time zone";
  if (!Array.isArray(f.things)) return "things: not a list";
  if (f.duties !== undefined && !Array.isArray(f.duties)) return "duties: not a list";
  if (f.more !== undefined && !(Number.isSafeInteger(f.more) && (f.more as number) >= 0 && (f.more as number) <= LIFE_MORE_MAX)) return "more: not a count";
  // The id goes in as it is written, a number or a word: 7 and "7" are one thing.
  const things = f.things.map((t: unknown) => (isObject(t) && ((typeof t.id === "string" && t.id) || Number.isSafeInteger(t.id)) ? { ...t, k: keyOf(key, String(t.id)) } : isObject(t) ? { ...t, k: undefined } : t));
  return { v: LIFE_V, made, tz: f.tz, things, duties: f.duties ?? [], more: f.more ?? 0 } as Life;
}

export interface LifeDeps extends SenderDeps {
  read: () => string | null;                       // the file's text; null when there is none that can be read
  keep: () => Uint8Array | null;                   // the Pi-only key `k` is made with (SiteStore.key)
  tell?: (line: string) => void;                   // a line for Cain, who writes the file
}

export class SiteLife extends SealedSender<Life, LifeDeps> {
  private text: string | null = null;              // the file as it was last read whole
  private fault = "";                              // what was wrong at the last look
  private told = "";                               // the fault, or the things left out, last said
  constructor(d: LifeDeps) { super(d, PAGE); }

  // Every minute, and at the start: the file read, and sent when it changed or its last list is near an hour old. Never throws.
  look(): void {
    try {
      const now = this.d.now(), text = this.d.read(), key = this.d.keep(), held = this.days;
      // Never behind the time the site holds: after a clock set back it would take nothing until that time came round.
      const at = this.kept().at, soon = momentOf(now), made = isMoment(at) && at > soon ? at : soon;
      if (text === null) return this.wrong("there is none to read");
      if (!key) return this.wrong("the key at home can't be read");
      const since = held ? now - Date.parse(held.made) : Infinity;
      if (text === this.text && held && held.made >= at && since < AGAIN_MS && since >= -AHEAD_MS) { this.fault = ""; return; }
      const list = listOf(text, key, made);
      if (typeof list === "string") return this.wrong(list);
      this.fault = "";
      if (this.told.startsWith("!")) { this.told = ""; this.log("the record's list can be read again"); }
      const c = cleanLife(list);
      this.leftOut(c.left);
      this.text = text; this.days = c.list;
      void this.send();
    } catch { this.wrong("an error of its own"); }
  }
  private wrong(what: string): void {
    if (this.fault !== what) { this.fault = what; return; }
    if (this.told === `!${what}`) return;
    this.told = `!${what}`;
    this.log(`the record's list isn't sent: ${what}`);
    if (what !== "there is none to read") this.d.tell?.(`His open things on his site stay as they were: ${LIFE_FILE} in the record can't be used (${what}). Put that right; the App reads it again every minute.`);
  }
  // Said once for each set of them: a field and its place, never what is in it.
  private leftOut(left: string[]): void {
    const what = left.length ? `${left.length} left out: ${left.slice(0, 5).join("; ")}${left.length > 5 ? "; and more" : ""}` : "";
    if (what === this.told) return;
    this.told = what;
    if (!what) return;
    this.log(what);
    this.d.tell?.(`His site shows his open things without some that ${LIFE_FILE} in the record has wrong (${what}). Put those right; the App reads the file again every minute.`);
  }
}
