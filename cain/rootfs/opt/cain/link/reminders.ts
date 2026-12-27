// Reminders on his phone, the link's part that sends (surface/shared/moments.ts has what goes up and how; due.ts when each
// is due). His site gets a signed list of bare minutes, when to alert and when the event starts, for the next 7 days: with
// each new calendar (calendar.ts) and once an hour. Due minutes go by the site's clock, waits by a steady one, neither by
// the Pi's own.
//
// The switch is the App's site_reminders option: off (as it ships) or dry (the site gets the minutes and sends no
// reminder; here they are counted). `on` isn't there yet, nor what only it needs. A choice counts from the App's next
// start: only then does Home Assistant write the options file. It is read each turn all the same. The last choice read
// stands while it can't be; before the first the switch is neither, and nothing goes. One word is on disk
// (reminders-told), what the site last said of the switch, kept by moments.ts's LinkStep, which every list goes through.
// One clock says how long what should have gone hasn't, whatever the reason: after LATE_MS Cain gets a line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPlainObject } from "../surface/shared/canonical";
import type { DayEvent, DaysAhead } from "../surface/shared/calendar";
import { type Due, dueOf } from "../surface/shared/due";
import { AGAIN_MIN, dueNow, hears, isAnswer, LinkStep, minuteOf, type Moments, MOMENTS_PATH, momentsBytes, momentsOf } from "../surface/shared/moments";
import { type SignedMoments, siteNow, skewed, type State, stuck, type WordDisk } from "../surface/shared/moments";
import { writeSynced } from "./auth";
import type { Signer } from "./calendar";
import type { Tokens } from "./site";

// Of the App's options as read; null: they couldn't be. Options without this one, or with a word it doesn't have, say off.
export const reminderState = (options: unknown): State | null => (!isPlainObject(options) ? null : options.site_reminders === "dry" ? "dry" : "off");
export const TICK_MS = 5_000;
const MIN = 60_000, WAIT_MS = 15_000, RETRY_MS = 15_000, RETRY_MAX_MS = 5 * MIN;
const ANEW_MAX = 4; // lists in one turn
export const NONE_MS = 30 * MIN; // with no reminder settings: twice as long as the calendar App takes to send its days
export const LATE_MS = 10 * MIN;

export interface RemindersDeps {
  host: string;
  dir: string;                                     // the link's own folder
  now: () => number;
  steady: () => number;                            // milliseconds of a clock that nothing sets
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  signer: () => Signer | null;
  state: () => State | null;                       // null: the options can't be read now
  log: (line: string) => void;
  health: (line: string) => void;                  // a line for Cain; one that throws is said again
}
const LOG = 'The Cain App\'s log has the lines ("reminders:"); log a Build item with what they say.';
export const STUCK = "the number is the highest there is, so only off gets through until the site's store is emptied";
export const NO_OPTIONS = "the App's options can't be read, so his choice isn't known";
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
  private state: State | null = null;              // the last choice read
  private fresh = true;                            // a list is to go: new days, or none sent yet
  private tried = 0;                               // when the last one went, by the steady clock
  private fails = 0;                               // tries since the site last took one
  private why: string | null = null;               // why the last wasn't taken
  private refused = false;                         // for what it is: another at once would be refused too
  private since: number | null = null;             // the one clock: since when what should be there isn't
  private owed = false;                            // Cain was told, and not yet that it goes again
  private skew = false;                            // the Pi's clock is off
  private began: number;                           // when this run did, by the steady clock
  private over = new Set<string>();                // in a dry run: the pairs counted, or from before it
  private count = 0;
  private day = "";
  private open = new Map<string, boolean>();       // what is wrong now; true once Cain was told
  private busy: Promise<void> | null = null;
  constructor(private d: RemindersDeps) { this.began = d.steady(); }
  private log(line: string) { this.d.log(`[cain] link: reminders: ${line}`); }

  // The days the calendar's own upload took; never throws. Days without his reminder settings (Harness couldn't read them) don't empty the site's list: each event keeps its own.
  take(days: DaysAhead): void {
    this.part("the days", () => {
      const lacks = days.read.alerts == null, minutes = lacks ? this.minutes : new Map(days.events.map((e) => [e.k, e.a]));
      if (!minutes) return;
      this.due = dueOf(lacks ? days.events.map((e) => ({ ...e, a: minutes.get(e.k) })) : days.events);
      Object.assign(this, { minutes, lacks, tz: days.tz });
      if (this.state !== "off") this.fresh = true;
    });
    void this.tick();
  }
  idle = async () => { await this.busy; };
  // Every few seconds. Never two at once, never throws.
  tick(): Promise<void> {
    this.busy ??= this.turn().then(() => { this.open.delete("turn"); }, () => this.own("turn")).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async turn(): Promise<void> {
    const state = this.d.state() ?? this.state;
    if (state !== this.state) Object.assign(this, { state, fresh: true, fails: 0, why: null });
    if (state) {
      this.run ??= new LinkStep(this.disk, state, this.d.steady());
      this.run.turn(state, this.d.steady());       // a file that can be read again is read
      this.part("the day's count", () => this.daily(state, this.run!));
      try { await this.list(state, this.run); } catch { this.failed("an error of its own"); }
    }
    const t = this.d.steady(), dry = state === "dry", why = !state ? NO_OPTIONS : this.why ?? (this.run!.kept ? null : NO_WORD);
    this.part("its clock", () => {
      if (!why) this.since = null;
      else if (this.since === null) { this.since = t; this.open.delete("late"); }
      if (why && t - this.since! >= LATE_MS) { this.say("late", true, lateLine(why)); this.owed = true; }
      // With no settings yet nothing is to go, so nothing has gone again either.
      if (!why && this.owed && !(dry && !this.minutes)) { this.d.health(STEP_LINE); this.owed = false; }
    });
    this.part("the settings", () => this.say("none", dry && !this.minutes && t - this.began >= NONE_MS, NONE_LINE));
    this.part("the minutes", () => this.say("lacks", dry && this.lacks, MINUTES_LINE));
    this.part("home's clock", () => this.say("skew", this.skew, CLOCK_LINE));
  }
  // Each on its own: none that throws stops another. Cain hears once each time one begins to.
  private part(name: string, f: () => void): void {
    try { f(); this.open.delete(name); } catch { this.own(name); }
  }
  private own(name: string): void {
    try { this.say(name, true, OWN_LINE(name)); } catch { /* the log has it, and it is said again */ }
  }
  // A line for Cain, once each time `is` begins; told when health() has come back.
  private say(what: string, is: boolean, line: string): void {
    if (!is) { this.open.delete(what); return; }
    if (!this.open.has(what)) { this.open.set(what, false); this.log(line.replace(` ${LOG}`, "")); }
    if (this.open.get(what)) return;
    this.d.health(line); this.open.set(what, true);
  }
  private get disk(): WordDisk {
    const file = join(this.d.dir, "reminders-told");
    const read = () => { try { return readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; } };
    return { read, write: (word) => writeSynced(file, word) };
  }

  // Sends what is true now when something changed or an hour went by. One that wasn't taken is followed by another at the
  // next tick, then after 15 seconds and slower, to each 5 minutes. No dry list goes until this run has read his reminder
  // settings: it would empty the site's. Off always may.
  private async list(state: State, step: LinkStep): Promise<void> {
    if (state !== "off" && !this.minutes) return;
    const again = this.refused || !this.fails ? AGAIN_MIN * MIN : this.fails === 1 ? 0 : Math.min(RETRY_MS * 2 ** Math.min(this.fails - 2, 9), RETRY_MAX_MS);
    // New days don't hurry a site that doesn't answer; one that refused the last list has them at once.
    if (!(this.fresh && (!this.fails || this.refused)) && this.d.steady() - this.tried < again) return;
    for (let i = 1; ; i++) {
      this.fresh = false; this.tried = this.d.steady();
      const signer = this.d.signer(), sent = signer && step.next(this.due, this.d.steady());
      const r = !signer ? "the signing key can't be read" : !sent ? NO_WORD : await this.put(sent, signer);
      const { status, body } = typeof r === "string" ? { status: 0, body: null } : r;
      // An answer has no version of its own yet; one that names another than 1 is none.
      const own = [200, 400, 409].includes(status), other = own && (body?.v ?? 1) !== 1;
      const a = sent && own && !other && isAnswer(body) && step.answered(sent, body, this.d.steady()) ? body : null;
      if (a) this.skew = skewed(a, this.d.now());
      // Off, and a site from before reminders has none to end: its Worker's "not found", exactly that, is taken for done
      // unless something here says they may be on there. It is the one reply read that isn't the contract's own.
      const none = state === "off" && status === 404 && hears(state, step.known) === "cain" && JSON.stringify(body) === '{"error":"not found"}';
      if (none || (a && !a.error && step.known.word === state)) {
        if (this.why) this.log("it goes again");
        this.why = null; this.fails = 0;
        return;
      }
      // It was for another store, or not newer: another goes at once, with what is true by then, but only so many.
      const full = status === 409 && !!a && stuck(a) && state !== "off", anew = !!a && status === 409 && !full;
      if (anew && i < ANEW_MAX) continue;
      if (anew && !this.fails) this.fails = 1;     // it had its second try
      this.failed(full ? STUCK : typeof r === "string" ? r : anew ? `it said ${ANEW_MAX} times that one isn't newer, or is for another store`
        : other ? "its answer is of another version" : status === 200 && a ? `it says the switch is ${a.state}` : `status ${status}`, full || (!!a && status === 400));
      return;
    }
  }
  private failed(why: string, refused = false): void {
    if (why !== this.why) this.log(`the list wasn't taken (${why}); trying again`);
    this.why = why; this.refused = refused; this.fails++;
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

  private put(list: Moments, signer: Signer): Promise<Reply> {
    const body: SignedMoments = { list, key_id: signer.key_id, sig: signer.sign(momentsBytes(list, signer.key_id)) };
    return this.ask(MOMENTS_PATH, { method: "PUT", body: JSON.stringify(body) });
  }
  private async ask(path: string, init: RequestInit): Promise<Reply> {
    const t = this.d.tokens();
    if (!t) return "the site's tokens aren't set up";
    try {
      const r = await this.d.fetch(`https://${this.d.host}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(WAIT_MS),
        headers: { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token, "content-type": "application/json" } });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch { return "no answer"; }
  }
}
