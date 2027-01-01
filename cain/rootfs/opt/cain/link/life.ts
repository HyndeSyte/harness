// His open things for his site: state/life.json in the record's copy, sealed for the devices he added and sent to the
// site's Worker at /life (surface/shared/life.ts has the shape, the checks and the sealing).
//
// What always holds:
// - A thing's private `id` and `proof` stay home. The site knows it by `k`, made here from the id under a key that never
//   leaves the Pi: the same for the same id, and telling nothing without that key.
// - A file that can't be used sends nothing: the site keeps the last list with its time showing (when its file was read).
//   Cain is told once each time, he after 20 minutes. Only a file that was never there is quiet.
// - Nothing logged or passed on holds a word of the list: only a field's name and its place.
// - A mark (`shows`) goes up only over the words it was set over (record/marks.ts). Any other is taken off, and named.
// - The record's copy is changed under us now and then, so a fault counts once it is seen twice in a row.
// - His workouts (link/moves.ts) go up beside the list, and never hold it back.
// How a parcel goes, is tried again, and shuts out a removed device is calendar.ts's SealedSender.
import { createHmac } from "node:crypto";
import { lstatSync } from "node:fs";
import { readNoFollow } from "../feed/side";
import { isMoment, momentOf } from "../surface/shared/calendar";
import { unstaleAll } from "../record/marks";
import { cleanLife, LIFE, LIFE_MORE_MAX, LIFE_V, type Life, type LifeParcel, type Moves, sealLife } from "../surface/shared/life";
import { dayAt, uploadBytes } from "../surface/shared/sealed";
import { AHEAD_MS, type Page, SealedSender, type SenderDeps } from "./calendar";
import { MOVES_DIR } from "./moves";
import { ALARM_AFTER_MS } from "./site";

export const LIFE_FILE = "state/life.json";
export const LIFE_FILE_MAX = 1024 * 1024;          // only so a wrong file can't fill memory
export const LOOK_MS = 60_000;
// Twice the calendar's: when both are stuck the site is, and the calendar's alarm says so first (SenderDeps.hush).
const LATE_MS = 2 * ALARM_AFTER_MS;
export const AGAIN_MS = 55 * 60_000;               // the same list goes again this often, so its time is never over an hour old
export const LIFE_REMOVED = "a device that is off your list may still open the last list sent there";
export const LIFE_UNSURE = "it can't be told whether a device that left your list can still open the last list sent there";
export const LIFE_LATE = "an update hasn't gone through for 20 minutes";
export const LIFE_BROKEN = "the list at home couldn't be used for 20 minutes";
export const NONE = "there is none";
export const lifeLine = (cause: string) => `His open things on his site aren't updating: ${cause}. Your App tells him that itself, and when it works again. Its log says why ("his open things on his site"): log a Build item with that.`;

const RIGHT = "Put that right; the App reads it again every minute.";
export const keyOf = (key: Uint8Array, id: string) => createHmac("sha256", key).update(`heycain-life-k v1\n${id}`).digest().subarray(0, 16).toString("base64url");

const PAGE: Page<Life> = {
  path: LIFE.path, name: "his open things", noRoute: "the site doesn't take his open things yet",
  removed: LIFE_REMOVED, unsure: LIFE_UNSURE, late: LIFE_LATE,
  lateMs: LATE_MS,
  none: (made) => ({ v: LIFE_V, made, tz: "UTC", things: [], duties: [], more: 0 }),
  seal: (inboxPriv, list, boxes, n) => sealLife(inboxPriv, list, boxes, n),
  bytes: (parcel, key_id) => uploadBytes(LIFE, parcel as LifeParcel, key_id),
};

// The file, or why it can't be read: NONE only when nothing has its name.
export function readLife(path: string): Uint8Array | string {
  const b = readNoFollow(path, LIFE_FILE_MAX);
  if (typeof b !== "string") return b;
  return lstatSync(path, { throwIfNoEntry: false }) ? b.replace("missing or", "it can't be opened, or is") : NONE;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// The list as the site gets it, every mark that is off taken off first (off), then what can't go (left). A tap is held
// against this same list (act.ts): made another way, one mark would turn every tap on its thing away.
export function asSent(list: Life): { list: Life; left: string[]; odd: string[]; off: string[] } {
  const t = unstaleAll(list.things, "things"), u = unstaleAll(list.duties, "duties");
  return { ...cleanLife({ ...list, things: t.list, duties: u.list }), off: [...t.left, ...u.left] };
}

// The file as a list, or what is wrong with the whole of it. A bad thing in it costs only itself (cleanLife), and so
// does one with no id: it has no `k`.
export function listOf(text: string, key: Uint8Array, made: string, acts = false): Life | string {
  let f: unknown;
  try { f = JSON.parse(text); } catch { return "not JSON"; }
  if (!isObject(f)) return "not an object";
  if (f.v !== undefined && f.v !== LIFE_V) return `v: not ${LIFE_V}`;
  if (typeof f.tz !== "string" || !dayAt(f.tz)) return "tz: not a time zone";
  if (!Array.isArray(f.things)) return "things: not a list";
  if (f.duties !== undefined && !Array.isArray(f.duties)) return "duties: not a list";
  if (f.more !== undefined && !(Number.isSafeInteger(f.more) && (f.more as number) >= 0 && (f.more as number) <= LIFE_MORE_MAX)) return "more: not a count";
  // 7 and "7" are one id.
  const things = f.things.map((t: unknown) => (isObject(t) && ((typeof t.id === "string" && t.id) || Number.isSafeInteger(t.id)) ? { ...t, k: keyOf(key, String(t.id)) } : isObject(t) ? { ...t, k: undefined } : t));
  return { v: LIFE_V, made, tz: f.tz, things, duties: f.duties ?? [], more: f.more ?? 0, ...(acts ? { acts } : {}) } as Life;
}

export interface LifeDeps extends SenderDeps {
  read: () => Uint8Array | string;    // readLife
  keep: () => Uint8Array | null;      // the Pi-only key `k` is made with
  moves?: (tz: string) => Moves | string | null; // moves.ts: his workouts, why they can't be read, or null with no log
  had?: () => boolean;                // whether the site ever took a list with them in it
  mark?: () => void;                  // it did
  tell?: (line: string) => void;      // to Cain, who writes the file
  acts?: () => boolean;               // whether his taps on these are taken (site.ts takesActs): the list says so
}

export class SiteLife extends SealedSender<Life, LifeDeps> {
  private text = "";      // the file as it was last read whole
  private fault = "";     // what was wrong at the last look
  private told = "";      // the fault, or the things left out, last said
  private since: number | null = null;   // since when it can't be used
  private out = false;    // he was told
  private ends = false;   // an alarm ends once it can
  private first = true;   // nothing has been in order since the start: one may stand from before it
  private short = "";     // which things a list much shorter than the last has, read once
  private moves: Moves | null = null;    // his workouts as last read whole
  private movesAt = "";   // the same as text, with what is wrong now
  private moved = false;  // they changed since the last list made
  private gap = "";       // what was wrong with the log at the last look
  constructor(d: LifeDeps) {
    super(d, PAGE);
    // While the file can't be used, nothing that goes up ends the alarm.
    this.d = { ...d, clearAlarm: () => { if (this.since === null) return d.clearAlarm(); this.ends = true; if (this.isLate()) { this.out = true; d.alarm(LIFE_BROKEN); } },
      // Beside a number the site just took: how many things and duties went with it, for the look after a restart.
      store: { calendarFor: () => d.store.calendarFor(), saveCalendarFor: (k) => {
        const was = d.store.calendarFor(), had = this.days && k.n > (was?.n ?? 0) ? [this.days.things.length, this.days.duties.length] : was?.had;
        d.store.saveCalendarFor(had ? { ...k, had } : k);
      } } };
  }

  // Every minute: the file read, and sent when it changed or its last list is near an hour old. Never throws.
  look(): void {
    try {
      const now = this.d.now(), file = this.d.read(), key = this.d.keep(), held = this.days, short = this.short, acts = !!this.d.acts?.();
      this.short = "";
      // Never behind the time the site holds: after a clock set back it would take nothing.
      const at = this.kept().at, soon = momentOf(now), made = isMoment(at) && at > soon ? at : soon;
      if (typeof file === "string") return this.wrong(file);
      if (!key) return this.wrong("the key at home can't be read");
      const text = Buffer.from(file).toString("utf8"), age = held ? now - Date.parse(held.made) : Infinity;
      // Kept until a list is sent, or a change seen beside a list that can't be used would wait for the hourly one.
      this.moved = this.workouts(text) || this.moved;
      if (!this.moved && text === this.text && held && held.made >= at && age < AGAIN_MS && age >= -AHEAD_MS && !!held.acts === acts) { this.readable(); return this.over(); }
      const list = listOf(text, key, made, acts);
      if (typeof list === "string") return this.wrong(list);
      if (this.moves) list.moves = this.moves;
      const c = asSent(list);
      // The site is never told his list is empty when all of it is wrong.
      if (list.things.length && !c.list.things.length) return this.wrong(`nothing in it can be used: ${c.left[0]}`);
      const left = [...c.off, ...c.left], { things, duties } = c.list;
      this.readable();
      // Suddenly empty, or less than half of what it was: the same things twice running, whatever their words, before it
      // goes. One that has others at every look never does: past LATE_MS he is told, and the good one stays.
      const [t, d] = held ? [held.things.length, held.duties.length] : this.d.store.calendarFor()?.had ?? [this.kept().none ? 0 : 1, 0];
      const less = things.length * 2 < t || duties.length * 2 < d, which = JSON.stringify([things.map((x) => x.k).sort(), duties.length]);
      if (less && which !== short) {
        if (!short) this.log("the record's list is much shorter: it goes if the next look finds the same");
        this.short = which;
        if (left.length) this.leftOut(left, c.odd);
        return this.unusable(now);
      }
      this.over();
      if (less) this.d.tell?.(`The list of his open things on his site is much shorter now: ${things.length} things and ${duties.length} duties, from ${t} and ${d}. ${LIFE_FILE} in the record said so twice running. If that isn't meant, put back what is gone.`);
      this.leftOut(left, c.odd);
      this.text = text; this.days = c.list; this.moved = false;
      void this.send();
    } catch { this.wrong("an error of its own"); }
  }
  // Whether they changed since the last look. Trouble with the log is never trouble with the list: seen twice, the site is
  // sent none, so it says its history isn't there, and Cain is told once.
  private workouts(text: string): boolean {
    let got: Moves | string | null | undefined, tz: string;
    try { tz = (JSON.parse(text) as { tz: string }).tz; new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { return false; } // the list's own fault, said below
    let had = this.d.had?.() ?? false;
    try {
      // The site took the last list, so what was in it was sent.
      const k = this.kept();
      if (!had && this.days?.moves && k.n && k.at === this.days.made) { had = true; this.d.mark?.(); }
    } catch { /* noted at the next look */ }
    try { got = this.d.moves?.(tz); } catch { got = "an error of its own"; }
    // No log is no fault until they were once sent: then its folder is gone, or the copy is being changed.
    if (got === null && had) got = "its folder is missing";
    if (typeof got === "string") {
      const again = this.gap === got || this.movesAt === `!${got}`;
      this.gap = got;
      if (!again) return false;
      if (this.movesAt !== `!${got}`) {
        this.log(`the record's training log isn't sent: ${got}`);
        this.d.tell?.(`His site shows no workout history: the training log in the record (${MOVES_DIR}) can't be used (${got}). ${RIGHT}`);
      }
    } else this.gap = "";
    const at = typeof got === "string" ? `!${got}` : got ? JSON.stringify(got) : "";
    if (at === this.movesAt) return false;
    this.movesAt = at;
    this.moves = typeof got === "object" ? got : null;
    return true;
  }
  // It can be read: the next fault is a new one.
  private readable(): void {
    this.fault = "";
    if (this.told.startsWith("!")) { this.told = ""; this.log("the record's list can be read again"); }
  }
  private isLate(): boolean { return this.since !== null && this.d.now() - this.since >= LATE_MS; }
  // No list goes: since when, and he is told once it is late.
  private unusable(now: number): void {
    this.since = Math.min(this.since ?? now, now);
    // The sender's own alarm (a removed device may still look) keeps its place, and this one follows it.
    if (!this.out && this.isLate() && !this.stands()) { this.out = this.ends = true; this.d.alarm(LIFE_BROKEN); }
  }
  private over(): void {
    // The sender's own ends when it sends, and so does one from before a start, but where the site holds nothing to replace.
    const ends = (this.ends || (this.first && this.kept().none)) && !this.stands();
    this.since = null; this.out = this.ends = this.first = false;
    if (ends) this.d.clearAlarm();
  }
  private wrong(what: string): void {
    const now = this.d.now();
    if (what === NONE && this.kept().none) { what += " yet"; this.over(); }
    else this.unusable(now);
    if (this.fault !== what) { this.fault = what; return; }
    if (this.told === `!${what}`) return;
    this.told = `!${what}`;
    this.log(`the record's list isn't sent: ${what}`);
    if (this.since !== null) this.d.tell?.(`His open things on his site stay as they were: no list can be made from ${LIFE_FILE} in the record (${what}). ${RIGHT}`);
  }
  // Said once for each set of them.
  private leftOut(left: string[], odd: string[]): void {
    const few = (l: string[], how: string) => (l.length ? `${l.length} ${how}: ${l.slice(0, 5).join("; ")}${l.length > 5 ? "; and more" : ""}` : "");
    const gone = few(left, "left out"), rows = odd.filter((o) => o.includes("]: row: ")), two = few(odd.filter((o) => !rows.includes(o)), "at odds with its own step");
    const same = few(rows, "on a row another has"), what = [gone, two, same].filter(Boolean).join(". ");
    if (what === this.told) return;
    this.told = what;
    if (!what) return;
    this.log(what);
    this.d.tell?.([gone && `His site shows his open things without some parts that ${LIFE_FILE} in the record has wrong (${gone}).`,
      two && `Whose move it is goes by the step that is on, and ${LIFE_FILE} in the record says someone else on the thing itself (${two}).`,
      same && `Two things in ${LIFE_FILE} in the record say they are one row of the board, and the first one open stands for it (${same}).`, RIGHT].filter(Boolean).join(" "));
  }
}
