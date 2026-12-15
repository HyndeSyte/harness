// Snapshot version 6 (Cain 0.28.0): version 5 plus what lets him answer from the site
// (org/projects/surface/answer-on-site-spec.md).
//
// - A waiting row gains `offer`: null, or {card, rev, choices}. card is the Discord message id the row's link
//   already names (nothing new leaks); rev is the Pi's keyed tag of the card's current digest (an edited card
//   changes it, and nobody holding the snapshot can test guesses at hidden text with it); choices are the
//   buttons he may press from the site, in button order, each {label, strong}. A strong choice needs the
//   passkey (Face ID or Windows Hello); an ordinary one is signed by the device key with no prompt.
// - `answers`: the last ANSWERS_MAX answers from the site the Pi has settled, newest first, each
//   {nonce, state, why}. The site shows an answer's result only from here (signed by the exporter).
// - `devices`: the enrolled devices, {id, label}; never a key. The site reads it to know whether this
//   device may answer.
// - `pending` (review round 2): the one enrollment the Pi holds waiting for his Add it tap, {id, code}, or
//   null (Pending below).
import type { Talk } from "./talk";
import { LINE_MAX } from "./v4";
import { SIGNED_FIELDS_V5, WAITING_FIELDS } from "./v5";

export const SNAPSHOT_VERSION_6 = 6;
export const WAITING_FIELDS_V6 = [...WAITING_FIELDS, "offer"] as const;
export const OFFER_FIELDS = ["card", "rev", "choices"] as const;
export const CHOICE_FIELDS = ["label", "strong"] as const;
export const ANSWER_RESULT_FIELDS = ["nonce", "state", "why"] as const;
export const DEVICE_FIELDS = ["id", "label"] as const;
export const PENDING_FIELDS = ["id", "code"] as const;
export const SIGNED_FIELDS_V6 = [...SIGNED_FIELDS_V5, "answers", "devices", "pending"] as const;

export const CHOICES_MAX = 5;
export const LABEL_MAX = 80; // Discord's own button label limit
export const ANSWERS_MAX = 50;
export const DEVICES_MAX = 10;
export const DEVICE_LABEL_MAX = 40;
export const WHY_MAX = LINE_MAX;
export const ANSWER_STATES = ["applied", "refused", "expired"] as const;
export type AnswerState = (typeof ANSWER_STATES)[number];

export interface Choice {
  label: string;
  strong: boolean;
}
export interface Offer {
  card: string; // the Discord message id, the same as the row link's last part
  rev: string; // 16 lower-case hex digits
  choices: Choice[];
}
export interface AnswerResult {
  nonce: string; // 32 lower-case hex digits
  state: AnswerState;
  why: string | null; // a plain phrase for refused or expired; null when applied
}
// Review round 2 (Dec 7): the one enrollment the Pi holds, waiting for his Add it tap in Discord, or null: its
// device id and the six-digit code (answer.ts enrollCode) the Discord card shows. The site shows its code and
// "tap Add it" only when this id is its own device's; for any other id it says another device is waiting and
// to tap No. Signed by the exporter, so a compromised Worker cannot slip its own keys past him with a code it
// ground to match: the site would see the other id. (Altered page code is outside this, as the spec says.)
export interface Pending {
  id: string;
  code: string; // "123 456"
}
export const isEnrollCode = (v: unknown): v is string => typeof v === "string" && /^\d{3} \d{3}$/.test(v);

export interface DeviceRow {
  id: string; // 16 lower-case hex digits: the device id (answer.ts deviceIdOf)
  label: string; // "Chrome on Windows", built by the Pi from fixed words
}

// The Worker's refusal of an older snapshot version (3, 4 or 5) at the stored version 6 snapshot's own record
// revision, word for word in its 409 body; the exporter prints it as REFUSED_DOWNGRADE, like DOWNGRADE.
export const DOWNGRADE_V6 =
  "an older snapshot version at the stored version 6 snapshot's record revision: a rollback uploads under a new revision (commit a record change; after a rewritten history, the exporter's --history-reset)";

export const isRev = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{16}$/.test(v);
export const isNonce = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
export const isDeviceId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{16}$/.test(v);

// What the Cain App's link writes for the feed, at /data/link/site.json (root, 0600), never inside its
// state.json. The feed adds each offer to the waiting row whose link names that card (only when the row's
// text was sent as written and every choice label passes the same privacy filter), and copies answers,
// devices and pending as they are. `seq` grows on every write, so the feed's due key sees a change at once.
// The link must write `pending` on every write: null when no enrollment waits, else the waiting one's device id
// and the very code its Discord card shows.
export interface SiteFile {
  v: 1;
  seq: number;
  offers: Record<string, { rev: string; choices: Choice[] }>; // keyed by the card's Discord message id
  answers: AnswerResult[]; // newest first, at most ANSWERS_MAX
  devices: DeviceRow[];
  pending: Pending | null;
  // Cain 0.29.0 (talk.ts, snapshot version 7): the sealed conversation from the site, or null while the link has
  // no inbox key yet. The feed builds version 7 only when it's set.
  talk: Talk | null;
}
