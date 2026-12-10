// Talking to Cain on the site (Cain 0.29.0, org/projects/surface/talk-on-site-spec.md): the link's own files for it.
// The shapes and the sealing are surface/shared/talk.ts; site.ts settles the envelopes and keeps the thread. Files:
//   /data/link/talk-key   the Pi's inbox key: ECDH P-256, made once, its private half as a JWK (root, 0600). Its public
//                         half goes in site.json's talk.inbox, so a device seals its messages to it.
//   /data/link/talk.json  the thread (root, 0600): the last THREAD_MAX entries, none older than THREAD_KEEP_MS, each kept
//                         with what only the Pi needs (when it was posted, whether Cain answered it, which of his
//                         messages a Cain entry answers, its parts) and its sealed form for the devices it was sealed
//                         for, so site.json changes only when an entry or the devices change (sealing draws fresh IVs).
//                         Beside them, the ids of his messages from his site (`said`), kept SAID_KEEP_MS: his writing,
//                         though the link posted them. Fix round 1: and `replies`, the ids of the link's own messages
//                         posted as replies to one (a card, an ask, keeper.sh reply), kept as long.
//   /data/link/talk-ids.json  fix round 1: every Discord id whose text is his site's conversation (`said`, `replies`, and
//                         each id of every answer of Cain's in the thread), written with talk.json (root, 0600). The feed
//                         reads it and sends none of their words in any plaintext part of the snapshot.
//   /data/site-talk/in/<tag>.json  each message of his waiting for Cain's session (root, 0700 folder, 0600 file), named by
//                         talkTag (its device, purpose and nonce): the broker hands it over (discord/site-in.ts), and its
//                         receipt (<tag>.json.handed) is what retires it: the broker's own, or the link's on a reply
//                         captured once that receipt is there (site.ts handed, captured).
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { canonical, toBase64 } from "../surface/shared/canonical";
import { type Entry, type SealedEntry, sealEntry, type Talk, THREAD_KEEP_MS, THREAD_MAX } from "../surface/shared/talk";
import { checkFolder } from "../probe/folder";

export const TALK_BYTES_MAX = 256 * 1024;            // the sealed talk in site.json stays under this: the oldest go first
export const SAID_KEEP_MS = 35 * 24 * 3600_000;      // his site's message ids, kept past the gate's 30-day replay
export const TALK_FAST_MS = 10 * 60_000;             // the queue is read every 5 seconds this long after any thread activity
export const SITE_TALK_IN = "/data/site-talk/in";
export const TALK_IDS = "talk-ids.json";
export const PARTS_WAIT_MS = 10 * 60_000;           // a later part of an answer whose first part hasn't come waits this long

// One thread entry as the Pi keeps it: talk.ts Entry and what only the Pi needs.
export interface Kept extends Entry {
  posted?: number;                 // his: when the link posted its copy (the Pi's clock)
  answered?: boolean;              // his: a reply of Cain's to it was captured
  answers?: string;                // Cain's: the id of his entry it answers
  parts?: string[];                // Cain's: every Discord id of a reply sent in parts (the entry's id is the first)
  // Fix round 1: the device his message came from, verified by its signature, and the box key that message carried. An
  // entry is sealed only for that device (and a reply of Cain's for the device of the message it answers), with that
  // box key; one with none is sealed for no device.
  device?: string;
  box?: string;
  sealed?: { sig: string; s: SealedEntry };
  drop?: string;                   // his: the name of its drop for the broker (talkTag), retired on the broker's receipt
}
// early: parts of an answer that came before its first part (by the first part's id: when, and each part's text).
export interface TalkFile { v: 1; entries: Kept[]; said: Record<string, number>; replies: Record<string, number>;
  early: Record<string, { at: number; n: number; ids: string[]; texts: Record<string, string> }> }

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
  get idsPath() { return join(this.dir, TALK_IDS); }
  // Review round 1: an empty thread only when there is no file yet. A file that can't be read, or isn't a thread, throws
  // (TalkDamaged), and nothing here writes over it: the caller raises the alarm and the file stays as it is for a look.
  read(): TalkFile {
    let raw: string;
    try { raw = readFileSync(this.path, "utf8"); }
    catch (e: any) {
      if (e?.code === "ENOENT") return { v: 1, entries: [], said: {}, replies: {}, early: {} };
      throw new TalkDamaged(`talk.json can't be read (${String(e?.code ?? "an error")})`);
    }
    let f: any;
    try { f = JSON.parse(raw); } catch { throw new TalkDamaged("talk.json isn't JSON"); }
    const why = talkFileProblem(f);
    if (why) throw new TalkDamaged(`talk.json isn't a thread (${why})`);
    // `replies` and `early` (0.29.0) are absent from a file an earlier version wrote: none yet.
    return { v: 1, entries: f.entries, said: f.said, replies: f.replies ?? {}, early: f.early ?? {} };
  }
  // The thread, and with it the ids the feed keeps off the snapshot (talkIds), ids first: an id is never in the thread
  // without being in that file.
  save(f: TalkFile): void {
    writeSecret(this.idsPath, JSON.stringify({ v: 1, ids: talkIds(f) }));
    writeSecret(this.path, JSON.stringify(f));
  }
}

// Every Discord id whose words are his site's conversation: his messages' copies, the link's replies to them, and each
// id of every answer of Cain's in the thread (or waiting for its first part).
export function talkIds(f: TalkFile): string[] {
  const out = new Set<string>([...Object.keys(f.said), ...Object.keys(f.replies)]);
  for (const e of f.entries) { out.add(e.id); for (const id of e.parts ?? []) out.add(id); }
  for (const [first, x] of Object.entries(f.early)) { out.add(first); for (const id of x.ids) out.add(id); }
  return [...out].sort();
}

export class TalkDamaged extends Error {}
// Why a parsed talk.json isn't one this file writes, or null. Review round 2: every field that pruning (at), sealing (each
// Entry field and the kept sealed form) and the broker's receipt (drop) read is checked, so pruneTalk never drops an entry
// it can't date and no save writes over one: a file with any such entry is damaged, the alarm goes and it stays as it is.
// The shapes allowed are the two this part writes: his (posted, answered, drop) and Cain's (answers, parts). Cain 0.29.0
// (part 5) adds, to both, the device and box key it is sealed for, to Cain's the part of an answer in parts, and to the
// file `replies` and `early` (absent from a file an earlier version wrote; checked the same way when there).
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
    if (!opt(e.device, str) || !opt(e.box, str)) return "entries: not an entry (device)";
    if (e.from === "you") {
      if (!str(e.nonce) || e.answers !== undefined || e.parts !== undefined || e.part !== undefined) return "entries: not his entry";
      if (!opt(e.posted, Number.isFinite) || !opt(e.answered, (v) => typeof v === "boolean") || !opt(e.drop, (v) => typeof v === "string" && /^[0-9a-f]{32}$/.test(v)))
        return "entries: not his entry";
    } else {
      if (e.nonce !== null || e.posted !== undefined || e.answered !== undefined || e.drop !== undefined) return "entries: not Cain's entry";
      if (!opt(e.answers, str) || !opt(e.parts, (v) => Array.isArray(v) && v.length > 0 && v.every(str))) return "entries: not Cain's entry";
      if (!opt(e.part, (v: any) => obj(v) && str(v.reply) && Number.isSafeInteger(v.n) && v.n >= 2 && Number.isSafeInteger(v.i) && v.i >= 0 && v.i < v.n))
        return "entries: not Cain's entry (part)";
    }
  }
  if (!obj(f.said) || !Object.values(f.said).every((v) => Number.isFinite(v))) return "said: not ids and times";
  if (!opt(f.replies, (v) => obj(v) && Object.values(v).every((x) => Number.isFinite(x)))) return "replies: not ids and times";
  if (!opt(f.early, (v) => obj(v) && Object.values(v).every((x: any) => obj(x) && Number.isFinite(x.at) && Number.isSafeInteger(x.n)
    && Array.isArray(x.ids) && x.ids.every(str) && obj(x.texts) && Object.values(x.texts).every((t) => typeof t === "string"))))
    return "early: not parts waiting";
  return null;
}

// Review round 1: one message's own name beyond his site's nonce, so the same nonce from two devices, or a message and a
// box note, never meet. `talkKey` keys the nonce ledger and the posting marker; `talkTag` (32 hex digits) names the drop.
export type TalkPurpose = "message" | "box";
export const talkKey = (device: string, purpose: TalkPurpose, nonce: string) => `${purpose}:${device}:${nonce}`;
export const talkTag = (device: string, purpose: TalkPurpose, nonce: string) =>
  createHash("sha256").update(`talk\0${purpose}\0${device}\0${nonce}`).digest("hex").slice(0, 32);

// The thread kept to its bounds: the newest THREAD_MAX, none older than THREAD_KEEP_MS; his site's ids SAID_KEEP_MS.
export function pruneTalk(f: TalkFile, now: number): void {
  f.entries = f.entries.filter((e) => now - Date.parse(e.at) <= THREAD_KEEP_MS).slice(-THREAD_MAX);
  for (const [id, at] of Object.entries(f.said)) if (now - at > SAID_KEEP_MS) delete f.said[id];
  for (const [id, at] of Object.entries(f.replies)) if (now - at > SAID_KEEP_MS) delete f.replies[id];
  for (const [id, x] of Object.entries(f.early)) if (now - x.at > PARTS_WAIT_MS) delete f.early[id];
}

// The thread's newest time, so a new entry never sits before one already in it (the site reads it oldest first).
export function atAfter(f: TalkFile, t: number): string {
  const last = f.entries.length ? Date.parse(f.entries[f.entries.length - 1].at) : 0;
  return new Date(Math.max(t, Number.isFinite(last) ? last : 0)).toISOString();
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const entrySig = (e: Kept, boxes: string) =>
  sha(`${canonical({ id: e.id, from: e.from, at: e.at, about: e.about, text: e.text, nonce: e.nonce, key: e.key, part: e.part ?? null })}\0${boxes}`);

// Fix round 1: the one device an entry is sealed for, with the box key its message carried: the device that sent his
// message (or the message a reply of Cain's answers), while it is still one of `listed` (added, not lapsed). Never any
// other device: a reply is readable only where the message it answers was written.
export function boxesFor(e: Kept, listed: ReadonlySet<string>): Record<string, string> {
  return typeof e.device === "string" && typeof e.box === "string" && listed.has(e.device) ? { [e.device]: e.box } : {};
}

// The talk site.json carries: each entry sealed for its own device (boxesFor), reusing the sealed form kept with it while
// neither changed, and the oldest left out until the whole is under TALK_BYTES_MAX. `changed` says a sealed form was made
// new (the file is saved again then).
export async function sealTalk(priv: CryptoKey, inbox: string, f: TalkFile, listed: ReadonlySet<string>): Promise<{ talk: Talk; changed: boolean }> {
  let changed = false;
  for (const e of f.entries) {
    const boxes = boxesFor(e, listed);
    const sig = entrySig(e, canonical(boxes));
    if (e.sealed?.sig === sig) continue;
    e.sealed = { sig, s: await sealEntry(priv, e, boxes) };
    changed = true;
  }
  const thread = f.entries.map((e) => e.sealed!.s);
  const size = (t: SealedEntry[]) => Buffer.byteLength(canonical({ inbox, thread: t }), "utf8");
  while (thread.length && size(thread) >= TALK_BYTES_MAX) thread.shift();
  return { talk: { inbox, thread }, changed };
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
export function dropGone(dir: string, tag: string): void {
  if (!/^[0-9a-f]{32}$/.test(tag)) return;
  rmSync(join(dir, `${tag}.json`), { force: true });
  rmSync(join(dir, `${tag}.json.handed`), { force: true });
}
// Whether the broker's receipt for a drop is there: it handed that message to Cain's session (discord/site-in.ts).
export function dropHanded(dir: string, tag: string): boolean {
  return /^[0-9a-f]{32}$/.test(tag) && existsSync(join(dir, `${tag}.json.handed`));
}

// Fix round 1: accepted at home is not delivered to Cain. The broker (discord/site-in.ts) marks each drop it hands his
// session (<tag>.json.handed), sets aside one it can't read (<tag>.json.unreadable), and renames one that waited
// DROP_KEEP_MS with no session taking it (<tag>.json.expired). Each of the last two is a message that never reached
// Cain; so is a drop still waiting, never handed, past DROP_KEEP_MS and DROP_GRACE_MS more (the broker not running). The
// link reads them by the drop's name (talkTag: site.ts finds the message, and its nonce, by its entry's `drop`) at each
// poll and clears each mark once it has said so (done).
export const DROP_KEEP_MS = 10 * 60_000;
export const DROP_GRACE_MS = 2 * 60_000;
const FAILED_NAME = /^([0-9a-f]{32})\.json\.(unreadable|expired)$/;
const DROP_NAME = /^([0-9a-f]{32})\.json$/;
export function dropFailures(dir: string, now: number): { tag: string; why: string; done: () => void }[] {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir);
  const out: { tag: string; why: string; done: () => void }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const f = FAILED_NAME.exec(name);
    if (f) { out.push({ tag: f[1], why: f[2] === "unreadable" ? "the broker couldn't read it" : "no session took it in 10 minutes", done: () => rmSync(path, { force: true }) }); continue; }
    const d = DROP_NAME.exec(name);
    if (!d || names.includes(`${name}.handed`)) continue;
    let st;
    try { st = lstatSync(path); } catch { continue; }
    if (now - st.mtimeMs > DROP_KEEP_MS + DROP_GRACE_MS)
      out.push({ tag: d[1], why: "the broker never handed it over", done: () => rmSync(path, { force: true }) });
  }
  return out;
}
