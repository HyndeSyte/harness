// The snapshot's one canonical form, used by the exporter, the Worker and the app alike
// (the app's Metro config watches this folder). Plain TypeScript with no runtime imports:
// UTF-8 comes from the standard TextEncoder, which Bun, Workers, browsers and Hermes all have. Its one
// import is ./v4, the version 4 contract, itself plain constants.

import { AREAS, ITEM_FIELDS, LINE_MAX, MOVES, SIGNED_FIELDS_V4, SNAPSHOT_VERSION_4, THEME_FIELDS, THEMES, TITLE_MAX } from "./v4";
import { isDiscordLink, SIGNED_FIELDS_V5, SNAPSHOT_VERSION_5, WAITING_FIELDS, WAITING_MAX, WAITING_TEXT_MAX } from "./v5";
import {
  ANSWER_RESULT_FIELDS,
  ANSWER_STATES,
  ANSWERS_MAX,
  CHOICE_FIELDS,
  CHOICES_MAX,
  DEVICE_FIELDS,
  DEVICE_LABEL_MAX,
  DEVICES_MAX,
  isDeviceId,
  isEnrollCode,
  isNonce,
  isRev,
  LABEL_MAX,
  OFFER_FIELDS,
  PENDING_FIELDS,
  SIGNED_FIELDS_V6,
  SNAPSHOT_VERSION_6,
  WAITING_FIELDS_V6,
  WHY_MAX,
} from "./v6";
// talk.ts imports this file too; nothing here reads talk.ts until a function runs, so the cycle is safe.
import { talkProblem } from "./talk";
import { SIGNED_FIELDS_V7, SNAPSHOT_VERSION_7 } from "./v7";
import { LATE_FIELDS, LATER_FIELDS, LATER_ROW_FIELDS, OVERDUE_FIELDS, SIGNED_FIELDS_V8, SNAPSHOT_VERSION_8 } from "./v8";

// Sorted keys at every level, no whitespace. JSON.stringify writes strings and numbers.
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const out = JSON.stringify(value);
    if (out === undefined) throw new Error("canonical: value has no JSON form");
    return out;
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
}

// The signed format's version. Bumped on every change to the signed fields or an entry's fields
// (SCHEMA below; a test pins each version to its schema's fingerprint), and the app and the Worker
// refuse any version they don't know. Version 1 is refused. Version 3 (the Roadmap) is threads, each with
// its phase. Version 4 (shared/v4.ts) is the plain lines: items written for the owner in the record's
// state/surface.md, and the assistant's own work counted by theme. The exporter builds only version 4;
// the Worker and the app read 3 and 4, so the live site keeps drawing the version 3 snapshot it holds
// until the first version 4 upload replaces it. Version 2 (threads with no phase) is no longer read:
// nothing holds one.
// Version 5 (shared/v5.ts, Cain 0.27.0) is version 4 plus what waits on his tap in Discord; the exporter
// builds it only when handed those rows (the Cain App's feed), so SNAPSHOT_VERSION stays the version
// built without them. Version 5 has its own schema below (SCHEMA_V5).
export const SNAPSHOT_VERSION = SNAPSHOT_VERSION_4;
// Every version a reader (the Worker, the app) takes: version 3, the one before 4, 5, and 6 (shared/v6.ts,
// Cain 0.28.0: version 5 plus answer offers, settled answers and enrolled devices), and 7 (shared/v7.ts, Cain
// 0.29.0: version 6 plus the sealed talk from the site), and 8 (shared/v8.ts: version 7 plus the overdue promises
// and what is put off).
export const READ_VERSIONS: readonly number[] = [3, SNAPSHOT_VERSION_4, SNAPSHOT_VERSION_5, SNAPSHOT_VERSION_6, SNAPSHOT_VERSION_7, SNAPSHOT_VERSION_8];
// Fixed identifiers inside the signed bytes: which app the bytes are for and what they are for. A
// later command envelope gets its own purpose (and its own key), so a snapshot's signature can never
// be replayed as a command, nor a command's as a snapshot.
export const APP_ID = "harness-surface";
export const PURPOSE_SNAPSHOT = "in-motion-snapshot";

// Version 3's signed fields, in this order of meaning (the canonical form sorts them). The key id is
// signed too, so a signature can't be moved under another listed key's id. `revision` is the record's
// commit when the exporter knows it ({seq, commit, policy}: seq the commit's count of ancestors, commit
// its hash, policy the SHA-256 of every other input that shaped the bytes), else null. Version 4's are
// SIGNED_FIELDS_V4 (shared/v4.ts): the same envelope, with items, themes and unwritten_rows in place of
// threads.
export const SIGNED_FIELDS_V3 = ["version", "app", "purpose", "key_id", "made_at", "revision", "threads", "excluded_rows", "skipped_rows"] as const;
// The signed fields of a version, or null for one no reader takes. The version is itself signed, so the
// same values under another version are other bytes.
export function signedFieldsOf(version: unknown): readonly string[] | null {
  return version === SNAPSHOT_VERSION_8 ? SIGNED_FIELDS_V8 : version === SNAPSHOT_VERSION_7 ? SIGNED_FIELDS_V7 : version === SNAPSHOT_VERSION_6 ? SIGNED_FIELDS_V6 : version === SNAPSHOT_VERSION_5 ? SIGNED_FIELDS_V5 : version === SNAPSHOT_VERSION_4 ? SIGNED_FIELDS_V4 : version === 3 ? SIGNED_FIELDS_V3 : null;
}
// A version 3 thread's fields, every one of them signed. `phase` is one fixed word: "in motion",
// "next" or "later" (surface/README.md, The roadmap).
export const THREAD_FIELDS = ["id", "title", "area", "who", "step", "waits_for", "outcome", "last_moved", "state", "phase"] as const;
// A revision's fields. The policy digest (tenth round, follow-up 6) is the SHA-256 of the exporter's
// code trees, the config file and the private terms file the export read, so one revision with two
// policies is told apart from one revision exported twice (surface/README.md, The signature).
export const REVISION_FIELDS = ["seq", "commit", "policy"] as const;
// What the version the exporter signs stands for: its signed fields, an item's and a theme count's
// fields, and a revision's fields.
export const SCHEMA = { version: SNAPSHOT_VERSION, signed: SIGNED_FIELDS_V4, item: ITEM_FIELDS, theme: THEME_FIELDS, revision: REVISION_FIELDS } as const;
// Version 5's: version 4's with a waiting row's fields.
export const SCHEMA_V5 = { version: SNAPSHOT_VERSION_5, signed: SIGNED_FIELDS_V5, item: ITEM_FIELDS, theme: THEME_FIELDS, revision: REVISION_FIELDS, waiting: WAITING_FIELDS } as const;
// Version 6's: version 5's with a waiting row's offer, a settled answer's and a device's fields.
export const SCHEMA_V6 = {
  version: SNAPSHOT_VERSION_6,
  signed: SIGNED_FIELDS_V6,
  item: ITEM_FIELDS,
  theme: THEME_FIELDS,
  revision: REVISION_FIELDS,
  waiting: WAITING_FIELDS_V6,
  offer: OFFER_FIELDS,
  choice: CHOICE_FIELDS,
  answer: ANSWER_RESULT_FIELDS,
  device: DEVICE_FIELDS,
  pending: PENDING_FIELDS,
} as const;
// Version 8's: version 6's rows (version 7 added only the sealed talk, talk.ts) with a promise's and a put-off
// row's fields.
export const SCHEMA_V8 = { ...SCHEMA_V6, version: SNAPSHOT_VERSION_8, signed: SIGNED_FIELDS_V8, overdue: OVERDUE_FIELDS, late: LATE_FIELDS, later: LATER_FIELDS, put_off: LATER_ROW_FIELDS } as const;

// The version and the two identifiers, checked before a signature is: an unknown version is
// refused whatever it carries, since its signed fields may not be these.
export function knownEnvelope(s: Record<string, unknown>): boolean {
  return READ_VERSIONS.includes(s.version as number) && s.app === APP_ID && s.purpose === PURPOSE_SNAPSHOT;
}

export interface Revision {
  seq: number;
  commit: string;
  policy: string;
}

// A revision as the signed bytes carry it: exactly {seq, commit, policy}, seq a whole number from 1,
// commit a full git hash (40 hex digits, or 64 for a SHA-256 repository), lower case, and policy a
// SHA-256 in lower-case hex.
export function isRevision(v: unknown): v is Revision {
  if (!isPlainObject(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== REVISION_FIELDS.length || !keys.every((k) => (REVISION_FIELDS as readonly string[]).includes(k))) return false;
  const r = v as Record<string, unknown>;
  return typeof r.seq === "number" && Number.isSafeInteger(r.seq) && r.seq >= 1 &&
    typeof r.commit === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(r.commit) &&
    typeof r.policy === "string" && /^[0-9a-f]{64}$/.test(r.policy);
}

// A time exactly as Date.toISOString writes it (the only form the exporter signs).
export function isIsoTime(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && !Number.isNaN(Date.parse(v)) &&
    new Date(Date.parse(v)).toISOString() === v;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// What the signature covers: exactly the signed fields of the snapshot's own version (version 3's for
// a version no reader takes, which wellFormed refuses before any signature is read).
export function signedBytes(s: object): Uint8Array {
  return signedBytesOf(s);
}

// The signed fields of any received value (missing ones undefined, so they drop out of the bytes).
export function signedBytesOf(s: object): Uint8Array {
  const picked: Record<string, unknown> = {};
  for (const k of signedFieldsOf(Reflect.get(s, "version")) ?? SIGNED_FIELDS_V3) picked[k] = Reflect.get(s, k);
  return new TextEncoder().encode(canonical(picked));
}

function hasExactly(o: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(o);
  return keys.length === fields.length && keys.every((k) => fields.includes(k));
}

export const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

// A string the version 4 shape takes: not empty, no control character, no space at either end, and at
// most `max` characters. A character here is a code point (Array.from), the same count in every
// runtime (Hermes has no Intl.Segmenter): the exporter refuses a longer cell rather than cut it.
export const charCount = (v: string) => Array.from(v).length;
export function isLine(v: unknown, max: number): v is string {
  return typeof v === "string" && v !== "" && v === v.trim() && !/\p{Cc}/u.test(v) && charCount(v) <= max;
}
// A record code (P206): one to three letters, then digits.
export const isRecordCode = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z]{1,3}\d+$/.test(v);

// A version 4 item's problem, or null: exactly ITEM_FIELDS, each typed (shared/v4.ts). Names the field
// only, never its value.
export function itemProblem(t: unknown): string | null {
  if (!isPlainObject(t) || !hasExactly(t, ITEM_FIELDS)) return "not exactly an item's fields";
  if (!isRecordCode(t.id)) return "id: not a record code";
  if (!(AREAS as readonly unknown[]).includes(t.area)) return "area: not a fixed word";
  if (!isLine(t.title, TITLE_MAX)) return `title: not a line of at most ${TITLE_MAX} characters`;
  for (const k of ["status", "done"] as const) if (!isLine(t[k], LINE_MAX)) return `${k}: not a line of at most ${LINE_MAX} characters`;
  if (t.waits !== null && !isLine(t.waits, LINE_MAX)) return `waits: not null or a line of at most ${LINE_MAX} characters`;
  if (!(MOVES as readonly unknown[]).includes(t.move)) return "move: not a fixed word";
  if (t.asked !== null && !isIsoTime(t.asked)) return "asked: not null or a time";
  if (!isIsoTime(t.since)) return "since: not a time";
  if (!isIsoTime(t.last_moved)) return "last_moved: not a time";
  if (typeof t.fresh !== "boolean") return "fresh: not true or false";
  return null;
}

// Version 5's waiting rows' problem, or null (shared/v5.ts): at most WAITING_MAX rows, each exactly
// WAITING_FIELDS: a line of text, a link to one Discord message in his DM, a time, and null or the record
// code of one of the snapshot's own items (itemIds); no message twice; newest posted first.
export function waitingProblem(v: unknown, itemIds: readonly string[], version: number = SNAPSHOT_VERSION_5): string | null {
  const withOffer = version === SNAPSHOT_VERSION_6 || version === SNAPSHOT_VERSION_7 || version === SNAPSHOT_VERSION_8;
  const fields = withOffer ? WAITING_FIELDS_V6 : WAITING_FIELDS;
  if (!Array.isArray(v) || v.length > WAITING_MAX) return `not a list of at most ${WAITING_MAX} rows`;
  const links = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const w = v[i];
    if (!isPlainObject(w) || !hasExactly(w, fields)) return `[${i}]: not exactly a waiting row's fields`;
    if (!isLine(w.text, WAITING_TEXT_MAX)) return `[${i}].text: not a line of at most ${WAITING_TEXT_MAX} characters`;
    if (!isDiscordLink(w.link)) return `[${i}].link: not a link to a message in his Discord DM`;
    if (links.has(w.link)) return `[${i}].link: a message given twice`;
    links.add(w.link);
    if (!isIsoTime(w.posted)) return `[${i}].posted: not a time`;
    if (w.item !== null && !(typeof w.item === "string" && itemIds.includes(w.item))) return `[${i}].item: not null or one of the snapshot's items`;
    if (i > 0 && Date.parse(w.posted) > Date.parse((v[i - 1] as { posted: string }).posted)) return `[${i}]: not newest first`;
    if (withOffer && w.offer !== null) {
      const p = offerProblem(w.offer, w.link as string);
      if (p) return `[${i}].offer: ${p}`;
    }
  }
  return null;
}

// Version 6's offer on a waiting row, or its problem: exactly {card, rev, choices}; card the very message the
// row's link opens; rev 16 hex digits; 1 to CHOICES_MAX choices, each exactly {label, strong}, no label twice.
export function offerProblem(o: unknown, link: string): string | null {
  if (!isPlainObject(o) || !hasExactly(o, OFFER_FIELDS)) return "not exactly an offer's fields";
  if (typeof o.card !== "string" || !link.endsWith("/" + o.card)) return "card: not the row's own message";
  if (!isRev(o.rev)) return "rev: not 16 hex digits";
  if (!Array.isArray(o.choices) || o.choices.length < 1 || o.choices.length > CHOICES_MAX) return `choices: not 1 to ${CHOICES_MAX}`;
  const labels = new Set<string>();
  for (const c of o.choices) {
    if (!isPlainObject(c) || !hasExactly(c, CHOICE_FIELDS)) return "choices: not exactly a choice's fields";
    if (!isLine(c.label, LABEL_MAX) || typeof c.strong !== "boolean") return "choices: not a label and a strong flag";
    if (labels.has(c.label)) return "choices: a label twice";
    labels.add(c.label);
  }
  return null;
}

// Version 6's settled answers, or their problem: at most ANSWERS_MAX, each exactly {nonce, state, why}, no
// nonce twice; why is null when applied and a line otherwise.
export function answersProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length > ANSWERS_MAX) return `not a list of at most ${ANSWERS_MAX} answers`;
  const nonces = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const a = v[i];
    if (!isPlainObject(a) || !hasExactly(a, ANSWER_RESULT_FIELDS)) return `[${i}]: not exactly an answer result's fields`;
    if (!isNonce(a.nonce) || nonces.has(a.nonce)) return `[${i}].nonce: not a fresh nonce`;
    nonces.add(a.nonce);
    if (!(ANSWER_STATES as readonly unknown[]).includes(a.state)) return `[${i}].state: not applied, refused or expired`;
    if (a.state === "applied" ? a.why !== null : !isLine(a.why, WHY_MAX)) return `[${i}].why: not null when applied and a line otherwise`;
  }
  return null;
}

// Version 6's pending enrollment, or its problem: null, or exactly {id, code}.
export function pendingProblem(v: unknown): string | null {
  if (v === null) return null;
  if (!isPlainObject(v) || !hasExactly(v, PENDING_FIELDS)) return "not null or exactly a pending enrollment's fields";
  if (!isDeviceId(v.id)) return "id: not a device id";
  return isEnrollCode(v.code) ? null : "code: not six digits as 123 456";
}

// Version 6's devices, or their problem: at most DEVICES_MAX, each exactly {id, label}, no id twice.
export function devicesProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length > DEVICES_MAX) return `not a list of at most ${DEVICES_MAX} devices`;
  const ids = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const d = v[i];
    if (!isPlainObject(d) || !hasExactly(d, DEVICE_FIELDS)) return `[${i}]: not exactly a device's fields`;
    if (!isDeviceId(d.id) || ids.has(d.id)) return `[${i}].id: not a fresh device id`;
    ids.add(d.id);
    if (!isLine(d.label, DEVICE_LABEL_MAX)) return `[${i}].label: not a line of at most ${DEVICE_LABEL_MAX} characters`;
  }
  return null;
}

// Version 4's theme counts' problem, or null: exactly one per theme, in THEMES order, each exactly
// THEME_FIELDS with count >= paused >= 0.
export function themesProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length !== THEMES.length) return "not one count per theme";
  for (let i = 0; i < THEMES.length; i++) {
    const t = v[i];
    if (!isPlainObject(t) || !hasExactly(t, THEME_FIELDS)) return `[${i}]: not exactly a theme count's fields`;
    if (t.theme !== THEMES[i]) return `[${i}].theme: not the theme in its place`;
    if (!isCount(t.count) || !isCount(t.paused) || t.paused > t.count) return `[${i}]: not counts with count >= paused >= 0`;
  }
  return null;
}

// A received snapshot's shape before its signature: exactly its version's signed fields and sig (no
// other field), a known version, app and purpose, a 16-hex key id, an exact ISO made_at, a revision or
// null, and the counts; then version 3's threads, each with exactly a thread's fields, or version 4's
// items and themes, every field typed (itemProblem, themesProblem). The Worker and the app both check it.
export interface WellFormed {
  sig: string;
  key_id: string;
  made_at: string;
  revision: Revision | null;
  version: number;
  [k: string]: unknown;
}
// The signed fields a received snapshot must carry exactly (signedFieldsOf), with one allowance (round 2
// of review): a version 5 signed without waiting_more (an exporter from before the count) still has its
// shape, since the signed bytes leave out a missing field (canonical); a reader then takes it as 0.
export function v5Fields(s: Record<string, unknown>): readonly string[] | null {
  const fields = signedFieldsOf(s.version);
  return fields && s.version === SNAPSHOT_VERSION_5 && !Object.hasOwn(s, "waiting_more") ? fields.filter((k) => k !== "waiting_more") : fields;
}
// waiting_more as a reader takes it: 0 when the field is absent, its count when present and a count, and
// null (malformed: the snapshot is refused) for anything else present, a signed null included.
export function waitingMoreOf(s: Record<string, unknown>): number | null {
  if (!Object.hasOwn(s, "waiting_more")) return 0;
  return isCount(s.waiting_more) ? s.waiting_more : null;
}
export function wellFormed(s: unknown): s is WellFormed {
  if (!isPlainObject(s)) return false;
  if (!knownEnvelope(s)) return false;
  const fields = v5Fields(s);
  if (!fields || !hasExactly(s, [...fields, "sig"])) return false;
  if (typeof s.sig !== "string" || typeof s.key_id !== "string" || !/^[0-9a-f]{16}$/.test(s.key_id)) return false;
  if (!isIsoTime(s.made_at)) return false;
  if (s.revision !== null && !isRevision(s.revision)) return false;
  if (!isCount(s.excluded_rows) || !isCount(s.skipped_rows)) return false;
  if (s.version === 3) return Array.isArray(s.threads) && s.threads.every((t) => isPlainObject(t) && hasExactly(t, THREAD_FIELDS));
  if (!Array.isArray(s.items) || !s.items.every((t) => itemProblem(t) === null)) return false;
  if (themesProblem(s.themes) !== null || !isCount(s.unwritten_rows)) return false;
  if (s.version !== SNAPSHOT_VERSION_5 && s.version !== SNAPSHOT_VERSION_6 && s.version !== SNAPSHOT_VERSION_7 && s.version !== SNAPSHOT_VERSION_8) return true;
  const more = waitingMoreOf(s);
  if (!isCount(s.live) || more === null) return false;
  // Rows past WAITING_MAX are only counted, so a count comes only with a full list.
  if (more > 0 && !(Array.isArray(s.waiting) && s.waiting.length === WAITING_MAX)) return false;
  const ids = (s.items as { id: string }[]).map((t) => t.id);
  if (waitingProblem(s.waiting, ids, s.version) !== null) return false;
  if (s.version === SNAPSHOT_VERSION_5) return true;
  if (answersProblem(s.answers) !== null || devicesProblem(s.devices) !== null || pendingProblem(s.pending) !== null) return false;
  if (s.version === SNAPSHOT_VERSION_6) return true;
  if (talkProblem(s.talk) !== null) return false;
  return s.version === SNAPSHOT_VERSION_7 || (overdueProblem(s.overdue, ids) === null && laterProblem(s.later) === null);
}

// Version 8's overdue promises' problem, or null (shared/v8.ts): null, or exactly {count, list} with one entry for
// each promise counted, each exactly {item, days}: null or the code of one of the snapshot's own items (itemIds),
// as a waiting row's is, and a day or more. A count that disagrees with its list is no count.
export function overdueProblem(v: unknown, itemIds: readonly string[]): string | null {
  if (v === null) return null;
  if (!isPlainObject(v) || !hasExactly(v, OVERDUE_FIELDS)) return "not null or exactly a count and its list";
  if (!isCount(v.count) || !Array.isArray(v.list) || v.list.length !== v.count) return "count: not the length of its list";
  for (let i = 0; i < v.list.length; i++) {
    const e = v.list[i];
    if (!isPlainObject(e) || !hasExactly(e, LATE_FIELDS)) return `list[${i}]: not exactly an item and its days`;
    if (e.item !== null && !(typeof e.item === "string" && itemIds.includes(e.item))) return `list[${i}].item: not null or one of the snapshot's items`;
    if (!isCount(e.days) || e.days < 1) return `list[${i}].days: not a day or more`;
  }
  return null;
}

// Version 8's put-off list's problem, or null: null, or exactly {unwritten, excluded, list}, each row a fixed area,
// a title as an item's, and two times or null.
export function laterProblem(v: unknown): string | null {
  if (v === null) return null;
  if (!isPlainObject(v) || !hasExactly(v, LATER_FIELDS)) return "not null or exactly a list and its counts";
  if (!isCount(v.unwritten) || !isCount(v.excluded) || !Array.isArray(v.list)) return "not two counts and a list";
  for (let i = 0; i < v.list.length; i++) {
    const r = v.list[i];
    if (!isPlainObject(r) || !hasExactly(r, LATER_ROW_FIELDS)) return `list[${i}]: not exactly a put-off row's fields`;
    if (!(AREAS as readonly unknown[]).includes(r.area)) return `list[${i}].area: not a fixed word`;
    if (!isLine(r.title, TITLE_MAX)) return `list[${i}].title: not a line of at most ${TITLE_MAX} characters`;
    for (const k of ["asked", "since"] as const) if (r[k] !== null && !isIsoTime(r[k])) return `list[${i}].${k}: not null or a time`;
  }
  return null;
}

// --- the key lists ------------------------------------------------------------------------------

// One key in the Worker's SNAPSHOT_PUBLIC_KEYS or the app's EXPO_PUBLIC_SURFACE_PUBLIC_KEY:
// `<key id>:<raw public key, base64>`, with `:retired` after a key that may no longer sign. The key id
// is the first 16 hex digits of the SHA-256 of the raw key (each runtime checks it). Entries are
// comma-separated.
export interface KeyEntry {
  id: string;
  raw: Uint8Array;
  retired: boolean;
}

// The entries in a key list, or null when any entry is malformed or an id is listed twice: a list
// with a mistake in it is no list (the Worker then refuses every upload, the app every snapshot).
export function parseKeyEntries(text: string): KeyEntry[] | null {
  const out: KeyEntry[] = [];
  for (const part of (text || "").split(",")) {
    const p = part.trim();
    if (!p) continue;
    const m = /^([0-9a-f]{16}):([A-Za-z0-9+/]+={0,2})(?::(retired))?$/.exec(p);
    if (!m) return null;
    let raw: Uint8Array;
    try {
      raw = fromBase64(m[2]);
    } catch {
      return null;
    }
    if (raw.length !== 32 || out.some((e) => e.id === m[1])) return null;
    out.push({ id: m[1], raw, retired: m[3] === "retired" });
  }
  return out;
}

export function keyEntryText(e: { id: string; raw: Uint8Array; retired?: boolean }): string {
  return `${e.id}:${toBase64(e.raw)}${e.retired ? ":retired" : ""}`;
}

// Cuts text to at most `max` whole characters; a cut text ends in an ellipsis, counted in the
// limit. Where Intl.Segmenter exists a character is a grapheme cluster, so a joiner sequence
// (a family emoji), a flag or a letter with its combining mark is never split; elsewhere it is
// a code point, so a surrogate pair is never split.
export function cutCodePoints(text: string, max: number): string {
  const points = characters(text);
  if (points.length <= max) return text;
  return points.slice(0, max - 1).join("").trimEnd() + "…";
}

function characters(text: string): string[] {
  const Segmenter = (globalThis as { Intl?: { Segmenter?: typeof Intl.Segmenter } }).Intl?.Segmenter;
  if (typeof Segmenter === "function") {
    const out: string[] = [];
    for (const s of new Segmenter(undefined, { granularity: "grapheme" }).segment(text)) out.push(s.segment);
    return out;
  }
  return Array.from(text);
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    out += b === undefined ? "=" : ALPHABET[(n >> 6) & 63];
    out += c === undefined ? "=" : ALPHABET[n & 63];
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.trim().replace(/=+$/, "");
  if (/[^A-Za-z0-9+/]/.test(clean)) throw new Error("not base64");
  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const ch of clean) {
    acc = ((acc << 6) | ALPHABET.indexOf(ch)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
