// Did a device of his show each reminder? The site keeps what none has confirmed (shared/moments.ts, Unconfirmed), and this
// asks it each minute while reminders may be on there. A reminder still open 4 minutes after its push went, by the clock
// of the answer itself, is told him by Home Assistant and his bot (notice.sh, reminder-missed). What he was told is kept
// in memory only: after a restart one still open can be told again.
//
// Told is notice.sh's word that one of the two took it, and nothing else, for the ones its text covers. Without it, it is
// tried each minute while the reminder is open, and each 2 minutes while the site then says nothing. How many ended with no
// word from his phone the site counts, and Cain gets each new one. An answer that doesn't count changes nothing; for how long
// none has, reminders.ts asks (silent).
import { isUnconfirmed, SHOWN_PATH, type Unconfirmed } from "../surface/shared/moments";
import type { Tokens } from "./site";

const MIN = 60_000, WAIT_MS = 15_000;
export const LATE_MIN = 4;
export const SILENT_MS = 7 * MIN;
const AGAIN_MS = 2 * MIN;                          // how long after an answer what it left to tell is told without another
const OPEN_MIN = 8;                                // how long after its push the site keeps one open at least
export const HUSH = "Nothing to tell him: a reminder he would miss is told him by itself.";
const WORDS_MAX = 120;                             // notice.sh cuts at 160
// The count doesn't say which, and one that was told him may have been confirmed since: so never that he knows of them.
export const lostLine = (n: number) => `${n} of his reminders ended with no word from any of his devices that it showed ${n === 1 ? "it" : "them"}. The count doesn't say which, so he may not have been told.`;
export const ANEW_LINE = "His site's count of reminders that no device of his confirmed began again, so its store was emptied or put back. What it counted since the last answer before that is lost, and as far as home knows he wasn't told of it.";

export interface ShownDeps {
  host: string;
  steady: () => number;
  fetch: typeof fetch;
  tokens: () => Tokens | null;
  // Where to look in his calendar, and the minute its event starts: "for 10:30 AM"; "" when no time is known; null: it may be soon.
  say: (at: number, end: number) => [start: number, words: string] | null;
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
  open = new Map<string, Row & { told: boolean }>();
  private site = 0;                                // the site's time in the last answer
  private ran = 0;                                 // when what is late was last looked for
  grew = false;                                    // some ended with no word from his phone, by the last answer
  private ended: number | null = null;             // as last counted in this run, whatever the disk does
  private busy: Promise<void> | null = null;
  private telling: Promise<void> | null = null;
  constructor(private d: ShownDeps) {}
  idle = async () => { await this.busy; await this.telling; };
  // For how long no answer has counted.
  silent = () => (this.last === null ? 0 : this.d.steady() - this.last);
  // When one last counted; null: none yet. And whether one that it said is open is confirmed by nobody, nor told him.
  get heardAt() { return this.got ? this.last : null; }
  owes = () => [...this.open.values()].some((r) => !r.told);
  hears = () => this.got && this.silent() < SILENT_MS;
  // `may`: his reminders may be on at the site. Never two questions at once, and it never throws.
  tick(may: boolean): void {
    const t = this.d.steady();
    if (!may) { this.last = null; this.got = false; this.open.clear(); return; }
    this.last ??= t;
    if (this.got && t - this.ran >= AGAIN_MS) this.late();
    if (this.busy || t - this.asked < MIN) return;
    this.asked = t;
    this.busy = this.ask().then(async (a) => { await this.telling; if (a && this.last !== null) this.heard(a); this.d.wrong("what his phone showed", false); })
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
    this.site = a.now; this.late();                              // before the count, so nothing wrong there keeps one from him
    this.counted(a.ended);
  }
  // By the time of the last answer: what it called late is so, whatever came of it since. A younger one isn't known to be.
  private late(): void {
    if (this.telling) return;
    const now = this.site; let threw = false; this.ran = this.d.steady();
    const say = [...this.open.values()].filter((r) => !r.told && now - r.from * MIN >= LATE_MIN * MIN)
      .flatMap((r) => {
        let said: ReturnType<ShownDeps["say"]> = [0, ""]; // an error here costs him the time, not the word
        try { said = this.d.say(r.at, r.end); } catch { threw = true; }
        const [start, words] = said ?? [0, ""];
        return !said && Math.max(r.end, r.from + OPEN_MIN) * MIN - now > AGAIN_MS ? [] : [{ key: keyOf(r), start, words }];
      }).sort((a, b) => a.start - b.start);
    this.d.wrong("a reminder's time", threw);
    if (!say.length) return;
    // One that is open no more when this comes back is in `open` no more: what it says then counts for nothing.
    // Each is told only by a text that covers it: by its time, as one after the first, or as one with no time.
    const all = [...new Set(say.map((s) => s.words).filter(Boolean))], joined = all.join(" and "), blank = say.filter((s) => !s.words).length;
    const words = (joined.length > WORDS_MAX ? `${all[0]}, and what comes after it` : joined)
      + (joined && blank ? `, and for ${blank > 1 ? "others" : "another"} whose time isn't known` : "");
    this.telling = (async () => this.d.tell(words))()
      .then((ok) => { if (ok) for (const { key } of say) { const o = this.open.get(key); if (o) o.told = true; } this.d.wrong("telling him of one", false); })
      .catch(() => this.d.wrong("telling him of one", true)).finally(() => { this.telling = null; });
  }
  // The number only grows, but at a store begun again: then all of it is new. Kept here and on disk before it is said, so
  // a disk that fails doesn't say it each minute.
  private counted(ended: number): void {
    const before = this.ended ?? this.d.count.read(), anew = ended < before, n = anew ? ended : ended - before;
    this.ended = ended; this.grew = ended !== before;
    if (ended === before) return;
    try { this.d.count.write(ended); } finally {
      if (anew) this.d.line(ANEW_LINE);
      if (n) this.d.line(lostLine(n));
    }
  }
}
