// Reads the snapshot, checks its signature, and keeps only the fields the screen knows.
import * as ed from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { APP_ID, fromBase64, hex, parseKeyEntries, PURPOSE_SNAPSHOT, READ_VERSIONS, signedBytesOf, wellFormed } from "../../shared/canonical";

ed.hashes.sha512 = sha512;

export const WHO = ["you", "the assistant", "a build job", "a laptop session", "at his PC", "someone"] as const;
export const STATES = ["running", "waiting on you", "at his PC", "moving"] as const;
// Where a thread sits on the roadmap (surface/README.md, The roadmap). A version 2 snapshot has no
// phase: every thread in it is in motion, as it was drawn before.
export const PHASES = ["in motion", "next", "later"] as const;
export type Phase = (typeof PHASES)[number];
// A who or state the app doesn't know shows as a plain "other" label, never dropped.
export type Who = (typeof WHO)[number] | "other";
export type State = (typeof STATES)[number] | "other";

export interface Thread {
  id: string;
  title: string;
  area: string;
  who: Who;
  step: string;
  waits_for: string | null;
  outcome: string;
  last_moved: string;
  state: State;
  phase: Phase;
}

export interface Snapshot {
  made_at: string;
  // In motion, newest move first.
  threads: Thread[];
  // Next and Later, each in the record's open-table order.
  next: Thread[];
  later: Thread[];
  // Rows not shown: the exporter's signed counts (left out, skipped) and threads dropped here.
  hidden: number;
}

// signin: the read was redirected or refused as unauthenticated (an expired Access session).
// notallowed: the Worker itself refused it (a 403 with its JSON message). offline: no HTTP answer
// at all (no network, DNS, a timeout). unsupported: a version, app or purpose this app doesn't know,
// refused before its signature is even read (its signed fields may not be these).
export type Reason = "unreadable" | "unverified" | "unsupported" | "signin" | "notallowed" | "offline";
// snapshotAt: the held snapshot's time from the Worker's own status header (pull request 109's
// follow-up, item 2), when the Worker answered with one; so the app can say a snapshot is stale even when
// it can't show it. The screen's age otherwise comes from the signed made_at.
export type Loaded = { ok: true; snapshot: Snapshot; snapshotAt?: string } | { ok: false; reason: Reason; snapshotAt?: string };
// The Worker's status header naming the held snapshot's time (surface/worker/src/worker.ts).
export const SNAPSHOT_AT_HEADER = "x-surface-snapshot-at";

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

// The versions (3, and 2 from before the Roadmap), app and purpose this app knows.
export function supported(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const s = raw as Record<string, unknown>;
  return READ_VERSIONS.includes(s.version as number) && s.app === APP_ID && s.purpose === PURPOSE_SNAPSHOT;
}

// The public keys (EXPO_PUBLIC_SURFACE_PUBLIC_KEY): a key list, comma-separated `<key id>:<raw base64>`
// entries with `:retired` after a key that may no longer sign. The snapshot verifies under the entry
// its signed key_id names, whose id must be its key's own; a retired key's snapshot is refused, and
// so is every snapshot when the list has a mistake in it. A snapshot with any field outside the
// signed ones, or a version other than 2 or 3, is refused before its signature is read.
export function verify(raw: unknown, publicKeys: string): boolean {
  try {
    if (!supported(raw) || !wellFormed(raw)) return false;
    const entries = parseKeyEntries(publicKeys);
    if (!entries || !entries.every((e) => hex(sha256(e.raw)).slice(0, 16) === e.id)) return false;
    const entry = entries.find((e) => e.id === raw.key_id);
    if (!entry || entry.retired) return false;
    return ed.verify(fromBase64(raw.sig), signedBytesOf(raw), entry.raw);
  } catch {
    return false;
  }
}

const str = (v: unknown): v is string => typeof v === "string";
const isTime = (v: unknown): v is string => str(v) && !Number.isNaN(Date.parse(v));

// Only the known fields, each checked; a thread that doesn't fit is left out and counted. A thread
// with no phase (version 2), or one this app doesn't know, is in motion: shown, never dropped; so is
// one whose area is not a string (its area is then blank: No area).
export function sanitize(raw: { made_at: string; threads: unknown[]; excluded_rows?: number; skipped_rows?: number }): Snapshot {
  const threads: Thread[] = [];
  let dropped = 0;
  for (const t of raw.threads) {
    const r = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
    if (
      !str(r.id) || !str(r.title) || !str(r.step) || !str(r.outcome) ||
      !isTime(r.last_moved) || (r.waits_for !== null && !str(r.waits_for))
    ) {
      dropped++;
      continue;
    }
    threads.push({
      id: r.id,
      title: r.title,
      // An area that is missing or not a string is kept as blank: the item shows, under No area
      // (src/areas.ts), never dropped.
      area: str(r.area) ? r.area : "",
      who: (WHO as readonly unknown[]).includes(r.who) ? (r.who as Who) : "other",
      step: r.step,
      waits_for: (r.waits_for as string | null) || null,
      outcome: r.outcome,
      last_moved: r.last_moved,
      state: (STATES as readonly unknown[]).includes(r.state) ? (r.state as State) : "other",
      phase: (PHASES as readonly unknown[]).includes(r.phase) ? (r.phase as Phase) : "in motion",
    });
  }
  const hidden = (isCount(raw.excluded_rows) ? raw.excluded_rows : 0) + (isCount(raw.skipped_rows) ? raw.skipped_rows : 0) + dropped;
  return {
    made_at: raw.made_at,
    threads: sortThreads(threads.filter((t) => t.phase === "in motion")),
    next: threads.filter((t) => t.phase === "next"),
    later: threads.filter((t) => t.phase === "later"),
    hidden,
  };
}

// How many Next items Home shows; the rest are on the Roadmap.
export const NEXT_ON_HOME = 3;

// Later, grouped by area: each area in the order its first item appears in the record, "other" last;
// within an area, the record's order.
export function laterByArea(later: Thread[]): { area: string; threads: Thread[] }[] {
  const groups = new Map<string, Thread[]>();
  for (const t of later) groups.set(t.area, [...(groups.get(t.area) ?? []), t]);
  const out = [...groups].map(([area, threads]) => ({ area, threads }));
  return [...out.filter((g) => g.area !== "other"), ...out.filter((g) => g.area === "other")];
}

// Newest move first; ties keep the record's order.
export function sortThreads(threads: Thread[]): Thread[] {
  return threads
    .map((t, i) => ({ t, i, at: Date.parse(t.last_moved) }))
    .sort((a, b) => b.at - a.at || a.i - b.i)
    .map((x) => x.t);
}

export function check(raw: unknown, publicKeyB64: string): Loaded {
  if (!supported(raw)) return { ok: false, reason: "unsupported" };
  if (!verify(raw, publicKeyB64)) return { ok: false, reason: "unverified" };
  const s = raw as { made_at: string; threads: unknown[] };
  if (!isTime(s.made_at)) return { ok: false, reason: "unverified" };
  return { ok: true, snapshot: sanitize(s) };
}

type FetchLike = (
  u: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; type?: string; redirected?: boolean; headers?: { get(name: string): string | null }; json(): Promise<unknown> }>;

// The snapshot is read from the app's own origin. A redirect (Access sending an expired session
// to sign in) is never followed. Only an opaque redirect, a 3xx, a 401 or a redirect flag means
// the owner should sign in again; a 403 carrying the Worker's own JSON message is "not allowed"; a
// fetch that throws without any HTTP answer is "offline". Anything else that fails is unreadable.
export async function loadSnapshot(url: string, publicKeyB64: string, fetchImpl: FetchLike = (u, init) => fetch(u, init)): Promise<Loaded> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { cache: "no-store", credentials: "same-origin", redirect: "manual" });
  } catch {
    return { ok: false, reason: "offline" };
  }
  if (res.type === "opaqueredirect" || res.redirected || res.status === 401 || (res.status >= 300 && res.status < 400))
    return { ok: false, reason: "signin" };
  if (res.status === 403) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {}
    const fromWorker = !!body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string";
    return { ok: false, reason: fromWorker ? "notallowed" : "unreadable" };
  }
  if (!res.ok) return { ok: false, reason: "unreadable" };
  const at = res.headers?.get(SNAPSHOT_AT_HEADER) ?? null;
  const status = isTime(at) ? { snapshotAt: at } : {};
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    return { ok: false, reason: "unreadable", ...status };
  }
  return { ...check(raw, publicKeyB64), ...status };
}
