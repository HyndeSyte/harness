#!/usr/bin/env bun
// The plain lines' check, for the assistant's nightly self-repair (surface/README.md, The plain lines):
//   bun surface/export/tools/lines-check.ts --record <record checkout> [--config <exporter config>] [--now <ISO time>]
//       [--state <the exporter's surface.row-seen.json>]
// (the config, when given, gives only the names and the added stems: the owner's, so a row waiting on him is known as the
// exporter knows it, every configured name, and the config's own added stems, which leave a line's row out)
// Reads the record's state/PENDING.md, state/surface.md, the holds file and the notes from the checkout,
// and prints one line per finding:
//   no line: <Id>                 an open row with no line in state/surface.md (the app counts it, unshown)
//   stale: <Id>                   the row moved after its line's Written time (the app marks it not fresh)
//   rule: <Id>: <what>            a line that breaks the rules (length, fixed words, a code-like token,
//                                 a path, "pull request", a word or name the exporter leaves out, ...)
//   judged: <Id>                  with --state: a line, fresh by its row's own times, whose Move is not you,
//                                 over a row whose Who or Waits for changed after its Written (as the
//                                 exporter's state sees it, lib.ts seeRow): the exporter counts it stale, and
//                                 forces you when the row waits on the owner; re-judge the line
// Exit 0 when there is nothing to fix or re-judge, 1 when there is, 2 when the record can't be read. Only Ids and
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
  rowEdits,
  stemPattern,
  SURFACE_FILE,
  surfaceLines,
  writtenAt,
  toOpenRow,
  toTime,
  changedAt,
  parseRowSeen,
  seeRow,
  type RowSeen,
  type SurfaceLine,
} from "../lib";
import { THEMES } from "../../shared/v4";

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
  // A Theme out of place (not a fixed theme, or not the assistant's own work) is already lineProblem's.
  const misplaced = !!l.theme && (!(THEMES as readonly string[]).includes(l.theme) || l.area !== "dock" || !!l.asked);
  if (l.theme && l.move === "you" && !misplaced) out.push("Theme on a line whose Move is you (drop the Theme; it shows as an item)");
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
  // Lines fresh by their row's own times, Move not you, whose row's Who or Waits for changed after their
  // Written, by the exporter's state (Dec 4): the nightly self-repair re-judges them. Ids only.
  judged: string[];
}

// `owners` is no longer read here (a judged line no longer turns on the owner's name), kept so the
// call stays the same. `rowSeen` is the exporter's state (its surface.row-seen.json, parsed), read and
// never written: a row whose Who or Waits for differs from it changed now, as the exporter's next run
// will record. Without it (or with it empty) nothing is judged.
export function linesCheck(
  record: string,
  now = Date.now(),
  owners: string[] = DEFAULT_OWNER_NAMES,
  people: People = NOBODY,
  rowSeen: RowSeen | null = null,
): Findings {
  const source = diskSource(record);
  const pending = source.read("state/PENDING.md");
  if (pending === undefined) throw new Error("the record has no state/PENDING.md");
  const text = source.read(SURFACE_FILE);
  const lines = text === undefined ? [] : surfaceLines(text);
  if (lines === null) throw new Error(`${SURFACE_FILE} has no table with its columns`);
  const holds = readHolds(source);
  const edits = rowEdits(record, "HEAD", lines, now, rowSeen);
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
    const times = [...[row.since, ...notes, hold?.taken].map((t) => toTime(t, now)), edits?.get(id) ?? null].filter((t): t is number => t !== null);
    const written = toTime(line.written, now) === null ? null : writtenAt(line.written, now);
    if (times.length && written !== null && written < Math.max(...times)) out.stale.push(row.id);
    else if (written !== null && line.move !== "you" && rowSeen && !edits) {
      const changed = changedAt(seeRow(rowSeen[id], row, now));
      if (changed !== null && changed <= now && written < changed) out.judged.push(row.id);
    }
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const record = at("--record");
  const nowText = at("--now");
  const configFile = at("--config");
  const stateFile = at("--state");
  const now = nowText ? Date.parse(nowText) : Date.now();
  if (!record || Number.isNaN(now)) {
    console.error(
      "usage: bun surface/export/tools/lines-check.ts --record <record checkout> [--config <exporter config>] [--now <ISO time>] [--state <surface.row-seen.json>]",
    );
    process.exit(2);
  }
  let f: Findings;
  try {
    // The owner's names as the exporter folds them (makePolicy): the role words and the config's own.
    const config = configFile ? JSON.parse(readFileSync(configFile, "utf8")) : {};
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : []);
    const ownerNames = strings(config?.owner_names).filter((n) => !DEFAULT_OWNER_NAMES.includes(fold(n).trim()));
    const owners = [...DEFAULT_OWNER_NAMES, ...ownerNames.map((n) => fold(n).trim())];
    // The exporter's state: a file that is missing or can't be read is lost state, as the exporter reads it.
    let seenText: string | undefined;
    try {
      seenText = stateFile ? readFileSync(stateFile, "utf8") : undefined;
    } catch {}
    const seen = stateFile ? parseRowSeen(seenText) : null;
    f = linesCheck(record, now, owners, { ownerNames, names: strings(config?.names), stems: strings(config?.exclude_stems) }, seen);
  } catch (e) {
    console.error(`lines-check: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  for (const id of f.noLine) console.log(`no line: ${id}`);
  for (const id of f.stale) console.log(`stale: ${id}`);
  for (const r of f.rules) console.log(`rule: ${r}`);
  for (const id of f.judged) console.log(`judged: ${id}`);
  const n = f.noLine.length + f.stale.length + f.rules.length;
  const j = f.judged.length;
  const judged = `${j} judged ${j === 1 ? "line" : "lines"} to re-judge (the row's Who or Waits for changed after the line was written)`;
  console.log(
    n && j
      ? `lines-check: ${n} to fix, and ${judged}`
      : n
        ? `lines-check: ${n} to fix`
        : j
          ? `lines-check: nothing else to fix, but ${judged}`
          : "lines-check: every open row has a fresh line within the rules",
  );
  process.exit(n || j ? 1 : 0);
}
