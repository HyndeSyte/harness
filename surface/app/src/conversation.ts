// The conversation with Cain on the site (the talk-on-site spec, Cain 0.29.0), the parts that are plain
// functions: what this device keeps of the messages it sent, each one's line (Sending, Delivered, a refusal's
// plain why, Home hasn't picked this up yet, Not confirmed yet, Send again), the thread as the sheet draws it, when to read the
// snapshot fast, and when to send the box note. The keys, the posts and the timers live in src/talking.tsx;
// the sealing is shared with the Pi (surface/shared/talk.ts).
import { NONCE_KEEP_MS } from "../../shared/answer";
import { ABOUT_MAX, TALK_WHYS, TEXT_MAX, type Opened, type SealedEntry } from "../../shared/talk";
import type { AnswerResult } from "../../shared/v6";
import type { Failure } from "./answers";

// A message this device sent, kept (localStorage) until it is old news. delivered: home accepted it (its entry
// was seen in the thread, or a signed "applied" result for its nonce), kept so even once the thread has moved
// past it. Its nonce is the message's id: a retry of one whose fate is unknown sends the same one (againNonce).
export interface Sent {
  nonce: string;
  about: string | null;
  text: string;
  sent: string; // ISO, when he tapped Send
  state: "sending" | "sent" | "failed" | "delivered";
  failure?: Failure;
  // The post's answer never came (no network answer, or it timed out): it may have reached home, so it is not
  // confirmed yet, never failed, and Send again reuses its nonce.
  unconfirmed?: boolean;
}

export const TALK_ALARM_MS = 3 * 60_000; // no word from home this long: "Home hasn't picked this up yet"
// Past this with no word from home, a message's fate is unknown (it may have reached home with its result not
// seen yet): Not confirmed yet, with Send again under the same message id.
export const RESEND_MS = 10 * 60_000;
export const TALK_FAST_MS = 10 * 60_000; // the snapshot is read fast this long after a send with no answer yet
export const TALK_READ_MS = 5_000; // how fast: while the Talk sheet is open, and after a send
export const BOX_EVERY_MS = 60 * 60_000; // a box note at most this often per device
export const SHOW_UNSENT_MS = 24 * 60 * 60_000; // a message that never arrived shows this long, with Send again

// The item a message is about, as the Pi takes it (shared/talk.ts saidProblem): one line of at most ABOUT_MAX
// characters (code points), cut with an ellipsis; null for none.
export function aboutOf(title: string | null | undefined): string | null {
  const t = (title ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!t) return null;
  const points = Array.from(t);
  return points.length <= ABOUT_MAX ? t : points.slice(0, ABOUT_MAX - 1).join("").trimEnd() + "…";
}

// Why what he typed can't go yet, or null: nothing typed, or more than one message holds.
export function textProblem(text: string): "empty" | "long" | null {
  if (!text.trim()) return "empty";
  return Array.from(text.trim()).length > TEXT_MAX ? "long" : null;
}

export interface Status {
  text: string;
  // Send again shows (the post failed, or its fate is unknown). Never on home's signed refusal: it is never sent twice.
  again: boolean;
  // Still on its way.
  waiting: boolean;
  // Not confirmed yet: no word from home either way, so it may have arrived (a retry reuses its id).
  unknown?: boolean;
}

const FAILED: Record<Failure, string> = {
  full: "The queue is full, so it didn't send.",
  busy: "Too many at once. Wait a minute, then send again.",
  waiting: "It didn't send.",
  fault: "It didn't send.",
  signin: "Your sign-in ran out, so it didn't send. Reload the page, then send again.",
  offline: "You're offline, so it didn't send.",
  cancelled: "Not sent.",
  other: "It didn't send.",
};

// One sent message's line. Delivered once home accepted it: its entry in the thread (state delivered) or a
// matching signed "applied" result, even when the entry can't be opened, is closed or has rotated out. A
// refusal from the signed answers list, by nonce, with home's plain why. Until either, Sending, then after
// three minutes that home hasn't picked it up, and after ten that it isn't confirmed yet: time alone never
// says it wasn't delivered.
// Fix round 1 of Cain 0.29.0: a refusal home signed comes first, even for one already Delivered (accepted at home is not
// delivered to Cain: home says so when Cain's session never got it), and it has no Send again.
export function sentStatus(p: Sent, results: readonly AnswerResult[] | undefined, now: Date): Status {
  const r = results?.find((x) => x.nonce === p.nonce);
  if (r && r.state !== "applied") return { text: r.why ?? "Home couldn't take it.", again: false, waiting: false };
  if (p.state === "delivered" || r?.state === "applied") return { text: "Delivered", again: false, waiting: false };
  if (p.state === "failed") return { text: FAILED[p.failure ?? "other"], again: true, waiting: false };
  if (p.state === "sending") return { text: "Sending", again: false, waiting: true };
  if (p.unconfirmed) return { text: "Not confirmed yet", again: true, waiting: false, unknown: true };
  const age = now.getTime() - Date.parse(p.sent);
  if (age >= RESEND_MS) return { text: "Not confirmed yet", again: true, waiting: false, unknown: true };
  if (age >= TALK_ALARM_MS) return { text: "Home hasn't picked this up yet", again: false, waiting: true };
  return { text: "Sending", again: false, waiting: true };
}

// The id a Send again goes with: a new one only when home refused this one (it has seen it, so the same id would
// be refused again); otherwise (a failed post, or a fate not known) the same one, so home can tell it is the
// same message.
export function againNonce(p: Sent, results: readonly AnswerResult[] | undefined, fresh: () => string): string {
  return results?.some((x) => x.nonce === p.nonce && x.state !== "applied") ? fresh() : p.nonce;
}

// One line of the conversation as the sheet draws it, oldest first:
// - entry: an entry this device opened, his or Cain's; mine when this device sent it (its nonce), and then
//   delivered (it is in the thread, so home accepted it) unless home signed that it failed. A later entry from
//   Cain isn't taken as the answer to it: nothing links an answer to the message it answers yet;
//   failed (fix round 1): home's signed word that a message of this device's it took never reached Cain, shown in
//   place of Delivered; incomplete (fix round 1): an answer of Cain's sent in parts with a part missing, shown joined;
// - closed: an entry sealed for this device that doesn't open;
// - sent: a message this device sent that isn't in the thread (on its way, refused or never arrived);
// - lost (fix round 2): home's signed word that a message from his site couldn't be read or handed on, when neither the
//   thread nor this browser keeps it any more (its words aren't known here: "A message you sent couldn't be delivered").
// Fix round 2: a failure home signed is matched to his entries by nonce directly, whatever this browser kept, and a
// failed message of this browser's stays shown after its entry rolled out of the thread, even one it marked Delivered.
// An entry sealed for another device (fix round 1: each is sealed only for the device that sent the message) isn't
// this device's conversation, and isn't drawn at all.
export type Line =
  | { kind: "entry"; id: string; at: string; from: "you" | "cain"; about: string | null; text: string; mine: boolean; delivered: boolean;
      failed?: string; nonce?: string; incomplete?: boolean }
  | { kind: "closed"; id: string; at: string }
  | { kind: "sent"; sent: Sent; status: Status }
  | { kind: "lost"; nonce: string; why: string };

export const LOST_TEXT = "A message you sent couldn't be delivered.";
const TALK_WHY_SET: ReadonlySet<string> = new Set(Object.values(TALK_WHYS));

// opened: each thread entry's id with what this device opened (null: it doesn't open), in thread order, and whether it
// is sealed for this device at all (keyed: false, another device's, left out); an entry still being opened is left out
// until it is. An answer in parts is one line where its first part stands, its parts joined in order.
export function linesOf(
  opened: readonly { id: string; at: string; open: Opened | null; keyed?: boolean }[],
  sends: readonly Sent[],
  results: readonly AnswerResult[] | undefined,
  now: Date,
): Line[] {
  const nonces = new Set(sends.map((s) => s.nonce));
  const failure = (nonce: string) => results?.find((x) => x.nonce === nonce && x.state !== "applied");
  const arrived = new Set<string>();
  const out: Line[] = [];
  const parts = new Map<string, Opened[]>();
  for (const e of opened) if (e.keyed !== false && e.open?.part) parts.set(e.open.part.reply, [...(parts.get(e.open.part.reply) ?? []), e.open]);
  const drawn = new Set<string>();
  for (const e of opened) {
    if (e.keyed === false) continue;
    if (!e.open) {
      out.push({ kind: "closed", id: e.id, at: e.at });
      continue;
    }
    const o = e.open;
    if (o.part) {
      if (drawn.has(o.part.reply)) continue;
      drawn.add(o.part.reply);
      const got = [...new Map((parts.get(o.part.reply) ?? []).map((p) => [p.part!.i, p])).values()].sort((a, b) => a.part!.i - b.part!.i);
      const whole = got.length === o.part.n && got.every((p, k) => p.part!.i === k);
      out.push({ kind: "entry", id: o.part.reply, at: got[0]?.at ?? o.at, from: o.from, about: o.about, text: got.map((p) => p.text).join(""), mine: false,
        delivered: false, ...(whole ? {} : { incomplete: true }) });
      continue;
    }
    const mine = o.from === "you" && !!o.nonce && nonces.has(o.nonce);
    if (o.from === "you" && o.nonce) arrived.add(o.nonce);
    // Fix round 2: by the entry's own nonce, not through this browser's record (one with none still shows it).
    const r = o.from === "you" && o.nonce ? failure(o.nonce) : undefined;
    out.push({ kind: "entry", id: o.id, at: o.at, from: o.from, about: o.about, text: o.text, mine, delivered: mine && !r,
      ...(r ? { failed: r.why ?? TALK_WHYS.undelivered, nonce: o.nonce! } : {}) });
  }
  // Home's word on a message from his site that nothing here can put a line to (lost): oldest first.
  for (const r of [...(results ?? [])].reverse())
    if (r.state !== "applied" && r.why && TALK_WHY_SET.has(r.why) && !arrived.has(r.nonce) && !nonces.has(r.nonce)) out.push({ kind: "lost", nonce: r.nonce, why: r.why });
  // His messages not in the thread: on their way, or not delivered. One home failed shows while home's word on it stands,
  // even when this browser marked it Delivered (its entry since rolled out of the thread).
  const waiting = sends
    .filter((s) => !arrived.has(s.nonce) && (!!failure(s.nonce) || (s.state !== "delivered" && now.getTime() - Date.parse(s.sent) < SHOW_UNSENT_MS)))
    .sort((a, b) => Date.parse(a.sent) - Date.parse(b.sent));
  for (const s of waiting) out.push({ kind: "sent", sent: s, status: sentStatus(s, results, now) });
  return out;
}

// The nonces of this device's messages that reached the thread.
export function arrivedNonces(opened: readonly { open: Opened | null }[]): Set<string> {
  const out = new Set<string>();
  for (const e of opened) if (e.open?.from === "you" && e.open.nonce) out.add(e.open.nonce);
  return out;
}

// Whether to read the snapshot fast: a message sent in the last TALK_FAST_MS that didn't fail and home hasn't
// refused. It ends on that timer alone: an entry from Cain isn't taken as the answer to a particular message.
export function hurryTalk(sends: readonly Sent[], results: readonly AnswerResult[] | undefined, now: Date): boolean {
  return sends.some((s) => {
    if (s.state === "failed" || now.getTime() - Date.parse(s.sent) >= TALK_FAST_MS) return false;
    return !results?.some((r) => r.nonce === s.nonce && r.state !== "applied");
  });
}

// Whether to send the box note: the newest entry has no key for this device, and none went in the last hour.
export function boxDue(thread: readonly SealedEntry[], device: string, lastAt: string | null, now: Date): boolean {
  const newest = thread[thread.length - 1];
  if (!newest || Object.hasOwn(newest.keys, device)) return false;
  const last = lastAt ? Date.parse(lastAt) : NaN;
  return Number.isNaN(last) || now.getTime() - last >= BOX_EVERY_MS || last > now.getTime();
}

// --- keeping them -------------------------------------------------------------------------------

export const SENT_KEY = "cain-talk-sent";
export const BOX_NOTE_KEY = "cain-talk-box-note";
const SENT_MAX = 100;

const isSent = (v: unknown): v is Sent => {
  const p = v as Sent;
  return !!p && typeof p === "object" && typeof p.nonce === "string" && (p.about === null || typeof p.about === "string") && typeof p.text === "string" &&
    typeof p.sent === "string" && !Number.isNaN(Date.parse(p.sent)) && ["sending", "sent", "failed", "delivered"].includes(p.state);
};

// Older than the Pi keeps a nonce, a message is old news; at most SENT_MAX, newest kept. A "sending" left from a
// closed page is taken as sent: its post may have reached the Worker.
export function readSent(store: Pick<Storage, "getItem"> | null | undefined, now: Date): Sent[] {
  try {
    const raw = store?.getItem(SENT_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return (Array.isArray(list) ? list : [])
      .filter((p): p is Sent => isSent(p) && now.getTime() - Date.parse(p.sent) < NONCE_KEEP_MS)
      .sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent))
      .slice(0, SENT_MAX)
      .map((p) => (p.state === "sending" ? { ...p, state: "sent" } : p));
  } catch {
    return [];
  }
}

// Whether the local copy was written. When it wasn't (no storage, quota), the sheet keeps his words in the box
// and says NOT_KEPT; words that say a message is kept here show only after a write that went.
export type Kept = { kept: true } | { kept: false; told: string };
export const NOT_KEPT = "This device couldn't keep a copy, so your words stay in the box.";

export function writeSent(store: Pick<Storage, "setItem"> | null | undefined, list: readonly Sent[]): Kept {
  if (!store) return { kept: false, told: NOT_KEPT };
  try {
    store.setItem(SENT_KEY, JSON.stringify(list.slice(0, SENT_MAX)));
    return { kept: true };
  } catch {
    return { kept: false, told: NOT_KEPT };
  }
}

// What stays in the box after a send: his words when the local copy wasn't kept, else nothing.
export const draftAfter = (k: Kept, draft: string): string => (k.kept ? "" : draft);
