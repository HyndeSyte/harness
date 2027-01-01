// The surface's Worker, everything but its entry (src/index.ts, which workerd loads and which may
// export only the handler and the Durable Object class). PUT /snapshot stores a signed snapshot, GET /snapshot returns the latest,
// GET /snapshot/digest returns only the latest's digest, revision and key id, and DELETE /snapshot (the
// owner only, tenth round) empties the store. Site answers (org/projects/surface/answer-on-site-spec.md):
// POST /answers and POST /devices queue the owner's signed answers and enrollments, and GET /answers and
// POST /answers/ack let the Pi read and drop them (the answer queue, below).
// It serves two hostnames, each behind exactly one Cloudflare Access application (surface/README.md,
// Access): the app's own Pages hostname, as a route, for the owner, and a separate ingest hostname for
// the exporter (hostRole), each with its own table of method and path pairs (ROUTES; 404 or 405 outside
// it). It checks Access's own assertion itself: GET only for the owner's identity
// on the app hostname, PUT only for the exporter's service token carrying the publisher header, and a
// valid signature, on the ingest hostname, and the digest for whichever hostname's caller. It holds
// no GitHub token and no record access, and has no way into the home network: it only checks a
// signature and keeps one JSON document in a Durable Object, which compares and writes atomically.

import { fromBase64, isIsoTime, isRevision, READ_VERSIONS, type Revision } from "../../shared/canonical";
import { keyList, snapshotId, verifyVerdict, type Snapshot } from "../../shared/snapshot";
import { DOWNGRADE } from "../../shared/v5";
import { DOWNGRADE_V6 } from "../../shared/v6";
import { BODY_MAX, envelopeProblem, type Envelope, type QueueEntry } from "../../shared/answer";
import { DOWNGRADE_V7 } from "../../shared/v7";
import { DEVICE_HEADER, type Names, NOT_A_DEVICE, type Sealed } from "../../shared/sealed";
import { isDeviceId } from "../../shared/v6";
import { parcelFetch, readUpload, ROADS } from "./calendar";
import { deviceName, forget, lastAlert, noteQuestions, pushAddress, pushKey, questionsOf, sendAlerts, setDevice, settle } from "./alerts";
import { MOMENTS_BYTES_MAX, MOMENTS_PATH, SHOWN_PATH } from "../../shared/moments";
import { dryLine, noteShown, readMoments, remindAt, sendReminders, takeList, unconfirmed, unsentOf } from "./remind";
import { countOutages, pickCheck, refuse, Refused, RULES, startOf, type Outages, type Rules } from "./outages";

// --- the store: one Durable Object --------------------------------------------------------------

// The storage a Durable Object gets (the part used here), and its state.
export interface DOStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  // Wakes the object (its alarm()) at a time; one at most is set.
  setAlarm?(at: number): Promise<void>;
  // When it is set for, or null; null too while it runs.
  getAlarm?(): Promise<number | null>;
}
export interface DOState {
  storage: DOStorage;
  // Runs the callback with no other event delivered to this object until it settles.
  blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T>;
}
// The namespace binding the Worker gets (fetch-style stubs, no runtime imports).
export interface DONamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

// What the store holds: the signed snapshot, its identity (the SHA-256 of its signed bytes), the
// fields the compare reads (made_at, key_id, revision), and when the Worker received it.
export interface Stored {
  id: string;
  made_at: string;
  received_at: string;
  key_id: string;
  revision: Revision | null;
  snapshot: Record<string, unknown>;
}

// The compare and write: under the object's lock, read what is held, and write the candidate only
// if it may replace it. In order:
// - the same identity again is "same" (nothing written; the uploader reconciling a lost response
//   learns its snapshot is the one held);
// - a held snapshot signed by a key that is no longer active (retired, or no longer listed) is
//   replaced by any valid candidate signed by an active key, whatever its made_at or revision, the same
//   seq and commit included (tenth round, follow-up 1: that is the one way past the same-revision rule):
//   a stolen key's far-future snapshot is cleared by retiring that key. A candidate whose own key isn't
//   active is refused whatever is held (the Worker checked it already; the store checks it again);
// - once the held snapshot carries a revision, a candidate without one is "conflict" (a revision is
//   required): it never falls back to made_at;
// - when both carry a revision, the revision decides: a lower seq is "older", the same seq with
//   another commit is "conflict", a higher seq is written, and the same commit with other bytes is
//   "conflict" too (ninth round: one snapshot per revision; different bytes there mean the export
//   policy changed), except (Cain 0.27.0) at the same policy: a version 5 replaces a version 3 or 4 there
//   and a version 3 or 4 never replaces a version 5 ("conflict", DOWNGRADE); a version 6 replaces a
//   version 3, 4 or 5 there and never the reverse ("conflict", DOWNGRADE_V6); a version 7 (Cain 0.29.0, the
//   sealed talk) replaces a version 3 to 6 there and never the reverse ("conflict", DOWNGRADE_V7); between two
//   version 5 (or two version 6, or two version 7) snapshots a higher `live` (what waits on his tap, or the site
//   file, changed) is written, a lower one is "older";
// - otherwise (the held snapshot has none) an older made_at is "older", and anything else is written
//   (an equal made_at too).
export type WriteResult =
  | { result: "stored"; id: string; made_at: string; received_at: string; replaced_retired: boolean }
  | { result: "same"; id: string; made_at: string; received_at: string }
  | { result: "older" | "conflict"; id: string; made_at: string; why: string }
  | { result: "refused"; why: string }
  | { result: "unreadable" }
  | { result: "failed" };

export async function compareAndWrite(state: DOState, candidate: Stored, activeKeys: readonly string[], stored?: (before: Stored | undefined) => Promise<void>): Promise<WriteResult> {
  return state.blockConcurrencyWhile(async () => {
    let held: unknown;
    try {
      held = await state.storage.get(STORE_KEY);
    } catch {
      return { result: "failed" } as const;
    }
    if (held !== undefined && !isStored(held)) return { result: "unreadable" } as const;
    if (!activeKeys.includes(candidate.key_id)) return { result: "refused", why: CANDIDATE_RETIRED } as const;
    let replacedRetired = false;
    if (held) {
      if (held.id === candidate.id) return { result: "same", id: held.id, made_at: held.made_at, received_at: held.received_at } as const;
      if (!activeKeys.includes(held.key_id)) replacedRetired = true;
      else {
        const verdict = order(held, candidate);
        if (verdict) return { result: verdict.result, id: held.id, made_at: held.made_at, why: verdict.why } as const;
      }
    }
    try {
      await state.storage.put(STORE_KEY, candidate);
    } catch {
      return { result: "failed" } as const;
    }
    // The snapshot is in, whatever becomes of what follows it (alerts).
    await stored?.(held).catch(() => {});
    return { result: "stored", id: candidate.id, made_at: candidate.made_at, received_at: candidate.received_at, replaced_retired: replacedRetired } as const;
  });
}

// Whether the held snapshot (signed by an active key) keeps its place: a reason, or null to write.
function order(held: Stored, candidate: Stored): { result: "older" | "conflict"; why: string } | null {
  const h = held.revision;
  const c = candidate.revision;
  if (h && !c) return { result: "conflict", why: REVISION_REQUIRED };
  if (h && c) {
    if (c.seq < h.seq) return { result: "older", why: "an older record revision than the stored snapshot" };
    if (c.seq > h.seq) return null;
    if (c.commit !== h.commit) return { result: "conflict", why: "another commit at the stored snapshot's record revision" };
    // Cain 0.27.0 (snapshot version 5): what waits on his tap in Discord changes without a record commit.
    // At the same revision and policy, between two snapshots that both carry `live`, the higher replaces
    // the lower and the lower is older; an equal live with other bytes is a conflict as before. Round 1 of
    // review: a version 5 replaces a version 3 or 4 at the same revision and policy (the upgrade), and a
    // version 3 or 4 never replaces a version 5 there (a rollback is a new revision: --history-reset).
    // Snapshot version 6 (site answers) sits above version 5 the same way: a version 6 replaces a version
    // 3, 4 or 5 at the same revision and policy, and none of those replaces a version 6 there
    // (DOWNGRADE_V6). Between two version 6 snapshots `live` decides as between two version 5 ones. Version 7
    // (the sealed talk, Cain 0.29.0) sits above version 6 the same way (DOWNGRADE_V7), and `live` decides
    // between two version 7 snapshots. Version 8 (the overdue promises and what is put off) sits beside 7: `live`
    // decides there too, so an App put back to one that sends version 7 is not refused.
    if (c.policy === h.policy) {
      const hr = rankOf(versionOf(held)), cr = rankOf(versionOf(candidate));
      if (hr !== null && cr !== null && cr > hr) return null;
      if (hr !== null && cr !== null && cr < hr) return { result: "conflict", why: hr === RANK_V7 ? DOWNGRADE_V7 : hr === RANK_V6 ? DOWNGRADE_V6 : DOWNGRADE };
      const hl = liveOf(held), cl = liveOf(candidate);
      if (hl !== null && cl !== null && hl !== cl)
        return cl > hl ? null : { result: "older", why: "older live rows at the stored snapshot's record revision" };
    }
    // Ninth round: the same revision is one export. Different bytes under it (the identity already
    // differs: the same identity was "same" above) means something but the record shaped them. Tenth
    // round: the policy digest says which: another policy, or the same policy at another time.
    return { result: "conflict", why: c.policy !== h.policy ? SAME_REVISION : SAME_REVISION_TIME };
  }
  if (Date.parse(held.made_at) > Date.parse(candidate.made_at)) return { result: "older", why: "older than the stored snapshot" };
  return null;
}

// A stored snapshot's version, as signed.
function versionOf(x: Stored): unknown {
  return (x.snapshot as { version?: unknown }).version;
}
// Round 1 of review: an older version at the stored version 5 snapshot's own revision (shared/v5.ts, so
// the exporter names this very refusal: round 2 of review).
export { DOWNGRADE };
// The same refusal at a stored version 6 snapshot's own revision (shared/v6.ts, so the exporter names it as it
// names DOWNGRADE).
export { DOWNGRADE_V6 };
// And at a stored version 7 snapshot's own revision (./v7.ts until shared/v7.ts holds it).
export { DOWNGRADE_V7 };
// A version's place in the upgrade order at one revision: 3 and 4 together (neither replaces the other
// there), then 5, then 6, then 7 and 8 together. Null for any other version, which the order leaves to the rules below it.
const RANK_V6 = 2;
const RANK_V7 = 3;
function rankOf(v: unknown): number | null {
  if (v === 3 || v === 4) return 0;
  if (v === 5) return 1;
  if (v === 6) return RANK_V6;
  if (v === 7 || v === 8) return RANK_V7;
  return null;
}
// A stored snapshot's `live` (version 5 to 8), or null when it carries none.
function liveOf(x: Stored): number | null {
  const version = (x.snapshot as { version?: unknown }).version;
  const v = version === 5 || version === 6 || version === 7 || version === 8 ? (x.snapshot as { live?: unknown }).live : undefined;
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

const STORE_KEY = "latest";
export const REVISION_REQUIRED = "a revision is required once the store holds one";
// Ninth round: an upload at the held snapshot's own record revision (the same seq and commit) whose
// bytes differ. The record didn't change, so what did is the export policy (the allow list, the names,
// the private terms, the config or the exporter's code) or the approved time: the store keeps one
// snapshot per revision, and a change of policy needs a new record commit to be uploaded.
export const SAME_REVISION =
  "the same record revision as the stored snapshot with another export policy (allow list, names, private terms, config or exporter code); commit a record change and upload under the new revision";
// The same revision and the same policy digest, other bytes: only the approved time (made_at) differs.
export const SAME_REVISION_TIME =
  "the same record revision and export policy as the stored snapshot with different bytes: only the approved time changed; the stored snapshot already shows this revision";
// The store's own check: a candidate signed by a key that isn't active.
export const CANDIDATE_RETIRED = "the snapshot is not signed by an active key";
export function isStored(v: unknown): v is Stored {
  if (!v || typeof v !== "object") return false;
  const s = v as Partial<Stored>;
  return typeof s.id === "string" && /^[0-9a-f]{64}$/.test(s.id) && isIsoTime(s.made_at) && isIsoTime(s.received_at) &&
    typeof s.key_id === "string" && (s.revision === null || isRevision(s.revision)) && !!s.snapshot && typeof s.snapshot === "object";
}

// The owner's reset (tenth round, follow-up 1): under the object's lock, the held snapshot is removed
// only when it is the one the owner named (its identity), so a reset meant for one snapshot never
// clears a newer one that landed meanwhile. The way out of a forged high sequence or a far-ahead
// made_at from a key that is still active, without a deploy.
export type ResetResult =
  | { result: "reset"; id: string }
  | { result: "empty" }
  | { result: "moved"; id: string }
  | { result: "unreadable" }
  | { result: "failed" };
export async function resetIf(state: DOState, expected: string): Promise<ResetResult> {
  return state.blockConcurrencyWhile(async () => {
    let held: unknown;
    try {
      held = await state.storage.get(STORE_KEY);
    } catch {
      return { result: "failed" } as const;
    }
    if (held === undefined) return { result: "empty" } as const;
    // An unreadable value is cleared too when the owner names it by the store's own word for it.
    if (!isStored(held)) {
      if (expected !== UNREADABLE_ID) return { result: "unreadable" } as const;
    } else if (held.id !== expected) return { result: "moved", id: held.id } as const;
    try {
      await state.storage.delete(STORE_KEY);
    } catch {
      return { result: "failed" } as const;
    }
    return { result: "reset", id: expected } as const;
  });
}
// The identity the owner names to clear a stored value that doesn't parse (all zeros).
export const UNREADABLE_ID = "0".repeat(64);

// --- the answer queue: in the same Durable Object ----------------------------------------------

// Answers and enrollments from the site (org/projects/surface/answer-on-site-spec.md), queued for the Pi.
// They live in the same SnapshotStore object as the snapshot, under keys of their own, so no migration is
// needed: an index (QUEUE_INDEX: the last seq issued and one small line per entry) and one key per entry
// (QUEUE_ENTRY + seq), each written whole, so the index stays small however big the bodies are. The Worker
// checks shapes and sizes only (envelopeProblem); the Pi is the only judge of an answer.
// - append only: each entry gets a seq above every one issued before, persisted with the index. A new
//   queue (a new STORE_NAME) starts from the clock, not from 1: seq is the larger of the last seq plus one
//   and the Worker's clock in milliseconds, so a cursor the Pi kept from an old queue never hides a new
//   entry. Seqs are not contiguous; the Pi reads the entries after the last seq it saw.
// - at most QUEUE_MAX entries; entries older than QUEUE_KEEP_MS are dropped on every write and read; a
//   full queue refuses ("full", 507);
// - at most one enrollment waiting: a second is refused while one is in the queue ("pending", 409);
// - a rate limit per route (RATE_LIMITS posts in any RATE_WINDOW_MS), counted on every post that reaches
//   the queue, refused or not ("limited", 429).
export const QUEUE_MAX = 200;
export const QUEUE_KEEP_MS = 7 * 24 * 60 * 60_000;
export const RATE_WINDOW_MS = 60_000;
export type QueueRoute = "answers" | "devices";
export const RATE_LIMITS: Readonly<Record<QueueRoute, number>> = { answers: 30, devices: 5 };
// The kinds each app route takes.
// Cain 0.29.0 (talking to Cain on the site): a message and a box note go to /answers too.
export const ROUTE_KINDS: Readonly<Record<QueueRoute, readonly Envelope["kind"][]>> = { answers: ["answer", "strong", "batch", "message", "box"], devices: ["enroll"] };
const QUEUE_INDEX = "answers:index";
const QUEUE_ENTRY = "answers:entry:";
const RATE_KEY = "answers:rate:";

interface QueueIndex {
  last: number;
  entries: { seq: number; at: number; kind: Envelope["kind"] }[];
}
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
// Every kind a queued entry may have: an index naming any other reads as unreadable.
const KINDS: readonly unknown[] = ["answer", "strong", "batch", "enroll", "message", "box"];
function isIndex(v: unknown): v is QueueIndex {
  if (!v || typeof v !== "object") return false;
  const x = v as Partial<QueueIndex>;
  if (!isCount(x.last) || !Array.isArray(x.entries)) return false;
  const last = x.last;
  return x.entries.every((e) => !!e && typeof e === "object" && isCount(e.seq) && e.seq <= last && isCount(e.at) && KINDS.includes(e.kind));
}
const isQueueEntry = (v: unknown): v is QueueEntry =>
  !!v && typeof v === "object" && isCount((v as QueueEntry).seq) && isIsoTime((v as QueueEntry).received) && !!(v as QueueEntry).body;

export type AppendResult =
  | { result: "queued"; seq: number; received: string }
  | { result: "limited" | "pending" | "full" | "unreadable" | "failed" };
export type ListResult = { result: "entries"; entries: QueueEntry[] } | { result: "unreadable" | "failed" };
export type AckResult = { result: "acked"; through: number; left: number } | { result: "ahead"; last: number } | { result: "unreadable" | "failed" };

// The index as held, with every entry older than QUEUE_KEEP_MS dropped (and written back when any was).
async function freshIndex(storage: DOStorage, nowMs: number): Promise<QueueIndex | "unreadable"> {
  const held = await storage.get(QUEUE_INDEX);
  if (held === undefined) return { last: 0, entries: [] };
  if (!isIndex(held)) return "unreadable";
  const cutoff = nowMs - QUEUE_KEEP_MS;
  const keep = held.entries.filter((e) => e.at >= cutoff);
  if (keep.length === held.entries.length) return held;
  const index = { last: held.last, entries: keep };
  await writeIndex(storage, index, held.entries.filter((e) => e.at < cutoff).map((e) => e.seq));
  return index;
}
// Writes the index first, then deletes the dropped entries' bodies (a body a failed delete leaves behind
// is never listed again: only the index names entries).
async function writeIndex(storage: DOStorage, index: QueueIndex, dropped: number[]): Promise<void> {
  await storage.put(QUEUE_INDEX, index);
  for (const seq of dropped) await storage.delete(QUEUE_ENTRY + seq);
}

// One post from the site, under the object's lock: the rate limit, the one pending enrollment, the room
// left, then the entry and the index (the entry first, so the index never names a missing body).
export async function appendEntry(state: DOState, route: QueueRoute, body: Envelope, nowMs: number): Promise<AppendResult> {
  return state.blockConcurrencyWhile(async () => {
    try {
      const index = await freshIndex(state.storage, nowMs);
      if (index === "unreadable") return { result: "unreadable" } as const;
      const held = await state.storage.get(RATE_KEY + route);
      const recent = (Array.isArray(held) ? held : []).filter((t): t is number => isCount(t) && t > nowMs - RATE_WINDOW_MS && t <= nowMs);
      const limited = recent.length >= RATE_LIMITS[route];
      await state.storage.put(RATE_KEY + route, limited ? recent : [...recent, nowMs]);
      if (limited) return { result: "limited" } as const;
      if (body.kind === "enroll" && index.entries.some((e) => e.kind === "enroll")) return { result: "pending" } as const;
      if (index.entries.length >= QUEUE_MAX) return { result: "full" } as const;
      const seq = Math.max(index.last + 1, nowMs);
      const received = new Date(nowMs).toISOString();
      const entry: QueueEntry = { seq, received, body };
      await state.storage.put(QUEUE_ENTRY + seq, entry);
      await writeIndex(state.storage, { last: seq, entries: [...index.entries, { seq, at: nowMs, kind: body.kind }] }, []);
      return { result: "queued", seq, received } as const;
    } catch {
      return { result: "failed" } as const;
    }
  });
}

// The entries after a seq, oldest first, under the lock (old ones dropped first).
export async function listEntries(state: DOState, after: number, nowMs: number): Promise<ListResult> {
  return state.blockConcurrencyWhile(async () => {
    try {
      const index = await freshIndex(state.storage, nowMs);
      if (index === "unreadable") return { result: "unreadable" } as const;
      const entries: QueueEntry[] = [];
      for (const e of index.entries) {
        if (e.seq <= after) continue;
        const entry = await state.storage.get(QUEUE_ENTRY + e.seq);
        if (!isQueueEntry(entry) || entry.seq !== e.seq) return { result: "unreadable" } as const;
        entries.push(entry);
      }
      return { result: "entries", entries } as const;
    } catch {
      return { result: "failed" } as const;
    }
  });
}

// The Pi's ack: every entry up to and including `through` dropped. A `through` past the last seq issued is
// refused ("ahead"): it would name entries that don't exist yet.
export async function ackEntries(state: DOState, through: number, nowMs: number): Promise<AckResult> {
  return state.blockConcurrencyWhile(async () => {
    try {
      const index = await freshIndex(state.storage, nowMs);
      if (index === "unreadable") return { result: "unreadable" } as const;
      if (through > index.last) return { result: "ahead", last: index.last } as const;
      const keep = index.entries.filter((e) => e.seq > through);
      const dropped = index.entries.filter((e) => e.seq <= through).map((e) => e.seq);
      if (dropped.length) await writeIndex(state.storage, { last: index.last, entries: keep }, dropped);
      return { result: "acked", through, left: keep.length } as const;
    } catch {
      return { result: "failed" } as const;
    }
  });
}

// The questions an entry answers.
const cardsOf = (b: Envelope) => (b.kind === "batch" ? b.batch.answers : "answer" in b ? [b.answer] : []).map((a) => a.card);

// The queue's requests from the Worker to the object (never reachable from outside: only the Worker
// holds the binding), each a POST with a JSON body carrying the Worker's clock as `now`.
async function queueFetch(state: DOState, path: string, request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    const v: unknown = await request.json();
    if (!v || typeof v !== "object" || Array.isArray(v)) return Response.json({ result: "failed" });
    body = v as Record<string, unknown>;
  } catch {
    return Response.json({ result: "failed" });
  }
  const now = body.now;
  if (!isCount(now)) return Response.json({ result: "failed" });
  if (path === "/answers/append") {
    const route = body.route;
    if (route !== "answers" && route !== "devices") return Response.json({ result: "failed" });
    // The store checks the shape again, whatever the Worker did.
    if (envelopeProblem(body.body) !== null || !ROUTE_KINDS[route].includes((body.body as Envelope).kind)) return Response.json({ result: "failed" });
    const added = await appendEntry(state, route, body.body as Envelope, now);
    if (added.result === "queued") await settle(state, cardsOf(body.body as Envelope), true);
    return Response.json(added);
  }
  if (path === "/answers/list") {
    if (!isCount(body.after)) return Response.json({ result: "failed" });
    return Response.json({ ...(await listEntries(state, body.after, now)), reads: await pageReads(state.storage) });
  }
  if (path === "/answers/ack") {
    if (!isCount(body.through)) return Response.json({ result: "failed" });
    return Response.json(await ackEntries(state, body.through, now));
  }
  return new Response(null, { status: 404 });
}

// The newest snapshot version his page last said it reads (x-surface-reads), 7 until one says more: the Worker names 8
// to the link only after such a page. A page refused the stored snapshot lowers it, so Cain's next upload is one it reads.
const PAGE_READS = "page:reads";
const pageReads = async (storage: DOStorage) => Number(await storage.get(PAGE_READS)) || 7;
async function notePage(storage: DOStorage, reads: number, version: number): Promise<void> {
  if ((reads > 7 || version > reads) && (await pageReads(storage)) !== reads) await storage.put(PAGE_READS, reads);
}

// The Durable Object class (wrangler.toml binds it as STORE). Reached only through the Worker, which
// has already checked Access, the publisher and the signature: GET reads what is held, PUT compares
// and writes, DELETE resets, and POST /answers/... runs the answer queue (queueFetch).
const QUESTIONS_AT = "alerts:at";
export class SnapshotStore {
  constructor(
    private state: DOState,
    private env: Partial<Env> = {},
    private deps: Deps = { fetch: (u, init) => fetch(u, init), now: () => Date.now() },
  ) {}
  // The object has one alarm, and two things want it: questions (./alerts.ts) and reminders (./remind.ts). Each says
  // when it next wants waking; the alarm is set for the sooner (wake), and a run does only what is due, so neither
  // brings the other's next try forward. One already set for sooner stays (it may be from before reminders). What
  // alerts.ts is handed sets its time down here in place of the alarm.
  private asks: DOState = {
    blockConcurrencyWhile: (f) => this.lock(f),
    storage: {
      get: (k) => this.state.storage.get(k),
      put: (k, v) => this.state.storage.put(k, v),
      delete: (k) => this.state.storage.delete(k),
      setAlarm: async (at) => {
        // A store that can't write it down, or can't read the reminders, still rings: the alarm is then the questions' own.
        const { storage } = this.state;
        await storage.put(QUESTIONS_AT, at).then(() => this.wake()).catch(() => this.ring(at));
      },
    },
  };
  // A throw that leaves the lock restarts the object, and the alarm's other job with it: so it is thrown outside.
  private async lock<T>(f: () => Promise<T>): Promise<T> {
    const r = await this.state.blockConcurrencyWhile(() => f().then((v) => ({ v }), (e: unknown) => ({ e })));
    if ("e" in r) throw r.e;
    return r.v;
  }
  // What ./remind.ts is handed: the store, with that lock.
  private get held(): DOState {
    return { storage: this.state.storage, blockConcurrencyWhile: (f) => this.lock(f) };
  }
  // The alarm at `at`, or as it is when it is set for sooner: when that can't be read, in a minute at the latest.
  private async ring(at: number): Promise<void> {
    const { storage } = this.state, set = await storage.getAlarm?.().catch(() => this.deps.now() + 60_000);
    await storage.setAlarm?.(typeof set === "number" ? Math.min(set, at) : at);
  }
  // A job that threw is not run again before its own time here, and the other isn't kept waiting for it.
  private async wake(threw: { questions?: number; reminders?: number } = {}): Promise<void> {
    const { storage } = this.state;
    const next = (at: unknown, after?: number) => (typeof at === "number" ? Math.max(at, after ?? 0) : after);
    const at = [next(await storage.get(QUESTIONS_AT), threw.questions), next(await remindAt(storage, this.deps.now()), threw.reminders)].filter((n) => typeof n === "number");
    if (at.length) await this.ring(Math.min(...at));
  }
  async alarm(): Promise<void> {
    const { now, log = console.error } = this.deps;
    const deps = { ...this.deps, log };
    const { storage } = this.state;
    const key = await pushKey(this.env.PUSH_KEY);
    const site = this.env.APP_ORIGIN ?? "";
    // Each on its own: one that throws stops neither the other nor the next alarm. Then the runtime has the error.
    const errors: unknown[] = [];
    const part = (f: () => Promise<void>) => f().then(() => undefined, (e) => (errors.push(e), now() + 60_000));
    // With no time set down (an alarm from before reminders, or a run that threw) questions are looked at too.
    const questions = await part(async () => {
      const at = await storage.get(QUESTIONS_AT);
      if (typeof at === "number" && at > now()) return;
      await sendAlerts(this.asks, key, site, () => this.unanswered(), deps);
      // Now that it went well; not a next time it has set down itself.
      if (at !== undefined && (await storage.get(QUESTIONS_AT)) === at) await storage.delete(QUESTIONS_AT);
    });
    const reminders = await part(() => sendReminders(this.held, key, site, deps));
    await part(async () => {
      try {
        await this.wake({ questions, reminders });
      } catch (e) {
        await this.ring(now() + 60_000);
        throw e;
      }
    });
    if (errors.length) throw errors[0];
  }
  private async forget(): Promise<void> {
    await forget(this.state.storage);
    await this.state.storage.delete(QUESTIONS_AT);
  }
  // The link's verified list (./remind.ts): taken or refused by what is held, and answered; the alarm does the sending.
  // And a device's word that it showed some, and the link's read of what no device has confirmed.
  private async remind(request: Request): Promise<Response> {
    const { now, log = console.error } = this.deps;
    try {
      const { held } = this;
      if (new URL(request.url).pathname === "/remind/shown") {
        if (request.method === "POST") return Response.json(await noteShown(held, (await pushKey(this.env.PUSH_KEY))?.pub, await request.json(), { now }));
        const t = now();
        return Response.json({ result: "open", now: t, ...(await unconfirmed(held.storage, t)) });
      }
      const r = await takeList(held, ((await request.json()) as { list: unknown }).list, this.env.REMIND_HOLD === "on", now);
      if (r.counted) log(dryLine(r.counted));
      // Taken is taken, and answered so, whatever the alarm does.
      await this.wake().catch(() => this.ring(now())).catch(() => log("reminders: the alarm could not be set"));
      return Response.json(r);
    } catch {
      return Response.json({ result: "failed" });
    }
  }
  // The questions still waiting on him: those in the held snapshot, less any whose answer from the site is on its way.
  private async unanswered(): Promise<string[]> {
    const { storage } = this.state;
    const held = await storage.get(STORE_KEY);
    const index = await storage.get(QUEUE_INDEX);
    const queued = await Promise.all((isIndex(index) ? index.entries : []).map((e) => storage.get(QUEUE_ENTRY + e.seq)));
    const cards = queued.filter(isQueueEntry).flatMap(({ body }) => cardsOf(body));
    return isStored(held) ? questionsOf(held.snapshot).filter((id) => !cards.includes(id)) : [];
  }
  private async alerts(request: Request): Promise<Response> {
    const { url, on, name, opened } = (await request.json()) as { url?: string; on?: boolean; name?: string; opened?: true | string[] };
    const pub = (await pushKey(this.env.PUSH_KEY))?.pub;
    if (opened) await settle(this.state, opened === true ? null : opened);
    return Response.json({ on: url ? await setDevice(this.state, pub, url, on, name) : false, ...(await lastAlert(this.state.storage, pub, this.deps.now(), url)), unsent: (await unsentOf(this.state.storage, this.deps.now())) ?? undefined });
  }
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (Object.hasOwn(ROADS, path)) return parcelFetch(ROADS[path], this.state, request);
    if (path === "/alerts") return this.alerts(request);
    if (path === "/remind" || path === "/remind/shown") return this.remind(request);
    if (path.startsWith("/answers/")) return request.method === "POST" ? queueFetch(this.state, path, request) : new Response(null, { status: 405 });
    if (request.method === "GET") {
      let held: unknown;
      try {
        held = await this.state.storage.get(STORE_KEY);
      } catch {
        return Response.json({ result: "failed" });
      }
      // A note that can't be kept never keeps the page from its snapshot.
      const reads = Number(request.headers.get(READS_HEADER));
      if (reads) await notePage(this.state.storage, reads, isStored(held) ? Number(versionOf(held)) : 0).catch(() => {});
      if (held === undefined) return Response.json({ result: "empty" });
      return Response.json(isStored(held) ? { result: "held", stored: held } : { result: "unreadable" });
    }
    if (request.method === "PUT") {
      let candidate: unknown;
      try {
        candidate = await request.json();
      } catch {
        return Response.json({ result: "failed" });
      }
      const c = candidate as { candidate?: unknown; active_keys?: unknown } | null;
      const active = c?.active_keys;
      if (!c || !isStored(c.candidate) || !Array.isArray(active) || !active.every((k) => typeof k === "string"))
        return Response.json({ result: "failed" });
      const next = c.candidate;
      const note = async (before?: Stored) => {
        await (this.env.PUSH_KEY ? noteQuestions(this.asks.storage, before?.snapshot ?? null, next.snapshot, this.deps.now()) : this.forget());
      };
      return Response.json(await compareAndWrite(this.state, next, active, note));
    }
    if (request.method === "DELETE") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ result: "failed" });
      }
      const expected = (body as { expected?: unknown } | null)?.expected;
      if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) return Response.json({ result: "failed" });
      return Response.json(await resetIf(this.state, expected));
    }
    return new Response(null, { status: 405 });
  }
}

// Every value comes from the Worker's variables and secrets (wrangler.toml, `wrangler secret put`).
export interface Env {
  // The Durable Object namespace holding the one store.
  STORE: DONamespace;
  // The store object's name (default "latest"). A new name starts an empty store: the recovery
  // when the held snapshot is unreadable or dated in the future. A variable.
  STORE_NAME?: string;
  // The exporter's Ed25519 public keys, comma-separated, each `<key id>:<raw key, base64>` with
  // `:retired` after one that may no longer sign: a snapshot verifies under the one its signed key_id
  // names, so a new key is added beside the old before the exporter switches, and the old retired
  // after. A setting the operator puts from surface/public-keys.txt.
  SNAPSHOT_PUBLIC_KEYS: string;
  // The Zero Trust team domain, like https://<team>.cloudflareaccess.com (the https:// may be left
  // off; it is normalised to that form). A setting the operator puts.
  ACCESS_TEAM_DOMAIN: string;
  // Each hostname's own Access application audience tag (AUD), round 1 of pull request 109, item 2: an
  // assertion is taken on a hostname only when it was issued for that hostname's application, so the
  // ingest application's token never passes on the app hostname, nor the owner's on the ingest one.
  // Settings the operator puts.
  APP_ACCESS_AUD: string;
  INGEST_ACCESS_AUD: string;
  // The one identity allowed to read. A secret.
  OWNER_EMAIL: string;
  // The exporter's service token Client ID (Access puts it in the assertion's common_name). A secret.
  PUBLISHER_CLIENT_ID: string;
  // The value the exporter sends in X-Surface-Publisher with each PUT (the current exporter secret,
  // always accepted). A secret.
  PUBLISHER_TOKEN: string;
  // The previous exporter secret during a rotation (round 1 of pull request 109, item 4), accepted only
  // until the time EXPORTER_ROTATION records. Optional. A secret.
  PUBLISHER_TOKEN_PREVIOUS?: string;
  // The app's own origin, https://<app hostname> (tenth round): its hostname is the one the owner's
  // routes are taken on, and the one Origin the owner's reset is taken from.
  APP_ORIGIN: string;
  // The exporter's ingest hostname (surface/README.md, Access): the one hostname PUT /snapshot is
  // taken on, behind its own Access application (service token only). Lower case, no scheme.
  INGEST_HOSTNAME: string;
  // The exporter's rotation record (round 1 of pull request 109, item 4): when the previous exporter
  // secret (PUBLISHER_TOKEN_PREVIOUS) stops being accepted, an ISO time in UTC, or "none". The current
  // secret is always accepted; the previous one only before that time. A record that is missing, "none"
  // or unreadable means no previous secret, never a refusal of the current one. A secret.
  EXPORTER_ROTATION?: string;
  // The outside watching service's read-only API key, for GET /outages. Optional: "off" without it. A secret.
  OUTAGES_READ_KEY?: string;
  // The key alerts are sent with (./alerts.ts). Optional: alerts aren't set up without it. A secret.
  PUSH_KEY?: string;
  // "on": the whole list of reminder minutes is kept here, so reminders still come while home is down (./remind.ts).
  // Anything else, as it ships: no list is kept, and reminders come only while home is up.
  REMIND_HOLD?: string;
}

export interface Deps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  // Where the Worker's loud lines go (console.error, so Workers Logs and wrangler tail show them; tests
  // pass their own).
  log?: (line: string) => void;
  // The tests' own outage rules; the Worker runs on RULES (./outages.ts).
  outageRules?: Rules;
}

export const MAX_BYTES = 512 * 1024;
export const MAX_AHEAD_MS = 5 * 60_000;
// The oldest made_at a PUT may carry: 24 hours behind the Worker's clock. Long enough for the owner to
// read a dry run and approve its bytes before the first upload, short enough that a captured old
// snapshot can't be replayed into an emptied store days later.
export const MAX_AGE_MS = 24 * 60 * 60_000;
const CERTS_TTL_MS = 10 * 60_000;
// A kid the fetched key set lacked is refused for a minute without fetching again, and the key
// set is fetched at most once a minute for keys it doesn't have.
export const UNKNOWN_KID_TTL_MS = 60_000;
const UNKNOWN_KIDS_MAX = 256;
const SKEW_S = 60;
export const PUBLISHER_HEADER = "x-surface-publisher";
export const SIGNATURE_REFUSED =
  "signature does not verify under an active key (or an unknown version, app, purpose or key id, or a field outside the signed ones)";

// Every answer the Worker gives, data or refusal, is private to the one caller and never stored by a
// browser or any cache on the way. One wrapper sets it (noStore, review round 1 of pull request 101,
// item 7), on every response whatever its status or method; no route sets it itself.
export const CACHE_CONTROL = "private, no-store";
const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...extra },
  });
// Cain 0.29.0: the snapshot versions this Worker reads, on its answer to the link's queue read, so the link makes its
// inbox key (and the feed builds version 7) only once the Worker deployed takes version 7. A Worker from before
// sends no such header, and an App installed ahead of it keeps uploading version 6.
export const READS_HEADER = "x-surface-reads";

class Unavailable extends Error {}

// --- Cloudflare Access ------------------------------------------------------------------------

const b64url = (s: string) => fromBase64(s.replace(/-/g, "+").replace(/_/g, "/"));
const decodeJson = (s: string): unknown => JSON.parse(new TextDecoder().decode(b64url(s)));

// The team domain in one form, whichever way the variable is given: https://<host>, lower case,
// no trailing slash. "<team>.cloudflareaccess.com" and "http://..." both become the https form.
export function teamOf(env: Pick<Env, "ACCESS_TEAM_DOMAIN">): string {
  const t = (env.ACCESS_TEAM_DOMAIN || "").trim().replace(/\/+$/, "");
  if (!t) return "";
  return ("https://" + t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")).toLowerCase();
}

type Certs = { at: number; keys: Map<string, JsonWebKey> };
const certCache = new Map<string, Certs>();
const unknownKids = new Map<string, number>();

function rememberUnknown(team: string, kid: string, at: number) {
  if (unknownKids.size >= UNKNOWN_KIDS_MAX) {
    for (const [k, t] of unknownKids) if (at - t >= UNKNOWN_KID_TTL_MS) unknownKids.delete(k);
    if (unknownKids.size >= UNKNOWN_KIDS_MAX) unknownKids.clear();
  }
  unknownKids.set(`${team} ${kid}`, at);
}

async function signingKey(team: string, kid: string, deps: Deps): Promise<JsonWebKey | undefined> {
  const now = deps.now();
  const cached = certCache.get(team);
  if (cached && now - cached.at < CERTS_TTL_MS && cached.keys.has(kid)) return cached.keys.get(kid);
  const missedAt = unknownKids.get(`${team} ${kid}`);
  if (missedAt !== undefined && now - missedAt < UNKNOWN_KID_TTL_MS) return undefined;
  // Fetched under a minute ago and this kid wasn't in it: refuse without fetching again.
  if (cached && now - cached.at < UNKNOWN_KID_TTL_MS) {
    rememberUnknown(team, kid, now);
    return undefined;
  }
  let body: { keys?: unknown } | null;
  try {
    const res = await deps.fetch(`${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error(String(res.status));
    body = await res.json();
  } catch {
    throw new Unavailable("the Access signing keys could not be read");
  }
  const keys = new Map<string, JsonWebKey>();
  const listed: unknown[] = Array.isArray(body?.keys) ? body.keys : [];
  for (const k of listed) if (k && typeof k === "object" && typeof (k as { kid?: unknown }).kid === "string") keys.set((k as { kid: string }).kid, k as JsonWebKey);
  certCache.set(team, { at: now, keys });
  if (!keys.has(kid)) rememberUnknown(team, kid, now);
  return keys.get(kid);
}

// The one audience tag an assertion must carry on a hostname: its own Access application's.
export function audienceOf(role: HostRole | null, env: Pick<Env, "APP_ACCESS_AUD" | "INGEST_ACCESS_AUD">): string {
  if (role === "app") return (env.APP_ACCESS_AUD ?? "").trim();
  if (role === "ingest") return (env.INGEST_ACCESS_AUD ?? "").trim();
  return "";
}

export type Identity = { email?: unknown; common_name?: unknown; sub?: unknown; iat?: unknown; aud?: unknown };

// Checks Access's assertion: signed by one of the team's keys (RS256), for our audience, from our
// team, not expired. Returns its claims, or a reason it is refused.
export async function accessClaims(request: Request, env: Env, deps: Deps): Promise<Identity | string> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return "no Access assertion";
  const parts = token.split(".");
  if (parts.length !== 3) return "a malformed Access assertion";
  let header: unknown, payload: unknown;
  try {
    header = decodeJson(parts[0]);
    payload = decodeJson(parts[1]);
  } catch {
    return "a malformed Access assertion";
  }
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (!isObject(header) || !isObject(payload)) return "a malformed Access assertion";
  const claims = payload;
  if (header.alg !== "RS256" || typeof header.kid !== "string") return "an unexpected Access assertion";
  const team = teamOf(env);
  const jwk = await signingKey(team, header.kid, deps);
  if (!jwk) return "an Access assertion signed by an unknown key";
  // Only an RSA key for RS256 is imported: a key of another type or algorithm under this kid is refused.
  if (jwk.kty !== "RSA" || jwk.alg !== "RS256") return "an Access assertion signed by an unknown key";
  let ok = false;
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64url(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    );
  } catch {
    ok = false;
  }
  if (!ok) return "an Access assertion that does not verify";
  // The audience of this hostname's own application only (round 1 of pull request 109, item 2).
  const aud = audienceOf(hostRole(new URL(request.url), env), env);
  const got = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud || !got.some((a: unknown) => a === aud)) return "an Access assertion for another application";
  // The issuer must be the team's full https form.
  if (typeof claims.iss !== "string" || claims.iss.replace(/\/+$/, "").toLowerCase() !== team) return "an Access assertion from another team";
  const nowS = deps.now() / 1000;
  // Both times allow the same minute of clock skew.
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S <= nowS) return "an expired Access assertion";
  if (typeof claims.nbf === "number" && claims.nbf > nowS + SKEW_S) return "an Access assertion not valid yet";
  return { email: claims.email, common_name: claims.common_name, sub: claims.sub, iat: claims.iat, aud: claims.aud };
}

// The exporter's service token, by its common_name only (review round 1 of pull request 101, item 2):
// Access puts a service token's client id there. An id in sub alone, or an assertion that also carries
// an email (a person's login), is not the exporter.
export function publisherClient(who: Identity): string | null {
  if (typeof who.email === "string" && who.email !== "") return null;
  if (typeof who.common_name === "string" && who.common_name) return who.common_name;
  return null;
}

function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// Tenth round (follow-up 5): the key list's health. A list that doesn't parse, or holds no active key,
// makes the Worker unhealthy: every route answers 503 naming it, GET and the digest included, so a
// deploy that lost its keys is seen at once. Null
// when healthy.
export async function keysProblem(env: Pick<Env, "SNAPSHOT_PUBLIC_KEYS">): Promise<string | null> {
  const keys = await keyList(env.SNAPSHOT_PUBLIC_KEYS || "");
  if (!keys) return "unhealthy: the Worker's SNAPSHOT_PUBLIC_KEYS is malformed (each entry <key id>:<base64>[:retired], ids matching their keys)";
  if (!keys.some((k) => !k.retired)) return "unhealthy: the Worker has no active public key configured";
  return null;
}

// The Access settings the Worker can't run without, by name, so a blank one is named.
export const ACCESS_SETTINGS = ["ACCESS_TEAM_DOMAIN", "APP_ACCESS_AUD", "INGEST_ACCESS_AUD", "OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN", "APP_ORIGIN", "INGEST_HOSTNAME"] as const;
const missingSettings = (env: Env) =>
  ACCESS_SETTINGS.filter((k) => typeof env[k] !== "string" || !env[k].trim().replace(/\/+$/, ""));

// The rotation record (EXPORTER_ROTATION; round 1 of pull request 109, item 4): the exporter secrets
// the Worker accepts now. The current one (PUBLISHER_TOKEN) always; the previous one
// (PUBLISHER_TOKEN_PREVIOUS) only until the record's end time. A record that is missing, "none" or
// unreadable means no previous secret: never a refusal of the current one.
// The end time is set once (pull request 109's follow-up, item 1). The record is written by
// surface/worker/rotation.ts, which refuses an end more than ROTATION_MAX_MS (31 days) after the moment
// it writes, and stores that moment with it: "<written at>/<end>", two UTC times (an ISO 8601 interval).
// At request time the end is judged against the record's own write time, never against now, so an end
// that was ever out of range stays refused for good (it can't become valid later as the clock catches
// up, and a retired secret can't come back). A record is unreadable, so no previous secret, when:
// either time is malformed, the end is not after the write time or more than 31 days after it, or the
// write time is more than MAX_AHEAD_MS ahead of the Worker's clock (a record dated ahead can't stretch
// the window). A bare end time (the earlier form) is unreadable too.
export const ROTATION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
export const ROTATION_MAX_MS = 31 * 24 * 60 * 60_000;
export interface RotationRecord {
  writtenAt: number;
  until: number;
}
const rotationTime = (s: string): number => (ROTATION_TIME.test(s) ? Date.parse(s) : NaN);
// The record's two times, when its end is in range relative to its own write time; else null.
export function readRotation(env: Pick<Env, "EXPORTER_ROTATION">): RotationRecord | null {
  const record = typeof env.EXPORTER_ROTATION === "string" ? env.EXPORTER_ROTATION.trim() : "";
  const parts = record.split("/");
  if (parts.length !== 2) return null;
  const writtenAt = rotationTime(parts[0]);
  const until = rotationTime(parts[1]);
  if (!Number.isFinite(writtenAt) || !Number.isFinite(until)) return null;
  if (until <= writtenAt || until - writtenAt > ROTATION_MAX_MS) return null;
  return { writtenAt, until };
}
// The record's end time, or null when there is no readable record.
export function previousUntil(env: Pick<Env, "EXPORTER_ROTATION">): number | null {
  return readRotation(env)?.until ?? null;
}
// Whether the previous secret is accepted at nowMs: a readable record, written no later than the
// Worker's clock allows, whose end is still ahead.
export function previousAccepted(env: Pick<Env, "EXPORTER_ROTATION">, nowMs: number): boolean {
  const r = readRotation(env);
  return r !== null && r.writtenAt <= nowMs + MAX_AHEAD_MS && nowMs < r.until;
}
// The writer's rule (rotation.ts): the record for an end time, written at nowMs, or why not. The end
// must be a UTC time after nowMs and no more than 31 days after it.
export function writeRotation(untilText: string, nowMs: number): { record: string } | { error: string } {
  const text = untilText.trim();
  const until = rotationTime(text);
  if (!Number.isFinite(until)) return { error: "the end time must be a UTC time like 2026-12-08T12:00:00Z" };
  if (until <= nowMs) return { error: "the end time is not in the future" };
  if (until - nowMs > ROTATION_MAX_MS) return { error: "the end time is more than 31 days from now" };
  return { record: `${new Date(nowMs).toISOString()}/${new Date(until).toISOString()}` };
}
export function publisherSecrets(env: Pick<Env, "PUBLISHER_TOKEN" | "PUBLISHER_TOKEN_PREVIOUS" | "EXPORTER_ROTATION">, nowMs: number): string[] {
  const out: string[] = [];
  const current = (env.PUBLISHER_TOKEN ?? "").trim();
  if (current) out.push(current);
  const previous = (env.PUBLISHER_TOKEN_PREVIOUS ?? "").trim();
  if (previous && previousAccepted(env, nowMs)) out.push(previous);
  return out;
}

// The two hostnames (surface/README.md, Access), each behind exactly one Access application of its
// own, so no Access path rule overlaps another, and each with its own table of the method and path pairs
// it takes (ROUTES, round 2 of pull request 109, item 2):
// - the app hostname (APP_ORIGIN's host; Access: the owner's email only) takes the owner's routes,
//   GET /snapshot, GET /snapshot/digest, the reset (DELETE /snapshot), and the site's answers and
//   enrollments (POST /answers, POST /devices), and reads his sealed pages' parcels (GET /calendar, GET /mail, GET /life, GET /readings);
// - the ingest hostname (INGEST_HOSTNAME; Access: the exporter's service token only) takes the exporter's
//   routes, PUT /snapshot and its digest-only read-back GET /snapshot/digest, and the Pi's side of the
//   answer queue (GET /answers, POST /answers/ack), and his sealed pages (PUT /calendar, PUT /mail, PUT /life, PUT /readings), with the same service token and publisher header;
// - a path outside a hostname's table is 404, a method outside it 405 (with Allow), before Access or the
//   store is looked at;
// - any other hostname (a workers.dev host, a preview or alias host) is a plain 404, checked first of all.
export type HostRole = "app" | "ingest";
export const ROUTES: Readonly<Record<HostRole, Readonly<Record<string, readonly string[]>>>> = {
  app: { "/snapshot": ["GET", "DELETE"], "/snapshot/digest": ["GET"], "/answers": ["POST"], "/devices": ["POST"], "/outages": ["GET"], "/alerts": ["GET", "POST"], [SHOWN_PATH]: ["POST"], "/calendar": ["GET"], "/mail": ["GET"], "/life": ["GET"], "/readings": ["GET"] },
  ingest: { "/snapshot": ["PUT"], "/snapshot/digest": ["GET"], "/answers": ["GET"], "/answers/ack": ["POST"], "/calendar": ["PUT"], [MOMENTS_PATH]: ["PUT"], [SHOWN_PATH]: ["GET"], "/mail": ["PUT"], "/life": ["PUT"], "/readings": ["PUT"] },
};
// The table's answer for one request on a served hostname: null when the pair is in the table, else the
// 404 or 405.
export function routeRefusal(role: HostRole, method: string, path: string): Response | null {
  const table = ROUTES[role];
  const methods = Object.hasOwn(table, path) ? table[path] : undefined;
  if (!methods) return json(404, { error: "not found" });
  if (!methods.includes(method)) return new Response(null, { status: 405, headers: { allow: methods.join(", ") } });
  return null;
}
// A sealed page's path is nothing else's: the site reads it, the link uploads it, no other route has that pair, and it
// is none of the paths the store itself is asked on (SnapshotStore: the snapshot's, the answer queue's, the alerts' and the reminders').
export const STORE_PATHS = ["/latest", "/answers", "/alerts", "/remind", "/remind/shown"];
export const roadRouteProblem = (path: string, routes = ROUTES) =>
  !STORE_PATHS.includes(path) && routes.app[path]?.join() === "GET" && routes.ingest[path]?.join() === "PUT" ? null : `${path} is not a sealed page's route`;
for (const path of Object.keys(ROADS)) {
  const wrong = roadRouteProblem(path);
  if (wrong) throw new Error(wrong);
}
const appHostOf = (env: Pick<Env, "APP_ORIGIN">): string => {
  try {
    return new URL((env.APP_ORIGIN ?? "").trim()).host.toLowerCase();
  } catch {
    return "";
  }
};
export function hostRole(url: URL, env: Pick<Env, "APP_ORIGIN" | "INGEST_HOSTNAME">): HostRole | null {
  const host = url.host.toLowerCase();
  const app = appHostOf(env);
  const ingest = (env.INGEST_HOSTNAME ?? "").trim().toLowerCase();
  if (app && host === app && host !== ingest) return "app";
  if (ingest && host === ingest && host !== app) return "ingest";
  return null;
}
// Round 2 of pull request 109, item 4: no silent ingest stop. The loud line the Worker logs (Workers
// Logs, wrangler tail) when a request is not served because a hostname setting is blank or unreadable, or
// because its host matches neither setting. Its routes bind only the two hostnames, so either means the
// settings and the routes disagree. Null when the request's host is served.
export function hostAlarm(url: URL, env: Pick<Env, "APP_ORIGIN" | "INGEST_HOSTNAME">): string | null {
  if (hostRole(url, env)) return null;
  const blank: string[] = [];
  if (!appHostOf(env)) blank.push("APP_ORIGIN");
  if (!(env.INGEST_HOSTNAME ?? "").trim()) blank.push("INGEST_HOSTNAME");
  if (blank.length) return `SURFACE ALARM: ${blank.join(" and ")} ${blank.length > 1 ? "are" : "is"} blank or unreadable, so the Worker serves nothing there (the exporter's uploads stop): set ${blank.length > 1 ? "them" : "it"} (surface/README.md, The Worker's settings)`;
  return `SURFACE ALARM: a request for host ${JSON.stringify(url.host.slice(0, 100))} matches neither APP_ORIGIN nor INGEST_HOSTNAME, so it is not served (404): the Worker's settings and its routes disagree (surface/README.md, Deploy)`;
}
// The plain 404 every hostname outside the allowlist gets.
export const NOT_SERVED = () => new Response("not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });

// --- the store, from the Worker's side -------------------------------------------------------

const storeOf = (env: Env) => env.STORE.get(env.STORE.idFromName((env.STORE_NAME || "").trim() || STORE_KEY));
const RECOVER = 'set the Worker variable STORE_NAME to a new name to start an empty store (surface/README.md, Recovering a wedged store)';

type StoreAnswer = { result?: unknown; stored?: unknown } & Partial<Record<string, unknown>>;
async function askStore(env: Env, request: Request): Promise<StoreAnswer | null> {
  try {
    const res = await storeOf(env).fetch(request);
    return await res.json();
  } catch {
    throw new Unavailable("the store could not be reached");
  }
}

async function readStored(env: Env, reads?: number): Promise<Stored | null> {
  const r = await askStore(env, new Request("https://store/latest", { method: "GET", headers: reads ? { [READS_HEADER]: String(reads) } : {} }));
  if (r?.result === "empty") return null;
  if (r?.result === "held" && isStored(r.stored)) return r.stored;
  if (r?.result === "unreadable") throw new Unavailable(`the stored snapshot is unreadable; ${RECOVER}`);
  throw new Unavailable("the store could not be read");
}

// --- the routes -------------------------------------------------------------------------------

async function put(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  // The exporter's publish route: only its service token, by common_name (routeAllows).
  const client = publisherClient(who);
  if (client === null || !sameSecret(client, env.PUBLISHER_CLIENT_ID.trim()))
    return json(403, { error: "only the exporter's service token may upload" });
  if (!routeAllows("PUT /snapshot", request, who, env, deps.now())) return json(403, { error: "the publisher header is missing or wrong" });

  const length = Number(request.headers.get("content-length") || "0");
  if (length > MAX_BYTES) return json(413, { error: "too large" });
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) return json(413, { error: "too large" });
  let body: Snapshot;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return json(400, { error: "not JSON" });
  }
  const keys = await keyList(env.SNAPSHOT_PUBLIC_KEYS || "");
  if (!keys) return json(500, { error: "the Worker's SNAPSHOT_PUBLIC_KEYS is malformed (each entry <key id>:<base64>[:retired], ids matching their keys)" });
  const active = keys.filter((k) => !k.retired).map((k) => k.id);
  if (!active.length) return json(500, { error: "the Worker has no active public key configured" });
  const verdict = await verifyVerdict(body, keys);
  // One message for a retired key and a bad signature: the answer doesn't say which keys still count.
  if (verdict !== "ok") return json(403, { error: SIGNATURE_REFUSED });
  const madeAt = Date.parse(body.made_at);
  const now = deps.now();
  if (madeAt > now + MAX_AHEAD_MS)
    return json(400, { error: "made_at is more than 5 minutes ahead of the Worker's clock; check the exporter's clock" });
  if (madeAt < now - MAX_AGE_MS) return json(400, { error: "made_at is more than 24 hours old; export again" });
  // Store only the signed fields and the signature, as received (wellFormed allowed no other field).
  const snapshot: Record<string, unknown> = { ...body };
  const id = await snapshotId(snapshot);
  const candidate: Stored = {
    id,
    made_at: body.made_at,
    received_at: new Date(now).toISOString(),
    key_id: body.key_id,
    revision: body.revision,
    snapshot,
  };
  const r = (await askStore(
    env,
    new Request("https://store/latest", { method: "PUT", body: JSON.stringify({ candidate, active_keys: active }) }),
  )) as WriteResult | null;
  // Every answer names the identity the store holds, so a lost response can be reconciled.
  if (r?.result === "stored") return json(200, { stored: body.made_at, id, received_at: r.received_at, ...(r.replaced_retired ? { replaced_retired: true } : {}) });
  if (r?.result === "same") return json(200, { stored: r.made_at, id: r.id, received_at: r.received_at, already: true });
  if (r?.result === "older" || r?.result === "conflict") return json(409, { error: r.why, id: r.id, made_at: r.made_at });
  if (r?.result === "refused") return json(403, { error: SIGNATURE_REFUSED });
  if (r?.result === "unreadable") throw new Unavailable(`the stored snapshot is unreadable; ${RECOVER}`);
  throw new Unavailable("the store could not be written");
}

// The identity rules (round 2 of the surface deploy, fix 7; review round 1 of pull request 101, item 2),
// every one from the verified assertion (accessClaims: the team's signature, aud equal to this
// application's, iss, exp), never from a request header such as Cf-Access-Authenticated-User-Email:
// - a data route takes only the owner: the assertion's email equals the owner's address, and an
//   assertion with no email (a service token's, whatever its common_name) is refused;
// - except the exporter's publish route, PUT /snapshot, which takes only the exporter's service token by
//   its common_name (no email), with the publisher header; its read-back, GET /snapshot/digest, takes
//   the owner or the exporter the same way;
// - the reset, and the site's POST /answers and POST /devices, also need the exact Origin and the custom
//   header (ownerWriteRefusal), and no Access-Control-Allow-* header is ever sent (OPTIONS answers 405), so
//   no other site's page can make or read one;
// - the Pi's GET /answers and POST /answers/ack take the exporter's service token and publisher header,
//   as PUT does.
export const isServiceToken = (who: Identity) => typeof who.common_name === "string" && who.common_name !== "";
export const isOwner = (who: Identity, env: Pick<Env, "OWNER_EMAIL">) =>
  !isServiceToken(who) && typeof who.email === "string" && who.email.trim() !== "" && who.email.trim().toLowerCase() === env.OWNER_EMAIL.trim().toLowerCase();

// The exporter: its service token's client id in the verified assertion's common_name (publisherClient,
// never a request header or sub) and the right publisher header, the same two checks a PUT needs.
// The header is compared with each accepted secret (publisherSecrets), every one in constant time.
const isPublisher = (request: Request, who: Identity, env: Env, nowMs: number) => {
  const client = publisherClient(who);
  if (client === null || !sameSecret(client, env.PUBLISHER_CLIENT_ID.trim())) return false;
  const sent = request.headers.get(PUBLISHER_HEADER) ?? "";
  let ok = false;
  for (const secret of publisherSecrets(env, nowMs)) ok = sameSecret(sent, secret) || ok;
  return ok;
};

// Who each data route takes, in one table.
// The answer queue: the site's two posts take only the owner (like the reset, with its Origin and header);
// the Pi's read and ack take only the exporter's service token with the publisher header (like PUT).
export type DataRoute =
  | "GET /snapshot"
  | "DELETE /snapshot"
  | "PUT /snapshot"
  | "GET /snapshot/digest"
  | "POST /answers"
  | "POST /devices"
  | "GET /outages"
  | "GET /alerts"
  | "POST /alerts"
  | "PUT /calendar/moments"
  | "POST /alerts/shown"
  | "GET /alerts/shown"
  | "GET /answers"
  | "POST /answers/ack"
  | { method: "GET" | "PUT"; road: Names };
export function routeAllows(route: DataRoute, request: Request, who: Identity, env: Env, nowMs: number): boolean {
  // A sealed page, and only one in ROADS: the link uploads it, the owner reads it.
  if (typeof route === "object") return ROADS[route.road.path] === route.road && (route.method === "PUT" ? isPublisher(request, who, env, nowMs) : isOwner(who, env));
  if (route === "PUT /snapshot" || route === "PUT /calendar/moments" || route === "GET /alerts/shown" || route === "GET /answers" || route === "POST /answers/ack") return isPublisher(request, who, env, nowMs);
  // The digest: the owner on the app hostname, the exporter on the ingest hostname.
  if (route === "GET /snapshot/digest")
    return hostRole(new URL(request.url), env) === "ingest" ? isPublisher(request, who, env, nowMs) : isOwner(who, env);
  // The owner's, each by name: a route nobody listed is nobody's.
  return ["GET /snapshot", "DELETE /snapshot", "POST /answers", "POST /devices", "GET /outages", "GET /alerts", "POST /alerts", "POST /alerts/shown"].includes(route) && isOwner(who, env);
}

async function get(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /snapshot", request, who, env, deps.now())) return json(403, { error: "not the owner" });
  const reads = Math.max(7, Math.trunc(Number(request.headers.get(READS_HEADER))) || 0);
  const current = await readStored(env, reads);
  if (!current) return json(404, { error: "no snapshot yet" });
  // Every build answers a 401 with "Sign in again", which reloads the page; Retry would not help it.
  if (Number(versionOf(current)) > reads) return json(401, { error: "this page can't read the stored snapshot: reload it" });
  // The Worker's status for the app (pull request 109's follow-up, item 2): the held snapshot's time and
  // when the Worker received it, in headers beside the signed body (which may carry no other field), so
  // the app can tell its age and say when it is stale from the Worker's answer alone, whatever became of
  // the exporter.
  const res = json(200, current.snapshot);
  res.headers.set(SNAPSHOT_AT_HEADER, current.made_at);
  res.headers.set(RECEIVED_AT_HEADER, current.received_at);
  return res;
}
// The two status headers on GET /snapshot (the app reads them; surface/app/src/snapshot.ts).
export const SNAPSHOT_AT_HEADER = "x-surface-snapshot-at";
export const RECEIVED_AT_HEADER = "x-surface-received-at";

// The fields GET /snapshot/digest returns, and only these: what the exporter's read-back needs to
// tell whether the stored snapshot is the one it sent, and nothing of its text.
export const DIGEST_FIELDS = ["digest", "seq", "commit", "key_id"] as const;

// GET /snapshot/digest: the stored snapshot's SHA-256 (its identity), its revision's seq and commit
// (null without one) and its key id. For the exporter (the PUT's two checks) and the owner.
async function getDigest(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /snapshot/digest", request, who, env, deps.now())) return json(403, { error: "not the owner or the exporter" });
  const current = await readStored(env);
  if (!current) return json(404, { error: "no snapshot yet" });
  return json(200, {
    digest: current.id,
    seq: current.revision ? current.revision.seq : null,
    commit: current.revision ? current.revision.commit : null,
    key_id: current.key_id,
  });
}

export const DIGEST_PATH = "/snapshot/digest";
// The owner's reset: DELETE /snapshot with this header naming the held snapshot's identity, and an
// Origin header that is exactly the app's own origin, APP_ORIGIN (a write route: a custom header plus an exact
// Origin check, beside Access; surface/README.md, Piece two's writes).
export const RESET_HEADER = "x-surface-reset";

// The owner's write routes (the reset, and the site's answers and enrollments) share one guard: Access's
// assertion naming the owner's email (the exporter's credentials are refused), then an Origin header that
// is exactly APP_ORIGIN. Each route then checks its own value of RESET_HEADER, the one custom header the
// owner's writes carry (a cross-site page can't send it without a preflight, and OPTIONS is 405). Null
// when the request may go on.
async function ownerWriteRefusal(route: DataRoute, request: Request, env: Env, deps: Deps): Promise<Response | null> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows(route, request, who, env, deps.now())) return json(403, { error: "not the owner" });
  const appOrigin = (env.APP_ORIGIN ?? "").trim();
  if (!/^https:\/\/[a-z0-9.-]+$/.test(appOrigin)) return json(503, { error: "the Worker's APP_ORIGIN is not set, so the owner's writes are off" });
  if (request.headers.get("origin") !== appOrigin) return json(403, { error: "the Origin header is missing or not this host" });
  return null;
}

// DELETE /snapshot: the owner only (Access's assertion naming the owner's email; the exporter's
// credentials are refused), the custom header naming the identity to clear, and an exact Origin.
async function reset(request: Request, env: Env, deps: Deps): Promise<Response> {
  const refused = await ownerWriteRefusal("DELETE /snapshot", request, env, deps);
  if (refused) return refused;
  const expected = (request.headers.get(RESET_HEADER) ?? "").trim();
  if (!/^[0-9a-f]{64}$/.test(expected)) return json(400, { error: `the ${RESET_HEADER} header must name the held snapshot's identity` });
  let r: ResetResult | null;
  try {
    const res = await storeOf(env).fetch(new Request("https://store/latest", { method: "DELETE", body: JSON.stringify({ expected }) }));
    r = await res.json();
  } catch {
    throw new Unavailable("the store could not be reached");
  }
  if (r?.result === "reset") return json(200, { reset: true, id: r.id });
  if (r?.result === "empty") return json(404, { error: "no snapshot yet" });
  if (r?.result === "moved") return json(409, { error: "the held snapshot is not the one named", id: r.id });
  if (r?.result === "unreadable") throw new Unavailable(`the stored snapshot is unreadable; name it as ${UNREADABLE_ID} to clear it`);
  throw new Unavailable("the store could not be reset");
}

// --- the answer queue's routes ------------------------------------------------------------------

// The site's two posts (app hostname, the owner): POST /answers takes an answer, strong, batch, message or box
// envelope,
// POST /devices an enrollment, each with RESET_HEADER set to the route's own name (WRITE_HEADER_VALUES),
// Content-Type application/json, and at most BODY_MAX bytes (413 before more is read). The body is
// queued as it parsed; the Worker never judges an answer, it checks the shape only (envelopeProblem).
export const WRITE_HEADER_VALUES: Readonly<Record<QueueRoute, string>> = { answers: "answers", devices: "devices" };
const JSON_TYPE = /^application\/json\s*(;.*)?$/i;
export const QUEUE_FULL = "the answer queue is full: home has not picked up the answers waiting in it; try again once it has";
export const ENROLL_PENDING = "a device is already waiting to be added: confirm or refuse it in Discord first";
export const RATE_LIMITED = "too many at once: wait a minute and try again";
const QUEUE_UNREADABLE = `the answer queue is unreadable; ${RECOVER}`;

// The body's bytes, read no further than max: null when it is longer.
export async function readCapped(request: Request | Response, max: number): Promise<Uint8Array | null> {
  const length = Number(request.headers.get("content-length") || "0");
  if (length > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
export const parseJson = (bytes: Uint8Array): { value: unknown } | null => {
  try {
    return { value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return null;
  }
};

async function askQueue(env: Env, path: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  try {
    const res = await storeOf(env).fetch(new Request(`https://store${path}`, { method: "POST", body: JSON.stringify(body) }));
    return (await res.json()) as Record<string, unknown> | null;
  } catch {
    throw new Unavailable("the store could not be reached");
  }
}

async function postQueue(route: QueueRoute, request: Request, env: Env, deps: Deps): Promise<Response> {
  const refused = await ownerWriteRefusal(route === "answers" ? "POST /answers" : "POST /devices", request, env, deps);
  if (refused) return refused;
  if ((request.headers.get(RESET_HEADER) ?? "").trim() !== WRITE_HEADER_VALUES[route])
    return json(403, { error: `the ${RESET_HEADER} header must be "${WRITE_HEADER_VALUES[route]}" on this route` });
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) return json(415, { error: "the body must be JSON (Content-Type application/json)" });
  const bytes = await readCapped(request, BODY_MAX);
  if (!bytes) return json(413, { error: "too large" });
  const parsed = parseJson(bytes);
  if (!parsed) return json(400, { error: "not JSON" });
  const problem = envelopeProblem(parsed.value);
  if (problem) return json(400, { error: problem });
  const body = parsed.value as Envelope;
  if (!ROUTE_KINDS[route].includes(body.kind))
    return json(400, { error: `POST /${route} takes ${route === "answers" ? "an answer, strong, batch, message or box envelope" : "an enroll envelope"}` });
  const r = await askQueue(env, "/answers/append", { route, body, now: deps.now() });
  if (r?.result === "queued") return json(202, { queued: true, seq: r.seq, received: r.received });
  if (r?.result === "limited") {
    const res = json(429, { error: RATE_LIMITED });
    res.headers.set("retry-after", String(RATE_WINDOW_MS / 1000));
    return res;
  }
  if (r?.result === "pending") return json(409, { error: ENROLL_PENDING });
  if (r?.result === "full") return json(507, { error: QUEUE_FULL });
  if (r?.result === "unreadable") throw new Unavailable(QUEUE_UNREADABLE);
  throw new Unavailable("the answer queue could not be written");
}

// GET /answers?after=<seq> (ingest hostname, the exporter's service token with the publisher header): the
// queue entries whose seq is above `after`, oldest first, as QueueEntry[] ({seq, received, body}).
const SEQ = /^(0|[1-9]\d{0,15})$/;
const seqOf = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? v : null;
  if (typeof v !== "string" || !SEQ.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
};
async function getAnswers(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /answers", request, who, env, deps.now())) return json(403, { error: "only the exporter's service token, with the publisher header, may read the answers" });
  const params = new URL(request.url).searchParams;
  const after = seqOf(params.get("after"));
  if (after === null || [...params.keys()].some((k) => k !== "after") || params.getAll("after").length !== 1)
    return json(400, { error: "the query must be exactly after=<seq>, a whole number (0 for everything)" });
  const r = await askQueue(env, "/answers/list", { after, now: deps.now() });
  if (r?.result === "entries" && Array.isArray(r.entries)) return json(200, r.entries, { [READS_HEADER]: READ_VERSIONS.filter((v) => v <= Number(r.reads)).join(",") });
  if (r?.result === "unreadable") throw new Unavailable(QUEUE_UNREADABLE);
  throw new Unavailable("the answer queue could not be read");
}

// POST /answers/ack {through} (ingest hostname, as GET /answers): drops every entry up to and including
// `through`. A `through` past the last seq issued is 400 (it would name entries that don't exist yet).
async function ackAnswers(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("POST /answers/ack", request, who, env, deps.now())) return json(403, { error: "only the exporter's service token, with the publisher header, may ack the answers" });
  const bytes = await readCapped(request, BODY_MAX);
  if (!bytes) return json(413, { error: "too large" });
  const parsed = parseJson(bytes);
  if (!parsed) return json(400, { error: "not JSON" });
  const v = parsed.value as { through?: unknown } | null;
  const exact = !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v.through === "number";
  const through = exact ? seqOf(v!.through) : null;
  if (through === null) return json(400, { error: "the body must be exactly {\"through\": <seq>}" });
  const r = await askQueue(env, "/answers/ack", { through, now: deps.now() });
  if (r?.result === "acked") return json(200, { acked: r.through, left: r.left });
  if (r?.result === "ahead") return json(400, { error: "through is past the last entry queued", last: r.last });
  if (r?.result === "unreadable") throw new Unavailable(QUEUE_UNREADABLE);
  throw new Unavailable("the answer queue could not be written");
}

// A sealed page's parcel (./calendar.ts): his calendar's, his mail list's, his open things', his house's. PUT (ingest hostname, the exporter's service
// token and publisher header): the link's signed upload. GET (app hostname, the owner): the parcel, for the device its
// header names.
const askParcel = async (road: Names, env: Env, body?: Sealed) =>
  askStore(env, new Request(`https://store${road.path}`, body ? { method: "POST", body: JSON.stringify(body) } : {}));
async function putParcel(road: Names, request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows({ method: "PUT", road }, request, who, env, deps.now())) return json(403, { error: "only the exporter's service token, with the publisher header, may upload" });
  const bytes = await readCapped(request, road.parcelMax);
  if (!bytes) return json(413, { error: "too large" });
  const parsed = parseJson(bytes);
  if (!parsed) return json(400, { error: "not JSON" });
  const parcel = await readUpload(road, parsed.value, (await keyList(env.SNAPSHOT_PUBLIC_KEYS || "")) ?? [], deps.now(), SIGNATURE_REFUSED);
  if ("error" in parcel) return json(parcel.status, { error: parcel.error });
  const r = await askParcel(road, env, parcel);
  if (r?.result === "stored") return json(200, { stored: parcel.n });
  // With the held one's number and time, neither a secret, so the link can step past them.
  if (r?.result === "older") return json(409, { error: `not newer than the ${road.name} held`, n: r.n, at: r.at });
  throw new Unavailable(`the ${road.name} could not be written`);
}
async function getParcel(road: Names, request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows({ method: "GET", road }, request, who, env, deps.now())) return json(403, { error: "not the owner" });
  const device = request.headers.get(DEVICE_HEADER);
  if (!isDeviceId(device)) return json(400, { error: `the ${DEVICE_HEADER} header must name this device` });
  const r = await askParcel(road, env);
  if (r?.result !== "held") throw new Unavailable(`the ${road.name} could not be read`);
  const parcel = r.parcel as Sealed | null;
  if (!parcel) return json(404, { error: `no ${road.name} yet` });
  return Object.hasOwn(parcel.keys, device) ? json(200, parcel) : json(410, { error: NOT_A_DEVICE });
}

// /alerts (app hostname, the owner; ./alerts.ts). GET: the public key a device turns alerts on with, null while they
// aren't set up, the questions the last alert was about, how many devices alerts are on for (never which), or with none how many were for the key before (had), how the last
// send failed ({status, at}, null once one goes through), and by name the devices whose alerts stopped, with when. `unsent`, only
// while there is any: how many reminders no push service took since one last did, and when the last was. POST {url, on?, name?}, with the same guard as
// the other writes: turns the device with that push address on or off, or with no `on` only says whether it is on; what
// failed is then that device's own. POST {opened: true}: he opened what the last alert was about, or {opened: [ids]}:
// he saw these on the site, so they aren't told again in the morning; it answers as GET does.
export const DEVICES_FULL = "too many devices have alerts on: turn one off first";
async function alerts(request: Request, env: Env, deps: Deps): Promise<Response> {
  const sent = await ownerAsk("alerts", request, env, deps);
  if (sent instanceof Response) return sent;
  const v = sent.body as { url?: unknown; on?: unknown; name?: unknown; opened?: unknown } | null | undefined;
  const url = pushAddress(v?.url), seen = v?.opened;
  let ask: { url?: string; on?: boolean; name?: string; opened?: true | string[] } = {};
  if (seen === true || (Array.isArray(seen) && seen.every((id) => /^\d{15,22}$/.test(String(id))))) ask = { opened: seen === true || seen.map(String) };
  else if (v !== null) {
    if (!url || !(v?.on === undefined || typeof v.on === "boolean")) return json(400, { error: "the body must be a push address, and on or off" });
    ask = { url, on: v?.on, name: deviceName(v?.name) };
  }
  const key = (await pushKey(env.PUSH_KEY))?.pub ?? null;
  if (ask.on && !key) return json(503, { error: "alerts aren't set up" });
  const r = await askQueue(env, "/alerts", ask);
  if (r?.on === "full") return json(507, { error: DEVICES_FULL });
  return json(200, { v: 1, key, on: r?.on === true, last: r?.last, asked: r?.asked, devices: r?.devices, had: r?.had, failed: r?.failed, stopped: r?.stopped, unsent: r?.unsent });
}

// The owner's GET (body null) or his small guarded POST (its JSON, undefined when it isn't any) on a route.
async function ownerAsk(name: "alerts" | "alerts/shown", request: Request, env: Env, deps: Deps): Promise<{ body: unknown } | Response> {
  if (request.method !== "POST") {
    const who = await accessClaims(request, env, deps);
    if (typeof who === "string") return json(403, { error: who });
    return routeAllows(`GET /${name}`, request, who, env, deps.now()) ? { body: null } : json(403, { error: "not the owner" });
  }
  const refused = await ownerWriteRefusal(`POST /${name}`, request, env, deps);
  if (refused) return refused;
  if ((request.headers.get(RESET_HEADER) ?? "").trim() !== name) return json(403, { error: `the ${RESET_HEADER} header must be "${name}" on this route` });
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) return json(415, { error: "the body must be JSON (Content-Type application/json)" });
  const bytes = await readCapped(request, 2048);
  return { body: (bytes && parseJson(bytes)?.value) ?? undefined };
}

// Reminders (./remind.ts). PUT /calendar/moments (ingest hostname, the exporter's service token and publisher header):
// the link's signed list of minutes, answered with the contract's Answer. POST /alerts/shown (app hostname, the owner,
// guarded as his other writes): a device's word that it showed some. GET /alerts/shown (ingest hostname, the link): what
// no device has confirmed, and how many ended so.
async function putMoments(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("PUT /calendar/moments", request, who, env, deps.now())) return json(403, { error: "only the exporter's service token, with the publisher header, may upload" });
  const bytes = await readCapped(request, MOMENTS_BYTES_MAX);
  if (!bytes) return json(413, { error: "too large" });
  const parsed = parseJson(bytes);
  if (!parsed) return json(400, { error: "not JSON" });
  const sent = await readMoments(parsed.value, (await keyList(env.SNAPSHOT_PUBLIC_KEYS || "")) ?? [], SIGNATURE_REFUSED);
  if ("error" in sent) return json(sent.status, { error: sent.error });
  const r = await askStore(env, new Request("https://store/remind", { method: "POST", body: JSON.stringify(sent) }));
  if (typeof r?.status !== "number") throw new Unavailable("the list could not be taken");
  return json(r.status, r.answer);
}
async function shown(request: Request, env: Env, deps: Deps): Promise<Response> {
  if (request.method === "POST") {
    const sent = await ownerAsk("alerts/shown", request, env, deps);
    if (sent instanceof Response) return sent;
    const v = sent.body as { url?: unknown } | null | undefined;
    const r = await askStore(env, new Request("https://store/remind/shown", { method: "POST", body: JSON.stringify({ ...v, url: pushAddress(v?.url) ?? "" }) }));
    if (r?.result === "refused") return json(400, { error: r.error });
    if (r?.result === "early") return json(409, { error: "one of these hasn't gone yet: say it again later" });
    if (r?.result !== "noted") throw new Unavailable("the word could not be written");
    return json(200, { v: 1 });
  }
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /alerts/shown", request, who, env, deps.now())) return json(403, { error: "only the exporter's service token, with the publisher header, may read" });
  const r = await askStore(env, new Request("https://store/remind/shown"));
  if (r?.result !== "open") throw new Unavailable("what is open could not be read");
  return json(200, { v: 1, now: r.now, open: r.open, ended: r.ended });
}

// GET /outages (app hostname, the owner): the outage count (./outages.ts). Off with no start time or no key.
// An answer is kept in memory 5 minutes, an unknown one 1, so the app's looks don't each ask the service.
export const OUTAGES_API = "https://healthchecks.io/api/v3/checks/";
export const OUTAGES_KEEP_MS = 5 * 60_000;
export const OUTAGES_KEEP_UNKNOWN_MS = 60_000;
const OUTAGES_READ_MS = 5_000;
async function readService(url: string, key: string, deps: Deps): Promise<unknown> {
  let bytes: Uint8Array | null;
  try {
    const res = await deps.fetch(url, { headers: { "x-api-key": key }, redirect: "manual", signal: AbortSignal.timeout(OUTAGES_READ_MS) });
    if (res.status !== 200) return refuse("read");
    bytes = await readCapped(res, MAX_BYTES);
  } catch {
    return refuse("read");
  }
  return ((bytes && parseJson(bytes)) ?? refuse("shape")).value;
}
function outageReader(deps: Deps): (env: Env) => Promise<Outages> {
  const rules = deps.outageRules ?? RULES;
  let kept: { answer: Outages; until: number } | null = null;
  return async (env) => {
    const key = (env.OUTAGES_READ_KEY ?? "").trim();
    if (!rules.from.trim() || !key) return { v: 1, state: "off" };
    if (kept && deps.now() < kept.until) return kept.answer;
    let answer: Outages;
    try {
      const from = startOf(rules, deps.now());
      const list = await readService(OUTAGES_API, key, deps);
      const checks = [pickCheck(rules.app, list), pickCheck(rules.parts, list)];
      const changes = await Promise.all(checks.map((c) => readService(`${OUTAGES_API}${c.key}/flips/`, key, deps)));
      answer = countOutages(from, checks.map((c, i) => [c, changes[i]]), deps.now());
    } catch (e) {
      (deps.log ?? console.error)(`outages: not counted: ${e instanceof Refused ? e.why : "fault"}`);
      answer = { v: 1, state: "unknown" };
    }
    kept = { answer, until: deps.now() + (answer.state === "unknown" ? OUTAGES_KEEP_UNKNOWN_MS : OUTAGES_KEEP_MS) };
    return answer;
  };
}

// The one Cache-Control wrapper: whatever the handler answers (any status, 304 and 401 included, any
// method, HEAD included) or throws, the response leaves with Cache-Control: private, no-store, any
// other value it carried replaced. A handler that throws answers 503.
export function noStore<E>(handler: (request: Request, env: E) => Promise<Response>): (request: Request, env: E) => Promise<Response> {
  return async (request, env) => {
    let res: Response;
    try {
      res = await handler(request, env);
    } catch {
      res = json(503, { error: "unavailable" });
    }
    const headers = new Headers(res.headers);
    headers.set("cache-control", CACHE_CONTROL);
    // A null-body status (204, 304) keeps a null body.
    const body = request.method === "HEAD" || [101, 204, 205, 304].includes(res.status) ? null : res.body;
    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  };
}

export function createWorker(deps: Deps) {
  const inner = innerWorker(deps);
  return { fetch: noStore<Env>((request, env) => inner.fetch(request, env)) };
}

function innerWorker(deps: Deps) {
  const outages = outageReader(deps);
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      // Default deny on hostnames (round 1 of pull request 109, item 1): only the two configured hostnames
      // (APP_ORIGIN's and INGEST_HOSTNAME) are served. Any other Host, a workers.dev host, a preview or
      // alias host, or any host at all while those settings are blank, is a plain 404 before anything else
      // is looked at, whatever the method or path.
      const role = hostRole(url, env);
      if (!role) {
        (deps.log ?? console.error)(hostAlarm(url, env)!);
        return NOT_SERVED();
      }
      // Each hostname's own table of method and path pairs (round 2 of pull request 109, item 2): exactly
      // /snapshot and /snapshot/digest, with that hostname's methods. Every other path, an encoded one, one
      // with a suffix or a trailing slash included, is this Worker's own 404, and a method outside the table
      // 405, with nothing fetched from the origin (the Worker never forwards a request).
      const outside = routeRefusal(role, request.method, url.pathname);
      if (outside) return outside;
      const digest = url.pathname === DIGEST_PATH;
      const missing = missingSettings(env);
      if (missing.length)
        return json(503, { error: `the Worker's Access settings are not configured: ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} blank` });
      const unhealthy = await keysProblem(env);
      if (unhealthy) return json(503, { error: unhealthy });
      try {
        if (digest) return await getDigest(request, env, deps);
        // The answer queue: the site's posts on the app hostname, the Pi's read and ack on the ingest one
        // (each pair is in its own hostname's table only, so the role and method name the route).
        if (url.pathname === "/answers" && role === "app") return await postQueue("answers", request, env, deps);
        if (url.pathname === "/devices") return await postQueue("devices", request, env, deps);
        if (url.pathname === "/answers") return await getAnswers(request, env, deps);
        if (url.pathname === "/answers/ack") return await ackAnswers(request, env, deps);
        if (Object.hasOwn(ROADS, url.pathname)) return await (role === "app" ? getParcel : putParcel)(ROADS[url.pathname], request, env, deps);
        if (url.pathname === "/alerts") return await alerts(request, env, deps);
        if (url.pathname === MOMENTS_PATH) return await putMoments(request, env, deps);
        if (url.pathname === SHOWN_PATH) return await shown(request, env, deps);
        if (url.pathname === "/outages") {
          const who = await accessClaims(request, env, deps);
          if (typeof who === "string") return json(403, { error: who });
          if (!routeAllows("GET /outages", request, who, env, deps.now())) return json(403, { error: "not the owner" });
          return json(200, await outages(env));
        }
        if (request.method === "DELETE") return await reset(request, env, deps);
        return request.method === "PUT" ? await put(request, env, deps) : await get(request, env, deps);
      } catch (e) {
        if (e instanceof Unavailable) return json(503, { error: e.message });
        return json(503, { error: "unavailable" });
      }
    },
  };
}

