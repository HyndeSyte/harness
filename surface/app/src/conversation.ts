// The conversation with Cain on the site (the talk-on-site spec, Cain 0.29.0), the parts that are plain
// functions: what this device keeps of the messages it sent, each one's line (Sending, Home has it, a refusal's
// plain why, No word back yet, Not confirmed yet, Send again), the thread as the sheet draws it, when to read the
// snapshot fast, and when to send the box note. The keys, the posts and the timers live in src/talking.tsx;
// the sealing is shared with the Pi (surface/shared/talk.ts).
import { NONCE_KEEP_MS } from "../../shared/answer";
import { ABOUT_MAX, TEXT_MAX, type Offer, type Opened, type SealedEntry } from "../../shared/talk";
import type { SignedTap } from "../../shared/tap";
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
  // His tap on an offer in his talk (shared/tap.ts), as signed: it goes with the message, and with Send again.
  tap?: SignedTap;
}

export const TALK_ALARM_MS = 3 * 60_000; // no word from home this long: "No word back yet"
// A record still "sending" after this has no post behind it: the page that sent it closed (a post gives up after
// TALK_POST_MS, src/talking.tsx). Before it, another tab may still be posting it.
export const SENDING_MS = 45_000;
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

// Where a message of his in the thread is.
// Cain 0.30.0 (review round 1): one Cain's session has had 10 minutes with no answer threaded to it says so, plainly, until
// an answer joins (home marks it `late` and reminds Cain).
export const LATE_LINE = "No answer here yet. Cain has been reminded; it may be in Discord.";
export const gotLine = (got: boolean, late = false): string => (got ? (late ? LATE_LINE : "Cain has it") : "Home has it. Waiting for Cain.");

export interface Status {
  text: string;
  // Send again shows (the post failed, home refused it, or its fate is unknown).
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

// One sent message's line. "Home has it" once home accepted it: its entry in the thread (state delivered) or a
// matching signed "applied" result, even when the entry can't be opened, is closed or has rotated out. A
// refusal from the signed answers list, by nonce, with home's plain why. Until either, Sending while its post
// is out, Sent once the site's queue took it, after three minutes that no word came back (home may have it all the
// same), and after ten that it isn't confirmed yet: time alone never says it wasn't delivered.
export function sentStatus(p: Sent, results: readonly AnswerResult[] | undefined, now: Date): Status {
  if (p.state === "delivered") return { text: "Home has it", again: false, waiting: false };
  const r = results?.find((x) => x.nonce === p.nonce);
  if (r?.state === "applied") return { text: "Home has it", again: false, waiting: false };
  if (r) return { text: r.why ?? "Home couldn't take it.", again: true, waiting: false };
  if (p.state === "failed") return { text: FAILED[p.failure ?? "other"], again: true, waiting: false };
  const age = now.getTime() - Date.parse(p.sent);
  if (p.state === "sending" && age < SENDING_MS) return { text: "Sending", again: false, waiting: true };
  if (p.state === "sending" || p.unconfirmed || age >= RESEND_MS) return { text: "Not confirmed yet", again: true, waiting: false, unknown: true };
  if (age >= TALK_ALARM_MS) return { text: "Sent. No word back yet.", again: false, waiting: true };
  return { text: "Sent. On its way to Cain.", again: false, waiting: true };
}

// The id a Send again goes with: a new one only when home refused this one (it has seen it, so the same id would
// be refused again); otherwise (a failed post, or a fate not known) the same one, so home can tell it is the
// same message.
export function againNonce(p: Sent, results: readonly AnswerResult[] | undefined, fresh: () => string): string {
  return results?.some((x) => x.nonce === p.nonce && x.state !== "applied") ? fresh() : p.nonce;
}

// One line of the conversation as the sheet draws it, oldest first:
// - entry: an entry this device opened, his or Cain's. got says where one of his is: true once Cain's session
//   took it, false while it waits at home (null for Cain's). Home says it inside the sealed entry, so every
//   device he added shows the same, whichever one sent it; late says Cain's session has had it 10 minutes with no answer
//   threaded to it (Cain was reminded), until one joins;
// - closed: an entry this device can't open (sent before it could read the conversation);
// - sent: a message this device sent that isn't in the thread (on its way, refused or never arrived).
export type Line =
  | { kind: "entry"; id: string; at: string; from: "you" | "cain"; about: string | null; text: string; got: boolean | null; late?: true; offer?: Offer; tapped?: TapOut }
  | { kind: "closed"; id: string; at: string }
  | { kind: "sent"; sent: Sent; status: Status };

// opened: each thread entry's id with what this device opened (null: no key for it, or it doesn't open), in
// thread order; an entry still being opened is left out until it is.
// The calendar App takes a tap this long after it was signed (site_taps.py FRESH).
export const TAP_FRESH_MS = 5 * 60_000;
// A tap of his on this offer that is out: sent from this device (kept, so a reload knows), young enough to be taken,
// not failed or refused, its fate not yet said by home. unsure: no answer to its post, so the same tap can go again.
export interface TapOut { nonce: string; unsure: boolean }
export function tapOut(offer: Offer, sends: readonly Sent[], opened: readonly { open: Opened | null }[], results: readonly AnswerResult[] | undefined, now: Date): TapOut | null {
  const told = new Set(opened.flatMap((e) => (e.open?.from === "you" && e.open.got && e.open.nonce ? [e.open.nonce] : [])));
  for (const s of sends) {
    if (s.tap?.t.kind !== offer.kind || s.tap.t.id !== offer.id || told.has(s.nonce) || now.getTime() - Date.parse(s.tap.t.at) >= TAP_FRESH_MS) continue;
    const st = sentStatus(s, results, now);
    if (!st.again || st.unknown) return { nonce: s.nonce, unsure: !!st.unknown };
  }
  return null;
}

export function linesOf(
  opened: readonly { id: string; at: string; open: Opened | null }[],
  sends: readonly Sent[],
  results: readonly AnswerResult[] | undefined,
  now: Date,
): Line[] {
  const arrived = new Set<string>();
  const out: Line[] = [];
  for (const e of opened) {
    if (!e.open) {
      out.push({ kind: "closed", id: e.id, at: e.at });
      continue;
    }
    const o = e.open;
    if (o.from === "you" && o.nonce) arrived.add(o.nonce);
    out.push({ kind: "entry", id: o.id, at: o.at, from: o.from, about: o.about, text: o.text, got: o.got, ...(o.late ? { late: true as const } : {}), });
    const last = out[out.length - 1];
    if (o.offer && last.kind === "entry") {
      last.offer = o.offer;
      const t = tapOut(o.offer, sends, opened, results, now);
      if (t) last.tapped = t;
    }
  }
  const waiting = sends
    .filter((s) => !arrived.has(s.nonce) && s.state !== "delivered" && now.getTime() - Date.parse(s.sent) < SHOW_UNSENT_MS)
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
