// The mail he owes someone, on the site: the open matters as the mail judge hands them to Cain's link, and the sealed
// parcel the link makes of them for his added devices. The second sealed page (sealed.ts), at /mail on the Worker.
//
// A matter is one thing owed, however many emails it runs over. What leaves the house is only what is named here:
// never an address, an email's text, an attachment's name, an amount, or a mailbox's own id. The page sends nothing
// to anyone and changes no mail; it only shows.
import { isLine as oneLine, isPlainObject } from "./canonical";
import * as sealed from "./sealed";
import { dayAt, isDay, isMoment, type Road, type Sealed } from "./sealed";

export const MAIL_V = 1;
export const PURPOSE_MAIL = "heycain-mail";
export const ITEMS_MAX = 40; // past it the least pressing stay home, counted in `more`
export const KEY_MAX = 32;
export const WHAT_MAX = 90;
export const WHO_MAX = 60;
export const SUBJECT_MAX = 120;
// One size for every list, full or empty, so the host can't count his matters. Forty matters in plain letters fit; a
// list that doesn't (long lines in wide characters) is the sender's to shorten from the end, counting them in `more`.
export const MAIL_BYTES_MAX = 24 * 1024;
export const MAIL_PARCEL_MAX = 48 * 1024;

export const WAITING = ["person", "office", "account"] as const; // who waits
export const IF_NOTHING = ["keeps_waiting", "lapses", "costs", "unknown"] as const; // what happens if he does nothing
export const STATES = ["replied", "archived", "left"] as const; // what the mailbox showed since
export const WHYS = ["reply", "mail", "day"] as const; // why it left by itself: his reply, a later email, its last day passed
export const STOPS = ["limit", "mailbox", "off"] as const; // why the reading stopped

// Every day is "2027-01-05", at home (`tz`); every moment UTC to the second.
export interface Matter {
  k: string; // names this matter in this list and the next ones: letters, digits, - and _; made up by the sender
  what: string; // the one plain line of what he has to do. The judge wrote it: text to show, never his words
  who: string; // the sender's name as the mailbox shows it, never an address
  w: (typeof WAITING)[number];
  n: (typeof IF_NOTHING)[number];
  since: string; // the day its first email came
  by?: string; // its last day, when it has one
  subj?: string; // the newest email's subject, one line: only so he can find it in his mail app
  u?: true; // the judge isn't sure it needs him
  f?: true; // it has stepped back: behind the fold, never first
  st?: (typeof STATES)[number];
  on?: string; // the day it came to `st`; with st, and only then
  why?: (typeof WHYS)[number]; // with st "left", and only then
}
export interface MailOwed {
  v: typeof MAIL_V;
  made: string; // when the judge's App put the list together: a moment
  tz: string;
  read: string | null; // every email that came up to this moment was judged. null: none yet. Never after `made`
  stop: (typeof STOPS)[number] | null; // not null: the reading has stopped, and why
  items: Matter[]; // most pressing first: the order is the sender's
  more: number; // open matters that didn't fit and stayed home
}
const MAIL_FIELDS = ["v", "made", "tz", "read", "stop", "items", "more"] as const;
const MATTER_FIELDS = ["k", "what", "who", "w", "n", "since", "by", "subj", "u", "f", "st", "on", "why"] as const;

const isLine = (v: unknown, max: number): v is string => oneLine(v, max) && !/[\u2028\u2029]/.test(v);
const among = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
function matterProblem(m: unknown, last: string): string | null {
  if (!isPlainObject(m)) return "not a matter";
  if (typeof m.k !== "string" || m.k.length > KEY_MAX || !/^[A-Za-z0-9_-]+$/.test(m.k)) return "k: not a short key";
  if (!isLine(m.what, WHAT_MAX)) return `what: not one line of at most ${WHAT_MAX} characters`;
  if (!isLine(m.who, WHO_MAX) || m.who.includes("@")) return `who: not a name of at most ${WHO_MAX} characters`;
  if (!among(WAITING, m.w)) return "w: not someone who can wait";
  if (!among(IF_NOTHING, m.n)) return "n: not something that can happen";
  if (!isDay(m.since) || m.since > last) return "since: not a day up to the day it was made";
  if (m.by !== undefined && !isDay(m.by)) return "by: not a day";
  if (m.subj !== undefined && !isLine(m.subj, SUBJECT_MAX)) return `subj: not one line of at most ${SUBJECT_MAX} characters`;
  for (const k of ["u", "f"] as const) if (m[k] !== undefined && m[k] !== true) return `${k}: not true or left out`;
  if (m.st === undefined ? m.on !== undefined : !among(STATES, m.st) || !isDay(m.on) || m.on > last) return "st, on: not a state with its day, or neither";
  if (m.st === "left" ? !among(WHYS, m.why) : m.why !== undefined) return "why: not the reason a matter left, or on one that hasn't";
  return null;
}

// What is wrong with a list, or null. It names the field and the place, never a sender or a line, so it can be logged.
// A field it doesn't know is no fault: a device with an older page still shows a newer list.
export function mailProblem(d: unknown): string | null {
  if (!isPlainObject(d)) return "not a mail list";
  if (d.v !== MAIL_V) return "v: not version 1";
  if (!isMoment(d.made)) return "made: not a moment";
  const day = dayAt(d.tz);
  if (!day) return "tz: not a time zone";
  if (d.read !== null && (!isMoment(d.read) || d.read > d.made)) return "read: not a moment up to when it was made, or null";
  if (d.stop !== null && !among(STOPS, d.stop)) return "stop: not a reason the reading stops, or null";
  if (!Array.isArray(d.items) || d.items.length > ITEMS_MAX) return `items: not at most ${ITEMS_MAX}`;
  if (!Number.isSafeInteger(d.more) || (d.more as number) < 0) return "more: not a count";
  const keys = new Set<unknown>();
  const last = day(d.made);
  for (const [i, m] of d.items.entries()) {
    const p = matterProblem(m, last);
    if (p) return `items[${i}]: ${p}`;
    if (keys.has(m.k)) return `items[${i}]: a key twice`;
    keys.add(m.k);
  }
  return null;
}

// Only the fields named above, at both levels: what the link seals, so a field nobody decided on never leaves the
// house. Call it on a list mailProblem passed.
export function onlyKnown(d: MailOwed): MailOwed {
  const pick = <T extends object>(o: T, fields: readonly (keyof T)[]): T => Object.fromEntries(fields.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]])) as T;
  return { ...pick(d, MAIL_FIELDS), items: d.items.map((m) => pick(m, MATTER_FIELDS)) };
}

export const MAIL: Road<MailOwed, typeof PURPOSE_MAIL> = {
  purpose: PURPOSE_MAIL,
  info: "heycain-mail v1",
  signedAs: "heycain-mail-upload v1\n",
  path: "/mail",
  name: "mail list",
  over: "the mail list is over",
  bodyMax: MAIL_BYTES_MAX,
  padStep: MAIL_BYTES_MAX,
  parcelMax: MAIL_PARCEL_MAX,
  problem: mailProblem,
  known: onlyKnown,
  made: (d) => d.made,
};
export type MailParcel = Sealed<typeof PURPOSE_MAIL>;
export const sealMail = (inboxPriv: CryptoKey, list: MailOwed, boxes: Record<string, string>, n = Date.now()) => sealed.seal(MAIL, inboxPriv, list, boxes, n);
export const openMail = (boxPriv: CryptoKey, inbox: string, device: string, p: MailParcel) => sealed.open(MAIL, boxPriv, inbox, device, p);
