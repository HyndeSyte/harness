// His taps on his own list (surface/shared/act.ts), carried out at home: the thing found and compared with what he saw, the
// change filed with the record keeper as the sender `site` (record/site.ts), and what it was kept so he can take it back.
// site.ts settleTalk has checked the device, both signatures and the clock before one comes here.
//
// What must always be true:
// - A thing changes only while it is as he saw it. Every try reads the file again and names the hash it read, so a change
//   made meanwhile, by Cain or by his other device, is never written over.
// - One tap acts once. Its nonce names its request, and what was asked is on disk before it goes: a restart asks for the
//   outcome of that request, or files the very same one again, which the keeper answers from its book. A tap that ended is
//   answered with that end, however often it is sent.
// - What the thing was is kept before the change goes, so a change that lands can be taken back for UNDO_DAYS, and only
//   while the thing is as that tap left it.
// - He is told it is done only on the keeper's word that it is in the record. While that word is out he is told nothing. A
//   word that can't be read is asked for again; after a day he is told that home can't tell, and Cain is told to look. A
//   word that comes after that is still taken: his site says it then, and undo works.
// - An end is on disk before anyone is told of it, with the line Cain is to hear, which goes only once he was told. Only "not found" means a file isn't there: any other error is looked at again.
// - It goes only if the device is still his at that moment (`still`). Once filed it is taken back only while the
//   keeper hasn't claimed it (record/site.ts takenName): a claimed one is waited for, and its end stands and can be undone.
// - Nothing logged holds a word or an id of the thing: only the act's name and how it ended.
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Outcome } from "../record/core";
import { SITE, SITE_SETS, siteSummary, takenName } from "../record/site";
import { thingHash } from "../record/things";
import { type Act, ACT_SAID, type ActSaid, actSet, actShown, UNDO_DAYS } from "../surface/shared/act";
import { momentOf } from "../surface/shared/calendar";
import { canonical } from "../surface/shared/canonical";
import { dayAt } from "../surface/shared/sealed";
import { writeSynced } from "./auth";
import { asSent, keyOf, listOf } from "./life";

export const ACT_TRIES = 3;                          // times the thing is read again after the file moved under a try
export const ACT_WAIT_MS = 12_000;                   // how long one go waits for the keeper: it looks every 2 seconds
export const ACT_ROUND_MS = 5_000;                   // after a wait with no word, the next taps of that round only look
export const ACT_READ_MS = 10 * 60_000;              // a list that can't be read this long ends the tap
export const ACT_KEEP_MS = 24 * 3600_000;            // and so does a keeper that hasn't taken it from its queue in a day

type Raw = Record<string, unknown>;
interface Kept {
  at: number;
  tap: string;                                       // the digest of the signed tap: another under its nonce is no repeat
  act: Act["act"];
  k: string;
  sent?: { id: string; body: string; n: number };    // the request the keeper has, until its outcome is read
  before?: Raw;                                      // the thing as it was
  after?: { now: string; id: string };               // its hash as the tap left it, and the request that did (the keeper's word)
  end?: "applied" | ActSaid | "device";              // device: taken back, its device gone
  tell?: string;                                     // Cain's line with that end, until he has it
  on?: string;                                       // lost: the message his site knows it by, for a word that comes late
  undoes?: string;                                   // and the tap it takes back
}
export type ActEnd = { end: "applied" | ActSaid } | { retry: string } | { gone: true };
export interface ActDeps {
  dir: string;                                       // the link's own folder: acts.json
  queue: string; outcomes: string;                   // the keeper's folders
  read: () => string | null;                         // state/life.json, as life.ts reads it
  keep: () => Uint8Array | null;                     // the Pi-only key of `k`
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  tell: (line: string) => void;                      // a line for Cain
  sent: () => void;                                  // the list goes to his site again
  log: (line: string) => void;
}

const isRaw = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const missing = (e: unknown) => (e as { code?: string }).code === "ENOENT";
const same = (a: unknown, b: unknown) => canonical(a ?? null) === canonical(b ?? null);

// The keeper's word as an end; and what taking a tap back needs once it went in. Taking one back is not itself taken back:
// the row it put back would not move with it.
const endOf = (o: Outcome) => (o.state === "done" ? "applied" : o.state === "conflict" ? "changed" : o.state === "rejected" ? "not" : "home");
const went = (k: Kept, o: Outcome): Kept => (o.state !== "done" || k.act === "undo" ? { ...k, before: undefined } : { ...k, after: o.tapped && { now: o.tapped.now, id: o.id } });

export class SiteActs {
  private begun: number;                             // when this run began
  private quiet = -Infinity;                         // when a wait last ended with no word
  constructor(private d: ActDeps) {
    this.begun = d.now();
    // What a stop left half filed: the keeper never reads these, and their taps are filed again.
    try { for (const n of readdirSync(d.queue)) if (/^\.site-[0-9a-f]{16}$/.test(n)) unlinkSync(join(d.queue, n)); } catch { /* the next start */ }
  }
  get path() { return join(this.d.dir, "acts.json"); }

  private load(): Record<string, Kept> {
    let text: string;
    try { text = readFileSync(this.path, "utf8"); } catch (e) { if (missing(e)) return {}; throw e; }
    try { const f: unknown = JSON.parse(text); if (isRaw(f) && f.v === 1 && isRaw(f.acts)) return f.acts as Record<string, Kept>; } catch { /* below */ }
    // Not one of ours: set aside, so his taps go on. What it held can't be taken back any more.
    renameSync(this.path, `${this.path}.bad`);
    this.d.log("what his taps changed couldn't be read; set aside as acts.json.bad, and those taps can't be taken back");
    return {};
  }
  private save(nonce: string, k: Kept, undone?: string): void {
    const all = this.load(), old = this.d.now() - UNDO_DAYS * 86_400_000;
    all[nonce] = k;
    // One taken back can't be again; the end it had stays, for a repeat of it.
    if (undone && all[undone]) { delete all[undone].before; delete all[undone].after; }
    for (const [n, x] of Object.entries(all)) if (!(x.at >= old)) delete all[n];
    writeSynced(this.path, JSON.stringify({ v: 1, acts: all }));
  }

  // Cain's lines, each told and then let go: a stop between the two tells one twice, never not at all.
  private pass(): void {
    const acts = this.load(), left = Object.values(acts).filter((k) => k.tell);
    for (const k of left) { this.d.tell(k.tell!); delete k.tell; }
    if (left.length) writeSynced(this.path, JSON.stringify({ v: 1, acts }));
  }
  // Every round (site.ts tick): a line a stop kept from Cain, and the keeper's word on a tap given up as lost. say: puts an
  // end on his site; false when it isn't there yet, and the next round says it again.
  round(say: (on: string, end: "applied" | ActSaid) => boolean): void {
    this.pass();
    for (const [nonce, k] of Object.entries(this.load())) {
      const o = k.end === "lost" && k.on && k.sent ? this.said(k.sent.id) : null;
      if (!o || o === "unread" || !say(k.on!, endOf(o))) continue;
      const { sent: _, on: __, undoes, ...rest } = went(k, o);
      this.save(nonce, { ...rest, end: endOf(o), tell: `The record keeper has now answered Dane's tap (${k.act}) on ${String(k.before!.id)} that nobody could speak for: ${o.state === "done" ? "it went in" : "it did not go in"}, and his site says so. Read it again in state/life.json.` }, o.state === "done" ? undoes : undefined);
      this.pass();
      this.d.sent();
    }
  }

  // One tap. first: when it was first taken up. still: whether its device is his at this moment.
  async take(t: Act, first: number, still: () => boolean, on?: string): Promise<ActEnd> {
    const tap = createHash("sha256").update(canonical(t)).digest("hex"), kept = this.load()[t.nonce];
    if (kept && kept.tap !== tap) return { end: "not" };
    if (kept?.end) return kept.end === "device" ? { gone: true } : { end: kept.end };
    let k: Kept = kept ?? { at: this.d.now(), tap, act: t.act, k: t.k };
    const end = (e: "applied" | ActSaid | "device", tell?: string): ActEnd => {
      const { sent: _, ...rest } = k;
      const left: Kept = e === "applied" ? rest : e === "lost" ? { ...k, on, undoes: t.undoes } : { at: k.at, tap, act: k.act, k: k.k };
      this.save(t.nonce, { ...left, end: e, tell }, e === "applied" ? t.undoes : undefined);
      this.d.log(`a tap on his list (${t.act}): ${e === "applied" ? "done" : e === "device" ? "taken back, its device gone" : ACT_SAID[e].toLowerCase()}`);
      if (tell) this.pass();
      return e === "device" ? { gone: true } : { end: e };
    };
    for (let n = k.sent?.n ?? 1; ; n++) {
      const fresh = !k.sent;
      if (!k.sent) {
        const m = await this.make(t, k);
        if (!still()) return { gone: true };         // nothing of it is with the keeper
        if ("end" in m) return end(m.end, m.tell);
        if ("retry" in m) return this.d.now() - first >= ACT_READ_MS ? end("home") : m;
        const id = `site-${t.nonce}-${n}`;
        k = { ...k, before: m.before, sent: { id, n, body: JSON.stringify({ id, from: SITE, kind: "change", summary: siteSummary(t.act), ops: [m.op] }) } };
        this.save(t.nonce, k);
      }
      const o = await this.outcome(k.sent!, k.at, still, fresh);
      if (!o) return { retry: "the record keeper hasn't said what became of it" };
      const id = String(k.before!.id);
      if (o === "never") return end(still() ? "home" : "device");
      if (o === "lost") return end("lost", `Nobody can say what became of Dane's tap (${t.act}) on ${id}: the record keeper's word on it is gone or can't be read. Look at ${id} in state/life.json, put it right, and tell him.`);
      if (o.state === "done") {
        k = went(k, o);
        const e = end("applied", still() ? undefined : `A tap on ${id} from his site went in, though its device was removed or ran out before he was told. Tell him, and put it back if he asks.`);
        this.d.sent();
        return e;
      }
      if (o.state !== "conflict") return end(endOf(o));
      if (n >= ACT_TRIES) return end("changed");
      k = { ...k, sent: undefined };
    }
  }

  // The change, from the file as it is now; or how the tap ends without one.
  private async make(t: Act, k: Kept): Promise<{ op: Raw; before: Raw } | { end: "applied" | ActSaid; tell?: string } | { retry: string }> {
    const text = this.d.read(), key = this.d.keep(), now = momentOf(this.d.now());
    const list = text !== null && key ? listOf(text, key, now) : null;
    if (!list || typeof list === "string") return { retry: "his list in the record can't be read" };
    const all = (JSON.parse(text!) as { things: unknown[] }).things;
    const raw = all.find((x): x is Raw => isRaw(x) && keyOf(key!, String(x.id)) === t.k), thing = asSent(list).list.things.find((x) => x.k === t.k);
    if (!raw || !thing) return { end: "gone" };
    const base = thingHash(raw), op = { op: "thing", item: String(raw.id), base, act: t.act, at: t.at };
    if (t.act === "undo") {
      const was = this.load()[t.undoes!], from = was?.before;
      if (!from || !was.after || was.k !== t.k || !(this.d.now() - was.at <= UNDO_DAYS * 86_400_000)) return { end: "not" };
      if (was.after.now !== base) return { end: "changed" };
      // `moved` always, so the thing is as it was to the last field, but for a mark a tap took off (`shows`): no tap sets one.
      const set = Object.fromEntries(SITE_SETS.filter((f) => f === "moved" || !same(from[f], raw[f])).map((f) => [f, from[f] ?? null]));
      return { op: { ...op, set, undoes: was.after.id }, before: raw };
    }
    if ((await actShown(thing)) !== t.shown) return { end: "changed" };
    const r = actSet(thing, t, dayAt(list.tz)!(now));
    if ("no" in r) return { end: "not" };
    if (Object.keys(r.set).length) return { op: { ...op, set: r.set }, before: raw };
    return { end: "applied", tell: `Dane wants none of the choices for ${String(raw.id)} on his site. Its question stays open: find him others, or ask him what is missing.` };
  }

  // Only what is surely not there: an error that says anything else is no answer.
  private gone(path: string): boolean { try { lstatSync(path); return false; } catch (e) { return missing(e); } }
  // The keeper's word so far: null is none, "unread" one that isn't final or can't be read whole.
  private said(id: string): Outcome | "unread" | null {
    try { const o = JSON.parse(readFileSync(join(this.d.outcomes, `${id}.json`), "utf8")) as Outcome; return o.id === id && typeof o.state === "string" && o.state !== "waiting" ? o : "unread"; }
    catch (e) { return missing(e) ? null : "unread"; }
  }
  // "never": it is out of the queue, unclaimed. Where it isn't there, looked for in the order it moves: claimed, answered.
  // "lost": found nowhere, though it was filed. null: look again.
  private takeBack(file: string, id: string, filed: boolean): Outcome | "unread" | "never" | "lost" | null {
    try { unlinkSync(file); return "never"; } catch (e) { if (!missing(e)) return null; }
    return this.gone(takenName(file)) ? this.said(id) ?? (filed ? "lost" : "never") : null;
  }
  // The keeper's word on a request, filed first if it isn't there. Null: not yet. "never": its device removed or a day
  // gone, it was taken back or never filed. "lost": nobody can tell. fresh: made just now, so not filed before.
  private async outcome(r: { id: string; body: string }, since: number, still: () => boolean, fresh: boolean): Promise<Outcome | "never" | "lost" | null> {
    // A word that can't be read is still a word: the keeper has decided, and asked again it writes that whole from its book.
    const file = join(this.d.queue, `${r.id}.json`), word = this.said(r.id), again = word === "unread";
    const late = () => this.d.now() - since >= ACT_KEEP_MS, over = () => !again && (!still() || late());
    let filed = !fresh;
    if ((again || (!word && !over())) && this.gone(file) && this.gone(takenName(file))) {
      // Cain's session writes in this folder too: a new file under a name nobody could have put a link at.
      const tmp = join(this.d.queue, `.site-${randomBytes(8).toString("hex")}`);
      const fd = openSync(tmp, "wx", 0o600);
      try { writeFileSync(fd, r.body); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, file);
      filed = true;
    }
    const wait = Math.abs(this.d.now() - this.quiet) < ACT_ROUND_MS ? 0 : ACT_WAIT_MS;
    for (let left = wait; ; left -= 250) {
      const o = over() ? this.takeBack(file, r.id, filed) : this.said(r.id);
      if (o && o !== "unread") return o;
      if (left <= 0) {
        this.quiet = this.d.now();
        return late() && this.quiet - this.begun >= ACT_READ_MS ? "lost" : null;
      }
      await this.d.sleep(250);
    }
  }
}
