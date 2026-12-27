// Reminders on his phone, the link's part (surface/shared/moments.ts has what goes up and how; due.ts when each is due).
// The site gets a signed list of bare minutes, when to alert and when the event starts, for the next 7 days: with each
// new calendar (calendar.ts), once an hour, and each minute while a reminder waits to be said fired. To a site that keeps
// no list they come only while home is up. Due minutes go by the site's clock, waits by a steady one, neither by the Pi's own.
// When the site says no device has shown one 3 minutes on, one alert goes by the home route: his calendar's minutes are no
// use if a phone quietly stopped taking them. It says when to leave, or when the event is, and never which. A site that
// can't be asked is asked each minute, and after 5 he gets one alert for the whole outage.
//
// The switch is the App's site_reminders option: off (as it ships), dry (counted, nothing sent), on. The site goes on by
// what it has while it can't be reached, so off isn't off until it says so: after 2 minutes without that Cain gets a line,
// and for off he gets an alert (notice.sh, reminders-off), ended by the site's answer; but no alert when
// nothing here says reminders may be on there. A change of the option restarts the
// App, so one word is on disk, what the site last said of the switch (reminders-told), kept by moments.ts's LinkStep,
// which every list goes through. No minute is, nor in the log; notice.sh keeps none of a miss.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DaysAhead } from "../surface/shared/calendar";
import { DRIVE_BACK, type Due, dueOf } from "../surface/shared/due";
import { AGAIN_MIN, dueNow, hears, isAnswer, LinkStep, minuteOf, type Moments, MOMENTS_PATH, momentsBytes, momentsOf, remindOf, SHOWN_PATH, type ShownRow, type SignedMoments, siteNow, skewed, type State, stuck, waiting } from "../surface/shared/moments";
import { writeSynced } from "./auth";
import type { Signer } from "./calendar";
import type { Tokens } from "./site";

export const reminderState = (v: unknown): State => (v === "on" || v === "dry" ? v : "off");
export const TICK_MS = 5_000;
export const MISS_MS = 3 * 60_000;
// The first: over a router's restart, and short enough that he may still have time before he leaves.
const BLIND_MS = 5 * 60_000, CHECK_MS = 60_000, HANDOFF_MS = 10 * 60_000;
const MIN = 60_000, WAIT_MS = 15_000, RETRY_MS = 15_000, RETRY_MAX_MS = 5 * MIN;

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
  miss: (text: string) => boolean;                 // the one alert (notice.sh, site-reminder). False: nobody took it, for sure
  // His one alert on them all (notice.sh): off isn't off yet, on can't work, or the site can't be asked; "" ends it, and
  // "switch" only one that isn't of the switch as it is now. False: not taken.
  alert: (what: Said | "switch", state: State) => boolean;
  turned: () => void;                              // `on` is another than it was, or this run began
  health: (line: string) => void;                  // a line for Cain, once each time it begins
}
const LOG = 'The Cain App\'s log has the lines ("reminders:"); log a Build item with what they say.';
export const refusedLine = (why: string) => `His site refuses the list of when his reminders are due (${why}), so what changes at home doesn't reach it. The link tries again each hour. ${LOG}`;
export const STUCK = "the number is the highest there is, so only off gets through until the site's store is emptied";
export const CLOCK_LINE = `Home's clock is over 2 minutes off the site's. His reminders go by the site's, so none is lost, but what else goes by the clock at home is off too. ${LOG}`;
export const unheardLine = (says: string) => `His reminders switch: ${says}. The site hasn't said so in 2 minutes, and goes on as it was. The link keeps trying. ${LOG}`;
export const UNKEPT_LINE = `The App can't read or write its one word on his reminders in its folder, so it sends no list that could turn them on; off still goes. ${LOG}`;
export const BLIND_LINE = `His site can't be asked whether his reminders were shown, so some may not reach his phone. The link asks each minute, and he was told once. ${LOG}`;
export const CLEAR_LINE = `An old alert on his reminders couldn't be ended (notice.sh), so it may still stand. It is tried again, less and less often. ${LOG}`;
export const MINUTES_LINE = `His calendar came without his reminder settings. Each reminder keeps the minutes last read; a new event has none until they are read again. ${LOG}`;
export const HEARD_LINE = "His reminders switch: the site has it now.";
const none = () => ({ due: 0, shown: 0, late: 0, missed: 0, unknown: 0 });
const isRow = (r: any): r is ShownRow => !!r && Number.isSafeInteger(r.m) && Number.isSafeInteger(r.at) && typeof r.late === "boolean";
type Said = "off" | "stuck" | "blind" | "";
type Reply = { status: number; body: any } | string; // a string: why there is none

export class Reminders {
  private days: DaysAhead | null = null;
  private due: Due[] = [];
  private minutes: Map<string, DayEvent["a"]> | null = null; // each event's, as last read in this run
  private lacks = false;                           // the days came without them
  private run: LinkStep | null = null;
  private had: boolean | null = null;              // `on` as last told
  private holds = false;                           // it keeps the list it took last; not so until it has said it
  private unsaid: State | "" = "";                 // the state Cain was told isn't heard
  private alert: Said | null = null;               // his that stands; null: another run's may
  private changed = true;                          // one of another state may stand
  private untaken = new Map<string, { n: number; from: number }>(); // an alert notice.sh didn't take: how often, and tried again from when
  private fresh = true;                            // a list is to go: new days, a new state, or none sent yet
  private tried = 0;                               // when the last one went, by the steady clock
  private sent = 0;                                // and its minute, by the site's
  private fails = 0;                               // tries since the site last took one
  private absent = false;                          // off, and that site has no reminders to end
  private refused = false;                         // for what it is: another at once would be refused too
  private off = false;                             // the Pi's clock is off, and Cain was told
  private unkept = false;                          // the word can't be read or written, and Cain was told
  private astray = 0;                              // drives that don't end where their events start, as last logged
  private began: number;                           // when this run did, by the steady clock
  private before = true;                           // what came due before this run is still to be set aside
  // A reminder's minute; since when a device should have shown it; whether it had its one extra minute; since when nobody
  // took its miss; and whether an outage alert stood for it.
  private watch = new Map<number, { since: number; extra?: boolean; lost?: number; told?: boolean }>();
  // The site: the first check that failed, until two in a row went well; how many did; and whether he is to know.
  private blind: number | null = null;
  private good = 0;
  private out = false;
  private seen = Infinity;                         // the minute `notice` last looked at
  private look = 0;                                // it is asked again from here
  private over = new Set<number>();                // the minutes settled: shown, told, or passed while not on
  private count = none();
  private day = "";
  private said = new Set<string>();
  private busy: Promise<void> | null = null;
  constructor(private d: RemindersDeps) { this.began = d.steady(); }
  private log(line: string) { this.d.log(`[cain] link: reminders: ${line}`); }
  // The site's time; the Pi's own while the site hasn't been heard.
  private time = () => (this.step.heard ? siteNow(this.step.heard, this.d.steady()) : this.d.now());

  // Reminders are on: the site has said so in this run. What he set may not be there yet.
  get on(): boolean { return remindOf(this.step.known); }

  // The days the calendar's own upload took, by the same call.
  // Days without his reminder settings (Harness couldn't read them) don't empty the site's list: each event keeps its own.
  // With none read in this run there is no calendar yet.
  take(days: DaysAhead): void {
    const { minutes, lacks } = this;
    this.lacks = days.read.alerts == null;
    if (!this.lacks) this.minutes = new Map(days.events.map((e) => [e.k, e.a]));
    else if (!minutes) return;
    else {
      if (!lacks && this.d.state() === "on") this.d.health(MINUTES_LINE);
      days = { ...days, events: days.events.map((e) => ({ ...e, a: minutes.get(e.k) })) };
    }
    this.days = days;
    this.due = dueOf(days.events);
    const astray = this.strays(days.events);
    if (astray && astray !== this.astray) this.log(`${astray} drive${astray > 1 ? "s don't end where their events start" : " doesn't end where its event starts"}: left behind by a move, or he is early`);
    this.astray = astray;
    if (this.d.state() !== "off") this.fresh = true;
    void this.tick();
  }
  // Drives there of an event with a reminder that end at another minute than its start (due.ts says what each still counts for).
  private strays(events: DaysAhead["events"]): number {
    const starts = new Map(this.due.map((d) => [d.key, d.start]));
    return events.filter((d) => d.c === "drive" && d.o && d.t !== DRIVE_BACK && starts.has(d.o) && minuteOf(Date.parse(d.e)) !== starts.get(d.o)).length;
  }
  idle = async () => { await this.busy; };
  // Every few seconds; asks the site nothing unless something is due. Never two at once, never throws.
  tick(): Promise<void> {
    this.busy ??= this.turn().catch(() => this.once("an error of its own")).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async turn(): Promise<void> {
    const state = this.d.state();
    if (this.step.turn(state, this.d.steady())) { this.fresh = this.changed = true; this.alert = this.blind = null; this.out = false; this.watch.clear(); }
    // Each on its own: none that throws stops another.
    const own = async (f: () => unknown) => { try { await f(); } catch { this.once("an error of its own"); } };
    await own(() => this.daily(state));
    await own(() => this.notice(state));
    await own(() => this.list());
    if (this.step.kept === this.unkept) { this.unkept = !this.step.kept; if (this.unkept) this.d.health(UNKEPT_LINE); }
    if (this.on !== this.had) { this.had = this.on; this.d.turned(); }
    if (state === "on") await own(() => this.misses());
    await own(() => this.heed(state));
  }

  // This run of the link by the contract, made at the first turn.
  private get step(): LinkStep {
    const file = join(this.d.dir, "reminders-told");
    const read = () => { try { return readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; } };
    return (this.run ??= new LinkStep({ read, write: (word) => writeSynced(file, word) }, this.d.state(), this.d.steady()));
  }
  private heed(state: State): void {
    const heard = state === this.step.known.word, late = !heard && !this.absent && !(state === "on" && this.lacks && !this.days) && this.step.unheard(this.d.steady());
    if (heard && this.unsaid) { this.unsaid = ""; this.log("the site has the switch as it is now"); this.d.health(HEARD_LINE); }
    if (late && this.unsaid !== state) { this.unsaid = state; this.log(`the switch is ${state}, and the site hasn't said so in 2 minutes`); this.d.health(unheardLine(this.step.says())); }
    // On with a word that can't be kept sends nothing at all: he would wait for reminders that don't come. Either stands
    // until the site has the switch.
    const stands = !heard && (this.alert === "off" || this.alert === "stuck");
    const what = late && hears(state, this.step.known) === "him" ? "off" : late && state === "on" && !this.step.kept ? "stuck" : stands ? this.alert! : this.out ? "blind" : "";
    if (this.changed && this.tell("switch", state)) this.changed = false;
    // Another run's may stand: it ends once the site has said the switch in this one, and what was shown.
    if (what === this.alert || (what === "" && this.alert === null && !(state === "on" ? this.on && this.good > 1 : heard))) return;
    if (!this.tell(what, state)) { if (what) this.alert = null; return; }      // it may stand all the same
    this.alert = what; this.changed = false; if (what === "blind") this.d.health(BLIND_LINE);
  }
  // One not taken is tried again a minute later; an end waits longer each time, to an hour, and holds back no other.
  private tell(what: Said | "switch", state: State): boolean {
    const t = this.d.steady(), end = what === "" || what === "switch", { n, from } = this.untaken.get(what) ?? { n: 0, from: t };
    if (t < from) return false;
    if (this.d.alert(what, state)) { this.untaken.clear(); return true; } // the next one's end starts its waits anew
    this.untaken.set(what, { n: n + 1, from: t + CHECK_MS * (end ? Math.min(2 ** n, 60) : 1) });
    if (!n) this.log("an alert of his wasn't taken; tried again");
    if (end && n === 2) this.d.health(CLEAR_LINE);
    return false;
  }

  // Sends what is true now, when there is a reason to: something changed, an hour went by, or a reminder waits to be said
  // fired. One that wasn't answered is followed by another at once, then within 15 seconds to 5 minutes, and
  // never over 15 seconds while off is still to be heard or a reminder waits.
  private async list(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      const state = this.d.state(), gone = this.d.steady() - this.tried, now = this.time();
      if (state === "on" && !this.days) return;                            // no calendar yet: the site keeps the list it has
      const waits = state === "on" && (this.step.heard ? waiting(this.due, this.step.heard, this.holds, now) : dueNow(momentsOf(this.due, now), now, []).length > 0);
      const again = this.refused || !this.fails ? AGAIN_MIN * MIN : this.fails === 1 ? 0 : Math.min(RETRY_MS * 2 ** Math.min(this.fails - 2, 9), waits || state === "off" ? RETRY_MS : RETRY_MAX_MS);
      if (!this.fresh && gone < again && !(waits && !this.fails && !this.refused && minuteOf(now) !== this.sent)) return;
      this.fresh = false; this.tried = this.d.steady(); this.sent = minuteOf(now);
      const signer = this.d.signer(), sent = signer && this.step.next(this.due, this.d.steady());
      const r = !signer ? "the signing key can't be read" : !sent ? "the word in the App's folder can't be read or written" : await this.put(sent, signer);
      const a = sent && typeof r !== "string" && [200, 400, 409].includes(r.status) && isAnswer(r.body) && this.step.answered(sent, r.body, this.d.steady()) ? r.body : null;
      if (a) this.clock(skewed(a, this.d.now()));
      this.holds = !!a && !a.error && a.holds;
      if (a && !a.error) {
        this.fails = 0; this.refused = false;
        if (this.said.size) { this.said.clear(); this.log("it goes again"); }
        return;
      }
      const status = typeof r === "string" ? 0 : r.status, full = status === 409 && !!a && stuck(a) && state !== "off";
      // It was for another store, or not newer: another goes at once, with what is true by then.
      if (a && status === 409 && !full) { this.fresh = true; continue; }
      // Off, and a site that takes no list at all and never took another: none is there to end. With no word of off here
      // (a first run), only its Worker's own "not found" says that, and only while nothing says it may be on there.
      const { known } = this.step;
      this.absent = state === "off" && status === 404 && (known.word === "off" || (hears(state, known) === "cain" && typeof r !== "string" && r.body?.error === "not found"));
      this.refused = this.absent || full || (!!a && status === 400);
      this.fails++;
      if (this.absent) return;
      const why = full ? STUCK : typeof r === "string" ? r : `status ${status}`;
      if (this.refused) { this.once(`the site refused the list (${why}); the next goes in an hour`, () => this.d.health(refusedLine(why))); return; }
      this.once(`the list didn't go (${why}); trying again`);
    }
  }
  private clock(off: boolean): void {
    if (off && !this.off) { this.log("home's clock is over 2 minutes off the site's"); this.d.health(CLOCK_LINE); }
    this.off = off;
  }

  // The reminders whose minute came: from here 3 minutes to be shown. In a dry run each is only counted. A minute that came
  // before this run is the last one's: a restart asks nothing again of a reminder that is hours old and still of use.
  private notice(state: State): void {
    const now = this.time(), minute = minuteOf(now), from = Math.max(this.seen, minute - 5);
    this.seen = minute;
    if (this.before && this.days) {
      this.before = false;
      for (const [at] of dueNow(momentsOf(this.due, now), now, [])) if (at < minuteOf(now - this.d.steady() + this.began)) this.over.add(at);
    }
    // Also one whose whole time went by in the turn before this one, when calls hung.
    const gone = this.due.filter((d) => d.at > from && d.at <= minute).map((d): [number] => [d.at]);
    if (state !== "off") for (const [at] of [...dueNow(momentsOf(this.due, now), now, []), ...gone]) {
      // On, but the site never said so: that is the switch's own line, not a miss each.
      if (this.watch.has(at) || this.over.has(at) || (state === "on" && this.step.known.word !== "on")) continue;
      this.count.due++;
      if (state === "on") this.watch.set(at, { since: this.d.steady() }); else this.over.add(at);
    }
  }
  // What each answer does in each state is a table in the tests.
  private async misses(): Promise<void> {
    const t = this.d.steady(), ripe = [...this.watch].filter(([, w]) => t - w.since >= MISS_MS);
    if (this.alert === "blind") for (const [, w] of ripe) w.told = true;
    if (t < this.look || (!ripe.length && (this.good > 1 || this.step.known.word !== "on"))) return;
    this.look = t + CHECK_MS;
    const a = await this.ask(`${SHOWN_PATH}?since=${Math.min(minuteOf(this.time()), ...ripe.map(([at]) => at)) - 5}`, { method: "GET" }), now = this.time();
    const rows: ShownRow[] | null = typeof a !== "string" && a.status === 200 && Array.isArray(a.body?.shown) && a.body.shown.every(isRow) ? a.body.shown : null;
    const shaky = this.blind !== null;
    if (rows) { if (++this.good > 1) { this.blind = null; this.out = false; } }
    else { this.good = 0; this.blind ??= t; this.once(`couldn't ask what was shown (${typeof a === "string" ? a : `status ${a.status}`}); asked again each minute`); }
    for (const [at, w] of ripe) {
      const row = rows?.find((r) => r.m === at), these = this.due.filter((d) => d.at === at);
      const settle = (as?: "shown" | "missed" | "unknown") => { this.watch.delete(at); this.over.add(at); if (as) this.count[as]++; };
      if (row) { settle("shown"); if (row.late) this.count.late++; continue; }
      if (!these.length) { settle(); continue; }                           // moved or cancelled since
      // The first start, and the last. One before the first check, or at the reminder's own minute, leaves 8 minutes.
      const ends = these.map((d) => (d.end > at + MISS_MS / MIN ? d.end : at + 8) * MIN), begun = now >= Math.max(...ends), last = now + CHECK_MS + 4 * TICK_MS + 2 * WAIT_MS >= Math.min(...ends);
      if (begun && (w.told || w.lost !== undefined)) { settle(rows || w.lost !== undefined ? "missed" : "unknown"); continue; }
      if (w.lost === undefined) {
        if (!rows) { if (last || t - this.blind! >= BLIND_MS) this.out = true; continue; }
        // After a failure the site may be sending it just now: one minute more, once, and none at the last check.
        if (shaky && !last && !w.extra) { w.extra = true; continue; }
      }
      if (t - (w.lost ??= t) >= HANDOFF_MS || this.d.miss(these.slice(0, 2).map((d) => this.words(d, now)).join(" "))) settle("missed"); else this.once("couldn't raise the alert");
    }
  }
  private words(d: Due, now: number): string {
    try { return this.timed(d, now); } catch { return `An event of yours ${now >= d.start * MIN ? "has started" : "is coming up"}.`; }
  }
  private timed(d: Due, now: number): string {
    const said = (min: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: this.days!.tz, ...o }).format(min * MIN).replace(/\s/g, " ");
    const time = (min: number) => said(min, { hour: "numeric", minute: "2-digit" }), day = (min: number) => said(min, { weekday: "long", month: "short", day: "numeric" });
    const what = `your ${time(d.start)}${day(d.start) === day(minuteOf(now)) ? "" : ` on ${day(d.start)}`}`;
    if (now >= d.start * MIN) return `Your${what.slice(4)} has started.`;
    if (d.leave === null) return `Your${what.slice(4)} is coming up.`;
    return now < d.leave * MIN ? `Leave at ${time(d.leave)} for ${what}.` : `Leave now for ${what}.`;
  }

  // One line for each day that had any: counts only.
  private daily(state: State): void {
    const now = this.time();
    const day = new Intl.DateTimeFormat("en-US", { timeZone: this.days?.tz ?? "UTC", month: "short", day: "numeric" }).format(now);
    if (day === this.day) return;
    const c = this.count;
    if (c.due) this.log(`${this.day}${state === "dry" ? `, dry run: ${c.due} would have gone` : `: ${c.due} due, ${c.shown} shown (${c.late} after its start), ${c.missed} missed${c.unknown ? `, ${c.unknown} not known` : ""}`}`);
    this.day = day; this.count = none();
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
