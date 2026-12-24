// His calendar for his site: the days ahead as the calendar specialist hands them over (POST /calendar, signed), sealed
// for the devices he added and sent to the site's Worker (surface/shared/calendar.ts has the shape and the sealing).
//
// The days are held in memory only. They are never written to disk, so they are taken outside the record of the
// specialist's operations (main.ts), and nothing here logs a title, a place, a time or a parcel: only states and counts.
// After a restart there are none until the specialist's next post; the site keeps the last parcel meanwhile. The one
// thing kept on disk is which device ids that parcel may be sealed for (site.ts calendarFor), so a device removed while
// no days are held is still shut out at once: by a parcel with no days, sealed for no device, until the next post.
// SiteAnswers calls devices() whenever it writes site.json and after every poll, so a device added, removed or lapsed
// gets a new parcel sealed and sent at once, and one that failed to go is tried again.
import { canonical, fromBase64 } from "../surface/shared/canonical";
import { DAYS_BYTES_MAX, type DaysAhead, daysProblem, momentOf, onlyKnown, parcelBytes, sealCalendar, type SignedParcel } from "../surface/shared/calendar";
import { own } from "../surface/shared/talk";
import type { InboxKey } from "./talk";
import type { Tokens } from "./site";

export const CALENDAR_PATH = "/calendar";
// The one route that takes more than the link's usual body: the days as the specialist writes them, spaces and all.
export const CALENDAR_BODY = 2 * DAYS_BYTES_MAX;
export const bodyMax = (path: string, usual: number) => (path === CALENDAR_PATH ? CALENDAR_BODY : usual);
export const AHEAD_MS = 5 * 60_000;
export const RETRY_MS = 30_000;                    // after a send that failed, doubling up to RETRY_MAX_MS
export const RETRY_MAX_MS = 5 * 60_000;

export interface Signer { key_id: string; sign: (bytes: Uint8Array) => string }
export interface CalendarDeps {
  host: string;
  now: () => number;
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  key: () => Promise<InboxKey | null>;             // the Pi's inbox key; null until the site takes talk
  sealedFor: { load: () => string[] | null; save: (ids: string[]) => void };   // the ids the site's parcel may be sealed for; null: can't tell
  signer: () => Signer | null;                     // the snapshot's signing key, read when it is needed
  log: (line: string) => void;
}

export class SiteCalendar {
  private days: DaysAhead | null = null;
  private boxes: Record<string, string> | null = null;   // null until SiteAnswers says which devices there are, or while it can't tell
  private sent = "";                               // the days and devices of the parcel the site last took
  private tried = "";                              // those of the one that failed last, tried again from `next` on
  private next = 0;
  private fails = 0;
  private left = 0;                                // devices left out of the last parcel: their box key is no real key
  private n = 0;
  private busy = false;
  private last: Promise<void> = Promise.resolve();
  constructor(private d: CalendarDeps) {}
  private log(line: string) { this.d.log(`[cain] link: his calendar on his site: ${line}`); }

  // The specialist's post. A refusal names the field, never what is in it.
  take(raw: string): { status: number; body: string } {
    const no = (status: number, said: string) => ({ status, body: JSON.stringify({ status: "refused", said }) });
    let b: unknown;
    try { b = JSON.parse(raw); } catch { return no(400, "not JSON"); }
    const problem = daysProblem(b);
    if (problem) return no(400, problem);
    const days = onlyKnown(b as DaysAhead);
    if (new TextEncoder().encode(canonical(days)).length > DAYS_BYTES_MAX) return no(413, `over ${DAYS_BYTES_MAX} bytes: leave out the farthest days`);
    if (Date.parse(days.made) > this.d.now() + AHEAD_MS) return no(400, "made: ahead of the link's clock");
    // Days held from a clock that was ahead and is right now give way.
    if (this.days && days.made < this.days.made && Date.parse(this.days.made) <= this.d.now() + AHEAD_MS) return no(409, "made: older than the days held");
    this.days = days;
    void this.send();
    return { status: 200, body: JSON.stringify({ status: "ok" }) };
  }

  // The devices he has added now, each with its box key; null when the list can't be read (then nothing is sealed).
  devices(boxes: Record<string, string> | null): void { this.boxes = boxes; void this.send(); }

  // What the site should hold now, or null when there is nothing to send.
  private wanted(): { days: DaysAhead; boxes: Record<string, string>; key: string } | null {
    const { days, boxes } = this;
    if (!boxes) return null;
    if (days) return { days, boxes, key: canonical([days, boxes]) };
    if (this.d.sealedFor.load()?.every((id) => Object.hasOwn(boxes, id))) return null;
    const made = momentOf(this.d.now()), day = made.slice(0, 10);
    return { days: { v: 1, made, tz: "UTC", from: day, to: day, read: { me: null, family: null, work: null }, events: [], work: [] }, boxes: {}, key: "none" };
  }

  // Sends until what the site holds is these days for these devices. One at a time: a change while one is on its way
  // is seen when it ends, and goes next.
  send(): Promise<void> {
    if (!this.busy) { this.busy = true; this.last = this.loop(); }
    return this.last;
  }
  // `busy` ends in the same step as the last look at what is wanted, so no change falls between the two.
  private async loop(): Promise<void> {
    try {
      for (;;) {
        const w = this.wanted();
        if (!w) return;
        const want = w.key, wait = this.next - this.d.now();
        // A wait longer than any is from a clock that was ahead.
        if (want === this.sent || (want === this.tried && wait > 0 && wait <= RETRY_MAX_MS)) return;
        const why = await this.one(w.days, w.boxes).catch(() => "it couldn't be sealed or noted");
        if (why === null) {
          if (this.fails) this.log("it goes up again");
          this.sent = want; this.tried = ""; this.fails = 0;
          continue;
        }
        if (!this.fails) this.log(`not sent (${why}); trying again`);
        this.tried = want;
        this.next = this.d.now() + Math.min(RETRY_MS * 2 ** Math.min(this.fails++, 10), RETRY_MAX_MS);
      }
    } finally { this.busy = false; }
  }
  // One parcel sealed, signed and sent: null when the site took it, else why not. Its number is past every one before,
  // so the site never takes an older one, or one it had, in its place.
  private async one(days: DaysAhead, boxes: Record<string, string>): Promise<string | null> {
    const t = this.d.tokens(), key = await this.d.key(), signer = this.d.signer();
    if (!t) return "the site's tokens aren't set up";
    if (!key) return "the site doesn't take sealed text yet";
    if (!signer) return "the signing key can't be read";
    const now = this.d.now(), ids = Object.keys(boxes).sort();
    this.n = this.n > now + AHEAD_MS ? now : Math.max(now, this.n + 1);
    // A box key that is no real key costs only its own device.
    const good: Record<string, string> = {};
    for (const id of ids) try {
      await crypto.subtle.importKey("raw", own(fromBase64(boxes[id])), { name: "ECDH", namedCurve: "P-256" }, false, []);
      good[id] = boxes[id];
    } catch { /* left out, and counted below */ }
    const parcel = await sealCalendar(key.priv, days, good, this.n);
    const left = ids.length - Object.keys(good).length;
    if (left !== this.left) this.log(`${left} of ${ids.length} devices left out: their key can't be sealed for`);
    this.left = left;
    // Noted before it goes, since it may land with no answer: those noted already and these; then these alone.
    const noted = this.d.sealedFor.load() ?? [];
    if (ids.some((id) => !noted.includes(id))) this.d.sealedFor.save([...new Set([...noted, ...ids])]);
    const body: SignedParcel = { parcel, key_id: signer.key_id, sig: signer.sign(parcelBytes(parcel, signer.key_id)) };
    try {
      const r = await this.d.fetch(`https://${this.d.host}/calendar`, { method: "PUT", redirect: "manual", signal: AbortSignal.timeout(15_000), body: JSON.stringify(body),
        headers: { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token, "content-type": "application/json" } });
      await r.body?.cancel();
      if (r.status === 200) try { this.d.sealedFor.save(ids); } catch { /* more are noted than need be: no harm */ }
      return r.status === 200 ? null : r.status === 404 ? "the site doesn't take a calendar yet" : `status ${r.status}`;
    } catch { return "no answer"; }
  }
}
