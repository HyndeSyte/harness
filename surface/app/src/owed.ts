// The mail he owes someone, the parts that are plain functions: the list (surface/shared/mail.ts) as the lines the
// page draws, what its titles say, and the calm line when the reading is behind. It only shows: nothing here sends
// anything or changes a mail. Every sentence about what happens is fixed words picked by the judge's answer; the one
// line the judge wrote (`what`) is shown as text and nothing more. Nothing here ever says nothing is waiting unless
// the mail was read lately, and then only of his Gmail, which is all that is read. A count includes what stayed home,
// and says "at least" when home stopped counting.
import { MORE_MAX, type MailOwed, type Matter } from "../../shared/mail";
import { late, longDay, plusDays, todayAt } from "./calendar";
import { madeWhen, oneTime, word } from "./time";

// The most matters shown before the fold. The rest are one tap away, never hidden behind a number he can't open.
export const SHOWN = 3;
// A link that opens one mail in his mail app. None is proven to land there, so there is no button: he finds it by its
// subject and sender. Set this, and each opened matter gets "Open the mail".
export const OPEN_MAIL: ((m: Matter) => string) | null = null;
export const FOOT = "Your Gmail only. Not texts, apps or work mail.";
const BEHIND_MS = 2 * 3_600_000;

export interface Sorted {
  first: Matter[]; // most pressing, in the sender's order
  wait: Matter[]; // behind the fold
  unsure: Matter[]; // the judge can't tell: lower, and never on Home
  left: Matter[]; // gone by themselves lately
}
export function sorted(list: MailOwed): Sorted {
  const open = list.items.filter((m) => m.st !== "left");
  const sure = open.filter((m) => !m.u);
  const first = sure.filter((m) => !m.f).slice(0, SHOWN);
  return { first, wait: sure.filter((m) => !first.includes(m)), unsure: open.filter((m) => m.u), left: list.items.filter((m) => m.st === "left") };
}

// A day said from today, at home: "today", "tomorrow", "Friday" inside a week either way, else "January 31".
export function dayWord(day: string, today: string): string {
  const n = Math.round((Date.parse(day) - Date.parse(today)) / 86_400_000);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return Math.abs(n) < 7 ? longDay(day).split(",")[0] : longDay(day).split(", ")[1];
}
const THEN: Record<Matter["n"], string> = { keeps_waiting: "", lapses: ", then it lapses", costs: ", then it costs more", unknown: "" };
const LEFT: Record<Matter["n"], string> = { keeps_waiting: "keeps waiting", lapses: "lapses if left", costs: "costs more if left", unknown: "" };
// Its last day and what follows, when it has one.
export const byLine = (m: Matter, today: string): string | null =>
  !m.by ? null : m.by < today ? `Its last day was ${dayWord(m.by, today)}` : `Last day ${dayWord(m.by, today)}${m.u ? "" : THEN[m.n]}`;
// Who waits and since when, and what the mailbox has shown since.
export function whoLine(m: Matter, today: string): string {
  const since = m.since === today ? "new today" : `since ${dayWord(m.since, today)}`;
  const after = m.st === "replied" ? `you replied ${dayWord(m.on ?? today, today)}, still open` : m.st === "archived" ? "archived, not answered" : m.u ? "not clear if anyone is waiting" : m.by ? "" : LEFT[m.n];
  return [m.who, since, after].filter(Boolean).join(" · ");
}
// How to find it in his own mail app.
export const findLine = (m: Matter) => (m.subj ? `Find it in your mail: “${m.subj}”, from ${m.who}.` : `Find it in your mail under ${m.who}.`);
const WHY = { reply: "You replied", mail: "A later email settled it", day: "Its last day passed" } as const;
export const leftLine = (m: Matter, today: string) => `${m.what}. ${WHY[m.why ?? "mail"]} ${dayWord(m.on ?? today, today)}.`;
// A line as a screen reader says it, in one go.
export const spoken = (m: Matter, today: string, first = false) => [first ? "First" : null, m.what, byLine(m, today), whoLine(m, today)].filter(Boolean).join(". ");

// --- how far the reading got --------------------------------------------------------------------------------

// When the mail was read, or NaN when that is missing, unreadable or later than the list itself.
const readAt = (list: MailOwed) => {
  const t = Date.parse(list.read ?? "");
  return t <= Date.parse(list.made) ? t : NaN;
};
const upTo = (list: MailOwed, now: Date) => (list.read && !Number.isNaN(readAt(list)) ? oneTime(madeWhen(list.read, now).replace(/^(at|on) /, "")) : null);
const unread = (list: MailOwed) => (list.read ? "It isn't known when your mail was last read" : "Your mail hasn't been read yet");
// Whether the list may be missing mail: the reading stopped, never began, or was over two hours ago, by the clock now.
export const behind = (list: MailOwed, now: Date) => !!list.stop || !(now.getTime() - readAt(list) <= BEHIND_MS);
// Nothing in it is said as true now: the copy is over an hour old, or the reading is behind.
export const doubtful = (list: MailOwed, now: Date) => behind(list, now) || late(list, now);
const STOPPED = { limit: "The check stopped at this month's spending limit.", mailbox: "Home can't reach your mailbox right now.", off: "The check is switched off." } as const;
// Said in full, on the page, when the reading is behind: what stopped, since when, and what that means.
export function readLines(list: MailOwed, now: Date): string[] {
  const t = upTo(list, now);
  return [
    behind(list, now) && (t ? `Your mail hasn't been read since ${t}. Newer mail isn't in this list.` : `${unread(list)}.`),
    list.stop && STOPPED[list.stop],
    list.more > 0 && `${list.more === 1 ? "One more is" : `${list.more}${list.more >= MORE_MAX ? " or more" : " more"} are`} kept at home and not shown here.`,
  ].filter((l): l is string => !!l);
}

// Said only of the mail that was read: his Gmail, and nothing else.
export const NONE = "Nothing in your Gmail is waiting on you";
const atLeast = (list: MailOwed) => (list.more >= MORE_MAX ? "at least " : "");
const things = (n: number) => (n === 1 ? "One thing waits" : `${word(n)[0].toUpperCase()}${word(n).slice(1)} things wait`);
export function heading(list: MailOwed, now: Date): string {
  const t = upTo(list, now);
  const { first, wait, unsure } = sorted(list);
  const n = first.length + wait.length;
  if (doubtful(list, now)) return t ? `Mail you owe, as of ${t}` : "Mail you owe";
  return n + list.more ? `${atLeast(list)}${things(n + list.more)} on you`.replace(/^at least (.)/, (_, c: string) => `At least ${c.toLowerCase()}`) : unsure.length ? "Nothing clear in your Gmail is waiting on you" : NONE;
}
export const sub = (list: MailOwed, now: Date) => [longDay(todayAt(list, now)), doubtful(list, now) ? null : `mail read to ${upTo(list, now)}`].filter(Boolean).join(" · ");

// --- Home's one row -----------------------------------------------------------------------------------------

// What this device has shown him, so the row is a card only when something is new. It changes with any matter coming,
// going or changing state, with how many stayed home, and each day while a last day is within three days. Kept on this
// device only (src/owed-live.ts). With the fold closed, one in it is left out unless an earlier look (`before`) had it, so
// Home doesn't call it seen. One that stepped back has had its say, and is never what keeps Home loud.
const entry = (m: Matter) => `${m.k}:${m.by ?? ""}:${m.st ?? ""}`;
const had = (seen: string | null, m: Matter) => !!seen?.split("|").includes(entry(m));
export function mark(list: MailOwed, now: Date, folded = false, before: string | null = null): string {
  const today = todayAt(list, now);
  const { first, wait } = sorted(list);
  const open = [...first, ...wait];
  const near = open.some((m) => m.by && m.by <= plusDays(today, 3));
  const shown = open.filter((m) => !folded || first.includes(m) || m.f || had(before, m));
  return [...shown.map(entry), `more:${list.more}`, near ? today : ""].join("|");
}
export interface HomeRow {
  card: boolean; // a row with a title, or one quiet line
  link: boolean; // whether there is anything on the page to go to
  title: string;
  line?: string;
}
// The list was here or on its way, and can't be shown now: Home says so quietly instead of saying nothing.
export const AWAY: HomeRow = { card: false, link: true, title: "The list of your mail isn't here right now." };
// One row, never more, naming one sender and never a bare count. With no list on this device Home says nothing.
export function homeRow(list: MailOwed, now: Date, seen: string | null): HomeRow {
  const today = todayAt(list, now);
  const t = upTo(list, now);
  const { first, wait, unsure } = sorted(list);
  const open = [...first, ...wait];
  if (doubtful(list, now)) return { card: true, link: true, title: t ? `Mail not read since ${t}` : unread(list), line: "Newer mail may be missing from the list." };
  const read = `Read to ${t}.`;
  const count = open.length + list.more;
  if (!open.length && list.more) return { card: true, link: true, title: "Mail is waiting on you", line: `${atLeast(list)}${list.more} kept at home and not shown here. ${read}`.replace(/^a/, "A") };
  if (!open.length) return { card: false, link: unsure.length > 0, title: unsure.length ? `Gmail: nothing clear is waiting. ${unsure.length} might need you.` : `${NONE}. ${read}` };
  if (seen === mark(list, now)) return { card: false, link: true, title: `Gmail: ${atLeast(list)}${count === 1 ? "one" : word(count)} still waiting, nothing new.` };
  // The most pressing he hasn't been shown; the first of all when what is new is a day come near or a count.
  const top = open.find((m) => !m.f && !had(seen, m)) ?? open[0];
  const why = top.by && top.by <= plusDays(today, 3) ? `${byLine(top, today)}.` : top.since === today ? "New today." : top.since <= plusDays(today, -7) ? "Waiting a week." : null;
  const rest = count - 1;
  return { card: true, link: true, title: `Mail: ${top.who} is waiting`, line: [why, rest ? `${list.more >= MORE_MAX ? `At least ${rest}` : rest === 1 ? "One" : rest} more waiting.` : null, read].filter(Boolean).join(" ") };
}
