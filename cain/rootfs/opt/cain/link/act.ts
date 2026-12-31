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
//   word that can't be read is asked for again; after a day he is told that home can't tell, and Cain is told to look.
// - An end is on disk before anyone is told of it. Only "not found" means a file isn't there: any other error is looked at again.
// - It goes only if the device is still his at that moment (`still`). Once filed it is taken back only while the
//   keeper hasn't claimed it (record/site.ts takenName): a claimed one is waited for, and its end stands and can be undone.
// - Nothing logged holds a word or an id of the thing: only the act's name and how it ended.
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Outcome } from "../record/core";
import { asShown, SITE, siteSummary, takenName } from "../record/site";
import { readLife, thingHash } from "../record/things";
import { type Act, ACT_SAID, type ActSaid, actShown, UNDO_DAYS } from "../surface/shared/act";
import { canonical } from "../surface/shared/canonical";
import { writeSynced } from "./auth";
import { keyOf } from "./life";

export const ACT_TRIES = 3;                          // times the thing is read again after the file moved under a try
export const ACT_WAIT_MS = 12_000;                   // how long one go waits for the keeper: it looks every 2 seconds
export const ACT_READ_MS = 10 * 60_000;              // a list that can't be read this long ends the tap
export const ACT_KEEP_MS = 24 * 3600_000;            // and so does a keeper that hasn't taken it from its queue in a day

type Raw = Record<string, unknown>;
interface Kept {
  at: number;
  tap: string;                                       // the digest of the signed tap: another under its nonce is no repeat
  act: Act["act"];
  k: string;
  sent?: { id: string; body: string; n: number };    // the request the keeper has, until its outcome is read
  id?: string;                                       // the item, for what Cain is told
  did?: string;                                      // the request that landed: an undo names it
  end?: "applied" | ActSaid | "device";              // device: taken back, its device gone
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

export class SiteActs {
  private begun: number;                             // when this run began
  constructor(private d: ActDeps) { this.begun = d.now(); }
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

  // One tap. first: when it was first taken up. still: whether its device is his at this moment.
  async take(t: Act, first: number, still: () => boolean): Promise<ActEnd> {
    const tap = createHash("sha256").update(canonical(t)).digest("hex"), kept = this.load()[t.nonce];
    if (kept && kept.tap !== tap) return { end: "not" };
    if (kept?.end) return kept.end === "device" ? { gone: true } : { end: kept.end };
    let k: Kept = kept ?? { at: this.d.now(), tap, act: t.act, k: t.k };
    const end = (e: "applied" | ActSaid | "device", tell?: string): ActEnd => {
      const { sent: _, ...rest } = k;
      this.save(t.nonce, e === "applied" ? { ...rest, end: e } : { at: k.at, tap, act: k.act, k: k.k, end: e }, e === "applied" ? t.undoes : undefined);
      this.d.log(`a tap on his list (${t.act}): ${e === "applied" ? "done" : e === "device" ? "taken back, its device gone" : ACT_SAID[e].toLowerCase()}`);
      if (tell) this.d.tell(tell);
      return e === "device" ? { gone: true } : { end: e };
    };
    for (let n = k.sent?.n ?? 1; ; n++) {
      const fresh = !k.sent;
      if (!k.sent) {
        const m = await this.make(t, k);
        if (!still()) return { gone: true };         // nothing of it is with the keeper
        if ("end" in m) return end(m.end);
        if ("retry" in m) return this.d.now() - first >= ACT_READ_MS ? end("home") : m;
        const id = `site-${t.nonce}-${n}`;
        k = { ...k, id: String(m.op.item), sent: { id, n, body: JSON.stringify({ id, from: SITE, kind: "change", summary: siteSummary(t.act), ops: [m.op] }) } };
        this.save(t.nonce, k);
      }
      const o = await this.outcome(k.sent!, k.at, still, fresh);
      if (!o) return { retry: "the record keeper hasn't said what became of it" };
      const id = k.id!;
      if (o === "never") return end(still() ? "home" : "device");
      if (o === "lost") return end("lost", `Nobody can say what became of Dane's tap (${t.act}) on ${id}: the record keeper's word on it is gone or can't be read. Look at ${id} in state/life.json, put it right, and tell him.`);
      if (o.state === "done") {
        // Taking a tap back is not itself taken back: the row it put back would not move with it.
        if (t.act !== "undo") k = { ...k, did: o.id };
        const e = end("applied", still() ? undefined : `A tap on ${id} from his site went in, though its device was removed or ran out before he was told. Tell him, and put it back if he asks.`);
        this.d.sent();
        return e;
      }
      if (o.state !== "conflict") return end(o.state === "rejected" ? "not" : "home");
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
    if ((await actShown(shown)) !== t.shown) return { end: "changed" };
    return { op: { ...op, ...(t.day ? { day: t.day } : {}), ...(t.pick ? { pick: t.pick } : {}) } };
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
    for (let left = ACT_WAIT_MS; ; left -= 250) {
      const o = over() ? this.takeBack(file, r.id, filed) : this.said(r.id);
      if (o && o !== "unread") return o;
      if (left <= 0) return late() && this.d.now() - this.begun >= ACT_READ_MS ? "lost" : null;
      await this.d.sleep(250);
    }
  }
}
