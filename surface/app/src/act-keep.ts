// His taps on his own list, kept on this device until home has said how each one ended, and for a month after so it can be
// undone. Plain code with nothing of the browser's in it but what it is handed, so the same lines run in the App's own tests
// (cain/tests/site-page-acts.test.ts). src/acts.tsx runs it for the pages; nothing else makes, sends or follows a tap.
//
// - A tap is written down here before it is sent. One that can't be written isn't sent.
// - What is written is sealed with this device's own key: which thing and what he did are not readable in the browser's
//   store. Only how many there are shows. (A message waiting to be sent is kept in plain words: src/outbox.ts.)
// - One thing has at most one tap on its way. Every tab reads and writes under one lock, so two tabs are one page here.
// - The same signed tap is sent again after a cut-off post, and home takes it once. Home takes none older than ten minutes,
//   so one that waited longer is signed again, over the same thing as he saw it: if the thing changed since, home says so.
import { ACT_TEXT, type ActOn, actProblem, actSet, signAct, type SignedAct, UNDO_DAYS } from "../../shared/act";
import { type Envelope, signWithDevice } from "../../shared/answer";
import { canonical, hex, isPlainObject } from "../../shared/canonical";
import type { Life, Thing } from "../../shared/life";
import { agreed, enc, jsonOf, messageBytes, openWith, randomBytes, rawOf, sealMessage, sealWith } from "../../shared/talk";
import type { AnswerResult } from "../../shared/v6";

export const ACT_KEY = "cain-act:";
const LOCK = "cain-acts";
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const FRESH_MS = 9 * MIN; // a signed tap older than this is signed again: home takes none over ten minutes old
const POSTING_MS = 45_000; // how long a post in flight is left alone, by every tab
const OLD_SEND_MS = 15 * MIN; // a send with no word by now, once a later one was refused, no longer holds that word up
export const SOON_MS = 2 * MIN; // past this with no word: "Not taken yet, still trying"
const REFUSED_FOR_MS = DAY; // how long a refused tap is listed
const LATE_MAX = 3; // this many times too late to reach home: something is wrong that sending again won't mend

export type Failed = "offline" | "signin" | "other";
export type Sent = { ok: true } | { ok: false; failure: string };
export interface Kept {
  id: string;
  on: ActOn;
  thing: Thing; // as the page had it when he tapped, whole
  at: number; // when he tapped
  act: SignedAct; // the newest signed
  sends: { m: string; a: string; at: number }[]; // each that may have gone: the message's nonce, the tap's own
  state: "waiting" | "applied" | "refused";
  next: number; // when to try next
  tries: number;
  late: number; // sends that reached home too late
  failed?: Failed; // why the last post didn't go
  why?: string; // refused: home's word
  done?: string; // applied: the name home knows it by, for undo
  heard?: number; // when home's word was read here
  made?: string; // how new the list was then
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

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const undoes = (r: Kept): string | null => (r.on.act === "undo" ? r.on.undoes : null);
const isKept = (o: unknown): o is Kept =>
  isPlainObject(o) && typeof o.at === "number" && isPlainObject(o.on) && isPlainObject(o.thing) && Array.isArray(o.sends) && typeof o.next === "number" && ["waiting", "applied", "refused"].includes(String(o.state)) && actProblem(o.act) === null;

export class ActKeep {
  private seen = new Map<string, { raw: string; rec: Kept }>();
  private all: readonly Kept[] = [];
  private busy = new Set<string>(); // things with a tap being written, this instant
  private turn: Promise<unknown> = Promise.resolve();
  private keyed: Promise<CryptoKey> | null = null;
  private hearing = new Set<() => void>();
  constructor(private d: ActDeps) {}

  /** Newest first. The same array until something changes. */
  list = (): readonly Kept[] => this.all;
  hear = (f: () => void) => {
    this.hearing.add(f);
    return () => void this.hearing.delete(f);
  };
  private set(all: Kept[]) {
    all.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
    if (all.length === this.all.length && all.every((r, i) => r === this.all[i])) return;
    this.all = all;
    this.hearing.forEach((f) => f());
  }

  private key(): Promise<CryptoKey> {
    const { box } = this.d.sender;
    return (this.keyed ??= rawOf(box.publicKey).then((raw) => agreed(box.privateKey, raw, enc.encode("heycain-act-kept"), "heycain-act-kept")));
  }
  private async read(): Promise<Kept[]> {
    const { ls, now } = this.d;
    const out: Kept[] = [];
    if (!ls) return [...this.all];
    const names = Array.from({ length: ls.length }, (_, i) => ls.key(i)).filter((n): n is string => !!n?.startsWith(ACT_KEY));
    for (const name of names) {
      const raw = ls.getItem(name), id = name.slice(ACT_KEY.length);
      if (raw === null) continue;
      let rec = this.seen.get(id)?.raw === raw ? this.seen.get(id)!.rec : null;
      if (!rec) {
        const box = jsonOf(enc.encode(raw)) as { iv?: unknown; ct?: unknown } | null;
        const body = typeof box?.iv === "string" && typeof box.ct === "string" ? jsonOf(await openWith(await this.key(), box.iv, box.ct, enc.encode(name))) : null;
        rec = isKept(body) ? { ...body, id } : null;
      }
      // Another device's, or broken, or past the time it can be undone.
      if (!rec || (rec.state !== "waiting" && now() - (rec.heard ?? rec.at) > (rec.state === "refused" ? REFUSED_FOR_MS : UNDO_DAYS * DAY))) {
        ls.removeItem(name);
        this.seen.delete(id);
        continue;
      }
      this.seen.set(id, { raw, rec });
      out.push(rec);
    }
    return out;
  }
  // False when it isn't there afterwards, whatever the store said.
  private async write(rec: Kept): Promise<boolean> {
    const name = ACT_KEY + rec.id, raw = JSON.stringify(await sealWith(await this.key(), enc.encode(JSON.stringify(rec)), enc.encode(name)));
    try {
      this.d.ls?.setItem(name, raw);
      if (this.d.ls?.getItem(name) !== raw) return false;
    } catch {
      return false;
    }
    this.seen.set(rec.id, { raw, rec });
    return true;
  }
  private drop(rec: Kept) {
    this.d.ls?.removeItem(ACT_KEY + rec.id);
    this.seen.delete(rec.id);
  }
  // One at a time over every tab, each over what is written now. A browser without the lock still has one page's turns, and
  // home, which takes a thing only as it was shown.
  private locked<T>(run: (all: Kept[]) => Promise<T>): Promise<T> {
    const whole = async () => {
      const got = await run(await this.read());
      this.set(await this.read());
      return got;
    };
    const mine = this.turn.then(() => (this.d.locks ? this.d.locks.request(LOCK, whole) : whole()));
    this.turn = mine.catch(() => undefined);
    return mine;
  }
  look = (): Promise<void> => this.locked(async () => undefined);

  private sign(on: ActOn, thing: Thing): Promise<SignedAct> {
    return signAct(this.d.sender.key, this.d.sender.id, on, thing, new Date(this.d.now()));
  }
  /** His tap. `thing` is the one on his list, untouched: what home checks is a digest of the whole of it. */
  async tap(on: ActOn, thing: Thing): Promise<Tapped> {
    if (this.busy.has(thing.k)) return "waits";
    this.busy.add(thing.k);
    try {
      const got = await this.locked(async (all): Promise<Tapped> => {
        if (this.blocks(all, on, thing)) return "waits";
        const now = this.d.now();
        const rec: Kept = { id: hex(randomBytes(12)), on, thing, at: now, act: await this.sign(on, thing), sends: [], state: "waiting", next: now, tries: 0, late: 0 };
        return (await this.write(rec)) ? "kept" : "full";
      });
      if (got === "kept") void this.work();
      return got;
    } finally {
      this.busy.delete(thing.k);
    }
  }
  private blocks(all: readonly Kept[], on: ActOn, thing: Thing): boolean {
    const of = all.filter((r) => r.thing.k === thing.k);
    if (of.some((r) => r.state === "waiting")) return true;
    if (on.act === "undo") return of.some((r) => r.state === "applied" && undoes(r) === on.undoes);
    // A page still showing the thing as it was before a tap that went through: another tab, or a list on its way.
    const list = this.d.list();
    return !!list && isOlder(thing, all, list, this.d.now());
  }
  /** Takes back one that hasn't left this device. False when it may have gone: then it is undone once home has it. */
  back = (id: string): Promise<boolean> =>
    this.locked(async (all) => {
      const r = all.find((x) => x.id === id);
      if (!r || r.state !== "waiting" || r.sends.length) return false;
      this.drop(r);
      return true;
    });
  undo(id: string, thing?: Thing): Promise<Tapped> {
    const r = this.all.find((x) => x.id === id);
    return r?.done ? this.tap({ act: "undo", undoes: r.done }, thing ?? r.thing) : Promise.resolve("waits");
  }

  /** When something is next due, or null when nothing waits. */
  due = (): number | null => this.all.filter((r) => r.state === "waiting").reduce<number | null>((a, r) => Math.min(a ?? Infinity, r.next), null);
  /** Sends what is due. `all`: the signal is back, so what a failed post put off goes now. */
  async work(all = false): Promise<void> {
    const inbox = this.d.inbox();
    if (!inbox) return;
    for (const r of this.all.filter((x) => x.state === "waiting" && (x.next <= this.d.now() || (all && x.failed)))) await this.send(r.id, inbox, all);
  }
  private async send(id: string, inbox: string, now: boolean): Promise<void> {
    const at = this.d.now(), m = hex(randomBytes(16));
    // Written as sent before it goes: a page closed in the middle knows it may have.
    const r = await this.locked(async (all) => {
      const was = all.find((x) => x.id === id);
      if (!was || was.state !== "waiting" || (was.next > at && !(now && was.failed))) return null;
      const age = at - Date.parse(was.act.t.at);
      const act = age >= 0 && age < FRESH_MS ? was.act : await this.sign(was.on, was.thing);
      const { failed: _f, ...rest } = was;
      const rec: Kept = { ...rest, act, sends: [...was.sends, { m, a: act.t.nonce, at }], next: at + POSTING_MS };
      return (await this.write(rec)) ? rec : null;
    });
    if (!r) return;
    const { sender } = this.d;
    let sent: Sent;
    try {
      const message = await sealMessage(sender.box, sender.id, inbox, { about: null, text: ACT_TEXT, act: r.act }, new Date(at).toISOString(), m);
      sent = await this.d.post({ kind: "message", message, sig: await signWithDevice(sender.key, messageBytes(message)) });
    } catch {
      sent = { ok: false, failure: "other" };
    }
    await this.locked(async (all) => {
      const was = all.find((x) => x.id === id);
      if (!was || was.state !== "waiting") return;
      const wait = (this.d.wait ?? backoff)(was.tries), n = this.d.now();
      // Taken: home's word comes with the board. None in an hour, and it is sent again.
      if (sent.ok) return void (await this.write({ ...was, tries: 0, next: n + HOUR }));
      const gone = sent.failure === "unconfirmed";
      const failed: Failed = sent.failure === "offline" || sent.failure === "signin" ? sent.failure : "other";
      await this.write({ ...was, failed, tries: was.tries + 1, next: n + wait, sends: gone ? was.sends : was.sends.filter((s) => s.m !== m) });
    });
  }

  /** Home's word, from the signed board. True when one of them has just ended, so the list is worth reading again. */
  async heard(answers: readonly AnswerResult[] | undefined): Promise<boolean> {
    if (!answers?.length) return false;
    const of = new Map(answers.map((a) => [a.nonce, a]));
    // A word that hasn't changed anything is not a reason to take the lock every few seconds.
    if (!this.all.some((r) => r.state !== "applied" && r.sends.some((s) => of.has(s.m)) && this.settle(r, of) !== r)) return false;
    return this.locked(async (all) => {
      let ended = false;
      for (const r of all) {
        const to = r.state === "applied" ? r : this.settle(r, of);
        if (to === r || !(await this.write(to))) continue;
        ended ||= to.state !== "waiting";
      }
      return ended;
    });
  }
  private settle(r: Kept, of: ReadonlyMap<string, AnswerResult>): Kept {
    const n = this.d.now(), made = this.d.list()?.made ?? "";
    // Any one of them that went through is the tap, even after another was refused.
    const yes = r.sends.find((s) => of.get(s.m)?.state === "applied");
    if (yes) {
      const { why: _w, failed: _f, ...rest } = r;
      return { ...rest, state: "applied", done: yes.a, heard: n, made };
    }
    if (r.state === "refused") return r;
    // Too late to reach home is not a no: it was never judged.
    const sends = r.sends.filter((s) => of.get(s.m)?.state !== "expired"), late = r.late + (r.sends.length - sends.length);
    const last = r.sends[r.sends.length - 1], word = last && of.get(last.m);
    const open = sends.some((s) => !of.has(s.m) && n - s.at < OLD_SEND_MS);
    if (word?.state === "refused" && !open) return { ...r, state: "refused", why: word.why ?? "", heard: n, made };
    if (sends.length === r.sends.length) return r;
    if (late >= LATE_MAX && !sends.length) return { ...r, sends, late, state: "refused", why: word?.why ?? "", heard: n, made };
    return { ...r, sends, late, next: sends.length ? r.next : n };
  }
}
const backoff = (tries: number) => Math.min(15_000 * 2 ** tries, 10 * MIN);
// Every kept tap of this browser, gone: this device starts over, and its key with it.
export function forgetActs(ls: ActDeps["ls"]) {
  if (!ls) return;
  const names = Array.from({ length: ls.length }, (_, i) => ls.key(i));
  for (const n of names) if (n?.startsWith(ACT_KEY)) ls.removeItem(n);
}

// --- what the pages draw -------------------------------------------------------------------------------------

// Those home has taken that the list here is too old to show: no newer one has come since the word did. Oldest first.
const inForce = (all: readonly Kept[], made: string | undefined) => all.filter((r) => r.state === "applied" && !!made && !!r.made && made <= r.made).reverse();
/** A thing with the change laid over it, by the shared rule for what a tap changes. */
export function changed(t: Thing, on: ActOn, today: string): Thing {
  if (on.act === "undo") return t;
  const got = actSet(t, on, today);
  if ("no" in got) return t;
  const { set } = got;
  const kept = Object.fromEntries(Object.entries({ ...t, ...set, ...(set.end ? { ended: today } : null) }).filter(([, v]) => v !== null));
  return kept as object as Thing;
}
/** The list as it stands once what home has taken is laid over it. A tap home hasn't taken changes nothing here. */
export function overlaid<T extends Thing>(things: readonly T[], all: readonly Kept[], made: string, today: string): readonly T[] {
  const on = inForce(all, made);
  if (!on.length) return things;
  return things.map((t) => {
    let now: Thing = t;
    for (const r of on) {
      if (r.thing.k !== t.k) continue;
      const was = r.on.act === "undo" ? all.find((x) => x.done === undoes(r)) : undefined;
      // Undone before a newer list came: the undo was made on the list as it still was, not as the first tap left it.
      if (was && (same(now, r.thing) || same(now, changed(was.thing, was.on, today)))) now = was.thing;
      else if (!was && same(now, r.thing)) now = changed(now, r.on, today);
    }
    return now as T;
  });
}
/** Whether this copy of a thing is from before a tap home has already taken. The day is the one where home is. */
export const isOlder = (t: Thing, all: readonly Kept[], { made, tz }: Pick<Life, "made" | "tz">, now: number): boolean =>
  !same(overlaid([t], all, made, new Date(now).toLocaleDateString("en-CA", { timeZone: tz }))[0], t);
/** Whether he said none of its options would do and Cain hasn't changed it since: it is Cain's move, though the list can't say so. */
export const toldNone = (t: Thing, all: readonly Kept[]): boolean => all.some((r) => r.state === "applied" && r.on.act === "pick" && r.on.pick === "none" && r.thing.k === t.k && !undone(r, all) && same(r.thing, t));
export const undone = (r: Kept, all: readonly Kept[]) => all.some((x) => x.state === "applied" && !!r.done && undoes(x) === r.done);
/** back: it hasn't left this device, so it is just taken back. undo: home has it and it is the last thing done here. */
export function canUndo(r: Kept, all: readonly Kept[], now: number): "back" | "undo" | null {
  if (r.state === "waiting") return r.sends.length ? null : "back";
  if (r.state !== "applied" || r.on.act === "undo" || undone(r, all) || now - r.at > UNDO_DAYS * DAY) return null;
  const later = all.filter((x) => x.thing.k === r.thing.k && x.at > r.at);
  return later.some((x) => x.state === "waiting" || (x.state === "applied" && x.on.act !== "undo" && !undone(x, all))) ? null : "undo";
}
