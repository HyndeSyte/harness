// Did his phone show each reminder? The site keeps what no iPhone has confirmed (shared/moments.ts, Unconfirmed), and this
// asks it each minute while reminders may be on there. A reminder still open 4 minutes after its push went, by the clock
// of the answer itself, is told him by Home Assistant and his bot (notice.sh, reminder-missed). What he was told is kept
// in memory only: after a restart one still open can be told again.
//
// Told is notice.sh's word that one of the two took it, and nothing else. Without it, it is tried each minute while the
// reminder is open. How many ended with no word from his phone the site counts, and Cain gets each new one. An answer that
// doesn't count changes nothing; for how long none has, reminders.ts asks (silent).
import { isUnconfirmed, SHOWN_PATH, type Unconfirmed } from "../surface/shared/moments";
import type { Tokens } from "./site";

const MIN = 60_000, WAIT_MS = 15_000;
export const LATE_MIN = 4;
export const SILENT_MS = 7 * MIN;
const OPEN_MIN = 8;                                // how long after its push the site keeps one open at least
const WORDS_MAX = 120;                             // notice.sh cuts at 160
export const lostLine = (n: number) => `${n} of his reminders ended with no word from his iPhone that it showed ${n === 1 ? "it" : "them"}.`;
export const ANEW_LINE = "His site's count of reminders that his phone didn't confirm began again, so its store was emptied or put back. What it counted since the last answer before that is lost.";

export interface ShownDeps {
  host: string;
  steady: () => number;
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  say: (at: number, end: number) => string | null;        // where to look in his calendar: "for 10:30 AM"; "" when no time is known; null: it may be soon
  tell: (words: string) => Promise<boolean>;       // true: one of the two took it
  line: (text: string) => void;                    // for Cain
  wrong: (part: string, now: boolean) => void;     // an error of this part's own
  count: { read(): number; write(n: number): void }; // `ended` as last said to Cain, kept over a restart
}
type Row = Unconfirmed["open"][number];
const keyOf = (r: Row) => `${r.at},${r.end}`;

export class Shown {
  private last: number | null = null;              // when an answer last counted, or the asking began; null: not asking
  private got = false;                             // one has counted since then
  private asked = -Infinity;
  private open = new Map<string, Row & { told: boolean }>();
  private ended: number | null = null;             // as last counted in this run, whatever the disk does
  private busy: Promise<void> | null = null;
  private telling: Promise<void> | null = null;
  constructor(private d: ShownDeps) {}
  idle = async () => { await this.busy; await this.telling; };
  // For how long no answer has counted.
  silent = () => (this.last === null ? 0 : this.d.steady() - this.last);
  get since() { return this.last; }
  hears = () => this.got && this.silent() < SILENT_MS;
  // `may`: his reminders may be on at the site. Never two questions at once, and it never throws.
  tick(may: boolean): void {
    const t = this.d.steady();
    if (!may) { this.last = null; this.got = false; this.open.clear(); return; }
    this.last ??= t;
    if (this.busy || t - this.asked < MIN) return;
    this.asked = t;
    this.busy = this.ask().then((a) => { if (a && this.last !== null) this.heard(a); this.d.wrong("what his phone showed", false); })
      .catch(() => this.d.wrong("what his phone showed", true)).finally(() => { this.busy = null; });
  }
  private async ask(): Promise<Unconfirmed | null> {
    const t = this.d.tokens();
    if (!t) return null;
    try {
      const r = await this.d.fetch(`https://${this.d.host}${SHOWN_PATH}`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(WAIT_MS),
        headers: { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token } });
      const body: unknown = r.status === 200 ? await r.json() : null;
      return isUnconfirmed(body) ? body : null;
    } catch { return null; }
  }
  private heard(a: Unconfirmed): void {
    this.last = this.d.steady(); this.got = true;
    const was = this.open;
    this.open = new Map(a.open.map((r) => [keyOf(r), { ...r, told: was.get(keyOf(r))?.told ?? false }]));
    this.late(a.now);                              // before the count, so nothing wrong there keeps one from him
    this.counted(a.ended);
  }
  private late(now: number): void {
    if (this.telling) return;
    let threw = false;
    const say = [...this.open.values()].filter((r) => !r.told && now - r.from * MIN >= LATE_MIN * MIN)
      .flatMap((r) => {
        let words: string | null = "";             // an error here costs him the time, not the word
        try { words = this.d.say(r.at, r.end); } catch { threw = true; }
        return words === null && Math.max(r.end, r.from + OPEN_MIN) * MIN - now > 2 * MIN ? [] : [{ key: keyOf(r), words: words ?? "" }];
      });
    this.d.wrong("a reminder's time", threw);
    if (!say.length) return;
    // One that is open no more when this comes back is in `open` no more: what it says then counts for nothing.
    const all = [...new Set(say.map((s) => s.words).filter(Boolean))], words = all.join(" and ");
    this.telling = (async () => this.d.tell(words.length > WORDS_MAX ? `${all[0]}, and what comes after it` : words))()
      .then((ok) => { if (ok) for (const { key } of say) { const o = this.open.get(key); if (o) o.told = true; } this.d.wrong("telling him of one", false); })
      .catch(() => this.d.wrong("telling him of one", true)).finally(() => { this.telling = null; });
  }
  // The number only grows, but at a store begun again: then all of it is new. Kept here and on disk before it is said, so
  // a disk that fails doesn't say it each minute.
  private counted(ended: number): void {
    const before = this.ended ?? this.d.count.read(), anew = ended < before, n = anew ? ended : ended - before;
    this.ended = ended;
    if (ended === before) return;
    try { this.d.count.write(ended); } finally {
      if (anew) this.d.line(ANEW_LINE);
      if (n) this.d.line(lostLine(n));
    }
  }
}
