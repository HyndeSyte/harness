// Reminders on his phone, the link's part that sends (surface/shared/moments.ts has what goes up and how; due.ts when each
// is due). His site gets a signed list of bare minutes, when to alert and when the event starts, for the next 7 days: with
// each new calendar (calendar.ts) and once an hour. Due minutes go by the site's clock, waits by a steady one, neither by
// the Pi's own.
//
// The switch is the App's site_reminders option: off (as it ships) or dry (the site gets the minutes and sends no
// reminder; here they are counted). `on` isn't there yet, nor what only it needs. A change of the option restarts the App, so one word is on disk, what the site last said of the switch
// (reminders-told), kept by moments.ts's LinkStep, which every list goes through. No minute is, nor in the log.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DayEvent, DaysAhead } from "../surface/shared/calendar";
import { type Due, dueOf } from "../surface/shared/due";
import { AGAIN_MIN, dueNow, hears, isAnswer, LinkStep, minuteOf, type Moments, MOMENTS_PATH, momentsBytes, momentsOf, type SignedMoments, siteNow, skewed, type State, stuck } from "../surface/shared/moments";
import { writeSynced } from "./auth";
import type { Signer } from "./calendar";
import type { Tokens } from "./site";

export const reminderState = (v: unknown): State => (v === "dry" ? v : "off");
export const TICK_MS = 5_000;
const MIN = 60_000, WAIT_MS = 15_000, RETRY_MS = 15_000, RETRY_MAX_MS = 5 * MIN;
const ANEW_MAX = 4; // lists in one turn, each made anew after the site said the last was for another store or not newer
// How long a run goes with no reminder settings before Cain hears: twice as long as the calendar App takes to send its days.
export const NONE_MS = 30 * MIN;

export interface RemindersDeps {
  host: string;
  dir: string;                                     // the link's own folder
  now: () => number;
  steady: () => number;                            // milliseconds of a clock that nothing sets
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  signer: () => Signer | null;
  state: () => State;
  log: (line: string) => void;
  health: (line: string) => void;                  // a line for Cain, once each time it begins
}
const LOG = 'The Cain App\'s log has the lines ("reminders:"); log a Build item with what they say.';
export const refusedLine = (why: string) => `His site refuses the list of when his reminders are due (${why}), so what changes at home doesn't reach it. The link tries again. ${LOG}`;
export const STUCK = "the number is the highest there is, so only off gets through until the site's store is emptied";
export const CLOCK_LINE = `Home's clock is over 2 minutes off the site's. His reminders go by the site's, so none is lost, but what else goes by the clock at home is off too. ${LOG}`;
export const unheardLine = (says: string) => `His reminders switch: ${says}. The site hasn't said so in 2 minutes, and goes on as it was. The link keeps trying. ${LOG}`;
export const HEARD_LINE = "His reminders switch: nothing is open with his site any more.";
export const UNKEPT_LINE = `The App can't read or write its one word on his reminders in its folder, so only off goes to his site. ${LOG}`;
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
  private unsaid = false;                          // Cain was told the site hasn't said the switch
  private bare = false;                            // no settings since the start, and Cain was told
  private fresh = true;                            // a list is to go: new days, or none sent yet
  private tried = 0;                               // when the last one went, by the steady clock
  private fails = 0;                               // tries since the site last took one
  private absent = false;                          // off, and that site has no reminders to end
  private refused = false;                         // for what it is: another at once would be refused too
  private off = false;                             // the Pi's clock is off, and Cain was told
  private unkept = false;                          // the word can't be read or written, and Cain was told
  private began: number;                           // when this run did, by the steady clock
  private over = new Set<number>();                // in a dry run: the minutes counted, or from before it
  private count = 0;
  private day = "";
  private said = new Set<string>();
  private threw = new Set<string>();
  private busy: Promise<void> | null = null;
  constructor(private d: RemindersDeps) { this.began = d.steady(); }
  private log(line: string) { this.d.log(`[cain] link: reminders: ${line}`); }

  // The days the calendar's own upload took, by the same call; never throws.
  // Days without his reminder settings (Harness couldn't read them) don't empty the site's list: each event keeps its own.
  take(days: DaysAhead): void {
    try {
      const { minutes, lacks } = this, on = this.d.state() !== "off";
      this.lacks = days.read.alerts == null;
      if (!this.lacks) this.minutes = new Map(days.events.map((e) => [e.k, e.a]));
      else if (!minutes) return;
      this.tz = days.tz;
      this.due = dueOf(this.lacks ? days.events.map((e) => ({ ...e, a: minutes!.get(e.k) })) : days.events);
      if (on) this.fresh = true;
      if (on && this.lacks && !lacks) this.d.health(MINUTES_LINE);
    } catch { this.own("the days"); }
    void this.tick();
  }
  idle = async () => { await this.busy; };
  // Every few seconds; asks the site nothing unless something is due. Never two at once, never throws.
  tick(): Promise<void> {
    this.busy ??= this.turn().catch(() => this.own("turn")).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async turn(): Promise<void> {
    const state = this.d.state(), t = this.d.steady();
    this.step.turn(state, t);                      // a file that can be read again is read
    // Each on its own: none that throws stops another.
    const part = async (name: string, f: () => unknown) => { try { await f(); } catch { this.own(name); } };
    await part("the day's count", () => this.daily(state));
    await part("the list", () => this.list(state));
    if (this.step.kept === this.unkept) { this.unkept = !this.step.kept; if (this.unkept) this.d.health(UNKEPT_LINE); }
    if (!this.bare && !this.minutes && state !== "off" && t - this.began >= NONE_MS) { this.bare = true; this.d.health(NONE_LINE); }
    const settled = this.absent || state === this.step.known.word;
    if (settled && this.unsaid) { this.unsaid = false; this.d.health(HEARD_LINE); }
    if (!settled && !this.unsaid && this.step.unheard(this.d.steady())) { this.unsaid = true; this.log(`the switch is ${state}, and the site hasn't said so in 2 minutes`); this.d.health(unheardLine(this.step.says())); }
  }
  private own(part: string): void {
    if (this.threw.has(part)) return;
    this.threw.add(part); this.log(`an error of its own (${part})`);
    try { this.d.health(OWN_LINE(part)); } catch { /* the log has it */ }
  }

  // This run of the link by the contract, made at the first turn.
  private get step(): LinkStep {
    const file = join(this.d.dir, "reminders-told");
    const read = () => { try { return readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; } };
    return (this.run ??= new LinkStep({ read, write: (word) => writeSynced(file, word) }, this.d.state(), this.d.steady()));
  }

  // Sends what is true now, when there is a reason to: something changed, or an hour went by. One that wasn't answered is
  // followed by another at the next tick, then after 15 seconds and slower, to each 5 minutes.
  private async list(state: State): Promise<void> {
    const again = this.refused || !this.fails ? AGAIN_MIN * MIN : this.fails === 1 ? 0 : Math.min(RETRY_MS * 2 ** Math.min(this.fails - 2, 9), RETRY_MAX_MS);
    // New days don't hurry a site that doesn't answer; one that refused the last list has them at once.
    if (!(this.fresh && (!this.fails || this.refused)) && this.d.steady() - this.tried < again) return;
    for (let i = 1; ; i++) {
      this.fresh = false; this.tried = this.d.steady();
      const signer = this.d.signer(), sent = signer && this.step.next(this.due, this.d.steady());
      const r = !signer ? "the signing key can't be read" : !sent ? "the word in the App's folder can't be read or written" : await this.put(sent, signer);
      const a = sent && typeof r !== "string" && [200, 400, 409].includes(r.status) && isAnswer(r.body) && this.step.answered(sent, r.body, this.d.steady()) ? r.body : null;
      if (a) this.clock(skewed(a, this.d.now()));
      if (a && !a.error) {
        this.there(false); this.fails = 0; this.refused = false;
        if (this.said.size) { this.said.clear(); this.log("it goes again"); }
        return;
      }
      const status = typeof r === "string" ? 0 : r.status, full = status === 409 && !!a && stuck(a) && state !== "off";
      // It was for another store, or not newer: another goes at once, with what is true by then. Only so many: a site that
      // goes on saying it is waited for as any other that fails.
      const anew = !!a && status === 409 && !full;
      if (anew && i < ANEW_MAX) continue;
      // Off, and a site that takes no list at all and never took another: none is there to end. With no word of off here
      // (a first run), only its Worker's own "not found" says that, and only while nothing says it may be on there.
      const { known } = this.step;
      const none = state === "off" && status === 404 && (known.word === "off" || (hears(state, known) === "cain" && typeof r !== "string" && r.body?.error === "not found"));
      if (status) this.there(none);
      this.refused = none || full || (!!a && status === 400);
      this.fails += anew && !this.fails ? 2 : 1;
      if (none) return;
      const why = full ? STUCK : typeof r === "string" ? r : anew ? `it said ${ANEW_MAX} times that one isn't newer, or is for another store` : `status ${status}`;
      if (this.refused || anew) this.once(`the site refused the list (${why})`, () => this.d.health(refusedLine(why)));
      else this.once(`the list didn't go (${why}); trying again`);
      return;
    }
  }
  // Any other answer than that "not found" ends it, and the 2 minutes the site has to say the switch begin there.
  private there(none: boolean): void {
    if (this.absent && !none) this.step.since = this.d.steady();
    this.absent = none;
  }
  private clock(off: boolean): void {
    if (off && !this.off) { this.log("home's clock is over 2 minutes off the site's"); this.d.health(CLOCK_LINE); }
    this.off = off;
  }

  // In a dry run: how many would have gone, one line for each day that had any since the App started. By the site's clock,
  // so from its first answer on; one that came due before this run is the last one's.
  private daily(state: State): void {
    if (state !== "dry" || !this.step.heard) return;
    const now = siteNow(this.step.heard, this.d.steady()), start = minuteOf(now - this.d.steady() + this.began);
    const day = new Intl.DateTimeFormat("en-US", { timeZone: this.tz, month: "short", day: "numeric" }).format(now);
    this.day ||= day;
    for (const [at] of dueNow(momentsOf(this.due, now), now, [])) {
      if (this.over.has(at)) continue;
      this.over.add(at); if (at >= start) this.count++;
    }
    if (day === this.day) return;
    if (this.count) this.log(`${this.day}, dry run: ${this.count} would have gone`);
    this.day = day; this.count = 0;
    const old = minuteOf(now) - 2 * 24 * 60;
    for (const at of this.over) if (at < old) this.over.delete(at);
  }
  private once(why: string, then?: () => void): void { if (!this.said.has(why)) { this.said.add(why); this.log(why); then?.(); } }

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
