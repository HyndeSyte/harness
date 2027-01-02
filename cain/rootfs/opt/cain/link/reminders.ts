// Reminders on his phone, the link's part that sends (surface/shared/moments.ts has what goes up and how; due.ts when each
// is due). His site gets a signed list of bare minutes, when to alert and when the event starts, for the next 7 days: with
// each new calendar (calendar.ts), once an hour, and each minute while a reminder waits to be said fired. Due minutes go
// by the site's clock, waits by a steady one, neither by the Pi's own. What a list lacks is called off there, so none is
// made from days in which a calendar of his wasn't read whole lately: the last whole ones stand.
//
// The switch is the App's site_reminders option: off (as it ships), dry (the site gets the minutes and sends no
// reminder; here they are counted) or on. It is read each turn, and while it can't be, or has another value, his choice isn't known and nothing goes. Home
// Assistant writes the file only when the App starts, so a new choice counts from then. A site that keeps no list has no
// alarm of its own: nothing would come while the App starts, and nobody could know. So `on` is refused there: none
// goes as on until the site has said in this run that it keeps one, and after a no it goes as dry. One word is on disk (reminders-told), what the site
// last said of the switch, kept by moments.ts's LinkStep, which every list goes through. No word: no list went
// from here, or the word is lost with its folder, so an off asks the site all the same.
// One clock says how long something has been wrong, whatever the reason: after LATE_MS Cain gets a line.
// He himself hears only of one that won't come or may not have (risk), once for all causes, and when that is over; one that
// his phone hasn't confirmed is told him by itself (shown.ts), while the site may have on.
// Three more files are in the folder only once on was: reminders-well, the last good time (save), reminders-minutes, his
// reminder settings as last read (keep), and reminders-ended (shown.ts). A fourth, reminders-ever, says "never" while no list has gone as on. It is proof only while it is there: a folder that was
// lost has none, and then on may have been. Only with that proof is a site without this part (its own 404) no fault.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isPlainObject } from "../surface/shared/canonical";
import { type DayEvent, type DaysAhead, isMinutes, isMoment } from "../surface/shared/calendar";
import { type Due, dueOf } from "../surface/shared/due";
import { AGAIN_MIN, dueNow, hears, isAnswer, LinkStep, minuteOf, type Moments, MOMENTS_PATH, momentsBytes, momentsOf, remindOf } from "../surface/shared/moments";
import { type SignedMoments, siteNow, skewed, type State, stuck, waiting, type WordDisk } from "../surface/shared/moments";
import { writeSynced } from "./auth";
import { type CalendarDeps, type Signer, SiteCalendar, timer, type Went } from "./calendar";
import { closes, type Moment, START_MAX_MIN, STATES, UNHEARD_MIN } from "../surface/shared/moments";
import { HUSH, Shown, SILENT_MS } from "./shown";
import type { Tokens } from "./site";

// Of the App's options as read; null: his choice isn't known. Options without this one say off.
export const reminderState = (options: unknown): State | null =>
  !isPlainObject(options) ? null : options.site_reminders === undefined ? "off" : STATES.find((s) => s === options.site_reminders) ?? null;
export const TICK_MS = 5_000;
const MIN = 60_000, WAIT_MS = 15_000, RETRY_MS = 15_000, RETRY_MAX_MS = 5 * MIN;
const WEEK_MS = 7 * 24 * 60 * MIN; // as far ahead as a list goes
const ANEW_MAX = 4; // lists in one turn
export const UP_MS = 8_000; // in one turn, for his phone's copy of his calendar: then the list goes without it
const UPS_MAX = 3; // lists in one turn that wait for it
export const DAYS_MS = 15 * MIN; // in which the calendar App sends its days after a start
export const READ_MS = 45 * MIN; // how old a whole read may be, as on his calendar's page; Harness reads each 1 to 10 minutes, sends each 15
export const NONE_MS = 2 * DAYS_MS; // in a dry run, with no reminder settings
export const LATE_MS = 10 * MIN;
const SAVE_MS = 5 * MIN;
const KEPT_MS = 24 * 60 * MIN; // how old his settings from disk may be, to count as read
const AHEAD_MS = 5 * MIN;      // how far past the site's time a read of his settings may say it was: two clocks are never quite one
const LOOK_MS = 20 * MIN; // in which a new event's own minutes are read while the script looks (each 15 minutes at most)
const SOON_MS = 60 * MIN; // one with nothing to go by that starts within this is said at once
export const BLIND_MS = 3 * 60 * MIN; // his calendar unread for so long: what is new in it has no reminder
const pairOf = (d: Due): Moment => [d.at, Math.min(d.end, d.at + START_MAX_MIN)];
const BACK_MS = 2 * SAVE_MS; // a run whose last sign of life is older was not cut off just now
export const LINES_MAX = 50; // that wait for Cain; past it the oldest goes

const COPY = { failed: "an upload of his calendar failed", slow: "his calendar was still going up when the list went", unknown: "nobody can tell if his calendar went up before the list" };

export interface RemindersDeps {
  host: string;
  dir: string;                                     // the link's own folder
  old: boolean;                                    // the folder was in use before this run
  now: () => number;
  steady: () => number;                            // milliseconds of a clock that nothing sets
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  signer: () => Signer | null;
  state: () => State | null;                       // null: not known now
  log: (line: string) => void;
  health: (line: string) => void;                  // a line for Cain; one that throws goes again
  up: () => Promise<Went>;                         // his phone's copy of his calendar goes up if it isn't as `told` says: whether the site has it so, once that was tried
  later?: (run: () => void, ms: number) => void;
  // What of his should stand in notice.sh: one he counts on is at risk, with where to look, or none (""). null: what stands.
  // True once it has that, and his phone or his bot took it. null: later. `key`: which troubles it names.
  alert: (what: Said | null, state: State | null, where: string, key: string) => Promise<boolean | null>;
  missed: (words: string) => Promise<boolean>;     // one his phone hasn't confirmed (shown.ts), by notice.sh: true once his phone or his bot took it
}
type Said = "stuck" | "";
// What may cost him a reminder: an event (its key and start), his calendar unread, the site silent. Only a fact ends one.
interface Trouble {
  at: number;                                      // the minute of its alert, or of the last good word
  start: number;                                   // where he looks
  told: boolean;                                   // his phone or his bot took it
  dark?: boolean;                                  // due while the site was silent
  bare?: boolean;                                  // it has no minutes: only minutes read end that
}
// The alert that stands until its end is said: he looks from then on. `at`: when he last heard, `said`: how often that day.
const NONE = { from: Infinity, at: 0, said: 0 };
const CALENDAR = "calendar", SITE = "site", STALE_MS = 60 * MIN; // his calendar unread for so long is open
// `alert` by notice.sh, one call, which settles what stands. It isn't started for nothing.
export const handTo = (notice: (...a: string[]) => Promise<boolean | null>, stands = () => Bun.file("/data/c1/notice.d/remindersoff").size > 0) => async (what: Said | null, state: State | null, where = "", key = "") =>
  (!what && !stands()) || notice("tell", "reminders", what === null ? "keep" : what || "none", state ?? "unknown", ...(what ? [where, key] : []));
const LOG = 'The Cain App\'s log has the lines ("reminders:"); log a Build item with what they say.'; // and then what he knows (him)
export const STUCK = "the number is the highest there is, so only off gets through until the site's store is emptied";
export const NO_OPTIONS = "his choice can't be read in the App's options";
export const NO_DAYS = "no calendar with his reminder settings has come since the App started, or for over a day";
export const NO_KEEP = "his site says it keeps no list, so on is refused there";
export const NO_CALENDAR = "one of his calendars wasn't read whole lately, so the list stays as it was";
export const OFF_LINE = `His site hasn't said for an hour that his reminders are off. Nothing here says they are on there, so he wasn't told. If they are, some can still come. ${LOG}`;
export const NO_MINUTES = "an event's reminder setting isn't read yet, so its reminder may be missing or at the wrong time";
export const NO_WORD = "the word in the App's folder can't be read or written";
export const lateLine = (why: string) => `His reminders and his site aren't in step (${why}). The site goes on by what it has, and the link keeps trying. ${LOG}`;
export const STEP_LINE = "His reminders and his site are in step again.";
export const UP_LINE = `His calendar hasn't finished going up to his site for 10 minutes. His reminders go on, but one may not name its event. A restart of the App frees it. ${LOG}`;
export const CLOCK_LINE = `Home's clock is over 2 minutes off the site's. His reminders go by the site's, so none is lost, but what else goes by the clock at home is off too. ${LOG}`;
export const MINUTES_LINE = `His calendar came without his reminder settings. Each reminder keeps the minutes last read; a new event goes by his usual ones, or has none if those were never read: of such a one he hears within the hour before it starts. ${LOG}`;
export const NONE_LINE = `No calendar with his reminder settings has come in the half hour since the App started, so none of his reminders is known here. ${LOG}`;
export const OWN_LINE = (part: string) => `An error in the App's own code for his reminders (${part}). Its other parts go on. ${LOG}`;
export const MUTE_LINE = `An alert for him on his reminders didn't go: notice.sh failed 3 times in a row. It is tried again, at last each hour. ${LOG}`;
// The reminders and his calendar, each with what it needs of the other.
export function withCalendar(d: Omit<RemindersDeps, "up">, c: Omit<CalendarDeps, "took" | "told">): { reminders: Reminders; calendar: SiteCalendar } {
  const reminders = new Reminders({ ...d, up: () => calendar.now() });
  const calendar: SiteCalendar = new SiteCalendar({ ...c, took: (days, usual) => reminders.take(days, usual), told: (days) => reminders.told(days) });
  return { reminders, calendar };
}
type Reply = { status: number; body: any } | string; // a string: why there is none

// His reminder settings as of one read of them. They come and go together: what one read said is never kept under another's time.
interface Settings {
  read: string;                                    // when that was, by Google's clock: his script says it, not home
  asOf: number;                                    // the same by the steady count: then at the latest
  usual?: number | null;                           // his usual minutes; left out: never said
  a: Map<string, DayEvent["a"]>;                   // each event's
  aged: boolean;                                   // they were once over a day old: so until they are read again
}

export class Reminders {
  private tz = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  private due: Due[] = [];
  private last: Settings | null = null;            // those last read, or of the run before; only accept() writes it
  private had = false;                             // whether this run had days it could work out
  private given = new Map<string, DayEvent["a"]>(); // by event, the minutes its reminder goes by
  private kept: string | null = null;              // what `keep` is to have on disk, and what it has
  private disked = "";
  private flag = false;                            // what `told` said of the switch when his phone's copy was last sent for it
  private lacks = false;                           // the days came without his settings, or with a read of them that is refused
  private partial = false;                         // the days came without all of a calendar
  private came: number | null = null;              // when the older of his calendars was last read whole, by the steady clock
  private unsaid: number | null = null;            // since when an off that only makes sure isn't taken
  private copy: Went | "slow" = "up";              // whether his phone's copy went up before the last list
  private going: { at: number; takes: number } | null = null;   // the one under way: since when, and how many days had come by then
  private waiter: ((went: Went) => void) | null = null;          // the turn that waits for it, never one that is over
  private takes = 0;
  private unread = new Map<string, [start: number, since: number]>(); // each event whose own minutes were never read, and since when it is here
  private run: LinkStep | null = null;
  private state: State | null = null;              // the last choice known, only to see that it changed
  private fresh = true;                            // a list is to go: new days, or none sent yet
  private tried = 0;                               // when the last one went, by the steady clock
  private fails = 0;                               // tries since the site last took one
  private why: string | null = null;               // why the last wasn't taken
  private since: number | null = null;             // the one clock: since when what should be there isn't
  private choice: State | null = null;             // his, as last known in this run; `state` is what goes to the site
  private keeps: boolean | null = null;            // whether the site keeps lists; null: it hasn't said so in this run
  private until = 0;                               // a try with on found that it doesn't: none again before
  private bad = 0;                                 // when the first of these tries failed
  private holding = false;                         // the site keeps the last list that it answered
  private sited: readonly Moment[] | null = null;  // the list the site goes by; null: not known in this run
  private extra: Due[] = [];                       // of days with a calendar missing: no list has them
  private ledger = new Map<string, Trouble>();
  private stand = NONE;
  private still: number | null = null;             // since when all is well
  private first = "";                              // the first day in his days
  private clear = false;                           // all else is well, by the last turn
  private asked = "";                              // last, of notice.sh
  private took = false;
  private unheard = "";                            // where to look for one no place took
  private muted = false;                           // Cain heard that these can't be told him
  private sent = 0;                                // the minute the last one went, by the site's clock
  private tells = 0;                               // how often this one was tried
  private next = 0;                                // when it is again
  private slips = 0;                               // how often in a row notice.sh failed
  private well: number | null = null;              // before the first good turn: when the run before had its last, by this one's steady clock
  private was: number | null = null;               // the last time that one is known to have been good, with nothing added
  private saves = 0;                               // when these are next written down
  private saved = "";                              // the ledger with them
  private good: number;                            // the last good time; this run's start if there was none
  private fine = false;                            // the last turn was good
  private never = false;                           // no list has gone as on, and the folder can prove it
  private noted = false;                           // this run wrote down that one may have
  private bare = false;                            // the site has no part for reminders, and none was ever on
  private shown: Shown;
  private unseen = false;                          // one of his came due since the site last said what his phone showed
  private dim = false;                             // that, or one was open and untold then: whether he saw it isn't known
  private from: number | null = null;              // when the site did
  private done: number;                            // when a turn last came back without an error
  private went = 0;                                // when the last one began
  private telling: Promise<void> | null = null;
  private skew = false;                            // the Pi's clock is off
  private began: number;                           // when this run did, by the steady clock
  private over = new Set<string>();                // in a dry run: the pairs counted, or from before it
  private count = 0;
  private day = "";
  private wrong = new Set<string>();               // what is wrong now
  private lines: [what: string, line: string][] = []; // for Cain, in order; each stays until it went
  private quiet = 0;                               // none goes before then, by the steady clock
  private misses = 0;
  private busy: Promise<void> | null = null;
  private file: string;
  constructor(private d: RemindersDeps) {
    this.began = this.done = d.steady(); this.file = join(d.dir, "reminders-told");
    try { this.before(readFileSync(join(d.dir, "reminders-well"), "utf8")); } catch { /* none, or none known */ }
    this.good = this.well ?? this.began;
    try { this.again(readFileSync(join(d.dir, "reminders-minutes"), "utf8")); } catch { /* none, or none that can be read */ }
    const ever = join(d.dir, "reminders-ever");
    // No version before this file's first offered on, so a folder from then is proof too; written down, as this one is old next time.
    try { this.never = readFileSync(ever, "utf8") === "never"; } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") try { writeSynced(ever, d.old ? "never" : "maybe"); this.never = d.old; } catch { /* no proof */ }
    }
    const ended = join(d.dir, "reminders-ended");
    this.shown = new Shown({ host: d.host, steady: d.steady, fetch: d.fetch, tokens: d.tokens, say: (at, end) => this.words(at, end), tell: (words) => this.miss(words),
      line: (l) => { this.log(l); this.push("shown", l); }, wrong: (part, now) => this.is(part, now, OWN_LINE(part)),
      count: { read: () => { try { return Number(readFileSync(ended, "utf8")) || 0; } catch { return 0; } }, write: (n) => writeSynced(ended, `${n}`) } });
  }
  private log(line: string) { this.d.log(`[cain] link: reminders: ${line}`); }

  // The days the calendar's own upload took; never throws. Days without his reminder settings (Harness couldn't read them) don't empty the site's list: each event keeps its own.
  take(days: DaysAhead, usual?: number | null): void {
    const read = this.part("the days", () => {
      // His work calendar isn't asked for: its events come apart, in days.work, and a list has none of them.
      // How old goes by each calendar's own read time, so days that are sent again are no newer for it.
      const age = Math.max(0, ...[days.read.me, days.read.family].map((at) => (at == null ? Infinity : this.d.now() - Date.parse(at))));
      this.partial = age > READ_MS;
      this.tz = days.tz; this.first = days.from;
      this.extra = this.partial ? dueOf(days.events.map((e) => ({ ...e, a: e.a ?? (e.a === null ? null : this.last?.a.get(e.k) ?? this.last?.usual) }))) : [];
      if (this.partial) return;
      this.came = this.d.steady() - age;
      // A refused read gives its calendar only. One new or changed just now comes without its minutes until they are read: it
      // keeps the last known. null: he chose none.
      const at = this.fits(days.read.alerts), known = this.last;
      const last = !at ? known : { ...at, usual: usual === undefined ? known?.usual : usual, a: new Map(days.events.map((e) => [e.k, e.a === undefined ? known?.a.get(e.k) : e.a])) };
      this.takes++;
      if (!last) return;
      // With none known it goes by his usual ones, so he gets an alert, at worst at that time: none is only ever his own word,
      // for the event or as his usual. One guess, so the list and his phone's copy have the same, over a restart too.
      const unread = days.events.filter((e) => e.c !== "drive" && e.s.length > 10 && last.a.get(e.k) === undefined);
      const all = days.events.map((e) => ({ ...e, a: unread.includes(e) ? last.usual : last.a.get(e.k) }));
      this.due = dueOf(all);
      this.given = new Map(all.map((e) => [e.k, e.a]));
      this.unread = new Map(unread.map((e) => [e.k, [Date.parse(e.s), this.unread.get(e.k)?.[1] ?? this.d.steady()]]));
      if (at) this.accept(last);
      const there = new Set(days.events.map((e) => `${e.k} ${minuteOf(Date.parse(e.s))}`)), read = at && (last.usual != null || (all.length && !unread.length));
      for (const [k, e] of this.ledger) if (read || (!there.has(k) && this.date(e.start) >= this.first)) delete e.bare;
      Object.assign(this, { had: true, lacks: !at, tz: days.tz, fresh: this.state !== "off" }); // off has no minutes
    });
    if (!read) this.partial = true;                // days it can't work out are as good as none
    void this.tick();
  }
  // The one writer of his settings, and so of what the disk is to have.
  private accept(last: Settings): void {
    this.last = last; this.kept = JSON.stringify({ read: last.read, usual: last.usual, a: Object.fromEntries(last.a), aged: last.aged || undefined });
  }
  // How old his settings are with a read of this time taken; null: it is refused. The same read sent again may have more events
  // but is no newer. One from before the last is refused, one with no time, and one ahead of the site's, once that was heard.
  // A last one that proves to be ahead itself can't be right, so any read that can be takes its place.
  private fits(read: unknown): Pick<Settings, "read" | "asOf" | "aged"> | null {
    if (!isMoment(read)) return null;
    const is = Date.parse(read), { last } = this, was = last ? Date.parse(last.read) : -Infinity, heard = this.run?.heard, most = heard ? this.time(heard) + AHEAD_MS : Infinity;
    if (last && is === was) return { read: last.read, asOf: last.asOf, aged: last.aged };
    return is <= most && (is > was || was > most) ? { read, asOf: this.d.steady(), aged: false } : null;
  }
  // When each event starts, of those ahead, that goes by a guess he is to hear of, or has nothing to go by. Of each while his
  // settings can't be read, since it may be an event of his made anew, with its own minutes lost, and of each that has no usual
  // ones to go by. Else its own are read within minutes, and he hears of one whose aren't: the script may have stopped looking.
  private unset = (now: number): number[] => [...this.unread.values()].filter(([s, since]) => s > now && s < now + WEEK_MS
    && (this.lacks || this.last?.usual === undefined || this.d.steady() - since >= LOOK_MS)).map(([s]) => s);
  // From a backup, or a script long silent: each event still goes by these, but he hears that none came. Only settings read
  // anew end it, no clock that is set and no restart: so it is kept with them. Looked at each tick, days or none. They
  // are as old as the site's clock says, once it was heard, and no less than this run has counted since the read or its start.
  // Home's clock has no say. A read later than the site's now, taken before the site was heard, counts as now.
  private age(): void {
    const { last } = this, t = this.d.steady(), heard = this.run?.heard;
    if (!last || last.aged) return;
    const asOf = heard ? Math.min(last.asOf, t - Math.max(0, this.time(heard) - Date.parse(last.read))) : last.asOf, aged = t - asOf > KEPT_MS;
    if (aged || asOf !== last.asOf) this.accept({ ...last, asOf, aged });
  }
  // His phone's copy. One at a time: the calendar sends what is newest when its turn comes, so a turn waits for the one under way.
  // Its end goes to the turn that waits; how it went is noted here, whether or not it is asked again.
  private up(): void {
    if (this.going) return;
    this.going = { at: this.d.steady(), takes: this.takes };
    void (async () => this.d.up())().catch(() => "failed" as const).then((went) => { this.going = null; this.fared(went); this.waiter?.(went); });
  }
  private fared(copy: Went | "slow"): void {
    if (copy !== "up" && copy !== this.copy) this.log(`${COPY[copy]}, so an alert may not name its event; the calendar goes on by itself`);
    this.copy = copy;
  }
  // Whether the site may send one: by its word in this run, and before that by the one on disk.
  private may = () => (this.run ? remindOf(this.run.known) : this.perhaps());
  // These days as his phone is to have them. While the site may send one they say so, and each event has the minutes its
  // reminder goes by, also when they weren't read this time or that read is refused: so the phone finds the event that a push is for.
  told(days: DaysAhead): DaysAhead {
    if (!this.may()) return days;
    const events = days.events.map((e) => { const a = this.given.get(e.k); return this.given.has(e.k) && (e.a !== undefined || a != null) ? { ...e, a } : e; });
    return { ...days, read: { ...days.read, alerts: this.last?.read ?? (this.partial ? days.read.alerts : null) }, events, remind: true };
  }
  idle = async () => { await this.busy; await this.shown.idle(); await this.telling; };
  // Every few seconds; asks the site nothing unless something is due. Never two at once, never throws.
  tick(): Promise<void> {
    this.part("its last good time", () => this.save()); this.part("the minutes it keeps", () => { this.age(); this.keep(); });
    this.is("upload", !!this.going && this.d.steady() - this.going.at >= LATE_MS, UP_LINE);
    this.part("what he is to hear", () => { try { this.choice = this.d.state() ?? this.choice; } catch { /* the turn says it */ } const ms = this.d.steady() - this.done; this.clear &&= ms < MIN; if (this.look(ms, this.ripe(ms))) this.hand(); });
    // A turn that hangs holds up neither Cain's lines nor the one that says so.
    if (!this.busy) this.went = this.d.steady(); else { if (this.d.steady() - this.went >= LATE_MS) this.is("turn", true, OWN_LINE("a turn that hangs")); this.tell(); }
    this.busy ??= this.turn().then(() => { this.is("turn", false); this.done = this.d.steady(); }, () => { this.fine = false; this.is("turn", true, OWN_LINE("turn")); }).finally(() => { this.tell(); this.busy = null; if (this.may() !== this.flag) { this.flag = !this.flag; void this.d.up(); } });
    // Not once the site has said off or dry, by the word on disk too: then none of his goes.
    this.shown.tick(!!this.run && remindOf(this.run.known));
    return this.busy;
  }
  private async turn(): Promise<void> {
    const choice = this.d.state(), refused = this.keeps === false || this.d.steady() < this.until, state = choice === "on" && refused ? "dry" : choice;
    // Not known in this run at all: the site may be on, by the word on disk, and then he hears as if it were.
    this.choice = choice ?? this.choice; const on = this.on(); let soon = false, why: string | null = NO_OPTIONS, his: string | null = NO_OPTIONS;
    if (on && !state) this.run ??= new LinkStep(this.disk, "on", this.d.steady());
    if (state) {
      if (state !== this.state) Object.assign(this, { state, fresh: true, fails: 0, why: null, unsaid: null });
      const run = (this.run ??= new LinkStep(this.disk, state, this.d.steady()));
      run.turn(state, this.d.steady());            // a file that can be read again is read
      this.part("the day's count", () => this.daily(state, run));
      try { await this.list(state, run); } catch { this.failed("an error of its own"); }
      this.part("the minutes it keeps", () => this.age());   // the site may just have been heard: before its word ends his alert
      const now = this.time(run.heard), unset = this.unset(now);
      soon = on && this.last?.usual === undefined && unset.some((s) => s <= now + SOON_MS);
      his = !run.kept || this.why === NO_WORD ? NO_WORD : state === "off" ? null : this.partial || (this.came !== null && this.d.steady() - this.came > READ_MS) ? NO_CALENDAR : !on ? null : refused ? NO_KEEP : unset.length ? NO_MINUTES
        : (!this.had || this.last?.aged) && (this.d.steady() - this.began >= DAYS_MS || this.blind() >= DAYS_MS + LATE_MS) ? NO_DAYS : null;
      why = this.why ?? his;
    }
    const t = this.d.steady(), { known } = this.run ?? {};
    // The site has the switch as he chose it, by its own word in this run.
    const settled = !!known?.sure && known.word === choice;
    if (why) this.since ??= t; else this.since = null;
    const down = t - (this.since ?? t), long = soon || down >= LATE_MS || (his === NO_DAYS && t - this.began >= DAYS_MS);
    // It ends once the site has the switch and a whole list, and has said what his phone showed.
    const ms = Math.max(down, t - this.done);
    this.clear = settled && !(on && (why || this.last?.aged));
    if (this.look(ms, long || this.ripe(ms)) || this.choice) this.hand();
    if (why ? long : settled) this.is("late", !!why, lateLine(why ?? ""), STEP_LINE);
    // While his choice isn't known these stand as they were.
    if (state) {
      this.is("none", choice === "dry" && !this.had && t - this.began >= NONE_MS, NONE_LINE);
      this.is("lacks", state !== "off" && this.lacks, MINUTES_LINE);
      this.is("unsaid", this.unsaid !== null && t - this.unsaid >= AGAIN_MIN * MIN, OFF_LINE);
    }
    this.is("skew", this.skew, CLOCK_LINE);
    const good = settled && !why && this.shown.hears();
    if (good) this.good = t;
    // Not while the site has been silent for these two minutes: his alert may stand on that.
    if (good && this.shown.silent() < UNHEARD_MIN * MIN) this.well = this.was = null;
    if (good !== this.fine) { this.fine = good; this.saves = Math.min(this.saves, t); }
  }
  private part(name: string, f: () => void): boolean {
    try { f(); this.is(name, false); return true; } catch { this.is(name, true, OWN_LINE(name)); return false; }
  }
  // A restart doesn't start his ten minutes again: with on, two times are on disk, the last good one and the last sign of
  // life, with whether it was good then and `dim`: each SAVE_MS and when one of these two changes. The wait since the first is
  // this run's too, until it is good itself; then two minutes of anything wrong are enough. Written at each tick, so by a run
  // whose turn hangs too.
  private save(): void {
    const t = this.d.steady(), file = join(this.d.dir, "reminders-well"), gone = this.saves === Infinity;
    if (!this.on()) { if (this.choice && !gone) { rmSync(file, { force: true }); this.saves = Infinity; } return; }
    const open = this.ledger.size || this.stand.at ? ` ${JSON.stringify([this.stand, ...this.ledger])}` : "";
    if (t < this.saves && !gone && open === this.saved) return;
    const now = Math.round(this.d.now()), fine = this.fine && !this.busy;
    writeSynced(file, `${fine ? now : Math.round(now - (t - this.good))} ${now} ${+fine} ${+this.dim}${open}`);
    this.saves = t + SAVE_MS; this.saved = open;
  }
  // His settings as last read, so a restart while they can't be read loses none: when that was, his usual minutes, and each
  // event's by its key, which says nothing of it. Gone once he chose off or a dry run.
  private keep(): void {
    const file = join(this.d.dir, "reminders-minutes"), text = this.on() ? this.kept : this.choice ? "" : null;
    if (text === null || text === this.disked) return;
    if (text) writeSynced(file, text); else rmSync(file, { force: true });
    this.disked = text;
  }
  private again(text: string): void {
    this.disked = text;
    const { read, usual, a, aged } = JSON.parse(text), ok = (n: unknown) => n === null || isMinutes(n);
    if (!isMoment(read) || !isPlainObject(a) || !Object.values(a).every(ok)) return;
    // Kept: an off takes the file, and an on after it writes it again.
    this.accept({ read, asOf: this.d.steady(), usual: ok(usual) ? usual : undefined, a: new Map(Object.entries(a) as [string, number | null][]), aged: aged === true });
  }
  // The last good time of the run before, by this one's steady clock. Only of one that was cut off just now: an App that was
  // off, or a file from a backup, is no outage. One that was good to its last sign of life was so for up to SAVE_MS more. That
  // counts only for how soon he is told (blind): what came due counts from the last time known to be good (gap).
  private before(text: string): void {
    const [, ...m] = /^(\d{13}) (\d{13}) ([01]) ([01])(?: (\[.*\]))?$/.exec(text) ?? [], [good, alive, fine, dim] = m.map(Number), now = this.d.now();
    const [stand, ...open] = JSON.parse(m[4] ?? "[null]");
    for (const [k, e] of open) if (e.at >= 0 && e.start >= 0) this.ledger.set(k, e);
    if (stand) this.stand = { ...stand, from: stand.from ?? Infinity };
    if (!(good <= alive && alive <= now && now - alive <= BACK_MS && alive - good <= WEEK_MS)) return;
    this.was = this.began - (now - good); this.well = fine ? Math.min(this.was + SAVE_MS, this.began) : this.was;
    this.unseen = this.dim = dim === 1;
  }
  private blind = () => (this.well === null ? 0 : this.d.steady() - this.well);
  private gap = () => (this.was === null ? 0 : this.d.steady() - this.was);
  private ripe = (ms: number, most = LATE_MS) => ms >= (this.blind() >= most ? UNHEARD_MIN * MIN : most);
  // What his phone showed isn't known, and a reminder of his came due meanwhile, which counts from the first minute on: its
  // event may be gone from his days since. It stands until the site says it again, over a restart too.
  private dark(): boolean {
    const ms = this.shown.silent(), heard = this.shown.heardAt, past = heard === null ? Math.max(ms, this.gap()) : ms;
    if (this.from !== heard) { this.from = heard; this.unseen = false; }
    try {
      const now = this.time(this.run?.heard ?? null);
      this.unseen ||= this.due.some(({ at }) => at * MIN > now - past && at * MIN <= now);
    } catch { /* an error of its own, which the turn finds and says */ }
    const dim = this.unseen || this.shown.owes();
    if (dim !== this.dim) { this.dim = dim; this.saves = Math.min(this.saves, this.d.steady()); }
    return this.dim && this.ripe(ms, SILENT_MS);
  }
  // Brings the ledger up to now, with something wrong for `ms`, `long` once repair had its time; whether he is to hear of any.
  // What the site has isn't known after a start: then only one that came due counts.
  private look(ms: number, long: boolean): boolean {
    const { ledger, from } = this, dark = this.dark(), said = this.from !== null && this.from !== from; // first: it keeps count
    if (!this.on()) { if (this.choice) { ledger.clear(); this.stand = NONE; } return false; }
    const t = this.d.steady(), now = this.time(this.run?.heard ?? null), since = (past: number) => now - Math.min(Math.max(past, this.gap()), KEPT_MS);
    const of = (d: Due) => `${d.key} ${d.start}`, held = (d: Due) => { const pair = pairOf(d); return !!this.sited?.some((p) => p[0] === pair[0] && p[1] === pair[1]); };
    const whole = this.had && !this.partial;
    for (const [k, e] of ledger) {
      if (k === CALENDAR) continue;
      const age = now - e.at * MIN;
      if (Math.abs(age) > WEEK_MS) { if (this.run?.heard) ledger.delete(k); continue; } // a wrong clock
      if (e.dark) { if (said && (e.told || (this.shown.grew || from === null ? (e.dark = false) : !this.shown.open.size))) ledger.delete(k); continue; }
      if (age > KEPT_MS) { if (!e.bare || !e.told) ledger.delete(k); continue; }
      if (!whole || e.bare || k === SITE || (e.told && age >= 0)) continue;
      // By his days as they are now. One of a day before them isn't gone, only over.
      const its = this.due.filter((d) => of(d) === k), lacks = its.filter((d) => d.at * MIN <= now + SOON_MS && (e.dark === false || !held(d)));
      if (!lacks.length && (its.length || this.date(e.start) >= this.first)) ledger.delete(k);
      else if (!e.told && lacks.length && !lacks.some((d) => d.at === e.at)) e.at = lacks[0].at;
    }
    // What the alert covers counts as told. On a new day the first by day is said again.
    const { stand } = this, same = stand.from < Infinity && (!this.byDay(now) || this.date(stand.at) === this.date(minuteOf(now)));
    const open = (k: string, e: Omit<Trouble, "told">) => { if (!ledger.has(k)) ledger.set(k, { ...e, told: same && e.start >= stand.from }); return ledger.get(k)!; };
    const read = this.came ?? this.was ?? this.began, at = minuteOf(now - (t - read));
    if (t - read >= STALE_MS && this.read()) open(CALENDAR, { at, start: at }); else if (this.came !== null) ledger.delete(CALENDAR);
    const calendar = ledger.get(CALENDAR);
    if (calendar && stand.from * MIN <= now) calendar.told = true;
    let named = false;
    for (const d of [...this.due, ...(this.sited ? this.extra : [])]) {
      const at = d.at * MIN, short = long && at > since(ms) && at <= now + (this.sited ? SOON_MS : 0) && !held(d), lit = dark && at > since(this.shown.silent()) && at <= now;
      if (short || lit) { const e = open(of(d), { at: d.at, start: d.start, dark: true }); if (short) delete e.dark; }
      named ||= lit;
    }
    // One came due in the silence and is in his days no more.
    if (dark && !named && ![...ledger.values()].some((e) => e.dark)) { const m = minuteOf(since(this.shown.silent()) - LATE_MS); open(SITE, { at: m, start: m, dark: true }); }
    const unset = this.last?.usual === undefined || (long && this.last.usual === null) ? this.unset(now) : [];
    for (const [k, [s]] of this.unread) if (s <= now + SOON_MS && unset.includes(s)) { const m = minuteOf(s); open(`${k} ${m}`, { at: m, start: m, bare: true }); }
    return this.untold().length > 0;
  }
  // Those he is to hear of now. His calendar unread alone waits for the day.
  private untold(): [string, Trouble][] {
    const now = this.time(this.run?.heard ?? null), open = [...this.ledger].filter(([, e]) => !e.told);
    return open.some(([k, e]) => k !== CALENDAR || (this.byDay(now) && this.read() && (this.hour(now) === 21 || now - e.at * MIN >= BLIND_MS))) ? open : [];
  }
  private read = () => this.came !== null || this.d.steady() - this.began >= DAYS_MS; // or had its time to be
  private hour = (now: number) => parseInt(new Date(now).toLocaleTimeString("sv", { timeZone: this.tz }));
  private byDay = (now: number) => this.hour(now) >= 7 && this.hour(now) < 22;
  private date = (m: number) => new Date(m * MIN).toLocaleDateString("sv", { timeZone: this.tz });
  // From when on he looks: the first start of these and of what is to come. 0: no time zone yet.
  private start(of: [string, Trouble][]): number {
    const now = this.time(this.run?.heard ?? null);
    return !this.first ? 0 : Math.min(...of.map(([k, e]) => (k === CALENDAR ? minuteOf(now) : e.start)), ...this.due.map((d) => d.start).filter((m) => m * MIN > now), ...this.unset(now).map(minuteOf));
  }
  private onFrom = (from: number) => (from ? `from ${this.when(from)} on` : "");
  private passed(of: [string, Trouble][]): string {
    const starts = [...new Set(of.map(([, e]) => e.start))].sort((a, b) => a - b);
    return of.some(([k]) => k === SITE) ? this.onFrom(starts[0]) : this.at(starts);
  }
  private at = (starts: number[]) => (starts.length > 3 ? `from ${this.when(starts[0])} on` : `for ${starts.map((m) => this.when(m)).join(" and ")}`);
  private when(m: number): string {
    const say = (m: number, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: this.tz, ...o }).format(m * MIN).replace(/\s/g, " ");
    const day = (m: number) => say(m, { weekday: "long", month: "long", day: "numeric" });
    return `${say(m, { hour: "numeric", minute: "2-digit" })}${day(m) === day(minuteOf(this.time(this.run?.heard ?? null))) ? "" : ` on ${day(m)}`}`;
  }
  // Where he looks for one that his phone hasn't confirmed: by its event's start, as these days have it. The site's own end
  // isn't that for one at the start itself, or over a day ahead. Not in these days: by the reminder's minute.
  private words(at: number, end: number): [start: number, words: string] | null {
    if (!this.had) return this.d.steady() - this.began < UNHEARD_MIN * MIN ? null : [0, ""]; // no days, so no time zone; just started, they may come
    const of = this.due.filter((d) => d.at === at && closes([at, Math.min(d.end, at + START_MAX_MIN)]) === end).map((d) => d.start);
    return of.length ? [Math.min(...of), `for ${[...new Set(of)].map((m) => this.when(m)).join(" and ")}`] : [at, `from ${this.when(at)} on`];
  }
  private on = () => (this.choice ? this.choice === "on" : this.perhaps());
  // A line for Cain each time something begins to be wrong, and of some when it ends.
  private is(what: string, now: boolean, begins = "", ends = ""): void {
    if (now === this.wrong.has(what)) return;
    if (now) this.wrong.add(what); else this.wrong.delete(what);
    const line = now ? begins : ends;
    if (!line) return;
    this.log(line.replace(` ${LOG}`, "")); this.push(what, line);
  }
  private push(what: string, line: string): void {
    this.lines.push([what, line]);
    if (this.lines.length <= LINES_MAX) return;
    // The oldest goes but the first, which may have reached Cain and thrown after. One that has an end goes with it, or not
    // at all: he never hears of an end alone, nor waits for one. None such: the lines are out of order. Then the third goes,
    // for the second may be the first's end, and what begins last still waits for its own.
    const l = this.lines, end = (n: number) => l.findIndex(([, x], k) => k > n && x === STEP_LINE);
    const i = l.findIndex(([w, x], n) => n > 0 && (w !== "late" || (x !== STEP_LINE && end(n) > 0)));
    if (l[i]?.[0] === "late") l.splice(end(i), 1);
    l.splice(i < 0 ? 2 : i, 1);
  }
  private tell(): void {
    if (this.telling || this.d.steady() < this.quiet) return;   // what he was told is part of it
    // One that throws stays the first. It may have landed all the same, so it goes again after a minute, then slower, to 30.
    try { for (; this.lines.length; this.misses = 0) { const [, l] = this.lines[0]; this.d.health(l.endsWith(LOG) ? `${l} ${this.him()}` : l); this.lines.shift(); } } catch { this.quiet = this.d.steady() + Math.min(2 ** this.misses++, 30) * MIN; }
  }
  private him(): string {
    let mute = this.slips > 0 || this.wrong.has("his alerts");
    try {
      const set = this.untold(), words = set.length ? this.onFrom(this.start(set)) : this.unheard;
      if (set.length || (this.shown.owes() && words)) return `He hasn't been told of a reminder that may not reach him. Tell him to look at his calendar${words && ` ${words}`}.`;
    } catch { mute = true; }
    if (mute) return "He can't be told by himself now, so tell him of a reminder he would miss.";
    return [...this.ledger.values()].every((e) => e.told) ? HUSH : "He hasn't been told yet, and hears by himself by day if it goes on.";
  }
  private async miss(words: string): Promise<boolean> {
    this.unheard = words || "for what is on it today";
    const ok = await this.d.missed(words);
    if (ok) { this.unheard = ""; for (const e of this.ledger.values()) if (words.replaceAll("for ", "").split(/ and |, /).includes(this.when(e.start)) && e.at * MIN <= this.time(this.run?.heard ?? null)) e.told = true; }
    return ok;
  }
  // His own alerts, one at a time. What notice.sh didn't take is tried again after 1, 2, 4 minutes and so on, then each hour.
  private hand(): void {
    const t = this.d.steady(), by = this.choice, now = this.time(this.run?.heard ?? null), set = this.untold(), clear = this.clear && (by !== "on" || (this.shown.hears() && !this.shown.owes())), past = clear && set.every(([, e]) => e.at * MIN <= now);
    const over = clear && ![...this.ledger].some(([k, e]) => !e.told || e.bare || e.dark || k === CALENDAR || e.at * MIN > now);
    this.still = over ? this.still ?? t : null;
    // At most two alerts and two ends a day: the second alert is from now on, and its end waits
    // for 3 good hours or 9 PM, with none more due that day.
    const { stand } = this, at = minuteOf(now), today = (set.length || stand.from < Infinity) && stand.said && this.date(at), said = today && this.date(stand.at) === today ? stand.said : 0;
    const calm = stand.from === Infinity || said < 2 || (said < 4 && (this.hour(now) >= 21 || t - (this.still ?? t) >= BLIND_MS) && !this.due.some((d) => d.at > at && this.date(d.at - 60) === today));
    const what = set.length ? "stuck" : over && calm ? "" : null, from = Math.min(this.start(set), said ? at : Infinity);
    const key = what ? Bun.hash(set[0][0] === CALENDAR ? `${CALENDAR} ${set[0][1].at}` : `${this.start(set.filter(([k]) => k !== CALENDAR)) || set[0][0]}`).toString(16).padStart(16, "0") : "";
    const ask = `${by} ${what} ${key} ${past}`;
    if (ask !== this.asked) Object.assign(this, { asked: ask, took: false, tells: 0, next: t });
    if (this.telling || this.took || t < this.next) return;
    this.next = t + Math.min(2 ** this.tells++, AGAIN_MIN) * MIN;
    const words = !what ? "" : past ? this.passed(set) : this.onFrom(from);
    if (what === "" && stand.from < Infinity) this.stand = { from: Infinity, at, said: said + 1 };
    // Well again, but for those whose time passed untold.
    this.telling = (async () => (what && past ? this.miss(words) : this.d.alert(what, by, words, key)))().catch(() => { this.is("his alerts", true, OWN_LINE("his alerts")); return false; }).then((ok) => {
      if (ok && what) {
        if (!past) this.stand = { from, at, said: said + 1 };
        for (const [k, e] of this.ledger) if (set.some(([n]) => n === k) || (!past && e.start >= from)) e.told = true;
      }
      if (ask === this.asked) this.took = !!ok;
      this.slips = ok ? 0 : this.slips + 1;
      if (ok) { this.muted = false; this.is("his alerts", false); } else if (this.slips > 2 && !this.muted) { this.muted = true; this.log(MUTE_LINE); this.push("slips", MUTE_LINE); }
    }).catch(() => {}).finally(() => { this.telling = null; this.tell(); });
  }
  // The site's time; the Pi's own while the site hasn't been heard.
  private time = (heard: LinkStep["heard"]) => (heard ? siteNow(heard, this.d.steady()) : this.d.now());
  // The word on disk. Only a file that isn't there is none: any other failure throws, and says nothing of what is there.
  private disk: WordDisk = {
    read: () => { try { return readFileSync(this.file, "utf8"); } catch (e) { if ((e as { code?: string }).code === "ENOENT") return null; throw e; } },
    write: (word) => writeSynced(this.file, word),
  };
  private perhaps(): boolean { try { return ["on", "?"].includes(this.disk.read()!); } catch { return false; } }
  private none(): boolean { try { return this.disk.read() === null; } catch { return false; } }
  // Before the first list from here: LinkStep takes no word for "-", so an off wouldn't know there is one to end.
  // And before the first as on that the site can take, that there was one, whatever the start read or wrote of it.
  private marked(on: boolean): boolean {
    try {
      if (this.none()) this.disk.write("-");
      if (on && !this.noted) { writeSynced(join(this.d.dir, "reminders-ever"), "maybe"); this.noted = true; this.never = false; }
      return true;
    } catch { return false; }
  }

  // Sends what is true now when something changed or, unless off, an hour went by, or a reminder waits to be said fired. One
  // that wasn't taken is followed by another at the next tick, then after 15 seconds and slower, to each 5 minutes; never
  // over 15 seconds while a reminder waits, or an off that may still be on there. No other list goes until this run has read
  // his reminder settings: it would empty the site's.
  private async list(state: State, step: LinkStep): Promise<void> {
    // Off, and nothing here says otherwise. But the word may be lost with its folder, or be an old one from a backup, so the
    // site is asked with an off all the same: once in each run, then hourly until it says so. If it says on, that is known.
    if (this.rests(step)) { this.why = null; if (step.known.sure) return; }
    if (state !== "off" && !this.had) return;
    const { heard } = step, now = this.time(heard);
    const waits = state === "on" && (heard ? waiting(this.due, heard, this.holding, now) : dueNow(momentsOf(this.due, now), now, []).length > 0);
    const soon = waits || (state === "off" && hears(state, step.known) === "him" && this.d.steady() - this.bad < AGAIN_MIN * MIN);
    const again = !this.fails ? AGAIN_MIN * MIN : this.fails === 1 ? 0 : Math.min(RETRY_MS * 2 ** Math.min(this.fails - 2, 9), soon ? RETRY_MS : RETRY_MAX_MS);
    // New days don't hurry a site that didn't take the last.
    if (!(this.fresh && !this.fails) && this.d.steady() - this.tried < again && !(waits && minuteOf(now) !== this.sent)) return;
    let ups = 0, timed = false, over = false, end: ((copy: "slow") => void) | null = null;
    for (let i = 1; ; i++) {
      this.fresh = false; this.tried = this.d.steady(); this.sent = minuteOf(this.time(step.heard));
      const signer = this.d.signer(), tokens = this.d.tokens(), sent = signer && tokens && (state === "off" || this.marked(state === "on" && !!step.heard)) && step.next(this.due, this.d.steady());
      // The site can send one the moment it has an on, so his phone's copy goes first: it says so by now, and has these events.
      // But it never holds the list up, since one he removed must come out of it: it has UP_MS in a turn, then goes on behind
      // the list, and a list that days made anew UPS_MAX times goes before its own copy has: slow too. One that began before the
      // newest days may not have them: it is asked again.
      if (sent && sent.state === "on") {
        let copy: Went | "slow" = "slow";
        this.up(); const { takes } = this.going!;
        if (ups < UPS_MAX && !over) {
          if (!timed) { timed = true; (this.d.later ?? timer)(() => { over = true; end?.("slow"); }, UP_MS); }
          copy = await new Promise<Went | "slow">((done) => { end = this.waiter = done; }); end = this.waiter = null;
        }
        if ((this.fresh || (copy !== "slow" && takes !== this.takes)) && ups < UPS_MAX) { ups++; i--; continue; }  // days came meanwhile: the list is of those
        if (copy === "slow") this.fared(copy);
      }
      const r = !signer ? "the signing key can't be read" : !tokens ? "the site's tokens aren't set up" : !sent ? NO_WORD : await this.put(sent, signer, tokens);
      const { status, body } = typeof r === "string" ? { status: 0, body: null } : r;
      // An answer has no version of its own yet; one that names another than 1 is none.
      // And one that says yes says so by its status too: a 200 has no error, a 400 or 409 has one.
      const own = status === 200 ? !body?.error : [400, 409].includes(status) && !!body?.error, other = own && (body?.v ?? 1) !== 1;
      const a = sent && own && !other && isAnswer(body) && step.answered(sent, body, this.d.steady()) ? body : null;
      if (a) this.skew = skewed(a, this.d.now());
      if (status) this.holding = !!a && !a.error && a.holds; // an answer that was lost changes nothing
      // The first word on it counts whatever it came with; the answer to the question before any list has it.
      if (a && (!a.error || this.keeps === null)) {
        if (state === "on" && this.keeps && !a.holds) this.until = this.d.steady() + AGAIN_MIN * MIN;
        this.keeps = a.holds;
      }
      // This list, with what came due since; none once it has another store, keeps none, or isn't on.
      const at = this.time(this.run?.heard ?? null), past = (l: readonly Moment[]) => l.filter((p) => p[0] * MIN <= at && p[0] * MIN > at - KEPT_MS);
      if (a && !a.error && a.state === "on" && a.holds) this.sited = sent ? [...sent.moments, ...past(this.sited ?? this.due.filter((d) => this.ledger.get(`${d.key} ${d.start}`)?.told !== false).map(pairOf))] : null;
      else if (a && (!a.holds || a.state !== "on" || (sent && sent.store && sent.store !== a.store))) this.sited = [];
      if (a && state === "on" && !this.keeps) return;   // it goes as dry, at the next tick
      if (a && !a.error && step.known.word === state) {
        if (this.why) this.log("it goes again");
        this.why = this.unsaid = null; this.fails = 0;
        return;
      }
      // It was for another store, or not newer: another goes at once, with what is true by then, but only so many.
      const full = status === 409 && !!a && stuck(a) && state !== "off", anew = !!a && status === 409 && !full;
      if (anew && i < ANEW_MAX) continue;
      if (!tokens && this.rests(step)) { this.unsaid = null; return; }    // no site to ask
      // The Worker's own word for a path it doesn't have, so it runs nothing that could remind him. No fault, so asked again in an hour.
      const bare = this.never && this.rests(step) && status === 404 && body?.error === "not found";
      if (bare && !this.bare) this.log("the site has no part for reminders yet, and none was ever on; it is asked again each hour");
      this.bare = bare;
      if (bare) { this.unsaid = null; return; }
      this.failed(full ? STUCK : typeof r === "string" ? r : anew ? `it said ${ANEW_MAX} times that one isn't newer, or is for another store`
        : other ? "its answer is of another version" : status === 200 && a ? `it says the switch is ${a.state}` : `status ${status}`);
      return;
    }
  }
  // Whether nothing here says that reminders may be on there: an off then only makes sure.
  private rests = (step: LinkStep) => step.state === "off" && (step.known.word === "off" || (step.known.word === "-" && (this.never || this.none())));
  // An off that only makes sure is no outage, whatever came instead of its yes: Cain hears of it after an hour.
  private failed(why: string): void {
    if (this.run && this.rests(this.run)) {
      if (this.unsaid === null) this.log(`the site hasn't said off (${why}); it is asked again each hour`);
      this.unsaid ??= this.d.steady(); return;
    }
    if (!this.fails) this.bad = this.d.steady();
    if (why !== this.why) this.log(`the list wasn't taken (${why}); trying again`);
    this.why = why; this.fails++; this.unsaid = null;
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
