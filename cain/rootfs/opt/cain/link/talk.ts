// Talking to Cain on the site (Cain 0.29.0, org/projects/surface/talk-on-site-spec.md): the link's own files for it.
// The shapes and the sealing are surface/shared/talk.ts; site.ts settles the envelopes and keeps the thread. Files:
//   /data/link/talk-key   the Pi's inbox key: ECDH P-256, made once, its private half as a JWK (root, 0600). Its public
//                         half goes in site.json's talk.inbox, so a device seals its messages to it.
//   /data/link/talk.json  the thread (root, 0600): the last THREAD_MAX entries, none older than THREAD_KEEP_MS, each kept
//                         with what only the Pi needs (when it was posted, whether Cain answered it, which of his
//                         messages a Cain entry answers, its parts) and its sealed form for the devices it was sealed
//                         for, so site.json changes only when an entry or the devices change (sealing draws fresh IVs).
//                         Beside them, the ids of his messages from his site (`said`), kept SAID_KEEP_MS: his writing,
//                         though the link posted them.
//   /data/site-talk/in/<nonce>.json  each message of his waiting for Cain's session (root, 0700 folder, 0600 file):
//                         the broker hands it over and the link deletes it once a reply to it is captured.
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { canonical, toBase64 } from "../surface/shared/canonical";
import { type Entry, type SealedEntry, sealEntry, type Talk, THREAD_KEEP_MS, THREAD_MAX } from "../surface/shared/talk";
import { checkFolder } from "../probe/folder";

export const TALK_BYTES_MAX = 256 * 1024;            // the sealed talk in site.json stays under this: the oldest go first
export const ANSWER_WINDOW_MS = 30 * 60_000;         // a reply with no reply_to answers a site message waiting this long at most
export const SAID_KEEP_MS = 35 * 24 * 3600_000;      // his site's message ids, kept past the gate's 30-day replay
export const TALK_FAST_MS = 10 * 60_000;             // the queue is read every 5 seconds this long after any thread activity
export const SITE_TALK_IN = "/data/site-talk/in";

// One thread entry as the Pi keeps it: talk.ts Entry and what only the Pi needs.
export interface Kept extends Entry {
  posted?: number;                 // his: when the link posted its copy (the Pi's clock)
  answered?: boolean;              // his: a reply of Cain's to it was captured
  answers?: string;                // Cain's: the id of his entry it answers
  parts?: string[];                // Cain's: every Discord id of a reply sent in parts (the entry's id is the first)
  sealed?: { sig: string; s: SealedEntry };
}
export interface TalkFile { v: 1; entries: Kept[]; said: Record<string, number> }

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
  read(): TalkFile {
    try {
      const f = JSON.parse(readFileSync(this.path, "utf8"));
      if (f && f.v === 1 && Array.isArray(f.entries)) return { v: 1, entries: f.entries, said: f.said && typeof f.said === "object" ? f.said : {} };
    } catch { /* none yet, or damaged: an empty thread */ }
    return { v: 1, entries: [], said: {} };
  }
  save(f: TalkFile): void { writeSecret(this.path, JSON.stringify(f)); }
}

// The thread kept to its bounds: the newest THREAD_MAX, none older than THREAD_KEEP_MS; his site's ids SAID_KEEP_MS.
export function pruneTalk(f: TalkFile, now: number): void {
  f.entries = f.entries.filter((e) => now - Date.parse(e.at) <= THREAD_KEEP_MS).slice(-THREAD_MAX);
  for (const [id, at] of Object.entries(f.said)) if (now - at > SAID_KEEP_MS) delete f.said[id];
}

// The thread's newest time, so a new entry never sits before one already in it (the site reads it oldest first).
export function atAfter(f: TalkFile, t: number): string {
  const last = f.entries.length ? Date.parse(f.entries[f.entries.length - 1].at) : 0;
  return new Date(Math.max(t, Number.isFinite(last) ? last : 0)).toISOString();
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const entrySig = (e: Kept, boxes: string) =>
  sha(`${canonical({ id: e.id, from: e.from, at: e.at, about: e.about, text: e.text, nonce: e.nonce, key: e.key })}\0${boxes}`);

// The talk site.json carries: each entry sealed for the devices in `boxes` (device id -> box key), reusing the sealed form
// kept with it while neither changed, and the oldest left out until the whole is under TALK_BYTES_MAX. `changed` says a
// sealed form was made new (the file is saved again then).
export async function sealTalk(priv: CryptoKey, inbox: string, f: TalkFile, boxes: Record<string, string>): Promise<{ talk: Talk; changed: boolean }> {
  const b = canonical(Object.fromEntries(Object.keys(boxes).sort().map((k) => [k, boxes[k]])));
  let changed = false;
  for (const e of f.entries) {
    const sig = entrySig(e, b);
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
export function writeDrop(dir: string, nonce: string, d: Drop, check: (dir: string) => void = checkFolder): void {
  check(join(dir, ".."));
  check(dir);
  const path = join(dir, `${nonce}.json`);
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(d), { mode: 0o600, flag: "wx" });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
export function dropGone(dir: string, nonce: string): void {
  if (/^[0-9a-f]{32}$/.test(nonce)) rmSync(join(dir, `${nonce}.json`), { force: true });
}
