// The exporter: reads the record's open list and writes a surface-safe, signed snapshot.
// Nothing here is written by an agent at display time: it only copies typed cells and
// drops what must never leave the house. It fails closed: no private terms, no snapshot.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import {
  APP_ID,
  cutCodePoints,
  isIsoTime,
  isPlainObject,
  isRevision,
  PURPOSE_SNAPSHOT,
  type Revision,
  isLine,
  itemProblem,
  REVISION_FIELDS,
  SIGNED_FIELDS_V3,
  themesProblem,
  THREAD_FIELDS,
  toBase64,
  answersProblem,
  canonical,
  devicesProblem,
  fromBase64,
  signedBytesOf,
  signedFieldsOf,
  wellFormed,
  type KeyEntry,
  type WellFormed,
  isCount,
  laterProblem,
  offerProblem,
  overdueProblem,
  pendingProblem,
  waitingProblem,
} from "../shared/canonical";
import { COPY_KINDS, discordLink, FIXED_LINES, HELD_LINES, heldLine, isRunId, isSnowflake, noticeLine, recordedLine, RECORDS_COPY_FORMAT, SIGNED_FIELDS_V5, SNAPSHOT_VERSION_5, WAITING_FIELDS, WAITING_GENERIC, WAITING_MAX, WAITING_TEXT_MAX, type RecordedNotices, type SignedV5, type SnapshotV5, type Waiting } from "../shared/v5";
import { BROWSERS, SYSTEMS } from "../shared/answer";
import { keyIdOf, PHASES, STATES, WHO, type Verdict, type Phase, type Signed, type Snapshot, type State, type Thread, type Who } from "../shared/snapshot";
import {
  AREAS,
  ITEM_FIELDS,
  LINE_MAX,
  MOVES,
  SIGNED_FIELDS_V4,
  SNAPSHOT_VERSION_4,
  THEME_FIELDS,
  THEMES,
  TITLE_MAX as PLAIN_TITLE_MAX,
  type Area,
  type Item,
  type Move,
  type SignedV4,
  type SnapshotV4,
  type Theme,
  type ThemeCount,
} from "../shared/v4";
import { LINK_RECORDS } from "./link-records";
import {
  CHOICE_FIELDS,
  DEVICE_FIELDS,
  ANSWER_RESULT_FIELDS,
  LABEL_MAX,
  OFFER_FIELDS,
  PENDING_FIELDS,
  SIGNED_FIELDS_V6,
  SNAPSHOT_VERSION_6,
  WAITING_FIELDS_V6,
  WHY_MAX,
  type AnswerResult,
  type Choice,
  type DeviceRow,
  type Offer,
  type Pending,
  type SiteFile,
} from "../shared/v6";
import { SEALED_FIELDS, TALK_FIELDS, talkProblem, WRAP_FIELDS, type SealedEntry, type Talk } from "../shared/talk";
import { SIGNED_FIELDS_V7, SNAPSHOT_VERSION_7 } from "../shared/v7";
import { LATE_FIELDS, LATER_FIELDS, LATER_ROW_FIELDS, OVERDUE_FIELDS, SIGNED_FIELDS_V8, SNAPSHOT_VERSION_8, type Later, type LaterRow, type Overdue } from "../shared/v8";

// The version the exporter builds (main): 4, the plain lines (state/surface.md). The version 3 pipeline
// below (threadOf, buildSnapshotV3, sanitise and the word lists) is no longer run by main; it stays,
// with its tests, until the first version 4 upload has replaced the live version 3 snapshot, and goes
// in a later change.
export const SNAPSHOT_VERSION_3 = 3;

export const TITLE_MAX = 140;
export const STEP_MAX = 200;

// --- the privacy policy -------------------------------------------------------------------

// Generic stems that leave a row out whole, each with its token-boundary rule (STEM_RULES below).
// The owner's config adds more (exclude_stems, each a prefix stem); it can't take these away.
//
// The two rules. Before a stem there is never a letter, digit or underscore (so "after" doesn't hold
// "er" and "define" doesn't hold "fine"). Then:
// - prefix: any word starting with the stem ("bank" catches "banking", "therap" catches "therapist");
// - word: the stem is the whole word, or the stem with one of its listed endings, with no letter,
//   digit or underscore after ("lab" catches "lab" and "labs", never "label" or "labor").
// A stem of two words ("urgent care") matches any run of spaces between them.
export type StemRule = { stem: string; mode: "prefix" } | { stem: string; mode: "word"; endings: string[] };
const prefix = (...stems: string[]): StemRule[] => stems.map((stem) => ({ stem, mode: "prefix" }));
const word = (stem: string, ...endings: string[]): StemRule => ({ stem, mode: "word", endings });
export const STEM_RULES: readonly StemRule[] = [
  ...prefix("money", "financ", "debt", "bank", "budget", "paid", "owed", "invoice", "rent", "loan", "mortgage", "credit"),
  ...prefix("salar", "insur", "refund", "health", "therap", "doctor", "appointment", "surgery"),
  ...prefix("psychiatr", "dentist", "dental", "orthodont", "periodont", "endodont", "denture", "tooth", "teeth"),
  ...prefix("prescri", "clinic", "pharmac", "medic", "diagnos", "price", "quote", "deposit", "venmo"),
  ...prefix("symptom", "vaccin", "pregnan", "allerg", "counsel", "refill", "biopsy", "chemo", "cancer", "rehab"),
  ...prefix("physio", "results", "urgent care", "injur", "zelle", "cheque", "tuition", "blood", "dosag", "cardiol", "ptsd"),
  word("pay", "s", "ing", "ment", "ments", "ee", "er", "roll", "check", "checks", "pal", "able", "out", "day", "slip"),
  word("irs"), word("pt"), word("gp", "s"), word("mri", "s"), word("er"), word("rx"), word("meds"),
  word("tax", "es", "ed", "ing", "able", "ation"), word("card", "s"), word("fee", "s"), word("cost", "s", "ing", "ly"),
  word("cash", "ed", "es", "ing", "back"), word("owe", "s", "d"), word("owing"), word("scan", "s", "ned", "ning", "ner"),
  word("pill", "s"), word("dose", "s", "d"), word("sick", "ness", "er", "est", "ly"),
  word("lab", "s", "work"), word("fine", "s", "d"), word("check", "s", "ed", "ing", "book", "books", "up", "ups"),
  word("wire", "s", "d"), word("ticket", "s", "ed", "ing"),
  // Eighth round: prefix stems that matched ordinary words ("hospitality", "billion", "billow",
  // "billiards", "mentality") are words with their endings listed. "doctor" stays a prefix on purpose:
  // "doctoral" and "doctorate" are close enough to leave a row out.
  word("hospital", "s", "ised", "ized", "isation", "ization"), word("bill", "s", "ed", "ing", "ings", "able"),
  word("mental", "ly"),
];
// The stems alone, in the order above.
export const DEFAULT_STEMS: readonly string[] = STEM_RULES.map((r) => r.stem);

// --- one normal form ----------------------------------------------------------------------

// Every check reads text in one form: NFKC (so a full-width or styled letter is the plain one)
// with the invisible formatting characters taken out (zero-width spaces and joiners, bidi
// controls, soft hyphens: Unicode's format class). The strippers and the name replacement run on
// this same text, and it is what is exported.
// One exception (eighth round): the ellipsis "…" is kept as it is, not made "...", so the ellipsis a
// cut ends in survives sanitising again, and sanitise is idempotent (a cut text sanitised again is
// itself, never cut a second time at a different place).
const INVISIBLE = /\p{Cf}/gu;
export function normalise(text: string): string {
  return text
    .split("\u2026")
    .map((part) => part.normalize("NFKC"))
    .join("\u2026")
    .replace(INVISIBLE, "");
}

// For matching only: the normal form, case-folded, with accents taken off, so "Jünîper" is
// matched by the term "Juniper" and "MÓRGAN" by the name "Morgan".
export function fold(text: string): string {
  return normalise(text).normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase();
}

// Money in any form leaves the row out: a currency symbol anywhere, an ISO currency code next to
// a number ("USD 40", "40 EUR"), or a number with a currency word ("40 dollars", "5 quid").
const CURRENCY_SYMBOL = /\p{Sc}/u;
const ISO_CODES =
  "USD|EUR|GBP|AUD|NZD|CAD|JPY|CHF|CNY|RMB|HKD|SGD|INR|SEK|NOK|DKK|ISK|PLN|CZK|HUF|RON|BGN|ZAR|BRL|MXN|KRW|TRY|RUB|UAH|ILS|AED|SAR|QAR|THB|IDR|MYR|PHP|VND|TWD|ARS|CLP|COP|PEN|NGN|KES|EGP|PKR|BDT|BTC|ETH|USDT|USDC";
const ISO_AMOUNT = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${ISO_CODES})\\s?\\d|\\d\\s?(?:${ISO_CODES})(?![\\p{L}\\p{N}_])`,
  "u",
);
const NUMBER = String.raw`(?:\d[\d,.]*|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|few|couple of)`;
const CURRENCY_WORD = String.raw`(?:dollars?|bucks?|euros?|pounds?|quid|cents?|pence|penny|pennies|yen|yuan|renminbi|rupees?|francs?|kron(?:a|or|e|er)|zloty|pesos?|rand|reais|grand|sterling)`;
const AMOUNT = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])${NUMBER}\s*(?:k|m|bn|hundred|thousand|million|billion)?\s*${CURRENCY_WORD}(?![\p{L}\p{N}_])`,
  "u",
);
// A run of four or more digits that is not part of a date (YYYY-MM-DD, M/D/YYYY, or a year alone,
// 1900 to 2099) leaves the row out: a card's last four, an account or a reference number. A record
// code (one to three letters then digits, like P1040) is not such a run.
const DATE_ISO = /(?<!\p{Nd})\d{4}-\d{2}-\d{2}(?!\p{Nd})/gu;
const DATE_SLASH = /(?<!\p{Nd})\d{1,2}\/\d{1,2}\/\d{4}(?!\p{Nd})/gu;
const CODE_TOKEN = /(?<![\p{L}\p{N}_])\p{L}{1,3}\p{Nd}{1,5}(?![\p{L}\p{N}_])/gu;
const DIGIT_RUN = /\p{Nd}{4,}/gu;
export function namesLongNumber(text: string): boolean {
  const t = normalise(text).replace(DATE_ISO, " ").replace(DATE_SLASH, " ").replace(CODE_TOKEN, " ");
  for (const m of t.matchAll(DIGIT_RUN)) {
    const run = m[0];
    const year = /^\d{4}$/.test(run) && Number(run) >= 1900 && Number(run) <= 2099;
    if (!year) return true;
  }
  return false;
}

// The common currency codes in lower case too ("40 usd", "eur 12"); the rest only in capitals, since
// several are words in lower case ("try 3", "php 8").
const ISO_LOWER = "usd|eur|gbp|aud|nzd|cad|chf|jpy|inr|btc|eth";
const ISO_AMOUNT_LOWER = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${ISO_LOWER})\\s?\\d|\\d\\s?(?:${ISO_LOWER})(?![\\p{L}\\p{N}_])`,
  "u",
);
export function namesMoney(text: string): boolean {
  const n = normalise(text);
  const f = fold(text);
  return CURRENCY_SYMBOL.test(n) || ISO_AMOUNT.test(n) || ISO_AMOUNT_LOWER.test(f) || AMOUNT.test(f);
}

// Account shapes leave the row out: an IBAN (two letters, two check digits, then groups of letters
// and digits, spaced or not, with at least six digits in all; any case, so a typed lower-case one
// counts), a card number (13 to 19 digits, single spaces or hyphens allowed between them), a UK sort
// code (12-34-56) when an account word is in the same cell or it is not shaped like a date, and the
// words that name an account number (acct, a/c, IBAN, BSB, ABA, routing number, sort code, account no
// or number), a number glued to them ("acct42") included. Every pattern is case-insensitive.
const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![\p{L}\p{N}])/giu;
const CARD = /(?<![\p{N}])\d(?:[ -]?\d){12,18}(?![\p{N}])/u;
const SORT_CODE = /(?<![\p{N}-])(\d{2})-(\d{2})-(\d{2})(?![\p{N}-])/giu;
const ACCOUNT_WORD = /(?<![\p{L}\p{N}_])(?:acct|a\/c|iban|bsb|aba|routing\s+(?:no|num|number)|sort\s+code|account\s+(?:no|num|number|#))(?![\p{L}_])/iu;
// A two-two-two digit group shaped like a date: day then month (DD-MM-YY), month then day (MM-DD-YY),
// or a year pair then month then day (YY-MM-DD).
export function dateShaped(a: number, b: number, c: number): boolean {
  const day = (x: number) => x >= 1 && x <= 31;
  const month = (x: number) => x >= 1 && x <= 12;
  return (day(a) && month(b)) || (month(a) && day(b)) || (month(b) && day(c));
}
export function namesAccount(text: string): boolean {
  const n = normalise(text);
  for (const m of n.matchAll(IBAN)) if ((m[0].match(/\d/g) ?? []).length >= 6) return true;
  const cue = ACCOUNT_WORD.test(fold(text));
  if (cue || CARD.test(n)) return true;
  for (const m of n.matchAll(SORT_CODE)) if (!dateShaped(Number(m[1]), Number(m[2]), Number(m[3]))) return true;
  return false;
}

// Who the owner is called in the record. The code knows only the role word; the owner's own
// name comes from config (owner_names).
export const DEFAULT_OWNER_NAMES = ["owner", "the owner"];

// Capitalised words that may stay in an exported text (see properNounGate): the bundled common
// English words (common-words.txt: function words, pronouns, common verbs, weekdays and months, no
// names) and these. The owner's config adds product and place words (allow_words).
export const DEFAULT_ALLOW_WORDS = ["I", "OK"];
// Months and weekdays: a capitalised one stays only next to a number or a date ("May 5", "on 3 June",
// "Friday 2026-11-20"), since several are names too (May, June, April, August).
export const CALENDAR_WORDS = [
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
];
// The words the exported text itself puts in: the name and identifier replacements.
const OUTPUT_WORDS = ["you", "your", "someone", "someone's", "link", "email", "address", "phone", "number", "item"];
// The letters a number carries in a date or a time ("3rd", "20th", "10am"): known right after a
// digit, since the unknown-word check now looks those letters up (eighth round).
const NUMBER_SUFFIXES = ["st", "nd", "rd", "th", "am", "pm"];
export function parseWordList(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}
// Words that are also given names or surnames (name-words.txt): never on the common list, whatever
// common-words.txt says, so a capitalised one is gated like any name. Its [common] section is the
// ones that are ordinary words too: known in lower case. Its [names] section is unknown in lower case.
export function parseNameWords(text: string): { all: Set<string>; common: Set<string> } {
  const all = new Set<string>();
  const common = new Set<string>();
  let section = "";
  for (const line of parseWordList(text)) {
    const m = /^\[(names|common)\]$/.exec(line);
    if (m) {
      section = m[1];
      continue;
    }
    if (!section) throw new Error("name-words.txt: a word before the first [names] or [common] line");
    for (const w of line.split(/\s+/).filter(Boolean)) {
      all.add(w);
      if (section === "common") common.add(w);
    }
  }
  return { all, common };
}
const NAME_LISTS = parseNameWords(readFileSync(join(import.meta.dir, "name-words.txt"), "utf8"));
export const NAME_WORDS: ReadonlySet<string> = NAME_LISTS.all;
export const NAME_WORDS_COMMON: ReadonlySet<string> = NAME_LISTS.common;
export const COMMON_WORDS_FILE: readonly string[] = parseWordList(readFileSync(join(import.meta.dir, "common-words.txt"), "utf8")).flatMap(
  (l) => l.split(/\s+/).filter(Boolean),
);
export const COMMON_WORDS: readonly string[] = COMMON_WORDS_FILE.filter(
  (w) => !NAME_WORDS.has(w.toLowerCase()) && !CALENDAR_WORDS.includes(w.toLowerCase()),
);
// The lower-case allow list (Cain 0.21.0): SCOWL's common English words, vendored as vocabulary.txt (its
// header names the source and licence; tools/build-vocabulary.ts builds it). Lower case only: a
// capitalised word is still judged by common-words.txt and allow_words alone.
export const VOCABULARY_WORDS: readonly string[] = parseWordList(readFileSync(join(import.meta.dir, "vocabulary.txt"), "utf8")).filter(
  (w) => /^[a-z]+$/.test(w) && !NAME_WORDS.has(w) && !CALENDAR_WORDS.includes(w),
);
// The denylist (tenth round, follow-up 3): words that are names only ([names]), and the months and
// weekdays. None is ever an allow word; the signer refuses a capitalised one but a month or weekday
// beside a parsed date.
export const DENIED_WORDS: ReadonlySet<string> = new Set([...[...NAME_WORDS].filter((w) => !NAME_WORDS_COMMON.has(w)), ...CALENDAR_WORDS]);
// Abbreviations with full stops the gate reads as one word: times of day.
const DOTTED_WORDS = ["a.m.", "p.m."];

export interface Policy {
  terms: RegExp[];
  stems: RegExp;
  // Only the stems the owner's config adds (exclude_stems), or null: version 4's plain lines are
  // written for him and checked by lines-check, so the generic stems don't apply to them (Dane, Dec 3:
  // his money and health items show on his signed-in site); his own added stems still do.
  ownStems: RegExp | null;
  // Every word that classifies a row as the owner's: the role words and the configured names.
  owners: string[];
  // The owner's configured names only, replaced by "you" in every exported text.
  ownerNames: string[];
  // Other people's names (config `names`), replaced by "someone" in every exported text.
  names: string[];
  // The only areas exported (config `areas`), folded; any other is "other".
  areas: string[];
  // Capitalised words that may stay (COMMON_WORDS, DEFAULT_ALLOW_WORDS and config `allow_words`), folded.
  allowWords: Set<string>;
  // Every word a lower-case or uncased token may be without being listed as unknown: the allow
  // words, the months and weekdays, name-words.txt's [common] section, and the words the exporter
  // itself puts in. Folded.
  vocabulary: Set<string>;
  // The same without vocabulary.txt (Cain 0.21.0): a word known only through that large list is counted.
  baseVocabulary?: Set<string>;
}

export interface ExporterConfig {
  owner_names?: string[];
  names?: string[];
  exclude_stems?: string[];
  areas?: string[];
  allow_words?: string[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole word, Unicode-aware: no letter, digit or underscore on either side.
const wholeWord = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, "iu");

// A re: term that could backtrack without bound is refused at load: a quantified group that
// itself holds a quantifier ("(a+)+", "(\w*x)*"), or a backreference. Returns a reason, or null.
export function riskyPattern(body: string): string | null {
  if (/\\(?:[1-9]|k<)/.test(body)) return "a backreference";
  // One frame per open group: whether a quantifier (*, + or {n,...}) or an alternation is inside it.
  type Frame = { quant: boolean; alt: boolean };
  const stack: Frame[] = [{ quant: false, alt: false }];
  const top = () => stack[stack.length - 1];
  const quantAt = (i: number) => body[i] === "*" || body[i] === "+" || (body[i] === "{" && /^\{\d*,?\d*\}/.test(body.slice(i)));
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "[") {
      // Skip the class, escapes included.
      for (i++; i < body.length && body[i] !== "]"; i++) if (body[i] === "\\") i++;
      continue;
    }
    if (c === "(") stack.push({ quant: false, alt: false });
    else if (c === "|") top().alt = true;
    else if (c === ")") {
      const inner = stack.length > 1 ? stack.pop()! : { quant: false, alt: false };
      if (quantAt(i + 1)) {
        if (inner.quant) return "a quantifier inside a quantified group";
        if (inner.alt) return "an alternation inside a quantified group";
      }
      if (inner.quant || quantAt(i + 1)) top().quant = true;
    } else if (quantAt(i)) top().quant = true;
  }
  return null;
}

// The owner's private terms file: one term a line, `re:` for a regular expression, `#` for a
// note line. Every term matches case-insensitive and as a whole word, and is compiled here, at
// load. A file with no terms, or a term that doesn't compile or could backtrack without bound,
// is refused (by line number, never the term): the exporter fails closed.
export function parseTerms(text: string, where = "the private terms file"): RegExp[] {
  return parseTermList(text, where).terms;
}

// The terms. A plain term longer than PLAIN_TERM_MAX characters is refused (no record cell is that
// long and still exported: cells are capped at MATCH_SPAN).
export const PLAIN_TERM_MAX = 2000;
export function parseTermList(text: string, where = "the private terms file"): { terms: RegExp[] } {
  const terms: RegExp[] = [];
  text.replace(/\r\n/g, "\n").split("\n").forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    if (t.startsWith("re:")) {
      const body = t.slice(3).trim();
      if (!body) throw new Error(`${where}:${i + 1}: an empty re: term`);
      let re: RegExp;
      try {
        // The body alone first: wrapped, "[x" or "a)|(b" could compile into something else.
        new RegExp(body, "iu");
        re = wholeWord(body);
      } catch {
        throw new Error(`${where}:${i + 1}: not a valid regular expression`);
      }
      const risky = riskyPattern(body);
      if (risky) throw new Error(`${where}:${i + 1}: a regular expression with ${risky} (it could run without bound)`);
      terms.push(re);
    } else {
      // The term as written, and folded when that differs (an accented term matches plain text).
      const len = Math.max(t.length, fold(t).length);
      if (len > PLAIN_TERM_MAX) throw new Error(`${where}:${i + 1}: a term longer than ${PLAIN_TERM_MAX} characters`);
      terms.push(wholeWord(escapeRe(t)));
      if (fold(t) !== t.toLowerCase()) terms.push(wholeWord(escapeRe(fold(t))));
    }
  });
  if (!terms.length) throw new Error(`${where} has no terms, so nothing is exported`);
  return { terms };
}

// The terms the owner's assistant added (Cain 0.21.0, --added-terms): their own file, parsed only as
// plain private terms. Each line is plain words (letters, spaces, ' and -, 2 to 48 characters); no note,
// no `re:` and no section header, so nothing there can change how the owner's own file is read. Any
// other line, or a file over ADDED_TERMS_MAX bytes, refuses (by line number): the exporter fails
// closed. An empty file adds nothing.
export const ADDED_TERM_RE = /^[A-Za-z][A-Za-z' -]{1,47}$/;
export const ADDED_TERMS_MAX = 64 * 1024;
export function parseAddedTerms(text: string, where = "the added terms file"): RegExp[] {
  if (Buffer.byteLength(text) > ADDED_TERMS_MAX) throw new Error(`${where} is over ${ADDED_TERMS_MAX} bytes`);
  const terms: RegExp[] = [];
  text.replace(/\r\n/g, "\n").split("\n").forEach((line, i) => {
    const t = line.trim();
    if (!t) return;
    if (!ADDED_TERM_RE.test(t)) throw new Error(`${where}:${i + 1}: not a plain term`);
    terms.push(wholeWord(escapeRe(t)));
  });
  return terms;
}

const list = (v: unknown, name: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`config: ${name} must be a list of words`);
  return (v as string[]).map((x) => x.trim()).filter(Boolean);
};
const envList = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);

// The config: a JSON file (--config) and/or SURFACE_OWNER_NAMES, SURFACE_NAMES and
// SURFACE_EXCLUDE_STEMS (comma-separated). Both add to the generic defaults.
export function makePolicy(termsText: string, config: ExporterConfig = {}, env: Record<string, string | undefined> = {}, addedText?: string): Policy {
  const extra = [...list(config.exclude_stems, "exclude_stems"), ...envList(env.SURFACE_EXCLUDE_STEMS)];
  // The role words are never name parts ("the" would otherwise become "you" everywhere).
  const ownerNames = [...list(config.owner_names, "owner_names"), ...envList(env.SURFACE_OWNER_NAMES)].filter(
    (n) => !DEFAULT_OWNER_NAMES.includes(fold(n)),
  );
  const names = [...list(config.names, "names"), ...envList(env.SURFACE_NAMES)];
  const areas = list(config.areas, "areas").map(fold);
  // Tenth round (follow-up 3): the denylist. A word that is only a name (name-words.txt's [names]) or a
  // month or weekday is never on the allow list, whatever the config's allow_words says: a capitalised
  // one is always gated (a month or weekday stays only beside a parsed date).
  const allow = [...COMMON_WORDS, ...DEFAULT_ALLOW_WORDS, ...DOTTED_WORDS, ...list(config.allow_words, "allow_words")]
    .map(fold)
    .filter((w) => !DENIED_WORDS.has(w));
  const { terms } = parseTermList(termsText);
  if (addedText !== undefined) terms.push(...parseAddedTerms(addedText));
  const base = [...allow, ...CALENDAR_WORDS, ...OUTPUT_WORDS, ...NAME_WORDS_COMMON];
  return {
    terms,
    stems: stemPattern([...STEM_RULES, ...extra.map((stem): StemRule => ({ stem, mode: "prefix" }))]),
    ownStems: extra.length ? stemPattern(extra.map((stem): StemRule => ({ stem, mode: "prefix" }))) : null,
    owners: [...DEFAULT_OWNER_NAMES, ...ownerNames].map(fold),
    ownerNames,
    names,
    areas,
    allowWords: new Set(allow),
    vocabulary: new Set([...base, ...VOCABULARY_WORDS]),
    baseVocabulary: new Set(base),
  };
}

// The stems' one pattern, each by its rule (STEM_RULES above), matched on the folded text. A stem of
// more than one word matches any run of spaces between its words.
export function stemPattern(rules: readonly StemRule[]): RegExp {
  const body = (x: string) => fold(x).split(/\s+/).map(escapeRe).join("\\s+");
  const alts = rules.map((r) =>
    r.mode === "prefix"
      ? body(r.stem)
      : `${body(r.stem)}(?:${r.endings.map(escapeRe).join("|")})?(?![\\p{L}\\p{N}_])`,
  );
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts.map((a) => `(?:${a})`).join("|")})`, "iu");
}

// The config's own checks, before anything is read, written or sent. Returns a one-line reason,
// or null. The owner must be named for real (the role words alone don't count), and `names` must
// be there (an empty list is allowed: no one else is named in the record).
export function configProblem(config: unknown, env: Record<string, string | undefined> = {}): string | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return "the config is not a JSON object";
  const c = config as ExporterConfig;
  try {
    for (const k of ["owner_names", "names", "exclude_stems", "areas", "allow_words"] as const) list(c[k], k);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  if (!("names" in c)) return 'config: "names" is missing (an empty list is allowed)';
  // The areas are the fixed list area names come from: plain folder words only.
  if (list(c.areas, "areas").some((a) => !/^[a-z0-9][a-z0-9_-]*$/.test(fold(a)) || fold(a) === "other"))
    return "config: an area must be a plain folder name (letters, digits, - or _), and not \"other\"";
  const owners = [...list(c.owner_names, "owner_names"), ...envList(env.SURFACE_OWNER_NAMES)].filter(
    (n) => !DEFAULT_OWNER_NAMES.includes(fold(n)),
  );
  if (!owners.length) return "config: no owner name (owner_names, or SURFACE_OWNER_NAMES); the role words alone don't count";
  return null;
}

// A word, with any parts joined to it by a hyphen or an apostrophe ("Vale-Smith", "O'Neill",
// "Robin's"): one token, so a name joined to another word goes whole.
const TOKEN = /[\p{L}\p{M}\p{N}_]+(?:[-'\u2019][\p{L}\p{M}\p{N}_]+)*/gu;
const partsOf = (names: string[]) =>
  new Set(names.flatMap((n) => fold(n).split(/[\s\-'\u2019]+/)).filter(Boolean));

// Names never leave. After a row is classified, each part of a configured name (first, last) is
// replaced on its own, whole word, any case and any accent: the owner's become "you" ("your" for
// "<name>'s"), everyone else's "someone" ("someone's"). A word joined to a name part by a hyphen
// or an apostrophe goes with it, so a double name is one "someone", never "someone-X"; a full
// name written out ("Morgan Vale") is one "someone" too. A name inside a longer word is left.
export function replaceNames(text: string, policy: Pick<Policy, "ownerNames" | "names">): string {
  const owner = partsOf(policy.ownerNames);
  const other = partsOf(policy.names);
  // Placeholders first, so the runs of a full name can be joined.
  const [YOU, YOUR, SOME, SOMES] = ["\u0001", "\u0002", "\u0003", "\u0004"];
  const out = text.replace(/[\u0001-\u0004]/g, "").replace(TOKEN, (tok) => {
    let parts = tok.split(/[-'\u2019]/);
    let poss = false;
    if (parts.length > 1 && /['\u2019][sS]$/.test(tok)) {
      parts = parts.slice(0, -1);
      poss = true;
    }
    const f = parts.map(fold);
    if (f.some((p) => other.has(p))) return poss ? SOMES : SOME;
    if (f.some((p) => owner.has(p))) return poss ? YOUR : YOU;
    return tok;
  });
  return out
    .replace(/\u0003(?:\s+\u0003)*(?:\s+\u0004)?|\u0004/g, (m) => (m.endsWith(SOMES) ? "someone's" : "someone"))
    .replace(/\u0001(?:\s+\u0001)*(?:\s+\u0002)?|\u0002/g, (m) => (m.endsWith(YOUR) ? "your" : "you"));
}

// --- the gate's words ------------------------------------------------------------------------

// The gate's tokens: runs of Unicode letters (with their combining marks), joined by an apostrophe or
// a hyphen ("O'Neill", "Vale-Smith", "don't"), or a run of initials ("J.R.R.", "a.m."). Digits,
// underscores and every other character split tokens.
const GATE_TOKEN = /(?:\p{L}\.){2,}|\p{L}[\p{L}\p{M}]*(?:['\u2019-]\p{L}[\p{L}\p{M}]*)*/gu;
// Apostrophe forms taken off before a lookup: the possessive ('s, and a bare ' after s), and the
// contractions 'd, 'll, 're, 've, 'm and n't.
const CONTRACTED: Record<string, string> = { "can't": "can", "won't": "will", "shan't": "shall", "ain't": "am" };

export interface GateToken {
  text: string;
  at: number;
  end: number;
  // Starts with a capital (an all-caps word included).
  capital: boolean;
  // A possessive ('s, or ' after s).
  possessive: boolean;
  // A run of initials, or one capital letter on its own.
  initials: boolean;
  // A letter run that touches a digit ("v2", "x86", "2nd").
  touchesDigit: boolean;
  // The whole run of letters and digits around it is a record-code form (CODE_TOKEN's shape: one to
  // three letters, then one to five digits, nothing else: "v2", "x86", "p40"). Only such a token is
  // exempt from the unknown-word check; any other token touching a digit is looked up by its letters.
  codeForm: boolean;
  // The forms looked up, folded: the token, then without its possessive or contraction.
  forms: string[];
}

// The whole run of letters, marks, digits and underscores that holds text[at, end).
const RUN_CHAR = /[\p{L}\p{M}\p{N}_]/u;
function wordRun(text: string, at: number, end: number): string {
  let a = at;
  let e = end;
  while (a > 0 && RUN_CHAR.test(text[a - 1])) a--;
  while (e < text.length && RUN_CHAR.test(text[e])) e++;
  return text.slice(a, e);
}
const CODE_WHOLE = /^\p{L}{1,3}\p{Nd}{1,5}$/u;

export function gateTokens(text: string): GateToken[] {
  const out: GateToken[] = [];
  for (const m of text.matchAll(GATE_TOKEN)) {
    const tok = m[0];
    const at = m.index!;
    const end = at + tok.length;
    const f = fold(tok).replace(/\u2019/g, "'");
    const forms = [f];
    let possessive = false;
    if (CONTRACTED[f]) forms.push(CONTRACTED[f]);
    else if (/'s$/.test(f)) {
      forms.push(f.slice(0, -2));
      possessive = true;
    } else if (/s'$/.test(f)) {
      forms.push(f.slice(0, -1));
      possessive = true;
    } else if (/n't$/.test(f)) forms.push(f.slice(0, -3));
    else if (/'(?:d|ll|re|ve|m)$/.test(f)) forms.push(f.replace(/'(?:d|ll|re|ve|m)$/, ""));
    // A bare trailing apostrophe after s ("James' car") was not taken by the token pattern: it is
    // taken here, so the whole possessive is replaced.
    let stop = end;
    if (!possessive && /s$/i.test(tok) && /^['\u2019](?![\p{L}])/u.test(text.slice(end))) {
      possessive = true;
      stop = end + 1;
    }
    out.push({
      text: text.slice(at, stop),
      at,
      end: stop,
      capital: /^\p{Lu}/u.test(tok),
      possessive,
      initials: /^(?:\p{L}\.){2,}$/u.test(tok) || /^\p{Lu}$/u.test(tok),
      touchesDigit: /\p{N}/u.test(text[at - 1] ?? "") || /\p{N}/u.test(text[end] ?? ""),
      codeForm: CODE_WHOLE.test(wordRun(text, at, end)),
      forms,
    });
  }
  return out;
}

// A word is known when any of its forms, or every part of its hyphenated form, is in the set.
function knownIn(t: GateToken, set: Set<string>): boolean {
  if (t.forms.some((f) => set.has(f))) return true;
  const last = t.forms[t.forms.length - 1];
  const parts = last.split("-");
  return parts.length > 1 && parts.every((p) => set.has(p));
}

// Titles before a name, and words that put a person after them: a month or weekday after one of
// these is a name, whatever number follows ("ask May 5 questions", "Mr. June 3").
export const HONORIFICS = ["mr", "mrs", "ms", "mx", "miss", "dr", "prof", "sir", "dame"];
export const PERSON_CUES = [
  "ask", "asks", "asked", "tell", "tells", "told", "call", "calls", "called", "text", "texts", "texted",
  "email", "emails", "emailed", "message", "messaged", "ping", "pinged", "meet", "meets", "met", "thank",
  "thanks", "remind", "reminded", "with", "from", "dear", "hi", "hey", "cc",
];

// The proper-noun gate: in an exported text, every capitalised word (an all-caps one included), at
// the start of a sentence or not, becomes "someone" (its possessive "someone's") unless it is on the
// allow list (the bundled common words, DEFAULT_ALLOW_WORDS and config allow_words), looked up with
// its possessive or contraction taken off. A hyphenated word stays only when the whole of it, or each
// part, is on the list. A run of initials ("J.R.R.") is one word, and a lone capital other than "I"
// and "A" is an initial. A month or weekday stays only next to a number or a date, and only when no
// other name signal is there: a possessive, a title or a person cue before it, or a gated or
// replaced name next to it. It runs on the case-preserved normal form; a lower-case or uncased name
// is caught only by the names list, the terms file and the unknown-word check. Returns the text and
// the words it replaced.
export function properNounGate(text: string, allow: Set<string>): { text: string; words: string[] } {
  const tokens = gateTokens(text);
  // First every word but the months and weekdays, then those, which read their neighbours.
  const gated = tokens.map((t) => {
    if (!t.capital) return false;
    if (knownIn(t, allow)) return false;
    if (t.initials) return true;
    if (!t.possessive && CALENDAR_WORDS.includes(t.forms[t.forms.length - 1])) return null;
    return true;
  });
  tokens.forEach((t, i) => {
    if (gated[i] !== null) return;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const near = (o: GateToken | undefined, j: number) =>
      !!o && (gated[j] === true || o.forms.some((f) => f === "someone" || f === "someone's"));
    const signal =
      (!!prev && (HONORIFICS.includes(prev.forms[0]) || PERSON_CUES.includes(prev.forms[0]))) ||
      near(prev, i - 1) || near(next, i + 1);
    gated[i] = signal || !nextToNumber(text, t.at, t.text.length);
  });
  const words: string[] = [];
  let out = "";
  let last = 0;
  tokens.forEach((t, i) => {
    if (!gated[i]) return;
    words.push(t.text);
    out += text.slice(last, t.at) + (t.possessive ? "someone's" : "someone");
    last = t.end;
  });
  return { text: out + text.slice(last), words };
}

// A date right before ("3 May", "the 3rd of May", "2026-11-20, Friday") or right after ("May 5",
// "June 2026", "Friday, the 20th", "Friday 2026-11-20") a word at text[at, at + len). Tenth round
// (follow-up 3): only a parsed date counts: a day of the month, 1 to 31 (with its ordinal or not), a
// year from 1900 to 2099, or a whole ISO date that is a real day; "May 45" or "May 5000" is no date.
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?`;
const YEAR = String.raw`(?:19|20)\d\d`;
const ISO_DAY = String.raw`(\d{4})-(\d{2})-(\d{2})`;
const realIsoDay = (y: string, m: string, d: string) => {
  const t = Date.parse(`${y}-${m}-${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === `${y}-${m}-${d}`;
};
const BEFORE_DAY = new RegExp(String.raw`(?<![\p{N}\p{L}.\/-])${DAY}(?:\s+of)?[\s,]*$`, "iu");
const BEFORE_ISO = new RegExp(String.raw`(?<![\p{N}])${ISO_DAY}[\s,]*$`, "u");
const AFTER_DAY = new RegExp(String.raw`^[\s,]*(?:the\s+)?${DAY}(?![\p{N}\p{L}]|[.:\/-]\p{N})`, "iu");
const AFTER_YEAR = new RegExp(String.raw`^[\s,]*${YEAR}(?![\p{N}\p{L}]|[.:\/-]\p{N})`, "u");
const AFTER_ISO = new RegExp(String.raw`^[\s,]*${ISO_DAY}(?![\p{N}])`, "u");
export function nextToNumber(text: string, at: number, len: number): boolean {
  const before = text.slice(Math.max(0, at - 40), at);
  const after = text.slice(at + len, at + len + 40);
  if (BEFORE_DAY.test(before) || AFTER_DAY.test(after) || AFTER_YEAR.test(after)) return true;
  const b = BEFORE_ISO.exec(before);
  if (b && realIsoDay(b[1], b[2], b[3])) return true;
  const a = AFTER_ISO.exec(after);
  return !!a && realIsoDay(a[1], a[2], a[3]);
}

// The plain forms a lower-case word may be an inflection of, for the unknown-word check only (never
// for the capitalised allow list): "brings" is "bring", "carried" is "carry", "fixing" is "fix",
// "stopped" is "stop".
export function inflections(w: string): string[] {
  const out: string[] = [];
  const add = (x: string) => x.length >= 2 && out.push(x);
  if (/ies$/.test(w)) add(w.slice(0, -3) + "y");
  if (/ied$/.test(w)) add(w.slice(0, -3) + "y");
  if (/es$/.test(w)) add(w.slice(0, -2));
  if (/s$/.test(w) && !/ss$/.test(w)) add(w.slice(0, -1));
  if (/ed$/.test(w)) add(w.slice(0, -2)), add(w.slice(0, -1));
  if (/ing$/.test(w)) add(w.slice(0, -3)), add(w.slice(0, -3) + "e");
  if (/([b-df-hj-np-tv-z])\1(?:ed|ing)$/.test(w)) add(w.replace(/([b-df-hj-np-tv-z])\1(?:ed|ing)$/, "$1"));
  return out;
}

// What the unknown-word check found in a text: words not in the vocabulary (lower-case or uncased,
// looked up with their possessive or contraction taken off; any of them, in any free-text field, makes
// the signer refuse, whatever the flags), and words known only as name-words.txt's [common] words
// (reported, not a failure). A token touching a digit is looked up by its letters ("2nd" by "nd"),
// unless the whole run is a record-code form ("v2", "x86").
export function unknownTokens(text: string, vocabulary: Set<string>): string[] {
  return wordCheck(text, vocabulary).unknown;
}
export function wordCheck(text: string, vocabulary: Set<string>, base?: Set<string>): { unknown: string[]; nameLike: string[]; vocabOnly: string[] } {
  const unknown: string[] = [];
  const nameLike: string[] = [];
  // Known only through vocabulary.txt (base given: the vocabulary without it).
  const vocabOnly: string[] = [];
  const known = (t: GateToken, set: Set<string>) => knownIn(t, set) || inflections(t.forms[t.forms.length - 1]).some((f) => set.has(f));
  for (const t of gateTokens(text)) {
    if (t.capital || t.codeForm) continue;
    if (/\p{Nd}/u.test(text[t.at - 1] ?? "") && NUMBER_SUFFIXES.includes(t.forms[0])) continue;
    if (!known(t, vocabulary)) unknown.push(t.text);
    else {
      if (t.forms.some((f) => NAME_WORDS_COMMON.has(f))) nameLike.push(t.text);
      if (base && !known(t, base)) vocabOnly.push(t.text);
    }
  }
  return { unknown, nameLike, vocabOnly };
}

// The private marker: a `#private` tag anywhere in the row, or a Private column whose cell is
// yes, y, true, x or private. It is final: such a row never exports.
const PRIVATE_TAG = /(?<![\p{L}\p{N}_])#private(?![\p{L}\p{N}_])/iu;
export function markedPrivate(cells: Record<string, string>, raw: string): boolean {
  if (PRIVATE_TAG.test(raw)) return true;
  const col = (cells["private"] ?? "").trim().toLowerCase();
  return ["yes", "y", "true", "x", "private"].includes(col);
}

// A row is left out when any text, in its normal form and folded, has a stem, a private term, money,
// an account shape or a long number in it. A text longer than MATCH_SPAN (in its normal form or
// folded) fails closed: it is left out. Every check runs over the whole cell, never in chunks.
export function isExcluded(policy: Policy, ...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => {
    if (!t) return false;
    if (oversize(t)) return true;
    const n = normalise(t);
    const f = fold(t);
    return (
      policy.stems.test(f) ||
      policy.terms.some((re) => re.test(n) || re.test(f)) ||
      namesMoney(t) ||
      namesAccount(t) ||
      namesLongNumber(t)
    );
  });
}

// Version 4's gate on the plain cells: everything isExcluded checks except the generic stems (only the
// owner's own added stems): the private terms, money amounts, account shapes and long numbers.
export function isPlainExcluded(policy: Policy, ...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => {
    if (!t) return false;
    if (oversize(t)) return true;
    const n = normalise(t);
    const f = fold(t);
    return (
      (policy.ownStems !== null && policy.ownStems.test(f)) ||
      policy.terms.some((re) => re.test(n) || re.test(f)) ||
      namesMoney(t) ||
      namesAccount(t) ||
      namesLongNumber(t)
    );
  });
}

// Every cell is capped: a cell longer than this, in its normal form or folded, is left out whole and
// named as a warning, so every term and pattern runs over at most this many characters, whole.
export const MATCH_SPAN = 4000;
export const oversize = (t: string) => normalise(t).length > MATCH_SPAN || fold(t).length > MATCH_SPAN;

// --- strippers ----------------------------------------------------------------------------

const URL_RE = /\b(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>()|]+/gi;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
// A run of digits and separators with at least nine digits, not a date.
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d[\d\s.-]{6,}\d/g;
const STREET_SUFFIX =
  "Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Way|Place|Pl|Terrace|Crescent|Close|Parade|Highway|Hwy";
const ADDRESS_RE = new RegExp(
  String.raw`\b\d{1,5}[A-Za-z]?(?:\s+[A-Z][A-Za-z'-]*){1,4}\s+(?:${STREET_SUFFIX})\b`,
  "g",
);
// A record code: one to three capitals then digits, like P40.
const CODE_RE = /\b[A-Z]{1,3}\d{1,5}\b/g;

function digits(s: string): number {
  return (s.match(/\d/g) || []).length;
}

export function strip(text: string): string {
  let out = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // markdown links keep their text
    .replace(/[`*_]{1,3}([^`*_]+)[`*_]{1,3}/g, "$1")
    .replace(URL_RE, "a link")
    .replace(EMAIL_RE, "an email address")
    .replace(PHONE_RE, (m) => (digits(m) >= 9 && !/\d{4}-\d{2}-\d{2}/.test(m) ? "a phone number" : m))
    .replace(ADDRESS_RE, "an address")
    .replace(CODE_RE, "another item");
  return out.replace(/\s+/g, " ").trim();
}

// --- small text helpers -------------------------------------------------------------------

// A sentence never ends after these (with or without the full stop): "waiting on Mr. Vale".
export const ABBREVIATIONS = ["mr", "mrs", "ms", "dr", "st"];
export function firstSentence(text: string, max: number): string {
  const t = text.trim();
  const end = /[.!?](?=\s|$)/g;
  let cut = t.length;
  for (const m of t.matchAll(end)) {
    const word = t.slice(0, m.index).match(/[\p{L}]+$/u)?.[0] ?? "";
    if (m[0] === "." && ABBREVIATIONS.includes(word.toLowerCase())) continue;
    cut = m.index! + 1;
    break;
  }
  return cutCodePoints(t.slice(0, cut).trim(), max);
}

function empty(cell: string | undefined): boolean {
  const c = (cell ?? "").trim();
  return c === "" || c === "-" || c === "—" || c === "–" || /^n\/?a$/i.test(c) || /^none$/i.test(c);
}

// --- markdown tables ----------------------------------------------------------------------

function splitRow(line: string): string[] {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|") && !l.endsWith("\\|")) l = l.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < l.length; i++) {
    if (l[i] === "\\" && l[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (l[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += l[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isSeparator = (cells: string[]) => cells.every((c) => /^:?-{2,}:?$/.test(c));

export interface TableRow {
  cells: Record<string, string>; // keyed by header name, lowercased
  line: number; // 1-based line in the file
  raw: string;
}

export interface Table {
  header: string[];
  rows: TableRow[];
}

// Every table in the text.
export function tables(text: string): Table[] {
  const out: Table[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trim().startsWith("|") && i + 1 < lines.length && isSeparator(splitRow(lines[i + 1]))) {
      const header = splitRow(lines[i]).map((h) => h.toLowerCase());
      const rows: TableRow[] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = splitRow(lines[i]);
        const row: Record<string, string> = {};
        header.forEach((h, k) => (row[h] = cells[k] ?? ""));
        rows.push({ cells: row, line: i + 1, raw: lines[i] });
        i++;
      }
      out.push({ header, rows });
    } else i++;
  }
  return out;
}

const OPEN_COLUMNS = ["id", "item", "who", "next step", "waits for", "done when", "since"];

export interface OpenRow {
  id: string;
  item: string;
  who: string;
  next: string;
  waits: string | null;
  done_when: string;
  since: string;
  line: number;
  cells: Record<string, string>;
  raw: string;
}

const ID_RE = /^[A-Za-z]{1,3}\d+$/;

// The open table: the first one carrying every open column (the Done table has a Done column instead).
export function openTable(pending: string): Table {
  const t = tables(pending).find((tb) => OPEN_COLUMNS.every((c) => tb.header.includes(c)));
  if (!t) throw new Error("PENDING.md has no open table with columns " + OPEN_COLUMNS.join(", "));
  return t;
}

export function toOpenRow(r: TableRow): OpenRow {
  const c = r.cells;
  return {
    id: c["id"].trim(),
    item: c["item"],
    who: c["who"].trim(),
    next: c["next step"],
    waits: empty(c["waits for"]) ? null : c["waits for"],
    done_when: c["done when"],
    since: c["since"].trim(),
    line: r.line,
    cells: c,
    raw: r.raw,
  };
}

// The open rows with a well-formed id (the others are reported by buildSnapshot).
export function openRows(pending: string): OpenRow[] {
  return openTable(pending).rows.filter((r) => ID_RE.test(r.cells["id"].trim())).map(toOpenRow);
}

// --- holds and notes ----------------------------------------------------------------------

export interface Hold {
  holder?: string;
  for?: string;
  branches?: string[];
  job?: string;
  taken?: string;
  renewed?: string;
}

// Where the exporter reads the record's files from: the checkout on disk, or (ninth round) the tree of
// the one commit the revision names, so what is signed is that commit's content whatever happens to
// the checkout meanwhile. Paths are relative to the record, with forward slashes ("state/PENDING.md").
export interface RecordSource {
  read(rel: string): string | undefined;
}
export function diskSource(record: string): RecordSource {
  return {
    read(rel) {
      const p = join(record, ...rel.split("/"));
      return existsSync(p) ? readFileSync(p, "utf8") : undefined;
    },
  };
}
// Every file under state/ in the commit's tree, read once (git ls-tree, then git cat-file --batch),
// kept in memory: a later change to the checkout, its index or its branch changes nothing read.
export function treeSource(record: string, commit: string): RecordSource {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error("treeSource: not a commit hash");
  const opts = { stdio: ["pipe", "pipe", "ignore"] as ("pipe" | "ignore")[], timeout: 30_000, maxBuffer: 256 * 1024 * 1024, env: gitEnv() };
  const listing = execFileSync("git", gitArgs(record, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", "state"]), { ...opts, encoding: "utf8" });
  const blobs: { path: string; hash: string }[] = [];
  for (const entry of listing.split("\0")) {
    if (!entry) continue;
    // Follow-up 2: only regular files (100644, 100755); a link (120000) or a submodule (160000) under
    // state/ refuses the whole read.
    const m = /^(100644|100755) blob ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (!m) throw new Error("treeSource: state/ holds something other than regular files (a link or a submodule)");
    blobs.push({ hash: m[2], path: m[3] });
  }
  const files = new Map<string, string>();
  if (blobs.length) {
    const out = execFileSync("git", gitArgs(record, ["cat-file", "--batch"]), { ...opts, input: blobs.map((b) => b.hash).join("\n") + "\n" });
    let at = 0;
    for (const b of blobs) {
      const nl = out.indexOf(10, at);
      const head = out.subarray(at, nl).toString("utf8").split(" ");
      if (head[0] !== b.hash || head[1] !== "blob") throw new Error("treeSource: git cat-file gave another object");
      const size = Number(head[2]);
      files.set(b.path, out.subarray(nl + 1, nl + 1 + size).toString("utf8"));
      at = nl + 1 + size + 1;
    }
  }
  return { read: (rel) => files.get(rel) };
}

export function readHolds(source: RecordSource): Record<string, Hold> {
  const text = source.read("state/holds.json");
  if (text === undefined) return {};
  const data = JSON.parse(text);
  return data && typeof data === "object" ? data : {};
}

export function noteTimes(source: RecordSource, id: string): string[] {
  const text = source.read(`state/notes/${id}.md`);
  if (text === undefined) return [];
  const times: string[] = [];
  for (const t of tables(text))
    for (const r of t.rows) if (r.cells["when"]) times.push(r.cells["when"].trim());
  return times;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MS = 24 * 60 * 60 * 1000;

// A record time. The open list's Since cell is a day with no year ("Nov 15"), which Date.parse reads
// as 2001; such a day is placed in the latest year that puts it no more than a day after `now`. A full ISO day or time is read as written.
export function toTime(s: string | undefined, now: number = Date.now()): number | null {
  if (!s) return null;
  const v = s.trim();
  const m = v.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2})$/);
  if (m) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    const day = Number(m[2]);
    if (month < 0 || day < 1 || day > 31) return null;
    const year = new Date(now).getUTCFullYear();
    // Next year first (a clock ahead of UTC on Dec 31 reading "Jan 1"), back four years so Feb 29 always lands.
    for (let y = year + 1; y >= year - 4; y--) {
      const t = Date.UTC(y, month, day);
      if (new Date(t).getUTCDate() !== day) continue;
      if (t <= now + DAY_MS) return t;
    }
    return null;
  }
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00:00Z" : v);
  return Number.isNaN(t) ? null : t;
}

// --- one row to one thread ----------------------------------------------------------------

const isOwner = (cell: string, owners: string[]) => owners.includes(fold(cell).trim());
const namesOwner = (s: string | null, owners: string[]) =>
  !!s && owners.some((o) => wholeWord(escapeRe(o) + "(?:['\u2019]s)?").test(fold(s)));

// The assistant's own Who cell; any other person is "someone".
const ASSISTANT = ["cain", "the assistant", "assistant"];

// Who has it, as one of the fixed words in WHO; never the Who cell itself.
export function whoOf(row: OpenRow, hold: Hold | undefined, owners: string[] = DEFAULT_OWNER_NAMES): Who {
  const cell = fold(row.who).trim();
  if (hold?.job) return "a build job";
  if (isOwner(cell, owners)) return "you";
  if (cell === "at his pc") return "at his PC";
  if (cell.startsWith("laptop") || hold?.holder?.startsWith("laptop:")) return "a laptop session";
  if (cell === "build") return "a build job";
  if (ASSISTANT.includes(cell)) return "the assistant";
  return "someone";
}

export function stateOf(row: OpenRow, hold: Hold | undefined, owners: string[] = DEFAULT_OWNER_NAMES): State {
  if (hold?.job) return "running";
  if (isOwner(row.who, owners) || namesOwner(row.waits, owners)) return "waiting on you";
  if (fold(row.who).trim() === "at his pc") return "at his PC";
  return "moving";
}

// --- the roadmap's phase -------------------------------------------------------------------

// A row untouched for longer than this (its Since cell, at the snapshot's made_at) is Later. The same
// 14 days after which the app writes a row's age in words.
export const LATER_AFTER_MS = 14 * 24 * 60 * 60_000;
const ROW_CODE = /(?<![\p{L}\p{N}_])[A-Za-z]{1,3}\d+(?![\p{L}\p{N}_])/gu;

// The record codes a row's Next step and Waits for cells name, other than its own: what it is queued
// behind, when another open row has that code.
export function codesNamed(row: OpenRow): string[] {
  const text = normalise([row.next, row.waits ?? ""].join(" "));
  return [...text.matchAll(ROW_CODE)].map((m) => m[0].toUpperCase()).filter((c) => c !== row.id.toUpperCase());
}

// Where a row sits on the roadmap, from its own cells and the holds file only, never from free text
// written for display (surface/README.md, The roadmap). In order:
// - in motion: the holds file names it (a holder or a job is on it), or someone other than the
//   assistant has it (the owner, a build, a laptop session, at his PC, another person), or it waits
//   on the owner (its state is "waiting on you");
// - later: its Next step or Waits for names another row of the open table (it is queued behind that
//   row), or its Since is more than 14 days before the snapshot's made_at;
// - next: every other row: the assistant's, free to start, in the open table's order.
export function phaseOf(
  row: OpenRow,
  hold: Hold | undefined,
  openIds: ReadonlySet<string>,
  madeAt: number,
  owners: string[] = DEFAULT_OWNER_NAMES,
): Phase {
  if (hold) return "in motion";
  if (whoOf(row, hold, owners) !== "the assistant") return "in motion";
  if (stateOf(row, hold, owners) === "waiting on you") return "in motion";
  if (codesNamed(row).some((c) => openIds.has(c))) return "later";
  const since = toTime(row.since, madeAt);
  if (since !== null && madeAt - since > LATER_AFTER_MS) return "later";
  return "next";
}

// The area: the project folder the Item names, only when it passes the same checks as the cells
// (the private marker, the stems and terms, money) and is on the config's `areas` list; any other
// folder, or none, is "other". The name exported is the list's own entry, never the record's text:
// area names come from that fixed list.
export function areaOf(item: string, policy?: Policy): GatedText {
  const m = normalise(item).match(/\bprojects\/([A-Za-z0-9][A-Za-z0-9_-]*)/);
  if (!m || !policy) return gateArea("other", policy);
  const folder = m[1];
  // A folder name that is itself an identifier (a code, a number) is not shown.
  if (strip(folder) !== folder || /^[a-z]{1,3}\d+$/i.test(folder) || /\d{3,}/.test(folder)) return gateArea("other", policy);
  if (PRIVATE_TAG.test(folder) || isExcluded(policy, folder, folder.replace(/[-_]+/g, " "))) return gateArea("other", policy);
  const f = fold(folder);
  const listed = policy.areas.find((a) => a === f);
  return gateArea(listed ?? "other", policy);
}

// --- one sanitise pipeline, and the gated type ------------------------------------------------

// Every string the exporter signs is a GatedText, made only here: free text through sanitise, the
// rest from fixed lists or checked shapes. The brand is a compile-time aid only; what holds at run
// time is checkSigned below, which signSnapshot runs on every call: it walks the whole object against
// a closed schema and checks every string again.
declare const GATED: unique symbol;
export type GatedText = string & { readonly [GATED]: true };
function mark(s: string): GatedText {
  return s as GatedText;
}

// A record code for the id field, checked against its shape.
export function gateId(id: string): GatedText {
  if (!ID_RE.test(id)) throw new Error("gateId: not a record code");
  return mark(id);
}
// A time, as the ISO form of a Date.
export function gateTime(ms: number): GatedText {
  return mark(new Date(ms).toISOString());
}
// One of the fixed words: a who, a state, a phase, the app or the purpose; and version 4's areas, moves
// and themes (shared/v4.ts).
const FIXED: readonly string[] = [...WHO, ...STATES, ...PHASES, APP_ID, PURPOSE_SNAPSHOT, ...AREAS, ...MOVES, ...THEMES];
export function gateFixed<T extends string>(word: T): T & GatedText {
  if (!FIXED.includes(word)) throw new Error("gateFixed: not a fixed word");
  return mark(word) as T & GatedText;
}
// An area: "other" or an entry of the config's areas list.
export function gateArea(area: string, policy?: Pick<Policy, "areas">): GatedText {
  if (area !== "other" && !policy?.areas.includes(area)) throw new Error("gateArea: not on the areas list");
  return mark(area);
}
// The record's revision: a commit hash and the policy digest, checked against their shapes.
export function gateRevision(seq: number, commit: string, policy: string): { seq: number; commit: GatedText; policy: GatedText } {
  const r = { seq, commit, policy };
  if (!isRevision(r)) throw new Error("gateRevision: not a revision");
  return { seq, commit: mark(commit), policy: mark(policy) };
}

export type TextField = "title" | "step" | "waits_for" | "outcome";

// The one pipeline for free text: the normal form, identifiers stripped, every configured name
// replaced, cut to the first sentence when capped, the proper-noun gate, and the cap again (a
// replaced word is longer than most). Returns the text, what the gate replaced, the lower-case or
// uncased words it doesn't know, and the lower-case words known only as name-words.
export function sanitise(
  raw: string,
  policy: Policy,
  max?: number,
): { text: GatedText; capitalised: string[]; unknown: string[]; nameLike: string[]; vocabOnly: string[] } {
  const named = replaceNames(strip(normalise(raw)), policy);
  const g = properNounGate(max ? firstSentence(named, max) : named, policy.allowWords);
  const text = max ? cutCodePoints(g.text, max) : g.text;
  const words = wordCheck(text, policy.vocabulary, policy.baseVocabulary);
  return { text: mark(text), capitalised: g.words, unknown: words.unknown, nameLike: words.nameLike, vocabOnly: words.vocabOnly };
}

// A free text's problem at signing, or null: sanitise is run again on it, under this policy and with
// this field's own cap, and must return it unchanged; and it must hold no lower-case or uncased word
// outside the vocabulary. There is no shortcut: no remembered set of texts, whatever made the string.
function freeTextProblem(v: unknown, policy: Policy, max?: number): string | null {
  if (typeof v !== "string") return "a string that did not pass the sanitise pipeline";
  let again: ReturnType<typeof sanitise>;
  try {
    again = sanitise(v, policy, max);
  } catch {
    return "a string that did not pass the sanitise pipeline";
  }
  if (again.text !== v) return "a string that did not pass the sanitise pipeline";
  if (again.unknown.length) return "an unknown lower-case or uncased word (not in the word list)";
  // Ninth round: the signer's own checks, beside the round trip. A capitalised word passes only on a
  // list (capitalProblem), and the row gates run again on the text itself: a bare digit run, an
  // amount, an account shape, a stem or a private term is refused whatever made the string.
  if (capitalProblem(v, policy)) return "a capitalised word on no word list (not an allowed word, a date's month or day, or a name replacement)";
  if (isExcluded(policy, v)) return "a number, an amount, an account shape, a stem or a private term";
  return null;
}

// The words the name replacement writes, in any case: "you", "your", "someone", "someone's".
const REPLACEMENT_WORDS = new Set(["you", "your", "someone", "someone's"]);

// Ninth round: every capitalised token in a signed text is checked on its own, not only through the
// sanitise round trip. One passes only when its lower-case form is on a word list (the allow words:
// the bundled common words, I and OK, a.m. and p.m., and the config's allow_words), or it is a month
// or weekday the gate keeps as a date (next to a number, no name signal), or it is a word the name
// replacement writes. Anything else (an unknown word, a name word like "Will" or "May" with no date,
// an initial) is refused. Returns the problem, or null.
export function capitalProblem(text: string, policy: Pick<Policy, "allowWords">): string | null {
  // The months and weekdays the gate would replace here (its neighbour rule: a name signal beside one).
  const gatedWords = new Set(properNounGate(text, policy.allowWords).words);
  for (const t of gateTokens(text)) {
    if (!t.capital) continue;
    const denied = t.forms.some((f) => DENIED_WORDS.has(f)) && !CALENDAR_WORDS.includes(t.forms[t.forms.length - 1]);
    if (denied) return "a capitalised word on the denylist (a name only)";
    if (knownIn(t, policy.allowWords)) continue;
    if (t.forms.some((f) => REPLACEMENT_WORDS.has(f))) continue;
    const base = t.forms[t.forms.length - 1];
    if (!t.possessive && !t.initials && CALENDAR_WORDS.includes(base) && nextToNumber(text, t.at, t.text.length) && !gatedWords.has(t.text))
      continue;
    return "a capitalised word on no word list";
  }
  return null;
}

// The free-text fields and their caps.
export const FREE_TEXT_FIELDS: readonly (readonly [TextField, number | undefined])[] = [
  ["title", TITLE_MAX],
  ["step", STEP_MAX],
  ["outcome", undefined],
  ["waits_for", undefined],
];

// An object with exactly these own keys: plain (no class, no prototype tricks), no symbol keys, no
// hidden (non-enumerable) properties, no getters. Throws, naming the path, otherwise.
function closed(v: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (!isPlainObject(v)) throw new Error(`${path}: not a plain object`);
  if (Object.getOwnPropertySymbols(v).length) throw new Error(`${path}: a symbol key`);
  const own = Object.getOwnPropertyNames(v);
  for (const k of own) {
    const d = Object.getOwnPropertyDescriptor(v, k)!;
    if (!d.enumerable || d.get || d.set) throw new Error(`${path}.${k}: not a plain field`);
    if (!keys.includes(k)) throw new Error(`${path}.${k}: a field outside the schema`);
  }
  for (const k of keys) if (!own.includes(k)) throw new Error(`${path}.${k}: missing`);
  return v;
}

// One own property's value, read once from its descriptor: an enumerable data property only.
function dataValue(o: object, k: string, path: string): unknown {
  const d = Object.getOwnPropertyDescriptor(o, k);
  if (!d || !d.enumerable || d.get || d.set || !("value" in d)) throw new Error(`${path}: not a plain field`);
  return d.value;
}
// A primitive the signed bytes may hold: a string, a number, or null.
function primitive(v: unknown, path: string): string | number | null {
  if (v === null || typeof v === "string" || typeof v === "number") return v;
  throw new Error(`${path}: not a plain value`);
}

// A list of threads: a real array (no subclass, no extra or symbol keys), every index an enumerable
// data property (no accessor). Returns its items, each read once.
function threadItems(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype) throw new Error(`${path}: not a list`);
  if (Object.getOwnPropertySymbols(v).length) throw new Error(`${path}: a field outside the schema`);
  const len = Object.getOwnPropertyDescriptor(v, "length")?.value;
  if (typeof len !== "number" || !Number.isSafeInteger(len)) throw new Error(`${path}: not a list`);
  const names = Object.getOwnPropertyNames(v);
  if (names.length !== len + 1) throw new Error(`${path}: a field outside the schema`);
  const out: unknown[] = [];
  for (let i = 0; i < len; i++) out.push(dataValue(v, String(i), `${path}[${i}]`));
  return out;
}

// The copy signing uses: a fresh plain object built only from the input's primitive values, each read
// once from an enumerable data property after the input's shape is checked (closed() on the object
// and each thread and the revision, the array's index descriptors), with the key id added. Nothing of
// the caller's object is kept, so what is checked is what is signed. Frozen.
export function plainSignedCopyV3(s: unknown, keyIdHex: string): Signed {
  const src = closed(s, PIPELINE_FIELDS, "snapshot");
  const field = (k: string) => primitive(dataValue(src, k, `snapshot.${k}`), `snapshot.${k}`);
  const str = (v: unknown, path: string): string => {
    if (typeof v !== "string") throw new Error(`${path}: not a string`);
    return v;
  };
  const count = (v: unknown, path: string): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Error(`${path}: not a count`);
    return v;
  };
  const isWho = (v: unknown): v is Who => (WHO as readonly unknown[]).includes(v);
  const isState = (v: unknown): v is State => (STATES as readonly unknown[]).includes(v);
  const isPhase = (v: unknown): v is Phase => (PHASES as readonly unknown[]).includes(v);
  if (field("version") !== SNAPSHOT_VERSION_3) throw new Error("snapshot.version: not the version this exporter signs");
  if (field("app") !== APP_ID) throw new Error("snapshot.app: not the app");
  if (field("purpose") !== PURPOSE_SNAPSHOT) throw new Error("snapshot.purpose: not the purpose");
  const items = threadItems(dataValue(src, "threads", "snapshot.threads"), "snapshot.threads");
  const threads: Thread[] = items.map((raw, i) => {
    const path = `snapshot.threads[${i}]`;
    const t = closed(raw, THREAD_FIELDS, path);
    const v: Record<string, string | number | null> = {};
    for (const k of THREAD_FIELDS) v[k] = primitive(dataValue(t, k, `${path}.${k}`), `${path}.${k}`);
    if (!isWho(v.who)) throw new Error(`${path}.who: not a fixed word`);
    if (!isState(v.state)) throw new Error(`${path}.state: not a fixed word`);
    if (!isPhase(v.phase)) throw new Error(`${path}.phase: not a fixed word`);
    return Object.freeze({
      id: str(v.id, `${path}.id`),
      title: str(v.title, `${path}.title`),
      area: str(v.area, `${path}.area`),
      who: v.who,
      step: str(v.step, `${path}.step`),
      waits_for: v.waits_for === null ? null : str(v.waits_for, `${path}.waits_for`),
      outcome: str(v.outcome, `${path}.outcome`),
      last_moved: str(v.last_moved, `${path}.last_moved`),
      state: v.state,
      phase: v.phase,
    });
  });
  const rawRevision = dataValue(src, "revision", "snapshot.revision");
  let revision: Revision | null = null;
  if (rawRevision !== null) {
    const r = closed(rawRevision, REVISION_FIELDS, "snapshot.revision");
    const seq = primitive(dataValue(r, "seq", "snapshot.revision.seq"), "snapshot.revision.seq");
    const commit = primitive(dataValue(r, "commit", "snapshot.revision.commit"), "snapshot.revision.commit");
    const policy = primitive(dataValue(r, "policy", "snapshot.revision.policy"), "snapshot.revision.policy");
    const rev = { seq, commit, policy };
    if (!isRevision(rev)) throw new Error("snapshot.revision: not a revision");
    revision = Object.freeze({ seq: rev.seq, commit: rev.commit, policy: rev.policy });
  }
  Object.freeze(threads);
  return Object.freeze({
    version: SNAPSHOT_VERSION_3,
    app: APP_ID,
    purpose: PURPOSE_SNAPSHOT,
    key_id: keyIdHex,
    made_at: str(field("made_at"), "snapshot.made_at"),
    revision,
    threads,
    excluded_rows: count(field("excluded_rows"), "snapshot.excluded_rows"),
    skipped_rows: count(field("skipped_rows"), "snapshot.skipped_rows"),
  });
}
// The pipeline's fields: every signed field but the key id, which signing adds.
const PIPELINE_FIELDS: readonly string[] = SIGNED_FIELDS_V3.filter((k) => k !== "key_id");

// Every string in a plain value (objects and arrays walked, own enumerable data fields only) is its own
// normal form (normalise). Throws, naming the path only.
function everyStringNormal(v: unknown, path: string): void {
  if (typeof v === "string") {
    if (normalise(v) !== v) throw new Error(`${path}: a string not in the normal form (NFKC, no invisible characters)`);
    return;
  }
  if (Array.isArray(v)) return v.forEach((x, i) => everyStringNormal(x, `${path}[${i}]`));
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) everyStringNormal(x, `${path}.${k}`);
}

// The run-time gate, on every signing: the whole signed object against the closed schema (exactly
// the signed fields, exactly the thread fields, exactly {seq, commit}), every string checked by its
// kind: each free text by sanitise run again with its own field's cap, which must return it unchanged,
// and by the unknown-word check (freeTextProblem); the area against the config's list (and sanitise);
// the id, times, key id and revision by their shapes; who, state, app and purpose by their fixed lists.
// Throws, naming the path only, never the value.
export function checkSignedV3(value: unknown, policy: Policy): void {
  const s = closed(value, SIGNED_FIELDS_V3, "snapshot");
  // Tenth round (follow-up 3): every string anywhere in the signed object, whatever its field, is in the
  // one normal form (NFKC, the cut's ellipsis aside, no invisible formatting character), before any
  // field's own check.
  everyStringNormal(s, "snapshot");
  if (s.version !== SNAPSHOT_VERSION_3) throw new Error("snapshot.version: not the version this exporter signs");
  if (s.app !== APP_ID) throw new Error("snapshot.app: not the app");
  if (s.purpose !== PURPOSE_SNAPSHOT) throw new Error("snapshot.purpose: not the purpose");
  if (typeof s.key_id !== "string" || !/^[0-9a-f]{16}$/.test(s.key_id)) throw new Error("snapshot.key_id: not a key id");
  if (!isIsoTime(s.made_at)) throw new Error("snapshot.made_at: not a time");
  if (s.revision !== null) {
    closed(s.revision, REVISION_FIELDS, "snapshot.revision");
    if (!isRevision(s.revision)) throw new Error("snapshot.revision: not a revision");
  }
  for (const k of ["excluded_rows", "skipped_rows"] as const)
    if (typeof s[k] !== "number" || !Number.isSafeInteger(s[k]) || (s[k] as number) < 0) throw new Error(`snapshot.${k}: not a count`);
  const threads = threadItems(s.threads, "snapshot.threads");
  threads.forEach((raw, i) => {
    const path = `snapshot.threads[${i}]`;
    const t = closed(raw, THREAD_FIELDS, path);
    if (typeof t.id !== "string" || !ID_RE.test(t.id)) throw new Error(`${path}.id: not a record code`);
    for (const [field, max] of FREE_TEXT_FIELDS) {
      const v = t[field];
      if (field === "waits_for" && v === null) continue;
      if (field === "waits_for" && v === "") throw new Error(`${path}.waits_for: a string that did not pass the sanitise pipeline`);
      const problem = freeTextProblem(v, policy, max);
      if (problem) throw new Error(`${path}.${field}: ${problem}`);
    }
    if (typeof t.area !== "string" || (t.area !== "other" && !policy.areas.includes(t.area)) || sanitise(t.area, policy).text !== t.area)
      throw new Error(`${path}.area: not on the areas list`);
    if (!(WHO as readonly unknown[]).includes(t.who)) throw new Error(`${path}.who: not a fixed word`);
    if (!(STATES as readonly unknown[]).includes(t.state)) throw new Error(`${path}.state: not a fixed word`);
    if (!(PHASES as readonly unknown[]).includes(t.phase)) throw new Error(`${path}.phase: not a fixed word`);
    if (!isIsoTime(t.last_moved)) throw new Error(`${path}.last_moved: not a time`);
  });
}

export interface ExportThread extends Thread {
  id: GatedText;
  title: GatedText;
  area: GatedText;
  who: Who & GatedText;
  step: GatedText;
  waits_for: GatedText | null;
  outcome: GatedText;
  last_moved: GatedText;
  state: State & GatedText;
  phase: Phase & GatedText;
}

// What the pipeline builds: every signed field but the key id, which signing adds (withKeyId).
export interface ExportSigned extends Omit<Signed, "key_id"> {
  app: typeof APP_ID & GatedText;
  purpose: typeof PURPOSE_SNAPSHOT & GatedText;
  made_at: GatedText;
  revision: { seq: number; commit: GatedText; policy: GatedText } | null;
  threads: ExportThread[];
}

// Every cell of a row, for the privacy checks: all columns, the id included.
const allCells = (row: OpenRow) => [row.raw, ...Object.values(row.cells)];

// A word found in an exported text: its field and the word, never more. A capitalised word the
// proper-noun gate replaced, or a lower-case or uncased word not in the vocabulary.
export interface Leftover {
  field: TextField;
  word: string;
}

export type Outcome =
  | { kind: "thread"; thread: ExportThread; leftovers: Leftover[]; unknowns: Leftover[]; nameLike: Leftover[]; vocabOnly?: number }
  | { kind: "excluded"; warning?: string; term?: boolean }
  | { kind: "skipped"; reason: string };

// The roadmap's context for a row: the open table's record codes and the snapshot's time.
export interface PhaseContext {
  openIds: ReadonlySet<string>;
  madeAt: number;
}

export function threadOf(
  row: OpenRow,
  hold: Hold | undefined,
  notes: string[],
  policy: Policy,
  ctx: PhaseContext = { openIds: new Set(), madeAt: Date.now() },
): Outcome {
  if (markedPrivate(row.cells, row.raw)) return { kind: "excluded" };
  // A cell too long to match whole is left out, and named as a warning (so --strict fails on it).
  if (allCells(row).some(oversize)) return { kind: "excluded", warning: `a cell longer than ${MATCH_SPAN} characters` };
  if (isExcluded(policy, ...allCells(row))) return { kind: "excluded", term: true };
  if (!ID_RE.test(row.id)) return { kind: "skipped", reason: "no valid id" };
  const since = toTime(row.since, ctx.madeAt);
  if (since === null) return { kind: "skipped", reason: "no valid Since time" };
  const at = (t: string | undefined) => toTime(t, ctx.madeAt);
  const times = [since, ...notes.map(at), at(hold?.taken), at(hold?.renewed)].filter(
    (t): t is number => t !== null,
  );
  // Classified first (who and state read the names), then every text through the one pipeline.
  const leftovers: Leftover[] = [];
  const unknowns: Leftover[] = [];
  const nameLike: Leftover[] = [];
  let vocabOnly = 0;
  const clean = (field: TextField, t: string, max?: number) => {
    const r = sanitise(t, policy, max);
    for (const word of r.capitalised) leftovers.push({ field, word });
    for (const word of r.unknown) unknowns.push({ field, word });
    for (const word of r.nameLike) nameLike.push({ field, word });
    vocabOnly += r.vocabOnly.length;
    return r.text;
  };
  const waits = row.waits === null ? null : clean("waits_for", row.waits) || null;
  return {
    kind: "thread",
    thread: {
      id: gateId(row.id),
      title: clean("title", row.item, TITLE_MAX),
      area: areaOf(row.item, policy),
      who: gateFixed(whoOf(row, hold, policy.owners)),
      step: clean("step", row.next, STEP_MAX),
      waits_for: waits,
      outcome: clean("outcome", row.done_when),
      last_moved: gateTime(Math.max(...times)),
      state: gateFixed(stateOf(row, hold, policy.owners)),
      phase: gateFixed(phaseOf(row, hold, ctx.openIds, ctx.madeAt, policy.owners)),
    },
    leftovers,
    unknowns,
    nameLike,
    vocabOnly,
  };
}

// A word found, where it was: the path and row number, the field and the word.
export interface LeftoverAt extends Leftover {
  where: string;
}

export interface Built {
  snapshot: ExportSigned;
  // One line per malformed or oversized row: path and row number, never the row's text.
  warnings: string[];
  // Each capitalised word the gate replaced. Only the private dry-run report prints the word;
  // a --strict failure prints the place and the field (leftoverPlace).
  leftovers: LeftoverAt[];
  // Each lower-case or uncased word not in the vocabulary, the same way.
  unknowns: LeftoverAt[];
  // Each lower-case word known only as a name-words.txt [common] word ("will", "rose"): reported
  // in the private dry-run report, not a failure.
  nameLike: LeftoverAt[];
  // How many exported threads each area has ("other" included). Area names are on the config's list.
  areas: Record<string, number>;
  // The rows left out by reason (Cain 0.21.0): a private term (money, an account shape and the rest
  // included), and, only when buildSnapshot drops them (unattended), a word off the lists. Counts only.
  leftOut: { term: number; word: number };
  // The words of the rows dropped for a word: never in the snapshot, only the private report.
  dropped: { leftovers: LeftoverAt[]; unknowns: LeftoverAt[]; nameLike: LeftoverAt[] };
  // The exported rows that hold a word known only through vocabulary.txt (Cain 0.21.0): counts only.
  vocabOnly: number;
  // Unattended: the exported rows that a name-like word would have left out but for the allow list
  // (round 2, point 5): counts only.
  allowSaved: number;
  // Unattended (Cain 0.24.0): a digest of each exported row counted in vocabOnly or allowSaved, never its
  // text, so the feed can tell rows it has seen from new ones. Only the private report holds them.
  prints: string[];
}

// A row's digest (Cain 0.24.0): 16 hex digits of the SHA-256 of its raw table line, never the line itself.
export const rowPrint = (raw: string) => createHash("sha256").update(`surface-row\0${raw.trim()}`).digest("hex").slice(0, 16);
// A row's stable digest (Cain 0.29.1): 16 hex digits of the SHA-256 of its id when it has a well-formed one, so an
// edit to the row keeps it, else of its raw table line (rowPrint). Only the private report holds them.
export const rowIdPrint = (row: Pick<OpenRow, "id" | "raw">) =>
  ID_RE.test(row.id) ? createHash("sha256").update(`surface-row-id\0${row.id.toUpperCase()}`).digest("hex").slice(0, 16) : rowPrint(row.raw);

export const leftoverPlace = (l: LeftoverAt) => `${l.where}: ${l.field}`;
export const leftoverLine = (l: LeftoverAt) => `${l.where}: ${l.field}: ${l.word}`;

// What fails a --strict run (and so every --put): a warning (a malformed or oversized row), a
// capitalised word the gate replaced, or an unknown word in any free-text field. Places only, never
// words.
export function strictProblems(b: Pick<Built, "warnings" | "leftovers" | "unknowns">): { warnings: string[]; leftovers: LeftoverAt[]; unknown: LeftoverAt[] } {
  return { warnings: b.warnings, leftovers: b.leftovers, unknown: b.unknowns };
}
export const strictFails = (b: Pick<Built, "warnings" | "leftovers" | "unknowns">) => {
  const p = strictProblems(b);
  return p.warnings.length + p.leftovers.length + p.unknown.length > 0;
};

export function buildSnapshotV3(
  record: string,
  policy: Policy,
  now = new Date(),
  revision: Revision | null = null,
  // Ninth round: a signed revision's files come from that commit's tree (main passes treeSource).
  source: RecordSource = diskSource(record),
  // Unattended (Cain 0.21.0): a row holding an unknown word, or a capitalised word off the allow list, is
  // left out instead of failing the whole snapshot.
  opts: { dropWords?: boolean } = {},
): Built {
  const path = join(record, "state", "PENDING.md");
  const pending = source.read("state/PENDING.md");
  if (pending === undefined) throw new Error("the record has no state/PENDING.md");
  const holds = readHolds(source);
  const threads: ExportThread[] = [];
  const warnings: string[] = [];
  const leftovers: LeftoverAt[] = [];
  const unknowns: LeftoverAt[] = [];
  const nameLike: LeftoverAt[] = [];
  const areas: Record<string, number> = {};
  let excluded = 0;
  let skipped = 0;
  const leftOut = { term: 0, word: 0 };
  const dropped: Built["dropped"] = { leftovers: [], unknowns: [], nameLike: [] };
  let vocabOnly = 0;
  let allowSaved = 0;
  const prints: string[] = [];
  const table = openTable(pending);
  // Every well-formed code in the open table, for the roadmap's "queued behind another open row".
  const openIds = new Set(table.rows.map((r) => r.cells["id"].trim()).filter((id) => ID_RE.test(id)).map((id) => id.toUpperCase()));
  const ctx: PhaseContext = { openIds, madeAt: now.getTime() };
  for (const r of table.rows) {
    const row = toOpenRow(r);
    const okId = ID_RE.test(row.id);
    const out = threadOf(row, okId ? holds[row.id] : undefined, okId ? noteTimes(source, row.id) : [], policy, ctx);
    const where = `${path}:${row.line}`;
    // Unattended, a row with a name-like word ("will", "rose") is left out too: no one reads it first. The
    // words the exporter writes itself ("you") and the allow list's (the owner's config) don't count.
    const nameLike = out.kind === "thread" ? out.nameLike.filter((n) => !OUTPUT_WORDS.includes(fold(n.word))) : [];
    const named = nameLike.filter((n) => !policy.allowWords.has(fold(n.word)));
    if (out.kind === "thread" && opts.dropWords && (out.unknowns.length || out.leftovers.length || named.length)) {
      excluded++;
      leftOut.word++;
      for (const l of out.leftovers) dropped.leftovers.push({ ...l, where });
      for (const u of out.unknowns) dropped.unknowns.push({ ...u, where });
      for (const u of named) dropped.nameLike.push({ ...u, where });
    } else if (out.kind === "thread") {
      threads.push(out.thread);
      if (out.vocabOnly) vocabOnly++;
      if (opts.dropWords && nameLike.length) allowSaved++;
      if (out.vocabOnly || (opts.dropWords && nameLike.length)) prints.push(rowPrint(r.raw));
      areas[out.thread.area] = (areas[out.thread.area] ?? 0) + 1;
      for (const l of out.leftovers) leftovers.push({ ...l, where });
      for (const u of out.unknowns) unknowns.push({ ...u, where });
      for (const u of out.nameLike) nameLike.push({ ...u, where });
    } else if (out.kind === "excluded") {
      excluded++;
      if (out.term) leftOut.term++;
      if (out.warning) warnings.push(`${where}: row left out, ${out.warning}`);
    } else {
      skipped++;
      warnings.push(`${where}: row skipped, ${out.reason}`);
    }
  }
  return {
    snapshot: {
      version: SNAPSHOT_VERSION_3,
      app: gateFixed(APP_ID),
      purpose: gateFixed(PURPOSE_SNAPSHOT),
      made_at: gateTime(now.getTime()),
      revision: revision ? gateRevision(revision.seq, revision.commit, revision.policy) : null,
      threads,
      excluded_rows: excluded,
      skipped_rows: skipped,
    },
    warnings,
    leftovers,
    unknowns,
    nameLike,
    areas,
    leftOut,
    dropped,
    vocabOnly,
    allowSaved,
    prints,
  };
}

// --- version 4: the plain lines (shared/v4.ts) ------------------------------------------------

// The record's plain lines: org/state/surface.md, one table, one row per open item, written for the
// owner. Read from the same source as the open list (the checkout, or the signed revision's tree), so
// the revision checks cover it as they cover the rest of state/.
export const SURFACE_FILE = "state/surface.md";
export const SURFACE_COLUMNS = ["id", "area", "theme", "title", "status", "waits", "done", "move", "asked", "written"] as const;

export interface SurfaceLine {
  id: string;
  area: string;
  theme: string; // "" when empty
  title: string;
  status: string;
  waits: string | null;
  done: string;
  move: string;
  asked: string; // "" when empty
  written: string; // "" when empty
  line: number;
  raw: string;
  cells: Record<string, string>; // every cell as written, metadata cells included
}

// The plain lines' table, or null when the file has no table with every column. More than one such
// table refuses: which one is meant can't be told, so the export stops with a diagnostic naming the file
// only, never its contents. Every cell in the one normal form (normalise: NFKC, no invisible formatting character), trimmed; the fixed words (area,
// theme, move) in lower case. Nothing else is rewritten: the line is his to read as it was written.
export function surfaceLines(text: string): SurfaceLine[] | null {
  const found = tables(text).filter((tb) => SURFACE_COLUMNS.every((c) => tb.header.includes(c)));
  if (found.length > 1) throw new Error(`${SURFACE_FILE} has more than one table with columns ${SURFACE_COLUMNS.join(", ")}; keep exactly one`);
  const t = found[0];
  if (!t) return null;
  return t.rows.map((r) => {
    const c = (k: string) => normalise(r.cells[k] ?? "").trim();
    const opt = (k: string) => (empty(r.cells[k]) ? "" : c(k));
    return {
      id: c("id"),
      area: c("area").toLowerCase(),
      theme: opt("theme").toLowerCase(),
      title: c("title"),
      status: c("status"),
      waits: empty(r.cells["waits"]) ? null : c("waits"),
      done: c("done"),
      move: c("move").toLowerCase(),
      asked: opt("asked"),
      written: opt("written"),
      line: r.line,
      raw: r.raw,
      cells: r.cells,
    };
  });
}

// A day he asked: "Nov 15" (placed by toTime against made_at) or an ISO day, as midnight UTC; null when
// the cell is not a day.
export function askedDay(cell: string, madeAt: number): number | null {
  if (!/^[A-Za-z]{3}[a-z]*\.? \d{1,2}$/.test(cell) && !/^\d{4}-\d{2}-\d{2}$/.test(cell)) return null;
  const t = toTime(cell, madeAt);
  return t !== null && t % DAY_MS === 0 ? t : null;
}

// What makes a line unusable (the row is then skipped, with a warning naming the file and row), or
// null. The shape the app reads (shared/canonical.ts itemProblem) and the contract's rules for Theme.
// A Written that can't be read is not one: the line still shows, as not fresh.
export function lineProblem(l: SurfaceLine, madeAt: number): string | null {
  if (!(AREAS as readonly string[]).includes(l.area)) return "Area is not one of the fixed areas";
  if (l.theme && !(THEMES as readonly string[]).includes(l.theme)) return "Theme is not one of the fixed themes";
  if (l.theme && (l.area !== "dock" || l.asked)) return "a Theme is only for the assistant's own work (Area dock, Asked empty)";
  if (!isLine(l.title, PLAIN_TITLE_MAX)) return `Title is empty or longer than ${PLAIN_TITLE_MAX} characters`;
  for (const [k, v] of [["Status", l.status], ["Done", l.done]] as const) if (!isLine(v, LINE_MAX)) return `${k} is empty or longer than ${LINE_MAX} characters`;
  if (l.waits !== null && !isLine(l.waits, LINE_MAX)) return `Waits is longer than ${LINE_MAX} characters`;
  if (!(MOVES as readonly string[]).includes(l.move)) return "Move is not one of the fixed moves";
  if (l.asked && askedDay(l.asked, madeAt) === null) return "Asked is not a day";
  return null;
}

// The privacy gates for version 4 (surface/README.md, Privacy). The plain cells (Title, Status, Waits,
// Done) are written for the owner, so they skip the version 3 rewrite (strippers, names, the proper-noun
// gate, the word lists): what he reads is what was written. The owner decided (Dec 3) that his money
// and health items show on his signed-in site, so no gate asks what a row is about: the generic stems
// don't apply, and the open row's text (never sent) is checked only for the private marker and length.
// The plain cells still pass every gate on what the text itself says:
// - the private marker: on the open row (final, as before) and on the line itself;
// - a cell too long to match whole (MATCH_SPAN), on the open row and on the plain cells: left out, warned;
// - on the plain cells, isPlainExcluded: the private terms, the owner's own added stems (the config's
//   exclude_stems), money amounts, account shapes and long numbers. A plain cell that matches leaves the
//   row out: it is the text that is sent;
// - on the plain cells, a configured name (the config's owner_names and names, namesConfigured): version 3
//   rewrote one to "you" or "someone"; without the rewrite, a line that names a configured person leaves
//   its row out instead (lines-check names the line to fix). A name on no list is not caught here: the
//   line's own rules keep names out (surface/README.md, The plain lines).
// A row counted by theme sends no text at all (only a count), so only the private marker leaves it out.
// Version 3 is unchanged: its rows still pass isExcluded, generic stems included.

// What is put off (version 8): the record's state/later.md, one table, a row per idea. A title that doesn't pass every
// gate an open item's does, or a row with no fixed Area, is only counted (`held`: its line, for the dry run); so is one
// with no Title yet. No file, or not exactly one such table, is null, never an empty list, and never stops the rest.
export const LATER_FILE = "state/later.md";
// Past this, the rest of the ideas are only counted, so the list can't grow an upload past what the Worker takes.
export const LATER_MAX = 300;
export const LATER_COLUMNS = ["id", "area", "title", "asked", "written"] as const;
export interface ExportLater extends Later {
  list: (LaterRow & { area: GatedText; title: GatedText; asked: GatedText | null; since: GatedText | null })[];
}
export function laterOf(text: string | undefined, policy: Policy, madeAt: number): { later: ExportLater | null; held: number[] } {
  const found = text === undefined ? [] : tables(text).filter((t) => LATER_COLUMNS.every((c) => t.header.includes(c)));
  if (found.length !== 1) return { later: null, held: [] };
  const later: ExportLater = { unwritten: 0, excluded: 0, list: [] };
  const held: number[] = [];
  for (const r of found[0].rows) {
    const c = (k: string) => normalise(r.cells[k] ?? "").trim();
    const day = (k: string) => {
      const t = askedDay(c(k), madeAt);
      return t === null || t > madeAt ? null : gateTime(t); // a day still to come has no age
    };
    const area = c("area").toLowerCase(), title = c("title");
    // The signing gate's own check, on this row alone: one it would refuse is held here, never the whole upload.
    const refused = () => {
      try { checkLater({ unwritten: 0, excluded: 0, list: [{ area, title, asked: day("asked"), since: day("written") }] }, policy); return false; } catch { return true; }
    };
    if (Object.values(r.cells).some(oversize) || linePrivate(r) || (!empty(title) && (later.list.length >= LATER_MAX || refused()))) {
      later.excluded++;
      held.push(r.line);
    } else if (empty(title)) later.unwritten++;
    else later.list.push({ area: gateFixed(area as Area), title: gatePlain(title, PLAIN_TITLE_MAX), asked: day("asked"), since: day("written") });
  }
  return { later, held };
}
// Each overdue promise on the code of one of the snapshot's own items, or on none.
const overdueOn = (list: LateIn[] | null, items: readonly ExportItem[]): Overdue | null => {
  const late = lateList(list);
  if (!late) return null;
  const ids = new Map(items.map((i) => [i.id.toUpperCase(), i.id]));
  return { count: late.length, list: late.map((e) => ({ item: ids.get(e.item.toUpperCase()) ?? null, days: e.days })) };
};

// Whether a text names a configured person (owner_names or names, in any part, case or accent): the
// version 3 name replacement would change it.
// The private marker on a plain line: on the row as written and in its normal form (so a full-width
// or zero-width-split marker counts), in every cell, the metadata cells (Id, Area, Theme, Move, Asked,
// Written) included.
export function linePrivate(l: Pick<SurfaceLine, "raw" | "cells">): boolean {
  const normal = Object.fromEntries(Object.entries(l.cells).map(([k, v]) => [k, normalise(v)]));
  return markedPrivate(l.cells, l.raw) || markedPrivate(normal, normalise(l.raw));
}

export function namesConfigured(policy: Pick<Policy, "ownerNames" | "names">, ...texts: string[]): boolean {
  return texts.some((t) => replaceNames(t, policy) !== t.replace(/[\u0001-\u0004]/g, ""));
}

export interface ExportItem extends Item {
  id: GatedText;
  area: Area & GatedText;
  title: GatedText;
  status: GatedText;
  waits: GatedText | null;
  done: GatedText;
  move: Move & GatedText;
  asked: GatedText | null;
  since: GatedText;
  last_moved: GatedText;
}
export interface ExportWaiting extends Waiting {
  text: GatedText;
  link: GatedText;
  posted: GatedText;
  item: string | null;
}
export interface ExportSignedV5 extends Omit<ExportSignedV4, "version"> {
  version: typeof SNAPSHOT_VERSION_5;
  waiting: ExportWaiting[];
  waiting_more: number;
  live: number;
}
// Version 6 (shared/v6.ts): version 5 with each row's offer, the settled answers, the enrolled devices and the
// one enrollment waiting on his Add it tap (or null).
export interface WaitingV6 extends Waiting {
  offer: Offer | null;
}
export interface SignedV6 extends Omit<SignedV5, "version" | "waiting"> {
  version: typeof SNAPSHOT_VERSION_6;
  waiting: WaitingV6[];
  answers: AnswerResult[];
  devices: DeviceRow[];
  pending: Pending | null;
}
export interface SnapshotV6 extends SignedV6 {
  sig: string;
}
export interface ExportOffer extends Offer {
  card: GatedText;
  rev: GatedText;
  choices: { label: GatedText; strong: boolean }[];
}
export interface ExportWaitingV6 extends ExportWaiting {
  offer: ExportOffer | null;
}
export interface ExportSignedV6 extends Omit<ExportSignedV5, "version" | "waiting"> {
  version: typeof SNAPSHOT_VERSION_6;
  waiting: ExportWaitingV6[];
  answers: AnswerResult[];
  devices: DeviceRow[];
  pending: Pending | null;
}
// Version 7 (shared/v7.ts, Cain 0.29.0): version 6 plus the sealed talk, copied as the link sealed it.
// Version 8 (shared/v8.ts) too: `overdue` and `later` are there exactly then (plainSignedCopyV8, checkV8).
export interface SignedV7 extends Omit<SignedV6, "version"> {
  version: typeof SNAPSHOT_VERSION_7 | typeof SNAPSHOT_VERSION_8;
  talk: Talk;
  overdue?: Overdue | null;
  later?: Later | null;
}
export interface SnapshotV7 extends SignedV7 {
  sig: string;
}
export interface ExportSignedV7 extends Omit<ExportSignedV6, "version"> {
  version: typeof SNAPSHOT_VERSION_7 | typeof SNAPSHOT_VERSION_8;
  talk: Talk;
  overdue?: Overdue | null;
  later?: ExportLater | null;
}
// Version 7's refusal of an older version, from shared/v7.ts, for the exporter's command line.
export { DOWNGRADE_V7 } from "../shared/v7";

// The most of the sealed talk a snapshot carries: the link keeps it under this already (talk-on-site spec, review
// round 1: 256 KB), and the exporter drops the oldest entries past it too, so the snapshot stays under the
// Worker's 512 KB whatever the link wrote.
export const TALK_MAX_BYTES = 256 * 1024;
export interface ExportThemeCount extends ThemeCount {
  theme: Theme & GatedText;
}
export interface ExportSignedV4 extends Omit<SignedV4, "key_id"> {
  app: typeof APP_ID & GatedText;
  purpose: typeof PURPOSE_SNAPSHOT & GatedText;
  made_at: GatedText;
  revision: { seq: number; commit: GatedText; policy: GatedText } | null;
  items: ExportItem[];
  themes: ExportThemeCount[];
}

// The one error a row's own text raises when it can't be sent as written (gatePlain). buildWith leaves that row
// out alone; any other error fails the whole export, so a fault in the code or its inputs never drops rows quietly.
export class UnsendableText extends Error {}
// A plain cell for the snapshot: a line of at most `max` characters in the one normal form.
export function gatePlain(text: string, max: number): GatedText {
  if (!isLine(text, max) || normalise(text) !== text) throw new UnsendableText("gatePlain: not a line in the normal form");
  return mark(text);
}

export type OutcomeV4 =
  | { kind: "item"; item: ExportItem }
  | { kind: "theme"; theme: Theme; parked: boolean }
  | { kind: "unwritten" }
  | { kind: "excluded"; warning?: string; term?: boolean }
  | { kind: "skipped"; reason: string };

// The open rows' Who and Waits for, as the exporter last saw them (Dec 4, round 2: an edit to either must
// make the row's line stale, however the edit was made). The exporter's own state, kept by index.ts beside
// the key with its other state (surface.row-seen.json, next to surface.last-upload.json and
// surface.push-failures.json). Per open row, by its Id in upper case: the SHA-256 of each value (never the
// text), the time it first saw those values, and whether that sighting was a change. A change's time
// counts in the row's last move; a first sighting's doesn't, so nothing goes stale on the first run or
// after the state is lost.
export interface SeenRow {
  who: string;
  waits: string;
  seen: string;
  changed: boolean;
}
export type RowSeen = Record<string, SeenRow>;
const valueDigest = (v: string | null) => createHash("sha256").update((v ?? "").trim(), "utf8").digest("hex");
// This row as seen at `now`: the last sighting when Who and Waits for are unchanged, else a new one.
export function seeRow(prev: SeenRow | undefined, row: OpenRow, now: number): SeenRow {
  const who = valueDigest(row.who);
  const waits = valueDigest(row.waits);
  if (prev && prev.who === who && prev.waits === waits) return prev;
  return { who, waits, seen: new Date(now).toISOString(), changed: !!prev };
}
// The time a row's Who or Waits for changed, as its sighting says, or null (first sighting, none).
export const changedAt = (s: SeenRow | undefined): number | null => (s?.changed && isIsoTime(s.seen) ? Date.parse(s.seen) : null);
// The state file's text to sightings. Anything unreadable is lost state: an entry that isn't one is
// dropped, and text that isn't JSON is no sightings.
export function parseRowSeen(text: string | undefined): RowSeen {
  const out: RowSeen = {};
  let v: unknown;
  try {
    v = JSON.parse(text ?? "");
  } catch {
    return out;
  }
  const rows = (v as { rows?: unknown } | null)?.rows;
  if (!rows || typeof rows !== "object" || Array.isArray(rows)) return out;
  for (const [id, e] of Object.entries(rows as Record<string, unknown>)) {
    const r = e as Partial<SeenRow> | null;
    if (!ID_RE.test(id) || !r || typeof r.who !== "string" || typeof r.waits !== "string" || typeof r.seen !== "string" || !isIsoTime(r.seen) || typeof r.changed !== "boolean")
      continue;
    out[id.toUpperCase()] = { who: r.who, waits: r.waits, seen: r.seen, changed: r.changed };
  }
  return out;
}
export const rowSeenText = (seen: RowSeen) => JSON.stringify({ rows: seen }, null, 2) + "\n";

// One open row and its line (undefined: none; "twice": more than one line has its Id) to what the
// snapshot carries of it. In order: a malformed id or Since is skipped; the private marker on the open
// row leaves it out; no line is unwritten (a count, never shown); the private marker on the line (as
// written and in its normal form, any cell: linePrivate) leaves it out; a line that can't be read is
// skipped; the row's last move is the newest of Since, the notes, the hold and `changed` (when its Who or
// Waits for last changed, by the exporter's state: seeRow; not after made_at); Move is the line's, or
// "you" when the line is stale and the open row waits on the owner
// (stateOf); the assistant's own work (Area dock, Asked empty, a Theme) is a theme count, unless its
// Move is "you" (the line's or forced): then it is an item, so he sees what he is asked; anything else is an item once it passes the gates above.
export function itemOf(
  row: OpenRow,
  hold: Hold | undefined,
  notes: string[],
  line: SurfaceLine | undefined | "twice",
  policy: Policy,
  madeAt: number,
  changed: number | null = null,
): OutcomeV4 {
  if (!ID_RE.test(row.id)) return { kind: "skipped", reason: "no valid id" };
  if (markedPrivate(row.cells, row.raw)) return { kind: "excluded" };
  const since = toTime(row.since, madeAt);
  if (since === null) return { kind: "skipped", reason: "no valid Since time" };
  if (line === undefined) return { kind: "unwritten" };
  if (line === "twice") return { kind: "skipped", reason: `more than one line in ${SURFACE_FILE}` };
  if (linePrivate(line)) return { kind: "excluded" };
  const problem = lineProblem(line, madeAt);
  if (problem) return { kind: "skipped", reason: `its line in ${SURFACE_FILE} (row ${line.line}): ${problem}` };
  if ([hold?.taken, hold?.renewed].some((t) => t !== undefined && t !== null && typeof t !== "string")) return { kind: "skipped", reason: "its hold has a time that isn't text" };
  const at = (t: string | undefined) => toTime(t, madeAt);
  const times = [since, ...notes.map(at), at(hold?.taken), at(hold?.renewed), changed !== null && changed <= madeAt ? changed : null].filter(
    (t): t is number => t !== null,
  );
  const lastMoved = Math.max(...times);
  const written = line.written ? at(line.written) : null;
  const fresh = written !== null && written >= lastMoved;
  // Dec 3 ("TWENTY things needs me"): a fresh line's Move is the judged answer. The open row's Who or
  // Waits naming the owner is only a word match ("Dane, only if he wants"), so it forces "you" only
  // once the line is stale, when the row may have moved onto him since it was written.
  const forced = !fresh && stateOf(row, hold, policy.owners) === "waiting on you";
  const move = (forced ? "you" : line.move) as Move;
  if (line.area === "dock" && !line.asked && line.theme && move !== "you") return { kind: "theme", theme: line.theme as Theme, parked: move === "parked" };
  const plain = [line.title, line.status, line.waits ?? "", line.done];
  if ([...allCells(row), ...plain].some(oversize)) return { kind: "excluded", warning: `a cell longer than ${MATCH_SPAN} characters` };
  if (isPlainExcluded(policy, ...plain) || namesConfigured(policy, ...plain)) return { kind: "excluded", term: true };
  const asked = line.asked ? askedDay(line.asked, madeAt) : null;
  return {
    kind: "item",
    item: {
      id: gateId(row.id),
      area: gateFixed(line.area as Area),
      title: gatePlain(line.title, PLAIN_TITLE_MAX),
      status: gatePlain(line.status, LINE_MAX),
      waits: line.waits === null ? null : gatePlain(line.waits, LINE_MAX),
      done: gatePlain(line.done, LINE_MAX),
      move: gateFixed(move),
      asked: asked === null ? null : gateTime(asked),
      since: gateTime(since),
      last_moved: gateTime(lastMoved),
      fresh,
    },
  };
}

// The app's order: Move (you, cain, queued, parked), then last_moved newest first; the open table's
// order breaks a tie (the sort is stable).
export function itemOrder(a: Item, b: Item): number {
  return MOVES.indexOf(a.move) - MOVES.indexOf(b.move) || Date.parse(b.last_moved) - Date.parse(a.last_moved);
}

export interface BuiltV4 {
  snapshot: ExportSignedV4 | ExportSignedV5 | ExportSignedV6 | ExportSignedV7;
  // One line per malformed or oversized row: path and row number, never the row's text.
  warnings: string[];
  // Version 3's word reports: always empty here (the plain lines skip the word lists), kept so the
  // dry run and --strict read both the same way.
  leftovers: LeftoverAt[];
  unknowns: LeftoverAt[];
  nameLike: LeftoverAt[];
  // How many items each area has.
  areas: Record<string, number>;
  // The rows left out by a gate (term), and (version 3 only) by a word: counts only.
  leftOut: { term: number; word: number };
  dropped: { leftovers: LeftoverAt[]; unknowns: LeftoverAt[]; nameLike: LeftoverAt[] };
  vocabOnly: number;
  allowSaved: number;
  prints: string[];
  // Cain 0.29.1: the stable digest (rowIdPrint) of each open row the filter left out or skipped, and of each row up
  // (an item or a theme count), for the feed's carried approval; rows with no line yet are in neither.
  heldPrints?: string[];
  upPrints?: string[];
  // Cain 0.29.1, review round 2: how many of the held rows have no well-formed id (their digest is of the raw line).
  heldNoId?: number;
  // 0.35.8 review round 1, point 4: the stable digest of each open row with no line in state/surface.md yet.
  noLinePrints?: string[];
  // Rows counted in a theme, and items whose line is older than the row's last move.
  themed: number;
  stale: number;
  // The open rows' sightings after this run (seeRow), to keep as the exporter's state; null when the
  // run was given none to read.
  seen: RowSeen | null;
  // Version 5: waiting rows whose text the filter held (sent as WAITING_GENERIC with their link only), and
  // each one's message, rule and text, for the private report alone.
  waitingHeld?: number;
  // Fix round 1 of 0.28.2: of those, the rows shown as the generic line (no card kind from the link's records).
  waitingGeneric?: number;
  waitingHeldRows?: { message: string; why: string; text: string | null; line?: string }[];
  // Fix round 2 of 0.27.6: what the signing path's reader of the link's records gave (linkNoticesKey), for the private
  // report alone; only buildSnapshotForSigning sets it.
  linkRecords?: string;
  // Version 6: how many rows carry an offer; each offer left off a row, with why (the private report only);
  // how many settled answers' whys went as WHY_HELD; how many devices were left out for their label.
  site?: { offers: number; offersHeld: { message: string; why: string }[]; whysHeld: number; devicesHeld: number; talk?: { entries: number; dropped: number } };
  // Version 8: the put-off rows held back, by their line in LATER_FILE (the dry run).
  laterHeld?: number[];
}

// --- version 5: what waits on his tap in Discord (shared/v5.ts) ---------------------------------

// What the Cain App's feed hands the exporter (--waiting <file>), read from the link's own records on the
// Pi: his DM's id, a number that grows whenever the rows change (`live`), and per open ask or card with
// buttons its message id, the full text he was shown (or null when the link keeps none), when it was posted
// (ms), the record code it is about (or null) and, for a card, `title: "first-line"` (its title is the
// first line of the text; an ask's is the whole text). Nothing else is read from it.
// Review of 0.27.6: a row carries no notice kind; one there is ignored, never proof (linkNotices reads them).
export interface WaitingRowIn { message: string; text: string | null; posted: number; item: string | null; title?: "first-line" }
export interface LateIn { item: string; days: number }
export interface WaitingInput {
  live: number;
  // The overdue promises, from a file of their own (parseOverdue), null with no current count: a version 7 is then an 8.
  overdue?: LateIn[] | null;
  dm: string;
  run?: string;   // fix round 1 of 0.28.2: the run root wrote it in (shared/v5.ts isRunId), checked against its records copy
  rows: WaitingRowIn[];
  // Version 6 (Cain 0.28.0): what lets him answer from the site, as the link wrote it for the feed
  // (/data/link/site.json, shared/v6.ts SiteFile), handed in beside the rows as the file's `site` field. With
  // it the snapshot is version 6; without it, version 5 as before. Cain 0.29.0: with its `talk` set, version 7.
  site?: SiteFile;
}

// The overdue file (--overdue, `{count, list}` or null). One that can't be read or doesn't add up is null, never an
// empty list, and never holds up his cards; so is one past LATE_MAX, which could grow an upload past what the Worker takes.
export const LATE_MAX = 500;
const lateList = (v: unknown): LateIn[] | null =>
  Array.isArray(v) && v.length <= LATE_MAX && v.every((e) => typeof e?.item === "string" && isCount(e.days) && e.days > 0) ? v.map((e: LateIn) => ({ item: e.item, days: e.days })) : null;
export function parseOverdue(read: () => string): LateIn[] | null {
  try {
    const { count, list } = JSON.parse(read()), late = lateList(list);
    return count === late?.length ? late : null;
  } catch {
    return null;
  }
}

// The file's text, checked: a malformed file is refused whole (exit 2 in index.ts), never half read. Its
// size never refuses it (round 1 of review): any number of rows is read (past WAITING_MAX the newest are
// sent and the rest counted), and a text too long to check whole (past MATCH_SPAN) is read as null, so its
// row says only WAITING_GENERIC.
export function parseWaiting(text: string): WaitingInput {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("the waiting file is not JSON");
  }
  if (!isPlainObject(v)) throw new Error("the waiting file is not an object");
  const live = v.live, dm = v.dm, rows = v.rows;
  if (typeof live !== "number" || !Number.isSafeInteger(live) || live < 0) throw new Error("the waiting file's live is not a count");
  if (!isSnowflake(dm)) throw new Error("the waiting file's dm is not a Discord id");
  if (!Array.isArray(rows)) throw new Error("the waiting file's rows are not a list");
  // Fix round 1 of 0.28.2: the run root wrote this file in, which its copy of the link's records must name too.
  if (v.run !== undefined && !isRunId(v.run)) throw new Error("the waiting file's run is not a run id");
  const run = v.run === undefined ? {} : { run: v.run as string };
  const out: WaitingInput["rows"] = [];
  for (const r of rows) {
    if (!isPlainObject(r)) throw new Error("a waiting row is not an object");
    const { message, text: t, posted, item, title } = r;
    if (!isSnowflake(message)) throw new Error("a waiting row's message is not a Discord id");
    if (t !== null && typeof t !== "string") throw new Error("a waiting row's text is not null or a string");
    if (typeof posted !== "number" || !Number.isSafeInteger(posted) || posted <= 0) throw new Error("a waiting row's posted is not a time");
    if (item !== null && typeof item !== "string") throw new Error("a waiting row's item is not null or a string");
    if (title !== undefined && title !== "first-line") throw new Error("a waiting row's title is not first-line");
    const full = typeof t === "string" && !oversize(t) ? t : null;
    out.push({ message, text: full, posted, item: item as string | null, ...(title ? { title } : {}) });
  }
  if (v.site === undefined) return { live, dm, rows: out, ...run };
  try {
    return { live, dm, rows: out, ...run, site: parseSite(v.site) };
  } catch (e) {
    throw new Error(`the waiting file's site: ${(e as Error).message}`);
  }
}

// Fix round of 0.27.6: the link's own records of its notices. The signing path reads them only at their fixed path
// (link-records.ts LINK_RECORDS and its second copy, owned by root: buildSnapshotForSigning); this reader takes the path
// and owners so its checks can be tested on their own, and what it returns feeds nothing a caller can sign. Each copy
// must be a plain file with one link, owned by an owner in `owners`, not writable by group or others, at most 8 MiB (the
// feed's own cap on the same file), naming the waiting feed's DM; each directory above it must be owned by such an owner
// and not writable by group or others. The newer copy (saveGen) is used, and from it only the notices still listed in
// Needs you at `now` (shared/v5.ts listedInNeedsYou, the feed's and the sweep's own test), each bound to its row's link.
// Fix round 2: a refusal says why (for the private report only), and the result is the same for the same records, so
// the feed can tell when it changes (its upload key holds linkNoticesKey).
// Fix round 1 of 0.28.2: what it reads is root's copy for this run (feed/core.ts recordsCopy), one file only (never a
// ".2" sibling), a closed projection (shared/v5.ts RECORDS_COPY_FORMAT): each record exactly its kind, from a fixed list,
// and whether it is open, judged by root when it wrote the copy for this run. The copy must name the waiting file's run;
// one missing, from another run, or of any other shape is refused whole, and every row then shows the generic line.
export type LinkRead = { notices: RecordedNotices; why: null } | { notices: null; why: string };
// The owners a reader accepts: any set of uids (a ReadonlySet does). Fix round 3: the signing path passes only ROOT_ONLY.
export interface Owners {
  has(uid: number): boolean;
}
const LINK_RECORDS_MAX = 8 << 20;
const refused = (why: string): LinkRead => ({ notices: null, why });
const modeText = (m: number) => (m & 0o7777).toString(8).padStart(4, "0");
function parentProblem(path: string, owners: Owners): string | null {
  let dir = dirname(resolvePath(path));
  for (;;) {
    let st;
    try {
      st = lstatSync(dir);
    } catch {
      return `${dir}: unreadable`;
    }
    if (st.isSymbolicLink()) return `${dir}: a link, not a directory`;
    if (!st.isDirectory()) return `${dir}: not a directory`;
    if (!owners.has(st.uid)) return `${dir}: owner ${st.uid} not accepted`;
    if (st.mode & 0o022) return `${dir}: mode ${modeText(st.mode)} lets group or others write`;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
export function linkNotices(dm: string, run: string | undefined, path: string, owners: Owners): LinkRead {
  if (!isSnowflake(dm)) return refused("the waiting feed's DM is not an id");
  if (!isRunId(run)) return refused("the waiting file names no run");
  const parent = parentProblem(path, owners);
  if (parent) return refused(`a parent directory: ${parent}`);
  // Fix round 1 of 0.28.2: exactly the one file, never a sibling copy: root writes one copy per run.
  const name = basename(path);
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ENOENT") return refused(`${name}: missing`);
    return refused(code === "ELOOP" ? `${name}: a link, not the file` : `${name}: unreadable (${code ?? "error"})`);
  }
  let v: unknown;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return refused(`${name}: not a plain file`);
    if (st.nlink !== 1) return refused(`${name}: ${st.nlink} hard links`);
    if (!owners.has(st.uid)) return refused(`${name}: owner ${st.uid} not accepted`);
    if (st.mode & 0o022) return refused(`${name}: mode ${modeText(st.mode)} lets group or others write`);
    if (st.size > LINK_RECORDS_MAX) return refused(`${name}: size ${st.size} over 8 MiB`);
    try {
      v = JSON.parse(readFileSync(fd, "utf8"));
    } catch (e) {
      return refused(e instanceof SyntaxError ? `${name}: parse error` : `${name}: unreadable`);
    }
  } catch {
    return refused(`${name}: unreadable`);
  } finally {
    closeSync(fd);
  }
  // The closed projection (shared/v5.ts RECORDS_COPY_FORMAT): exactly these fields, each record exactly {kind, open}.
  const exact = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
  if (!isPlainObject(v) || !exact(v, ["format", "run", "dm", "messages"]) || v.format !== RECORDS_COPY_FORMAT || !isPlainObject(v.messages))
    return refused(`${name}: parse error (not root's copy of the link's records)`);
  if (v.dm !== dm) return refused(`${name}: DM mismatch`);
  if (v.run !== run) return refused(`${name}: from another run`);
  const out = new Map<string, string>();
  for (const [id, m] of Object.entries(v.messages as Record<string, unknown>)) {
    if (!isSnowflake(id) || !isPlainObject(m) || !exact(m, ["kind", "open"]) || typeof m.kind !== "string" || !COPY_KINDS.has(m.kind) || typeof m.open !== "boolean")
      return refused(`${name}: a record outside the copy's closed shape`);
    if (m.open) out.set(discordLink(dm, id), m.kind);
  }
  return { notices: out, why: null };
}
// What the reader gave, as one line: the refusal, or the open notices it names, sorted. The private report shows it, and
// the feed keys its uploads on it, so a repaired copy brings the fixed lines back at the next upload.
export function linkNoticesKey(r: LinkRead): string {
  return r.notices === null ? `refused: ${r.why}` : `read: ${[...r.notices].map(([l, k]) => `${k} ${l}`).sort().join(", ") || "no open notices"}`;
}

// --- version 6: answering from the site (shared/v6.ts) --------------------------------------------

// Stop and Turn back on are never offered (the spec: the Pi refuses them), whatever the link wrote.
export const NEVER_CHOICES: readonly string[] = ["Stop", "Turn back on"];
// The why a settled answer carries when its own words would not pass the filter: a fixed line, taken by
// the signing gate as WAITING_GENERIC is (the answer's state still shows; Discord has the rest).
export const WHY_HELD = "Not applied";
const SITE_FIELDS = ["v", "seq", "offers", "answers", "devices", "pending", "talk"] as const;

// The link's site file (shared/v6.ts SiteFile), checked strictly and whole: exactly its seven fields (a file from a
// link before Cain 0.29.0 has no `talk`, read as null; no other field may be missing), v 1, seq
// a count, each offer keyed by a Discord message id and exactly {rev, choices} in the shape a snapshot's offer
// takes (offerProblem), the answers, devices and pending enrollment in theirs (answersProblem, devicesProblem,
// pendingProblem: null or exactly {id, code}, a device id and six digits as 123 456), and the talk null or the
// sealed conversation in its shape (shared/talk.ts talkProblem). Anything else is
// refused whole, never half read, with a message naming the field only. A fresh plain copy is returned. Root's
// feed reads /data/link/site.json with it, and the exporter its `site` field.
export function parseSite(v: unknown): SiteFile {
  if (!isPlainObject(v)) throw new Error("not an object");
  const keys = Object.keys(v);
  const want = Object.hasOwn(v, "talk") ? SITE_FIELDS : SITE_FIELDS.filter((k) => k !== "talk");
  if (keys.length !== want.length || !want.every((k) => keys.includes(k))) throw new Error("not exactly v, seq, offers, answers, devices, pending and talk");
  if (v.v !== 1) throw new Error("v is not 1");
  if (typeof v.seq !== "number" || !Number.isSafeInteger(v.seq) || v.seq < 0) throw new Error("seq is not a count");
  if (!isPlainObject(v.offers)) throw new Error("offers are not an object");
  const offers: SiteFile["offers"] = {};
  for (const [card, o] of Object.entries(v.offers)) {
    if (!isSnowflake(card)) throw new Error("offers: a key that is not a Discord message id");
    if (!isPlainObject(o) || Object.keys(o).length !== 2 || !Object.hasOwn(o, "rev") || !Object.hasOwn(o, "choices")) throw new Error(`offers[${card}]: not exactly rev and choices`);
    const p = offerProblem({ card, rev: o.rev, choices: o.choices }, "/" + card);
    if (p) throw new Error(`offers[${card}].${p}`);
    offers[card] = { rev: o.rev as string, choices: (o.choices as Choice[]).map((c) => ({ label: c.label, strong: c.strong })) };
  }
  const ap = answersProblem(v.answers);
  if (ap) throw new Error(`answers${ap.startsWith("[") ? "" : ": "}${ap}`);
  const dp = devicesProblem(v.devices);
  if (dp) throw new Error(`devices${dp.startsWith("[") ? "" : ": "}${dp}`);
  const pp = pendingProblem(v.pending);
  if (pp) throw new Error(`pending: ${pp}`);
  const pending = v.pending as Pending | null;
  const rawTalk = Object.hasOwn(v, "talk") ? v.talk : null;
  const tp = rawTalk === null ? null : talkProblem(rawTalk);
  if (tp) throw new Error(tp.startsWith("talk") ? tp : `talk: ${tp}`);
  return {
    v: 1,
    seq: v.seq,
    offers,
    answers: (v.answers as AnswerResult[]).map((a) => ({ nonce: a.nonce, state: a.state, why: a.why })),
    devices: (v.devices as DeviceRow[]).map((d) => ({ id: d.id, label: d.label })),
    pending: pending === null ? null : { id: pending.id, code: pending.code },
    talk: rawTalk === null ? null : talkCopy(rawTalk as Talk),
  };
}

// A fresh plain copy of a sealed talk that passed talkProblem: its inbox, and each entry's id, time, iv, sealed
// text and each device's sealed content key. Nothing in it is readable without a private key, so no word rule
// runs on it (shared/v7.ts).
function talkCopy(t: Talk): Talk {
  return {
    inbox: t.inbox,
    thread: t.thread.map((e) => ({
      id: e.id,
      at: e.at,
      iv: e.iv,
      ct: e.ct,
      keys: Object.fromEntries(Object.keys(e.keys).map((d) => [d, { iv: e.keys[d].iv, wrapped: e.keys[d].wrapped }])),
    })),
  };
}

// The sealed talk as the snapshot carries it: the oldest entries dropped until its canonical bytes are at most
// TALK_MAX_BYTES (the link keeps it under that already).
export function talkWithin(t: Talk): { talk: Talk; dropped: number } {
  const thread = [...t.thread];
  let dropped = 0;
  while (thread.length && new TextEncoder().encode(JSON.stringify({ inbox: t.inbox, thread })).byteLength > TALK_MAX_BYTES) {
    thread.shift();
    dropped++;
  }
  return { talk: { inbox: t.inbox, thread }, dropped };
}

// The site's own words' proper-noun gate (ordinaryGate): a choice label, a settled answer's why and a device
// label. Each is a few words the Pi or a card wrote, capitalised by their style ("Filed", "Not sure", "Answered
// in Discord first"), so a capitalised word passes when the allow list knows it, or when it is an ordinary word:
// the vocabulary knows its lower-case form and no name list holds it (NAME_WORDS). The first word may also be an
// ordinary word that is a name too (name-words.txt [common]: "Do", "Call"), read as the ordinary word there, as
// a button starts with a verb ("Do it"). Every other capitalised word fails, a name-list word past the first
// included, and a configured name fails before this gate runs. The rows' gate (liveTextProblem's default) is
// not widened by this: it serves only these few words the site shows beside a row.
const ORDINARY_ALLOW = new WeakMap<Policy, Set<string>>();
function ordinaryAllow(policy: Policy): Set<string> {
  let a = ORDINARY_ALLOW.get(policy);
  if (!a) {
    a = new Set(policy.allowWords);
    for (const w of policy.vocabulary) if (!NAME_WORDS.has(w)) a.add(w);
    ORDINARY_ALLOW.set(policy, a);
  }
  return a;
}
export function ordinaryGate(text: string, policy: Policy): { words: string[] } {
  const first = /^\p{Lu}\p{Ll}*(?=[\s,.;:!?]|$)/u.exec(text);
  const t = first && NAME_WORDS_COMMON.has(first[0].toLowerCase()) ? first[0].toLowerCase() + text.slice(first[0].length) : text;
  return properNounGate(t, ordinaryAllow(policy));
}

// Why a choice label may not go on the site, or null: one line in the normal form, at most LABEL_MAX
// characters, never Stop or Turn back on, and the same privacy rules as a row's text (liveTextProblem), with
// the site's own words' proper-noun gate (ordinaryGate). A label is never rewritten: one that fails takes its whole offer
// off the row.
export function labelProblem(label: string, policy: Policy): string | null {
  if (!isLine(label, LABEL_MAX) || normalise(label) !== label) return "not one line in the normal form";
  if (NEVER_CHOICES.includes(label)) return "Stop or Turn back on";
  return liveTextProblem(label, policy, (n) => ordinaryGate(n, policy));
}

// The offer a row carries, or null with why (the private report's words; none when the link offered nothing).
// Only a row whose text went as written (waitingText: not held, and no name replaced by a stand-in), and not cut short
// (liveExcerptCut), with every label passing labelProblem.
export function offerFor(
  t: { text: string; held: boolean; cut?: true; named?: true },
  offer: SiteFile["offers"][string] | undefined,
  policy: Policy,
): { offer: SiteFile["offers"][string] | null; why?: string } {
  if (!offer) return { offer: null };
  if (t.held) return { offer: null, why: "the row's text is held" };
  if (t.cut) return { offer: null, why: "the row's text was cut short" };
  if (t.named) return { offer: null, why: "the row's text has a name replaced" };
  for (let i = 0; i < offer.choices.length; i++) {
    const p = labelProblem(offer.choices[i].label, policy);
    if (p) return { offer: null, why: `choice ${i + 1}: ${p}` };
  }
  return { offer };
}

// A settled answer's why as the snapshot carries it: kept when it passes the same rules as a row's text, else
// WHY_HELD (the answer itself is never dropped: the site shows its state from here alone).
export function answerWhy(why: string | null, policy: Policy): { why: string | null; held: boolean } {
  if (why === null || why === WHY_HELD) return { why, held: false };
  return normalise(why) === why && liveTextProblem(why, policy, (n) => ordinaryGate(n, policy)) === null ? { why, held: false } : { why: WHY_HELD, held: true };
}
// The Pi builds a device's label from fixed words only (the spec's round 1: browser and system), "<browser> on
// <system>". Those words are product names, nothing of his, but several are off the word lists ("iPhone",
// "Mac", "Firefox"), so a label made exactly of them is taken as written; any other label
// passes the same rules as a row's text.
// The words are the shared ones (shared/answer.ts BROWSERS and SYSTEMS), the same lists the site and the Pi use.
export const DEVICE_BROWSERS: readonly string[] = BROWSERS;
export const DEVICE_SYSTEMS: readonly string[] = SYSTEMS;
export const isFixedDeviceLabel = (label: string) => {
  const at = label.indexOf(" on ");
  return at > 0 && DEVICE_BROWSERS.includes(label.slice(0, at)) && DEVICE_SYSTEMS.includes(label.slice(at + 4));
};
// Whether an enrolled device's label may go on the site: one made of the fixed words (isFixedDeviceLabel), or one
// that passes the same rules as a row's text. A device whose label fails is left out of the snapshot (counted),
// never rewritten.
export const deviceLabelOk = (label: string, policy: Policy) =>
  normalise(label) === label && (isFixedDeviceLabel(label) || liveTextProblem(label, policy, (n) => ordinaryGate(n, policy)) === null);

// Why a live text (the full text or the excerpt sent) must stay home, or null. Round 1 of review: the same
// strictness as the unattended rows, whatever made the text, since no one reads it first:
// - the private marker (as written and in its normal form);
// - isExcluded: the private terms, every stem (the generic ones included: a money or health word),
//   money amounts, account shapes and long numbers; a text too long to check whole fails;
// - a configured name (owner_names and names);
// - a capitalised word off the allow list (the proper-noun gate: a name no list holds);
// - a lower-case or uncased word off the common, name or vocabulary lists (wordCheck's unknown words);
// - a name-like word (name-words.txt [common]) off the allow list.
// Fix round of 0.27.6: its rules as one list, in order. The name step's check of the original text (nonNameProblem) is
// this list without the rules marked `name`, so a rule added here applies there too. `ours` says a word is the name
// step's to replace (the word rules then pass it); liveTextProblem passes none. `gate` is the proper-noun gate: the allow
// list's for a row's text, ordinaryGate for the site's own words (version 6).
export interface LiveRule {
  why: string;
  name?: true;
  test: (text: string, n: string, policy: Policy, ours: (w: string) => boolean, gate: (n: string) => { words: string[] }) => boolean;
}
export const LIVE_RULES: LiveRule[] = [
  { why: "the private marker", test: (t, n) => PRIVATE_TAG.test(t) || PRIVATE_TAG.test(n) },
  { why: "a number, an amount, an account shape, a stem or a private term", test: (t, _n, p) => isExcluded(p, t) },
  { why: "a configured name", name: true, test: (_t, n, p) => namesConfigured(p, n) },
  { why: "a capitalised word off the lists", name: true, test: (_t, n, _p, _o, gate) => gate(n).words.length > 0 },
  { why: "a word off the lists", test: (_t, n, p, ours) => wordCheck(n, p.vocabulary).unknown.some((x) => !ours(x)) },
  {
    why: "a name-like word",
    test: (_t, n, p, ours) => wordCheck(n, p.vocabulary).nameLike.some((x) => !ours(x) && !OUTPUT_WORDS.includes(fold(x)) && !p.allowWords.has(fold(x))),
  },
];
function liveProblem(
  text: string,
  policy: Policy,
  rules: readonly LiveRule[],
  ours: (w: string) => boolean,
  gate: (n: string) => { words: string[] } = (n) => properNounGate(n, policy.allowWords),
): string | null {
  const n = normalise(text);
  for (const r of rules) if (r.test(text, n, policy, ours, gate)) return r.why;
  return null;
}
export function liveTextProblem(
  text: string,
  policy: Policy,
  gate: (n: string) => { words: string[] } = (n) => properNounGate(n, policy.allowWords),
): string | null {
  return liveProblem(text, policy, LIVE_RULES, () => false, gate);
}

// The excerpt a row sends: a card's first line or an ask's whole text, collapsed to one line in the normal
// form, cut at a word to at most WAITING_TEXT_MAX characters with "..." when longer.
const excerptSource = (text: string, title?: "first-line") => {
  const src = title === "first-line" ? (text.split("\n").map((l) => l.trim()).find((l) => l) ?? "") : text;
  return normalise(src.replace(/\s+/g, " ").trim()).replace(/\s+/g, " ").trim();
};
// Version 6: whether the row's text is cut short, so its row gets no offer. A card's title (its first line) is
// its whole title, not a cut; the excerpt is cut when the line it is taken from is longer than WAITING_TEXT_MAX,
// or when it ends "..." (a text the feed already cut, or one that trails off: either way not a question he can
// read whole).
export function liveExcerptCut(text: string, title?: "first-line"): boolean {
  const t = excerptSource(text, title);
  return [...t].length > WAITING_TEXT_MAX || t.endsWith("...");
}
export function liveExcerpt(text: string, title?: "first-line"): string {
  const t = excerptSource(text, title);
  if ([...t].length <= WAITING_TEXT_MAX) return t;
  const cut = cutCodePoints(t, WAITING_TEXT_MAX - 3);
  const sp = cut.lastIndexOf(" ");
  return (sp > 0 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, "") + "...";
}

// Cain 0.27.6: the name step, only for building a waiting row's text (the gate is unchanged). Only a token the
// configured name rules call a name (a part of owner_names or names, or a word only name-words.txt [names] holds)
// becomes "someone" ("Someone" at a line's start), never "you". Any other capitalised word the gate catches ("Mark",
// "Will", "Rose", "Bartholomew") makes it null, so the row stays generic.
const STAND_INS = new Set(["someone", "someone's", "someone\u2019s"]);
// Review of 0.27.6: a stand-in after a sentence's end or a line break is capitalised.
// Fix round of 0.27.6: a name run is made only of tokens capitalised as written that hold a configured part, joined by
// spaces; a lower-case word never starts or extends one, and is never replaced here (the gate still judges it). A part
// that is also a common word ("Will", "May", "Rose") is replaced only inside an exact match for one configured full name
// that has a part that isn't common ("Morgan Rose"); anywhere else the row stays generic ("Will Zach sign the packet?").
// A result that still holds a configured part is null too.
const COMMON_PARTS: ReadonlySet<string> = new Set([...COMMON_WORDS_FILE.map(fold), ...NAME_WORDS_COMMON]);
const POSS = /['\u2019][sS]$/;
export function namesReplaced(text: string, policy: Pick<Policy, "ownerNames" | "names" | "allowWords">): string | null {
  const everyone = [...policy.ownerNames, ...policy.names];
  const configured = partsOf(everyone);
  const fulls = everyone.map((n) => fold(n).split(/\s+/).filter(Boolean)).filter((f) => f.length && f.some((w) => w.split(/[-'\u2019]/).some((p) => !COMMON_PARTS.has(p))));
  const isName = (p: string) => configured.has(p) || (NAME_WORDS.has(p) && !NAME_WORDS_COMMON.has(p) && !CALENDAR_WORDS.includes(p));
  const n = normalise(text);
  const partsIn = (tok: string) => tok.replace(POSS, "").split(/[-'\u2019]/).map(fold).filter((p) => configured.has(p));
  // The runs, each as its tokens' [start, end] in n.
  const runs: [number, number][][] = [];
  let end = -1;
  for (const m of n.matchAll(TOKEN)) {
    const at = m.index!, tok = m[0];
    if (!/^\p{Lu}/u.test(tok) || !partsIn(tok).length) continue;
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1][1] === end && /^[^\S\n]+$/.test(n.slice(end, at))) last.push([at, at + tok.length]);
    else runs.push([[at, at + tok.length]]);
    end = at + tok.length;
  }
  for (const run of runs) {
    const words = run.map(([a, b], i) => fold(i === run.length - 1 ? n.slice(a, b).replace(POSS, "") : n.slice(a, b)));
    for (let i = 0; i < words.length; ) {
      const hit = fulls.find((f) => f.length <= words.length - i && f.every((w, j) => words[i + j] === w));
      if (hit) { i += hit.length; continue; }
      if (partsIn(n.slice(run[i][0], run[i][1])).some((p) => COMMON_PARTS.has(p))) return null;
      i++;
    }
  }
  let out = "", from = 0;
  for (const run of runs) {
    const [a] = run[0], [, b] = run[run.length - 1];
    out += n.slice(from, a) + (POSS.test(n.slice(a, b)) ? "someone's" : "someone");
    from = b;
  }
  out += n.slice(from);
  const g = properNounGate(out, policy.allowWords);
  for (const w of g.words) {
    const parts = fold(w).replace(/['\u2019]s?$/, "").split(/['\u2019-]/);
    if (!parts.every((p) => p && isName(p))) return null;
  }
  const res = g.text.replace(/(^\s*|[.!?]\s+|\n\s*)someone/g, "$1Someone");
  return namesConfigured(policy, res) ? null : res;
}

// Cain 0.27.6: judged on the excerpt the row will show. Generic when a stand-in opens it as a vocative (set off by a
// comma, colon or dash), or the stand-ins are more than one or more than a third of its words. Review of 0.27.6: also
// when one is set off on both sides ("Thanks, someone - is it filed?") or ends a sentence after a comma ("Is the
// packet filed, someone?").
export function standInProblem(excerpt: string): string | null {
  const words = excerpt.match(TOKEN) ?? [];
  const stand = words.filter((w) => STAND_INS.has(fold(w))).length;
  if (!stand) return null;
  if (/^\s*someone(?:['\u2019]s)?\s*[,;:\-\u2010-\u2015]/i.test(excerpt)) return "a stand-in opens the excerpt";
  // Fix round of 0.27.6: and one that opens a later sentence the same way ("Done. Someone, is it filed?").
  // Rebuild (P280): with or without a space after the stop ("Done.Someone, is it filed?"), and a capitalised one
  // mid-excerpt, which only a sentence or line start makes ("Done\nSomeone, is it filed?" reads as one line once excerpted).
  if (/[.!?]\s*someone(?:['\u2019]s)?\s*[,;:\-\u2010-\u2015]/i.test(excerpt)) return "a stand-in opens a sentence as a vocative";
  if (/\sSomeone(?:['\u2019]s)?\s*[,;:\-\u2010-\u2015]/.test(excerpt)) return "a stand-in opens a sentence as a vocative";
  if (/[,;:\-\u2010-\u2015]\s*someone(?:['\u2019]s)?\s*(?:[,;:\-\u2010-\u2015.!?]|$)/i.test(excerpt)) return "a stand-in set off as a vocative";
  if (stand > 1) return "more than one stand-in in the excerpt";
  if (stand * 3 > words.length) return "stand-ins in more than a third of the excerpt";
  // Fix round 2 of 0.27.6: one that ends the excerpt, with only punctuation after it, reads as an address too ("Is it
  // filed someone?"), in either form ("Is the folder someone's?").
  if (/(?:^|[^\p{L}\p{N}'\u2019])someone(?:['\u2019]s)?[^\p{L}\p{N}]*$/iu.test(excerpt)) return "a stand-in ends the excerpt";
  return null;
}

// The text as a row sends it (round 1 of review): the privacy rules run on the full text first, before
// any title is taken or anything is cut; then the excerpt is taken and checked again, with its form (one
// line, the normal form). A text held at either step, or none (the link keeps none, or it was too long to
// check), is WAITING_GENERIC: the row then carries only its link. `why` names the rule, for the private
// report only.
// Cain 0.27.6: a text held only for a name goes with the names replaced when the unchanged gate passes the result and
// its excerpt and standInProblem finds nothing. Review of 0.27.6: the original text first meets every rule but the name
// ones (nonNameProblem), and the four notice lines are reserved: only waitingRows gives one, for a row the link's
// records name (RecordedNotices); a text that reads exactly like one is generic.
const NAME_ONLY: ReadonlySet<string> = new Set(LIVE_RULES.filter((r) => r.name).map((r) => r.why));
export const RESERVED = "a reserved notice line";
export function nonNameProblem(text: string, policy: Policy): string | null {
  // A token wholly made of configured name parts is the name step's; any other meets the word rules here.
  const configured = partsOf([...policy.ownerNames, ...policy.names]);
  const ours = (x: string) => fold(x).replace(/['\u2019]s?$/, "").split(/['\u2019-]/).every((p) => configured.has(p));
  return liveProblem(text, policy, LIVE_RULES.filter((r) => !r.name), ours);
}
// Version 6: `cut` marks a text sent cut short (liveExcerptCut), so its row gets no offer.
export function waitingText(text: string | null, policy: Policy, title?: "first-line"): { text: string; held: boolean; why?: string; named?: true; cut?: true } {
  const held = (why: string) => ({ text: WAITING_GENERIC, held: true, why });
  const cut = (src: string) => (liveExcerptCut(src, title) ? { cut: true as const } : {});
  if (text === null) return held("no text to check");
  const full = liveTextProblem(text, policy);
  if (full && NAME_ONLY.has(full)) {
    const other = nonNameProblem(text, policy);
    if (other) return held(other);
    const named = namesReplaced(text, policy);
    if (named !== null && liveTextProblem(named, policy) === null) {
      const t = liveExcerpt(named, title);
      const left = standInProblem(t);
      if (left) return held(left);
      if (FIXED_LINES.has(t)) return held(RESERVED);
      if (isLine(t, WAITING_TEXT_MAX) && normalise(t) === t && liveTextProblem(t, policy) === null) return { text: t, held: false, named: true, ...cut(named) };
    }
    return held(full);
  }
  if (full) return held(full);
  const t = liveExcerpt(text, title);
  if (!isLine(t, WAITING_TEXT_MAX) || normalise(t) !== t) return held("not one line in the normal form");
  if (FIXED_LINES.has(t)) return held(RESERVED);
  const ex = liveTextProblem(t, policy);
  if (ex) return held(`the excerpt: ${ex}`);
  return { text: t, held: false, ...cut(text) };
}

// The rows, newest first, one per message: the newest WAITING_MAX are sent, and how many more wait is
// counted (`more`, signed as waiting_more), never a refusal. `item` is kept only when it names one of
// this snapshot's own items, as that item's id; the item then shows once, as this row. `heldRows` lists
// each held row's message, rule and text, for the private report only (left-out.txt on the Pi).
// Fix round 2 of 0.27.6: the exported form takes no notice kinds; only the signing path's own builder passes them.
// Version 6 (input.site given): `offers` is each sent row's offer, in the rows' order (offerFor: the link's
// offer for that very message, only on a row sent whole with every label passing), and `offersHeld` each offer
// left off, with why, for the private report only.
export function waitingRows(input: WaitingInput, policy: Policy, items: readonly Item[]) {
  return rowsWith(input, policy, items, null);
}
function rowsWith(
  input: WaitingInput,
  policy: Policy,
  items: readonly Item[],
  recorded: RecordedNotices | null,
): {
  rows: ExportWaiting[];
  held: number;
  generic: number;
  more: number;
  heldRows: { message: string; why: string; text: string | null; line?: string }[];
  notices: Map<string, string>;
  offers: (ExportOffer | null)[];
  offersHeld: { message: string; why: string }[];
} {
  const ids = new Map(items.map((i) => [i.id.toUpperCase(), i.id]));
  const seen = new Set<string>();
  const sorted = [...input.rows].sort((a, b) => b.posted - a.posted || (a.message < b.message ? -1 : 1));
  const rows: ExportWaiting[] = [];
  const heldRows: { message: string; why: string; text: string | null; line?: string }[] = [];
  // Cain 0.27.6: each fixed-line row's recorded kind, by its link (RecordedNotices); never in the snapshot.
  const notices = new Map<string, string>();
  const offers: (ExportOffer | null)[] = [];
  const offersHeld: { message: string; why: string }[] = [];
  let more = 0;
  for (const r of sorted) {
    if (seen.has(r.message)) continue;
    seen.add(r.message);
    if (rows.length >= WAITING_MAX) {
      more++;
      continue;
    }
    const link = discordLink(input.dm, r.message);
    const kind = recorded?.get(link);
    const line = noticeLine(kind);
    const t: { text: string; held: boolean; why?: string; cut?: true; named?: true } = line !== null ? { text: line, held: false } : waitingText(r.text, policy, r.title);
    // Cain 0.28.2: a row whose words the filter held shows its card kind's line, when the link's records give one, in
    // place of the generic line. It stays held for its offer: no answer buttons on a row whose words didn't pass.
    const shown = line ?? (t.held ? heldLine(kind) : null);
    if (t.held) heldRows.push({ message: r.message, why: t.why ?? "held", text: r.text, ...(shown !== null ? { line: shown } : {}) });
    if (shown !== null) notices.set(link, kind!);
    rows.push({
      text: mark(shown ?? t.text),
      link: mark(link),
      posted: gateTime(r.posted),
      item: r.item ? (ids.get(r.item.trim().toUpperCase()) ?? null) : null,
    });
    if (input.site) {
      const o = offerFor(t, Object.hasOwn(input.site.offers, r.message) ? input.site.offers[r.message] : undefined, policy);
      if (o.why) offersHeld.push({ message: r.message, why: o.why });
      offers.push(o.offer ? { card: mark(r.message), rev: mark(o.offer.rev), choices: o.offer.choices.map((c) => ({ label: mark(c.label), strong: c.strong })) } : null);
    }
  }
  return { rows, held: heldRows.length, generic: heldRows.filter((h) => h.line === undefined).length, more, heldRows, notices, offers, offersHeld };
}

// The version 4 snapshot from the record: the open table (state/PENDING.md), the holds, the notes and
// the plain lines (state/surface.md). A line whose Id is not an open row is ignored. Without the file,
// every open row is unwritten. With `seen` (the exporter's state, {} when it has none), a row's Who or
// Waits for changed since then counts in its last move (seeRow), and the result carries the new state.
// Fix round 2 of 0.27.6: it takes no notice provenance, so every notice row it builds is generic and a fixed line it
// is handed back in is refused at signing. Only buildSnapshotForSigning, below, gives fixed lines.
export function buildSnapshot(
  record: string,
  policy: Policy,
  now = new Date(),
  revision: Revision | null = null,
  source: RecordSource = diskSource(record),
  seen: RowSeen | null = null,
  waitingIn: WaitingInput | null = null,
): BuiltV4 {
  return buildWith(record, policy, now, revision, source, seen, waitingIn, null);
}
// Fix round 2 of 0.27.6: the signing path's builder (index.ts main). The same as buildSnapshot, and with a waiting input
// it reads the link's records itself, at their fixed path (link-records.ts), owned by root alone (ROOT_ONLY), through
// linkNotices. The kinds it reads are made and kept here: against the snapshot object it returns (BUILT_NOTICES), which
// gateBuiltForSigning and signGated alone read. No argument names a path, an owner or a kind.
// Fix round 3: whether a notice is still open is judged at the later of the snapshot's time and this process's own clock,
// so a caller's made-at in the past can't keep a closed notice's fixed line; made_at stays the snapshot's metadata only.
// The owner rule is this module's own: uid 0, in a frozen object never exported, so no importer can widen it.
const ROOT_ONLY: Owners = Object.freeze({ has: (uid: number) => uid === 0 });
export function buildSnapshotForSigning(
  record: string,
  policy: Policy,
  now = new Date(),
  revision: Revision | null = null,
  source: RecordSource = diskSource(record),
  seen: RowSeen | null = null,
  waitingIn: WaitingInput | null = null,
): BuiltV4 {
  const read = waitingIn ? linkNotices(waitingIn.dm, waitingIn.run, LINK_RECORDS, ROOT_ONLY) : null;
  const built = buildWith(record, policy, now, revision, source, seen, waitingIn, read);
  return read ? { ...built, linkRecords: linkNoticesKey(read) } : built;
}
function buildWith(
  record: string,
  policy: Policy,
  now: Date,
  revision: Revision | null,
  source: RecordSource,
  seen: RowSeen | null,
  waitingIn: WaitingInput | null,
  read: LinkRead | null,
): BuiltV4 {
  const path = join(record, "state", "PENDING.md");
  const pending = source.read("state/PENDING.md");
  if (pending === undefined) throw new Error("the record has no state/PENDING.md");
  const surfaceText = source.read(SURFACE_FILE);
  const lines = surfaceText === undefined ? [] : surfaceLines(surfaceText);
  if (lines === null) throw new Error(`${SURFACE_FILE} has no table with columns ${SURFACE_COLUMNS.join(", ")}`);
  const byId = new Map<string, SurfaceLine | "twice">();
  for (const l of lines) byId.set(l.id.toUpperCase(), byId.has(l.id.toUpperCase()) ? "twice" : l);
  const holds = readHolds(source);
  const madeAt = now.getTime();
  const items: ExportItem[] = [];
  const counts = new Map<Theme, { count: number; paused: number }>(THEMES.map((t) => [t, { count: 0, paused: 0 }]));
  const warnings: string[] = [];
  const areas: Record<string, number> = {};
  let excluded = 0;
  let skipped = 0;
  let unwritten = 0;
  let themed = 0;
  let stale = 0;
  const leftOut = { term: 0, word: 0 };
  const nextSeen: RowSeen = {};
  const heldPrints = new Set<string>(), upPrints = new Set<string>(), noLinePrints = new Set<string>();
  let heldNoId = 0;
  // An id on more than one open row (in any case) can't be joined to one line: before the join and
  // before any theme count, every copy is skipped, with a warning naming the file and the rows' numbers.
  const open = openTable(pending).rows.map(toOpenRow);
  const rowsOfId = new Map<string, number[]>();
  for (const row of open) if (ID_RE.test(row.id)) rowsOfId.set(row.id.toUpperCase(), [...(rowsOfId.get(row.id.toUpperCase()) ?? []), row.line]);
  for (const row of open) {
    const okId = ID_RE.test(row.id);
    const copies = okId ? rowsOfId.get(row.id.toUpperCase())! : [];
    if (copies.length > 1) {
      heldPrints.add(rowIdPrint(row));
      skipped++;
      warnings.push(`${path}:${row.line}: row skipped, its id is on more than one open row (rows ${copies.join(", ")})`);
      continue;
    }
    const sighting = okId && seen ? seeRow(seen[row.id.toUpperCase()], row, madeAt) : undefined;
    if (sighting) nextSeen[row.id.toUpperCase()] = sighting;
    // Signing refuses the whole snapshot over one row it can't take, so that row is left out here, alone. Only
    // UnsendableText is caught: anything else (a broken word list, bad holds or notes, a bug) fails the export.
    let out: OutcomeV4 = { kind: "skipped", reason: "it can't be sent as written" };
    try {
      const o = itemOf(row, okId ? holds[row.id] : undefined, okId ? noteTimes(source, row.id) : [], okId ? byId.get(row.id.toUpperCase()) : undefined, policy, madeAt, changedAt(sighting));
      if (o.kind !== "item" || !itemProblem(o.item)) out = o;
    } catch (e) {
      if (!(e instanceof UnsendableText)) throw e;
    }
    const where = `${path}:${row.line}`;
    if (out.kind === "item" || out.kind === "theme") upPrints.add(rowIdPrint(row));
    else if (out.kind === "excluded" || out.kind === "skipped") { heldPrints.add(rowIdPrint(row)); if (!okId) heldNoId++; }
    if (out.kind === "item") {
      items.push(out.item);
      areas[out.item.area] = (areas[out.item.area] ?? 0) + 1;
      if (!out.item.fresh) stale++;
    } else if (out.kind === "theme") {
      const c = counts.get(out.theme)!;
      c.count++;
      if (out.parked) c.paused++;
      themed++;
    } else if (out.kind === "unwritten") { unwritten++; noLinePrints.add(rowIdPrint(row)); }
    else if (out.kind === "excluded") {
      excluded++;
      if (out.term) leftOut.term++;
      if (out.warning) warnings.push(`${where}: row left out, ${out.warning}`);
    } else {
      skipped++;
      warnings.push(`${where}: row skipped, ${out.reason}`);
    }
  }
  items.sort(itemOrder);
  const v4: ExportSignedV4 = {
    version: SNAPSHOT_VERSION_4,
    app: gateFixed(APP_ID),
    purpose: gateFixed(PURPOSE_SNAPSHOT),
    made_at: gateTime(madeAt),
    revision: revision ? gateRevision(revision.seq, revision.commit, revision.policy) : null,
    items,
    themes: THEMES.map((t) => ({ theme: gateFixed(t), ...counts.get(t)! })),
    excluded_rows: excluded,
    skipped_rows: skipped,
    unwritten_rows: unwritten,
  };
  // Version 5 (Cain 0.27.0): with the link's open asks and cards handed in, what waits on his tap.
  const w = waitingIn ? rowsWith(waitingIn, policy, items, read?.notices ?? null) : null;
  let snapshot: ExportSignedV4 | ExportSignedV5 | ExportSignedV6 | ExportSignedV7 = v4;
  let site: BuiltV4["site"];
  let laterHeld: number[] | undefined;
  if (w && waitingIn) {
    snapshot = { ...v4, version: SNAPSHOT_VERSION_5, waiting: w.rows, waiting_more: w.more, live: waitingIn.live };
    // Version 6 (Cain 0.28.0): with the link's site file handed in too, each row's offer, the settled answers,
    // the enrolled devices and the enrollment waiting on his tap. The pending one is a device id and six digits
    // in a fixed shape, nothing he wrote, so it goes as the link wrote it (parseSite checked it).
    if (waitingIn.site) {
      const answers = waitingIn.site.answers.map((a) => ({ a, w: answerWhy(a.why, policy) }));
      const devices = waitingIn.site.devices.filter((d) => deviceLabelOk(d.label, policy));
      snapshot = {
        ...v4,
        version: SNAPSHOT_VERSION_6,
        waiting: w.rows.map((r, i) => ({ ...r, offer: w.offers[i] })),
        waiting_more: w.more,
        live: waitingIn.live,
        answers: answers.map(({ a, w: x }) => ({ nonce: a.nonce, state: a.state, why: x.why })),
        devices: devices.map((d) => ({ id: d.id, label: d.label })),
        pending: waitingIn.site.pending ? { id: waitingIn.site.pending.id, code: waitingIn.site.pending.code } : null,
      };
      site = {
        offers: w.offers.filter((o) => o !== null).length,
        offersHeld: w.offersHeld,
        whysHeld: answers.filter((x) => x.w.held).length,
        devicesHeld: waitingIn.site.devices.length - devices.length,
      };
      // Version 7 (Cain 0.29.0): with the link's sealed talk set, version 6 plus it, copied as the link sealed it
      // (sealed bytes pass no word filter; nothing of his is readable in them), the oldest entries past
      // TALK_MAX_BYTES dropped. Without it (a link with no inbox key yet), version 6 exactly as before.
      if (waitingIn.site.talk) {
        const t = talkWithin(talkCopy(waitingIn.site.talk));
        snapshot = { ...snapshot, version: SNAPSHOT_VERSION_7, talk: t.talk };
        site.talk = { entries: t.talk.thread.length, dropped: t.dropped };
        if (waitingIn.overdue !== undefined) {
          let text: string | undefined;
          try { text = source.read(LATER_FILE); } catch { /* can't be told: null, as with no file */ }
          const l = laterOf(text, policy, madeAt);
          snapshot = { ...snapshot, version: SNAPSHOT_VERSION_8, overdue: overdueOn(waitingIn.overdue, items), later: l.later };
          laterHeld = l.held;
        }
      }
    }
  }
  // Cain 0.27.6: the notice kinds go only into the exporter's own record of this snapshot object (BUILT_NOTICES); only
  // buildSnapshotForSigning hands any in.
  if (snapshot !== v4 && w!.notices.size) BUILT_NOTICES.set(snapshot, new Map(w!.notices));
  return {
    snapshot,
    waitingHeld: w?.held ?? 0,
    waitingGeneric: w?.generic ?? 0,
    waitingHeldRows: w?.heldRows ?? [],
    ...(site ? { site } : {}),
    ...(laterHeld ? { laterHeld } : {}),
    warnings,
    leftovers: [],
    unknowns: [],
    nameLike: [],
    areas,
    leftOut,
    dropped: { leftovers: [], unknowns: [], nameLike: [] },
    vocabOnly: 0,
    allowSaved: 0,
    prints: [],
    heldPrints: [...heldPrints].sort(),
    upPrints: [...upPrints].sort(),
    heldNoId,
    noLinePrints: [...noLinePrints].sort(),
    themed,
    stale,
    seen: seen ? nextSeen : null,
  };
}

// The copy signing uses for version 4, as plainSignedCopyV3 does for version 3: a fresh, frozen plain
// object built only from the input's primitive values, each read once from an enumerable data property
// after the shape is checked (closed() on the object, each item, each theme count and the revision).
export function plainSignedCopyV4(s: unknown, keyIdHex: string): SignedV4 {
  const src = closed(s, PIPELINE_FIELDS_V4, "snapshot");
  const field = (k: string) => primitive(dataValue(src, k, `snapshot.${k}`), `snapshot.${k}`);
  const count = (v: unknown, path: string): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Error(`${path}: not a count`);
    return v;
  };
  if (field("version") !== SNAPSHOT_VERSION_4) throw new Error("snapshot.version: not the version this exporter signs");
  if (field("app") !== APP_ID) throw new Error("snapshot.app: not the app");
  if (field("purpose") !== PURPOSE_SNAPSHOT) throw new Error("snapshot.purpose: not the purpose");
  const str = (v: unknown, path: string): string => {
    if (typeof v !== "string") throw new Error(`${path}: not a string`);
    return v;
  };
  const strOrNull = (v: unknown, path: string): string | null => (v === null ? null : str(v, path));
  const valuesOf = (raw: unknown, keys: readonly string[], path: string) => {
    const o = closed(raw, keys, path);
    const v: Record<string, string | number | boolean | null> = {};
    for (const k of keys) {
      const x = dataValue(o, k, `${path}.${k}`);
      v[k] = typeof x === "boolean" ? x : primitive(x, `${path}.${k}`);
    }
    return v;
  };
  const isArea = (v: unknown): v is Area => (AREAS as readonly unknown[]).includes(v);
  const isMove = (v: unknown): v is Move => (MOVES as readonly unknown[]).includes(v);
  const isTheme = (v: unknown): v is Theme => (THEMES as readonly unknown[]).includes(v);
  const items: Item[] = threadItems(dataValue(src, "items", "snapshot.items"), "snapshot.items").map((raw, i) => {
    const path = `snapshot.items[${i}]`;
    const v = valuesOf(raw, ITEM_FIELDS, path);
    if (!isArea(v.area)) throw new Error(`${path}.area: not a fixed word`);
    if (!isMove(v.move)) throw new Error(`${path}.move: not a fixed word`);
    if (typeof v.fresh !== "boolean") throw new Error(`${path}.fresh: not true or false`);
    return Object.freeze({
      id: str(v.id, `${path}.id`),
      area: v.area,
      title: str(v.title, `${path}.title`),
      status: str(v.status, `${path}.status`),
      waits: strOrNull(v.waits, `${path}.waits`),
      done: str(v.done, `${path}.done`),
      move: v.move,
      asked: strOrNull(v.asked, `${path}.asked`),
      since: str(v.since, `${path}.since`),
      last_moved: str(v.last_moved, `${path}.last_moved`),
      fresh: v.fresh,
    });
  });
  const themes: ThemeCount[] = threadItems(dataValue(src, "themes", "snapshot.themes"), "snapshot.themes").map((raw, i) => {
    const path = `snapshot.themes[${i}]`;
    const v = valuesOf(raw, THEME_FIELDS, path);
    if (!isTheme(v.theme)) throw new Error(`${path}.theme: not a fixed word`);
    return Object.freeze({ theme: v.theme, count: count(v.count, `${path}.count`), paused: count(v.paused, `${path}.paused`) });
  });
  const rawRevision = dataValue(src, "revision", "snapshot.revision");
  let revision: Revision | null = null;
  if (rawRevision !== null) {
    const r = valuesOf(rawRevision, REVISION_FIELDS, "snapshot.revision");
    const rev = { seq: r.seq, commit: r.commit, policy: r.policy };
    if (!isRevision(rev)) throw new Error("snapshot.revision: not a revision");
    revision = Object.freeze({ seq: rev.seq, commit: rev.commit, policy: rev.policy });
  }
  Object.freeze(items);
  Object.freeze(themes);
  return Object.freeze({
    version: SNAPSHOT_VERSION_4,
    app: APP_ID,
    purpose: PURPOSE_SNAPSHOT,
    key_id: keyIdHex,
    made_at: str(field("made_at"), "snapshot.made_at"),
    revision,
    items,
    themes,
    excluded_rows: count(field("excluded_rows"), "snapshot.excluded_rows"),
    skipped_rows: count(field("skipped_rows"), "snapshot.skipped_rows"),
    unwritten_rows: count(field("unwritten_rows"), "snapshot.unwritten_rows"),
  });
}
const PIPELINE_FIELDS_V4: readonly string[] = SIGNED_FIELDS_V4.filter((k) => k !== "key_id");

// The run-time gate for version 4, on every signing: the closed schema (exactly the signed fields, an
// item's, a theme count's, a revision's), every string in the one normal form, each item's shape as the
// app reads it (itemProblem: fixed words, times, lengths), the themes exactly THEMES in order with
// count >= paused >= 0, the ids each once, the items in the app's order, and the privacy gates again on
// each item's plain text itself (title, status, waits, done), whatever made the string: the private
// marker, isPlainExcluded (the private terms, the owner's own exclude_stems, money amounts, account
// shapes, long numbers; not the generic stems) and namesConfigured (owner_names and names). Throws,
// naming the path only, never the value.
export function checkSignedV4(value: unknown, policy: Policy): void {
  const s = closed(value, SIGNED_FIELDS_V4, "snapshot");
  everyStringNormal(s, "snapshot");
  if (s.version !== SNAPSHOT_VERSION_4) throw new Error("snapshot.version: not the version this exporter signs");
  if (s.app !== APP_ID) throw new Error("snapshot.app: not the app");
  if (s.purpose !== PURPOSE_SNAPSHOT) throw new Error("snapshot.purpose: not the purpose");
  if (typeof s.key_id !== "string" || !/^[0-9a-f]{16}$/.test(s.key_id)) throw new Error("snapshot.key_id: not a key id");
  if (!isIsoTime(s.made_at)) throw new Error("snapshot.made_at: not a time");
  if (s.revision !== null) {
    closed(s.revision, REVISION_FIELDS, "snapshot.revision");
    if (!isRevision(s.revision)) throw new Error("snapshot.revision: not a revision");
  }
  for (const k of ["excluded_rows", "skipped_rows", "unwritten_rows"] as const)
    if (typeof s[k] !== "number" || !Number.isSafeInteger(s[k]) || (s[k] as number) < 0) throw new Error(`snapshot.${k}: not a count`);
  const items = threadItems(s.items, "snapshot.items");
  const seen = new Set<string>();
  // Whether one item may come before another in the app's order: its Move's rank first, then
  // last_moved newest first (itemProblem has checked both fields of each by then).
  const rank = (o: Record<string, unknown>) => MOVES.findIndex((m) => m === o.move);
  const inOrder = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    rank(a) < rank(b) || (rank(a) === rank(b) && Date.parse(String(a.last_moved)) >= Date.parse(String(b.last_moved)));
  items.forEach((raw, i) => {
    const path = `snapshot.items[${i}]`;
    const t = closed(raw, ITEM_FIELDS, path);
    const problem = itemProblem(t);
    if (problem) throw new Error(problem.includes(":") ? `${path}.${problem}` : `${path}: ${problem}`);
    const texts = [t.title, t.status, t.waits, t.done] as (string | null)[];
    checkPlainTexts(texts, policy, path);
    const id = (t.id as string).toUpperCase();
    if (seen.has(id)) throw new Error(`${path}.id: a record code given twice`);
    seen.add(id);
    if (i > 0 && !inOrder(closed(items[i - 1], ITEM_FIELDS, `snapshot.items[${i - 1}]`), t)) throw new Error(`${path}: not in the app's order`);
  });
  const themes = threadItems(s.themes, "snapshot.themes");
  themes.forEach((raw, i) => closed(raw, THEME_FIELDS, `snapshot.themes[${i}]`));
  const tp = themesProblem(themes);
  if (tp) throw new Error(`snapshot.themes${tp.startsWith("[") ? "" : ": "}${tp}`);
}

// The privacy gates on plain texts: an item's, and a put-off title.
function checkPlainTexts(texts: (string | null)[], policy: Policy, path: string): void {
  if (texts.some((x) => x !== null && PRIVATE_TAG.test(x))) throw new Error(`${path}: the private marker`);
  if (isPlainExcluded(policy, ...texts)) throw new Error(`${path}: a number, an amount, an account shape, an added stem or a private term`);
  if (namesConfigured(policy, ...texts.filter((x): x is string => x !== null))) throw new Error(`${path}: a configured name`);
}

// --- either version, at signing ---------------------------------------------------------------

// The plain copy and the run-time gate of the snapshot's own version: version 4 (what main builds), or
// version 3 (the earlier pipeline, still signed for its tests until it goes). Any other version is
// refused by the version 3 path's own check.
export function plainSignedCopy(s: unknown, keyIdHex: string): Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7 {
  const version = isPlainObject(s) ? Object.getOwnPropertyDescriptor(s, "version")?.value : undefined;
  if (version === SNAPSHOT_VERSION_8) return plainSignedCopyV8(s, keyIdHex);
  if (version === SNAPSHOT_VERSION_7) return plainSignedCopyV7(s, keyIdHex);
  if (version === SNAPSHOT_VERSION_6) return plainSignedCopyV6(s, keyIdHex);
  if (version === SNAPSHOT_VERSION_5) return plainSignedCopyV5(s, keyIdHex);
  return version === SNAPSHOT_VERSION_4 ? plainSignedCopyV4(s, keyIdHex) : plainSignedCopyV3(s, keyIdHex);
}
export function checkSigned(value: unknown, policy: Policy): void {
  checkSignedAs(value, policy);
}
// Module-private: only gateBuiltForSigning and signGated pass kinds (see BUILT_NOTICES).
function checkSignedAs(value: unknown, policy: Policy, notices?: RecordedNotices): void {
  const version = isPlainObject(value) ? Object.getOwnPropertyDescriptor(value, "version")?.value : undefined;
  if (version === SNAPSHOT_VERSION_8) return checkV8(value, policy, notices);
  if (version === SNAPSHOT_VERSION_7) return checkV7(value, policy, notices);
  if (version === SNAPSHOT_VERSION_6) return checkV6(value, policy, notices);
  if (version === SNAPSHOT_VERSION_5) return checkV5(value, policy, notices);
  return version === SNAPSHOT_VERSION_4 ? checkSignedV4(value, policy) : checkSignedV3(value, policy);
}

// Version 5's and 6's fields apart from version 4's: the version 4 part, read as version 4 (its own copy and
// gate run on it unchanged), and the waiting rows, live, and version 6's answers, devices and pending.
const LIVE_FIELDS: readonly string[] = ["waiting", "waiting_more", "live", "answers", "devices", "pending", "talk"];
function v4Part(src: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(src)) if (!LIVE_FIELDS.includes(k)) o[k] = dataValue(src, k, `snapshot.${k}`);
  o.version = SNAPSHOT_VERSION_4;
  return o;
}

// The live part of a version 5 or 6 copy: live, waiting_more and each waiting row's four strings (or null
// item), and in version 6 its offer (null, or its card, rev and each choice's label and strong flag), each read
// once from a plain data field.
function liveCopy(src: Record<string, unknown>, version: typeof SNAPSHOT_VERSION_5 | typeof SNAPSHOT_VERSION_6) {
  const live = dataValue(src, "live", "snapshot.live");
  if (typeof live !== "number" || !Number.isSafeInteger(live) || live < 0) throw new Error("snapshot.live: not a count");
  const more = dataValue(src, "waiting_more", "snapshot.waiting_more");
  if (typeof more !== "number" || !Number.isSafeInteger(more) || more < 0) throw new Error("snapshot.waiting_more: not a count");
  const strOf = (o: object, k: string, path: string) => {
    const x = primitive(dataValue(o, k, `${path}.${k}`), `${path}.${k}`);
    if (typeof x !== "string") throw new Error(`${path}.${k}: not a string`);
    return x;
  };
  const waiting = threadItems(dataValue(src, "waiting", "snapshot.waiting"), "snapshot.waiting").map((raw, i) => {
    const path = `snapshot.waiting[${i}]`;
    const o = closed(raw, version === SNAPSHOT_VERSION_6 ? WAITING_FIELDS_V6 : WAITING_FIELDS, path);
    const item = primitive(dataValue(o, "item", `${path}.item`), `${path}.item`);
    if (item !== null && typeof item !== "string") throw new Error(`${path}.item: not null or a string`);
    const row = { text: strOf(o, "text", path), link: strOf(o, "link", path), posted: strOf(o, "posted", path), item };
    if (version !== SNAPSHOT_VERSION_6) return Object.freeze(row);
    const rawOffer = dataValue(o, "offer", `${path}.offer`);
    if (rawOffer === null) return Object.freeze({ ...row, offer: null });
    const op = `${path}.offer`;
    const offer = closed(rawOffer, OFFER_FIELDS, op);
    const choices = threadItems(dataValue(offer, "choices", `${op}.choices`), `${op}.choices`).map((c, j) => {
      const cp = `${op}.choices[${j}]`;
      const co = closed(c, CHOICE_FIELDS, cp);
      const strong = dataValue(co, "strong", `${cp}.strong`);
      if (typeof strong !== "boolean") throw new Error(`${cp}.strong: not true or false`);
      return Object.freeze({ label: strOf(co, "label", cp), strong });
    });
    return Object.freeze({ ...row, offer: Object.freeze({ card: strOf(offer, "card", op), rev: strOf(offer, "rev", op), choices: Object.freeze(choices) as Choice[] }) });
  });
  Object.freeze(waiting);
  return { live, more, waiting };
}

// The copy signing uses for version 5: version 4's copy of the rest (plainSignedCopyV4), then the live part
// (liveCopy).
export function plainSignedCopyV5(s: unknown, keyIdHex: string): SignedV5 {
  const src = closed(s, SIGNED_FIELDS_V5.filter((k) => k !== "key_id"), "snapshot");
  if (dataValue(src, "version", "snapshot.version") !== SNAPSHOT_VERSION_5) throw new Error("snapshot.version: not the version this exporter signs");
  const base = plainSignedCopyV4(v4Part(src), keyIdHex);
  const { live, more, waiting } = liveCopy(src, SNAPSHOT_VERSION_5);
  const out: SignedV5 = { ...base, version: SNAPSHOT_VERSION_5, waiting: waiting as Waiting[], waiting_more: more, live };
  return Object.freeze(out);
}

// The copy signing uses for version 6: version 5's (with each row's offer), then each settled answer's nonce,
// state and why, each device's id and label, and the pending enrollment (null, or its id and code), each read
// once from a plain data field.
export function plainSignedCopyV6(s: unknown, keyIdHex: string): SignedV6 {
  const src = closed(s, SIGNED_FIELDS_V6.filter((k) => k !== "key_id"), "snapshot");
  if (dataValue(src, "version", "snapshot.version") !== SNAPSHOT_VERSION_6) throw new Error("snapshot.version: not the version this exporter signs");
  const base = plainSignedCopyV4(v4Part(src), keyIdHex);
  const { live, more, waiting } = liveCopy(src, SNAPSHOT_VERSION_6);
  const str = (o: object, k: string, path: string, nullable = false) => {
    const x = primitive(dataValue(o, k, `${path}.${k}`), `${path}.${k}`);
    if (typeof x !== "string" && !(nullable && x === null)) throw new Error(`${path}.${k}: not a string`);
    return x as string;
  };
  const answers = threadItems(dataValue(src, "answers", "snapshot.answers"), "snapshot.answers").map((raw, i) => {
    const path = `snapshot.answers[${i}]`;
    const o = closed(raw, ANSWER_RESULT_FIELDS, path);
    return Object.freeze({ nonce: str(o, "nonce", path), state: str(o, "state", path) as AnswerResult["state"], why: str(o, "why", path, true) as string | null });
  });
  const devices = threadItems(dataValue(src, "devices", "snapshot.devices"), "snapshot.devices").map((raw, i) => {
    const path = `snapshot.devices[${i}]`;
    const o = closed(raw, DEVICE_FIELDS, path);
    return Object.freeze({ id: str(o, "id", path), label: str(o, "label", path) });
  });
  Object.freeze(answers);
  Object.freeze(devices);
  const rawPending = dataValue(src, "pending", "snapshot.pending");
  const pending = rawPending === null ? null : (() => {
    const o = closed(rawPending, PENDING_FIELDS, "snapshot.pending");
    return Object.freeze({ id: str(o, "id", "snapshot.pending"), code: str(o, "code", "snapshot.pending") });
  })();
  const out: SignedV6 = { ...base, version: SNAPSHOT_VERSION_6, waiting: waiting as WaitingV6[], waiting_more: more, live, answers, devices, pending };
  return Object.freeze(out);
}

// Version 7's version 6 part: every field but talk, read once, as version 6 (its own copy and gate run on it
// unchanged).
function v6Part(src: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(src)) if (k !== "talk") o[k] = dataValue(src, k, `snapshot.${k}`);
  o.version = SNAPSHOT_VERSION_6;
  return o;
}

// The copy signing uses for version 7: version 6's (plainSignedCopyV6 on the rest), then the talk's inbox and
// each entry's id, at, iv, ct and per-device sealed key, each read once from a plain data field.
export function plainSignedCopyV7(s: unknown, keyIdHex: string): SignedV7 {
  const src = closed(s, SIGNED_FIELDS_V7.filter((k) => k !== "key_id"), "snapshot");
  if (dataValue(src, "version", "snapshot.version") !== SNAPSHOT_VERSION_7) throw new Error("snapshot.version: not the version this exporter signs");
  const base = plainSignedCopyV6(v6Part(src), keyIdHex);
  const str = (o: object, k: string, path: string) => {
    const x = primitive(dataValue(o, k, `${path}.${k}`), `${path}.${k}`);
    if (typeof x !== "string") throw new Error(`${path}.${k}: not a string`);
    return x;
  };
  const t = closed(dataValue(src, "talk", "snapshot.talk"), TALK_FIELDS, "snapshot.talk");
  const thread = threadItems(dataValue(t, "thread", "snapshot.talk.thread"), "snapshot.talk.thread").map((raw, i) => {
    const path = `snapshot.talk.thread[${i}]`;
    const e = closed(raw, SEALED_FIELDS, path);
    const rawKeys = dataValue(e, "keys", `${path}.keys`);
    if (!isPlainObject(rawKeys)) throw new Error(`${path}.keys: not a plain object`);
    const ko = closed(rawKeys, Object.getOwnPropertyNames(rawKeys), `${path}.keys`);
    const keys: SealedEntry["keys"] = {};
    for (const d of Object.getOwnPropertyNames(ko)) {
      const wp = `${path}.keys.${d}`;
      const w = closed(dataValue(ko, d, wp), WRAP_FIELDS, wp);
      keys[d] = Object.freeze({ iv: str(w, "iv", wp), wrapped: str(w, "wrapped", wp) });
    }
    return Object.freeze({ id: str(e, "id", path), at: str(e, "at", path), iv: str(e, "iv", path), ct: str(e, "ct", path), keys: Object.freeze(keys) });
  });
  const talk: Talk = Object.freeze({ inbox: str(t, "inbox", "snapshot.talk"), thread: Object.freeze(thread) as SealedEntry[] });
  const out: SignedV7 = { ...base, version: SNAPSHOT_VERSION_7, talk };
  return Object.freeze(out);
}

// The live part of the gate for version 5 and 6: the waiting rows' closed shape (waitingProblem: fields, a
// line, a link to one message in his DM, a time, an item of this snapshot's or null, no message twice, newest
// first; in version 6 each offer's shape too, offerProblem), waiting_more and live counts, and the privacy
// rules again on each row's text itself (liveTextProblem).
function checkLive(s: Record<string, unknown>, policy: Policy, version: typeof SNAPSHOT_VERSION_5 | typeof SNAPSHOT_VERSION_6, notices?: RecordedNotices): void {
  everyStringNormal(s.waiting, "snapshot.waiting");
  if (typeof s.live !== "number" || !Number.isSafeInteger(s.live) || s.live < 0) throw new Error("snapshot.live: not a count");
  if (typeof s.waiting_more !== "number" || !Number.isSafeInteger(s.waiting_more) || s.waiting_more < 0) throw new Error("snapshot.waiting_more: not a count");
  if (s.waiting_more > 0 && !(Array.isArray(s.waiting) && s.waiting.length === WAITING_MAX)) throw new Error("snapshot.waiting_more: a count past a list that isn't full");
  const ids = threadItems(s.items, "snapshot.items").map((t) => String((t as { id: unknown }).id));
  const wp = waitingProblem(s.waiting, ids, version);
  if (wp) throw new Error(`snapshot.waiting${wp.startsWith("[") ? "" : ": "}${wp}`);
  // Round 1 of review: the same rules as the exporter's (liveTextProblem: the unattended vocabulary rule,
  // every stem, the proper-noun gate, configured names, the private marker), whatever built the snapshot.
  threadItems(s.waiting, "snapshot.waiting").forEach((raw, i) => {
    const row = raw as { text: string; link: string };
    // Cain 0.27.6: constant lines carry nothing of his; a notice line passes only for the row recorded as that kind.
    // Review of 0.27.6: the four are reserved, so any other row holding one is refused, whatever the policy allows.
    if (row.text === WAITING_GENERIC) return;
    if (FIXED_LINES.has(row.text)) {
      if (notices && recordedLine(notices.get(row.link)) === row.text) return;
      throw new Error(`snapshot.waiting[${i}]: ${RESERVED} without the link's record of that notice`);
    }
    const p = liveTextProblem(row.text, policy);
    if (p) throw new Error(`snapshot.waiting[${i}]: ${p}`);
  });
}

// The run-time gate for version 5: version 4's gate on the rest (checkSignedV4), then the live part
// (checkLive). Throws, naming the path and the rule, never the value.
export function checkSignedV5(value: unknown, policy: Policy): void {
  checkV5(value, policy);
}
function checkV5(value: unknown, policy: Policy, notices?: RecordedNotices): void {
  const s = closed(value, SIGNED_FIELDS_V5, "snapshot");
  if (s.version !== SNAPSHOT_VERSION_5) throw new Error("snapshot.version: not the version this exporter signs");
  checkSignedV4(v4Part(s), policy);
  checkLive(s, policy, SNAPSHOT_VERSION_5, notices);
}

// The run-time gate for version 6: version 5's (each offer's shape included), then what the build promised,
// whatever built the snapshot: an offer only on a row sent whole (never the generic line or a text cut
// short), every choice label through labelProblem (one line in the normal form, never Stop or Turn
// back on, the privacy rules); the settled answers and devices in their closed shapes (answersProblem,
// devicesProblem), every string in the normal form, each why (but WHY_HELD) and each device label through the
// privacy rules; the pending enrollment null or exactly a device id and six digits (pendingProblem), never run
// through the word rules (its code is digits by design, and neither field is anything he wrote). Throws, naming
// the path and the rule, never the value.
export function checkSignedV6(value: unknown, policy: Policy): void {
  checkV6(value, policy);
}
function checkV6(value: unknown, policy: Policy, notices?: RecordedNotices): void {
  const s = closed(value, SIGNED_FIELDS_V6, "snapshot");
  if (s.version !== SNAPSHOT_VERSION_6) throw new Error("snapshot.version: not the version this exporter signs");
  checkSignedV4(v4Part(s), policy);
  checkLive(s, policy, SNAPSHOT_VERSION_6, notices);
  threadItems(s.waiting, "snapshot.waiting").forEach((raw, i) => {
    const path = `snapshot.waiting[${i}]`;
    const row = closed(raw, WAITING_FIELDS_V6, path);
    if (row.offer === null) return;
    const offer = closed(row.offer, OFFER_FIELDS, `${path}.offer`);
    const text = row.text as string;
    if (text === WAITING_GENERIC || [...HELD_LINES.values()].includes(text)) throw new Error(`${path}.offer: an offer on a held row`);
    if (liveExcerptCut(text)) throw new Error(`${path}.offer: an offer on a row cut short`);
    threadItems(offer.choices, `${path}.offer.choices`).forEach((c, j) => {
      const cp = `${path}.offer.choices[${j}]`;
      const p = labelProblem(String(closed(c, CHOICE_FIELDS, cp).label), policy);
      if (p) throw new Error(`${cp}: ${p}`);
    });
  });
  everyStringNormal(s.answers, "snapshot.answers");
  const ap = answersProblem(s.answers);
  if (ap) throw new Error(`snapshot.answers${ap.startsWith("[") ? "" : ": "}${ap}`);
  threadItems(s.answers, "snapshot.answers").forEach((raw, i) => {
    const why = closed(raw, ANSWER_RESULT_FIELDS, `snapshot.answers[${i}]`).why;
    if (why === null || why === WHY_HELD) return;
    const p = liveTextProblem(String(why), policy, (n) => ordinaryGate(n, policy));
    if (p) throw new Error(`snapshot.answers[${i}].why: ${p}`);
  });
  everyStringNormal(s.devices, "snapshot.devices");
  const dp = devicesProblem(s.devices);
  if (dp) throw new Error(`snapshot.devices${dp.startsWith("[") ? "" : ": "}${dp}`);
  threadItems(s.devices, "snapshot.devices").forEach((raw, i) => {
    const label = String(closed(raw, DEVICE_FIELDS, `snapshot.devices[${i}]`).label);
    const p = isFixedDeviceLabel(label) ? null : liveTextProblem(label, policy, (n) => ordinaryGate(n, policy));
    if (p) throw new Error(`snapshot.devices[${i}].label: ${p}`);
  });
  const pp = pendingProblem(s.pending);
  if (pp) throw new Error(`snapshot.pending: ${pp}`);
}

// The run-time gate for version 7: version 6's on the rest (checkV6), then the talk's closed shape
// (talkProblem: an inbox key, at most THREAD_MAX entries, oldest first, no id twice, each exactly sealed, at most
// KEYS_MAX device keys) and its size (TALK_MAX_BYTES). The sealed bytes run through no word rule: nothing in
// them is readable without the Pi's or his devices' private keys. Throws, naming the path and the rule.
export function checkSignedV7(value: unknown, policy: Policy): void {
  checkV7(value, policy);
}
function checkV7(value: unknown, policy: Policy, notices?: RecordedNotices): void {
  const s = closed(value, SIGNED_FIELDS_V7, "snapshot");
  if (s.version !== SNAPSHOT_VERSION_7) throw new Error("snapshot.version: not the version this exporter signs");
  checkV6(v6Part(s), policy, notices);
  const tp = talkProblem(s.talk);
  if (tp) throw new Error(`snapshot.${tp.startsWith("talk") ? tp : `talk: ${tp}`}`);
  if (new TextEncoder().encode(JSON.stringify(s.talk)).byteLength > TALK_MAX_BYTES) throw new Error(`snapshot.talk: over ${TALK_MAX_BYTES} bytes`);
}

// Version 8: version 7's copy and gate, then `overdue` and `later`, every put-off title through the gates again.
function v7Part(src: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(src)) if (k !== "overdue" && k !== "later") o[k] = dataValue(src, k, `snapshot.${k}`);
  o.version = SNAPSHOT_VERSION_7;
  return o;
}
// A plain copy of a record with a list of records in it, or null as it is: every value a primitive read once.
function listedCopy(v: unknown, fields: readonly string[], rowFields: readonly string[], path: string): unknown {
  if (v === null) return null;
  const copy = (o: unknown, keys: readonly string[], p: string, list?: unknown) => {
    const c = closed(o, keys, p);
    return Object.freeze(Object.fromEntries(keys.map((k) => [k, k === "list" ? Object.freeze(list) : primitive(dataValue(c, k, `${p}.${k}`), `${p}.${k}`)])));
  };
  const rows = threadItems(dataValue(closed(v, fields, path), "list", `${path}.list`), `${path}.list`);
  return copy(v, fields, path, rows.map((r, i) => copy(r, rowFields, `${path}.list[${i}]`)));
}
export function plainSignedCopyV8(s: unknown, keyIdHex: string): SignedV7 {
  const src = closed(s, SIGNED_FIELDS_V8.filter((k) => k !== "key_id"), "snapshot");
  if (dataValue(src, "version", "snapshot.version") !== SNAPSHOT_VERSION_8) throw new Error("snapshot.version: not the version this exporter signs");
  return Object.freeze({
    ...plainSignedCopyV7(v7Part(src), keyIdHex),
    version: SNAPSHOT_VERSION_8,
    overdue: listedCopy(dataValue(src, "overdue", "snapshot.overdue"), OVERDUE_FIELDS, LATE_FIELDS, "snapshot.overdue") as Overdue | null,
    later: listedCopy(dataValue(src, "later", "snapshot.later"), LATER_FIELDS, LATER_ROW_FIELDS, "snapshot.later") as Later | null,
  });
}
function checkV8(value: unknown, policy: Policy, notices?: RecordedNotices): void {
  const s = closed(value, SIGNED_FIELDS_V8, "snapshot");
  if (s.version !== SNAPSHOT_VERSION_8) throw new Error("snapshot.version: not the version this exporter signs");
  checkV7(v7Part(s), policy, notices);
  const op = overdueProblem(s.overdue, (s.items as Item[]).map((i) => i.id));
  if (op) throw new Error(`snapshot.overdue: ${op}`);
  checkLater(s.later, policy);
}
// The put-off list's part of it, which laterOf asks of each row too.
function checkLater(v: unknown, policy: Policy): void {
  const lp = laterProblem(v);
  if (lp) throw new Error(`snapshot.later: ${lp}`);
  everyStringNormal(v, "snapshot.later");
  ((v as Later | null)?.list ?? []).forEach((r, i) => checkPlainTexts([r.title], policy, `snapshot.later.list[${i}]`));
}

// --- keys and signatures ------------------------------------------------------------------

// The raw 32-byte public key from a PEM (SPKI) file or a base64 line.
export function rawPublicKey(text: string): Uint8Array {
  const t = text.trim();
  if (t.includes("BEGIN")) {
    const jwk = createPublicKey(t).export({ format: "jwk" }) as { x?: string; crv?: string };
    if (jwk.crv !== "Ed25519" || !jwk.x) throw new Error("not an Ed25519 public key");
    return new Uint8Array(Buffer.from(jwk.x, "base64url"));
  }
  const raw = new Uint8Array(Buffer.from(t, "base64"));
  if (raw.length !== 32) throw new Error("a raw Ed25519 public key is 32 bytes of base64");
  return raw;
}

export function keyId(raw: Uint8Array): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

// The signed object: the pipeline's fields with the key id, in the signed fields' order.
export function withKeyId(s: ExportSigned, keyIdHex: string): Signed;
export function withKeyId(s: ExportSignedV4, keyIdHex: string): SignedV4;
export function withKeyId(s: ExportSignedV5, keyIdHex: string): SignedV5;
export function withKeyId(s: ExportSignedV6, keyIdHex: string): SignedV6;
export function withKeyId(s: ExportSignedV7, keyIdHex: string): SignedV7;
export function withKeyId(s: ExportSigned | ExportSignedV4 | ExportSignedV5 | ExportSignedV6 | ExportSignedV7, keyIdHex: string): Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7;
export function withKeyId(s: ExportSigned | ExportSignedV4 | ExportSignedV5 | ExportSignedV6 | ExportSignedV7, keyIdHex: string): Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7 {
  if (s.version === SNAPSHOT_VERSION_7 || s.version === SNAPSHOT_VERSION_8) {
    const v = s;
    return {
      ...(v.version === SNAPSHOT_VERSION_8 ? { overdue: v.overdue, later: v.later } : {}),
      version: v.version,
      app: v.app,
      purpose: v.purpose,
      key_id: keyIdHex,
      made_at: v.made_at,
      revision: v.revision,
      items: v.items,
      themes: v.themes,
      excluded_rows: v.excluded_rows,
      skipped_rows: v.skipped_rows,
      unwritten_rows: v.unwritten_rows,
      waiting: v.waiting,
      waiting_more: v.waiting_more,
      live: v.live,
      answers: v.answers,
      devices: v.devices,
      pending: v.pending,
      talk: v.talk,
    };
  }
  if (s.version === SNAPSHOT_VERSION_6) {
    const v = s;
    return {
      version: v.version,
      app: v.app,
      purpose: v.purpose,
      key_id: keyIdHex,
      made_at: v.made_at,
      revision: v.revision,
      items: v.items,
      themes: v.themes,
      excluded_rows: v.excluded_rows,
      skipped_rows: v.skipped_rows,
      unwritten_rows: v.unwritten_rows,
      waiting: v.waiting,
      waiting_more: v.waiting_more,
      live: v.live,
      answers: v.answers,
      devices: v.devices,
      pending: v.pending,
    };
  }
  if (s.version === SNAPSHOT_VERSION_5) {
    const v = s;
    return {
      version: v.version,
      app: v.app,
      purpose: v.purpose,
      key_id: keyIdHex,
      made_at: v.made_at,
      revision: v.revision,
      items: v.items,
      themes: v.themes,
      excluded_rows: v.excluded_rows,
      skipped_rows: v.skipped_rows,
      unwritten_rows: v.unwritten_rows,
      waiting: v.waiting,
      waiting_more: v.waiting_more,
      live: v.live,
    };
  }
  if (s.version === SNAPSHOT_VERSION_4) {
    const v = s as ExportSignedV4;
    return {
      version: v.version,
      app: v.app,
      purpose: v.purpose,
      key_id: keyIdHex,
      made_at: v.made_at,
      revision: v.revision,
      items: v.items,
      themes: v.themes,
      excluded_rows: v.excluded_rows,
      skipped_rows: v.skipped_rows,
      unwritten_rows: v.unwritten_rows,
    };
  }
  const v = s as ExportSigned;
  return {
    version: v.version,
    app: v.app,
    purpose: v.purpose,
    key_id: keyIdHex,
    made_at: v.made_at,
    revision: v.revision,
    threads: v.threads,
    excluded_rows: v.excluded_rows,
    skipped_rows: v.skipped_rows,
  };
}

// The snapshot's identity (the same as shared/snapshot.ts snapshotId): the SHA-256 of its signed
// bytes, in hex. It is also the approval digest: the dry run prints it, and --put signs only bytes
// with this digest (--approve).
export function snapshotIdOf(s: Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7): string {
  return createHash("sha256").update(signedBytesOf(s)).digest("hex");
}

export function privateKey(pem: string): KeyObject {
  const k = createPrivateKey(pem);
  if (k.asymmetricKeyType !== "ed25519") throw new Error("not an Ed25519 private key");
  return k;
}

export function keyIdOfPrivate(key: KeyObject): string {
  return keyId(rawPublicKey(createPublicKey(key).export({ format: "pem", type: "spki" }).toString()));
}

// The object signing would sign, checked without signing: the plain copy (plainSignedCopy) with the key
// id, through the run-time gate (checkSigned). The dry run calls it to report the gate's verdict and
// to compute the approval digest; --put calls it, compares the digest, and signs this same object.
export function gateForSigning(s: unknown, keyIdHex: string, policy: Policy): Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7 {
  const copy = plainSignedCopy(s, keyIdHex);
  checkSigned(copy, policy);
  return copy;
}

// Cain 0.27.6: notice provenance never crosses the public API. Fix round 2: it is made only inside the signing path, by
// buildSnapshotForSigning from the link's records at their fixed path, which records the kinds of the rows it gave a
// fixed line in BUILT_NOTICES, keyed by the very snapshot object it returned; gateBuiltForSigning (index.ts main) reads
// them only from there, checks the frozen copy with them, and records them in GATED_NOTICES against that copy, which
// signGated alone reads. No exported function takes kinds: buildSnapshot, waitingRows, gateForSigning, signSnapshot,
// checkSigned, checkSignedV5 and checkSignedV6 refuse every fixed line.
const BUILT_NOTICES = new WeakMap<object, RecordedNotices>();
const GATED_NOTICES = new WeakMap<object, RecordedNotices>();
export function gateBuiltForSigning(s: unknown, keyIdHex: string, policy: Policy): Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7 {
  const notices = typeof s === "object" && s !== null ? BUILT_NOTICES.get(s) : undefined;
  const copy = plainSignedCopy(s, keyIdHex);
  checkSignedAs(copy, policy, notices);
  if (notices) GATED_NOTICES.set(copy, notices);
  return copy;
}

// Signs an object gateForSigning returned: the gate runs again on it (it is frozen, so it is the same
// object checked), and its key id must be this key's. The signature covers exactly its signed bytes.
export function signGated(gated: Signed | SignedV4 | SignedV5 | SignedV6 | SignedV7, key: KeyObject, policy: Policy): Snapshot | SnapshotV4 | SnapshotV5 | SnapshotV6 | SnapshotV7 {
  if (!Object.isFrozen(gated)) throw new Error("snapshot: not an object the gate returned");
  if (gated.key_id !== keyIdOfPrivate(key)) throw new Error("snapshot.key_id: not this key's id");
  checkSignedAs(gated, policy, GATED_NOTICES.get(gated));
  const sig = sign(null, signedBytesOf(gated), key);
  // The caller gets its own plain (unfrozen) copy of exactly what was signed.
  return structuredClone({ ...gated, sig: toBase64(new Uint8Array(sig)) });
}

// Signs only what passes the run-time gate, and only a plain copy built from validated values, never
// the caller's object: the input's shape is checked before the key id is added, the array's index
// descriptors before any value is read, and the copy is what checkSigned walks and what is signed.
export function signSnapshot(s: ExportSigned | ExportSignedV4 | ExportSignedV5 | ExportSignedV6 | ExportSignedV7, key: KeyObject, policy: Policy): Snapshot | SnapshotV4 | SnapshotV5 | SnapshotV6 | SnapshotV7 {
  return signGated(gateForSigning(s, keyIdOfPrivate(key), policy), key, policy);
}

// A new key pair: the private key (PEM), the public key (PEM), the raw public key in base64, and its
// key-list entry (`<key id>:<raw base64>`, what SNAPSHOT_PUBLIC_KEYS and SURFACE_PUBLIC_KEYS list).
export function makeKeyPair(): { privatePem: string; publicPem: string; publicRaw: string; publicEntry: string } {
  const { privateKey: priv, publicKey: pub } = generateKeyPairSync("ed25519");
  const publicPem = pub.export({ format: "pem", type: "spki" }).toString();
  const raw = rawPublicKey(publicPem);
  return {
    privatePem: priv.export({ format: "pem", type: "pkcs8" }).toString(),
    publicPem,
    publicRaw: toBase64(raw),
    publicEntry: `${keyId(raw)}:${toBase64(raw)}`,
  };
}

// --- the record's revision ----------------------------------------------------------------------

// The paths the exporter reads, each checked for changes not committed (untracked and ignored files
// included: an ignored holds file is still read), with the name a refusal gives it.
export const READ_PATHS: readonly (readonly [string, string])[] = [
  ["state/PENDING.md", "state/PENDING.md"],
  ["state/holds.json", "the holds file (state/holds.json)"],
  ["state/notes", "the notes folder (state/notes)"],
  ["state/surface.md", "the plain lines (state/surface.md)"],
  ["state", "state/"],
];

// The record checkout's revision, when git can say it for certain that it is a stable property of a
// commit everyone sees: the checkout is the top of its own git work tree (not a folder inside another
// repository, like the fixtures), it is not a shallow clone (its count would be short), HEAD is the tip
// of the branch's configured upstream (no upstream: no revision; a local commit or a checkout behind
// the upstream could be rewritten or counted again), and no path the exporter reads differs from that
// commit (READ_PATHS). Then {seq: the commit's count of ancestors, itself included, which only grows
// along a branch; commit: its hash; policy: the policy digest}. Else null, with the reason (--put then
// refuses).
// Ninth round: the commit is resolved once (rev-parse HEAD), and everything else is derived from that
// hash: its sequence (rev-list --count <commit>) and, in main, the files read (treeSource). Every input
// that shapes the signed output must be committed too, not state/ alone: the exporter's own code and
// word lists (surface/export and surface/shared, in the exporter's git work tree), and the config and
// private terms files given (each in a git work tree, with no change there not committed); a policy
// given in the environment (SURFACE_OWNER_NAMES, SURFACE_NAMES, SURFACE_EXCLUDE_STEMS) is committed
// nowhere, so it means no revision.
// Tenth round (follow-up 6): the revision carries the policy digest, the SHA-256 of the exporter's code
// trees (each folder's tree id at its HEAD), the config file's bytes and the terms file's bytes, the
// same bytes the policy was made from (configText and termsText: the file on disk and its committed
// blob must both equal them). Follow-up 2: every git call runs with replace objects off, fsmonitor and
// the untracked cache off and no GIT_ variable from the caller; a graft file or a replace ref, a
// skip-worktree or assume-unchanged flag, a filter or ident attribute, or a pathspec that matches
// nothing refuses; every path is resolved with realpath first.
export interface ExportInputs {
  config?: string;
  terms?: string;
  // The exact text the policy was made from (main reads each file once and passes it here).
  configText?: string;
  termsText?: string;
  // The added terms file (--added-terms), committed like the terms file; in the digest only when given.
  added?: string;
  addedText?: string;
  env?: Record<string, string | undefined>;
}
export const POLICY_ENV = ["SURFACE_OWNER_NAMES", "SURFACE_NAMES", "SURFACE_EXCLUDE_STEMS"] as const;
// The exporter's own folders, whose committed state shapes the output: the code, the word lists, the
// name lists, the canonical form.
export const EXPORTER_DIRS: readonly string[] = [import.meta.dir, join(import.meta.dir, "..", "shared")];
// What in them never shapes the output: the tests and their fixtures.
export const EXPORTER_SKIP: readonly string[] = ["**/*.test.ts", "fixtures/**"];

// The caller's git variables that could point a check at another repository, index or history.
export const GIT_REDIRECTS: readonly string[] = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_REPLACE_REF_BASE", "GIT_GRAFT_FILE", "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_SHALLOW_FILE", "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS",
  "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS",
];
// git's environment for every call here: those variables dropped, replace objects off, no prompt.
export function gitEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !GIT_REDIRECTS.includes(k.toUpperCase())) env[k] = v;
  env.GIT_NO_REPLACE_OBJECTS = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}
// Config pinned on every call: no fsmonitor hook (it could answer "nothing changed"), no untracked cache.
export const GIT_PINNED: readonly string[] = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];
export const gitArgs = (cwd: string, args: string[]) => [...GIT_PINNED, "-C", cwd, ...args];

const gitOut = (cwd: string, args: string[], timeout = 10_000) =>
  execFileSync("git", gitArgs(cwd, args), { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout, env: gitEnv() }).trim();
const gitRaw = (cwd: string, args: string[], timeout = 10_000) =>
  execFileSync("git", gitArgs(cwd, args), { stdio: ["ignore", "pipe", "ignore"], timeout, env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
// A path as a pathspec that git takes literally (no glob, no magic), relative to the work tree's top.
const literal = (p: string) => `:(literal)${p}`;

// Follow-up 2: what in a repository could make git's view of a path differ from its committed bytes:
// a graft file or a replace ref (a different history), a skip-worktree or assume-unchanged flag on a
// tracked path (status would skip it), or a filter or ident attribute (status compares filtered bytes).
// `paths` are paths relative to `top`, the work tree's top. Returns the problem, or null.
export function gitTrustProblem(top: string, paths: string[], name: string): string | null {
  try {
    const grafts = gitOut(top, ["rev-parse", "--git-path", "info/grafts"]);
    if (existsSync(resolvePath(top, grafts))) return `${name}'s repository has a graft file, so its history can't be trusted`;
    if (gitOut(top, ["replace", "-l"]) !== "") return `${name}'s repository has replace refs, so its history can't be trusted`;
    const listed = gitOut(top, ["ls-files", "-v", "-z", "--", ...paths.map(literal)]);
    for (const entry of listed.split("\0").filter(Boolean))
      if (entry[0] !== "H")
        return `${name} has a tracked file marked skip-worktree or assume-unchanged (or unmerged), so git's status can't be trusted`;
    const files = gitOut(top, ["ls-files", "-z", "--", ...paths.map(literal)]).split("\0").filter(Boolean);
    if (files.length) {
      const attrs = execFileSync("git", gitArgs(top, ["check-attr", "-z", "--stdin", "filter", "ident"]), {
        encoding: "utf8",
        input: files.join("\0") + "\0",
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 10_000,
        env: gitEnv(),
        maxBuffer: 64 * 1024 * 1024,
      }).split("\0");
      for (let i = 0; i + 2 < attrs.length; i += 3)
        if (attrs[i + 2] !== "unspecified")
          return `${name} has a file with a ${attrs[i + 1]} attribute, so its committed bytes and the bytes read may differ`;
    }
  } catch {
    return `git could not read the state of ${name}`;
  }
  return null;
}

// The path as it really is (links resolved), or null when it can't be resolved.
function real(path: string): string | null {
  try {
    return realpathSync(resolvePath(path));
  } catch {
    return null;
  }
}
// `at` relative to `top`, with forward slashes ("." for the top itself), or null when it isn't inside.
function relativeTo(top: string, at: string): string | null {
  if (at === top) return ".";
  const r = relative(top, at);
  if (!r || r.startsWith("..") || isAbsolute(r)) return null;
  return r.split("\\").join("/");
}

// Whether a file or folder has changes not committed in its git work tree (untracked and ignored files
// included). A path in no work tree, or git failing, is a problem too: its state can't be tied to a commit.
// Follow-up 2: the path is resolved with realpath, must be tracked (its pathspec matches), and passes
// gitTrustProblem.
export function uncommitted(path: string, name: string, exclude: readonly string[] = []): string | null {
  const at = real(path);
  if (!at) return `${name} can't be read`;
  let dir: string;
  try {
    dir = statSync(at).isDirectory() ? at : dirname(at);
  } catch {
    return `${name} can't be read`;
  }
  let top: string;
  try {
    if (gitOut(dir, ["rev-parse", "--is-inside-work-tree"]) !== "true") return `${name} is not in a git work tree, so its state can't be tied to a commit`;
    top = realpathSync(gitOut(dir, ["rev-parse", "--show-toplevel"]));
  } catch {
    return `${name} is not in a git work tree, so its state can't be tied to a commit`;
  }
  const rel = relativeTo(top, at);
  if (rel === null) return `${name} is not inside its git work tree`;
  try {
    gitOut(top, ["ls-files", "--error-unmatch", "--", literal(rel)]);
  } catch {
    return `${name} is not tracked by git, so its state can't be tied to a commit`;
  }
  const trust = gitTrustProblem(top, [rel], name);
  if (trust) return trust;
  try {
    const skip = exclude.map((g) => `:(exclude,glob)${rel === "." ? "" : rel + "/"}${g}`);
    if (gitOut(top, ["status", "--porcelain", "--untracked-files=all", "--ignored", "--", literal(rel), ...skip]) !== "")
      return `${name} has changes not committed`;
  } catch {
    return `git could not read the state of ${name}`;
  }
  return null;
}

// A file's committed blob at its repository's HEAD, or null.
function committedBytes(path: string): Buffer | null {
  try {
    const at = realpathSync(path);
    const top = realpathSync(gitOut(dirname(at), ["rev-parse", "--show-toplevel"]));
    const rel = relativeTo(top, at);
    if (!rel || rel === ".") return null;
    return gitRaw(top, ["cat-file", "blob", `HEAD:${rel}`]);
  } catch {
    return null;
  }
}

// A file given as an input (the config, the terms): committed and clean (uncommitted), and its bytes on
// disk, its committed blob and the text the policy was made from all the same. Returns the problem, or
// null.
function inputFileProblem(path: string, name: string, text: string | undefined): string | null {
  const p = uncommitted(path, name);
  if (p) return p;
  let disk: Buffer;
  try {
    disk = readFileSync(realpathSync(path));
  } catch {
    return `${name} can't be read`;
  }
  const blob = committedBytes(path);
  if (!blob || !blob.equals(disk)) return `${name}'s bytes on disk are not its committed bytes`;
  if (text !== undefined && !Buffer.from(text, "utf8").equals(disk)) return `${name} changed after it was read`;
  return null;
}

// The inputs besides state/: a reason there is no revision, or null.
export function inputsProblem(inputs: ExportInputs, dirs: readonly string[] = EXPORTER_DIRS): string | null {
  for (const d of dirs) {
    const p = uncommitted(d, `the exporter's code (${basename(dirname(d))}/${basename(d)})`, EXPORTER_SKIP);
    if (p) return p;
  }
  for (const k of POLICY_ENV)
    if ((inputs.env?.[k] ?? "").trim()) return `${k} in the environment shapes the snapshot and is committed nowhere`;
  if (inputs.config) {
    const p = inputFileProblem(inputs.config, "the config file", inputs.configText);
    if (p) return p;
  }
  if (inputs.terms) {
    const p = inputFileProblem(inputs.terms, "the private terms file", inputs.termsText);
    if (p) return p;
  }
  if (inputs.added) {
    const p = inputFileProblem(inputs.added, "the added terms file", inputs.addedText);
    if (p) return p;
  }
  return null;
}

const sha256hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

// The policy digest (follow-up 6): the SHA-256 of the JSON of the exporter's code trees (each folder's
// tree id at its repository's HEAD), the config's bytes (null without one) and the terms file's bytes,
// each as its own SHA-256. inputsProblem runs first, so each is committed and clean. Null when one can't
// be read.
export function policyDigest(inputs: ExportInputs, dirs: readonly string[] = EXPORTER_DIRS): string | null {
  const code: string[] = [];
  for (const d of dirs) {
    try {
      code.push(gitOut(realpathSync(d), ["rev-parse", "HEAD:./"]));
    } catch {
      return null;
    }
  }
  const bytes = (path: string | undefined, text: string | undefined): string | null | undefined => {
    if (text !== undefined) return sha256hex(Buffer.from(text, "utf8"));
    if (!path) return null;
    try {
      return sha256hex(readFileSync(path));
    } catch {
      return undefined;
    }
  };
  const config = bytes(inputs.config, inputs.configText);
  const terms = bytes(inputs.terms, inputs.termsText);
  if (config === undefined || terms === undefined) return null;
  if (!inputs.added) return sha256hex(JSON.stringify({ v: 1, code, config, terms }));
  const added = bytes(inputs.added, inputs.addedText);
  // Round 2, point 6: only a file that can't be read fails; an empty one is a digest like any other.
  if (added === undefined) return null;
  return sha256hex(JSON.stringify({ v: 1, code, config, terms, added }));
}

// Ninth round: the record's upstream is fetched before the revision is read, so a checkout behind its
// upstream (another machine pushed since) is seen as not at the tip. Returns null when fetched (or when
// the record has no upstream to fetch: then there is no revision anyway), else the reason.
export function fetchUpstream(record: string): string | null {
  const at = real(record);
  if (!at) return null;
  try {
    if (realpathSync(gitOut(at, ["rev-parse", "--show-toplevel"])) !== at) return null;
    gitOut(at, ["rev-parse", "--verify", "--quiet", "@{upstream}"]);
  } catch {
    return null;
  }
  try {
    execFileSync("git", gitArgs(at, ["fetch", "--quiet", "--no-tags"]), { stdio: ["ignore", "ignore", "ignore"], timeout: 60_000, env: gitEnv() });
  } catch {
    return "the record's upstream could not be fetched, so whether this checkout is at its tip is unknown";
  }
  return null;
}

// Whether `older` is an ancestor of (or the same as) `newer` in the record's history.
export function isAncestor(record: string, older: string, newer: string): boolean {
  try {
    execFileSync("git", gitArgs(record, ["merge-base", "--is-ancestor", older, newer]), { stdio: "ignore", timeout: 10_000, env: gitEnv() });
    return true;
  } catch {
    return false;
  }
}

export function recordRevision(record: string, inputs?: ExportInputs): { revision: Revision | null; why?: string } {
  const at = real(record);
  if (!at) return { revision: null, why: "the record is not a git checkout (or git is missing)" };
  const git = (...args: string[]) => gitOut(at, args);
  let top: string;
  try {
    top = git("rev-parse", "--show-toplevel");
  } catch {
    return { revision: null, why: "the record is not a git checkout (or git is missing)" };
  }
  try {
    if (realpathSync(top) !== at) return { revision: null, why: "the record is not the top of its own git work tree" };
    if (git("rev-parse", "--is-shallow-repository") !== "false") return { revision: null, why: "the record is a shallow clone" };
    const commit = git("rev-parse", "HEAD");
    let upstream: string;
    try {
      upstream = git("rev-parse", "--verify", "--quiet", "@{upstream}");
    } catch {
      return { revision: null, why: "the record's branch has no upstream branch configured" };
    }
    if (upstream !== commit) return { revision: null, why: "the record is not at its upstream branch's tip" };
    // The open list must be tracked: its pathspec has to match (an empty status for a path git doesn't
    // know would pass for clean).
    try {
      git("ls-files", "--error-unmatch", "--", literal("state/PENDING.md"));
    } catch {
      return { revision: null, why: "state/PENDING.md is not tracked by git" };
    }
    const trust = gitTrustProblem(at, ["state"], "the record");
    if (trust) return { revision: null, why: trust };
    for (const [path, name] of READ_PATHS)
      if (git("status", "--porcelain", "--untracked-files=all", "--ignored", "--", literal(path)) !== "")
        return { revision: null, why: `${name} has changes not committed` };
    const other = inputsProblem(inputs ?? {});
    if (other) return { revision: null, why: other };
    const policy = policyDigest(inputs ?? {});
    if (!policy) return { revision: null, why: "the policy digest could not be made (an input could not be read)" };
    // Derived from the one resolved hash, never from HEAD again.
    const seq = Number(git("rev-list", "--count", commit));
    const r = { seq, commit, policy };
    return isRevision(r) ? { revision: r } : { revision: null, why: "git gave no usable revision" };
  } catch {
    return { revision: null, why: "git could not read the record's revision" };
  }
}

// Follow-up 6: the revision checked again after the export read everything: the same commit, the same
// sequence and the same policy digest, so an input that changed while it was read is caught. Returns
// the problem, or null.
export function revisionStill(record: string, revision: Revision, inputs?: ExportInputs): string | null {
  const again = recordRevision(record, inputs);
  if (!again.revision) return `after reading, ${again.why}`;
  if (again.revision.commit !== revision.commit || again.revision.seq !== revision.seq) return "the record moved while it was read";
  if (again.revision.policy !== revision.policy) return "an input (the exporter's code, the config or the terms) changed while it was read";
  return null;
}
