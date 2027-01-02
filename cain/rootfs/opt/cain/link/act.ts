// His taps on his own list (surface/shared/act.ts), carried out at home: the thing found and compared with what he saw, the
// tap filed with the record keeper as the sender `site`. The keeper works out what it changes and keeps what was there
// before (record/site.ts), so nothing of a thing is held here.
// site.ts settleTalk has checked the device, both signatures and the clock before one comes here.
//
// What must always be true:
// - A thing changes only while it is as he saw it. Every try reads the file again and names the hash it read, so a change
//   made meanwhile, by Cain or by his other device, is never written over.
// - One tap acts once. Its nonce names its request, and what was asked is on disk before it goes: a restart asks for the
//   outcome of that request, or files the very same one again, which the keeper answers from its book. A tap that ended is
//   answered with that end, however often it is sent.
// - A tap that landed can be taken back for UNDO_DAYS, by the name of its request: the keeper does it only while the thing
//   is as that tap left it.
// - He is told it is done only on the keeper's word that it is in the record. While that word is out he is told nothing. A
//   word that can't be read is asked for again; after a day he is told that home can't tell, and Cain is told to look. A
//   word that comes after that is still taken: his site says it then, and undo works.
// - An end is on disk before anyone is told of it, with the line Cain is to hear, which goes only once he was told. Only "not found" means a file isn't there: any other error is looked at again.
// - It goes only if the device is still his at that moment (`still`). Once filed it is taken back only while the
//   keeper hasn't claimed it (record/site.ts takenName): a claimed one is waited for, and its end stands and can be undone.
// - A damaged file is not an empty one: what it held is looked for in what is left before a tap is dropped or judged. A tap
//   is kept here whole from its first moment to its end, so site.ts finishes it from this file alone (round). With this
//   file gone, the keeper's folders are asked for its requests first (found).
// - Nothing logged holds a word or an id of the thing: only the act's name and how it ended.
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Outcome } from "../record/core";
import { asShown, SITE, siteSummary, takenName } from "../record/site";
import { readLife, thingHash } from "../record/things";
import { type Act, ACT_SAID, ACT_WHOLE, type ActSaid, actShown, UNDO_DAYS } from "../surface/shared/act";
import { lighter } from "../surface/shared/life";
import { canonical } from "../surface/shared/canonical";
import { writeSynced } from "./auth";
import { keyOf } from "./life";
import type { MessageEnvelope } from "./site";

export const ACT_TRIES = 3;                          // times the thing is read again after the file moved under a try
export const ACT_WAIT_MS = 12_000;                   // how long one go waits for the keeper: it looks every 2 seconds
export const ACT_ROUND_MS = 5_000;                   // after a wait with no word, the next taps of that round only look
export const ACT_READ_MS = 10 * 60_000;              // a list that can't be read this long ends the tap
export const ACT_KEEP_MS = 24 * 3600_000;            // and so does a keeper that hasn't taken it from its queue in a day

type Raw = Record<string, unknown>;
export interface ActFrom { seq: number; env: MessageEnvelope; by: string }   // the message it came in, and the device key that signed it
export type ActLeft = ActFrom & { t: Act; first: number };
interface Kept {
  at: number;
  tap: string;                                       // the digest of the signed tap: another under its nonce is no repeat
  act: Act["act"];
  k: string;
  m?: ActLeft;                                       // all it takes to go on with it, until it ends
  sent?: { id: string; body: string; n: number };    // the request the keeper has, until its outcome is read
  id?: string;                                       // the item, for what Cain is told
  did?: string;                                      // the request that landed: an undo names it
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

// The keeper's word as an end; and what taking a tap back needs once it went in. Taking one back is not itself taken back:
// the row it put back would not move with it.
const endOf = (o: Outcome) => (o.state === "done" ? "applied" : o.state === "conflict" ? "changed" : o.state === "rejected" ? "not" : "home");
const went = (k: Kept, o: Outcome): Kept => (o.state === "done" && k.act !== "undo" ? { ...k, did: o.id } : k);

export class SiteActs {
  private begun: number;                             // when this run began
  private quiet = -Infinity;                         // when a wait last ended with no word
  private told = new Set<string>();                  // the lines Cain has whose going isn't on disk yet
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
    if (undone && all[undone]) delete all[undone].did;
    for (const [n, x] of Object.entries(all)) if (!(x.at >= old)) delete all[n];
    writeSynced(this.path, JSON.stringify({ v: 1, acts: all }));
  }

  // Cain's lines, each told and then let go: a stop between the two tells one twice, never not at all.
  private pass(): void {
    const acts = this.load(), left = Object.values(acts).filter((k) => k.tell);
    for (const k of left) {
      const line = `${k.tap} ${k.tell}`;
      if (!this.told.has(line)) this.d.tell(k.tell!);
      this.told.add(line);
      delete k.tell;
    }
    if (left.length) writeSynced(this.path, JSON.stringify({ v: 1, acts }));
    this.told.clear();
  }
  // Every round (site.ts tick): a line a stop kept from Cain, and the keeper's word on a tap given up as lost. say: puts an
  // end on his site; false when it isn't there yet, and the next round says it again. Returns the taps with no end yet.
  round(say: (on: string, end: "applied" | ActSaid) => boolean): ActLeft[] {
    this.pass();
    for (const [nonce, k] of Object.entries(this.load())) {
      const o = k.end === "lost" && k.on && k.sent ? this.said(k.sent.id) : null;
      if (!o || o === "unread" || !say(k.on!, endOf(o))) continue;
      const { sent: _, on: __, undoes, ...rest } = went(k, o);
      this.save(nonce, { ...rest, end: endOf(o), tell: `The record keeper has now answered Dane's tap (${k.act}) on ${this.named(k)} that nobody could speak for: ${o.state === "done" ? "it went in" : "it did not go in"}, and his site says so. Read it again in state/life.json.` }, o.state === "done" ? undoes : undefined);
      this.pass();
      this.d.sent();
    }
    return Object.values(this.load()).flatMap((k) => (k.m && !k.end ? [k.m] : []));
  }
  // Its thing, for Cain. Its id went with a damaged file: then by its request, which the record's log has.
  private named(k: Kept): string { return k.id ?? `the item of request ${k.sent!.id}`; }
  // A request of a tap this file knows nothing of, looked for in the order it moves: queued, claimed, answered. Its body is
  // gone with the file, so it is only waited for, never filed again.
  private found(nonce: string): Kept["sent"] {
    for (let n = ACT_TRIES; n; n--) {
      const id = `site-${nonce}-${n}`, file = join(this.d.queue, `${id}.json`);
      if (!this.gone(file) || !this.gone(takenName(file)) || this.said(id)) return { id, n, body: "" };
    }
  }

  // One tap. first: when it was first taken up. still: whether its device is his at this moment.
  async take(t: Act, first: number, still: () => boolean, from: ActFrom): Promise<ActEnd> {
    const tap = createHash("sha256").update(canonical(t)).digest("hex"), kept = this.load()[t.nonce];
    if (kept && kept.tap !== tap) return { end: "not" };
    if (kept?.end) return kept.end === "device" ? { gone: true } : { end: kept.end };
    let k: Kept = kept?.sent ? kept : { at: this.d.now(), tap, act: t.act, k: t.k, m: { ...from, t, first }, sent: kept ? undefined : this.found(t.nonce) };
    if (!kept) this.save(t.nonce, k);
    const end = (e: "applied" | ActSaid | "device", tell?: string): ActEnd => {
      const { sent, m: _, ...rest } = k;
      const left: Kept = e === "applied" ? rest : e === "lost" ? { ...rest, sent, on: from.env.message.nonce, undoes: t.undoes } : { at: k.at, tap, act: k.act, k: k.k };
      this.save(t.nonce, { ...left, end: e, tell }, e === "applied" ? t.undoes : undefined);
      this.d.log(`a tap on his list (${t.act}): ${e === "applied" ? "done" : e === "device" ? "taken back, its device gone" : ACT_SAID[e].toLowerCase()}`);
      if (tell) this.pass();
      return e === "device" ? { gone: true } : { end: e };
    };
    for (let n = k.sent?.n ?? 1; ; n++) {
      const fresh = !k.sent;
      if (!k.sent) {
        const m = await this.make(t, k);
        if (!still()) return end("device");           // nothing of it is with the keeper
        if ("end" in m) return end(m.end);
        if ("retry" in m) return this.d.now() - first >= ACT_READ_MS ? end("home") : m;
        const id = `site-${t.nonce}-${n}`;
        k = { ...k, id: String(m.op.item), sent: { id, n, body: JSON.stringify({ id, from: SITE, kind: "change", summary: siteSummary(t.act), ops: [m.op] }) } };
        this.save(t.nonce, k);
      }
      const o = await this.outcome(k.sent!, k.at, still, fresh);
      if (!o) return { retry: "the record keeper hasn't said what became of it" };
      const id = this.named(k);
      if (o === "never") return end(still() ? "home" : "device");
      if (o === "lost") return end("lost", `Nobody can say what became of Dane's tap (${t.act}) on ${id}: the record keeper's word on it is gone or can't be read. Look at ${id} in state/life.json, put it right, and tell him.`);
      if (o.state === "done") {
        k = went(k, o);
        const e = end("applied", still() ? undefined : `A tap on ${id} from his site went in, though its device was removed or ran out before he was told. Tell him, and put it back if he asks.`);
        this.d.sent();
        return e;
      }
      if (o.state !== "conflict") return end(endOf(o));
      if (t.act === "undo" || n >= ACT_TRIES) return end("changed");   // for an undo the keeper would say the same again
      k = { ...k, sent: undefined };
    }
  }

  // What the keeper is asked, from the file as it is now; or how the tap ends without that.
  private async make(t: Act, k: Kept): Promise<{ op: Raw } | { end: ActSaid } | { retry: string }> {
    const text = this.d.read(), key = this.d.keep(), at = new Date(this.d.now());
    const list = text !== null && key ? readLife(text, at).list : undefined;
    if (!list) return { retry: "his list in the record can't be read" };
    const raw = list.things.find((x) => isRaw(x) && keyOf(key!, String(x.id)) === t.k), shown = raw && asShown(raw, list.tz, at, t.k);
    if (!raw || !shown) return { end: "gone" };
    const op = { op: "thing", item: String(raw.id), base: thingHash(raw), act: t.act, at: t.at };
    if (t.act === "undo") {
      const was = this.load()[t.undoes!];
      return was?.did && was.k === t.k && this.d.now() - was.at <= UNDO_DAYS * 86_400_000 ? { op: { ...op, undoes: was.did } } : { end: "not" };
    }
    // His page may have it with less of its track (lighter), or without its row, only where another thing has that row too. Every
    // other field is still compared. No act goes by a note, so without them any counts. A track may be newer than what he had, so
    // without it nothing is ended, stepped or given to Cain.
    const shared = shown.row !== undefined && list.things.some((x) => x !== raw && isRaw(x) && asShown(x, list.tz, at)?.row === shown.row);
    const same = [shown, ...lighter(shown).slice(0, ACT_WHOLE.includes(t.act) ? 1 : undefined)].flatMap((s) => { const { row: _, ...bare } = s; return shared ? [s, bare] : [s]; });
    if (!(await Promise.all(same.map(actShown))).includes(t.shown)) return { end: "changed" };
    return { op: { ...op, ...(t.day ? { day: t.day } : {}), ...(t.pick ? { pick: t.pick } : {}) } };
  }

  // Only what is surely not there: an error that says anything else is no answer.
  private gone(path: string): boolean { try { lstatSync(path); return false; } catch (e) { return missing(e); } }
  // The keeper's word so far: null is none, "unread" one that isn't final or can't be read whole.
  private said(id: string): Outcome | "unread" | null {
    try { const o = JSON.parse(readFileSync(join(this.d.outcomes, `${id}.json`), "utf8")) as Outcome; return o.id === id && typeof o.state === "string" && o.state !== "waiting" ? o : "unread"; }
    catch (e) { return missing(e) ? null : "unread"; }
  }
  // "never": it is out of the queue, unclaimed, with no word on it from before. Where it isn't there, looked for in the order it moves: claimed, answered.
  // "lost": found nowhere, though it was filed. null: look again.
  private takeBack(file: string, id: string, filed: boolean): Outcome | "unread" | "never" | "lost" | null {
    try { unlinkSync(file); return this.said(id) ?? "never"; } catch (e) { if (!missing(e)) return null; }
    return this.gone(takenName(file)) ? this.said(id) ?? (filed ? "lost" : "never") : null;
  }
  // The keeper's word on a request, filed first if it isn't there. Null: not yet. "never": its device removed or a day
  // gone, it was taken back or never filed. "lost": nobody can tell. fresh: made just now, so not filed before.
  private async outcome(r: { id: string; body: string }, since: number, still: () => boolean, fresh: boolean): Promise<Outcome | "never" | "lost" | null> {
    // A word that can't be read is still a word: the keeper has decided, and asked again it writes that whole from its book.
    const file = join(this.d.queue, `${r.id}.json`), word = this.said(r.id), again = word === "unread";
    const late = () => this.d.now() - since >= ACT_KEEP_MS, over = () => !again && (!still() || late());
    let filed = !fresh;
    if (r.body && (again || (!word && !over())) && this.gone(file) && this.gone(takenName(file))) {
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
