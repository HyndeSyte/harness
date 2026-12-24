// His calendar for his site: the days ahead as the calendar specialist hands them over (POST /calendar, signed), sealed
// for the devices he added and sent to the site's Worker (surface/shared/calendar.ts has the shape and the sealing).
//
// The days are held in memory only. They are never written to disk, so they are taken outside the record of the
// specialist's operations (main.ts), and nothing here logs a title, a place, a time or a parcel: only states and counts.
// After a restart there are none until the specialist's next post; the site keeps the last parcel meanwhile.
// SiteAnswers calls devices() whenever it writes site.json and after every poll, so a device added, removed or lapsed
// gets a new parcel sealed and sent at once, and one that failed to go is tried again.
import { canonical } from "../surface/shared/canonical";
import { DAYS_BYTES_MAX, type DaysAhead, daysProblem, onlyKnown, parcelBytes, sealCalendar, type SignedParcel } from "../surface/shared/calendar";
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
  signer: () => Signer | null;                     // the snapshot's signing key, read when it is needed
  log: (line: string) => void;
}

export class SiteCalendar {
  private days: DaysAhead | null = null;
  private boxes: Record<string, string> | null = null;   // null until SiteAnswers first says which devices there are
  private sent = "";                               // the days and devices of the parcel the site last took
  private tried = "";                              // those of the one that failed last, tried again from `next` on
  private next = 0;
  private fails = 0;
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
    if (this.days && days.made < this.days.made) return no(409, "made: older than the days held");
    this.days = days;
    void this.send();
    return { status: 200, body: JSON.stringify({ status: "ok" }) };
  }

  // The devices he has added now, each with its box key.
  devices(boxes: Record<string, string>): void { this.boxes = boxes; void this.send(); }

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
        if (!this.days || !this.boxes) return;
        const days = this.days, boxes = this.boxes;
        const want = canonical([days, boxes]);
        if (want === this.sent || (want === this.tried && this.d.now() < this.next)) return;
        const why = await this.one(days, boxes).catch(() => "it couldn't be sealed");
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
    this.n = Math.max(this.d.now(), this.n + 1);
    const parcel = await sealCalendar(key.priv, days, boxes, this.n);
    const body: SignedParcel = { parcel, key_id: signer.key_id, sig: signer.sign(parcelBytes(parcel, signer.key_id)) };
    try {
      const r = await this.d.fetch(`https://${this.d.host}/calendar`, { method: "PUT", redirect: "manual", signal: AbortSignal.timeout(15_000), body: JSON.stringify(body),
        headers: { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token, "content-type": "application/json" } });
      await r.body?.cancel();
      return r.status === 200 ? null : r.status === 404 ? "the site doesn't take a calendar yet" : `status ${r.status}`;
    } catch { return "no answer"; }
  }
}
