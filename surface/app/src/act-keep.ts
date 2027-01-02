// His taps on his own list, kept on this device until home has said how each one ended, and for a month after so it can be
// undone. Plain code with nothing of the browser's in it but what it is handed, so the same lines run in the App's own tests
// (cain/tests/site-page-acts.test.ts). src/acts.tsx runs it for the pages; nothing else makes, sends or follows a tap.
//
// What must always be true:
// - A tap is written down here before it is sent. One that can't be written isn't sent, and he is told.
// - One tap acts once. It has one nonce for life. Home takes no copy signed over ten minutes ago, so a later one has its
//   time signed again and nothing else. Home keeps what became of a nonce for UNDO_DAYS from when it took it up: the same
//   signed copy again gets the same end, one signed at another time gets "not", and neither acts. A tap is given up long
//   before home forgets (WAIT_MS).
// - A send counts as one that may have gone unless it is certain it didn't (NOT_GONE). Such a tap isn't taken back here:
//   once home has it, it is undone.
// - He is told it was refused only on a word of home's that speaks for every copy that may have gone. Otherwise he is told
//   that it isn't known (NO_WORD). A word that it went through counts whenever it comes.
// - A no, or that it was given up, is kept until its own line, by name, stood where he could see it (drew), and the time it
//   stays counts from the first time it did, on every tab. Nothing else makes it seen. An unseen one goes sooner only as the
//   oldest of more than UNSEEN_MAX: the pages say how many there are.
// - That it was seen is written by itself (SHOWN_KEY), so seeing a line never writes over how a tap ended.
// - Nothing is dropped here but as it was read: one that another tab wrote since stays.
// - A record is its device's own, by its name. Another device's is never opened or changed. One that can't be read is left
//   as it is, and one of this device's is counted (`trouble`). Any of them goes only once it was written so long ago that
//   its own device would have let go of it, but for a no that nobody saw (DEAD_MS).
// - Every send home could still answer is listed. At SENDS_MAX of them no more copies are made: the tap waits (atCap).
// - One tap that can't be read, written or sent stops no other, and what went wrong with it is its own.
// - Once the device is removed here (forgetActs), no tab writes or sends for it.
// - What is written is sealed with this device's own key: which thing and what he did are not readable in the browser's
//   store. Only how many there are and when each was written shows. (A message waiting to be sent is kept in plain words:
//   src/outbox.ts.)
// - One thing has at most one tap on its way. Every tab reads and writes under one lock, so two tabs are one page here.
//   Where the browser has no such lock, nothing is called back: another tab may be sending it.
// - An undo is only of what can be undone by then (canUndo), whatever the page that asks for it shows.
import { ACT_SAID, ACT_TEXT, type ActOn, actProblem, actSet, signAct, type SignedAct, UNDO_DAYS } from "../../shared/act";
import { type Envelope, signWithDevice } from "../../shared/answer";
import { canonical, hex, isPlainObject } from "../../shared/canonical";
import { asItCame, type Life, NO_WORDS, type Thing } from "../../shared/life";
import { agreed, enc, jsonOf, messageBytes, openWith, randomBytes, rawOf, sealMessage, sealWith } from "../../shared/talk";
import type { AnswerResult } from "../../shared/v6";
import { plusDays } from "./calendar";

export const ACT_KEY = "cain-act:"; // then the device, then the tap
export const SHOWN_KEY = "cain-act-shown:"; // then the same: when he first saw the line of its no
export const GONE_KEY = "cain-acts-gone:"; // then a device removed in this browser
const LOCK = "cain-acts";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FRESH_MS = 9 * MIN; // a signed tap older than this is signed again: home takes none over ten minutes old
const POSTING_MS = 45_000; // how long a post in flight is left alone, by every tab
const OLD_SEND_MS = 15 * MIN; // a send with no word by now, once a later one was refused, no longer holds that word up
export const SOON_MS = 2 * MIN; // past this with no word: "Not taken yet, still trying"
const REFUSED_FOR_MS = DAY; // how long a refused tap is listed, once he could see it
const LATE_MAX = 3; // this many times too late to reach home: something is wrong that sending again won't mend
export const WAIT_MS = 7 * DAY; // a tap with no word by now is given up. Far less than UNDO_DAYS, for which home knows its nonce
const DEAD_MS = 60 * DAY; // over WAIT_MS and UNDO_DAYS together: no live record was last written this long ago, but a no that nobody saw
export const SENDS_MAX = 20;
export const UNSEEN_MAX = 50; // refusals nobody saw that are kept
const MANY = 10; // from this many on the wait doubles each time, so all of them together span the week a tap is kept
const NOT_GONE = ["offline", "signin", "full", "busy", "other"]; // what src/answers.ts says only when the site didn't take it
export const NOT_SENT = "It couldn't be sent for 7 days, so it was given up. Nothing changed";
export const NO_WORD = "Cain may have done this, but no word of it came back. Your list shows how it stands";

export type Failed = "offline" | "signin" | "other";
export type Sent = { ok: true } | { ok: false; failure: string };
export interface Kept {
  id: string;
  n: number; // its place in the order he tapped, whatever the clock said
  on: ActOn;
  thing: Thing; // as the page had it when he tapped, whole
  at: number; // when he tapped
  act: SignedAct; // as last signed: always the same nonce, the name home knows it by
  sends: { m: string; at: number; t: string }[]; // each that may have gone and wasn't too late: its message's nonce, when, and the time signed in it
  state: "waiting" | "applied" | "refused";
  next: number; // when to try next
  set: number; // when this was written: a clock that reads less has been set back
  tries: number;
  late: number; // times home said that what it got came too late
  failed?: Failed; // why the last post didn't go
  why?: string; // refused: home's word
  done?: string; // applied: its nonce, for undo
  heard?: number; // when home's word was read here
  shown?: number; // refused: when a page he can see first drew its line
  // applied: a list made after this has the change in it. The time home gives the board its word came on. None where it was
  // held for refused before: lists went by in between, and the one here may be of after something else was done.
  made?: string;
  did?: number; // applied: when home did it, within the ten minutes it allows: the time signed in the copy it took
}
export interface ActDeps {
  ls: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length"> | null;
  sender: { id: string; key: CryptoKey; box: CryptoKeyPair };
  inbox: () => string | null; // home's key, or null while nothing can go
  post: (e: Envelope) => Promise<Sent>;
  list: () => Pick<Life, "made" | "tz" | "things"> | null; // the newest here, untouched
  now: () => number;
  locks?: { request: <T>(name: string, run: () => Promise<T>) => Promise<T> };
  wait?: (tries: number) => number; // before the next try after a post that didn't go
}
// kept: on its way. waits: one for this thing is already on its way, or its word isn't on the list yet. full: this device
// couldn't write it down, so nothing was sent.
export type Tapped = "kept" | "waits" | "full";
// unread: this device's taps that are here and can't be read, by the name each is stored under. unsaved: the ids of those
// whose own last change couldn't be written down.
export interface Trouble { unread: readonly string[]; unsaved: readonly string[] }
export const TOLD_KEY = "heycain-taps-unread"; // the ones he was told of and closed (src/components/TapTrouble.tsx)

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const undoes = (r: Kept): string | null => (r.on.act === "undo" ? r.on.undoes : null);
const isKept = (o: unknown): o is Kept =>
  isPlainObject(o) && typeof o.at === "number" && isPlainObject(o.on) && isPlainObject(o.thing) && Array.isArray(o.sends) && typeof o.next === "number" && typeof o.n === "number" && typeof o.set === "number" && ["waiting", "applied", "refused"].includes(String(o.state)) && actProblem(o.act) === null;

export class ActKeep {
  private seen = new Map<string, { raw: string; rec: Kept; old?: number }>(); // old: when it was seen, in a record that still held that itself
  private all: readonly Kept[] = [];
  private busy = new Map<string, ActOn>(); // things with a tap being written, this instant, and what it does
  private turn: Promise<unknown> = Promise.resolve();
  private keyed: Promise<CryptoKey> | null = null;
  private hearing = new Set<() => void>();
  private bad: Trouble = { unread: [], unsaved: [] };
  private failed = new Map<string, number>(); // when a tap's own write last failed
  private drawn = new Map<string, number>(); // when a line was drawn, for a store that takes no more
  constructor(private d: ActDeps) {}

  /** Newest first. The same array until something changes. */
  list = (): readonly Kept[] => this.all;
  hear = (f: () => void) => {
    this.hearing.add(f);
    return () => void this.hearing.delete(f);
  };
  /** What he should be told is wrong. The same object until it changes. */
  trouble = (): Trouble => this.bad;
  private tell(more: Partial<Trouble>) {
    const to = { ...this.bad, ...more };
    if (same(to.unread, this.bad.unread) && same(to.unsaved, this.bad.unsaved)) return;
    this.bad = to;
    this.hearing.forEach((f) => f());
  }
  private mark(id: string, at: number | null) {
    if (at === null) this.failed.delete(id);
    else this.failed.set(id, at);
    this.tell({ unsaved: [...this.failed.keys()].sort() });
  }
  private set(all: Kept[]) {
    all.sort((a, b) => b.n - a.n || (a.id < b.id ? 1 : -1));
    if (all.length === this.all.length && all.every((r, i) => r === this.all[i])) return;
    this.all = all;
    this.hearing.forEach((f) => f());
  }
  /** Whether this device was removed in this browser, in any tab. */
  private gone = (): boolean => !!this.d.ls && this.d.ls.getItem(GONE_KEY + this.d.sender.id) !== null;
  private name = (id: string) => `${ACT_KEY}${this.d.sender.id}:${id}`;
  private shownAs = (id: string) => `${SHOWN_KEY}${this.d.sender.id}:${id}`;

  private key(): Promise<CryptoKey> {
    const { box } = this.d.sender;
    return (this.keyed ??= rawOf(box.publicKey).then((raw) => agreed(box.privateKey, raw, enc.encode("heycain-act-kept"), "heycain-act-kept")).catch((e) => {
      this.keyed = null; // the next try makes it anew
      throw e;
    }));
  }
  private async read(): Promise<Kept[]> {
    const { ls, now } = this.d;
    const out: Kept[] = [];
    if (!ls) return [...this.all];
    const unread: string[] = [];
    const mine = this.name("");
    for (const name of namesOf(ls)) {
      const raw = ls.getItem(name), id = name.slice(mine.length), own = name.startsWith(mine);
      if (raw === null) continue;
      const had = own ? this.seen.get(id) : undefined;
      let rec = had?.raw === raw ? had.rec : null, old = had?.old;
      if (!rec) {
        const box = jsonOf(enc.encode(raw)) as { w?: unknown; iv?: unknown; ct?: unknown } | null;
        const body = own && typeof box?.iv === "string" && typeof box.ct === "string" ? jsonOf(await openWith(await this.key(), box.iv, box.ct, enc.encode(name)).catch(() => null)) : null;
        rec = isKept(body) ? { ...body, id } : null;
        if (!rec) {
          if (typeof box?.w === "number" && now() - box.w > DEAD_MS) this.still(name, raw) && ls.removeItem(name);
          else if (own) unread.push(name);
          continue;
        }
        this.mark(id, null); // written since, by another tab
        old = rec.shown;
      }
      // A time still to come is from a clock that was ahead: what this tab knows itself counts before it.
      const mark = Number(ls.getItem(this.shownAs(id))), shown = mark > 0 && mark <= now() ? mark : (this.drawn.get(id) ?? old);
      if (shown !== rec.shown) rec = { ...rec, shown };
      this.seen.set(id, { raw, rec, old });
      // Past the time it can be undone, or a day after he saw that it was refused.
      if (rec.state === "refused" ? rec.shown !== undefined && now() - rec.shown > REFUSED_FOR_MS : rec.state === "applied" && now() - (rec.heard ?? rec.at) > UNDO_DAYS * DAY) {
        this.drop(rec, raw);
        continue;
      }
      out.push(rec);
    }
    const unseen = out.filter((r) => isUnseen(r, now())).sort((a, b) => b.n - a.n);
    for (const r of unseen.slice(UNSEEN_MAX)) if (this.drop(r, this.seen.get(r.id)?.raw)) out.splice(out.indexOf(r), 1);
    for (const id of [...this.failed.keys()]) if (!out.some((r) => r.id === id)) this.mark(id, null);
    this.tell({ unread });
    return out;
  }
  // False when it isn't there afterwards, whatever the store said.
  private async write({ shown: _s, ...of }: Kept): Promise<boolean> {
    const w = this.d.now(), rec: Kept = { ...of, set: w }, name = this.name(rec.id);
    const raw = JSON.stringify({ w, ...(await sealWith(await this.key(), enc.encode(JSON.stringify(rec)), enc.encode(name))) });
    let ok = false;
    try {
      if (this.gone()) return false;
      this.d.ls?.setItem(name, raw);
      ok = this.d.ls?.getItem(name) === raw;
    } catch {
      // Full, or not allowed: told below.
    }
    this.mark(rec.id, ok ? null : w);
    if (ok) this.seen.set(rec.id, { raw, rec });
    return ok;
  }
  private still = (name: string, raw: string) => this.d.ls?.getItem(name) === raw;
  // `raw`: only if it is still written as it was read. Reading takes time, and where the browser has no lock another tab writes then.
  private drop(rec: Kept, raw?: string): boolean {
    if (raw !== undefined && !this.still(this.name(rec.id), raw)) return false;
    for (const name of [this.name(rec.id), this.shownAs(rec.id)]) this.d.ls?.removeItem(name);
    this.seen.delete(rec.id);
    this.drawn.delete(rec.id);
    this.mark(rec.id, null);
    return true;
  }
  // One at a time over every tab, each over what is written now. A browser without the lock still has one page's turns, and
  // home, which takes a thing only as it was shown.
  private locked<T>(run: (all: Kept[]) => Promise<T>): Promise<T> {
    const whole = async () => {
      const got = await run(await this.read());
      // What was done stands, though the store can't be read again: then it is what was last read and written here.
      this.set(await this.read().catch(() => [...this.seen.values()].map((x) => x.rec)));
      return got;
    };
    const mine = this.turn.then(() => (this.d.locks ? this.d.locks.request(LOCK, whole) : whole()));
    this.turn = mine.catch(() => undefined);
    return mine;
  }
  look = (): Promise<void> => this.locked(async () => undefined);

  // The same tap at a new time: its nonce, and so its name at home, stays.
  private async again({ t }: SignedAct, at: number): Promise<SignedAct> {
    const to = { ...t, device: this.d.sender.id, at: new Date(at).toISOString() };
    return { t: to, sig: await signWithDevice(this.d.sender.key, enc.encode(canonical(to))) };
  }
  /** His tap. `thing` is the one on his list, untouched: what home checks is a digest of the whole of it, as it came. */
  async tap(on: ActOn, thing: Thing): Promise<Tapped> {
    if (this.busy.has(thing.k)) return "waits";
    this.busy.set(thing.k, on);
    try {
      const got = await this.locked(async (all): Promise<Tapped> => {
        if (this.blocks(all, on, thing)) return "waits";
        const now = this.d.now();
        const act = await signAct(this.d.sender.key, this.d.sender.id, on, asItCame(thing), new Date(now));
        const rec: Kept = { id: hex(randomBytes(12)), n: (all.length ? Math.max(...all.map((r) => r.n)) : 0) + 1, on, thing, at: now, act, sends: [], state: "waiting", next: now, set: now, tries: 0, late: 0 };
        if (await this.write(rec)) return "kept";
        this.drop(rec); // it may be there all the same, and he is told it isn't
        return this.gone() ? "waits" : "full";
      });
      if (got === "kept") void this.work().catch(() => undefined); // kept: it goes when next due
      return got;
    } finally {
      this.busy.delete(thing.k);
    }
  }
  /** Whether this very tap is on its way, or is being written down: a second press of the same button is no press that did nothing. */
  taking = (on: ActOn, k: string): boolean => same(this.busy.get(k) ?? null, on) || this.all.some((r) => r.thing.k === k && r.state === "waiting" && same(r.on, on));
  private blocks(all: readonly Kept[], on: ActOn, thing: Thing): boolean {
    const of = all.filter((r) => r.thing.k === thing.k);
    if (of.some((r) => r.state === "waiting")) return true;
    if (on.act === "undo") {
      const r = all.find((x) => x.done === on.undoes);
      return !r || canUndo(r, all, this.d.now()) !== "undo";
    }
    // A page still showing the thing as it was before a tap that went through: another tab, or a list on its way.
    const list = this.d.list();
    return !!list && isOlder(thing, all, list);
  }
  /** Takes back one that hasn't left this device. False when it may have gone, or may be going from a tab no lock holds off: then
   *  it is undone once home has it. Throws when it is still written here afterwards. */
  back = (id: string): Promise<boolean> =>
    this.locked(async (all) => {
      const r = all.find((x) => x.id === id);
      if (!this.d.locks || !r || r.state !== "waiting" || mayHaveGone(r)) return false;
      this.drop(r);
      if (this.d.ls && this.d.ls.getItem(this.name(id)) !== null) throw new Error("still here");
      return true;
    });
  undo(id: string, thing?: Thing): Promise<Tapped> {
    const r = this.all.find((x) => x.id === id);
    return r?.done ? this.tap({ act: "undo", undoes: r.done }, thing ?? r.thing) : Promise.resolve("waits");
  }

  /** Every tap here goes on under the device that takes this one's place in this browser, each by the nonce home knows it by:
   *  what waits still goes, and what was done can still be undone. Gives back what takes this device's own copies away, for
   *  when the other is in use: until then this one goes on with them. With `must`, null when one that waits found no room:
   *  then nothing has gone over, and this one is to stay in use. */
  give = (to: ActKeep, must: boolean): Promise<(() => void) | null> =>
    this.locked(async (all) => {
      const over: Kept[] = [];
      for (const r of [...all].sort((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting"))) {
        if (await to.write(r.state === "waiting" ? { ...r, act: await to.again(r.act, this.d.now()) } : r).catch(() => false)) over.push(r);
        else if (must && r.state === "waiting") return over.forEach((o) => to.drop(o)), null;
      }
      return () => over.forEach((r) => this.drop(r));
    });

  /** A page he can see has drawn the line of this one. Only the first time counts, and only of a no. */
  async drew(id: string): Promise<void> {
    const now = this.d.now();
    if (this.gone() || !this.all.some((r) => r.id === id && isUnseen(r, now))) return;
    this.drawn.set(id, now);
    await this.locked(async (all) => {
      try {
        const had = Number(this.d.ls?.getItem(this.shownAs(id))); // another tab may have been first
        if (all.some((r) => r.id === id) && !(had > 0 && had <= now)) this.d.ls?.setItem(this.shownAs(id), String(now));
      } catch {
        // Full: it counts here, and is said again on a page opened later.
      }
    });
  }

  /** When something is next due, or null when nothing waits. */
  due = (): number | null => {
    const n = this.d.now();
    // One the store wouldn't take is tried again in a minute, not at once.
    const all = this.all.filter((r) => r.state === "waiting").map((r) => Math.max(dueAt(r, n), this.paused(r.id, n) ? this.failed.get(r.id)! + MIN : 0));
    return all.length ? Math.min(...all) : null;
  };
  private paused(id: string, n: number): boolean {
    const at = this.failed.get(id);
    return at !== undefined && n >= at && n < at + MIN;
  }
  /** Sends what is due. `all`: the signal is back, so what certainly never left goes now. One that may have gone waits its turn. */
  async work(all = false): Promise<void> {
    const n = this.d.now();
    const over = (r: Kept) => isOver(r, n) && !this.paused(r.id, n);
    if (this.all.some(over))
      await this.locked(async (now) => {
        for (const r of now) if (over(r)) await this.write({ ...r, state: "refused", why: mayHaveGone(r) ? NO_WORD : NOT_SENT, heard: n }).catch(() => false);
      });
    const inbox = this.d.inbox();
    if (!inbox) return;
    for (const r of this.all.filter((x) => x.state === "waiting" && !this.paused(x.id, n) && (dueAt(x, n) <= n || (all && x.failed)))) await this.send(r.id, inbox, all).catch(() => undefined); // still due: the minute tries it again
  }
  private async send(id: string, inbox: string, now: boolean): Promise<void> {
    const m = hex(randomBytes(16));
    let at = 0;
    // Written as sent before it goes: a page closed in the middle knows it may have.
    const r = await this.locked(async (all) => {
      at = this.d.now(); // another tab may have held the lock for long
      const was = all.find((x) => x.id === id);
      if (!was || was.state !== "waiting" || isOver(was, at) || atCap(was) || (dueAt(was, at) > at && !(now && was.failed))) return null;
      const age = at - Date.parse(was.act.t.at);
      const act = age >= 0 && age < FRESH_MS ? was.act : await this.again(was.act, at);
      const { failed: _f, ...rest } = was;
      const sends = [...was.sends, { m, at, t: act.t.at }];
      // A clock that was ahead when he tapped would put off the time it is given up.
      const rec: Kept = { ...rest, act, at: Math.min(was.at, at), sends, next: at + POSTING_MS };
      return (await this.write(rec)) ? rec : null;
    });
    if (!r) return;
    const { sender } = this.d;
    let sent: Sent, left = false;
    try {
      const message = await sealMessage(sender.box, sender.id, inbox, { about: null, text: ACT_TEXT, act: r.act }, new Date(at).toISOString(), m);
      const sig = await signWithDevice(sender.key, messageBytes(message));
      if (this.gone()) return;
      left = true;
      sent = await this.d.post({ kind: "message", message, sig });
    } catch {
      sent = { ok: false, failure: left ? "threw" : "other" };
    }
    await this.locked(async (all) => {
      const was = all.find((x) => x.id === id);
      if (!was || was.state !== "waiting") return;
      const wait = (this.d.wait ?? backoff)(was.tries), n = this.d.now(), many = was.sends.length < MANY ? 0 : 10 * MIN * 2 ** (was.sends.length - MANY);
      // Taken: home's word comes with the board. None in an hour, and it is sent again.
      const { failed: _f, ...rest } = was;
      if (sent.ok) return void (await this.write({ ...rest, tries: 0, next: n + Math.max(HOUR, many) }));
      const not = NOT_GONE.includes(sent.failure);
      const failed: Failed = sent.failure === "offline" || sent.failure === "signin" ? sent.failure : "other";
      await this.write({ ...was, ...(not ? { failed } : null), tries: was.tries + 1, next: n + (not ? wait : Math.max(wait, many)), sends: not ? was.sends.filter((s) => s.m !== m) : was.sends });
    });
  }

  /** Home's word, from the signed board `made` then. True when one of them has just ended, so the list is worth reading again. */
  async heard(answers: readonly AnswerResult[] | undefined, made: string | undefined): Promise<boolean> {
    if (!answers?.length || !made) return false;
    const of = new Map(answers.map((a) => [a.nonce, a]));
    // A word that hasn't changed anything is not a reason to take the lock every few seconds.
    if (!this.all.some((r) => r.state !== "applied" && r.sends.some((s) => of.has(s.m)) && this.settle(r, of, made) !== r)) return false;
    return this.locked(async (all) => {
      let ended = false;
      for (const r of all) {
        const to = r.state === "applied" ? r : this.settle(r, of, made);
        if (to === r || !(await this.write(to).catch(() => false))) continue;
        ended ||= to.state !== "waiting";
      }
      return ended;
    });
  }
  private settle(r: Kept, of: ReadonlyMap<string, AnswerResult>, board: string): Kept {
    const n = this.d.now();
    // Any one of them that went through is the tap, even after another was refused.
    const took = r.sends.find((s) => of.get(s.m)?.state === "applied");
    if (took) {
      const { why: _w, failed: _f, ...rest } = r, list = this.d.list()?.made;
      // Home's clock writes both. Set back in between, the list here is the later one, and still hasn't the change.
      const made = list && Date.parse(list) > Date.parse(board) ? list : board;
      return { ...rest, state: "applied", done: r.act.t.nonce, heard: n, made: r.state === "refused" ? undefined : made, did: Math.min(Date.parse(took.t), n) };
    }
    if (r.state === "refused") return r;
    const end = (why: string): Kept => ({ ...r, state: "refused", why, heard: n });
    // Too late to reach home is not a no: it was never judged, and that copy never will be.
    const sends = r.sends.filter((s) => of.get(s.m)?.state !== "expired"), late = r.late + (sends.length < r.sends.length ? 1 : 0);
    const no = sends.filter((s) => of.get(s.m)?.state === "refused");
    if (no.length) {
      const why = of.get(no[no.length - 1].m)!.why ?? "";
      const open = sends.filter((s) => !of.has(s.m) && !no.some((x) => speaksFor(of.get(x.m)!.why, x, s)));
      if (!open.length) return end(why);
      // One of the others may still get its word.
      return open.some((s) => n - s.at >= 0 && n - s.at < OLD_SEND_MS) ? r : end(NO_WORD);
    }
    if (sends.length === r.sends.length) return r;
    if (late >= LATE_MAX && !sends.length) return end(of.get(r.sends[r.sends.length - 1].m)?.why ?? "");
    return { ...r, sends, late, next: sends.length ? r.next : n };
  }
}
// What home's no to one copy says of another with no word. That the thing changed or went is said only of a tap home hadn't
// taken up before. "not" is also what a copy gets when another, signed at another time, was: it speaks for its own time only.
// Any other no is of the one message.
const JUDGED: readonly string[] = [ACT_SAID.changed, ACT_SAID.gone];
const speaksFor = (why: string | null, x: Kept["sends"][number], s: Kept["sends"][number]) => JUDGED.includes(why ?? "") || (why === ACT_SAID.not && x.t === s.t);
const mayHaveGone = (r: Kept) => r.sends.length > 0;
/** It was sent as often as can be followed, and none has its word yet: it waits, and nothing more goes. */
export const atCap = (r: Kept) => r.state === "waiting" && r.sends.length >= SENDS_MAX;
/** A no whose line nobody has seen. One seen at a time still to come was seen before the clock was set back: it is said again. */
export const isUnseen = (r: Kept, now: number) => r.state === "refused" && (r.shown === undefined || r.shown > now);
const isOver = (r: Kept, now: number) => r.state === "waiting" && now - r.at >= WAIT_MS;
// A clock set back would leave it waiting for a time that is hours off: it is due.
const dueAt = (r: Kept, now: number) => (atCap(r) ? r.at + WAIT_MS : now < r.set - 5_000 ? now : Math.min(r.next, r.at + WAIT_MS));
const backoff = (tries: number) => Math.min(15_000 * 2 ** tries, 10 * MIN);
const namesOf = (ls: NonNullable<ActDeps["ls"]>, of = ACT_KEY) => Array.from({ length: ls.length }, (_, i) => ls.key(i)).filter((n): n is string => !!n?.startsWith(of));
/** This browser's locks, where it has them: one tab at a time writes. */
export function webLocks(): ActDeps["locks"] {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  return locks && { request: (name, run) => locks.request(name, run) as ReturnType<typeof run> };
}
// Every kept tap of this device, gone: it starts over, and its key with it. The mark comes first, so a tab that still has the
// key writes nothing more; then they go, under the lock, so what a tab was writing just then goes too.
export async function forgetActs(ls: ActDeps["ls"], device: string, locks?: ActDeps["locks"]): Promise<void> {
  if (!ls) return;
  const mark = () => {
    try {
      ls.setItem(GONE_KEY + device, "1");
      return true;
    } catch {
      return false; // full
    }
  };
  const marked = mark();
  const wipe = async () => {
    for (const of of [ACT_KEY, SHOWN_KEY]) for (const n of namesOf(ls, `${of}${device}:`)) ls.removeItem(n);
    // There is room now. If not: this tab has let go of the key anyway, and home takes nothing from a removed device.
    if (!marked) mark();
  };
  await (locks ? locks.request(LOCK, wipe) : wipe());
}

// --- what the pages draw -------------------------------------------------------------------------------------

// Those home has taken that the list here may be too old to show: it was made no later than the word. That it came after the tap
// says nothing. Of one made in the same second nobody can tell, and a change that is in it already is laid over nothing. Oldest first.
const inForce = (all: readonly Kept[], made: string | undefined) => all.filter((r) => r.state === "applied" && Date.parse(made ?? "") <= Date.parse(r.made ?? "")).reverse();
// The day home did it, where home is: what it wrote down, whenever this is drawn.
const dayOf = (r: Kept, tz: string) => new Date(r.did ?? r.heard ?? r.at).toLocaleDateString("en-CA", { timeZone: tz });
/** A thing with the change laid over it: what the shared actSet says, as home writes it. `today`: the day it was done. */
export function changed(t: Thing, on: ActOn, today: string): Thing {
  if (on.act === "undo") return t;
  const got = actSet(t, on, today);
  if ("no" in got) return t;
  const { set } = got;
  // A mark is over the words it was set on: with any of them changed there is none but the one the change itself carries.
  const other = Object.entries(set).some(([f, v]) => !NO_WORDS.includes(f) && !same(v, t[f as keyof Thing] ?? null));
  const all = { ...t, ...(other ? { shows: null } : null), ...set, ...(set.end ? { ended: today } : null) };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) as object as Thing;
}
/** The list as it stands once what home has taken is laid over it. A tap home hasn't taken changes nothing here. */
export function overlaid<T extends Thing>(things: readonly T[], all: readonly Kept[], { made, tz }: Pick<Life, "made" | "tz">): readonly T[] {
  const on = inForce(all, made);
  if (!on.length) return things;
  return things.map((t) => {
    let now: Thing = t;
    for (const r of on) {
      if (r.thing.k !== t.k) continue;
      const was = r.on.act === "undo" ? all.find((x) => x.done === undoes(r)) : undefined;
      // Undone before a newer list came: the undo was made on the list as it still was, not as the first tap left it.
      const then = was && changed(was.thing, was.on, dayOf(was, tz));
      if (was && then && (same(now, r.thing) || same(now, then))) now = was.thing; // as home does it: all of it, its mark too
      else if (!was && same(now, r.thing)) now = changed(now, r.on, dayOf(r, tz));
    }
    return now as T;
  });
}
/** Whether this copy of a thing is from before a tap home has already taken. */
export const isOlder = (t: Thing, all: readonly Kept[], list: Pick<Life, "made" | "tz">): boolean => !same(overlaid([t], all, list)[0], t);
/** Whether he said none of its options would do, home has that, and Cain hasn't changed it since: it is Cain's move, though the
 *  list can't say so. It is his again two days before a last day of it, so nothing runs out unseen. */
export function toldNone(t: Thing, all: readonly Kept[], today: string): boolean {
  if (!all.some((r) => r.state === "applied" && r.on.act === "pick" && r.on.pick === "none" && r.thing.k === t.k && !undone(r, all) && same(r.thing, t))) return false;
  return ![t.choice?.safe, t.guess ? undefined : t.by].some((d) => !!d && d <= plusDays(today, 2));
}
export const undone = (r: Kept, all: readonly Kept[]) => all.some((x) => x.state === "applied" && !!r.done && undoes(x) === r.done);
/** back: it hasn't left this device, so it is just taken back. undo: home has it and it is the last thing done here. */
export function canUndo(r: Kept, all: readonly Kept[], now: number): "back" | "undo" | null {
  if (r.state === "waiting") return mayHaveGone(r) ? null : "back";
  if (r.state !== "applied" || r.on.act === "undo" || undone(r, all) || now - r.at > UNDO_DAYS * DAY) return null;
  const later = all.filter((x) => x.thing.k === r.thing.k && x.n > r.n);
  return later.some((x) => x.state === "waiting" || (x.state === "applied" && x.on.act !== "undo" && !undone(x, all))) ? null : "undo";
}
