// The mail he owes someone, on the site: the open matters as the mail judge hands them to Cain's link, and the sealed
// parcel the link makes of them for his added devices. The second sealed page (sealed.ts), at /mail on the Worker.
//
// A matter is one thing owed, however many emails it runs over. What leaves the house, sealed for his own devices and
// read by nobody else, the site's host included, is only what is named here: the sender's name, the newest email's
// subject, and one line the judge wrote. Never an address, an email's text, a link, an attachment's name or a
// mailbox's own id. The subject is the sender's own words, so it is kept out of every log, alarm and error, here and at
// the sender: a problem names a field and a place. The page sends nothing to anyone and changes no mail; it only shows.
import { isLine as oneLine, isPlainObject } from "./canonical";
import { bodyBytes, dayAt, isDay, isMoment, open, seal, type Road, type Sealed } from "./sealed";

export const MAIL_V = 1;
export const PURPOSE_MAIL = "heycain-mail";
export const ITEMS_MAX = 40; // past it the least pressing stay home, counted in `more`
export const KEY_LENGTH = 22;
export const MORE_MAX = 9999;
export const WHAT_MAX = 90;
export const WHO_MAX = 60;
export const SUBJECT_MAX = 120;
// One size for every list, full or empty, so the host can't count his matters. Forty matters in plain letters fit; a
// list that doesn't (long lines in wide characters) is no list: fitMail, below, is how every sender shortens one.
export const MAIL_BYTES_MAX = 24 * 1024;
export const MAIL_PARCEL_MAX = 48 * 1024;

export const WAITING = ["person", "office", "account"] as const; // who waits
export const IF_NOTHING = ["keeps_waiting", "lapses", "costs", "unknown"] as const; // what happens if he does nothing
export const STATES = ["replied", "archived", "left"] as const; // what the mailbox showed since
export const WHYS = ["reply", "mail", "day"] as const; // why it left by itself: his reply, a later email, its last day passed
export const STOPS = ["limit", "mailbox", "off"] as const; // why the reading stopped

// Every day is "2027-01-05", at home (`tz`); every moment UTC to the second.
export interface Matter {
  k: string; // names this matter in this list and the next ones. An opaque key minted at home and never the mailbox's own: 16 random
  // bytes, or the first 16 of an HMAC of the mailbox's id under a key that stays home, as base64url (22 characters).
  // A thread id or a message number is not that shape, and is refused
  what: string; // the one plain line of what he has to do. The judge wrote it: text to show, never his words, never a link
  who: string; // the sender's name as the mailbox shows it, never an address
  w: (typeof WAITING)[number];
  n: (typeof IF_NOTHING)[number];
  since: string; // the day its first email came
  by?: string; // its last day, when it has one. It may be before `since`: a last notice for a day already gone
  subj?: string; // the newest email's subject as the sender wrote it, one line: how he knows the mail and finds it in his
  // mail app. Left out by the sender when it carries a link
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
  more: number; // open matters that didn't fit and stayed home, at most MORE_MAX
}
const MAIL_FIELDS = ["v", "made", "tz", "read", "stop", "items", "more"] as const;
const MATTER_FIELDS = ["k", "what", "who", "w", "n", "since", "by", "subj", "u", "f", "st", "on", "why"] as const;

// Text from outside reaches the page, which shows it as plain text. Refused in every line: a character that hides,
// reorders or says nothing (every format and control character, the line and paragraph separators, the variation
// selectors and the fillers that draw as nothing). Refused in the line and the subject: anything that reads as a link
// (a scheme, mailto:, tel:, sms:, www., a bare site name such as example.com, which also catches a short link).
// Refused in the name: an at sign, a scheme, www., and a site name with a path; a bare site name may be a sender's name.
const HIDDEN = /[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const SCHEME = /:\/\/|(?:mailto|tel|sms):|www\./iu;
const LINK = new RegExp(`${SCHEME.source}|(?:^|[^\\p{L}\\p{N}])(?:[\\p{L}\\p{N}-]+\\.)+\\p{L}{2,}(?![\\p{L}\\p{N}])`, "iu");
const NAME_LINK = new RegExp(`[@\\uFF20\\uFE6B]|${SCHEME.source}|\\.\\p{L}{2,}/`, "iu");
const isLine = (v: unknown, max: number): v is string => oneLine(v, max) && !HIDDEN.test(v);
const isWhat = (v: unknown): v is string => isLine(v, WHAT_MAX) && !LINK.test(v);
const isWho = (v: unknown): v is string => isLine(v, WHO_MAX) && !NAME_LINK.test(v);
const isSubject = (v: unknown): v is string => isLine(v, SUBJECT_MAX) && !LINK.test(v);
const among = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
function matterProblem(m: unknown, last: string): string | null {
  if (!isPlainObject(m)) return "not a matter";
  if (typeof m.k !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(m.k)) return `k: not a key of ${KEY_LENGTH} characters minted at home`;
  if (!isWhat(m.what)) return `what: not one plain line of at most ${WHAT_MAX} characters`;
  if (!isWho(m.who)) return `who: not a name of at most ${WHO_MAX} characters`;
  if (!among(WAITING, m.w)) return "w: not someone who can wait";
  if (!among(IF_NOTHING, m.n)) return "n: not something that can happen";
  if (!isDay(m.since) || m.since > last) return "since: not a day up to the day it was made";
  if (m.by !== undefined && !isDay(m.by)) return "by: not a day";
  if (m.subj !== undefined && !isSubject(m.subj)) return `subj: not one plain line of at most ${SUBJECT_MAX} characters`;
  for (const k of ["u", "f"] as const) if (m[k] !== undefined && m[k] !== true) return `${k}: not true or left out`;
  if (m.st === undefined ? m.on !== undefined : !among(STATES, m.st) || !isDay(m.on) || m.on > last || m.on < m.since) return "st, on: not a state with its day, or neither";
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
  if (!Number.isSafeInteger(d.more) || (d.more as number) < 0 || (d.more as number) > MORE_MAX) return "more: not a count";
  const keys = new Set<unknown>();
  const last = day(d.made);
  for (const [i, m] of d.items.entries()) {
    const p = matterProblem(m, last);
    if (p) return `items[${i}]: ${p}`;
    if (keys.has(m.k)) return `items[${i}]: a key twice`;
    keys.add(m.k);
  }
  return mailBytes({ ...d, items: d.items }) > MAIL_BYTES_MAX ? `items: over ${MAIL_BYTES_MAX} bytes as sealed` : null;
}

// Only the fields named above, at both levels: what the link seals, so a field nobody decided on never leaves the
// house. Call it on a list mailProblem passed.
export function onlyKnown(d: MailOwed): MailOwed {
  const pick = <T extends object>(o: T, fields: readonly (keyof T)[]): T => Object.fromEntries(fields.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]])) as T;
  return { ...pick(d, MAIL_FIELDS), items: d.items.map((m) => pick(m, MATTER_FIELDS)) };
}

// The size a list has when sealed: its known fields only, as onlyKnown leaves them.
const named = (o: object, fields: readonly string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => fields.includes(k)));
const mailBytes = (d: { items: object[] }) => bodyBytes({ ...named(d, MAIL_FIELDS), items: d.items.map((m) => named(m, MATTER_FIELDS)) }).length;

// What the page shows in place of a line or a name that can't be shown as it came.
export const WHAT_UNSAID = "A mail needs you";
export const WHO_UNSAID = "Name not shown";
// How every sender makes each matter's text fit to show, so one odd mail never refuses the whole list: hidden
// characters are taken out and each line cut to its length; a subject that still can't be shown (a link in it) is left
// out; a name or a line that still can't is replaced by fixed words, and the matter stays. Nothing else is touched:
// what is left wrong is the sender's own fault, and mailProblem names it by field. Run it before fitMail.
export function cleanMail(d: MailOwed): MailOwed {
  if (!isPlainObject(d) || !Array.isArray(d.items)) return d;
  const plain = (v: unknown, max: number) => (typeof v === "string" ? Array.from(v.replace(new RegExp(HIDDEN.source, "gu"), "")).slice(0, max).join("").trim() : v);
  const items = d.items.map((m) => {
    if (!isPlainObject(m)) return m;
    const [what, who, subj] = [plain(m.what, WHAT_MAX), plain(m.who, WHO_MAX), plain(m.subj, SUBJECT_MAX)];
    const { subj: _, ...rest } = m;
    return { ...rest, what: isWhat(what) ? what : WHAT_UNSAID, who: isWho(who) ? who : WHO_UNSAID, ...(isSubject(subj) ? { subj } : {}) };
  });
  return { ...d, items };
}
// How every sender makes a list fit: at most ITEMS_MAX matters and MAIL_BYTES_MAX bytes, the least pressing (the end)
// left home and counted in `more` when still open. A list mailProblem passes but for its size comes back passing.
export function fitMail(d: MailOwed): MailOwed {
  const out = { ...d, items: [...d.items] };
  while (out.items.length > ITEMS_MAX || (out.items.length > 0 && mailBytes(out) > MAIL_BYTES_MAX)) if (out.items.pop()?.st !== "left") out.more = Math.min(MORE_MAX, out.more + 1);
  return out;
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
// A list is cleaned and fitted here, so a sender can't forget to. What it still refuses is thrown with a field and a
// place only (mailProblem): the sender turns that into an alarm naming the field, and the page shows the last list's age.
export const sealMail = (inboxPriv: CryptoKey, list: MailOwed, boxes: Record<string, string>, n = Date.now()) => seal(MAIL, inboxPriv, fitMail(cleanMail(list)), boxes, n);
export const openMail = (boxPriv: CryptoKey, inbox: string, device: string, p: MailParcel) => open(MAIL, boxPriv, inbox, device, p);
