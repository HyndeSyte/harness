// Talking to Cain on the site (Cain 0.29.0, org/projects/surface/talk-on-site-spec.md): the link's own files for it.
// The shapes and the sealing are surface/shared/talk.ts; site.ts settles the envelopes and keeps the thread. Files:
//   /data/link/talk-key   the Pi's inbox key: ECDH P-256, made once, its private half as a JWK (root, 0600). Its public
//                         half goes in site.json's talk.inbox, so a device seals its messages to it.
//   /data/link/talk.json  the thread (root, 0600): the last entries (pruneTalk; his site shows fewer, sealTalk), each kept
//                         with what only the Pi needs (when it was posted, whether Cain answered it, which of his
//                         messages a Cain entry answers) and its sealed form for the devices it was sealed
//                         for, so site.json changes only when an entry or the devices change (sealing draws fresh IVs).
//                         Beside them, the ids of his messages from his site (`said`), kept SAID_KEEP_MS: his writing,
//                         though the link posted them; and Cain's answers whose words are still to be read from
//                         Discord (`owed`, site.ts bringOwed).
//   /data/site-talk/in/<tag>.json  each message of his waiting for Cain's session (root, 0700 folder, 0600 file), named by
//                         talkTag (its device, purpose and nonce). It waits as long as it takes: nothing here expires.
//   /data/site-talk/in/<tag>.got   the same file renamed by the broker once his session has it (discord/site-in.ts):
//                         the receipt. The link marks the entry (`got`, so his site says so) and takes the file away.
//                         Review round 1: one got ANSWER_WAIT_MS with no answer joined reminds Cain once (`reminded`,
//                         `late` on his site); still none ANSWER_WAIT_MS after that raises the alarm once (`lateAlarm`).
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { canonical, toBase64 } from "../surface/shared/canonical";
import { type Entry, entryBody, offerOf, type SealedEntry, sealEntry, type Talk, THREAD_KEEP_MS, THREAD_MAX } from "../surface/shared/talk";
import { checkFolder } from "../probe/folder";

// The sealed talk in site.json stays under this: the oldest go first. A quarter of the Worker's 512 KB, so a long
// conversation can never push the rest of his site over it (the exporter refuses an upload past that).
export const TALK_BYTES_MAX = 128 * 1024;
export const SAID_KEEP_MS = 35 * 24 * 3600_000;      // his site's message ids, kept past the gate's 30-day replay
export const TALK_FAST_MS = 10 * 60_000;             // the queue is read every 5 seconds this long after any thread activity
export const SITE_TALK_IN = "/data/site-talk/in";

// One thread entry as the Pi keeps it: talk.ts Entry and what only the Pi needs.
export interface Kept extends Entry {
  posted?: number;                 // his: when the link posted its copy (the Pi's clock)
  answered?: boolean;              // his: a reply of Cain's to it was captured
  answers?: string;                // Cain's: the id of his entry it answers
  sealed?: { sig: string; s: SealedEntry };
  drop?: string;                   // his: the name of its drop for the broker (talkTag)
  // Review round 1 (an answer that never reaches his site): his, when the broker's receipt was marked (the Pi's clock);
  // when Cain was reminded that no answer is threaded to it (once, ever); and whether the alarm went for it (once, ever).
  // `late` (Entry) is what his site shows meanwhile: reminded, and no answer joined yet.
  gotAt?: number;
  reminded?: number;
  lateAlarm?: boolean;
}
// An answer of Cain's whose words the link still has to read from Discord: its message id, the message of his it
// answers, and since when.
export interface Owed { id: string; his: string; since: number }
export interface TalkFile { v: 1; entries: Kept[]; said: Record<string, number>; owed?: Owed[] }

function writeSecret(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
export interface InboxKey { priv: CryptoKey; inbox: string }

export class TalkStore {
  constructor(readonly dir: string) {}
  get keyPath() { return join(this.dir, "talk-key"); }
  get path() { return join(this.dir, "talk.json"); }
  private keyCache: InboxKey | null = null;
  // The inbox key, made once when `make` (and none is there yet). Null while there is none, or it can't be read.
  async key(make: boolean): Promise<InboxKey | null> {
    if (this.keyCache) return this.keyCache;
    try {
      if (!existsSync(this.keyPath)) {
        if (!make) return null;
        const pair = (await crypto.subtle.generateKey(ECDH, true, ["deriveBits"])) as CryptoKeyPair;
        writeSecret(this.keyPath, JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)));
      }
      const jwk = JSON.parse(readFileSync(this.keyPath, "utf8"));
      if (jwk?.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" || typeof jwk.x !== "string" || typeof jwk.y !== "string") return null;
      const priv = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", d: jwk.d, x: jwk.x, y: jwk.y }, ECDH, false, ["deriveBits"]);
      const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, ECDH, true, []);
      const inbox = toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", pub)));
      return (this.keyCache = { priv, inbox });
    } catch { return null; }
  }
  // Review round 1: an empty thread only when there is no file yet. A file that can't be read, or isn't a thread, throws
  // (TalkDamaged), and nothing here writes over it: the caller raises the alarm and the file stays as it is for a look.
  read(): TalkFile {
    let raw: string;
    try { raw = readFileSync(this.path, "utf8"); }
    catch (e: any) {
      if (e?.code === "ENOENT") return { v: 1, entries: [], said: {} };
      throw new TalkDamaged(`talk.json can't be read (${String(e?.code ?? "an error")})`);
    }
    let f: any;
    try { f = JSON.parse(raw); } catch { throw new TalkDamaged("talk.json isn't JSON"); }
    // An offer that isn't one costs that offer only, never the file: the entry stays as words.
    for (const e of Array.isArray(f?.entries) ? f.entries : []) if (e && typeof e === "object" && e.offer !== undefined && !offerOf(e.offer)) delete e.offer;
    const why = talkFileProblem(f);
    if (why) throw new TalkDamaged(`talk.json isn't a thread (${why})`);
    return { v: 1, entries: f.entries, said: f.said, ...(f.owed ? { owed: f.owed } : {}) };
  }
  save(f: TalkFile): void { writeSecret(this.path, JSON.stringify(f)); }
}

export class TalkDamaged extends Error {}
// Why a parsed talk.json isn't one this file writes, or null. Review round 2: every field that pruning (at), sealing (each
// Entry field and the kept sealed form) and the broker's receipt (drop) read is checked, so pruneTalk never drops an entry
// it can't date and no save writes over one: a file with any such entry is damaged, the alarm goes and it stays as it is.
// The shapes allowed are the two this file writes: his (posted, answered, drop, got) and Cain's (answers).
export function talkFileProblem(f: any): string | null {
  const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
  const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
  const opt = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);
  if (!obj(f) || f.v !== 1) return "not v 1";
  if (!Array.isArray(f.entries)) return "entries: not a list";
  for (const e of f.entries) {
    if (!obj(e) || !str(e.id) || (e.from !== "you" && e.from !== "cain") || typeof e.text !== "string" || !str(e.key))
      return "entries: not an entry";
    if (typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at))) return "entries: a date that doesn't read";
    if (!(e.about === null || typeof e.about === "string")) return "entries: not an entry (about)";
    if (!(e.nonce === null || str(e.nonce))) return "entries: not an entry (nonce)";
    if (!opt(e.sealed, (s: any) => obj(s) && str(s.sig) && obj(s.s) && str(s.s.id) && typeof s.s.at === "string" && str(s.s.iv)
      && str(s.s.ct) && obj(s.s.keys) && Object.values(s.s.keys).every((w: any) => obj(w) && str(w.iv) && str(w.wrapped))))
      return "entries: a sealed form that isn't one";
    if (e.from === "you") {
      if (!str(e.nonce) || e.answers !== undefined || !opt(e.got, (v) => typeof v === "boolean")) return "entries: not his entry";
      if (!opt(e.posted, Number.isFinite) || !opt(e.answered, (v) => typeof v === "boolean") || !opt(e.drop, (v) => typeof v === "string" && /^[0-9a-f]{32}$/.test(v)))
        return "entries: not his entry";
      if (!opt(e.gotAt, Number.isFinite) || !opt(e.reminded, Number.isFinite) || !opt(e.lateAlarm, (v) => typeof v === "boolean") || !opt(e.late, (v) => typeof v === "boolean"))
        return "entries: not his entry";
    } else {
      if (e.nonce !== null || e.posted !== undefined || e.answered !== undefined || e.drop !== undefined || e.got !== undefined
        || e.gotAt !== undefined || e.reminded !== undefined || e.lateAlarm !== undefined || e.late !== undefined) return "entries: not Cain's entry";
      if (!opt(e.answers, str) || !opt(e.offer, (v) => offerOf(v) !== null)) return "entries: not Cain's entry";
    }
  }
  if (!obj(f.said) || !Object.values(f.said).every((v) => Number.isFinite(v))) return "said: not ids and times";
  if (!opt(f.owed, (v) => Array.isArray(v) && v.every((o: any) => obj(o) && str(o.id) && str(o.his) && Number.isFinite(o.since)))) return "owed: not answers to read";
  return null;
}

// Review round 1: one message's own name beyond his site's nonce, so the same nonce from two devices, or a message and a
// box note, never meet. `talkKey` keys the nonce ledger and the posting marker; `talkTag` (32 hex digits) names the drop.
export type TalkPurpose = "message" | "box";
export const talkKey = (device: string, purpose: TalkPurpose, nonce: string) => `${purpose}:${device}:${nonce}`;
export const talkTag = (device: string, purpose: TalkPurpose, nonce: string) =>
  createHash("sha256").update(`talk\0${purpose}\0${device}\0${nonce}`).digest("hex").slice(0, 32);

export const KEPT_MAX = 200;
// Takes the oldest entries off until at most `max` are left. One of his Cain hasn't taken or answered (open) goes after
// the others, or never with `keepOpen`; the newest half is never passed over for one, so a new answer always shows.
const stillOpen = (e: Kept) => e.from === "you" && !!e.drop && !(e.got && e.answered);
function trim(list: Kept[], max: number, keepOpen = false): void {
  while (list.length > max) {
    const i = list.findIndex((e, at) => at < list.length - Math.ceil(max / 2) && !stillOpen(e));
    if (i < 0 && keepOpen) return;
    list.splice(Math.max(i, 0), 1);
  }
}
// The file kept to its bounds: none older than THREAD_KEEP_MS (from when Cain's session took it, so one it hasn't taken
// stays), and KEPT_MAX, which no open one counts out: its receipt, answer and alarms always find it. His site's ids stay
// SAID_KEEP_MS, and as long as their entry. What his site shows is trimmed apart (sealTalk).
export function pruneTalk(f: TalkFile, now: number): void {
  f.entries = f.entries.filter((e) => (stillOpen(e) && !e.got) || now - (e.gotAt ?? Date.parse(e.at)) <= THREAD_KEEP_MS);
  trim(f.entries, KEPT_MAX, true);
  const kept = new Set(f.entries.map((e) => e.id));
  for (const [id, at] of Object.entries(f.said)) if (now - at > SAID_KEEP_MS && !kept.has(id)) delete f.said[id];
}

// The thread's newest time, so a new entry never sits before one already in it (the site reads it oldest first).
export function atAfter(f: TalkFile, t: number): string {
  const last = f.entries.length ? Date.parse(f.entries[f.entries.length - 1].at) : 0;
  return new Date(Math.max(t, Number.isFinite(last) ? last : 0)).toISOString();
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const entrySig = (e: Kept, boxes: string) =>
  sha(`${canonical({ id: e.id, at: e.at, key: e.key, ...entryBody(e) })}\0${boxes}`);

// The talk site.json carries: each entry sealed for the devices in `boxes` (device id -> box key), reusing the sealed form
// kept with it while neither changed, and the oldest left out until the whole is under TALK_BYTES_MAX. `changed` says a
// sealed form was made new (the file is saved again then).
export async function sealTalk(priv: CryptoKey, inbox: string, f: TalkFile, boxes: Record<string, string>): Promise<{ talk: Talk; changed: boolean }> {
  const b = canonical(Object.fromEntries(Object.keys(boxes).sort().map((k) => [k, boxes[k]])));
  let changed = false;
  const shown = [...f.entries];
  trim(shown, THREAD_MAX);
  for (const e of shown) {
    const sig = entrySig(e, b);
    if (e.sealed?.sig === sig) continue;
    e.sealed = { sig, s: await sealEntry(priv, e, boxes) };
    changed = true;
  }
  const talk = (): Talk => ({ inbox, thread: shown.map((e) => e.sealed!.s) });
  const size = () => Buffer.byteLength(canonical(talk()), "utf8");
  while (shown.length && size() >= TALK_BYTES_MAX) trim(shown, shown.length - 1);
  return { talk: talk(), changed };
}

// What the broker hands Cain's session for one message of his (discord/site-in.ts reads it).
export interface Drop { chat_id: string; message_id: string; user: string; user_id: string; ts: string; text: string; about: string | null }

// The folder the drops go in, root's alone (0700, its parents not writable by others: probe/folder.ts). `check` is the
// folder check, for the tests.
export function writeDrop(dir: string, tag: string, d: Drop, check: (dir: string) => void = checkFolder): void {
  check(join(dir, ".."));
  check(dir);
  if (!/^[0-9a-f]{32}$/.test(tag)) throw new Error("not a drop's name");
  const path = join(dir, `${tag}.json`);
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(d), { mode: 0o600, flag: "wx" });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
// The broker's receipts waiting here: the tags of the messages his session has.
export function receiptsIn(dir: string): string[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }   // no folder yet: no message ever went
  return names.filter((n) => /^[0-9a-f]{32}\.got$/.test(n)).map((n) => n.slice(0, 32));
}
export const receiptGone = (dir: string, tag: string): void => rmSync(join(dir, `${tag}.got`), { force: true });
