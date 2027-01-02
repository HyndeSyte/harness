// His taps on his own list (surface/shared/act.ts), taken in at home, and what each of its messages is told. site.ts takeTap
// checks both signatures and the clock first. How a tap ends comes with the next part: until then nothing makes one of
// these, so his list doesn't say that home takes taps (site.ts takesActs).
//
// What must always be true:
// - Each tap has one file, acts/<its nonce>.json, from its first moment to its end, and nothing of it is kept anywhere else.
//   It is written whole before the queue moves past the tap. What can't be written stays in the queue: however long while
//   home can write nothing, an hour when it is that one alone. Then it lets the rest past, and his page sends it again.
// - A copy of a tap gets the end it has, or is waited for, whatever the clock says by then.
// - Its end is written in that file with who has still to hear it: his site, by each message it came in (due), and Cain
//   (tell). A mark goes only once the site has taken that very word, or Cain has his line. Uploads are made from the files.
// - Only "not found" means that a file isn't there. Any other error is looked at again.
// - A damaged file costs that one tap: a copy is set aside, and the record keeper has still to be asked (lost).
// - Nothing logged holds a word or an id of the thing: only the act's name.
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { type Act, ACT_SAID, type ActSaid, UNDO_DAYS } from "../surface/shared/act";
import { canonical } from "../surface/shared/canonical";
import type { AnswerResult } from "../surface/shared/v6";
import { syncFolder, writeSynced } from "./auth";
import { siteWhy } from "./site";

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
  sent?: { id: string; body?: string };              // the request the keeper has, until its word is read
  id?: string;                                       // the item, for what Cain is told
  did?: string;                                      // the request that landed: an undo names it
  end?: End;
  tell?: string;                                     // Cain's line with that end, until he has it
}
export interface Ended { end: End; device?: string; by?: string }
export type Row = (device: string, by: string) => "ok" | "lapsed" | "gone";
export interface ActDeps {
  dir: string;                                       // the link's own folder: acts/ goes in it
  taken: () => unknown;                              // the answers in the last upload the site took (feed/main.ts)
  now: () => number;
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

export class SiteActs {
  private begun: number;                             // when this run began
  since: number | null = null;                       // when the oldest tap with no end yet was taken up, as of the last round
  private sync: (dir: string) => void;
  private rooted = false;                            // acts/ is in its own folder for good, as of this run
  constructor(private d: ActDeps) {
    this.begun = d.now(); this.sync = d.sync ?? syncFolder;
    // What a stop left half written, before its file took its place. Its tap is in the queue still, or its file is as it was.
    try { const dir = join(d.dir, "acts"); for (const x of readdirSync(dir)) if (x.endsWith(".tmp")) rmSync(join(dir, x), { force: true }); } catch { /* none, or the next start */ }
  }

  // -- the files ---------------------------------------------------------------
  private path(nonce: string, end = "json") { return join(this.d.dir, "acts", `${nonce}.${end}`); }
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
      else if (!isOpen(k) && !due.length && !k.tell && newest - k.at > UNDO_DAYS * 86_400_000) { rmSync(this.path(nonce, "bad"), { force: true }); unlinkSync(this.path(nonce)); }
    } catch (x) { failed ??= x; }                     // that one again next round; the others are done
    if (failed) throw failed;
  }

  // -- a round, after every poll -----------------------------------------------
  async round(_row: Row, _ended: (e: Ended[]) => Promise<void>): Promise<void> {
    const { all, bad } = this.all();
    this.since = all.find(([, k]) => isOpen(k))?.[1].at ?? (bad ? this.begun : null);
    this.settle(all);
  }
}
