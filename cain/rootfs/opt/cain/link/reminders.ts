// Reminders on his phone, the link's part that sends (surface/shared/moments.ts has what goes up and how; due.ts when each
// is due). His site gets a signed list of bare minutes, when to alert and when the event starts, for the next 7 days: with
// each new calendar (calendar.ts) and once an hour. Due minutes go by the site's clock, waits by a steady one, neither by
// the Pi's own.
//
// The switch is the App's site_reminders option: off (as it ships) or dry (the site gets the minutes and sends no
// reminder; here they are counted). `on` isn't there yet, nor what only it needs. It is read each turn, and while it can't
// be, or has another value, his choice isn't known and nothing goes. Home Assistant writes the file only when the App
// starts, so a new choice counts from then. One word is on disk (reminders-told), what the site last said of the switch,
// kept by moments.ts's LinkStep, which every list goes through. No word: no list ever went from here.
// One clock says how long what should have gone hasn't, whatever the reason: after LATE_MS Cain gets a line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPlainObject } from "../surface/shared/canonical";
import type { DayEvent, DaysAhead } from "../surface/shared/calendar";
import { type Due, dueOf } from "../surface/shared/due";
import { AGAIN_MIN, dueNow, isAnswer, LinkStep, minuteOf, type Moments, MOMENTS_PATH, momentsBytes, momentsOf } from "../surface/shared/moments";
import { type SignedMoments, siteNow, skewed, type State, stuck, type WordDisk } from "../surface/shared/moments";
import { writeSynced } from "./auth";
import type { Signer } from "./calendar";
import type { Tokens } from "./site";

// Of the App's options as read; null: his choice isn't known. Options without this one say off.
export const reminderState = (options: unknown): State | null =>
  !isPlainObject(options) ? null : options.site_reminders === undefined ? "off" : (["off", "dry"] as const).find((s) => s === options.site_reminders) ?? null;
export const TICK_MS = 5_000;
const MIN = 60_000, WAIT_MS = 15_000, RETRY_MS = 15_000, RETRY_MAX_MS = 5 * MIN;
const ANEW_MAX = 4; // lists in one turn
export const NONE_MS = 30 * MIN; // with no reminder settings: twice as long as the calendar App takes to send its days
export const LATE_MS = 10 * MIN;
export const LINES_MAX = 50; // that wait for Cain; past it the oldest is dropped

export interface RemindersDeps {
  host: string;
  dir: string;                                     // the link's own folder
  now: () => number;
  steady: () => number;                            // milliseconds of a clock that nothing sets
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  signer: () => Signer | null;
  state: () => State | null;                       // null: not known now
  log: (line: string) => void;
  health: (line: string) => void;                  // a line for Cain; one that throws goes again
}
const LOG = 'The Cain App\'s log has the lines ("reminders:"); log a Build item with what they say.';
export const STUCK = "the number is the highest there is, so only off gets through until the site's store is emptied";
export const NO_OPTIONS = "his choice can't be read in the App's options";
export const NO_WORD = "the word in the App's folder can't be read or written";
export const lateLine = (why: string) => `His reminders and his site haven't been in step for 10 minutes (${why}). The site goes on by what it has, and the link keeps trying. ${LOG}`;
export const STEP_LINE = "His reminders and his site are in step again.";
export const CLOCK_LINE = `Home's clock is over 2 minutes off the site's. His reminders go by the site's, so none is lost, but what else goes by the clock at home is off too. ${LOG}`;
export const MINUTES_LINE = `His calendar came without his reminder settings. Each reminder keeps the minutes last read; a new event has none until they are read again. ${LOG}`;
export const NONE_LINE = `No calendar with his reminder settings has come in the half hour since the App started, so none of his reminders is known here. ${LOG}`;
export const OWN_LINE = (part: string) => `An error in the App's own code for his reminders (${part}). Its other parts go on. ${LOG}`;
type Reply = { status: number; body: any } | string; // a string: why there is none

export class Reminders {
  private tz = "UTC";
  private due: Due[] = [];
  private minutes: Map<string, DayEvent["a"]> | null = null; // each event's, as last read in this run
  private lacks = false;                           // the days came without them
  private run: LinkStep | null = null;
  private state: State | null = null;              // the last choice known, only to see that it changed
  private fresh = true;                            // a list is to go: new days, or none sent yet
  private tried = 0;                               // when the last one went, by the steady clock
  private fails = 0;                               // tries since the site last took one
  private why: string | null = null;               // why the last wasn't taken
  private since: number | null = null;             // the one clock: since when what should be there isn't
  private skew = false;                            // the Pi's clock is off
  private began: number;                           // when this run did, by the steady clock
  private over = new Set<string>();                // in a dry run: the pairs counted, or from before it
  private count = 0;
  private day = "";
  private wrong = new Set<string>();               // what is wrong now
  private lines: string[] = [];                    // for Cain, in order; each stays until it went
  private quiet = 0;                               // none goes before then, by the steady clock
  private misses = 0;
  private busy: Promise<void> | null = null;
  private file: string;
  constructor(private d: RemindersDeps) { this.began = d.steady(); this.file = join(d.dir, "reminders-told"); }
  private log(line: string) { this.d.log(`[cain] link: reminders: ${line}`); }

  // The days the calendar's own upload took; never throws. Days without his reminder settings (Harness couldn't read them) don't empty the site's list: each event keeps its own.
  take(days: DaysAhead): void {
    this.part("the days", () => {
      const lacks = days.read.alerts == null, minutes = lacks ? this.minutes : new Map(days.events.map((e) => [e.k, e.a]));
      if (!minutes) return;
      this.due = dueOf(lacks ? days.events.map((e) => ({ ...e, a: minutes.get(e.k) })) : days.events);
      Object.assign(this, { minutes, lacks, tz: days.tz, fresh: true });
    });
    void this.tick();
  }
  idle = async () => { await this.busy; };
  // Every few seconds. Never two at once, never throws.
  tick(): Promise<void> {
    this.busy ??= this.turn().then(() => this.is("turn", false), () => this.is("turn", true, OWN_LINE("turn"))).finally(() => { this.tell(); this.busy = null; });
    return this.busy;
  }
  private async turn(): Promise<void> {
    const state = this.d.state(); let why: string | null = NO_OPTIONS;
    if (state) {
      if (state !== this.state) Object.assign(this, { state, fresh: true, fails: 0, why: null });
      const run = (this.run ??= new LinkStep(this.disk, state, this.d.steady()));
      run.turn(state, this.d.steady());            // a file that can be read again is read
      this.part("the day's count", () => this.daily(state, run));
      try { await this.list(state, run); } catch { this.failed("an error of its own"); }
      why = this.why ?? (run.kept ? null : NO_WORD);
    }
    const t = this.d.steady(), bare = state === "dry" && !this.minutes;
    if (why) this.since ??= t; else this.since = null;
    // The end of one that was told waits for a list that was taken: with no settings yet none goes.
    if (why ? t - this.since! >= LATE_MS : !bare) this.is("late", !!why, lateLine(why ?? ""), STEP_LINE);
    if (state) {
      this.is("none", bare && t - this.began >= NONE_MS, NONE_LINE);
      this.is("lacks", state === "dry" && this.lacks, MINUTES_LINE);
    }
    this.is("skew", this.skew, CLOCK_LINE);
  }
  private part(name: string, f: () => void): void {
    try { f(); this.is(name, false); } catch { this.is(name, true, OWN_LINE(name)); }
  }
  // A line for Cain each time something begins to be wrong, and of some when it ends.
  private is(what: string, now: boolean, begins = "", ends = ""): void {
    if (now === this.wrong.has(what)) return;
    if (now) this.wrong.add(what); else this.wrong.delete(what);
    const line = now ? begins : ends;
    if (line) { this.log(line.replace(` ${LOG}`, "")); this.lines = [...this.lines, line].slice(-LINES_MAX); }
  }
  private tell(): void {
    if (this.d.steady() < this.quiet) return;
    // One that throws stays the first. It may have landed all the same, so it goes again after a minute, then slower, to 30.
    try { for (; this.lines.length; this.misses = 0) { this.d.health(this.lines[0]); this.lines.shift(); } } catch { this.quiet = this.d.steady() + Math.min(2 ** this.misses++, 30) * MIN; }
  }
  // The word on disk. Only a file that isn't there is none: any other failure throws, and says nothing of what is there.
  private disk: WordDisk = {
    read: () => { try { return readFileSync(this.file, "utf8"); } catch (e) { if ((e as { code?: string }).code === "ENOENT") return null; throw e; } },
    write: (word) => writeSynced(this.file, word),
  };
  private none(): boolean { try { return this.disk.read() === null; } catch { return false; } }
  // Before the first list from here: LinkStep takes no word for "-", so an off wouldn't know there is one to end.
  private marked(): boolean {
    try { if (this.none()) this.disk.write("-"); return true; } catch { return false; }
  }

  // Sends what is true now when something changed or, in a dry run, an hour went by. One that wasn't taken is followed by
  // another at the next tick, then after 15 seconds and slower, to each 5 minutes. No dry list goes until this run has read
  // his reminder settings: it would empty the site's. Off goes only when there is a list to end, or the word can't say so.
  private async list(state: State, step: LinkStep): Promise<void> {
    if (state === "off" && (step.known.word === "off" || this.none())) { this.why = null; return; }
    if (state !== "off" && !this.minutes) return;
    const again = !this.fails ? AGAIN_MIN * MIN : this.fails === 1 ? 0 : Math.min(RETRY_MS * 2 ** Math.min(this.fails - 2, 9), RETRY_MAX_MS);
    // New days don't hurry a site that didn't take the last.
    if (!(this.fresh && !this.fails) && this.d.steady() - this.tried < again) return;
    for (let i = 1; ; i++) {
      this.fresh = false; this.tried = this.d.steady();
      const signer = this.d.signer(), tokens = this.d.tokens(), sent = signer && tokens && this.marked() && step.next(this.due, this.d.steady());
      const r = !signer ? "the signing key can't be read" : !tokens ? "the site's tokens aren't set up" : !sent ? NO_WORD : await this.put(sent, signer, tokens);
      const { status, body } = typeof r === "string" ? { status: 0, body: null } : r;
      // An answer has no version of its own yet; one that names another than 1 is none.
      const own = [200, 400, 409].includes(status), other = own && (body?.v ?? 1) !== 1;
      const a = sent && own && !other && isAnswer(body) && step.answered(sent, body, this.d.steady()) ? body : null;
      if (a) this.skew = skewed(a, this.d.now());
      if (a && !a.error && step.known.word === state) {
        if (this.why) this.log("it goes again");
        this.why = null; this.fails = 0;
        return;
      }
      // It was for another store, or not newer: another goes at once, with what is true by then, but only so many.
      const full = status === 409 && !!a && stuck(a) && state !== "off", anew = !!a && status === 409 && !full;
      if (anew && i < ANEW_MAX) continue;
      this.failed(full ? STUCK : typeof r === "string" ? r : anew ? `it said ${ANEW_MAX} times that one isn't newer, or is for another store`
        : other ? "its answer is of another version" : status === 200 && a ? `it says the switch is ${a.state}` : `status ${status}`);
      return;
    }
  }
  private failed(why: string): void {
    if (why !== this.why) this.log(`the list wasn't taken (${why}); trying again`);
    this.why = why; this.fails++;
  }

  // In a dry run: how many would have gone, one line for each day that had any. By the site's clock, so from its first
  // answer on; one that came due before this run is the last one's.
  private daily(state: State, { heard }: LinkStep): void {
    if (state !== "dry" || !heard) return;
    const now = siteNow(heard, this.d.steady()), start = minuteOf(now - this.d.steady() + this.began);
    const day = new Intl.DateTimeFormat("en-US", { timeZone: this.tz, month: "short", day: "numeric" }).format(now);
    if (day !== this.day) {
      if (this.count) this.log(`${this.day}, dry run: ${this.count} would have gone`);
      this.day = day; this.count = 0;
      for (const pair of this.over) if (parseInt(pair) < minuteOf(now) - 2 * 24 * 60) this.over.delete(pair);
    }
    for (const pair of dueNow(momentsOf(this.due, now), now, [])) {
      if (this.over.has(`${pair}`)) continue;
      this.over.add(`${pair}`); if (pair[0] >= start) this.count++;
    }
  }

  private async put(list: Moments, signer: Signer, t: Tokens): Promise<Reply> {
    const body: SignedMoments = { list, key_id: signer.key_id, sig: signer.sign(momentsBytes(list, signer.key_id)) };
    try {
      const r = await this.d.fetch(`https://${this.d.host}${MOMENTS_PATH}`, { method: "PUT", body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(WAIT_MS),
        headers: { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token, "content-type": "application/json" } });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch { return "no answer"; }
  }
}
