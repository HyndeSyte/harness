// His taps on his own list (surface/shared/act.ts), carried out at home: the thing found and compared with what he saw, the
// tap filed with the record keeper as the sender `site`. The keeper works out what it changes and keeps what was there
// before (record/site.ts), so nothing of a thing is held here. site.ts takeTap checks both signatures and the clock first.
//
// What must always be true:
// - Each tap has one file, acts/<its nonce>.json, from its first moment to its end, and nothing of it is kept anywhere else.
//   It is written whole before the queue moves past the tap. What can't be written stays in the queue: however long while
//   home can write nothing, an hour when it is that one alone. Then it lets the rest past, and his page sends it again.
// - One tap acts once. Its nonce names its requests, and what is asked is in its file before it is filed: asked again, the
//   keeper answers from its book. A copy of it gets the end it has, or is waited for, whatever the clock says by then.
// - A thing changes only while it is as he saw it. Every try reads the list again and names the hash it read, so a change
//   made meanwhile, by Cain or by his other device, is never written over.
// - Its end is written in that file with who has still to hear it: his site, by each message it came in (due), and Cain
//   (tell). A mark goes only once the site has taken that very word, or Cain has his line. Uploads are made from the files.
// - He is told it is done only on the keeper's word. That it isn't, and that a request is taken back, only when neither the
//   keeper's folders nor its book knows of any request of this tap, all of them could be read, and the keeper has run since
//   this start (earlier, ask): files put back from a backup know less than the record does. Until then it waits.
// - Only "not found" means that a file isn't there. Any other error is looked at again.
// - A damaged file costs that one tap: a copy is set aside, the keeper is asked by the nonce, and when it knows nothing he
//   is told that home can't tell. Never "not saved".
// - It is filed only while its device is his. Once filed it is taken back only while the keeper hasn't claimed it
//   (record/site.ts takenName): a claimed one is waited for, however long, and its end stands and can be undone for
//   UNDO_DAYS. It is taken back by one move that either has it or doesn't, and what was moved stays to say so (back).
// - One that never came into the keeper's queue (sent.filed) is not saved, and is said so: never that home can't tell.
// - Nothing logged holds a word or an id of the thing: only the act's name and how it ended.
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { type Outcome } from "../record/core";
import { asShown, SITE, siteSummary, takenName } from "../record/site";
import { readLife, thingHash } from "../record/things";
import { type Act, ACT_SAID, type ActSaid, actShown, UNDO_DAYS } from "../surface/shared/act";
import { canonical } from "../surface/shared/canonical";
import type { AnswerResult } from "../surface/shared/v6";
import { syncFolder, writeSynced } from "./auth";
import { keyOf } from "./life";
import { siteWhy } from "./site";

export const ACT_TRIES = 3;                          // times the thing is read again after the list moved under a try
export const ACT_WAIT_MS = 12_000;                   // how long a round that filed something waits for the keeper: it looks every 2 seconds
export const ACT_READ_MS = 10 * 60_000;              // a list that can't be read this long ends the tap
export const ACT_KEEP_MS = 24 * 3600_000;            // and so does a keeper that hasn't taken it from its queue in a day

type Raw = Record<string, unknown>;
// What one message it came in is told when that isn't the tap's own end: it came too late or from a clock that is off, or
// it held another tap under a used nonce.
export type Own = "late" | "clock" | "not";
export type End = "applied" | ActSaid | "removed" | "lapsed";   // the last two: taken back, its device gone
interface Kept {
  v: 1;
  on: Record<string, Own | "">;                      // the messages it came in, by nonce: his site knows it by these
  due: string[];                                     // those whose word the site hasn't taken yet
  at: number; seq: number;                           // when it was taken up, and its place in the queue
  what?: string;                                     // the digest of what he signed but the time. Only with this was it judged in time
  by?: string;                                       // the device key that signed it
  act?: Act["act"]; k?: string; undoes?: string;
  t?: Act;                                           // the tap itself, until it ends
  lost?: true;                                       // its file was damaged, and the keeper has still to be asked
  n: number;                                         // the try it is at
  // The request, until the keeper's word on it is read. filed: saved before it is first put in the queue, so without it the
  // keeper never had it from this file.
  sent?: { id: string; body?: string; filed?: true };
  id?: string;                                       // the item, for what Cain is told
  did?: string;                                      // the request that landed: an undo names it
  end?: End;
  tell?: string;                                     // Cain's line with that end, until he has it
}
export interface Ended { end: End; device?: string; by?: string }
export type Row = (device: string, by: string) => "ok" | "lapsed" | "gone";
export interface ActDeps {
  dir: string;                                       // the link's own folder: acts/ goes in it
  queue: string; outcomes: string;                   // the keeper's folders
  record: string; holds: string;                     // its copy of the record, with its book, and its status file
  read: () => string | null;                         // state/life.json, as life.ts reads it
  keep: () => Uint8Array | null;                     // the Pi-only key of `k`
  taken: () => unknown;                              // the answers in the last upload the site took (feed/main.ts)
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
  tell: (line: string) => void;                      // a line for Cain
  sent: () => void;                                  // the list goes to his site again
  log: (line: string) => void;
  sync?: (dir: string) => void;                      // syncFolder
}

const isRaw = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const missing = (e: unknown) => (e as { code?: string }).code === "ENOENT";
const isKept = (v: unknown): v is Kept => isRaw(v) && v.v === 1 && isRaw(v.on) && Array.isArray(v.due) && Number.isFinite(v.at) && Number.isInteger(v.n)
  && (!!v.end || !!v.lost || !v.what || isRaw(v.t));
const isOpen = (k: Kept) => !k.end && (!!k.t || !!k.lost);
const digest = ({ at: _, ...t }: Act) => createHash("sha256").update(canonical(t)).digest("hex");
const wordOf = (k: Kept, m: string): Omit<AnswerResult, "nonce"> | null => {
  const e = k.on[m] || k.end, state = e === "applied" ? e : e === "late" || e === "lapsed" ? "expired" : "refused";
  return e ? { state, why: siteWhy(state, ACT_SAID[e as ActSaid] ?? e) } : null;
};

// The keeper's last words. Any other, or one this App doesn't know, isn't an end.
const FINAL: Outcome["state"][] = ["done", "conflict", "rejected", "refused", "relayed"];
const endOf = (o: Outcome): End => (o.state === "done" ? "applied" : o.state === "conflict" ? "changed" : o.state === "rejected" ? "not" : "home");

export class SiteActs {
  private begun: number;                             // when this run began
  private was: number | null | undefined;            // the keeper's last round at that moment
  private blind: number | null = null;               // since when the list can't be read, in this run
  private told = new Set<string>();                  // the lines Cain has whose going isn't on disk yet
  since: number | null = null;                       // when the oldest tap with no end yet was taken up, as of the last round
  private sync: (dir: string) => void;
  private rooted = false;                            // acts/ is in its own folder for good, as of this run
  constructor(private d: ActDeps) {
    this.begun = d.now(); this.was = this.alive(); this.sync = d.sync ?? syncFolder;
    // What a stop left half written, before its file took its place: nothing reads these, and their taps are in the queue still or are filed again.
    for (const [dir, half] of [[join(d.dir, "acts"), /\.tmp$/], [d.queue, /^\.site-[0-9a-f]{16}$/]] as const)
      try { for (const n of readdirSync(dir)) if (half.test(n)) rmSync(join(dir, n), { force: true }); } catch { /* none, or the next start */ }
  }

  // -- the files ---------------------------------------------------------------
  private path(nonce: string, end = "json") { return join(this.d.dir, "acts", `${nonce}.${end}`); }
  // Where a request goes that is taken back from the keeper's queue, in one move: it is there, or the keeper can have it.
  private back(nonce: string) { return join(this.d.queue, `.back-${nonce}`); }
  private there(path: string): boolean { try { lstatSync(path); return true; } catch (e) { if (missing(e)) return false; throw e; } }
  private save(nonce: string, k: Kept): Kept {
    this.root();
    writeSynced(this.path(nonce), JSON.stringify(k), this.sync);
    return k;
  }
  private root(): void {
    if (this.rooted) return;
    mkdirSync(join(this.d.dir, "acts"), { recursive: true, mode: 0o700 }); this.sync(this.d.dir);
    this.rooted = true;
  }
  private load(nonce: string): Kept | null {
    let text: string, f: unknown;
    try { text = readFileSync(this.path(nonce), "utf8"); } catch (e) { if (missing(e)) return null; throw e; }
    try { f = JSON.parse(text); } catch { /* below */ }
    if (isKept(f)) return f;
    // The copy first: a stop after it finds the damaged file again. The messages it names are looked for in what is left.
    writeSynced(this.path(nonce, "bad"), text);
    this.d.log("what home kept of a tap can't be read; set aside in acts as .bad, and the record keeper is asked");
    const on = Object.fromEntries([...text.matchAll(/"([0-9a-f]{32})":"/g)].map((m) => [m[1], "" as const]));
    return this.save(nonce, { v: 1, on, due: [], at: this.d.now(), seq: 0, n: 1, lost: true });
  }
  // Oldest first. One that can't be read now stops no other: it counts as waiting, and is looked at again.
  private all(): { all: [string, Kept][]; bad: boolean } {
    let names: string[] = [], bad = false;
    try { names = readdirSync(join(this.d.dir, "acts")); } catch (e) { bad = !missing(e); }
    const all: [string, Kept][] = [];
    for (const x of names) {
      const nonce = /^([0-9a-f]{32})\.json$/.exec(x)?.[1];
      if (nonce) try { const k = this.load(nonce); if (k) all.push([nonce, k]); } catch { bad = true; }
    }
    return { all: all.sort(([, a], [, b]) => a.at - b.at || a.seq - b.seq), bad };
  }

  // -- taking in (site.ts takeTap) ---------------------------------------------
  has(nonce: string): boolean { return this.there(this.path(nonce)); }
  // Throws while home can't keep any tap: a small file is written here, read back, and gone again.
  writable(): void {
    const at = this.path("try", "txt"), text = "x".repeat(4096);
    writeSynced(at, text, this.sync);
    if (readFileSync(at, "utf8") !== text) throw new Error("what home writes doesn't read back");
    unlinkSync(at);
  }
  // The key that signed the tap home has under this nonce; undefined for none.
  signer(nonce: string): string | undefined { return this.load(nonce)?.by; }
  // A copy of a tap that is here, in message m: it gets the end that tap has, or is waited for. False: there is none, or its
  // copies so far only came too late, so this one is judged.
  again(t: Act, m: string): boolean {
    const k = this.load(t.nonce);
    // Its file may be there from a try whose sync failed: the queue moves past it only once it would outlast a power cut.
    if (k) { this.root(); this.sync(join(this.d.dir, "acts")); }
    if (!k || (!k.end && !isOpen(k))) return !!k && Object.hasOwn(k.on, m);
    if (Object.hasOwn(k.on, m)) return true;
    const own = k.what && k.what !== digest(t) ? "not" : "";
    this.save(t.nonce, { ...k, on: { ...k.on, [m]: own }, due: own || k.end ? [...k.due, m] : k.due });
    return true;
  }
  take(t: Act, m: string, by: string, seq: number, own: Own | ""): void {
    const k: Kept = this.load(t.nonce) ?? { v: 1, on: {}, due: [], at: 0, seq, n: 1 }, on = { ...k.on, [m]: own };
    if (own) this.d.log(`a tap on his list (${t.act}): ${own === "late" ? "too late" : "its clock is off"}`);
    this.save(t.nonce, own ? { ...k, at: k.at || this.d.now(), on, due: [...k.due, m] }
      : { ...k, on, at: this.d.now(), seq, what: digest(t), by, act: t.act, k: t.k, undoes: t.undoes, t });
  }

  // -- his site ----------------------------------------------------------------
  // The words for the next upload: those the site hasn't taken, oldest first, and the newest it has (had). mine: every
  // message a tap came in, so that none is taken for an answer to a card.
  words(): { due: AnswerResult[]; had: AnswerResult[]; mine: Set<string> } {
    const due: AnswerResult[] = [], had: AnswerResult[] = [], mine = new Set<string>();
    for (const [, k] of this.all().all) for (const m of Object.keys(k.on)) {
      const w = wordOf(k, m);
      mine.add(m);
      if (w) (k.due.includes(m) ? due : had).push({ nonce: m, ...w });
    }
    return { due, had: had.reverse(), mine };
  }
  // The marks of what the site has taken go. Then the files nobody waits for, by age. That is counted to the newest tap judged
  // in time, whose own device's clock agreed with home's: a clock that jumped clears nothing.
  private settle(all: [string, Kept][]): void {
    const up = this.d.taken(), has = new Set(Array.isArray(up) ? up.map((a) => canonical(a)) : []);
    const newest = Math.min(this.d.now(), Math.max(...all.map(([, k]) => (k.what ? k.at : 0))));
    let failed: unknown;
    for (const e of all) try {
      const [nonce, k] = e, due = k.due.filter((m) => !has.has(canonical({ nonce: m, ...wordOf(k, m) })));
      if (due.length < k.due.length) e[1] = this.save(nonce, { ...k, due });
      else if (!isOpen(k) && !due.length && !k.tell && newest - k.at > UNDO_DAYS * 86_400_000) { for (const x of [this.path(nonce, "bad"), this.back(nonce)]) rmSync(x, { force: true }); unlinkSync(this.path(nonce)); }
    } catch (x) { failed ??= x; }                     // that one again next round; the others are done
    if (failed) throw failed;
  }

  // -- a round, after every poll -----------------------------------------------
  // Each tap goes on by one step, all side by side; once something was filed they wait for the keeper together. Two on one
  // thing go one after the other. ended: what came to its end, each time some did.
  async round(row: Row, ended: (e: Ended[]) => Promise<void>): Promise<void> {
    const first = this.all();
    let why = first.bad ? "one can't be read" : "";
    try { this.settle(first.all); } catch (e) { why = String(e); }
    for (let left = ACT_WAIT_MS, go = false, mine = first.all.filter(([, k]) => isOpen(k) || k.tell || (k.end === "lost" && k.sent)); ; left -= 250) {
      const done: Ended[] = [], busy = new Set<string>();
      for (const e of mine) {
        const [nonce, k] = e;
        if (isOpen(k) && k.k && busy.has(k.k)) continue;
        try {
          const to = isOpen(k) ? await this.step(nonce, k, row) : k.end === "lost" && !k.tell ? this.late(nonce, k) : k;
          go ||= to.sent !== k.sent || to.n !== k.n || to.end !== k.end;
          if (to.end && to.end !== k.end) done.push({ end: to.end, device: k.t?.device, by: k.by });
          e[1] = this.pass(nonce, to);
        } catch (x) { why = String(x); e[1] = this.load(nonce) ?? k; }
        if (isOpen(e[1]) && k.k) busy.add(k.k);
      }
      if (done.some((x) => x.end === "applied")) this.d.sent();
      if (done.length) await ended(done);
      mine = mine.filter(([, k]) => isOpen(k));
      if (!mine.length || !go || left <= 0) {
        this.since = mine[0]?.[1].at ?? (first.bad ? this.begun : null);
        if (why) this.d.log(`his taps wait for the next round: ${why.slice(0, 80)}`);
        return;
      }
      await this.d.sleep(250);
    }
  }
  // Cain's line, told and then let go: a stop between the two tells it twice, never not at all.
  private pass(nonce: string, k: Kept): Kept {
    if (!k.tell) return k;
    if (!this.told.has(nonce + k.tell)) this.d.tell(k.tell);
    this.told.add(nonce + k.tell);
    const { tell, ...rest } = k;
    this.save(nonce, rest);
    this.told.delete(nonce + tell);
    return rest;
  }
  private named(k: Kept): string { return k.id ?? (k.sent ? `the item of request ${k.sent.id}` : "an item nobody knows"); }
  private finish(nonce: string, k: Kept, end: End, tell?: string): Kept {
    const { t: _, lost: __, sent, id, ...rest } = k;
    // One taken back can't be again. Before its undo ends here: a stop between the two asks for the undo's word once more.
    if (end === "applied" && k.undoes) { const was = this.load(k.undoes); if (was?.did) { const { did: _d, ...x } = was; this.save(k.undoes, x); } }
    const due = [...new Set([...k.due, ...Object.keys(k.on).filter((m) => !k.on[m])])];
    const to = this.save(nonce, { ...rest, due, end, tell, ...(end === "applied" || end === "lost" ? { id } : {}), ...(end === "lost" && sent ? { sent: { id: sent.id } } : {}) });
    this.d.log(`a tap on his list (${k.act ?? "its file was damaged"}): ${end === "applied" ? "done" : ACT_SAID[end as ActSaid]?.toLowerCase() ?? "taken back, its device gone"}`);
    return to;
  }
  // Taking one back is not itself taken back: the row it put back would not move with it.
  private heard(nonce: string, k: Kept, o: Outcome, tell?: string): Kept {
    return this.finish(nonce, o.state === "done" && k.act !== "undo" ? { ...k, did: o.id } : k, endOf(o), tell);
  }
  // The keeper's word on one given up as lost: his site says it then, and undo works.
  private late(nonce: string, k: Kept): Kept {
    const o = k.sent ? this.word(k.sent.id) : null;
    return !o || o === "unread" ? k : this.heard(nonce, k, o, `The record keeper has now answered his tap${k.act ? ` (${k.act})` : ""} on ${this.named(k)} that nobody could speak for: ${o.state === "done" ? "it went in" : "it did not go in"}, and his site says so. Read it again in state/life.json.`);
  }

  // One tap, as far as it goes now. The same object back: nothing moved.
  private async step(nonce: string, k: Kept, row: Row): Promise<Kept> {
    const t = k.t, lost = `Nobody can say what became of his tap${t ? ` (${t.act})` : ""} on `;
    const still = () => { const is = t ? row(t.device, k.by!) : "ok"; return is === "gone" ? "removed" as const : is; };
    if (!k.sent) {
      const m = t ? await this.make(t) : { end: "lost" as const }, is = still();
      const over = "unread" in m && this.d.now() - Math.max(this.blind!, k.at) >= ACT_READ_MS || !("wait" in m) && this.d.now() - k.at >= ACT_KEEP_MS;
      const end = is !== "ok" ? is : "end" in m ? m.end : over ? "home" : null;
      if (end) {
        const was = this.earlier(nonce, k.n);
        if (!was) return this.finish(nonce, k, end, end === "lost" ? `${lost}an item nobody knows: what home kept of it was damaged, and the record keeper knows nothing of it. Ask him what he tapped, look at it in state/life.json, and put it right.` : undefined);
        k = this.save(nonce, { ...k, ...was });
      } else if ("op" in m) {
        const id = `site-${nonce}-${k.n}`;
        k = this.save(nonce, { ...k, id: String(m.op.item), sent: { id, body: JSON.stringify({ id, from: SITE, kind: "change", summary: siteSummary(t!.act), ops: [m.op] }) } });
      } else return k;
    }
    const is = still(), o = this.ask(nonce, k, is === "ok"), id = this.named(k);
    if (!o) return k;
    if (o === "never" && t) return this.finish(nonce, k, is === "ok" ? "home" : is);
    if (o === "never" || o === "lost") return this.finish(nonce, k, "lost", `${lost}${id}: the record keeper's word on it is gone or can't be read. Look at ${id} in state/life.json, put it right, and tell him.`);
    if (o.state === "conflict" && t && t.act !== "undo" && k.n < ACT_TRIES) { const { sent: _, ...rest } = k; return this.step(nonce, this.save(nonce, { ...rest, n: k.n + 1 }), row); }   // for an undo the keeper would say the same again
    return this.heard(nonce, k, o, o.state === "done" && is !== "ok" ? `A tap on ${id} from his site went in, though its device was removed or ran out before he was told. Tell him, and put it back if he asks.` : undefined);
  }

  // What the keeper is asked, from the list as it is now; or how the tap ends without that; or that it waits.
  private async make(t: Act): Promise<{ op: Raw } | { end: ActSaid } | { unread: true } | { wait: true }> {
    const was = t.act === "undo" ? this.load(t.undoes!) : null, at = new Date(this.d.now());
    if (was && isOpen(was)) return { wait: true };      // what it takes back has no end yet
    const text = this.d.read(), key = this.d.keep(), list = text !== null && key ? readLife(text, at).list : undefined;
    this.blind = list ? null : this.blind ?? this.d.now();
    if (!list) return { unread: true };
    const raw = list.things.find((x) => isRaw(x) && keyOf(key!, String(x.id)) === t.k), shown = raw && asShown(raw, list.tz, at, t.k);
    if (!raw || !shown) return { end: "gone" };
    const op = { op: "thing", item: String(raw.id), base: thingHash(raw), act: t.act, at: t.at };
    if (t.act === "undo") return was?.did && (!was.k || was.k === t.k) && this.d.now() - was.at <= UNDO_DAYS * 86_400_000 ? { op: { ...op, undoes: was.did } } : { end: "not" };
    if ((await actShown(shown)) !== t.shown) return { end: "changed" };
    return { op: { ...op, ...(t.day ? { day: t.day } : {}), ...(t.pick ? { pick: t.pick } : {}) } };
  }

  // -- the keeper --------------------------------------------------------------
  // When its last round that ended well began (record/main.ts beat): null for none yet, undefined when that can't be read.
  private alive(): number | null | undefined {
    try { return Date.parse(JSON.parse(readFileSync(this.d.holds, "utf8")).alive) || null; } catch (e) { return missing(e) ? null : undefined; }
  }
  // Whether one has ended since this start, so that its copy of the record is the record as it is now.
  private ran(): boolean {
    const a = this.alive();
    if (this.was === undefined) { this.was = a; return false; }
    return !!a && a !== this.was;
  }
  // Its word in the outcome file: null is none, "unread" one that isn't final or is damaged.
  private said(id: string): Outcome | "unread" | null {
    try { const o = JSON.parse(readFileSync(join(this.d.outcomes, `${id}.json`), "utf8")) as Outcome; return o.id === id && FINAL.includes(o.state) ? o : "unread"; }
    catch (e) { if (missing(e)) return null; if ((e as { code?: string }).code) throw e; return "unread"; }
  }
  // Or in its book (record/main.ts logbook), the last line of that id. A line counts once a later round has begun and ended
  // well with it still there: only then is it in the record for good.
  private word(id: string): Outcome | "unread" | null {
    const o = this.said(id), dir = join(this.d.record, "log", "requests");
    if (o && o !== "unread") return o;
    let names: string[], b: Outcome | null = null;
    try { names = readdirSync(dir); } catch (e) { if (!missing(e) || !this.there(this.d.record)) throw e; return o; }
    for (const f of names.filter((n) => n.endsWith(".jsonl")).sort()) for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      if (line.includes(id)) try { const x = JSON.parse(line); if (x?.id === id) b = x; } catch { /* not a line of its */ }
    }
    return !b ? o : FINAL.includes(b.state) && (this.alive() ?? 0) > Date.parse(b.at) ? b : "unread";
  }
  // A request of this tap its file doesn't know of, from try n on. Throws while that can't be told.
  private earlier(nonce: string, from: number): Pick<Kept, "n" | "sent"> | null {
    if (!this.ran()) throw new Error("the record keeper hasn't run since home started");
    for (let n = ACT_TRIES; n >= from; n--) {
      const id = `site-${nonce}-${n}`, file = join(this.d.queue, `${id}.json`);
      if (this.there(file) || this.there(takenName(file)) || this.word(id)) return { n, sent: { id, filed: true } };
    }
    return null;
  }
  // The keeper's word on the request in k, filed first if it isn't there. Null: not yet, and one it has claimed is waited for
  // however long. "never": its device gone or a day over, and the keeper didn't have it. "lost": nobody can tell.
  private ask(nonce: string, k: Kept, still: boolean): Outcome | "never" | "lost" | null {
    const { id, body, filed } = k.sent!, file = join(this.d.queue, `${id}.json`), back = this.back(nonce), said = this.said(id), late = this.d.now() - k.at >= ACT_KEEP_MS;
    if (said && said !== "unread") return said;
    // A word that can't be read is still a word: the keeper has decided, and asked again it writes that whole from its book.
    if (still && !late && !this.there(back)) {
      if (this.there(file) || this.there(takenName(file))) return null;
      if (body) { this.file(nonce, k, file, body); return null; }
    }
    if (!this.ran()) return null;
    const o = this.word(id);
    if (o && o !== "unread") return o;
    if (this.there(takenName(file))) return null;
    if (!o && (!still || late || this.there(back))) {
      try { renameSync(file, back); } catch (e) { if (!missing(e)) throw e; }
      const was = this.there(back);
      if (was) this.sync(this.d.queue);               // for good, before its end is written
      else if (this.there(takenName(file))) return null;
      const now = was ? this.said(id) : this.word(id);
      return now === "unread" ? null : now ?? (was || !filed ? "never" : "lost");
    }
    return late && this.d.now() - this.begun >= ACT_READ_MS ? "lost" : null;
  }
  // Under a name the keeper doesn't read, until it is whole. The first tap makes the folder (record/site.ts siteDir).
  private file(nonce: string, k: Kept, file: string, body: string): void {
    mkdirSync(this.d.queue, { recursive: true, mode: 0o700 });
    const tmp = join(this.d.queue, `.site-${randomBytes(8).toString("hex")}`), fd = openSync(tmp, "wx", 0o600), { filed, ...sent } = k.sent!;
    try {
      try { writeFileSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
      if (!filed) this.save(nonce, { ...k, sent: { ...sent, filed: true } });
      try { renameSync(tmp, file); } catch (e) { if (!filed) this.save(nonce, { ...k, sent }); throw e; }
    } catch (e) { try { unlinkSync(tmp); } catch { /* what failed first is told */ } throw e; }
    k.sent!.filed = true;
  }
}
