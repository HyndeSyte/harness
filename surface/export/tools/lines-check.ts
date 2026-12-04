#!/usr/bin/env bun
// The plain lines' check, for the assistant's nightly self-repair (surface/README.md, The plain lines):
//   bun surface/export/tools/lines-check.ts --record <record checkout> [--config <exporter config>] [--now <ISO time>]
// (the config, when given, gives only the names and the added stems: the owner's, so a row waiting on him is known as the
// exporter knows it, every configured name, and the config's own added stems, which leave a line's row out)
// Reads the record's state/PENDING.md, state/surface.md, the holds file and the notes from the checkout,
// and prints one line per finding:
//   no line: <Id>                 an open row with no line in state/surface.md (the app counts it, unshown)
//   stale: <Id>                   the row moved after its line's Written time (the app marks it not fresh)
//   rule: <Id>: <what>            a line that breaks the rules (length, fixed words, a code-like token,
//                                 a path, "pull request", a word or name the exporter leaves out, ...)
//   judged: <Id>                  a fresh line whose Move is not you over a row whose Who or Waits names the
//                                 owner: the line's judgment stands, so re-confirm it (not counted as a fix)
// Exit 0 when there is nothing to fix, 1 when there is, 2 when the record can't be read. Only Ids and
// field names are printed, never a cell's text, and no private term is read: the private terms stay with
// the exporter, which checks them itself.
import { readFileSync } from "node:fs";
import {
  DEFAULT_OWNER_NAMES,
  diskSource,
  fold,
  lineProblem,
  markedPrivate,
  namesConfigured,
  namesAccount,
  namesLongNumber,
  namesMoney,
  noteTimes,
  openTable,
  readHolds,
  stateOf,
  stemPattern,
  SURFACE_FILE,
  surfaceLines,
  toOpenRow,
  toTime,
  type SurfaceLine,
} from "../lib";

const ID_RE = /^[A-Za-z]{1,3}\d+$/;
// A record code or something shaped like one: one to three letters, an optional hyphen, digits
// (P123, R-013, PR109). Dates are written "Nov 20", so a day never looks like this.
const CODE_LIKE = /(?<![\p{L}\p{N}_])\p{L}{1,3}-?\p{Nd}+(?![\p{L}\p{N}_])/u;
// A path: a slash between two non-space characters, other than a date of digits ("12/5").
const PATH_LIKE = /\S\/\S/u;
const DIGIT_SLASH = /^\p{Nd}+(?:\/\p{Nd}+)+$/u;
const JARGON = /(?<![\p{L}])(?:pull\s+requests?|PRs?)(?![\p{L}])/u;

// The configured names (the config's owner_names and names), as the exporter reads them.
export interface People {
  ownerNames: string[];
  names: string[];
  // The config's own added stems (exclude_stems). The generic stems don't apply to the plain lines
  // (Dane, Dec 3: his money and health items show on his signed-in site).
  stems?: string[];
}
const NOBODY: People = { ownerNames: [], names: [] };

// The rule breaks in one line's plain cells, by field name only.
export function ruleBreaks(l: SurfaceLine, madeAt: number, people: People = NOBODY): string[] {
  const out: string[] = [];
  const own = people.stems?.length ? stemPattern(people.stems.map((stem) => ({ stem, mode: "prefix" as const }))) : null;
  const shape = lineProblem(l, madeAt);
  if (shape) out.push(shape);
  if (!l.written) out.push("Written is empty");
  else if (toTime(l.written, madeAt) === null) out.push("Written is not a time");
  const themed = l.area === "dock" && !l.asked && !!l.theme && l.move !== "you";
  if (l.theme && l.move === "you") out.push("Theme on a line whose Move is you (shows only as a count)");
  const cells: [string, string | null][] = [["Title", l.title], ["Status", l.status], ["Waits", l.waits], ["Done", l.done]];
  for (const [name, text] of cells) {
    if (!text) continue;
    if (CODE_LIKE.test(text)) out.push(`${name} has a code-like token`);
    if (text.split(/\s+/).some((w) => PATH_LIKE.test(w) && !DIGIT_SLASH.test(w.replace(/[.,;:!?)]+$/, "")))) out.push(`${name} has a path`);
    if (JARGON.test(text)) out.push(`${name} says "pull request"`);
    // Only an item's text is sent, so only an item's line is left out for these (a theme line is a count).
    if (!themed && ((own !== null && own.test(fold(text))) || namesMoney(text) || namesAccount(text) || namesLongNumber(text)))
      out.push(`${name} has an amount, an account number, a long number or one of your added words: the exporter leaves the row out`);
    if (!themed && namesConfigured(people, text)) out.push(`${name} names a configured person: the exporter leaves the row out`);
    if (/#private/i.test(text)) out.push(`${name} carries the private marker: the exporter leaves the row out`);
  }
  return out;
}

export interface Findings {
  noLine: string[];
  stale: string[];
  rules: string[];
  // Fresh lines whose Move is not you over a row whose Who or Waits names the owner (Dec 3): the
  // exporter trusts the line, so the nightly self-repair re-confirms it. Ids only.
  judged: string[];
}

export function linesCheck(record: string, now = Date.now(), owners: string[] = DEFAULT_OWNER_NAMES, people: People = NOBODY): Findings {
  const source = diskSource(record);
  const pending = source.read("state/PENDING.md");
  if (pending === undefined) throw new Error("the record has no state/PENDING.md");
  const text = source.read(SURFACE_FILE);
  const lines = text === undefined ? [] : surfaceLines(text);
  if (lines === null) throw new Error(`${SURFACE_FILE} has no table with its columns`);
  const holds = readHolds(source);
  const out: Findings = { noLine: [], stale: [], rules: [], judged: [] };
  const seen = new Map<string, number>();
  for (const l of lines) seen.set(l.id.toUpperCase(), (seen.get(l.id.toUpperCase()) ?? 0) + 1);
  for (const r of openTable(pending).rows) {
    const row = toOpenRow(r);
    if (!ID_RE.test(row.id) || markedPrivate(row.cells, row.raw)) continue;
    const id = row.id.toUpperCase();
    const line = lines.find((l) => l.id.toUpperCase() === id);
    if (!line) {
      out.noLine.push(row.id);
      continue;
    }
    if (seen.get(id)! > 1) out.rules.push(`${row.id}: more than one line in ${SURFACE_FILE}`);
    for (const b of ruleBreaks(line, now, people)) out.rules.push(`${row.id}: ${b}`);
    const hold = holds[row.id];
    const notes = noteTimes(source, row.id);
    const times = [row.since, ...notes, hold?.taken, hold?.renewed].map((t) => toTime(t, now)).filter((t): t is number => t !== null);
    const written = line.written ? toTime(line.written, now) : null;
    if (times.length && written !== null && written < Math.max(...times)) out.stale.push(row.id);
    else if (written !== null && line.move !== "you" && stateOf(row, hold, owners) === "waiting on you") out.judged.push(row.id);
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const record = at("--record");
  const nowText = at("--now");
  const configFile = at("--config");
  const now = nowText ? Date.parse(nowText) : Date.now();
  if (!record || Number.isNaN(now)) {
    console.error("usage: bun surface/export/tools/lines-check.ts --record <record checkout> [--config <exporter config>] [--now <ISO time>]");
    process.exit(2);
  }
  let f: Findings;
  try {
    // The owner's names as the exporter folds them (makePolicy): the role words and the config's own.
    const config = configFile ? JSON.parse(readFileSync(configFile, "utf8")) : {};
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : []);
    const ownerNames = strings(config?.owner_names).filter((n) => !DEFAULT_OWNER_NAMES.includes(fold(n).trim()));
    const owners = [...DEFAULT_OWNER_NAMES, ...ownerNames.map((n) => fold(n).trim())];
    f = linesCheck(record, now, owners, { ownerNames, names: strings(config?.names), stems: strings(config?.exclude_stems) });
  } catch (e) {
    console.error(`lines-check: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  for (const id of f.noLine) console.log(`no line: ${id}`);
  for (const id of f.stale) console.log(`stale: ${id}`);
  for (const r of f.rules) console.log(`rule: ${r}`);
  for (const id of f.judged) console.log(`judged: ${id}`);
  const n = f.noLine.length + f.stale.length + f.rules.length;
  console.log(n ? `lines-check: ${n} to fix` : "lines-check: every open row has a fresh line within the rules");
  process.exit(n ? 1 : 0);
}
