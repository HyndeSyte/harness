// Reads the snapshot (version 4, surface/shared/v4.ts; 5, 6 and 7 add to it), checks its signature, and keeps only the fields
// the screens know. The signed bytes are the canonical form (surface/shared/canonical.ts) of exactly
// the version 4 signed fields; the signature is Ed25519 under the key list's entry the signed key_id
// names, never a retired one.
import * as ed from "@noble/ed25519";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import {
  answersProblem,
  APP_ID,
  canonical,
  devicesProblem,
  fromBase64,
  hex,
  isCount,
  isIsoTime,
  isPlainObject,
  isRevision,
  laterProblem,
  offerProblem,
  overdueProblem,
  parseKeyEntries,
  pendingProblem,
  PURPOSE_SNAPSHOT,
  signedFieldsOf,
  v5Fields,
  waitingMoreOf,
  waitingProblem,
} from "../../shared/canonical";
import {
  AREAS,
  ITEM_FIELDS,
  MOVES,
  SIGNED_FIELDS_V4,
  SNAPSHOT_VERSION_4,
  THEME_FIELDS,
  THEMES,
  type Area,
  type Item,
  type Move,
  type SignedV4,
  type ThemeCount,
} from "../../shared/v4";
import { instant } from "../../shared/instant";
import { dmLinkOf, isDiscordLink, SNAPSHOT_VERSION_5, WAITING_MAX, type Waiting } from "../../shared/v5";
import { ANSWER_STATES, isDeviceId, isEnrollCode, isNonce, SNAPSHOT_VERSION_6, type AnswerResult, type DeviceRow, type Offer, type Pending as Enrolling } from "../../shared/v6";
import { talkProblem, type Talk } from "../../shared/talk";
import { SIGNED_FIELDS_V7, SNAPSHOT_VERSION_7 } from "../../shared/v7";
import { SNAPSHOT_VERSION_8, type Later, type LaterRow, type Overdue } from "../../shared/v8";

ed.hashes.sha512 = sha512;

export type { AnswerResult, Area, DeviceRow, Enrolling, Item, LaterRow, Move, Offer, Talk, ThemeCount, Waiting };

// A waiting row as the app keeps it: version 6 may add an offer, the buttons he can press from the site.
// A row without one (version 5, or a version 6 row the Pi gave none) stays a link to Discord.
// about: the part of its own item, when it names one; "else" for one that isn't on the board.
export type Row = Waiting & { offer?: Offer; about?: Item["area"] };

// What the screens draw: the items in the order they are shown, every theme's counts, and the counts of
// rows not shown.
export interface Board {
  madeAt: string;
  items: Item[];
  themes: ThemeCount[];
  // Open rows with no line written for him yet: "N more being written up".
  unwritten: number;
  // Rows left out on purpose or skipped by the exporter, and items dropped here as malformed.
  hidden: number;
  // A question and a one-tap reply for a Needs you card, by item id. Version 4 carries none, so only the
  // dev fixture fills it today; a card without one asks with its title.
  asks?: Record<string, Ask>;
  // Version 5 (Cain 0.27.0): what waits on his tap in Discord now, newest first, each with a link to its
  // message. Version 4 carries none.
  waiting?: Row[];
  // Version 6 (Cain 0.28.0): the answers from the site the Pi has settled, newest first, and the devices
  // that may answer. The site shows an answer's result only from here. Versions 4 and 5 carry neither.
  answers?: AnswerResult[];
  devices?: DeviceRow[];
  // Version 6, review round 2: the snapshot's `pending`, the one device the Pi holds waiting for his Add it tap
  // in Discord (its id and the code its card shows), or null for none. Signed by the exporter, so set-up shows
  // its code only when this is its own device. Versions 4 and 5 carry none (absent).
  enrolling?: Enrolling | null;
  // Round 1 of review: how many more wait past the rows sent (waiting_more), and a link to his DM in Discord
  // where they are, from the rows' own links (null without one).
  waitingMore?: number;
  dmLink?: string | null;
  // Version 7 (Cain 0.29.0): the sealed conversation he has with Cain from the site (shared/talk.ts): the Pi's
  // inbox key his messages are sealed to, and the last entries, each opened only with this device's box key.
  // Versions 4 to 6 carry none (absent): the Talk sheet then copies and opens Discord as before.
  talk?: Talk;
  // Version 8 (shared/v8.ts): overdue promises, and ideas put off. Absent before it; null is can't tell, never none.
  overdue?: Overdue | null;
  later?: Later | null;
}

export interface Ask {
  question: string;
  // The primary button's words, and what it puts in the message to Cain.
  reply: string;
  replyText: string;
}

// signin: the read was redirected or refused as unauthenticated (an expired Access session).
// notallowed: the Worker itself refused it (a 403 with its JSON message). offline: no HTTP answer at all
// (no network, DNS). slow: no whole answer in time (LOAD_LIMIT). unsupported: a version, app or purpose this app
// doesn't know, refused before its signature is even read. unverified: the signature or the shape is wrong.
export type Reason = "unreadable" | "unverified" | "unsupported" | "signin" | "notallowed" | "offline" | "slow";
export type Loaded = { ok: true; board: Board } | { ok: false; reason: Reason };

// The version, app and purpose this app knows.
export function supported(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const s = raw as Record<string, unknown>;
  return [SNAPSHOT_VERSION_4, SNAPSHOT_VERSION_5, SNAPSHOT_VERSION_6, SNAPSHOT_VERSION_7, SNAPSHOT_VERSION_8].includes(s.version as number) &&
    s.app === APP_ID && s.purpose === PURPOSE_SNAPSHOT;
}

const hasExactly = (o: Record<string, unknown>, fields: readonly string[]) => {
  const keys = Object.keys(o);
  return keys.length === fields.length && keys.every((k) => fields.includes(k));
};

// A received version 4 snapshot's shape before its signature: exactly the signed fields and sig, a known
// envelope, a 16-hex key id, an exact ISO made_at, a revision or null, items and themes each with exactly
// their fields, and three counts.
// Version 5 is version 4 plus its waiting rows and live (shared/v5.ts), checked the same way. Version 6
// (shared/v6.ts) is version 5 plus each row's offer, the settled answers, the devices and the pending
// enrollment, each checked by the shared shape checks. Version 7 (shared/v7.ts) is version 6 plus the sealed
// talk, checked by talkProblem; its signed fields are SIGNED_FIELDS_V7.
// Version 8 (shared/v8.ts) adds overdue and later; a malformed one reads as can't tell (toBoard), the rest still loads.
export function wellFormedV4(s: unknown): s is SignedV4 & { sig: string } {
  if (!isPlainObject(s) || !supported(s)) return false;
  // waiting_more may be absent from a version 5 (signed without it), and then reads as 0; present, it must
  // be a count (a signed null is refused: waitingMoreOf).
  const fields = v5Fields(s) ?? SIGNED_FIELDS_V4;
  if (!hasExactly(s, [...fields, "sig"])) return false;
  const v7 = s.version === SNAPSHOT_VERSION_7 || s.version === SNAPSHOT_VERSION_8;
  const v6 = s.version === SNAPSHOT_VERSION_6 || v7;
  if (s.version === SNAPSHOT_VERSION_5 || v6) {
    const more = waitingMoreOf(s);
    if (!isCount(s.live) || more === null || !Array.isArray(s.items)) return false;
    if (more > 0 && !(Array.isArray(s.waiting) && s.waiting.length === WAITING_MAX)) return false;
    if (waitingProblem(s.waiting, s.items.map((i) => (isPlainObject(i) ? String(i.id) : "")), v6 ? SNAPSHOT_VERSION_6 : SNAPSHOT_VERSION_5) !== null) return false;
    if (v6 && (answersProblem(s.answers) !== null || devicesProblem(s.devices) !== null || pendingProblem(s.pending) !== null)) return false;
    if (v7 && talkProblem(s.talk) !== null) return false;
  }
  if (typeof s.sig !== "string" || typeof s.key_id !== "string" || !/^[0-9a-f]{16}$/.test(s.key_id)) return false;
  if (!isIsoTime(s.made_at) || (s.revision !== null && !isRevision(s.revision))) return false;
  if (!Array.isArray(s.items) || !s.items.every((i) => isPlainObject(i) && hasExactly(i, ITEM_FIELDS))) return false;
  if (!Array.isArray(s.themes) || !s.themes.every((t) => isPlainObject(t) && hasExactly(t, THEME_FIELDS))) return false;
  return isCount(s.excluded_rows) && isCount(s.skipped_rows) && isCount(s.unwritten_rows);
}


// What the signature covers: exactly the signed fields of its version as received.
export function signedBytesV4(s: object): Uint8Array {
  const picked: Record<string, unknown> = {};
  const version = Reflect.get(s, "version");
  for (const k of signedFieldsOf(version) ?? SIGNED_FIELDS_V4) picked[k] = Reflect.get(s, k);
  return new TextEncoder().encode(canonical(picked));
}

// The public keys (EXPO_PUBLIC_SURFACE_PUBLIC_KEY): comma-separated `<key id>:<raw base64>` entries, with
// `:retired` after a key that may no longer sign. The snapshot verifies under the entry its signed key_id
// names, whose id must be its key's own; a retired key's snapshot is refused, and so is every snapshot
// when the list has a mistake in it.
export function verify(raw: unknown, publicKeys: string): boolean {
  try {
    if (!wellFormedV4(raw)) return false;
    const entries = parseKeyEntries(publicKeys);
    if (!entries || !entries.every((e) => hex(sha256(e.raw)).slice(0, 16) === e.id)) return false;
    const entry = entries.find((e) => e.id === raw.key_id);
    if (!entry || entry.retired) return false;
    return ed.verify(fromBase64(raw.sig), signedBytesV4(raw), entry.raw);
  } catch {
    return false;
  }
}

const str = (v: unknown): v is string => typeof v === "string";
// A time an age can be said from, by the one reader every age uses (shared/instant.ts: an offset, a real date and
// clock). None of an item's times is needed to draw it, so none ever drops it: a last move that can't be read is can't be
// checked (model.ts, proofOf); an asked day that can't be read still says he asked, beside the item's time on the list; and
// with neither it shows with no age. A waiting row is kept by any posted time Date.parse reads, as it always was, so no
// ask he used to see is hidden; one no age can be said from says none.
const isTime = (v: unknown): v is string => Number.isFinite(instant(v));
const MOVE_ORDER: Record<Move, number> = { you: 0, cain: 1, queued: 2, parked: 3 };

// Only the known fields, each checked; an item that doesn't fit is left out and counted. An area this
// app doesn't know is Everything else and a move it doesn't know is Queued: shown, never dropped.
export function toBoard(raw: {
  made_at: string;
  items: unknown[];
  themes: unknown[];
  excluded_rows?: unknown;
  skipped_rows?: unknown;
  unwritten_rows?: unknown;
  waiting?: unknown;
  waiting_more?: unknown;
  answers?: unknown;
  devices?: unknown;
  pending?: unknown;
  talk?: unknown;
  overdue?: unknown;
  later?: unknown;
}): Board {
  const items: Item[] = [];
  let dropped = 0;
  for (const it of raw.items) {
    const r = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    if (
      !str(r.id) || !str(r.title) || !r.title.trim() || !str(r.status) || !str(r.done) ||
      (r.waits !== null && !str(r.waits))
    ) {
      dropped++;
      continue;
    }
    items.push({
      id: r.id,
      area: (AREAS as readonly unknown[]).includes(r.area) ? (r.area as Area) : "else",
      title: r.title,
      status: r.status,
      waits: (r.waits as string | null) || null,
      done: r.done,
      move: (MOVES as readonly unknown[]).includes(r.move) ? (r.move as Move) : "queued",
      asked: str(r.asked) && r.asked ? r.asked : null,
      since: isTime(r.since) ? r.since : "",
      last_moved: str(r.last_moved) ? r.last_moved : "",
      fresh: r.fresh !== false,
    });
  }
  const themes: ThemeCount[] = THEMES.map((theme) => {
    const t = raw.themes.find((x) => !!x && typeof x === "object" && (x as ThemeCount).theme === theme) as ThemeCount | undefined;
    const count = t && isCount(t.count) ? t.count : 0;
    const paused = t && isCount(t.paused) ? Math.min(t.paused, count) : 0;
    return { theme, count, paused };
  });
  const n = (v: unknown) => (isCount(v) ? v : 0);
  // Only rows that fit, each a text, a link to his Discord DM and a time; an item code no item has is dropped.
  const ids = new Set(items.map((i) => i.id));
  const sent = raw.items.map((i) => String((i as { id?: unknown } | null)?.id));
  const waiting: Row[] = [];
  for (const w of Array.isArray(raw.waiting) ? raw.waiting : []) {
    const r = (w && typeof w === "object" ? w : {}) as Record<string, unknown>;
    if (!str(r.text) || !r.text.trim() || !isDiscordLink(r.link) || !str(r.posted) || Number.isNaN(Date.parse(r.posted))) continue;
    const row: Row = { text: r.text, link: r.link, posted: r.posted, item: str(r.item) && ids.has(r.item) ? r.item : null };
    if (r.item != null) row.about = items.find((i) => i.id === row.item)?.area ?? "else";
    // An offer that doesn't fit is dropped, never the row: it stays a link to Discord.
    if (r.offer != null && offerProblem(r.offer, r.link) === null) row.offer = r.offer as Offer;
    waiting.push(row);
  }
  const answers: AnswerResult[] = [];
  for (const a of Array.isArray(raw.answers) ? raw.answers : []) {
    const r = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
    if (!isNonce(r.nonce) || !(ANSWER_STATES as readonly unknown[]).includes(r.state)) continue;
    answers.push({ nonce: r.nonce, state: r.state as AnswerResult["state"], why: str(r.why) ? r.why : null });
  }
  const devices: DeviceRow[] = [];
  for (const d of Array.isArray(raw.devices) ? raw.devices : []) {
    const r = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
    if (isDeviceId(r.id) && str(r.label)) devices.push({ id: r.id, label: r.label });
  }
  // The pending enrollment: kept only whole (a device id and six digits); anything else reads as none.
  const p = (raw.pending && typeof raw.pending === "object" ? raw.pending : {}) as Record<string, unknown>;
  const enrolling: Enrolling | null = isDeviceId(p.id) && isEnrollCode(p.code) ? { id: p.id, code: p.code } : null;
  return {
    waiting,
    ...(Array.isArray(raw.answers) ? { answers } : {}),
    ...(Array.isArray(raw.devices) ? { devices } : {}),
    ...("pending" in raw ? { enrolling } : {}),
    // The talk only whole (check verified its shape already); anything else reads as none.
    ...(raw.talk !== undefined && talkProblem(raw.talk) === null ? { talk: raw.talk as Talk } : {}),
    // Only whole, else can't tell. A promise on an item not drawn here still counts, with no item.
    ...(raw.overdue !== undefined ? { overdue: overdueProblem(raw.overdue, sent) === null ? overdueOn(raw.overdue as Overdue | null, ids) : null } : {}),
    ...(raw.later !== undefined ? { later: laterProblem(raw.later) === null ? (raw.later as Later | null) : null } : {}),
    waitingMore: isCount(raw.waiting_more) ? raw.waiting_more : 0,
    dmLink: waiting.length ? dmLinkOf(waiting[0].link) : null,
    madeAt: raw.made_at,
    items: sortItems(items),
    themes,
    unwritten: n(raw.unwritten_rows),
    hidden: n(raw.excluded_rows) + n(raw.skipped_rows) + dropped,
  };
}

const overdueOn = (o: Overdue | null, ids: ReadonlySet<string>): Overdue | null =>
  o && { count: o.count, list: o.list.map((e) => ({ item: e.item !== null && ids.has(e.item) ? e.item : null, days: e.days })) };

// The order the app shows items in: Your move, Cain's on it, Queued, Parked; within each, newest move
// first, one whose last move can't be read after those; ties keep the snapshot's order.
export function sortItems(items: Item[]): Item[] {
  const at = (iso: string) => (isTime(iso) ? Date.parse(iso) : -Infinity);
  return items
    .map((t, i) => ({ t, i, at: at(t.last_moved) }))
    .sort((a, b) => MOVE_ORDER[a.t.move] - MOVE_ORDER[b.t.move] || b.at - a.at || a.i - b.i)
    .map((x) => x.t);
}

export function check(raw: unknown, publicKeys: string): Loaded {
  if (!supported(raw)) return { ok: false, reason: "unsupported" };
  if (!verify(raw, publicKeys)) return { ok: false, reason: "unverified" };
  return { ok: true, board: toBoard(raw as SignedV4) };
}

type FetchLike = (
  u: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; type?: string; redirected?: boolean; json(): Promise<unknown> }>;

// The snapshot is read from the app's own origin. A redirect (Access sending an expired session to sign
// in) is never followed. Only an opaque redirect, a 3xx, a 401 or a redirect flag means he should sign in
// again; a 403 carrying the Worker's own JSON message is "not allowed"; a fetch that throws without any
// HTTP answer is "offline". One with no whole answer inside LOAD_LIMIT is "slow": the clock covers the body
// too, since a stalled connection often gives its headers first. Anything else that fails is unreadable.
export const LOAD_LIMIT = 20_000;
type Failed = { ok: false; reason: Reason };
export const loadSnapshot = (url: string, publicKeys: string, fetchImpl?: FetchLike): Promise<Loaded> =>
  loadJson<Loaded>(url, (raw) => check(raw, publicKeys), fetchImpl, { "x-surface-reads": "8" });
// `other`: what an answer that isn't 200 means at this address, where it means more than unreadable.
export async function loadJson<T>(url: string, take: (raw: unknown) => T | Promise<T>, fetchImpl: FetchLike = (u, init) => fetch(u, init), headers?: Record<string, string>, other?: Record<number, T>): Promise<T | Failed> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Failed>((done) => {
    timer = setTimeout(() => {
      done({ ok: false, reason: "slow" });
      stop.abort();
    }, LOAD_LIMIT);
  });
  try {
    return await Promise.race([readJson(url, take, fetchImpl, stop.signal, headers, other), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function readJson<T>(url: string, take: (raw: unknown) => T | Promise<T>, fetchImpl: FetchLike, signal: AbortSignal, headers?: Record<string, string>, other?: Record<number, T>): Promise<T | Failed> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl(url, { cache: "no-store", credentials: "same-origin", redirect: "manual", signal, headers });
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
  if (other?.[res.status]) return other[res.status];
  if (!res.ok) return { ok: false, reason: "unreadable" };
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  return take(raw);
}
