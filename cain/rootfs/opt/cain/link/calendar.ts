// His calendar for his site: the days ahead as the calendar specialist hands them over (POST /calendar, signed), sealed
// for the devices he added and sent to the site's Worker (surface/shared/calendar.ts has the shape and the sealing).
//
// The days are held in memory only. They are never written to disk, so they are taken outside the record of the
// specialist's operations (main.ts), and nothing here logs a title, a place, a time or a parcel: only states and counts.
// After a restart there are none until the specialist's next post; the site keeps the last parcel meanwhile. What is
// kept on disk (SiteStore.calendarFor) is the ids that parcel may be sealed for, so a device removed while no days are
// held is shut out at once too, by a parcel with no days, sealed for no device; and the number and time of the last
// parcel the site took, so the next one goes past them whatever the clock says.
// The sending is SealedSender's, which the list of his open things uses too (life.ts), so what holds for one page holds for
// the other. SiteAnswers calls devices() at its start, at every write of site.json and after every poll. A parcel that failed to
// go is tried again by a timer of its own.
import { canonical, fromBase64 } from "../surface/shared/canonical";
import { CALENDAR, DAYS_BYTES_MAX, type DaysAhead, daysProblem, isMinutes, isMoment, momentOf, onlyKnown, sealCalendar } from "../surface/shared/calendar";
import { type Sealed, type SignedParcel as SignedUpload, uploadBytes } from "../surface/shared/sealed";
import { own } from "../surface/shared/talk";
import type { InboxKey } from "./talk";
import { ALARM_AFTER_MS, type SiteStore, type Tokens } from "./site";

export const CALENDAR_PATH = "/calendar";
// The one route that takes more than the link's usual body.
export const CALENDAR_BODY = 2 * DAYS_BYTES_MAX;
export const bodyMax = (path: string, usual: number) => (path === CALENDAR_PATH ? CALENDAR_BODY : usual);
export const AHEAD_MS = 5 * 60_000;
export const RETRY_MS = 30_000;                    // after a send that failed, doubling up to RETRY_MAX_MS
export const RETRY_MAX_MS = 5 * 60_000;

// What the alarm says is wrong (notice.sh, site-calendar).
export const LATE = "an update hasn't gone through for 10 minutes";
export const REMOVED = "a device that is off your list may still open the last calendar sent there";
// The removal's, when no device is known to be off his list: the note of who the parcel is for can't be read.
export const UNSURE = "it can't be told whether a device that left your list can still open the last calendar sent there";
export const UNREAD = "the list of your devices at home can't be read";
// The line for Cain beside it. When he is told is notice.sh's rule (waits, let_in).
export const cainLine = (cause: string) => `His calendar on his site isn't updating: ${cause}. Your App tells him that itself, ${cause === REMOVED || cause === UNSURE ? "at once, at night too" : "by day: from 9 PM it waits for 9 AM"}. The Cain App's log says why (lines with "his calendar on his site"); log a Build item with what it says. It tries again by itself and he hears when it works.`;
// Why nothing goes on a site that never took a calendar: it isn't set up for one yet (the App is installed before the
// site), so no alarm. From the first one it took on, each is a fault.
const NO_TOKENS = "the site's tokens aren't set up", NO_KEY = "the site doesn't take sealed text yet";
const NO_ANSWER = "no answer";                     // nothing heard from the site: it may have taken it
const NEVER = "the site couldn't be reached";      // the send never left: it took nothing
// No byte of it went: no address for the name, or nothing took the connection. Any other failure may have come after.
const NEVER_LEFT = new Set(["ECONNREFUSED", "ConnectionRefused", "ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "FailedToOpenSocket"]);
const neverLeft = (e: unknown) => NEVER_LEFT.has(String((e as { code?: unknown } | null)?.code ?? ""));
// The network's: it says nothing of a site not yet heard to take a calendar.
const isOutage = (why: string) => why === NO_ANSWER || why === NEVER;
const SEAL_MS = 30_000, HUNG = "it took too long to seal";   // one that hangs is cut off before it is sent; the send has its own limit
const AGAIN = "again";                             // one()'s word that the next try goes at once, no failure

export interface Signer { key_id: string; sign: (bytes: Uint8Array) => string }
// `for`: the devices the site's parcel may be sealed for. `n`, `at`: the last parcel's that the site took; 0 and "" for none,
// and they move only on its 200, or past what its 409 names. `maybe`: it was never heard to take one, but one may be there.
export interface CalendarKept { for: string[]; n: number; at: string; maybe?: boolean; had?: number[] }   // had: life.ts
// One may be there with no number known: noted so (`maybe`: before it goes to a site heard to take a calendar, and for
// any site once a send may have got there, with its answer lost or an error after it was whole), or only who it was
// sent for (Cain 0.35.21 wrote that and no more, and so does a send that hasn't got anywhere yet). The second counts
// once the site is heard to take a calendar: until then a removal says nothing of a calendar the site never had.
const may = (k: CalendarKept, takes: boolean) => !k.n && (!!k.maybe || (takes && k.for.length > 0));
// What differs from one sealed page to the next. `B` is what goes in the parcel; its `made` is the parcel's time.
export interface Page<B extends { made: string }> {
  path: string;                                    // the Worker's route
  name: string;                                    // "his calendar", for the log
  noRoute: string;                                 // why nothing goes to a site that doesn't have that route yet
  removed: string; unsure: string; late: string;   // its alarm's causes; UNREAD is the same for each
  lateMs: number;                                  // how long an update may be unsent before it is told
  none: (made: string) => B;                       // one with nothing in it, for no device
  seal: (inboxPriv: CryptoKey, body: B, boxes: Record<string, string>, n: number) => Promise<Sealed>;
  bytes: (parcel: Sealed, key_id: string) => Uint8Array;   // what the upload's signature is over
}
const PAGE: Page<DaysAhead> = {
  path: "/calendar", name: "his calendar", noRoute: "the site doesn't take a calendar yet",
  removed: REMOVED, unsure: UNSURE, late: LATE, lateMs: ALARM_AFTER_MS,
  none: (made) => { const day = made.slice(0, 10); return { v: 1, made, tz: "UTC", from: day, to: day, read: { me: null, family: null, work: null }, events: [], work: [] }; },
  seal: sealCalendar,
  bytes: (parcel, key_id) => uploadBytes(CALENDAR, parcel, key_id),
};
export interface SenderDeps {
  host: string;
  now: () => number;
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  key: () => Promise<InboxKey | null>;             // the Pi's inbox key; null until the site takes talk
  store: Pick<SiteStore, "calendarFor" | "saveCalendarFor">;
  signer: () => Signer | null;                     // the snapshot's signing key, read when it is needed
  log: (line: string) => void;
  alarm: (cause: string) => void;                  // LATE, REMOVED, UNSURE or UNREAD: one message while it lasts, two if a removal's follows another
  clearAlarm: () => void;
  later?: (run: () => void, ms: number) => () => void;   // the retry's timer; gives what cancels it (tests hand in their own)
  hush?: () => boolean;                            // true while another page's alarm already says the site gets nothing: this one's waits, but never a removal's
}
export interface CalendarDeps extends SenderDeps {
  took?: (days: DaysAhead, usual?: number | null) => void; // each set of days taken, for the reminders (reminders.ts), with his usual minutes when they came
  told?: (days: DaysAhead) => DaysAhead;           // these days as his phone words a reminder by; send() when that changes
}
export const timer = (run: () => void, ms: number) => { const t = setTimeout(run, ms); t.unref(); return () => clearTimeout(t); };

export type Went = "up" | "failed" | "unknown";       // unknown: nobody can tell, as while his devices can't be read

export class SealedSender<B extends { made: string }, D extends SenderDeps = SenderDeps> {
  protected days: B | null = null;                 // what the site should hold: his days ahead, or his open things (life.ts)
  private boxes: Record<string, string> | null = null;   // null while SiteAnswers can't tell, or hasn't yet
  private ids: string[] = [];                      // while it can't: the devices the list still names
  private sent = "";                               // the days and devices of the parcel the site last took
  private waits = "";                              // those of the one that failed last, until the retry's timer runs
  private cancel: (() => void) | null = null;
  private fails = 0;
  private left = 0;                                // devices whose box key is no real key, so left out
  private past = { n: 0, at: "" };                 // the number and time the site was last heard to hold, beside the kept ones
  private takes = false;                           // the site answered as one that takes a calendar, in this run
  private gone = false;                            // its last answer was that it has no calendar route
  private stepped = false;                         // it said so and was believed; again only at the next try
  private busy = false;
  private most = SEAL_MS;
  private last: Promise<void> = Promise.resolve();
  private said = new Set<string>();                // why nothing goes, each logged once until something does
  private late: number | null = null;              // since when a parcel is unsent
  private why = "";                                // why the last one didn't go; "" once the site holds what is wanted
  private seen = new Set<string>();                // the devices listed in this run: who the site's parcel may be for while the note can't be read
  private unread: number | null = null;            // since when the device list can't be read while the site holds a parcel
  private raised: string | null = null;            // the alarm that stands, "" for none; null at the start: one may, from before
  constructor(protected d: D, private page: Page<B>) {}
  private letIn(cause: string | null) { return cause === this.page.removed || cause === this.page.unsure; }
  // Whether its alarm stands, as far as this run knows.
  stands(): boolean { return !!this.raised; }
  // The same, because the site can't be reached: then no page can, and one alarm says so (house.ts, by main.ts).
  down(): boolean { return this.stands() && isOutage(this.why); }
  protected log(line: string) { this.d.log(`[cain] link: ${this.page.name} on his site: ${line}`); }

  // What is kept on disk, never behind what the site was heard to hold. `for` is null when it can't be read: the
  // parcel may be sealed for anyone.
  protected kept(): { for: string[] | null; n: number; at: string; none: boolean } {
    const k = this.d.store.calendarFor(), p = this.past;
    // `none`: the site holds no parcel, as far as it can be known.
    return { none: !!k && !k.n && !may(k, this.takes) && !p.n, for: k?.for ?? null, n: Math.max(k?.n ?? 0, p.n), at: k && k.at > p.at ? k.at : p.at };
  }

  // The devices he has added now, each with its box key; null when that can't be told: then nothing is sealed. `ids`:
  // those a list like that still names, so one that is gone from it is shut out all the same, and everyone is when the note of who can open it can't be read either.
  devices(boxes: Record<string, string> | null, ids: string[] = []): void {
    this.boxes = boxes; this.ids = ids;
    for (const id of boxes ? Object.keys(boxes) : ids) this.seen.add(id);
    const kept = this.kept();
    // Unread while the site holds a parcel, whoever it is for and whatever the list still names: a file that can't be
    // read at all names nobody, and nothing new is sealed for anyone until it can.
    if (boxes) this.unread = null;
    else if (this.unread === null && !kept.none) this.unread = this.d.now();
    void this.send();
  }

  protected asSealed(days: B): B { return days; }

  // What the site should hold now, or null when there is nothing to send. Days older than what it holds are no use.
  private wanted(): { days: B; boxes: Record<string, string>; key: string } | null {
    const { boxes } = this, kept = this.kept();
    if (boxes && this.days && this.days.made >= kept.at) { const days = this.asSealed(this.days); return { days, boxes, key: canonical([days, boxes]) }; }
    if (boxes ? kept.for?.every((id) => Object.hasOwn(boxes, id)) : !this.ids.length || kept.for?.every((id) => this.ids.includes(id))) return null;
    // Made when the last one was, never now: days made before this went up, but after those, still replace it.
    const made = kept.at || momentOf(this.d.now());
    return { days: this.page.none(made), boxes: {}, key: "none" };
  }

  // The site just took these. Never throws.
  protected took(_days: B): void {}
  // Sends until the site holds what is wanted. One at a time: a change while one is on its way goes next. Never throws.
  send(): Promise<void> {
    if (!this.busy) { this.busy = true; this.last = this.loop(); }
    return this.last;
  }
  // The same, and whether the site holds what it should now. One that failed isn't tried before its time: then it says so at once.
  async now(): Promise<Went> {
    await this.send();
    try { const w = this.boxes && this.wanted(); return !w ? "unknown" : w.key === this.sent ? "up" : "failed"; } catch { return "unknown"; }
  }
  // `busy` ends in the same step as the last look at what is wanted, so no change falls between the two.
  private async loop(): Promise<void> {
    try {
      for (;;) {
        const w = this.wanted();
        if (!w || w.key === this.sent) { if (this.boxes) this.settled(); break; }
        if (w.key === this.waits) break;
        const why = await this.one(w).catch(() => "it couldn't be sealed or noted");
        if (why === AGAIN) continue;
        if (why === null) { this.took(w.days); this.sent = w.key; this.stepped = false; this.settled(true); continue; }
        this.failed(why, w);
      }
    } catch {
      // Nothing of it in the log: an error's own words might hold some.
      this.failed("an error of its own", null);
    } finally {
      try { this.watch(); } catch { this.log("couldn't raise the alarm"); }
      this.busy = false;
    }
  }
  private failed(why: string, w: { boxes: Record<string, string>; key: string } | null): void {
    if (!this.said.has(why)) { this.said.add(why); this.log(`not sent (${why}); trying again`); }
    let kept: ReturnType<SealedSender<B>["kept"]> | null = null;
    try { kept = this.kept(); } catch { /* its notes can't be read: late, as for any fault */ }
    this.why = why;
    // A site that holds none: its "not yet" ends what was late, and no answer (the network) says nothing of it. One that
    // may hold one is late like any other, but for its word that it takes no calendar.
    // An outage says nothing of a site that holds none, nor of one that may and was never heard to take a calendar;
    // nor is anything late while its last answer was that it takes none. An error of its own is told by day.
    const outage = isOutage(why);
    const quiet = !!kept && ((kept.none ? outage || why === NO_TOKENS || why === NO_KEY || why === this.page.noRoute : why === this.page.noRoute && !kept.n) || (!kept.n && (this.gone || (!this.takes && outage))));
    if (!quiet) this.late ??= this.d.now();
    else if (!outage) this.late = null;
    // A removal told of a calendar the site now says it never had is taken back.
    if (why === this.page.noRoute && kept?.none && this.letIn(this.raised)) { this.raised = ""; this.d.clearAlarm(); }
    this.waits = w?.key ?? "";
    this.cancel?.();
    this.cancel = (this.d.later ?? timer)(() => { this.cancel = null; this.waits = ""; this.stepped = false; void this.send(); }, Math.min(RETRY_MS * 2 ** Math.min(this.fails++, 10), RETRY_MAX_MS));
  }
  // Whether a device that is gone, or lapsed, may still open the site's parcel while the next one doesn't go. Never while the
  // site holds none. With no note to read: one this run saw go, or, while the parcel for no device is what doesn't go, any,
  // since one may have gone while Cain was down.
  // REMOVED when a device is known to be off his list, UNSURE when none is and the note can't say; "" for neither.
  private shut(): string {
    const { boxes, ids } = this, kept = this.kept();
    if (!this.why || kept.none || (this.why === this.page.noRoute && !kept.n)) return "";
    if ((kept.for ?? [...this.seen]).some((id) => (boxes ? !Object.hasOwn(boxes, id) : !ids.includes(id)))) return this.page.removed;
    return !kept.for && this.waits === "none" ? this.page.unsure : "";
  }
  // The site holds what is wanted. `took`: it just took it. An alarm from before a restart is over then too, but with no
  // days held that isn't known.
  private settled(took = false): void {
    if (took && this.said.size) this.log("it goes up again");
    if (took) this.said.clear();
    this.cancel?.(); this.cancel = null;
    this.waits = ""; this.fails = 0; this.late = null; this.why = "";
    if (this.unread === null) { if (this.raised || ((took || this.days) && this.raised === null)) { this.raised = ""; this.d.clearAlarm(); } }
    // While the list can't be read only the removal is over: the alarm goes back to the list, with no new message (notice.sh).
    else if (took && this.letIn(this.raised)) { this.raised = UNREAD; this.d.alarm(UNREAD); }
  }
  // The alarm: at once for a device still let in, for the rest after the page's lateMs.
  private watch(): void {
    const now = this.d.now(), long = (since: number | null) => since !== null && now - since >= this.page.lateMs;
    if (this.late !== null && this.late > now) this.late = now;             // the clock was set back
    if (this.unread !== null && this.unread > now) this.unread = now;
    const due = this.shut() || (long(this.late) ? this.page.late : long(this.unread) ? UNREAD : "");
    // One message while it lasts; a removal's goes over another cause, never over a removal's.
    if (!due || due === this.raised || (this.raised && (!this.letIn(due) || this.letIn(this.raised)))) return;
    if (!this.letIn(due) && this.d.hush?.()) return;
    this.raised = due;
    this.log(`alarm raised: ${due}`);
    this.d.alarm(due);
  }
  // One parcel sealed, signed and sent: null when the site took it, AGAIN, else why not. Its number is past the last one the
  // site took, and never before the days were made.
  // The sealed parcel, or why there is none. It sends and notes nothing, so one that is cut off ends for nobody.
  private async sealed({ days, boxes }: { days: B; boxes: Record<string, string> }) {
    const t = this.d.tokens(), key = await this.d.key(), signer = this.d.signer();
    if (!t) return NO_TOKENS;
    if (!key) return NO_KEY;
    if (!signer) return "the signing key can't be read";
    const ids = Object.keys(boxes).sort();
    const good: Record<string, string> = {};
    for (const id of ids) try {
      await crypto.subtle.importKey("raw", own(fromBase64(boxes[id])), { name: "ECDH", namedCurve: "P-256" }, false, []);
      good[id] = boxes[id];
    } catch { /* only this device goes without */ }
    const parcel = await this.page.seal(key.priv, days, good, Math.max(this.d.now(), this.kept().n + 1, Date.parse(days.made)));
    return { t, signer, ids, good, parcel };
  }
  private async one(w: { days: B; boxes: Record<string, string>; key: string }): Promise<string | null> {
    let stop = () => {};
    const cut = new Promise<string>((done) => { stop = timer(() => done(HUNG), this.most); }), ready = await Promise.race([this.sealed(w), cut]).finally(() => stop());
    if (typeof ready === "string") return ready;
    const { t, signer, ids, good, parcel } = ready;
    const left = ids.length - Object.keys(good).length;
    if (left !== this.left) this.log(`${left} of ${ids.length} devices left out: a bad key`);
    this.left = left;
    // Nothing waits from here to the send: a device removed while it was sealed is not in it.
    if (this.wanted()?.key !== w.key) return AGAIN;
    // Noted before it goes, since it may land with no answer. A file that can't be read is left so until the site took one.
    const before = this.d.store.calendarFor(), held = !!before && (before.n > 0 || may(before, this.takes));
    // `maybe` only for a site heard to take a calendar; until then who it goes to is noted and no more.
    const sure = this.takes && !!before && !before.n && !before.maybe;
    const noted = !!before && ids.length > 0 && (!held || sure || ids.some((id) => !before.for.includes(id)));
    if (noted) this.d.store.saveCalendarFor({ ...before, for: [...new Set([...before.for, ...ids])], ...(!before.n && this.takes ? { maybe: true } : {}) });
    const body: SignedUpload = { parcel, key_id: signer.key_id, sig: signer.sign(this.page.bytes(parcel, signer.key_id)) };
    let status: number, said: Record<string, unknown> = {};
    // It may have got there: noted as maybe there at once, but not while the site's last word was that it takes none.
    const mayBe = () => {
      this.gone = false;                           // it may have reached a route
      if (!before || before.n || before.maybe || !ids.length) return;
      try { this.d.store.saveCalendarFor({ for: [...new Set([...(held ? before.for : []), ...ids])], n: 0, at: before.at, maybe: true }); } catch { /* the next send notes it */ }
    };
    try {
      const r = await this.d.fetch(`https://${this.d.host}${this.page.path}`, { method: "PUT", redirect: "manual", signal: AbortSignal.timeout(15_000), body: JSON.stringify(body),
        headers: { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token, "content-type": "application/json" } });
      status = r.status;
      if (status === 404) await r.body?.cancel(); else { const j: unknown = await r.json().catch(() => null); if (j && typeof j === "object") said = j as Record<string, unknown>; }
    } catch (e) {
      if (!neverLeft(e)) { mayBe(); return NO_ANSWER; }
      if (noted) try { this.d.store.saveCalendarFor(before!); } catch { /* more noted than need be */ }
      return NEVER;
    }
    // Only the calendar's own route answers so, in the Worker's own shape; the same status from in front of it doesn't.
    const words = typeof said.error === "string", took = status === 200 && Number.isSafeInteger(said.stored);
    if (took || ((status === 409 || status === 400) && words)) this.takes = true;
    // In front of the site, which it never reached (Cloudflare's 522, 523, 530): as a send that never left.
    if (status === 522 || status === 523 || status === 530) {
      if (noted) try { this.d.store.saveCalendarFor(before!); } catch { /* more noted than need be */ }
      return NEVER;
    }
    this.gone = status === 404;
    // An error after the whole of it went: the site may have kept it.
    if (status >= 500) mayBe();
    if (status === 200 && !took) return "status 200: not the site's own answer";
    if (status === 200) {
      this.past = { n: parcel.n, at: parcel.at }; this.seen = new Set(ids);
      try { this.d.store.saveCalendarFor({ for: ids, ...this.past }); } catch { /* more noted than need be, and 409 says the rest: no harm */ }
      return null;
    }
    // It holds a later one: what it names is stepped past, once, and kept only when it takes the next. Only the number
    // steps: days go up with the time the specialist made them, never another (a parcel with no days has its own).
    if (status === 409 && !this.stepped && Number.isSafeInteger(said.n) && isMoment(said.at)) {
      const k = this.kept();
      this.stepped = true;
      this.past = { n: Math.max(k.n, said.n as number), at: said.at > k.at ? said.at : k.at };
      return AGAIN;
    }
    // Refused, so it isn't there: the note is as it was. With no route, nothing from before is there either, unless one
    // was noted as maybe there: a lost send may have landed, and a site put back to an older version holds it still.
    // Telling him of a removal wins over taking it back: no 404 ends that note, however many; the first parcel the site takes does.
    const bare = status === 404 && !this.kept().n && !before?.maybe;
    if (before && (bare || (noted && status >= 300 && status < 500 && status !== 409)))
      try { this.d.store.saveCalendarFor(bare ? { for: [], n: 0, at: "" } : before); } catch { /* more noted than need be */ }
    if (status === 404) return this.page.noRoute;
    // Cloudflare's own, for a site it couldn't reach: 504 and up, and any other 5xx but a 500 without the Worker's words.
    if (status >= 504 || (status > 500 && !words)) return NO_ANSWER;
    // The Worker's own words name a field or its clock.
    return `status ${status}${words && (status === 400 || status === 409) ? `: ${(said.error as string).replace(/[^\x20-\x7e]/g, "").slice(0, 80)}` : ""}`;
  }
}

const fits = (days: DaysAhead) => new TextEncoder().encode(canonical(days)).length <= DAYS_BYTES_MAX;
export class SiteCalendar extends SealedSender<DaysAhead, CalendarDeps> {
  constructor(d: CalendarDeps) { super(d, PAGE); }
  private long = false;                            // what the reminders add didn't fit the last time
  // Harness counts its days by a longer writing, so what this adds always fits. Any other's go without the minutes, but still say
  // that reminders are on if there is room for that: each event whose own minutes came keeps its name in an alert.
  protected override asSealed(days: DaysAhead): DaysAhead {
    const all = this.d.told?.(days) ?? days, long = !fits(all);
    if (long && !this.long) this.log("too long with the reminders' minutes, so it goes without them: an alert may not name its event");
    this.long = long;
    const less = all.remind ? { ...days, remind: true as const } : days;
    return long ? (fits(less) ? less : days) : all;
  }
  // The specialist's post. A refusal names the field, never what is in it. Beside the days it may have `usual`, his usual
  // reminder minutes, which stay here: no device needs them, and one that is no such number counts as left out.
  take(raw: string): { status: number; body: string } {
    const no = (status: number, said: string) => ({ status, body: JSON.stringify({ status: "refused", said }) });
    let b: unknown;
    try { b = JSON.parse(raw); } catch { return no(400, "not JSON"); }
    const problem = daysProblem(b);
    if (problem) return no(400, problem);
    const days = onlyKnown(b as DaysAhead);
    if (!fits(days)) return no(413, `over ${DAYS_BYTES_MAX} bytes: leave out the farthest days`);
    if (Date.parse(days.made) > this.d.now() + AHEAD_MS) return no(400, "made: ahead of the link's clock");
    // The site would refuse them; an old post sent again after a restart ends here too.
    if (days.made < this.kept().at) return no(409, "made: older than the days the site holds");
    // Days held from a clock that was ahead give way.
    if (this.days && days.made < this.days.made && Date.parse(this.days.made) <= this.d.now() + AHEAD_MS) return no(409, "made: older than the days held");
    this.days = days;
    // The reminders first: what goes up has the minutes they make of these days.
    const { usual } = b as { usual?: unknown };
    try { this.d.took?.(days, usual === null || isMinutes(usual) ? usual : undefined); } catch { this.d.log("[cain] link: his calendar: the reminders threw at these days"); }
    void this.send();
    return { status: 200, body: JSON.stringify({ status: "ok" }) };
  }
}
