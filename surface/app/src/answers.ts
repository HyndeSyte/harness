// Answering a card from the site (org/projects/surface/answer-on-site-spec.md), the parts that are plain
// functions: the device's browser and system in the fixed words, the answer and its envelopes, which rows a
// "Clear these" covers, how a post went, and what each answer's line says. The set-up, the keys and the taps
// live in src/answering.tsx; the shapes and the bytes are shared with the Worker and the Pi
// (surface/shared/answer.ts).
import { sha256 } from "@noble/hashes/sha2.js";
import {
  ANSWER_V,
  BATCH_MAX,
  BODY_MAX,
  BROWSERS,
  deviceLabel,
  bytesOf,
  CLOCK_SKEW_MS,
  NONCE_KEEP_MS,
  PURPOSE_ANSWER,
  PURPOSE_ANSWERS,
  signWithDevice,
  SYSTEMS,
  toBase64url,
  type Answer,
  type Assertion,
  type Batch,
  type Envelope,
} from "../../shared/answer";
import { hex, toBase64 } from "../../shared/canonical";
import type { AnswerResult, Offer, Pending as Enrolling } from "../../shared/v6";
import type { Row } from "./snapshot";
import { clock } from "./time";

// Where the site posts, on its own origin (connect-src 'self'), to the bare path. The Worker takes them from
// the owner only, with the exact Origin (the browser sends it on every POST) and the reset's own header,
// naming the route: "answers" or "devices" (surface/worker/src/worker.ts).
export const ANSWERS_PATH = "/answers";
export const DEVICES_PATH = "/devices";
export const WRITE_HEADER = "x-surface-reset";
export const writeHeaderValue = (path: string) => (path === DEVICES_PATH ? "devices" : "answers");

// --- the device's words -------------------------------------------------------------------------

export type Browser = (typeof BROWSERS)[number];
export type System = (typeof SYSTEMS)[number];

// The system, from the user agent. An iPad asking for the desktop site says "Macintosh", so a Mac with a
// touch screen is an iPad (Macs have none).
export function systemOf(ua: string, touchPoints = 0): System {
  if (/iPad/.test(ua)) return "iPad";
  if (/iPhone|iPod/.test(ua)) return "iPhone";
  if (/Macintosh|Mac OS X/.test(ua)) return touchPoints > 1 ? "iPad" : "Mac";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/CrOS/.test(ua)) return "a device";
  if (/Linux/.test(ua)) return "Linux";
  return "a device";
}

// Whether it is clearly a computer (src/lock.ts). Windows is, with a touch screen or not. A Mac or Linux with one may be a
// tablet that asked for the desktop site, so it isn't, and nor is anything unknown.
export function isComputer(ua: string, touchPoints = 0): boolean {
  const s = systemOf(ua, touchPoints);
  return s === "Windows" || ((s === "Mac" || s === "Linux") && touchPoints === 0);
}

// Whether his own list calls this device a computer: the label home built in the shared words, which he saw when he tapped Add
// it. It proves he added a device by that name, so a phone or tablet he added as one doesn't pass later by calling itself a
// computer. It doesn't prove what the machine is: one that already hid what it was when he set it up has that name too.
export const isComputerLabel = (label: string) => BROWSERS.some((b) => (["Windows", "Mac", "Linux"] satisfies System[]).some((s) => label === deviceLabel(b, s)));

// The browser, from the user agent. Chrome, Edge and Firefox on iPhone carry their own marks (CriOS, EdgiOS,
// FxiOS); Safari's site on the Home Screen drops "Safari/" from its agent, so on iPhone or iPad a plain
// WebKit agent is Safari only when running as that Home Screen app. Anything else is "a browser".
export function browserOf(ua: string, touchPoints = 0, standalone = false): Browser {
  if (/EdgiOS|EdgA\/|Edg\//.test(ua)) return "Edge";
  if (/FxiOS|Firefox\//.test(ua)) return "Firefox";
  if (/OPR\/|Opera|SamsungBrowser|YaBrowser|Vivaldi|DuckDuckGo|GSA\//.test(ua)) return "a browser";
  if (/CriOS|Chrome\/|Chromium\//.test(ua)) return "Chrome";
  if (/Version\/[\d.]+.*Safari\//.test(ua)) return "Safari";
  const apple = systemOf(ua, touchPoints);
  if ((apple === "iPhone" || apple === "iPad") && /AppleWebKit\//.test(ua) && standalone) return "Safari";
  return "a browser";
}

export const isAppleTouch = (ua: string, touchPoints = 0) => {
  const s = systemOf(ua, touchPoints);
  return s === "iPhone" || s === "iPad";
};

// --- the answer ---------------------------------------------------------------------------------

// 16 random bytes, as 32 lower-case hex digits.
export function newNonce(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

export function buildAnswer(offer: Offer, choice: number, device: string, at: Date = new Date(), nonce: string = newNonce()): Answer {
  const c = offer.choices[choice];
  if (!c) throw new Error("no such choice");
  return { v: ANSWER_V, purpose: PURPOSE_ANSWER, card: offer.card, rev: offer.rev, choice, label: c.label, at: at.toISOString(), nonce, device };
}

// The passkey's challenge for a strong answer: the SHA-256 of its bytes (shared/answer.ts challengeOf),
// worked out at once, with no await, so Safari still counts the WebAuthn call as part of the tap.
export const challengeNow = (a: Answer): Uint8Array => sha256(bytesOf(a));

export async function answerEnvelope(a: Answer, key: CryptoKey): Promise<Envelope> {
  return { kind: "answer", answer: a, sig: await signWithDevice(key, bytesOf(a)) };
}

export function batchOf(device: string, answers: Answer[]): Batch {
  return { v: ANSWER_V, purpose: PURPOSE_ANSWERS, device, answers };
}

export async function batchEnvelope(b: Batch, key: CryptoKey): Promise<Envelope> {
  return { kind: "batch", batch: b, sig: await signWithDevice(key, bytesOf(b)) };
}

const bytes = (v: ArrayBuffer | ArrayBufferView) => (ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v));
const b64 = (v: ArrayBuffer | ArrayBufferView) => toBase64(bytes(v));

// What navigator.credentials.get returns, as much of it as the envelope needs.
export interface AssertionCredential {
  rawId: ArrayBuffer;
  response: { authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer; signature: ArrayBuffer };
}

// The strong envelope from what the passkey returned, or null when it isn't an assertion's parts.
export function strongEnvelope(a: Answer, got: Credential | AssertionCredential | null): Envelope | null {
  const cred = got as Partial<AssertionCredential> | null;
  const r = cred?.response;
  if (!cred?.rawId || !r?.authenticatorData || !r.clientDataJSON || !r.signature) return null;
  const assertion: Assertion = {
    credential: toBase64url(bytes(cred.rawId)),
    authenticator_data: b64(r.authenticatorData),
    client_data: b64(r.clientDataJSON),
    signature: b64(r.signature),
  };
  return { kind: "strong", answer: a, assertion };
}

// --- Clear these --------------------------------------------------------------------------------

export interface Member {
  row: Row & { offer: Offer };
  choice: number;
}
export interface Group {
  label: string;
  members: Member[];
}

// Rows that offer the same ordinary choice (the same label, not strong), two or more of them: one "Clear
// these" each, newest rows first, at most BATCH_MAX in one. A strong choice is never batched.
export function batchGroups(rows: Row[]): Group[] {
  const by = new Map<string, Member[]>();
  for (const row of rows) {
    if (!row.offer) continue;
    row.offer.choices.forEach((c, i) => {
      if (c.strong) return;
      const list = by.get(c.label) ?? [];
      if (list.length < BATCH_MAX) list.push({ row: row as Member["row"], choice: i });
      by.set(c.label, list);
    });
  }
  return [...by.entries()].filter(([, m]) => m.length >= 2).map(([label, members]) => ({ label, members }));
}

// --- posting ------------------------------------------------------------------------------------

// Why a post didn't go: the queue is full (507), too many at once (429), another device already waits for
// his OK (409, set-up only), the Worker's store had a fault (503), the sign-in ran out, no network, he
// cancelled Face ID or Windows Hello, or any other refusal (403, 413, 415, 400 and the rest).
export type Failure = "full" | "busy" | "waiting" | "fault" | "signin" | "offline" | "cancelled" | "other";
// unconfirmed: it was handed over and nothing says it wasn't taken, so it may have reached home.
export type Posted = { ok: true } | { ok: false; failure: Failure | "unconfirmed" };

type FetchLike = (u: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; type?: string; redirected?: boolean; json?: () => Promise<unknown> }>;

// One same-origin POST of one envelope. A redirect (Access sending an expired session to sign in) is never
// followed. Only the Worker's 202 (queued) counts as sent: a 200 would be some other page answering.
// While the browser says there is no signal, a small read goes first, since that can be wrong: offline is when it fails.
export const ASK_MS = 5000;
export async function postEnvelope(path: string, env: Envelope, fetchImpl: FetchLike = (u, init) => fetch(u, init), going = () => {}): Promise<Posted> {
  const body = JSON.stringify(env);
  if (new TextEncoder().encode(body).length > BODY_MAX) return { ok: false, failure: "other" };
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    const read = fetchImpl("/snapshot/digest", { credentials: "same-origin", redirect: "manual", cache: "no-store" }).then(() => true, () => false);
    if (!(await Promise.race([read, new Promise((done) => setTimeout(() => done(false), ASK_MS))]))) return { ok: false, failure: "offline" };
  }
  let res: Awaited<ReturnType<FetchLike>>;
  going();
  try {
    res = await fetchImpl(path, {
      method: "POST",
      credentials: "same-origin",
      redirect: "manual",
      cache: "no-store",
      headers: { "content-type": "application/json", [WRITE_HEADER]: writeHeaderValue(path) },
      body,
    });
  } catch {
    return { ok: false, failure: "unconfirmed" };
  }
  if (res.type === "opaqueredirect" || res.redirected || res.status === 401 || (res.status >= 300 && res.status < 400)) return { ok: false, failure: "signin" };
  if (res.status === 202) return { ok: true };
  // Not taken only when the Worker says so in its own words. A gateway's answer, or a fault (its 503 too), can come after it was.
  const said = res.status < 500 || res.status === 507 ? await res.json?.().catch(() => null) : null;
  if (typeof (said as { error?: unknown } | null)?.error !== "string") return { ok: false, failure: "unconfirmed" };
  return { ok: false, failure: res.status === 507 ? "full" : res.status === 429 ? "busy" : res.status === 409 ? "waiting" : "other" };
}

// --- what each answer's line says ---------------------------------------------------------------

// An answer this device sent, kept (localStorage) until its result is old news.
export interface Pending {
  nonce: string;
  card: string;
  label: string;
  text: string; // the row's question when he tapped, for the line once the row has left
  sent: string; // ISO, when he tapped
  state: "sending" | "sent" | "failed";
  failure?: Failure;
  unconfirmed?: boolean; // sent, with no answer from the site: it may not have gone
}

export const WAIT_ALARM_MS = 3 * 60_000; // past this, "Home hasn't picked this up"
// Past this with no word (review round 3), the buttons come back: home takes no answer older than 10 minutes, so
// one with no result by now never will get one (a press cut off by a restart, a device that lapsed).
export const GIVE_BACK_MS = 15 * 60_000;
export const FAST_FOR_MS = 10 * 60_000; // the snapshot is read every few seconds this long after a tap
export const NOTE_FOR_MS = 30 * 60_000; // an answer whose row has left shows its line this long

// --- set-up, waiting on his Add it tap ----------------------------------------------------------

// How long the Pi keeps an enrollment waiting for his tap before its card closes (cain link/core.ts
// ENROLL_LIFE_MS).
export const ENROLL_OPEN_MS = 30 * 60_000;
export const ENROLL_TAKE_MS = CLOCK_SKEW_MS + 2 * 60_000; // home takes none older; one it took shows by then
export const ENROLL_AGAIN_MS = 30_000;

// Where a set-up that was posted stands, read only from the signed snapshot's pending enrollment (review round
// 2): yours, the Pi holds this very device (its id and the code it showed), so the code and "tap Add it" show;
// another, the Pi holds some other device, or this id with another code (a compromised Worker could swap in
// its own keys and grind a code to match, but not the signed id), so he is told to tap No; home, none yet (the
// card isn't in Discord yet); ended, none any more though this one was held, or the card's time has passed (he
// tapped No, or it ran out), so set-up starts over. A held own enrollment past the Pi's longest hold is an
// old snapshot served again, so it counts as ended.
export type Enrollment = "yours" | "another" | "home" | "ended" | "unsure" | "lost";
export function enrollmentOf(
  device: { id: string; code: string; made: string },
  enrolling: Enrolling | null | undefined,
  seenOwn: boolean,
  now: Date,
  unsure = false,
): Enrollment {
  const age = now.getTime() - Date.parse(device.made);
  if (enrolling) {
    if (enrolling.id !== device.id || enrolling.code !== device.code) return "another";
    // Past the longest the Pi could hold it (its card's life after an `at` up to 10 minutes old), a snapshot
    // still naming it is an old one served again (review round 2): never "yours" then.
    return age < ENROLL_OPEN_MS + CLOCK_SKEW_MS ? "yours" : "ended";
  }
  if (seenOwn || age >= ENROLL_TAKE_MS) return unsure && !seenOwn ? "lost" : "ended";
  return unsure ? "unsure" : "home";
}

export interface Status {
  text: string;
  // done: the Pi applied it. open: the row's buttons show again (it didn't send, or the Pi refused it).
  done: boolean;
  open: boolean;
  // still on its way: no result yet, and the post went or is going
  waiting: boolean;
}

const FAILED: Record<Failure, string> = {
  full: "The answer queue is full, so it didn't send. Try again in a while.",
  busy: "Too many at once. Wait a minute, then try again.",
  waiting: "A device is already waiting for your OK in Discord.",
  fault: "It didn't send. Try again.",
  signin: "Your sign-in ran out, so it didn't send.",
  offline: "You're offline, so it didn't send.",
  cancelled: "Not sent.",
  other: "It didn't send. Try again, or answer in Discord.",
};

// One answer's line, from the signed snapshot's results only: Done when applied, the Pi's own plain words
// when refused or expired. Until then: Sent at once, then "Sent, waiting for home" with the time, then
// after three minutes that home hasn't picked it up, and after fifteen the buttons again, pointing to Discord.
// bare: without home's own words, which can hold anything.
export function statusOf(p: Pending, results: readonly AnswerResult[] | undefined, now: Date, bare = false): Status {
  const r = results?.find((x) => x.nonce === p.nonce);
  if (r?.state === "applied") return { text: "Done", done: true, open: false, waiting: false };
  if (r) return { text: (!bare && r.why) || (r.state === "expired" ? "It ran out of time." : "It wasn't taken."), done: false, open: true, waiting: false };
  if (p.state === "failed") return { text: FAILED[p.failure ?? "other"], done: false, open: true, waiting: false };
  if (p.state === "sending") return { text: "Sent", done: false, open: false, waiting: true };
  const age = now.getTime() - Date.parse(p.sent);
  if (age >= GIVE_BACK_MS) return { text: "No word from home on it. Check Discord before you answer again.", done: false, open: true, waiting: false };
  if (p.unconfirmed && age < WAIT_ALARM_MS) return { text: "Not confirmed yet. Checking with home.", done: false, open: false, waiting: true };
  if (p.unconfirmed) return { text: "No word from home, so it may not have gone. You can answer again, but if it did go, home keeps that first answer.", done: false, open: true, waiting: false };
  if (age >= WAIT_ALARM_MS) return { text: `Home hasn't picked this up. Sent at ${clock(p.sent)}.`, done: false, open: false, waiting: true };
  return { text: `Sent, waiting for home since ${clock(p.sent)}`, done: false, open: false, waiting: true };
}

// The newest answer this device sent for a card.
export function latestFor(card: string, pending: readonly Pending[]): Pending | null {
  let best: Pending | null = null;
  for (const p of pending) if (p.card === card && (!best || Date.parse(p.sent) >= Date.parse(best.sent))) best = p;
  return best;
}

// A row's buttons show unless an answer to it is on its way or done.
export function rowStatus(row: Row, pending: readonly Pending[], results: readonly AnswerResult[] | undefined, now: Date): { pending: Pending; status: Status } | null {
  const p = latestFor(row.offer?.card ?? "", pending);
  return p ? { pending: p, status: statusOf(p, results, now) } : null;
}

// Answers whose row has left the snapshot (answered, or gone), each latest per card, sent in the last
// NOTE_FOR_MS: their lines stay a little while, so "Done" is seen.
export function gone(rows: readonly Row[], pending: readonly Pending[], now: Date): Pending[] {
  const open = new Set(rows.map((r) => r.offer?.card).filter(Boolean));
  const cards = new Set(pending.map((p) => p.card));
  const out: Pending[] = [];
  for (const card of cards) {
    if (open.has(card)) continue;
    const p = latestFor(card, pending)!;
    if (p.state !== "failed" && now.getTime() - Date.parse(p.sent) < NOTE_FOR_MS) out.push(p);
  }
  return out.sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent));
}

// Whether to read the snapshot every few seconds: an answer sent in the last FAST_FOR_MS with no result yet.
export function hurry(pending: readonly Pending[], results: readonly AnswerResult[] | undefined, now: Date): boolean {
  return pending.some((p) => p.state !== "failed" && now.getTime() - Date.parse(p.sent) < FAST_FOR_MS && !results?.some((r) => r.nonce === p.nonce));
}

// --- keeping them -------------------------------------------------------------------------------

export const PENDING_KEY = "cain-answers-pending";
const PENDING_MAX = 100;

const isPending = (v: unknown): v is Pending => {
  const p = v as Pending;
  return !!p && typeof p === "object" && typeof p.nonce === "string" && typeof p.card === "string" && typeof p.label === "string" &&
    typeof p.text === "string" && typeof p.sent === "string" && !Number.isNaN(Date.parse(p.sent)) && ["sending", "sent", "failed"].includes(p.state);
};

// Older than the Pi keeps a nonce, an answer is gone for good; at most PENDING_MAX, newest kept. A
// "sending" left from a closed page is taken as sent: its post may have reached the Worker.
export function prune(list: readonly Pending[], now: Date): Pending[] {
  return list
    .filter((p) => isPending(p) && now.getTime() - Date.parse(p.sent) < NONCE_KEEP_MS)
    .sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent))
    .slice(0, PENDING_MAX);
}

export function readPending(store: Pick<Storage, "getItem"> | null | undefined, now: Date): Pending[] {
  try {
    const raw = store?.getItem(PENDING_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return prune(Array.isArray(list) ? list : [], now).map((p) => (p.state === "sending" ? { ...p, state: "sent" } : p));
  } catch {
    return [];
  }
}

export function writePending(store: Pick<Storage, "setItem"> | null | undefined, list: readonly Pending[]): void {
  try {
    store?.setItem(PENDING_KEY, JSON.stringify(list));
  } catch {}
}
