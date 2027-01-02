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
import { cleanLife, fitLife, LIFE, LIFE_MORE_MAX, LIFE_V, type Life, type LifeParcel, type Moves, sealLife } from "../surface/shared/life";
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
  return { v: LIFE_V, made, tz: f.tz, things, duties: f.duties ?? [], more: f.more ?? 0, ...(acts ? { acts } : {}), ...((f.money ?? null) === null ? {} : { money: f.money }) } as Life;
}

// fault: it can't be used. odd: the session files whose minutes are left out.
export interface MovesSaid { fault: boolean; odd: string[] }
export interface LifeDeps extends SenderDeps {
  read: () => Uint8Array | string;    // readLife
  keep: () => Uint8Array | null;      // the Pi-only key `k` is made with
  moves?: (tz: string, odd: (files: string[]) => void) => Moves | string | null; // moves.ts: his workouts, why they can't be read, or null with no log
  had?: () => boolean;                // whether the site ever took a list with them in it
  mark?: () => void;                  // it did
  said?: () => MovesSaid;             // what Cain was told of that log
  saveSaid?: (s: MovesSaid) => void;
  dropSaid?: () => void;             // so that it reads none told
  tell?: (line: string) => void;      // to Cain, who writes the file
  acts?: () => boolean;               // whether his taps on these are taken (site.ts takesActs): the list says so
}

// How many have steps that the list had no room for. One that came without them, since they can't be read, is in `left` by name.
const unfit = (l: Life) => { const had = new Set(l.things.filter((t) => t.steps).map((t) => t.k)); return fitLife(l).things.filter((t) => t.slim && had.has(t.k)).length; };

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
  private movesAt = "";   // the same as text
  private moved = false;  // they changed since the last list made
  private gaps = 0;       // looks in a row at which the log couldn't be used, whatever the reason
  private wait = false;   // the first list of this run waits for one more look at it
  private toldOf: MovesSaid | null = null; // what Cain was told of the log, this run's own copy
  private unnoted = "";   // what the log says while it can't be written down
  private went = false;   // the site took his workouts in this run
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
      if (this.wait) return;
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
        if (left.length) this.leftOut(left, c.odd, held ? unfit(held) : 0); // of the one that stays
        return this.unusable(now);
      }
      this.over();
      if (less) this.d.tell?.(`The list of his open things on his site is much shorter now: ${things.length} things and ${duties.length} duties, from ${t} and ${d}. ${LIFE_FILE} in the record said so twice running. If that isn't meant, put back what is gone.`);
      this.leftOut(left, c.odd, unfit(c.list));
      this.text = text; this.days = c.list; this.moved = false;
      void this.send();
    } catch { this.wrong("an error of its own"); }
  }
  protected took(days: Life): void { this.noted(days); }
  // Whether the site ever took his workouts, noted as soon as it did, or at the next look when that couldn't be written.
  private noted(days = this.days): boolean {
    try {
      if (this.d.had?.()) return true;
      const k = this.kept();
      if (days?.moves && k.n && k.at === days.made) this.went = true;
      if (this.went) this.d.mark?.();
    } catch { /* not written: this run still knows */ }
    return this.went;
  }
  // Whether they changed since the last look. Trouble with the log is never trouble with the list: at the second look in a row
  // the site is sent none, so it says its history isn't there, and Cain is told, once until the log is read whole again.
  private workouts(text: string): boolean {
    let got: Moves | string | null | undefined, tz: string, odd: string[] = [];
    this.wait = false;
    try { tz = (JSON.parse(text) as { tz: string }).tz; new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { return false; } // the list's own fault, said below
    const had = this.noted();
    try { got = this.d.moves?.(tz, (files) => (odd = files)); } catch { got = "an error of its own"; }
    // No log is no fault until they were once sent: then its folder is gone, or the copy is being changed.
    if (got === null && had) got = "its folder is missing";
    if (typeof got === "string") {
      // After a restart nothing read before stands in for it: the site keeps what it holds for that one look.
      if (++this.gaps === 1) this.wait = had && !this.text;
      if (this.gaps < 2) return false;
      if (this.gaps === 2) this.log(`the record's training log isn't sent: ${got}`);
    } else this.gaps = 0;
    // The history is changed first: no trouble with telling may leave an old one up.
    const moves = typeof got === "string" ? null : (got ?? null), at = moves ? JSON.stringify(moves) : "", changed = at !== this.movesAt;
    this.movesAt = at;
    this.moves = moves;
    if (this.unnoted) this.noteTold({});
    const said = (this.toldOf ??= this.d.said?.() ?? { fault: false, odd: [] });
    if (typeof got === "string") {
      if (!said.fault) this.noteTold({ fault: true }, `His site shows no workout history: the training log in the record (${MOVES_DIR}) can't be used (${got}). ${RIGHT}`);
    } else {
      if (said.fault) this.noteTold({ fault: false });
      if (moves) this.oddMinutes(odd, said.odd);
    }
    return changed;
  }
  // Told first and noted after, so a line that didn't go is owed at the next look. One that went is not said again this run,
  // noted or not. A note that couldn't be written is tried again each look, and the old one is dropped: after a restart a line said
  // twice is better than one kept back by what no longer holds.
  private noteTold(what: Partial<MovesSaid>, line?: string): boolean {
    try { if (line) this.d.tell?.(line); } catch { return false; }
    this.toldOf = { ...this.toldOf!, ...what };
    try { this.d.saveSaid?.(this.toldOf); this.unnoted = ""; } catch {
      let then = "he may be told again";
      try { this.d.dropSaid?.(); } catch { then = "a new fault may go untold"; }
      const line = `what Cain was told of the training log couldn't be noted: after a restart ${then}`;
      if (this.unnoted !== line) this.log(line);
      this.unnoted = line;
    }
    return true;
  }
  // An old one may never be put right, so each file is said once, over a restart too. One put right is forgotten without a word,
  // whether or not a new one can be told: gone wrong again, it is a new one.
  private oddMinutes(odd: string[], told: string[]): void {
    const n = odd.length;
    const still = told.filter((f) => odd.includes(f));
    if (still.length < told.length) this.noteTold({ odd: still });
    if (still.length < n && this.noteTold({ odd }, `On his site ${n} of his workouts ${n === 1 ? "has" : "have"} no minutes: in the training log in the record (${MOVES_DIR}) "Duration (min)" isn't between 0 and 300 there. The rest of the history is right.`))
      this.log(`minutes left out of ${n} in the training log: not between 0 and 300`);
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
  private leftOut(left: string[], odd: string[], slim: number): void {
    const few = (l: string[], how: string) => (l.length ? `${l.length} ${how}: ${l.slice(0, 5).join("; ")}${l.length > 5 ? "; and more" : ""}` : "");
    const gone = few(left, "left out"), rows = odd.filter((o) => o.includes("]: row: ")), two = few(odd.filter((o) => !rows.includes(o)), "at odds with its own step");
    const same = few(rows, "on a row another has"), bare = slim ? `${slim} sent without their steps: the list is too long` : "", what = [gone, two, same, bare].filter(Boolean).join(". ");
    if (what === this.told) return;
    this.told = what;
    if (!what) return;
    this.log(what);
    this.d.tell?.([gone && `His site shows his open things without some parts that ${LIFE_FILE} in the record has wrong (${gone}).`,
      two && `Whose move it is goes by the step that is on, and ${LIFE_FILE} in the record says otherwise on the thing itself (${two}).`,
      same && `Two things in ${LIFE_FILE} in the record say they are one row of the board, and the first one open stands for it (${same}).`,
      bare && `His site has no room for all of his open things (${bare}). Shorten some, or end those that are over.`, RIGHT].filter(Boolean).join(" "));
  }
}
