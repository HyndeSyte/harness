// The exporter: reads the record's open list and writes a surface-safe, signed snapshot.
// Nothing here is written by an agent at display time: it only copies typed cells and
// drops what must never leave the house. It fails closed: no private terms, no snapshot.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from "node:path";
import {
  APP_ID,
  cutCodePoints,
  isIsoTime,
  isPlainObject,
  isRevision,
  PURPOSE_SNAPSHOT,
  type Revision,
  REVISION_FIELDS,
  SIGNED_FIELDS,
  signedBytes,
  SNAPSHOT_VERSION,
  THREAD_FIELDS,
  toBase64,
} from "../shared/canonical";
import { PHASES, STATES, WHO, type Phase, type Signed, type Snapshot, type State, type Thread, type Who } from "../shared/snapshot";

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
// The lower-case allow list (Cain 0.21.0, fixes): SCOWL's common English words, pinned and vendored as
// vocabulary.txt (its header names the source, version and licence; tools/build-vocabulary.ts builds
// it). Known only in lower case or uncased: it never joins the capitalised allow list, so a capitalised
// word is still judged by common-words.txt and allow_words. Any name word or month or weekday that
// slips in is dropped here, as for COMMON_WORDS.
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
  // The plain terms' keys in the one matching form (termForms), one pattern, or null (round 1 of pull
  // request 130, item 7).
  termKeys?: RegExp | null;
  stems: RegExp;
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
  // words, the months and weekdays, name-words.txt's [common] section, vocabulary.txt, and the words
  // the exporter itself puts in. Folded.
  vocabulary: Set<string>;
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
export function parseTermList(text: string, where = "the private terms file"): { terms: RegExp[]; keys: string[] } {
  const terms: RegExp[] = [];
  const keys: string[] = [];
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
      // Round 1 of pull request 130, item 7: the term's matching keys, in the one matching form.
      for (const k of termForms(t)) if (k && !keys.includes(k)) keys.push(k);
    }
  });
  if (!terms.length) throw new Error(`${where} has no terms, so nothing is exported`);
  return { terms, keys };
}

// Round 1 of pull request 130, item 7: plain terms are matched in one normalised form, so a term isn't
// missed for its case, an inflection, its punctuation or a lookalike letter. The form: NFKC, invisible
// characters out, accents off, case-folded (ß is ss), each Cyrillic or Greek letter that looks like a
// Latin one made that Latin letter; then two forms of it, one with every run of punctuation and space
// made one space ("Juni-per's" is "juni per s") and one with punctuation dropped and spaces kept
// ("juniper s" is "junipers"). A key matches either form at word boundaries, with or without one of
// TERM_SUFFIXES after it ("junipers", "Juniper's", "juniper-ed"). Matched over each text and over a
// row's fields joined, so a term split across two cells is found. Only ever leaves more out.
export const LOOKALIKES: Readonly<Record<string, string>> = {
  // Cyrillic
  "а": "a", "в": "b", "е": "e", "ё": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c", "т": "t",
  "у": "y", "х": "x", "ѕ": "s", "і": "i", "ї": "i", "ј": "j", "һ": "h", "ԁ": "d", "ԛ": "q", "ԝ": "w", "ӏ": "l",
  "ү": "y", "ɡ": "g",
  // Greek
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u",
  "χ": "x", "ω": "w", "ϲ": "c", "ϳ": "j", "ς": "s",
  // Latin lookalikes NFKC leaves alone
  "ı": "i", "ȷ": "j", "ł": "l", "ø": "o", "đ": "d", "ħ": "h", "ŀ": "l",
};
export const TERM_SUFFIXES: readonly string[] = ["s", "es", "ed", "d", "ing", "er", "ers", "ly"];
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "gu");
export function termNormal(text: string): string {
  return fold(text).replace(/ß/g, "ss").replace(LOOKALIKE_RE, (c) => LOOKALIKES[c] ?? c);
}
// The two matching forms of a text: punctuation as space, and punctuation dropped.
export function termForms(text: string): [string, string] {
  const n = termNormal(text);
  const spaced = n.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const squeezed = n.replace(/[^\p{L}\p{N}\s]+/gu, "").replace(/\s+/g, " ").trim();
  return [spaced, squeezed];
}
// One pattern for every plain term's keys, longest first, or null with none.
export function termKeyPattern(keys: readonly string[]): RegExp | null {
  const ks = [...new Set(keys.filter(Boolean))].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  if (!ks.length) return null;
  const alt = ks.map((k) => k.split(" ").map(escapeRe).join(" ")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})(?:${TERM_SUFFIXES.join("|")})?(?![\\p{L}\\p{N}])`, "u");
}
// Whether a text (or a row's texts joined) holds a private term, in the normalised form.
export function hasTermNormalised(policy: Pick<Policy, "termKeys">, text: string): boolean {
  if (!policy.termKeys) return false;
  return termForms(text).some((f) => policy.termKeys!.test(f));
}

const list = (v: unknown, name: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`config: ${name} must be a list of words`);
  return (v as string[]).map((x) => x.trim()).filter(Boolean);
};
const envList = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);

// The config: a JSON file (--config) and/or SURFACE_OWNER_NAMES, SURFACE_NAMES and
// SURFACE_EXCLUDE_STEMS (comma-separated). Both add to the generic defaults.
export function makePolicy(termsText: string, config: ExporterConfig = {}, env: Record<string, string | undefined> = {}): Policy {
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
  const { terms, keys } = parseTermList(termsText);
  return {
    terms,
    termKeys: termKeyPattern(keys),
    stems: stemPattern([...STEM_RULES, ...extra.map((stem): StemRule => ({ stem, mode: "prefix" }))]),
    owners: [...DEFAULT_OWNER_NAMES, ...ownerNames].map(fold),
    ownerNames,
    names,
    areas,
    allowWords: new Set(allow),
    vocabulary: new Set([...allow, ...CALENDAR_WORDS, ...OUTPUT_WORDS, ...NAME_WORDS_COMMON, ...VOCABULARY_WORDS]),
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
export function wordCheck(text: string, vocabulary: Set<string>): { unknown: string[]; nameLike: string[] } {
  const unknown: string[] = [];
  const nameLike: string[] = [];
  for (const t of gateTokens(text)) {
    if (t.capital || t.codeForm) continue;
    if (/\p{Nd}/u.test(text[t.at - 1] ?? "") && NUMBER_SUFFIXES.includes(t.forms[0])) continue;
    if (!knownIn(t, vocabulary) && !inflections(t.forms[t.forms.length - 1]).some((f) => vocabulary.has(f))) unknown.push(t.text);
    else if (t.forms.some((f) => NAME_WORDS_COMMON.has(f))) nameLike.push(t.text);
  }
  return { unknown, nameLike };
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
  // Round 1 of pull request 130, item 7: the terms in the normalised form, over each text and over the
  // texts joined (a term split across a row's fields). The joined text is checked only when every
  // text is within MATCH_SPAN (an oversized one leaves the row out below anyway).
  const present = texts.filter((t): t is string => !!t);
  if (present.length && !present.some(oversize)) {
    if (present.some((t) => hasTermNormalised(policy, t))) return true;
    if (present.length > 1 && hasTermNormalised(policy, present.join(" "))) return true;
  }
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

function readHolds(source: RecordSource): Record<string, Hold> {
  const text = source.read("state/holds.json");
  if (text === undefined) return {};
  const data = JSON.parse(text);
  return data && typeof data === "object" ? data : {};
}

function noteTimes(source: RecordSource, id: string): string[] {
  const text = source.read(`state/notes/${id}.md`);
  if (text === undefined) return [];
  const times: string[] = [];
  for (const t of tables(text))
    for (const r of t.rows) if (r.cells["when"]) times.push(r.cells["when"].trim());
  return times;
}

// A time from the record. One written without a year ("Dec 1", "1 Dec 10:30", "12/01") takes the year
// of `now` (the snapshot's made_at), or the year before when that would put it more than a day after
// `now` (Cain 0.21.0, fixes: the date parser alone gave such a time the year 2001). A two-digit year
// ("12/01/26") is a year. One that doesn't parse alone, or with the year added, is no time.
const YEAR_WRITTEN = /\d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2}(?!\d)/;
const DAY_MS = 24 * 60 * 60 * 1000;
export function toTime(s: string | undefined, now: number = Date.now()): number | null {
  if (!s) return null;
  const v = s.trim();
  if (!YEAR_WRITTEN.test(v)) {
    // It must parse on its own first: the date parser takes almost anything with a year after it.
    if (Number.isNaN(Date.parse(v))) return null;
    const year = new Date(now).getUTCFullYear();
    const t = Date.parse(`${v} ${year}`);
    if (Number.isNaN(t)) return null;
    return t > now + DAY_MS ? Date.parse(`${v} ${year - 1}`) : t;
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
// One of the fixed words: a who, a state, the app or the purpose.
const FIXED: readonly string[] = [...WHO, ...STATES, ...PHASES, APP_ID, PURPOSE_SNAPSHOT];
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
): { text: GatedText; capitalised: string[]; unknown: string[]; nameLike: string[] } {
  const named = replaceNames(strip(normalise(raw)), policy);
  const g = properNounGate(max ? firstSentence(named, max) : named, policy.allowWords);
  const text = max ? cutCodePoints(g.text, max) : g.text;
  const words = wordCheck(text, policy.vocabulary);
  return { text: mark(text), capitalised: g.words, unknown: words.unknown, nameLike: words.nameLike };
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
export function plainSignedCopy(s: unknown, keyIdHex: string): Signed {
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
  if (field("version") !== SNAPSHOT_VERSION) throw new Error("snapshot.version: not the version this exporter signs");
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
    version: SNAPSHOT_VERSION,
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
const PIPELINE_FIELDS: readonly string[] = SIGNED_FIELDS.filter((k) => k !== "key_id");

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
export function checkSigned(value: unknown, policy: Policy): void {
  const s = closed(value, SIGNED_FIELDS, "snapshot");
  // Tenth round (follow-up 3): every string anywhere in the signed object, whatever its field, is in the
  // one normal form (NFKC, the cut's ellipsis aside, no invisible formatting character), before any
  // field's own check.
  everyStringNormal(s, "snapshot");
  if (s.version !== SNAPSHOT_VERSION) throw new Error("snapshot.version: not the version this exporter signs");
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
  | { kind: "thread"; thread: ExportThread; leftovers: Leftover[]; unknowns: Leftover[]; nameLike: Leftover[] }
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
  const times = [since, ...notes.map((n) => at(n)), at(hold?.taken), at(hold?.renewed)].filter(
    (t): t is number => t !== null,
  );
  // Classified first (who and state read the names), then every text through the one pipeline.
  const leftovers: Leftover[] = [];
  const unknowns: Leftover[] = [];
  const nameLike: Leftover[] = [];
  const clean = (field: TextField, t: string, max?: number) => {
    const r = sanitise(t, policy, max);
    for (const word of r.capitalised) leftovers.push({ field, word });
    for (const word of r.unknown) unknowns.push({ field, word });
    for (const word of r.nameLike) nameLike.push({ field, word });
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
  // Round 2 of pull request 130, item 1: the rows left out, by reason: a private term (or money, an
  // account shape, a long number, a stem), and, only when buildSnapshot is asked to drop them (the
  // unattended feed), an unknown or capitalised word. Counts only.
  leftOut: { term: number; unknown: number };
  // The words of the rows dropped for an unknown or capitalised word (never in the snapshot, never
  // failing --strict): the feed's root-only refused-words file only.
  dropped: { leftovers: LeftoverAt[]; unknowns: LeftoverAt[] };
}

export const leftoverPlace = (l: LeftoverAt) => `${l.where}: ${l.field}`;
export const leftoverLine = (l: LeftoverAt) => `${l.where}: ${l.field}: ${l.word}`;

// What fails a --strict run (and so every --put): a warning (a malformed or oversized row), a
// capitalised word the gate replaced, or an unknown word in any free-text field. Places only, never
// words.
export function strictProblems(b: Built): { warnings: string[]; leftovers: LeftoverAt[]; unknown: LeftoverAt[] } {
  return { warnings: b.warnings, leftovers: b.leftovers, unknown: b.unknowns };
}
export const strictFails = (b: Built) => {
  const p = strictProblems(b);
  return p.warnings.length + p.leftovers.length + p.unknown.length > 0;
};

export function buildSnapshot(
  record: string,
  policy: Policy,
  now = new Date(),
  revision: Revision | null = null,
  // Ninth round: a signed revision's files come from that commit's tree (main passes treeSource).
  source: RecordSource = diskSource(record),
  // Round 2 of pull request 130, item 1 (the unattended feed only): a row holding a word outside the
  // vocabulary, or a capitalised word off the allow list, is left out of the snapshot instead of failing it.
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
  const leftOut = { term: 0, unknown: 0 };
  const dropped: Built["dropped"] = { leftovers: [], unknowns: [] };
  const table = openTable(pending);
  // Every well-formed code in the open table, for the roadmap's "queued behind another open row".
  const openIds = new Set(table.rows.map((r) => r.cells["id"].trim()).filter((id) => ID_RE.test(id)).map((id) => id.toUpperCase()));
  const ctx: PhaseContext = { openIds, madeAt: now.getTime() };
  for (const r of table.rows) {
    const row = toOpenRow(r);
    const okId = ID_RE.test(row.id);
    const out = threadOf(row, okId ? holds[row.id] : undefined, okId ? noteTimes(source, row.id) : [], policy, ctx);
    const where = `${path}:${row.line}`;
    if (out.kind === "thread" && opts.dropWords && (out.unknowns.length || out.leftovers.length)) {
      excluded++;
      leftOut.unknown++;
      for (const l of out.leftovers) dropped.leftovers.push({ ...l, where });
      for (const u of out.unknowns) dropped.unknowns.push({ ...u, where });
    } else if (out.kind === "thread") {
      threads.push(out.thread);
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
      version: SNAPSHOT_VERSION,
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
  };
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
export function withKeyId(s: ExportSigned, keyIdHex: string): Signed {
  return {
    version: s.version,
    app: s.app,
    purpose: s.purpose,
    key_id: keyIdHex,
    made_at: s.made_at,
    revision: s.revision,
    threads: s.threads,
    excluded_rows: s.excluded_rows,
    skipped_rows: s.skipped_rows,
  };
}

// The snapshot's identity (the same as shared/snapshot.ts snapshotId): the SHA-256 of its signed
// bytes, in hex. It is also the approval digest: the dry run prints it, and --put signs only bytes
// with this digest (--approve).
export function snapshotIdOf(s: Signed): string {
  return createHash("sha256").update(signedBytes(s)).digest("hex");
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
export function gateForSigning(s: unknown, keyIdHex: string, policy: Policy): Signed {
  const copy = plainSignedCopy(s, keyIdHex);
  checkSigned(copy, policy);
  return copy;
}

// Signs an object gateForSigning returned: the gate runs again on it (it is frozen, so it is the same
// object checked), and its key id must be this key's. The signature covers exactly its signed bytes.
export function signGated(gated: Signed, key: KeyObject, policy: Policy): Snapshot {
  if (!Object.isFrozen(gated)) throw new Error("snapshot: not an object the gate returned");
  if (gated.key_id !== keyIdOfPrivate(key)) throw new Error("snapshot.key_id: not this key's id");
  checkSigned(gated, policy);
  const sig = sign(null, signedBytes(gated), key);
  // The caller gets its own plain (unfrozen) copy of exactly what was signed.
  return structuredClone({ ...gated, sig: toBase64(new Uint8Array(sig)) });
}

// Signs only what passes the run-time gate, and only a plain copy built from validated values, never
// the caller's object: the input's shape is checked before the key id is added, the array's index
// descriptors before any value is read, and the copy is what checkSigned walks and what is signed.
export function signSnapshot(s: ExportSigned, key: KeyObject, policy: Policy): Snapshot {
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
  return sha256hex(JSON.stringify({ v: 1, code, config, terms }));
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
