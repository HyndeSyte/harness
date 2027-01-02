// The record keeper's rules, with no I/O, so they can be tested on their own.
// Every change to Cain's record (the private org repo) arrives as a small JSON
// "request". The keeper is the record's one writer: it applies requests one at a
// time, in order, and only when they still fit the record as it stands.
//
// Each item (a row of state/PENDING.md, like P33) has at most one holder: Cain, or
// one laptop session. Only the holder changes its row and pushes its branches. The
// keeper owns the list of holds (state/holds.json); requests change it only through
// take, pass and release. Anyone may file a note on any item (state/notes/<item>.md,
// also the keeper's own), so his words always reach its holder.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { LATER_COLUMNS } from "../surface/export/lib.ts";
import { LATER_FILE, SURFACE_COLUMNS, SURFACE_FILE, linePrivate, lineProblem, markedPrivate, normalise, openTable, surfaceLines, tables, type SurfaceLine } from "../surface/export/lib.ts";
import { changeThings, laterRows, LIFE_PATH, NO_LIFE, readLife, thingOpProblem, thingsOff, stepsLeft, type Rows, type ThingOp } from "./things.ts";
import { highestN, noIdRows } from "./things.ts";
import { brokeBy, SITE, siteChange, siteProblem, siteRows, TAP_EVIDENCE, tappedOf, thingOf, type RowWas, type SiteOp, type SiteRows, type Tapped } from "./site.ts";

export type RowField = "Item" | "Who" | "Next step" | "Waits for" | "Done when";
export const LINE_FIELDS = ["Area", "Theme", "Title", "Status", "Waits", "Done", "Move", "Asked"];

export type Op =
  | { op: "put"; path: string; content: string; base: string }        // base: blob sha, or "new"
  | { op: "append"; path: string; text: string }                      // add lines at the end
  | { op: "remove"; path: string; base: string; merged_into: string } // only as part of a merge
  | { op: "take"; item: string; for: string; branches?: string[]; job?: string }
  | { op: "pass"; item: string; to: string }
  | { op: "release"; item: string }
  | { op: "renew"; item: string }                                     // the holder only: never takes back a hold that moved
  | { op: "row"; item: string; base: string; set: Partial<Record<RowField, string>> }  // base: rowHash of the row as read
  | { op: "row-add"; item: string; cells: Partial<Record<RowField, string>> }
  | { op: "row-close"; item: string; evidence: string }
  | { op: "note"; item: string; text: string }                        // anyone, any item: kept for its holder
  // Its line on his site. base: the row's hash as read, when it was open before this request. An empty set: still true.
  | { op: "line"; item: string; base?: string; set: Record<string, string> }
  // One of his open things (state/life.json, ./things.ts): these fields set, null taking one out. was: the id it had
  // before, for an item started or put off under a new one. new: a thing with no item, given the next N id.
  | ThingOp
  // Changes nothing: the whole request is a conflict unless it holds when the request is applied.
  // hash: the open row's hash. state: the item is open, or in Done. Exactly one of the two.
  | { op: "expect"; item: string; hash?: string; state?: "open" | "done" }
  // Commitments (docs/design/nothing-stalls.md, part 1): state/commitments.json, the keeper's own.
  | { op: "commit"; item: string; step: StepIn; due: string; waits: Party; redates?: string; reason?: string; outside?: Outside }
  | { op: "reply"; item: string; from: string; at: string; message: string; commitment?: string }   // word from someone outside it waits on
  | { op: "keep"; item: string; commitment: string; evidence: EvidenceIn }
  | { op: "commit-release"; item: string; commitment: string; tap: string };   // his tap only: the link's record of it

export type Request = {
  id: string;          // unique; the receipt Dane or Cain can look up
  from: string;        // cain | laptop:<session id> | page (Dane's page) | laptop (older requests)
  kind: "change" | "note";
  summary: string;     // one line, becomes the commit message
  ops?: Op[];          // kind "change"
  note?: { text: string; about?: string };  // kind "note": Dane's words from his page, for Cain
};

export type Outcome = {
  id: string; from: string; kind: string; summary: string;
  // refused: someone else holds the item. waiting: a take behind one of Cain's
  // running jobs; a second line with the same id says how it ended.
  state: "done" | "conflict" | "rejected" | "refused" | "waiting" | "relayed";
  reason?: string; at: string; commit?: string;
  owed?: Owed;         // open items this request leaves without a line for his site
  tapped?: Tapped; tell?: string;   // of a tap on his site (./site.ts): what taking it back needs, and what Cain hears
  things?: Owed;       // items it leaves with no thing in state/life.json, or one that says otherwise
  undoes?: string;     // the tap it takes back
  knows?: string[];    // KEEPER_KNOWS of the keeper that logged it
};
// Newer ops this keeper takes. The laptop's tools run from main, ahead of the keeper until the install: they read this first.
export const KEEPER_KNOWS = ["line", "thing"];

// One hold per item. holder: "cain" or "laptop:<session id>". for: his words, or
// the chat it came from. branches: exact branch names only the holder pushes.
// job: set only while one of Cain's Build or Ship jobs holds it (takes wait behind
// it). taken: when this holder got it. renewed: the holder's last word on it.
export type Hold = { holder: string; for: string; branches: string[]; job?: string; taken: string; renewed: string };
export type Holds = Record<string, Hold>;
export type Downtime = [string, string][];   // spans the keeper couldn't work (ISO from, to)

export const HOLDS_PATH = "state/holds.json";
export const PENDING_PATH = "state/PENDING.md";
export const HOLD_IDLE_MS = 24 * 3_600_000;   // a day without a word from the holder
export const notesPath = (item: string) => `state/notes/${item}.md`;
export const MAX_NOTE_TEXT = 2_000;           // characters in one note

// Where requests may write. log/ and inbox/ belong to the keeper itself; code,
// workflows and the repo's own settings are never written through requests.
// reviews/ holds outside-model reviews (written by the review runner, as Cain).
// state/holds.json is the keeper's own; requests change it only with take, pass and
// release. state/notes/ is the keeper's too: written only by the note op (and the keeper's own
// note on a lent row), so a note never conflicts with anything.
const WRITABLE = /^(areas|state|archive|rules|projects|reviews)\/[A-Za-z0-9._ \/&()-]+$/;
const KEEPERS = /^state\/(holds\.json|notes|commitments\.json)(\/|$)/i;
const APPEND_ONLY = /(^|\/)decisions\.md$/i;

// Text that ends up in Cain's terminal: one line, no control characters, short.
export function clean(s: unknown, max = 160): string {
  let t = "";
  for (const ch of String(s ?? "")) {
    const c = ch.codePointAt(0)!;
    t += c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 ? " " : ch;
  }
  t = t.replace(/ {2,}/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}
// Every segment a plain name: no "." or ".." (state/./PENDING.md is PENDING.md on
// disk, and would slip past every check made on the path as written), no empty
// segment, no space at either end of one.
const okSegments = (p: string) => p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && s === s.trim());
const okPath = (p: string) => WRITABLE.test(p) && okSegments(p) && !KEEPERS.test(p) && !p.includes("..");
const NOTE = /^areas\/[^/]+\/notes\/.+\.md$/;
// A limit that keeps a record file readable in one go: 200 KB, raised Dec 1 2026
// because 60 KB forced daily trims of the open list by hand.
export const MAX_BYTES = 200_000;

// Cain 0.25.4: a line of state/surface.md that the site's exporter would skip (a Status over 160
// characters, an empty Done, a Move not in the list) is refused here, where it is written, by the
// exporter's own rule. On Dec 5 one such line made the exporter's check fail, and every upload to his
// site stopped. Only lines this change adds or edits are checked, so an older bad line never blocks
// an unrelated write.
export function siteLinesOk(before: string | null, after: string, now: number): string | null {
  let lines;
  try {
    lines = surfaceLines(after);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  if (!lines) return null;
  let had: Set<string>;
  try {
    had = new Set((before ? surfaceLines(before) ?? [] : []).map((l) => l.raw));
  } catch {
    had = new Set();
  }
  for (const l of lines) {
    if (had.has(l.raw)) continue;
    const why = lineProblem(l, now);
    if (why) return `the line for ${l.id || "a row with no Id"} can't go on his site: ${why}`;
  }
  return null;
}

// Who may send what. Only Cain's local queue may speak for cain (main.ts checks
// where a request came from); a laptop session is laptop:<its Claude Code session id>.
// Plain "laptop" (older requests) and "claude-code" (an older writer) may write but
// can't hold. Who a request says it's from is taken as said: holds guard against
// accidents, not against a writer set on pretending.
const SESSION = /^laptop:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const isHolder = (s: unknown): s is string => s === "cain" || (typeof s === "string" && SESSION.test(s));
export const knownSender = (s: unknown): boolean => s === "page" || s === "laptop" || s === "claude-code" || isHolder(s);
export const ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const NEVER_HELD = new Set(["main", "master", "HEAD"]);
export function okBranch(b: unknown): b is string {
  return typeof b === "string" && b.length <= 200 && /^[A-Za-z0-9._\/-]+$/.test(b) && !NEVER_HELD.has(b)
    && !/^[-\/.]|[\/.]$|\.\.|\/\/|\/\.|\.lock(\/|$)/.test(b);
}
export const ROW_FIELDS: RowField[] = ["Item", "Who", "Next step", "Waits for", "Done when"];
const MAX_CELL = 8_000;

// A table cell: one line, no column breaks.
function cellProblem(v: unknown): string | null {
  if (typeof v !== "string") return "a cell must be text";
  if (/[|\u0000-\u001f\u007f\u2028\u2029]/.test(v)) return "a cell can't hold | or a new line";
  if (v.length > MAX_CELL) return `a cell is over ${MAX_CELL} characters`;
  return null;
}
function cellsProblem(o: any, key: "set" | "cells", need: RowField[], fields: string[] = ROW_FIELDS): string | null {
  const v = o[key];
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length === 0) return `${o.op} ${o.item}: needs ${key}`;
  for (const k of Object.keys(v)) {
    if (!fields.includes(k)) return `${o.op} ${o.item}: ${clean(k, 40)} isn't a column it can set (${fields.join(", ")})`;
    const why = cellProblem(v[k]);
    if (why) return `${o.op} ${o.item} ${k}: ${why}`;
  }
  for (const k of need) if (!(typeof v[k] === "string" && v[k].trim())) return `${o.op} ${o.item}: needs ${k}`;
  return null;
}

export function parseRequest(raw: string): { req?: Request; error?: string } {
  let j: any;
  try { j = JSON.parse(raw); } catch { return { error: "not JSON" }; }
  if (!j || typeof j !== "object") return { error: "not an object" };
  if (typeof j.id !== "string" || !/^[A-Za-z0-9._:-]{6,80}$/.test(j.id)) return { error: "bad id" };
  if (typeof j.from !== "string" || !j.from) return { error: "missing from" };
  if (j.kind !== "change" && j.kind !== "note") return { error: "kind must be change or note" };
  if (typeof j.summary !== "string" || !j.summary.trim() || j.summary.length > 200) return { error: "summary must be one short line" };
  // From here the request is identifiable, so errors keep it (its id and sender
  // go into the log and the reply).
  const req = j as Request;
  const site = j.from === SITE, odd = site && siteProblem(j);
  if (!site && !knownSender(j.from)) return { req, error: "from must be cain or laptop:<session id> (or page, for Dane's page)" };
  if (odd) return { req, error: odd };
  if (j.kind === "note") {
    if (!j.note || typeof j.note.text !== "string" || !j.note.text.trim()) return { req, error: "note needs text" };
    return { req };
  }
  if (!Array.isArray(j.ops) || j.ops.length === 0 || j.ops.length > 50) return { req, error: "change needs 1 to 50 ops" };
  for (const o of j.ops) {
    if (!o || typeof o !== "object") return { req, error: "an op must be an object" };
    if (o.op === "thing" && o.item === undefined && o.id !== undefined) { o.item = o.id; delete o.id; }
    if (o.op === "thing" && o.item === undefined) {
      const why = thingOpProblem(o);
      if (why) return { req, error: why };
      continue;
    }
    if (["take", "pass", "release", "renew", "row", "row-add", "row-close", "note", "line", "thing", "expect", "commit", "keep", "commit-release", "reply"].includes(o.op)) {
      if (typeof o.item !== "string" || !ITEM.test(o.item)) return { req, error: `${o.op}: needs an item id, like P33` };
      o.item = o.item.toUpperCase();   // p33 and P33 are one item, with one hold
      const why = site ? null : itemOpProblem(o);
      if (why) return { req, error: why };
      continue;
    }
    if (typeof o.path !== "string") return { req, error: "op without a path" };
    if (!["put", "append", "remove"].includes(o.op)) return { req, error: "unknown op" };
    if (!okPath(o.path)) return { req, error: `${clean(o.path, 80)}: not a place requests may write` };
    if (o.op === "put" && (typeof o.content !== "string" || typeof o.base !== "string")) return { req, error: `put ${o.path}: needs content and base` };
    if (o.op === "put" && o.content.trim() === "") return { req, error: `put ${o.path}: empty content; removing a file is only done as part of a merge` };
    if (o.op === "append" && (typeof o.text !== "string" || !o.text.trim())) return { req, error: `append ${o.path}: needs text` };
    if (o.op === "remove" && (typeof o.base !== "string" || typeof o.merged_into !== "string" || !okPath(o.merged_into))) return { req, error: `remove ${o.path}: needs base and an allowed merged_into` };
  }
  return { req };
}

function itemOpProblem(o: any): string | null {
  switch (o.op) {
    case "take":
      if (typeof o.for !== "string" || !o.for.trim()) return `take ${o.item}: needs for (his words, or the chat it came from)`;
      if (o.branches !== undefined && (!Array.isArray(o.branches) || o.branches.length > 20 || !o.branches.every(okBranch)
        || new Set(o.branches).size !== o.branches.length)) return `take ${o.item}: branches must be up to 20 exact branch names, never main`;
      if (o.job !== undefined && (typeof o.job !== "string" || !o.job.trim() || o.job.length > 80)) return `take ${o.item}: job must be a short line`;
      return null;
    case "pass":
      return isHolder(o.to) ? null : `pass ${o.item}: to must be cain or laptop:<session id>`;
    case "release":
    case "renew":
      return null;
    case "row":
      if (typeof o.base !== "string" || !/^[0-9a-f]{40}$/.test(o.base)) return `row ${o.item}: needs base, the row's hash as read`;
      return cellsProblem(o, "set", []);
    case "row-add":
      return cellsProblem(o, "cells", ["Item"]);
    case "line":
      if (o.base !== undefined && !(typeof o.base === "string" && /^[0-9a-f]{40}$/.test(o.base))) return `line ${o.item}: base must be the row's hash as read`;
      return o.set && typeof o.set === "object" && !Array.isArray(o.set) && !Object.keys(o.set).length ? null : cellsProblem(o, "set", [], LINE_FIELDS);
    case "thing":
      return thingOpProblem(o);
    case "row-close": {
      if (typeof o.evidence !== "string" || !o.evidence.trim()) return `row-close ${o.item}: needs evidence`;
      const why = cellProblem(o.evidence);
      return why ? `row-close ${o.item} evidence: ${why}` : null;
    }
    case "expect":
      if ((o.hash === undefined) === (o.state === undefined)) return `expect ${o.item}: needs hash (the row's hash as read) or state (open or done), one of them`;
      if (o.hash !== undefined && !(typeof o.hash === "string" && /^[0-9a-f]{40}$/i.test(o.hash))) return `expect ${o.item}: hash must be the row's hash as read`;
      if (o.hash !== undefined) o.hash = o.hash.toLowerCase();
      if (o.state !== undefined && o.state !== "open" && o.state !== "done") return `expect ${o.item}: state must be open or done`;
      return null;
    case "commit":
    case "keep":
    case "commit-release":
    case "reply":
      return commitOpProblem(o);
    case "note": {
      if (typeof o.text !== "string" || !o.text.trim()) return `note ${o.item}: needs text`;
      if (o.text.length > MAX_NOTE_TEXT) return `note ${o.item}: over ${MAX_NOTE_TEXT} characters`;
      const why = cellProblem(o.text);
      return why ? `note ${o.item}: ${why}` : null;
    }
  }
  return "unknown op";
}

// What the keeper needs to know about the record as it stands.
export interface Tree {
  sha(path: string): string | null;      // git blob sha, or null if absent
  read(path: string): string | null;
  isDir?(path: string): boolean;
  blob?(sha: string): string | null;     // an earlier version, by its blob sha
}

// ---- Holds ----

// How long a hold has gone without a word from its holder, not counting time the
// keeper itself was down (nobody could renew then).
export function idleMs(h: Hold, at: Date, downtime: Downtime = []): number {
  const from = Date.parse(h.renewed), to = at.getTime();
  let idle = to - from;
  for (const [a, b] of downtime) {
    const s = Math.max(from, Date.parse(a)), e = Math.min(to, Date.parse(b));
    if (e > s) idle -= e - s;
  }
  return idle;
}
export const expired = (h: Hold, at: Date, downtime: Downtime = []) => !(idleMs(h, at, downtime) <= HOLD_IDLE_MS);

// The holds file, always written the same way, so a changed copy is easy to see.
export function holdsText(holds: Holds): string {
  const out: Record<string, Hold> = {};
  for (const k of Object.keys(holds).sort()) {
    const h = holds[k];
    out[k] = { holder: h.holder, for: h.for, branches: [...h.branches], ...(h.job ? { job: h.job } : {}), taken: h.taken, renewed: h.renewed };
  }
  return JSON.stringify(out, null, 2) + "\n";
}

// Reads a holds file, keeping only well-formed holds; null when it isn't a holds file at all.
export function parseHolds(text: string | null): Holds | null {
  if (text === null) return null;
  let j: any;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const out: Holds = {};
  for (const [k, h] of Object.entries<any>(j)) {
    if (!ITEM.test(k) || !h || typeof h !== "object" || !isHolder(h.holder) || typeof h.for !== "string") continue;
    if (!Array.isArray(h.branches) || !h.branches.every(okBranch)) continue;
    if (Number.isNaN(Date.parse(h.taken)) || Number.isNaN(Date.parse(h.renewed))) continue;
    out[k] = { holder: h.holder, for: h.for, branches: [...h.branches], ...(typeof h.job === "string" && h.job && h.holder === "cain" ? { job: h.job } : {}), taken: h.taken, renewed: h.renewed };
  }
  return out;
}

const citesDane = (f: string) => /^\s*dane:/i.test(f);
const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

// ---- The open list (state/PENDING.md) ----

// A row's hash, for row edits: sha1 of the row's line as read, without its line ending.
export function rowHash(line: string): string {
  return createHash("sha1").update(line.replace(/\r$/, ""), "utf8").digest("hex");
}

export function cells(line: string): string[] {
  let l = line.replace(/\r$/, "").trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|")) l = l.slice(0, -1);
  return l.split("|").map((c) => c.trim());
}
const renderRow = (cs: string[], cr: boolean) => "|" + cs.map((c) => (c ? ` ${c} ` : " ")).join("|") + "|" + (cr ? "\r" : "");
const bare = (l: string) => l.replace(/\s+$/, "");

type Span = { head: number; body: number; end: number };   // header line, first row, one past the last row
type Doc = { lines: string[]; open: Span | null; done: Span | null };

// The first table under a "## <name>" heading, before the next heading.
function tableUnder(lines: string[], name: string): Span | null {
  const heading = new RegExp(`^##\\s+${name}\\s*$`, "i");
  let i = lines.findIndex((l) => heading.test(l.replace(/\r$/, "")));
  if (i < 0) return null;
  for (i++; i < lines.length; i++) {
    const l = lines[i].replace(/\r$/, "");
    if (/^#{1,6}\s/.test(l)) return null;
    if (l.startsWith("|")) break;
  }
  if (i + 1 >= lines.length || !/^\|[\s:|-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1].replace(/\r$/, ""))) return null;
  let end = i + 2;
  while (end < lines.length && lines[end].replace(/\r$/, "").startsWith("|")) end++;
  return { head: i, body: i + 2, end };
}

function parsePending(text: string): Doc {
  const lines = text.split("\n");
  return { lines, open: tableUnder(lines, "Open"), done: tableUnder(lines, "Done") };
}

// Each open row's line, by its ID (a list, so a doubled ID shows).
export function openRows(text: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (text === null) return out;
  const d = parsePending(text);
  if (!d.open) return out;
  for (let i = d.open.body; i < d.open.end; i++) {
    const id = cells(d.lines[i])[0];
    if (id) out.set(id, [...(out.get(id) ?? []), bare(d.lines[i])]);
  }
  return out;
}

// The IDs whose open row is added, removed or edited between two versions.
export function changedRows(before: string | null, after: string | null): string[] {
  return changedBetween(openRows(before), openRows(after));
}
export function changedBetween(a: Map<string, string[]>, b: Map<string, string[]>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((id) => (a.get(id) ?? []).join("\n") !== (b.get(id) ?? []).join("\n"));
}

type Edit = { text: string } | { conflict: string } | { rejected: string };

function findRow(d: Doc, id: string): number | Edit {
  if (!d.open) return { rejected: `${PENDING_PATH} has no open table` };
  const at: number[] = [];
  for (let i = d.open.body; i < d.open.end; i++) if (cells(d.lines[i])[0] === id) at.push(i);
  if (at.length > 1) return { rejected: `${id} is in the open table twice` };
  if (at.length === 0) return { conflict: `${id} isn't an open row in ${PENDING_PATH} (closed, or not added yet)` };
  return at[0];
}

function columns(d: Doc): string[] { return cells(d.lines[d.open!.head]); }

// A row with an escaped pipe can't be split into its cells safely: it is changed
// with a put of the whole file instead.
const ESCAPED_PIPE = "\\|";
const escaped = (line: string, id: string): Edit | null =>
  line.includes(ESCAPED_PIPE) ? { rejected: `${id} has an escaped | in it; change it with a put of the whole file` } : null;

// An open row as it stands (its line, without the line ending), when there's exactly one.
export function openRow(text: string | null, id: string): string | null {
  if (text === null) return null;
  const d = parsePending(text);
  const i = findRow(d, id);
  return typeof i === "number" ? d.lines[i].replace(/\r$/, "") : null;
}

// The open rows whose ID is this one in any case (P44 and p44 are one item to a request). Only expect
// and the stall check's lend read rows this way; the other ops look a row up as they always did.
// Each line is as it stands, less only its line ending: what rowHash is taken of (openRows trims more).
export function openAnyCase(text: string | null, id: string): string[] {
  const out: string[] = [], want = id.toUpperCase();
  const d = text === null ? null : parsePending(text);
  if (d?.open) for (let i = d.open.body; i < d.open.end; i++)
    if (cells(d.lines[i])[0].toUpperCase() === want) out.push(d.lines[i].replace(/\r$/, ""));
  return out;
}

// One cell of an open row as it stands (Since too, which no op sets); null when the row isn't there exactly once, has no such
// column, or holds an escaped | (its cells can't be told apart safely).
export function openCell(text: string | null, id: string, field: RowField | "Since"): string | null {
  if (text === null) return null;
  const d = parsePending(text);
  const i = findRow(d, id);
  if (typeof i !== "number" || d.lines[i].includes(ESCAPED_PIPE)) return null;
  const c = columns(d).indexOf(field);
  return c < 0 ? null : cells(d.lines[i])[c] ?? "";
}

export function editRow(text: string, id: string, base: string, set: Partial<Record<RowField, string>>): Edit {
  const d = parsePending(text);
  const i = findRow(d, id);
  if (typeof i !== "number") return i;
  if (rowHash(d.lines[i]) !== base) return { conflict: `${id} changed since it was read` };
  const esc = escaped(d.lines[i], id);
  if (esc) return esc;
  const cols = columns(d);
  const cs = cells(d.lines[i]);
  while (cs.length < cols.length) cs.push("");
  for (const [k, v] of Object.entries(set)) {
    const c = cols.indexOf(k);
    if (c < 0) return { rejected: `the open table has no ${k} column` };
    cs[c] = v!.trim();
  }
  d.lines[i] = renderRow(cs, d.lines[i].endsWith("\r"));
  return { text: d.lines.join("\n") };
}

export function addRow(text: string, id: string, given: Partial<Record<RowField, string>>, since: string): Edit {
  const d = parsePending(text);
  if (!d.open) return { rejected: `${PENDING_PATH} has no open table` };
  const cols = columns(d);
  if (cols[0] !== "ID") return { rejected: "the open table's first column isn't ID" };
  if (openRows(text).has(id)) return { conflict: `${id} is already in the open table; take the next free ID` };
  if (d.done) for (let i = d.done.body; i < d.done.end; i++) {
    const first = cells(d.lines[i])[0];
    if (first === id || first.startsWith(`${id} `)) return { conflict: `${id} was used before (it's in Done); take the next free ID` };
  }
  for (const k of Object.keys(given)) if (!cols.includes(k)) return { rejected: `the open table has no ${k} column` };
  const cs = cols.map((c) => (c === "ID" ? id : c === "Since" ? since : (given as any)[c]?.trim() ?? ""));
  const last = d.lines[d.open.end - 1];
  d.lines.splice(d.open.end, 0, renderRow(cs, last.endsWith("\r")));
  return { text: d.lines.join("\n") };
}

export function closeRow(text: string, id: string, evidence: string, date: string): Edit {
  const d = parsePending(text);
  const i = findRow(d, id);
  if (typeof i !== "number") return i;
  const esc = escaped(d.lines[i], id);
  if (esc) return esc;
  const cr = d.lines[i].endsWith("\r");
  const item = cells(d.lines[i])[columns(d).indexOf("Item")] ?? "";
  const row = renderRow([`${id} ${item}: ${evidence.trim()}`.replace(/ {2,}/g, " "), date], cr);
  const lines = d.lines;
  lines.splice(i, 1);
  if (d.done) {
    const at = d.done.body > i ? d.done.body - 1 : d.done.body;   // newest first
    lines.splice(at, 0, row);
  } else {
    const nl = cr ? "\r" : "";
    const tail = lines.length && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    lines.splice(tail, 0, ...[nl, `## Done${nl}`, nl, `| Item | Date |${nl}`, `|---|---|${nl}`, row]);
  }
  return { text: lines.join("\n") };
}

function tableOf(text: string, list: RowWas["list"]): Span | null {
  const { open, lines } = parsePending(text);
  if (list === "open") return open;
  const head = laterRows(text) ? lines.findIndex((l) => LATER_COLUMNS.every((c) => cells(l.toLowerCase()).includes(c))) : -1;
  let end = head + 2;
  while (head >= 0 && lines[end]?.startsWith("|")) end++;
  return head < 0 ? null : { head, body: head + 2, end };
}
// The line over a list's columns.
export const headOf = (text: string, list: RowWas["list"]) => text.split("\n")[tableOf(text, list)?.head ?? -1]?.trimEnd() ?? "";

// A row his tap took out of a list, at the end of it again; the Done row that tap wrote goes.
// null, and nothing written: the columns are others now, it doesn't fit, or that Done row isn't there once.
export function putBack(text: string | null, id: string, row: RowWas): string | null {
  if (text === null || row.line.includes(ESCAPED_PIPE)) return null;
  const d = parsePending(text), lines = d.lines, table = tableOf(text, row.list);
  if (!table) return null;
  const cols = cells(lines[table.head]).map((c) => c.toLowerCase()), cs = cells(row.line);
  // A tap from before the columns were kept is of the ones each list had then.
  if (row.head === undefined ? cols.join() !== (row.list === "open" ? "id,item,who,next step,waits for,done when,since" : LATER_COLUMNS.join()) : headOf(text, row.list) !== row.head) return null;
  if (cs.length !== cols.length || cs[cols.indexOf("id")]?.toUpperCase() !== id) return null;
  lines.splice(table.end, 0, row.line.trimEnd() + (lines[table.end - 1].endsWith("\r") ? "\r" : ""));
  if (row.list === "open") {
    const from = d.done ? d.done.body + (d.done.body > table.head ? 1 : 0) : lines.length, to = d.done ? from + d.done.end - d.done.body : from;
    const at = lines.flatMap((l, i) => (i >= from && i < to && l.replace(/\r$/, "") === row.done ? [i] : []));
    if (at.length !== 1 || !row.done!.startsWith(`| ${id} `) || !row.done!.includes(TAP_EVIDENCE)) return null;
    lines.splice(at[0], 1);
  }
  return lines.join("\n");
}

// An item the record knows: an open row, or one that went to Done.
export function itemKnown(text: string | null, id: string): boolean {
  if (text === null) return false;
  if (openRows(text).has(id)) return true;
  const d = parsePending(text);
  if (d.done) for (let i = d.done.body; i < d.done.end; i++) {
    const first = cells(d.lines[i])[0];
    if (first === id || first.startsWith(`${id} `)) return true;
  }
  return false;
}

// ---- His site's lines (state/surface.md), one per open item. One missing never stops a request: it is owed, and named. ----

export const OWED_MAX = 20;   // the ids named at once; count is all of them
export type Owed = { count: number; items: string[]; why?: string; steps?: Owed };   // steps: his step is done, and what comes next isn't written
export const NO_LINES = `${SURFACE_FILE} can't be read as one table of lines`;
const FULL = `${SURFACE_FILE} is at its ${MAX_BYTES / 1000} KB limit`;
export const owedOf = (ids: string[]): Owed => ({ count: ids.length, items: ids.slice(0, OWED_MAX) });
export const owedText = (o: Owed) => `a line on his site for ${o.items.join(", ")}${o.count > o.items.length ? ` and ${o.count - o.items.length} more` : ""}${o.why ? ` (${o.why})` : ""}`;

export const thingsText = (o: Owed) => [o.count ? `${LIFE_PATH} has no thing, or one that says otherwise, for ${o.items.join(", ")}${o.count > o.items.length ? ` and ${o.count - o.items.length} more` : ""}` : "",
  o.why ? (o.count ? `(${o.why})` : o.why.startsWith(LATER_FILE) ? o.why : `${LIFE_PATH}: ${o.why}`) : ""].filter(Boolean).join(" ");

const linesOf = (text: string | null): SurfaceLine[] | null => {
  try { return text === null ? null : surfaceLines(text); } catch { return null; }
};
// Each open item, once, with no line of its own (none, two, or one whose Written is empty); a row marked private owes
// none. null: the lines can't be read, so nobody can say.
export function owedLines(pending: string | null, surface: string | null): string[] | null {
  const lines = linesOf(surface), good = new Map<string, boolean>();
  if (!lines) return null;
  for (const l of lines) good.set(l.id.toUpperCase(), !good.has(l.id.toUpperCase()) && l.written !== "");
  let ids: string[] = [];
  try { ids = openTable(pending ?? "").rows.filter((r) => !markedPrivate(r.cells, r.raw)).map((r) => r.cells.id.trim().toUpperCase()); } catch { /* no open list */ }
  return [...new Set(ids)].filter((id) => id && !good.get(id));
}

// The open items' ids in upper case, by either reading of the table (openRows wants it right under its heading, the site
// takes it anywhere). sure: the site's reading worked, so an id not here really isn't open.
function openIds(text: string | null): { ids: Set<string>; sure: boolean } {
  const ids = new Set([...openRows(text).keys()].map((id) => id.toUpperCase()));
  try { for (const r of openTable(text ?? "").rows) ids.add(r.cells.id.trim().toUpperCase()); return { ids, sure: true }; } catch { return { ids, sure: false }; }
}

// Where the items stand, for his open things (./things.ts).
function standing(pending: string | null, surface: string | null, later: string | null): Rows {
  const { ids, sure } = openIds(pending), hidden = new Set<string>();
  try { for (const r of openTable(pending ?? "").rows) if (markedPrivate(r.cells, r.raw)) hidden.add(r.cells.id.trim().toUpperCase()); } catch { /* no open list */ }
  return { open: ids, sure, private: hidden, later: laterRows(later), areas: areasOf(surface) };
}
// Every item whose thing is missing or says otherwise, those whose next step nobody wrote since he did his, and what is
// wrong with the file; null when there is no file, or nothing is.
export function owedThings(life: string | null, pending: string | null, surface: string | null, later: string | null, at: Date, holds: Holds = {}): Owed | null {
  if (life === null) return null;
  const { list, fault } = readLife(life, at), ids = list ? thingsOff(list, standing(pending, surface, later)) : [];
  const bad = noIdRows(later), why = [fault, bad && `${LATER_FILE}: no item id on line ${bad}`].filter(Boolean).join("; ");
  const steps = list ? stepsLeft(list, at).filter((id) => (holds[id]?.holder ?? "cain") === "cain") : [];   // another session's is its own to write
  return ids.length || why || steps.length ? { ...owedOf(ids), ...(why ? { why } : {}), ...(steps.length ? { steps: owedOf(steps) } : {}) } : null;
}

// The lines of closed items, to take off: only those of items this request itself closed (one more row in Done than
// before), and those a put in it brought back for an item in Done, which the note names. Never one whose row merely
// can't be found: an item opened again has an old row in Done too, and a damaged list doesn't close it.
function closedLines(were: string | null, now: string | null, before: string | null, after: string | null): { text: string | null; note?: string } {
  const open = openIds(after), was = doneCount(before), done = doneCount(after), had = new Set((linesOf(were) ?? []).map((l) => l.id.toUpperCase()));
  const closed = (id: string) => (done.get(id) ?? 0) > (was.get(id) ?? 0), back = (id: string) => open.sure && done.has(id) && now !== were && !had.has(id);
  const drop = (linesOf(now) ?? []).map((l) => ({ id: l.id.toUpperCase(), at: l.line - 1 })).filter(({ id }) => !open.ids.has(id) && (closed(id) || back(id)));
  if (!drop.length) return { text: null };
  const at = new Set(drop.map((d) => d.at)), put = [...new Set(drop.map((d) => d.id))].filter((id) => !closed(id)).join(", ");
  return { text: now!.split("\n").filter((_, i) => !at.has(i)).join("\n"), ...(put ? { note: `the line put back for ${put} was taken off his site: in Done, not open` } : {}) };
}

// One item's line with these columns (lower case) set, or a new one at the end; every other row stays byte for byte.
function setLine(text: string, id: string, set: Record<string, string>): Edit {
  const t = tables(text).find((x) => SURFACE_COLUMNS.every((c) => x.header.includes(c)))!;
  const at = t.rows.filter((r) => normalise(r.cells.id).trim().toUpperCase() === id);
  if (at.length > 1) return { rejected: `line ${id}: it has more than one line in ${SURFACE_FILE}; put the file with one` };
  const lines = text.split("\n"), was: Record<string, string> = at[0]?.cells ?? { id };
  const n = at.length ? at[0].line - 1 : t.rows.length ? t.rows[t.rows.length - 1].line
    : lines.findIndex((l) => cells(l).join("|").toLowerCase() === t.header.join("|")) + 2;
  lines.splice(n, at.length, renderRow(t.header.map((h) => (set[h] ?? was[h] ?? "").trim().replace(/\|/g, "\\|")), lines[at.length ? n : n - 1].endsWith("\r")));
  return { text: lines.join("\n") };
}

// Why a written line can't go on his site: the site's own check, then words that aren't plain.
const NOT_PLAIN = /\bpull requests?\b|\bPR ?#?\d+\b|\bclaude\/|\b[\w-]+\.(?:ts|sh|md|json|py|ya?ml)\b|#\d{3,}\b|\b(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,40}\b/i;
function lineWhy(l: SurfaceLine, now: number, pending: string | null): string | null {
  const why = lineProblem(l, now) ?? (linePrivate(l) ? "it carries the private marker" : null);
  if (why) return why;
  for (const [k, v] of [["Title", l.title], ["Status", l.status], ["Waits", l.waits ?? ""], ["Done", l.done]])
    if (NOT_PLAIN.test(v) || (v.match(/\b[A-Za-z]{1,3}\d+\b/g) ?? []).some((w) => itemKnown(pending, w.toUpperCase())))
      return `${k} names an item id, a file, a pull request or a commit; use plain words`;
  return null;
}

// ---- Notes: words about an item for whoever holds it (state/notes/<item>.md) ----

export type Note = { when: string; from: string; text: string };
const NOTE_ROW = /^\|\s*\d{4}-\d\d-\d\dT[^|]*\|/;

// One more note at the end, with when and who. His words always land: a file past
// the size limit drops its oldest notes (git keeps them), never the new one.
export function addNote(before: string | null, item: string, at: string, from: string, text: string): string {
  let out = before ?? `# Notes on ${item}\n\nWords about ${item} for whoever holds it, oldest first, filed by the record keeper from note requests. Its holder reads new ones before changing ${item}.\n\n| When | From | Note |\n|---|---|---|\n`;
  if (!out.endsWith("\n")) out += "\n";
  out += renderRow([at, from, text.trim()], false) + "\n";
  const lines = out.split("\n");
  for (let i = 0; Buffer.byteLength(lines.join("\n")) > MAX_BYTES && i < lines.length - 2;) {
    if (NOTE_ROW.test(lines[i])) lines.splice(i, 1);
    else i++;
  }
  return lines.join("\n");
}

// The notes in a notes file, oldest first. "when" is the keeper's ISO time, so notes
// compare as text.
export function noteRows(text: string | null): Note[] {
  const out: Note[] = [];
  for (const line of (text ?? "").split("\n")) {
    if (!NOTE_ROW.test(line)) continue;
    const [when, from, ...rest] = cells(line);
    out.push({ when, from, text: rest.join(" | ") });
  }
  return out;
}

// A whole-file put of PENDING.md made from an older version: its row changes are
// laid onto the list as it stands now, so edits to different rows never conflict.
// Returns the merged text, or why it can't (both sides changed the same row, or the
// same text outside the tables).
export function mergePending(base: string | null, theirs: string, mine: string): string | { why: string } {
  if (base === null) return { why: "the version it was made from isn't known" };
  const B = split(base), C = split(theirs), M = split(mine);
  if (!B || !C || !M) return { why: "the open table couldn't be read" };
  if (B.hasDone !== C.hasDone || B.hasDone !== M.hasDone) return { why: "the Done table was added or removed" };
  const pick = <T>(b: T, c: T, m: T, eq: (x: T, y: T) => boolean): T | undefined | "both" =>
    eq(m, b) ? c : eq(c, b) ? m : eq(c, m) ? c : "both";
  const sameLines = (x: string[], y: string[]) => x.map(bare).join("\n") === y.map(bare).join("\n");
  const text: Record<"pre" | "mid" | "post", string[]> = { pre: [], mid: [], post: [] };
  for (const k of ["pre", "mid", "post"] as const) {
    const r = pick(B[k], C[k], M[k], sameLines);
    if (r === "both") return { why: "both changed the text around the tables" };
    text[k] = r as string[];
  }
  // Open rows, by ID, in the order they stand now; rows only this writer added go
  // after the row they followed.
  const row = (m: Map<string, string>, id: string) => m.get(id);
  const sameRow = (x: string | undefined, y: string | undefined) => (x === undefined ? y === undefined : y !== undefined && bare(x) === bare(y));
  const out: string[] = [];
  const ids: string[] = [...C.order];
  for (const id of M.order) if (!C.rows.has(id) && !B.rows.has(id)) {
    const prev = M.order.slice(0, M.order.indexOf(id)).reverse().find((p) => ids.includes(p));
    ids.splice(prev === undefined ? 0 : ids.indexOf(prev) + 1, 0, id);
  }
  for (const id of B.order) if (!C.rows.has(id) && M.rows.has(id) && !sameRow(row(B.rows, id), row(M.rows, id)))
    return { why: `${id} was closed or removed since it was read` };
  for (const id of ids) {
    const r = pick(row(B.rows, id), row(C.rows, id), row(M.rows, id), sameRow);
    if (r === "both") return { why: `both changed ${id}` };
    if (r !== undefined) out.push(r as string);
  }
  // Done rows: what this writer added goes in (where it put them: top or bottom);
  // what it took out comes out.
  let done = C.done;
  if (!sameLines(M.done, B.done)) {
    if (sameLines(C.done, B.done)) done = M.done;
    else {
      const inB = new Set(B.done.map(bare)), inM = new Set(M.done.map(bare)), inC = new Set(C.done.map(bare));
      const added = M.done.filter((l) => !inB.has(bare(l)) && !inC.has(bare(l)));
      const kept = C.done.filter((l) => !(inB.has(bare(l)) && !inM.has(bare(l))));
      const atTop = added.length > 0 && M.done.slice(0, added.length).every((l) => added.includes(l));
      done = atTop ? [...added, ...kept] : [...kept, ...added];
    }
  }
  return [...text.pre, ...out, ...text.mid, ...done, ...text.post].join("\n");
}

function split(text: string) {
  const d = parsePending(text);
  if (!d.open || (d.done && d.done.head < d.open.end)) return null;
  const L = d.lines, o = d.open, dn = d.done;
  const rows = new Map<string, string>(), order: string[] = [];
  for (let i = o.body; i < o.end; i++) {
    const id = cells(L[i])[0];
    if (!id || rows.has(id)) return null;
    rows.set(id, L[i]); order.push(id);
  }
  return {
    pre: L.slice(0, o.body), rows, order,
    mid: L.slice(o.end, dn ? dn.body : L.length),
    done: dn ? L.slice(dn.body, dn.end) : [],
    post: dn ? L.slice(dn.end) : [],
    hasDone: !!dn,
  };
}

// "Nov 11", as the open list writes its dates.
export function shortDate(at: Date, tz = "America/New_York"): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: tz }).format(at);
}

// ---- Commitments (docs/design/nothing-stalls.md, part 1: sections 1, 2 and 4, and 8's dry run) ----
// Each open item holds commitments: a typed promised step, a due date, who it waits on and its
// enforcement class (fixed when made: owner or assistant), and a state. They live in
// state/commitments.json, which only the keeper writes (the commit, keep, commit-release and reply ops;
// a put or append of it is refused like holds.json). A commitment is outstanding until it is kept
// with evidence the keeper checks itself, or released by the owner's tap; an outstanding one past
// its date is missed (overdue), whether its item is open or closed. Nothing else clears it: not a
// note, not a re-date (a new commitment that names the one it re-dates), not closing the item.
// A commitment may also name who outside it waits on (section 3's first slice, below).
// Not in this part: reminders to a third party, their approvals and sends (section 3), gates
// opening (5), the freeze (6), the exporter, site and digest (9), the sweep and the dead-man check.
export const COMMITMENTS_PATH = "state/commitments.json";
export type Party = "owner" | "assistant";
// The typed steps (section 2). The keeper checks two from its own records today: a gate closed (the
// record itself) and an owner answer (the link's record of his tap or his message). An outcome
// recorded is kept only on his tap (the link's record of it). A message sent needs the mail log,
// a later part, so it is refused for now. next-named is the keeper's own, made only by a release
// that leaves an open item with nothing outstanding, and kept only on his Done tap, like an outcome:
// naming another commitment never clears it.
export type StepType = "gate-closed" | "owner-answer" | "outcome-recorded" | "next-named";
export type StepIn = { type: StepType; text: string; gate?: string; question?: string };
export type EvidenceIn = { type: "gate-closed" } | { type: "owner-answer"; message: string } | { type: "owner-tap"; message: string };
export type Evidence =
  | { type: "gate-closed"; gate: string }                                   // the gate's row is in Done
  | { type: "owner-answer"; message: string; via: "tap" | "words"; label?: string }
  | { type: "owner-tap"; message: string; label: string };
export type Commitment = {
  id: string; item: string; step: StepIn; due: string;     // due: YYYY-MM-DD, the end of that day in his time zone
  waits: Party; class: Party;                               // class: fixed when made, never changed
  made: string; by: string;                                 // the keeper's time, and who asked for it
  state: "outstanding" | "kept" | "released";               // missed is outstanding past its date (commitmentState)
  redates?: string; reason?: string;                        // a re-date: the commitment it follows, and why
  kept?: { at: string; evidence: Evidence; late: boolean };
  released?: { at: string; message: string };
  outside?: Outside; replies?: Reply[];                     // who outside it waits on, and what came back
};
export type Commitments = { format: 1; next: number; enforced?: boolean; list: Commitment[] };
// What the keeper last saw of the store, kept in its own /data state: once the store has existed, a
// missing or shrunken one is unreadable, never a fresh empty store.
export type StoreSeen = { next: number; count: number };
// enforced: every open item holds a commitment (row-add needs one). Only the migration's write sets
// it (a later part); until then the rules bind the items that hold commitments.

export const STEP_TYPES: StepType[] = ["gate-closed", "owner-answer", "outcome-recorded"];
export const FIRST_DATE_DAYS = 7;          // section 1: assistant work, and a question waiting on the owner
export const OUTSIDE_DATE_DAYS = 14;       // section 1: a check on an outside party, from the day they were asked
export const RELEASE_LABEL = "Release it"; // the option his release tap carries, on an ask whose question id is the commitment's
export const DONE_LABEL = "Done";          // the option that records an outcome on his tap, the same way
const KID = /^K[1-9]\d{0,6}$/;
const SNOWFLAKE = /^[1-9]\d{14,21}$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const QID = /^[A-Za-z0-9][A-Za-z0-9._:#-]{0,39}$/;
// A real calendar date: 2026-13-01 and Feb 30 are not, and checking one never throws.
export const okDay = (d: unknown): d is string => {
  if (typeof d !== "string" || !DAY.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};

// ---- Waiting on someone outside (section 3, the part that asks and sends nothing) ----
// The assistant's own commitment to have an answer by a date, overdue like any other. A session records a reply
// (the keeper reads no mail): it changes what the overdue list says, and never keeps, releases or re-dates anything.
// Both fields are optional, so an older store reads here, and an older keeper reads and keeps a newer one.
export type Outside = { name: string; since: string; senders: string[]; thread?: string };   // senders: "a@b.example" or "@b.example"; thread: a pointer, never matched
export type Reply = { from: string; at: string; logged: string; message: string };           // at: when it arrived; logged: the keeper's time; message: the mail's id
export const MAX_SENDERS = 10, MAX_REPLIES = 20, MAX_ADDRESS = 254;
const HOST = "(?:[a-z0-9](?:[a-z0-9-]{0,62})\\.)+[a-z0-9-]{2,63}";
const ADDRESS = new RegExp(`^[a-z0-9.!#$%&'*+/=?^_{}~-]{1,64}@${HOST}$`), SENDER_HOST = new RegExp(`^@${HOST}$`);
const okMailId = (v: unknown) => typeof v === "string" && /^[!-{}~]{1,200}$/.test(v);   // printable, no space, no |
// One mail, one id: <abc@x> and abc@x are the same mail.
export const mailId = (v: string) => v.trim().replace(/^<(.*)>$/, "$1").trim();
const okAddress = (a: unknown): a is string => typeof a === "string" && a.length <= MAX_ADDRESS && ADDRESS.test(a);
const okStamp = (t: unknown): t is string => typeof t === "string" && /^\d{4}-/.test(t) && Number.isFinite(Date.parse(t)) && new Date(t).toISOString() === t;
// The op's limits. The store's reader has its own, below, so tightening these never makes a store unreadable.
export function outsideProblem(v: any): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "outside must be {name, since, senders}";
  if (typeof v.name !== "string" || !v.name.trim() || v.name.length > 120 || cellProblem(v.name)) return "outside name must be one line of at most 120 characters";
  if (!okDay(v.since)) return "outside since must be a date, YYYY-MM-DD (the day they were asked)";
  if (!Array.isArray(v.senders) || !v.senders.length || v.senders.length > MAX_SENDERS
    || !v.senders.every((a: unknown) => okAddress(a) || (typeof a === "string" && a.length <= MAX_ADDRESS && SENDER_HOST.test(a))))
    return `outside senders must be 1 to ${MAX_SENDERS} bare addresses (a@b.example) or domains (@b.example)`;
  if (v.thread !== undefined && !okMailId(v.thread)) return "outside thread must be a mail thread's id";
  return null;
}
export function replyProblem(v: any): string | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return "a reply must be {from, at, message}";
  if (!okAddress(v.from)) return "from must be the sender's bare address (a@b.example)";
  if (!okStamp(v.at)) return "at must be when it arrived, a time with its zone";
  if (!okMailId(v.message)) return "message must be the mail's id";
  return null;
}
// The reader's own checks: shape, types and generous caps, frozen. Never loosen what an older keeper wrote, never
// tighten past it: a reply the op wouldn't take now is set aside by waitState, not a reason to refuse the store.
export const READ_TEXT = 1000, READ_SENDERS = 100, READ_REPLIES = 1000;
const readText = (v: unknown, min = 1): v is string => typeof v === "string" && v.length >= min && v.length <= READ_TEXT;
const readTime = (v: unknown) => readText(v) && Number.isFinite(Date.parse(v as string));
const waitOk = (c: any) => {
  const o = c.outside, r = c.replies;
  if (o !== undefined && !(o && typeof o === "object" && !Array.isArray(o) && readText(o.name) && okDay(o.since)
    && Array.isArray(o.senders) && o.senders.length >= 1 && o.senders.length <= READ_SENDERS && o.senders.every((a: unknown) => readText(a))
    && (o.thread === undefined || readText(o.thread)))) return false;
  return r === undefined || (o !== undefined && Array.isArray(r) && r.length <= READ_REPLIES
    && r.every((x: any) => x && typeof x === "object" && readText(x.from) && readTime(x.at) && readTime(x.logged) && readText(x.message)));
};
// Free mail and shared ticket desks: only an exact address there counts. Never part of the reader's check, since a
// longer list in a later version must not make an older store unreadable: matching ignores such a domain instead.
export const SHARED_HOSTS = ("gmail.com googlemail.com icloud.com me.com mac.com aol.com ymail.com mail.com gmx.com gmx.net proton.me "
  + "protonmail.com pm.me fastmail.com hey.com zoho.com tutanota.com yandex.com comcast.net xfinity.com verizon.net att.net "
  + "sbcglobal.net bellsouth.net cox.net charter.net spectrum.net rr.com optonline.net earthlink.net frontier.com windstream.net centurylink.net "
  + "zendesk.com freshdesk.com helpscout.net intercom-mail.com salesforce.com atlassian.net docusign.net onmicrosoft.com googlegroups.com groups.io").trim().split(/\s+/);
const sharedHost = (h: string) => /(^|\.)(yahoo|hotmail|outlook|live|msn)\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h) || SHARED_HOSTS.some((s) => h === s || h.endsWith(`.${s}`));
// Theirs: a listed address, or exactly a listed domain, never a shared one. The thread isn't enough: his own mail is in it.
export function fromOutside(from: string, o: Outside): boolean {
  const host = from.slice(from.lastIndexOf("@") + 1);
  return o.senders.includes(from) || (!sharedHost(host) && o.senders.includes(`@${host}`));
}
// The first commitment of a re-date chain (a broken chain stops where it breaks).
export function chainRoot(list: Commitment[], c: Commitment): Commitment {
  for (let n = list.length, up: Commitment | undefined; c.redates && n-- && (up = list.find((x) => x.id === c.redates)); ) c = up;
  return c;
}
// For the overdue list, from the replies that count: not one whose mail id the wait holds twice, not one from a sender
// it doesn't list, not one before they were asked (set aside, and counted as such). replied: the last one's day;
// logged: the day the keeper recorded it; late: the first was in after the date, by the later of arrival and record.
export type WaitState = { name: string; since: string; replied?: string; logged?: string; late?: boolean; setAside?: number };
export function waitState(c: Commitment, tz = "America/New_York"): WaitState | undefined {
  if (!c.outside) return undefined;
  const all = c.replies ?? [], ids = all.map((r) => mailId(r.message));
  const ok = all.filter((r, i) => ids.indexOf(ids[i]) === ids.lastIndexOf(ids[i]) && fromOutside(r.from.toLowerCase(), c.outside!)
    && dayOf(new Date(r.at), tz) >= c.outside!.since);
  const days = ok.map((r) => ({ at: dayOf(new Date(r.at), tz), logged: dayOf(new Date(r.logged), tz) })).sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
  const first = days[0], last = days[days.length - 1];
  return { name: c.outside.name, since: c.outside.since,
    ...(last ? { replied: last.at, logged: last.logged, late: (first.logged > first.at ? first.logged : first.at) > c.due } : {}),
    ...(all.length > ok.length ? { setAside: all.length - ok.length } : {}) };
}
const extraKey = (o: object, known: string) => Object.keys(o).find((k) => !known.split(" ").includes(k));

export function commitOpProblem(o: any): string | null {
  const at = `${o.op} ${o.item}`;
  if (o.op === "reply") {
    const extra = extraKey(o, "op item from at message commitment");
    if (extra) return `${at}: has a field it can't hold (${clean(extra, 30)})`;
    if (o.commitment !== undefined && !(typeof o.commitment === "string" && KID.test(o.commitment))) return `${at}: commitment names the one it answers, like K3`;
    if (typeof o.from === "string") o.from = o.from.toLowerCase();
    if (typeof o.message === "string") o.message = mailId(o.message);
    // Any time that names its zone, kept in one form; a date that isn't real is refused below.
    if (typeof o.at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(o.at) && okDay(o.at.slice(0, 10)) && Number.isFinite(Date.parse(o.at)))
      o.at = new Date(o.at).toISOString();
    const why = replyProblem(o);
    return why && `${at}: ${why}`;
  }
  if (o.op === "commit") {
    const s = o.step;
    if (!s || typeof s !== "object" || Array.isArray(s)) return `${at}: needs step, {type, text}`;
    if (s.type === "message-sent") return `${at}: a message sent can't be checked by the keeper yet (it needs the mail log, a later part); promise it as outcome-recorded, kept on his tap`;
    if (!STEP_TYPES.includes(s.type)) return `${at}: step type must be one of ${STEP_TYPES.join(", ")}`;
    if (typeof s.text !== "string" || !s.text.trim() || s.text.length > 300 || cellProblem(s.text)) return `${at}: step text must be one line of at most 300 characters`;
    for (const k of Object.keys(s)) if (!["type", "text", "gate", "question"].includes(k)) return `${at}: step has a field it can't hold (${clean(k, 30)})`;
    if (s.type === "gate-closed" ? !(typeof s.gate === "string" && ITEM.test(s.gate)) : s.gate !== undefined) return `${at}: a gate-closed step names its gate (an item id), and only it does`;
    if (s.type === "owner-answer" ? !(typeof s.question === "string" && QID.test(s.question)) : s.question !== undefined)
      return `${at}: an owner-answer step names its question (a short id like Q2), and only it does`;
    if (s.type === "owner-answer" && KID.test(s.question)) return `${at}: ${s.question} is a commitment's id, kept for his keep and release taps; name the question he is asked`;
    if (s.gate) s.gate = s.gate.toUpperCase();
    if (!okDay(o.due)) return `${at}: due must be a date, YYYY-MM-DD`;
    if (o.waits === "third-party" || o.waits === "party") return `${at}: name a third party under outside, on a commitment that waits on the assistant`;
    if (o.waits !== "owner" && o.waits !== "assistant") return `${at}: waits must be owner or assistant`;
    if (o.outside !== undefined) {
      if (Array.isArray(o.outside?.senders)) o.outside.senders = [...new Set(o.outside.senders.map((a: unknown) => typeof a === "string" ? a.toLowerCase() : a))];
      const why = outsideProblem(o.outside);
      if (why) return `${at}: ${why}`;
      const extra = extraKey(o.outside, "name since senders thread");
      if (extra) return `${at}: outside has a field it can't hold (${clean(extra, 30)})`;
      const shared = o.outside.senders.find((a: string) => a.startsWith("@") && sharedHost(a.slice(1)));
      if (shared) return `${at}: ${shared} is a mail host many people share; list their exact address there`;
      if (o.waits !== "assistant" || s.type !== "outcome-recorded") return `${at}: a wait on someone outside is the assistant's commitment to an outcome (waits assistant, outcome-recorded)`;
    }
    if (o.redates !== undefined && !(typeof o.redates === "string" && KID.test(o.redates))) return `${at}: redates names a commitment, like K3`;
    if (o.redates !== undefined && !(typeof o.reason === "string" && o.reason.trim() && o.reason.length <= 300 && !cellProblem(o.reason))) return `${at}: a re-date needs its reason, one line`;
    if (o.redates === undefined && o.reason !== undefined) return `${at}: a reason goes only with a re-date`;
    return null;
  }
  if (typeof o.commitment !== "string" || !KID.test(o.commitment)) return `${at}: needs commitment, like K3`;
  if (o.op === "commit-release") return typeof o.tap === "string" && SNOWFLAKE.test(o.tap) ? null : `${at}: needs tap, the Discord id of the ask he tapped "${RELEASE_LABEL}" on`;
  const e = o.evidence;
  if (!e || typeof e !== "object" || Array.isArray(e)) return `${at}: needs evidence`;
  if (e.type === "gate-closed") return Object.keys(e).length === 1 ? null : `${at}: gate-closed evidence is the record itself; it carries nothing`;
  if (e.type === "owner-answer" || e.type === "owner-tap")
    return typeof e.message === "string" && SNOWFLAKE.test(e.message) && Object.keys(e).length === 2 ? null : `${at}: ${e.type} evidence names the Discord id of the ask he answered`;
  if (e.type === "next-named") return `${at}: naming the next commitment doesn't keep one; it is kept on his Done tap (owner-tap)`;
  return `${at}: evidence type must be gate-closed, owner-answer or owner-tap`;
}

// His date, in his time zone: "2026-12-19".
export function dayOf(at: Date, tz = "America/New_York"): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz }).format(at);
}
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const emptyCommitments = (): Commitments => ({ format: 1, next: 1, list: [] });
// The store as written: null when it isn't one (the keeper then refuses commitment ops rather than
// start a fresh one over it). With what the keeper last saw of it, a missing store, or one with a
// lower next id or fewer commitments, is unreadable too: commitments are never dropped.
export function parseCommitments(text: string | null, seen?: StoreSeen | null): Commitments | null {
  if (text === null) return seen ? null : emptyCommitments();
  let j: any;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || j.format !== 1 || !Number.isSafeInteger(j.next) || j.next < 1 || !Array.isArray(j.list)) return null;
  for (const c of j.list) {
    if (!c || typeof c !== "object" || !KID.test(c.id) || !ITEM.test(c.item) || !okDay(c.due) || !c.step || typeof c.step.type !== "string"
      || !["owner", "assistant"].includes(c.class) || !["owner", "assistant"].includes(c.waits)
      || !["outstanding", "kept", "released"].includes(c.state) || Number.isNaN(Date.parse(c.made)) || !waitOk(c)) return null;
  }
  if (new Set(j.list.map((c: Commitment) => c.id)).size !== j.list.length) return null;
  if (seen && (j.next < seen.next || j.list.length < seen.count)) return null;
  return j as Commitments;
}
export const commitmentsText = (s: Commitments) => JSON.stringify(s, null, 2) + "\n";
export const storeWhy = (text: string | null, seen?: StoreSeen | null) =>
  text === null && seen ? `${COMMITMENTS_PATH} is missing, though it held ${seen.count} commitment(s)`
    : `${COMMITMENTS_PATH} can't be read as the keeper wrote it${seen ? ` (it last held ${seen.count} commitment(s), next K${seen.next})` : ""}`;
// A row of the Done table: the item really closed (not just gone from the open list, or named elsewhere).
// The first cell may carry the id plain, in bold ("**P12**") or as a link ("[P12](...)"), in any case.
// A blank or malformed line (no cells) is skipped, never a throw.
export function doneId(line: string | undefined): string {
  let first = (typeof line === "string" ? cells(line)[0] : undefined) ?? "";
  first = first.trim().replace(/^\*\*([^*]*)\*\*/, "$1").replace(/^\[([^\]]*)\]\([^)]*\)/, "$1").replace(/^\*\*([^*]*)\*\*/, "$1").trim();
  return (/^[^\s:]+/.exec(first)?.[0] ?? "").toUpperCase();
}
export function inDone(text: string | null, id: string): boolean {
  if (text === null || typeof id !== "string" || !id) return false;
  const d = parsePending(text), want = id.toUpperCase();
  if (d.done) for (let i = d.done.body; i < d.done.end; i++) if (doneId(d.lines[i]) === want) return true;
  return false;
}

// How many rows in Done each id has: an item closed again after it was reopened has one more.
function doneCount(text: string | null): Map<string, number> {
  const out = new Map<string, number>(), d = text === null ? null : parsePending(text);
  if (d?.done) for (let i = d.done.body; i < d.done.end; i++) { const id = doneId(d.lines[i]); if (id) out.set(id, (out.get(id) ?? 0) + 1); }
  return out;
}

// Missed: outstanding once its day has ended in his time zone (weekends count). Only the keeper computes it.
export const isOverdue = (c: Commitment, now: Date, tz = "America/New_York") => c.state === "outstanding" && dayOf(now, tz) > c.due;
export function commitmentState(c: Commitment, now: Date, tz = "America/New_York"): "outstanding" | "missed" | "kept" | "released" {
  return isOverdue(c, now, tz) ? "missed" : c.state;
}
// Section 4: the overdue count is the number of missed commitments, not of items, on open and closed
// items alike, from the record alone. Each carries its item's area (state/surface.md's Area: "dock" is Dry
// dock; "" when the item has no line there, read as his life, so a missing line never lifts the freeze).
// The order (the check-in's jq sorts the same way, checkin.sh): by due date, then his life before Dry dock,
// then the one made first (K9 before K11). The freeze (section 6) is worked out over the whole list, never
// only the three a check-in shows: on while any overdue commitment of his or Cain's sits outside Dry dock.
export type OverdueEntry = { id: string; item: string; due: string; class: Party; days: number; text: string; area: string; outside?: WaitState };
export type Overdue = { count: number; at: string; freeze: boolean; list: OverdueEntry[] };
const idNum = (id: string) => { const m = /^K(\d+)$/.exec(id); return m ? Number(m[1]) : 0; };
export function overdueOrder(a: { due: string; area: string; id: string }, b: { due: string; area: string; id: string }): number {
  if (a.due !== b.due) return a.due < b.due ? -1 : 1;
  const da = a.area === "dock" ? 1 : 0, db = b.area === "dock" ? 1 : 0;
  if (da !== db) return da - db;
  return idNum(a.id) - idNum(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
// Each item's Area from state/surface.md's text; an unreadable file gives none (every item read as his life).
export function areasOf(text: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!text) return out;
  try { for (const l of surfaceLines(text) ?? []) if (l.id) out.set(l.id.toUpperCase(), l.area); } catch { /* none */ }
  return out;
}
export function overdue(s: Commitments, now: Date, tz = "America/New_York", areas: Map<string, string> = new Map()): Overdue {
  const today = dayOf(now, tz);
  const list = s.list.filter((c) => isOverdue(c, now, tz))
    .map((c) => ({ id: c.id, item: c.item, due: c.due, class: c.class, text: c.step.text, area: areas.get(c.item.toUpperCase()) ?? "",
      ...(c.outside ? { outside: waitState(c, tz) } : {}),
      days: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${c.due}T00:00:00Z`)) / 86_400_000) }))
    .sort(overdueOrder);
  const freeze = list.some((c) => (c.class === "owner" || c.class === "assistant") && c.area !== "dock");
  return { count: list.length, at: now.toISOString(), freeze, list };
}
// The item's Next by: the earliest due date among its outstanding commitments (derived, never set).
export function nextBy(s: Commitments, item: string): string | null {
  const due = s.list.filter((c) => c.item === item && c.state === "outstanding").map((c) => c.due).sort();
  return due[0] ?? null;
}

// The link's own records (/data/link/state.json and its second copy; read in main.ts the way the
// surface feed reads them, feed/core.ts linkRead). Only its messages are used.
export type LinkRecords = { messages: Record<string, any> } | null;
const snowTime = (id: string) => Number((BigInt(id) >> 22n) + 1420070400000n);
// His answer to one of Cain's asks about this commitment's item, as the link recorded it: answered by
// his tap (the label he tapped) or in a message of his the link checked (words). The ask must have gone
// out after the commitment was made. Every rule is the link's record, never Cain's account of it.
export type Answer = { ok: true; via: "tap" | "words"; label?: string } | { why: string; retry?: boolean };
function linkAnswer(link: LinkRecords, id: string, c: Commitment, o: { tap: boolean; label?: string; question: string }): Answer {
  if (!link) return { why: "the link's records can't be read now, so his answer can't be checked; send it again in a minute", retry: true };
  const m = link.messages[id];
  if (!m || typeof m !== "object") return { why: `the link has no record of message ${id}` };
  if (m.kind !== "ask") return { why: `message ${id} isn't one of Cain's asks` };
  if (String(m.item ?? "").toUpperCase() !== c.item) return { why: `that ask is about ${clean(m.item ?? "no item", 20)}, not ${c.item}` };
  // Bound to its own ask: exactly the question the commitment names. An ask whose question is a
  // commitment's id carries a keep or release tap for that commitment, never an answer for another.
  if (!o.tap && typeof m.question === "string" && KID.test(m.question)) return { why: `that ask is ${clean(m.question, 12)}'s keep or release tap, not his answer to a question` };
  if (m.question !== o.question) return { why: `that ask isn't question ${o.question} (${c.id} is about it)` };
  if (m.outcome !== "answered") return { why: "the link has no answer of his recorded on that ask" };
  const posted = typeof m.posted === "number" ? m.posted : snowTime(id);
  if (!(posted >= Date.parse(c.made))) return { why: `that ask went out before ${c.id} was made` };
  if (m.words === true) {
    if (o.tap) return { why: "he answered that ask in words; this needs his tap" };
    return { ok: true, via: "words" };
  }
  if (typeof m.label !== "string") return { why: "the link has no answer of his recorded on that ask" };
  if (o.label !== undefined && m.label !== o.label) return { why: `he tapped "${clean(m.label, 40)}", not "${o.label}"` };
  return { ok: true, via: "tap", label: m.label };
}
// A Discord message already counted for a commitment counts for no other.
const usedMessage = (s: Commitments, id: string) => s.list.find((c) =>
  c.released?.message === id || (c.kept && "message" in c.kept.evidence && c.kept.evidence.message === id));

// ---- The migration's dry run (section 8): what it would write, written nowhere ----
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// The first date a row names in its Next step, Waits for or Done when ("Dec 20", "December 20",
// "2026-12-20"), the year the one that puts it nearest today.
export function rowDate(cellsText: string[], today: string): { due: string; said: string } | null {
  for (const t of cellsText) {
    const iso = /\b(\d{4}-\d\d-\d\d)\b/.exec(t);
    if (iso && okDay(iso[1])) return { due: iso[1], said: iso[1] };
    const m = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(t);
    if (!m) continue;
    const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, d = Number(m[2]);
    const y = Number(today.slice(0, 4));
    const near = [y - 1, y, y + 1].map((yy) => `${yy}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`).filter(okDay)
      .sort((a, b) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today)));
    if (near.length) return { due: near[0], said: m[0] };
  }
  return null;
}
// The owner's role as the record names it in a row's Who cell ("Dane", "owner", "Dane (Ship)").
export const OWNER_ROLE = /^\s*(dane|owner)\b/i;
export function waitsOnOwner(who: string, next = "", waitsFor = ""): boolean {
  if (OWNER_ROLE.test(who ?? "")) return true;
  return /\b(dane|owner)\b|waiting on (him|his)\b|\bhis (tap|go|answer|ship)\b/i.test(`${next ?? ""} ${waitsFor ?? ""}`);
}
export type MigrationLine = { item: string; commitment: Omit<Commitment, "id" | "made" | "by" | "state"> & { state: "outstanding" | "missed" };
  date: string; triage: boolean; note?: string };
export function migrationDryRun(pending: string | null, s: Commitments, now: Date, tz = "America/New_York"): { lines: MigrationLine[]; skipped: string[] } {
  const today = dayOf(now, tz), lines: MigrationLine[] = [], skipped: string[] = [];
  if (pending === null) return { lines, skipped };
  const d = parsePending(pending);
  if (!d.open) return { lines, skipped };
  const cols = columns(d), open = openRows(pending);
  const cell = (cs: string[], name: string) => cs[cols.indexOf(name)] ?? "";
  for (let i = d.open.body; i < d.open.end; i++) {
    const cs = cells(d.lines[i]), id = (cs[0] ?? "").toUpperCase();
    if (!id) continue;
    if (s.list.some((c) => c.item === id)) { skipped.push(id); continue; }
    const next = cell(cs, "Next step"), waitsFor = cell(cs, "Waits for"), who = cell(cs, "Who");
    // Section 8: its class from who the item waits on at migration: the owner when its Who cell names the
    // owner's role, or its Next step or Waits for says it waits on him.
    const owner = waitsOnOwner(who, next, waitsFor);
    // Its gate: a word of Waits for in the record's item id form that is another open row now.
    const gate = waitsFor.split(/[\s,;:()]+/).map((w) => w.replace(/[.!?]+$/, "").toUpperCase())
      .find((w) => w !== id && ITEM.test(w) && /\d/.test(w) && open.has(w));
    const found = rowDate([next, waitsFor, cell(cs, "Done when")], today);
    const due = found?.due ?? addDays(today, FIRST_DATE_DAYS);
    const step: StepIn = gate ? { type: "gate-closed", text: clean(next || `${gate} closes`, 300), gate }
      : owner ? { type: "owner-answer", text: clean(next || "his answer", 300) }
      : { type: "outcome-recorded", text: clean(next || cell(cs, "Item") || id, 300) };
    const waits: Party = step.type === "owner-answer" ? "owner" : "assistant";
    const notes: string[] = [];
    // An owner answer is bound to its own question, which the row doesn't name: the migration asks it.
    if (step.type === "owner-answer") notes.push("waits on his answer: its question is named when the migration asks it");
    if (!found) notes.push(`no date: due in ${FIRST_DATE_DAYS} days, listed in triage`);
    else if (due < today) notes.push("its date has passed: counts as missed from the migration");
    else if (due > addDays(today, FIRST_DATE_DAYS)) notes.push(`past the ${FIRST_DATE_DAYS}-day bound, kept as its original date`);
    lines.push({ item: id, commitment: { item: id, step, due, waits, class: waits, state: due < today ? "missed" : "outstanding" },
      date: found ? `from "${found.said}"` : "none", triage: !found || due < today || step.type === "owner-answer", ...(notes.length ? { note: notes.join("; ") } : {}) });
  }
  return { lines, skipped };
}

// ---- The plan ----

export type PlanContext = {
  at: Date;               // the cycle's clock: taken/renewed stamps, expiry, dates
  holds?: Holds;          // the keeper's own copy
  downtime?: Downtime;    // keeper downtime, which doesn't count toward a hold's idle day
  tz?: string;            // for the dates written in the open list
  link?: LinkRecords;     // the link's records, for his answers and taps (commitments); null: unreadable
  relink?: () => LinkRecords;   // read the link's records again (a tap logged after the round's read)
  storeSeen?: StoreSeen | null; // what the keeper last saw of the commitments store (its /data state)
  before?: (id: string) => Outcome | undefined;   // the logged outcome of an earlier request
  undone?: (id: string) => boolean;   // that tap was taken back
  keyed?: boolean;        // main.ts: this inbox request is from the stall check and carries its good mark (stallMark)
};
// The nightly stall check (build-and-ship design, section 8) runs outside every session, so it can't
// wait for a holder. It alone may change a row someone else holds, and only this much: the one edit
// it makes when a dated or item wait has come due (the reopen form below), in a request that first
// expects that row's hash, once per row per request, never when either cell speaks of an approval, a
// hold or a go-ahead, and never clearing a wait on another item unless the same request first expects
// that item done.
//
// The lend is bound to a key only the stall check holds. A request's from is taken as said, and the
// inbox is shared by every laptop session and the owner's page, so the name alone proves nothing: the lend
// is given only when main.ts finds the request's mark good (stallMark) and plans it with keyed set. A
// request that writes that from value without a good mark is planned as any other sender's.
export const STALL = "laptop:stall-check";
// Fail closed: anywhere in Waits for or Next step, any case, at a word boundary. Accepts false refusals.
export const NEVER = /\b(approv|hold|go-ahead)/i;
// The waits the stall check reopens, as its own AFTER_DATE and AFTER_ITEMS read them (stall_check.py):
// "after 2026-12-21", "after Dec 21", "after Dec 21, 2026", "after P33", "after P33, P40 and D2".
// Any other wait is never lent, whatever words it holds.
const S_MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const S_DATE = `(?:\\d{4}-\\d\\d-\\d\\d|${S_MONTH}\\.? \\d{1,2}(?:,? \\d{4})?)`;
const S_ITEM = "[A-Za-z]{1,8}\\d{1,6}";
const S_JOIN = "(?:, | and | \\+ )";
const AFTER_DATE = new RegExp(`^after (${S_DATE})\\.?$`, "i");
const AFTER_ITEMS = new RegExp(`^after (${S_ITEM}(?:${S_JOIN}${S_ITEM})*)\\.?$`, "i");
export const SAFE_WAIT = { test: (w: string) => AFTER_DATE.test(w) || AFTER_ITEMS.test(w) };
// The Next step it writes: "Reopened <its date>: <why>." then, when the row had one, a space and the step
// as it stood, word for word.
const REOPENED = /^Reopened (\d{4}-\d\d-\d\d): ([^|]{1,300})\.$/;

// A day as the open list writes it, read by the keeper's own rules: "2026-12-21", or "Dec 21",
// "Dec 21, 2026". With no year: the latest such day not after today (past, for a row's Since), else the
// first real one on or after since, counted from since's own year (so a Since years back still gives its
// first such day, and Feb 29 its next leap year). With no year and no since: null, never a guess from
// today. null too when it isn't a real day.
const DAY_WORDS = new RegExp(`^(${S_MONTH})\\.? (\\d{1,2})(?:,? (\\d{4}))?$`, "i");
function realDay(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}
const dayGap = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`));
// A day written with no year ("Dec 21"): it can be placed only against a known day.
export const yearless = (text: string) => { const m = DAY_WORDS.exec(text.trim()); return !!m && !m[3]; };
export function readDay(text: string, today: string, since: string | null = null, past = false): string | null {
  const s = text.trim(), iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  if (iso) return realDay(+iso[1], +iso[2], +iso[3]);
  const m = DAY_WORDS.exec(s);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, d = +m[2];
  if (m[3]) return realDay(+m[3], mo, d);
  // Eight years reach the next Feb 29 from any year (1896 to 1904 is the longest gap).
  if (past) {
    const y = +today.slice(0, 4);
    for (let n = y; n >= y - 8; n--) { const x = realDay(n, mo, d); if (x && x <= today) return x; }
    return null;
  }
  if (!since) return null;
  const y = +since.slice(0, 4);
  for (let n = y; n <= y + 8; n++) { const x = realDay(n, mo, d); if (x && x >= since) return x; }
  return null;
}
const LENDABLE = ["Waits for", "Next step"];

// The stall check's mark: the request file as it wrote it (json.dumps, indent 1), then before its closing
// brace one more member, ,\n "mark": "v1:<hex>", where hex is HMAC-SHA256 under its key of MARK_CONTEXT, a
// new line and the file's text without that member (ending "\n}"). Signed as bytes, so nothing is
// re-serialized: Python and the keeper hash the same text. "none": no mark member at the end; "bad": a
// mark that doesn't match, an empty key, or a request id that isn't one of its own from the last 36 hours
// (stall-YYYYMMDDTHHMMSS-NNN, UTC), so an old marked file can't be sent again under a new name.
// The HMAC key is the key file's 64-character hex text itself, as its 64 ASCII bytes (line ending and
// spaces trimmed), never the 32 bytes it decodes to: the check must use the secret's text the same way.
// The test vector both sides check is in tests/expect.test.ts ("the same bytes and key").
export const MARK_CONTEXT = "harness-stall-check-v1";
// Its request ids: no other request may use one (main.ts), so none can be spent before the check sends it.
export const STALL_ID = /^stall-\d{8}T\d{6}-\d{3}$/;
const MARKED = /^([\s\S]*),\n "mark": "v1:([0-9a-f]{64})"\n\}\n?$/;
export const MARK_WINDOW_MS = 36 * 3_600_000;
export function stallMark(file: string, key: string, id: string, at: Date): "none" | "good" | "bad" {
  const m = MARKED.exec(file);
  if (!m) return /"mark"\s*:/.test(file) ? "bad" : "none";
  const k = key.trim();
  if (!k) return "bad";
  const want = createHmac("sha256", k).update(`${MARK_CONTEXT}\n${m[1]}\n}`, "utf8").digest();
  const got = Buffer.from(m[2], "hex");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return "bad";
  const t = /^stall-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)-\d{3}$/.exec(id);
  if (!t) return "bad";
  const when = Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +t[6]);
  return when <= at.getTime() + 10 * 60_000 && at.getTime() - when <= MARK_WINDOW_MS ? "good" : "bad";
}
// Words in a Waits for that may name another item (P33, d2): any word with a letter and a digit.
// A word that is no item at all can't be expected done, so it refuses too: false refusals, never a
// cleared dependency.
export function namedItems(waits: string, self: string): string[] {
  const out = new Set<string>();
  for (const w of waits.match(/[A-Za-z0-9][A-Za-z0-9._-]*/g) ?? []) {
    const id = w.replace(/[._-]+$/, "").toUpperCase();
    if (/[A-Z]/.test(id) && /[0-9]/.test(id) && id !== self.toUpperCase()) out.add(id);
  }
  return [...out];
}
// Why the stall check may not be lent this row, or null when it may. Only for that sender, with the
// lend on, on a row someone else holds.
function lendProblem(o: { item: string; base: string; set: Record<string, string> }, expected: string | undefined,
  done: Set<string>, already: boolean, pending: string | null, today: string): string | null {
  if (already) return "one change of a lent row a request";
  const keys = Object.keys(o.set);
  if (!keys.every((k) => LENDABLE.includes(k)) || keys.length !== 2) return "only its reopen: Waits for emptied and Next step prefixed";
  if (expected !== o.base) return "no expect of the row's hash, equal to the op's base, before it";
  const waits = openCell(pending, o.item, "Waits for"), next = openCell(pending, o.item, "Next step");
  if (waits === null || next === null || openAnyCase(pending, o.item).length !== 1) return "its row can't be read safely";
  if (NEVER.test(waits) || NEVER.test(next)) return "its Waits for or Next step speaks of an approval, a hold or a go-ahead";
  // The reopen form, exactly: the wait emptied, a real day near today, a reason, the old step word for word.
  const step = o.set["Next step"], kept = next.trim();
  const head = kept ? (step.endsWith(`. ${kept}`) ? step.slice(0, step.length - kept.length - 1) : "") : step;
  const r = REOPENED.exec(head);
  if (o.set["Waits for"] !== "" || !r) return "only its reopen: Waits for emptied and Next step prefixed";
  if (!realDay(+r[1].slice(0, 4), +r[1].slice(5, 7), +r[1].slice(8)) || dayGap(r[1], today) > 86_400_000) return `its reopen is dated ${r[1]}, not today`;
  if (NEVER.test(r[2])) return "its reopen's reason speaks of an approval, a hold or a go-ahead";
  // Only a wait it reopens, and only once it has come: the keeper reads the wait itself.
  const w = waits.trim(), byDate = AFTER_DATE.exec(w), byItems = AFTER_ITEMS.exec(w);
  if (byDate) {
    // A day with no year is placed only from the row's own Since, never from today's year.
    const sinceCell = openCell(pending, o.item, "Since");
    const since = sinceCell === null || !sinceCell.trim() ? null : readDay(sinceCell, today, null, true);
    if (yearless(byDate[1]) && !since) return "its wait's day can't be placed without Since";
    const day = readDay(byDate[1], today, since);
    if (!day || day > today) return `its wait's day ${day ? `(${day}) hasn't come` : "can't be read"}`;
  } else if (byItems) {
    const ids = byItems[1].split(new RegExp(S_JOIN, "i")).map((x) => x.toUpperCase());
    if (ids.includes(o.item.toUpperCase())) return "its wait names the item itself";
    for (const id of ids)
      if (!done.has(id) || openAnyCase(pending, id).length || !inDone(pending, id))
        return `its wait names ${id}, and no expect earlier in the request holds that ${id} is done`;
  } else return "its Waits for isn't a wait the stall check reopens (after a date, or after named items)";
  return null;
}

// lent: held rows the stall check changed under the rule above, each with its holder (main.ts tells Cain of his).
export type Plan =
  | { state: "ok"; writes: Map<string, string | null>; holds: Holds; holdsChanged: boolean; lent?: { item: string; holder: string }[]; owed?: Owed; things?: Owed; made?: string[]; unmarked?: string[]; note?: string; tapped?: Tapped; tell?: string }
  | { state: "conflict" | "rejected" | "refused" | "waiting"; reason: string };

// Checks a change against the record and returns the files to write, or why not.
// "conflict" means the record moved on since the writer read it: Cain redoes it.
// "rejected" means the change breaks a rule: it would never be right.
// "refused" means someone else holds the item it touches.
// "waiting" means a take arrived while one of Cain's jobs holds the item: the
// keeper keeps it and plans it again when the job's hold ends.
export function plan(req: Request, tree: Tree, ctx: PlanContext): Plan {
  const at = ctx.at, iso = at.toISOString(), downtime = ctx.downtime ?? [];
  const sender = req.from;
  // An expired hold is as good as gone.
  const holds: Holds = {};
  for (const [k, h] of Object.entries(ctx.holds ?? {}))
    if (!expired(h, at, downtime)) holds[k] = { ...h, branches: [...h.branches] };
  const writes = new Map<string, string | null>();   // null = delete
  const current = (p: string) => writes.has(p) ? writes.get(p)! : tree.read(p);
  const touched = new Set<string>();   // the sender's own held rows it changed: renewed
  let explicit = false;                // a take, pass, release or renew went through
  let wait: string | null = null;
  const refused = (reason: string): Plan => ({ state: "refused", reason });
  const rejected = (reason: string): Plan => ({ state: "rejected", reason });
  const conflict = (reason: string): Plan => ({ state: "conflict", reason });
  const heldBy = (id: string) => `${id} is held by ${holds[id].holder}${holds[id].job ? ` (a job: ${holds[id].job})` : ""}`;
  // Any change to the open list is checked row by row: a row someone else holds is
  // theirs, and an open row nobody holds is Cain's, so anyone else takes it before
  // changing it (a new row is anyone's to add). Every such row is named, so a writer
  // can leave them all out at once.
  const rowsOk = (before: string | null, after: string | null, lend?: string): string | null => {
    const theirs: string[] = [], was = openRows(before);
    for (const id of changedRows(before, after)) {
      const h = holds[id];
      if (h) {
        if (h.holder === sender) touched.add(id);
        else if (id !== lend) theirs.push(heldBy(id));
      } else if (sender !== "cain" && was.has(id)) theirs.push(`${id} is Cain's (nobody holds it); take it first`);
    }
    return theirs.length ? theirs.join("; ") : null;
  };

  const tz = ctx.tz ?? "America/New_York";
  let store: Commitments | null | undefined;          // state/commitments.json, read once a request needs it
  const readStore = () => parseCommitments(tree.read(COMMITMENTS_PATH), ctx.storeSeen);
  const released = new Set<string>();                 // items with a commitment his tap released in this request
  const expected = new Map<string, string>();        // row hashes an expect op of this request has checked
  const expectedDone = new Set<string>();             // items an expect op of this request found done
  const lendOn = ctx.keyed === true;
  const lentOnce = new Set<string>();                 // rows lent once in this request: never again in it
  const lent: { item: string; holder: string }[] = [];
  const gates: { c: string; item: string; gate: string }[] = [];   // gate-closed evidence used here, judged on the final record
  // Every item open at any point while this request is planned: rows it added or reopened included.
  // The original open rows, parsed once for the whole plan.
  const origOpen = openRows(tree.read(PENDING_PATH));
  const everOpen = new Set<string>(origOpen.keys());
  const sawOpen = () => { for (const k of openRows(current(PENDING_PATH)).keys()) everOpen.add(k); };
  // His answer or tap, from the link's records; read once more before refusing, since a tap logged
  // after the round's read is a reason to look again, not to refuse.
  let link: LinkRecords = ctx.link ?? null, reread = false;
  const answer = (msg: string, c: Commitment, o: { tap: boolean; label?: string; question: string }): Answer => {
    const a = linkAnswer(link, msg, c, o);
    if (!("why" in a) || reread || !ctx.relink) return a;
    reread = true;
    link = ctx.relink();
    return linkAnswer(link, msg, c, o);
  };

  // A tap on his site: first its row (./site.ts), then its thing op below.
  const tap = sender === SITE ? (req.ops as unknown as SiteOp[])[0] : null;
  let moved: SiteRows = {}, change: { op: ThingOp; was: Record<string, unknown> } | undefined;
  if (tap) {
    const text = tree.read(LIFE_PATH), life = text === null ? { fault: NO_LIFE } : readLife(text, at), first = tap.undoes ? ctx.before?.(tap.undoes) : undefined;
    if (first?.tapped && ctx.undone?.(tap.undoes!)) return conflict(`thing ${tap.item}: that tap was taken back already`);
    const c = life.list ? siteChange(tap, life.list, first?.tapped, at) : { rejected: `${LIFE_PATH}: ${life.fault}` };
    if ("rejected" in c) return rejected(c.rejected);
    if ("conflict" in c) return conflict(c.conflict);
    change = c;
    explicit = true;                                  // none of the choices: nothing to write, and Cain hears of it
    moved = siteRows(tap, c.op.set, req.id, first, tree.read(PENDING_PATH), tree.read(LATER_FILE), holds, readStore(), at, tz, c.was);
    if (moved.pending !== undefined) writes.set(PENDING_PATH, moved.pending);
    if (moved.later !== undefined) writes.set(LATER_FILE, moved.later);
    const np = notesPath(tap.item);
    if (moved.note && !tree.isDir?.(np)) writes.set(np, addNote(current(np), tap.item, iso, sender, moved.note));
    for (const [p, w] of writes) if (Buffer.byteLength(w!) > MAX_BYTES) return rejected(`${p}: over ${MAX_BYTES / 1000} KB; split it into topics`);
    sawOpen();
  }

  for (const o of req.ops ?? []) {
    if (o.op === "take" || o.op === "pass" || o.op === "release" || o.op === "renew") {
      if (!isHolder(sender)) return rejected(`${o.op} needs a sender of cain or laptop:<session id>`);
      const id = o.item, h = holds[id];
      if (o.op === "take") {
        if (o.job !== undefined && sender !== "cain") return rejected("only Cain's own jobs are marked job");
        if (!h && !itemKnown(current(PENDING_PATH), id)) return rejected(`${id} isn't an item in the record; add its row first (row-add), then take it`);
        const branches = o.branches ?? [];
        let carried: string[] = [];
        if (h && h.holder === sender) {
          carried = h.branches;   // its own hold again: a renewal, and any new branches
        } else if (h && h.job) {
          // One of Cain's jobs is running on it: wait until it ends, then the take
          // is planned again as if the item were free (checked that way now too).
          wait ??= `${heldBy(id)}; this take waits until the job's hold ends`;
        } else if (h && !citesDane(o.for)) {
          return refused(heldBy(id));
        } else if (h) {
          carried = h.branches;   // Dane's word moves the hold, with its branches
        }
        for (const b of branches) for (const [k, other] of Object.entries(holds))
          if (k !== id && other.branches.includes(b)) return refused(`branch ${b} is already held, with ${k} (by ${other.holder})`);
        const job = o.job !== undefined ? clean(o.job, 80) : h && h.holder === sender ? h.job : undefined;
        holds[id] = {
          holder: sender, for: h && h.holder === sender ? h.for : clean(o.for, 300), branches: union(carried, branches),
          ...(job ? { job } : {}),
          taken: h && h.holder === sender ? h.taken : iso, renewed: iso,
        };
      } else {
        if (!h) return rejected(`${id} isn't held; nothing to ${o.op}`);
        if (h.holder !== sender) return refused(heldBy(id));
        if (o.op === "renew") {
          // Only the hold as it stands is renewed: one that moved or ended is never taken back.
          holds[id] = { ...h, renewed: iso };
        } else if (o.op === "pass") {
          if (o.to === sender) return rejected(`${id} is already yours`);
          // Atomic: the hold and its branches move in one step. A job's mark stays behind.
          holds[id] = { holder: o.to, for: h.for, branches: [...h.branches], taken: iso, renewed: iso };
          touched.delete(id);
        } else {
          delete holds[id];
          touched.delete(id);
        }
      }
      explicit = true;
      continue;
    }

    if (o.op === "expect") {
      // Read against the record as the ops before it in this request leave it. It writes nothing.
      // IDs are matched in any case, so a row that differs only in case never slips past a check.
      const id = o.item, pend = current(PENDING_PATH), rows = openAnyCase(pend, id);
      if (o.state === "done") {
        if (rows.length || !inDone(pend, id)) return conflict(`expect ${id}: it isn't in Done`);
        expectedDone.add(id);
        continue;
      }
      if (rows.length > 1) return conflict(`expect ${id}: more than one open row has that id (in any case)`);
      if (o.hash === undefined) {
        if (!rows.length) return conflict(`expect ${id}: it isn't open`);
      } else {
        if (!rows.length) return conflict(`expect ${id}: it isn't an open row in ${PENDING_PATH}`);
        if (rowHash(rows[0]) !== o.hash) return conflict(`expect ${id}: its row changed since it was read`);
        expected.set(id, o.hash);
      }
      continue;
    }

    if (o.op === "note") {
      // His words always land: anyone files a note on any item, held or free, and its
      // holder reads it before changing the item. Only this op writes the file.
      const id = o.item, p = notesPath(id);
      if (!holds[id] && !itemKnown(current(PENDING_PATH), id)) return rejected(`${id} isn't an item in the record`);
      if (tree.isDir?.(p)) return rejected(`${p}: is a folder`);
      writes.set(p, addNote(current(p), id, iso, sender, o.text));
      if (holds[id]?.holder === sender) touched.add(id);
      continue;
    }

    if (o.op === "commit" || o.op === "keep" || o.op === "commit-release" || o.op === "reply") {
      const id = o.item, h = holds[id];
      if (h && h.holder !== sender) return refused(heldBy(id));
      const pend = current(PENDING_PATH);
      const pendOpen = openRows(pend), open = pendOpen.has(id);
      if (!h && open && sender !== "cain") return refused(`${id} is Cain's (nobody holds it); take it first`);
      if (store === undefined) store = readStore();
      if (store === null) return rejected(`${storeWhy(tree.read(COMMITMENTS_PATH), ctx.storeSeen)}; nothing is changed until it can be read`);
      const s = store;
      if (h) touched.add(id);
      if (o.op === "commit") {
        if (!open) return conflict(`${id} isn't an open row in ${PENDING_PATH}; a commitment is made only on an open item`);
        const today = dayOf(at, tz);
        if (o.due < today) return rejected(`commit ${id}: due ${o.due} has already passed`);
        if (o.outside && o.outside.since > today) return rejected(`commit ${id}: they can't have been asked on ${o.outside.since}, a day still to come`);
        const plain = addDays(today, FIRST_DATE_DAYS), asked = o.outside ? addDays(o.outside.since, OUTSIDE_DATE_DAYS) : plain;
        if (o.due > plain && o.due > asked) return rejected(asked > plain ? `commit ${id}: due ${asked} at the latest, ${OUTSIDE_DATE_DAYS} days from the day they were asked`
          : `commit ${id}: due at most ${FIRST_DATE_DAYS} days out (${plain}); promise the next step, not the finish`);
        if (o.waits === "owner" && o.step.type !== "owner-answer") return rejected(`commit ${id}: a commitment waiting on the owner is his answer (owner-answer)`);
        if (o.waits === "assistant" && o.step.type === "owner-answer") return rejected(`commit ${id}: an owner answer waits on the owner`);
        if (o.step.type === "gate-closed" && (o.step.gate === id || !pendOpen.has(o.step.gate!)))
          return rejected(`commit ${id}: its gate ${o.step.gate} isn't another open item in the record`);
        if (o.redates !== undefined) {
          const was = s.list.find((c) => c.id === o.redates);
          if (!was || was.item !== id) return rejected(`commit ${id}: ${o.redates} isn't a commitment of ${id}`);
          if (was.state !== "outstanding") return rejected(`commit ${id}: ${o.redates} is ${was.state}; only an outstanding commitment is re-dated`);
          // A re-date never moves the asked day, at any step back, whoever it names: a new party is a fresh commit.
          let first: Commitment | undefined;
          for (let c: Commitment | undefined = was, n = s.list.length; o.outside && c && n--; c = s.list.find((x) => x.id === c!.redates))
            if (c.outside && (!first || c.outside.since <= first.outside!.since)) first = c;
          if (first && o.outside.since !== first.outside!.since)
            return rejected(`commit ${id}: ${first.id} says they were asked on ${first.outside!.since}; a re-date keeps that day (to wait on someone new, make a fresh commitment)`);
        }
        const step: StepIn = { type: o.step.type, text: o.step.text.trim(), ...(o.step.gate ? { gate: o.step.gate } : {}), ...(o.step.question ? { question: o.step.question } : {}) };
        // A re-date is a new commitment: the one it follows stays outstanding, with its date, until kept or released.
        s.list.push({ id: `K${s.next}`, item: id, step, due: o.due, waits: o.waits, class: o.waits, made: iso, by: clean(sender, 80), state: "outstanding",
          ...(o.outside ? { outside: { ...o.outside, name: o.outside.name.trim() } } : {}),
          // The replies of the one it replaces come with it, as they were: the same mails, not new ones.
          ...(o.outside && o.redates ? (({ replies }) => replies?.length ? { replies: replies.map((r) => ({ ...r })) } : {})(s.list.find((c) => c.id === o.redates)!) : {}),
          ...(o.redates ? { redates: o.redates, reason: o.reason!.trim() } : {}) });
        s.next++;
      } else if (o.op === "reply") {
        // One mail is recorded once in the whole store: a replay is refused, and so is its id with another sender or time.
        if (Date.parse(o.at) > at.getTime()) return rejected(`reply ${id}: ${o.at} is still to come`);
        const seen = s.list.flatMap((c) => (c.replies ?? []).map((r) => ({ c, r }))).find(({ r }) => mailId(r.message) === o.message);
        if (seen) return rejected(seen.r.from.toLowerCase() === o.from && Date.parse(seen.r.at) === Date.parse(o.at) ? `reply ${id}: already recorded (on ${seen.c.id})`
          : `reply ${id}: that mail is already recorded on ${seen.c.id} from another sender or time, so this isn't it`);
        const waits = s.list.filter((c) => c.item === id && c.state === "outstanding" && c.outside);
        if (!waits.length) return rejected(`reply ${id}: it holds no open wait on anyone outside`);
        // It answers one wait and its own re-dates. Where two could match, anywhere in the store, it must name its commitment.
        const fits = (c: Commitment) => c.state === "outstanding" && !!c.outside && fromOutside(o.from, c.outside) && dayOf(new Date(o.at), tz) >= c.outside.since;
        const theirs = s.list.filter(fits);
        if (!theirs.some((c) => c.item === id)) return rejected(`reply ${id}: ${o.from} isn't a sender its waits name (${clean(waits.map((c) => `${c.id}: ${c.outside!.senders.join(", ")}`).join("; "), 300)}), or it came before they were asked`);
        const roots = [...new Set(theirs.map((c) => chainRoot(s.list, c)))];
        const named = o.commitment && theirs.find((c) => c.id === o.commitment);
        if (o.commitment && (!named || named.item !== id)) return rejected(`reply ${id}: ${o.commitment} isn't an open wait of ${id} that ${o.from} answers (${clean(theirs.map((c) => `${c.item} ${c.id}`).join(", "), 200)})`);
        if (!named && roots.length > 1) return rejected(`reply ${id}: it could answer more than one wait; name the commitment it answers (${clean(theirs.map((c) => `${c.item} ${c.id}`).join(", "), 200)})`);
        const root = chainRoot(s.list, named || theirs[0]);
        const fresh = theirs.filter((c) => c.item === id && chainRoot(s.list, c) === root);
        const full = fresh.find((c) => (c.replies ?? []).length >= MAX_REPLIES);
        if (full) return rejected(`reply ${id}: ${full.id} already holds ${MAX_REPLIES} replies, so it is recorded on none; act on those`);
        for (const c of fresh) c.replies = [...(c.replies ?? []), { from: o.from, at: o.at, logged: iso, message: o.message }];
      } else {
        const c = s.list.find((x) => x.id === o.commitment);
        if (!c || c.item !== id) return rejected(`${o.op} ${id}: ${o.commitment} isn't a commitment of ${id}`);
        if (c.state !== "outstanding") return rejected(`${o.op} ${id}: ${c.id} is already ${c.state}`);
        if (o.op === "commit-release") {
          // His tap alone releases: on Cain's ask about this item, question the commitment's id, his "Release it".
          const used = usedMessage(s, o.tap);
          if (used) return rejected(`commit-release ${id}: that tap already counted for ${used.id}`);
          const a = answer(o.tap, c, { tap: true, label: RELEASE_LABEL, question: c.id });
          if ("why" in a) return a.retry ? conflict(`commit-release ${id}: ${a.why}`) : rejected(`commit-release ${id}: ${a.why}`);
          c.state = "released";
          c.released = { at: iso, message: o.tap };
          released.add(id);
        } else {
          const e = o.evidence;
          let ev: Evidence;
          // The keeper's "name the next step" is kept like an outcome: only on his Done tap.
          const want = ({ "gate-closed": "gate-closed", "owner-answer": "owner-answer", "outcome-recorded": "owner-tap", "next-named": "owner-tap" } as Record<string, string>)[c.step.type];
          if (e.type !== want) return rejected(`keep ${id}: ${c.id} promised ${c.step.type}, kept only with ${want ?? "no"} evidence`);
          if (e.type === "gate-closed") {
            const g = c.step.gate!;
            if (pendOpen.has(g) || !inDone(pend, g)) return rejected(`keep ${id}: its gate ${g} isn't closed in the record (a row in Done)`);
            gates.push({ c: c.id, item: id, gate: g });
            ev = { type: "gate-closed", gate: g };
          } else {
            if (e.type === "owner-answer" && !c.step.question) return rejected(`keep ${id}: ${c.id} names no question, so no answer is bound to it; re-date it with its question`);
            const used = usedMessage(s, e.message);
            if (used) return rejected(`keep ${id}: that answer already counted for ${used.id}`);
            const a = e.type === "owner-answer"
              ? answer(e.message, c, { tap: false, question: c.step.question! })
              : answer(e.message, c, { tap: true, label: DONE_LABEL, question: c.id });
            if ("why" in a) return a.retry ? conflict(`keep ${id}: ${a.why}`) : rejected(`keep ${id}: ${a.why}`);
            ev = e.type === "owner-answer" ? { type: "owner-answer", message: e.message, via: a.via, ...(a.label ? { label: a.label } : {}) }
              : { type: "owner-tap", message: e.message, label: a.label! };
          }
          c.state = "kept";
          c.kept = { at: iso, evidence: ev, late: isOverdue({ ...c, state: "outstanding" }, at, tz) };
        }
      }
      writes.set(COMMITMENTS_PATH, commitmentsText(s));
      sawOpen();
      continue;
    }

    if (o.op === "row" || o.op === "row-add" || o.op === "row-close") {
      const id = o.item, h = holds[id];
      const before = current(PENDING_PATH);
      let lend = false;
      if (h && h.holder !== sender) {
        const why = lendOn && sender === STALL
          ? (o.op === "row" ? lendProblem(o, expected.get(id), expectedDone, lentOnce.has(id), before, dayOf(at, ctx.tz)) : `only a row op`)
          : "";
        if (why !== null) return refused(why ? `${heldBy(id)}; not lent to the stall check: ${why}` : heldBy(id));
        lend = true;
        lentOnce.add(id);
      }
      if (before === null) return rejected(`${PENDING_PATH} doesn't exist`);
      const e = o.op === "row" ? editRow(before, id, o.base, o.set)
        : o.op === "row-add" ? addRow(before, id, o.cells, shortDate(at, ctx.tz))
        : closeRow(before, id, o.evidence, shortDate(at, ctx.tz));
      if ("conflict" in e) return conflict(e.conflict);
      if ("rejected" in e) return rejected(e.rejected);
      const why = rowsOk(before, e.text, lend ? id : undefined);
      if (why) return refused(why);
      if (lend && e.text !== before) {
        // Every lent row gets a note for its holder, whoever holds it, through the notes channel.
        lent.push({ item: id, holder: h!.holder });
        const np = notesPath(id);
        if (tree.isDir?.(np)) return rejected(`${np}: is a folder`);
        writes.set(np, addNote(current(np), id, iso, sender,
          `The nightly stall check changed this row (request ${clean(req.id, 80)}): it set Waits for or Next step, nothing else. Read the row again before your next step on it.`));
      }
      writes.set(PENDING_PATH, e.text);
      sawOpen();
      if (Buffer.byteLength(e.text) > MAX_BYTES) return rejected(`${PENDING_PATH}: over ${MAX_BYTES / 1000} KB; split it into topics`);
      continue;
    }

    if (o.op === "line" || o.op === "thing") continue;   // after every other op, below

    const p = o.path;
    if (!okPath(p)) return rejected(`${clean(p, 80)}: not a place requests may write`);
    if (tree.isDir?.(p)) return rejected(`${p}: is a folder`);
    const before = current(p);
    if (o.op === "put") {
      if (APPEND_ONLY.test(p) && tree.read(p) !== null) return rejected(`${p}: decisions are only ever added to`);
      const have = tree.sha(p);
      const stale = o.base === "new" ? have !== null : o.base !== have;
      const madeFrom = stale && /^[0-9a-f]{40}$/.test(o.base) ? tree.blob?.(o.base) ?? null : null;
      let content = o.content;
      if (p === PENDING_PATH) {
        // The rows it means to change (against the version it was made from): any
        // that someone else holds refuse it, however old its base.
        const why = rowsOk(stale ? madeFrom ?? before : before, o.content);
        if (why) return refused(why);
      }
      if (stale) {
        // The open list made from an older version: laid onto the list as it stands
        // when the rows it changed haven't changed since.
        const m = p === PENDING_PATH && before !== null ? mergePending(madeFrom, before, o.content) : null;
        if (typeof m !== "string") return conflict(`${p}: changed since it was read${m ? ` (${m.why})` : ""}`);
        content = m;
      }
      if (NOTE.test(p)) {
        const why = noteProblem(content);
        if (why) return rejected(`${p}: ${why}`);
      }
      writes.set(p, content);
    } else if (o.op === "append") {
      if (NOTE.test(p) && before === null) return rejected(`${p}: a new note is made with put, with its front matter`);
      const was = before ?? "";
      const sep = was === "" || was.endsWith("\n") ? "" : "\n";
      writes.set(p, was + sep + o.text.replace(/\n*$/, "\n"));
    } else if (o.op === "remove") {
      if (tree.sha(p) !== o.base) return conflict(`${p}: changed since it was read`);
      writes.set(p, null);
    }
    if (p === PENDING_PATH) {
      const why = rowsOk(before, writes.get(p)!);
      if (why) return refused(why);
      sawOpen();
    }
    if (p === SURFACE_FILE && writes.get(p)) {
      const why = siteLinesOk(before, writes.get(p)!, ctx.at.getTime());
      if (why) return rejected(`${p}: ${why}`);
    }
    const w = writes.get(p);
    if (w && Buffer.byteLength(w) > MAX_BYTES) return rejected(`${p}: over ${MAX_BYTES / 1000} KB; split it into topics`);
  }
  // A removal is only ever the losing side of a merge: the survivor must exist
  // after this change and say, in its replaces field, that it absorbed the loser.
  for (const o of req.ops ?? []) {
    if (o.op !== "remove") continue;
    const survivor = current(o.merged_into);
    if (!survivor) return rejected(`${o.path}: merged_into ${o.merged_into} doesn't exist`);
    if (!frontMatter(survivor).replaces.includes(o.path))
      return rejected(`${o.path}: ${o.merged_into} must list it under replaces`);
  }
  // His site's lines, once the other ops are in. A file that can't be read, or has no room, stops nothing: the line op is
  // set aside. An item that goes to Done takes its line with it.
  const safe = (read: (p: string) => string | null, p: string) => { try { return read(p); } catch { return null; } };
  const linesWere = safe(tree.read, SURFACE_FILE), openNow = openRows(current(PENDING_PATH)), setAside: string[] = [];
  let aside = NO_LINES;
  const off = closedLines(linesWere, safe(current, SURFACE_FILE), tree.read(PENDING_PATH), current(PENDING_PATH));
  if (off.text !== null) writes.set(SURFACE_FILE, off.text);
  for (const o of req.ops ?? []) {
    if (o.op !== "line") continue;
    const id = o.item, asRead = openRow(tree.read(PENDING_PATH), id), text = safe(current, SURFACE_FILE);
    if (!openNow.has(id)) return conflict(`line ${id}: it isn't an open item`);
    if (asRead !== null && !o.base) return rejected(`line ${id}: needs base, its row's hash as read`);
    if (asRead !== null && rowHash(asRead) !== o.base) return conflict(`line ${id}: its row changed since it was read`);
    if (text === null || !linesOf(text)) { setAside.push(id); continue; }
    const e = setLine(text, id, { ...Object.fromEntries(Object.entries(o.set).map(([k, v]) => [k.toLowerCase(), v])), written: iso });
    if ("rejected" in e) return rejected(e.rejected);
    if ("conflict" in e) return conflict(e.conflict);
    const why = lineWhy(linesOf(e.text)!.find((l) => l.id.toUpperCase() === id)!, at.getTime(), current(PENDING_PATH));
    if (why) return rejected(`line ${id}: ${why}`);
    if (Buffer.byteLength(e.text) > MAX_BYTES) { aside = FULL; setAside.push(id); continue; }
    writes.set(SURFACE_FILE, e.text);
  }
  // His open things, last: each thing op, then an end for the thing of every item this request closed or took out of
  // state/later.md. A thing op that ends one put off takes its row out too. No file, or none that can be read or has room,
  // stops nothing: the thing ops are set aside. What the request itself writes must be a file his site takes whole.
  const thingOps = change ? [change.op] : (req.ops ?? []).filter((o): o is ThingOp => o.op === "thing"), asked = thingOps.map((o) => ("item" in o ? o.item : "a new one"));
  let things: Owed | undefined, thingsLeft: string[] = [], lifeAside = "", made: string[] = [], none: string[] = [], unmarked: string[] = [];
  let tapped: Tapped | undefined, unmarks = false, broke: string | null = null, dropped: string[] = [];
  if (thingOps.length || [PENDING_PATH, SURFACE_FILE, LATER_FILE, LIFE_PATH].some((p) => writes.has(p))) {
    const was = safe(tree.read, LIFE_PATH), text = safe(current, LIFE_PATH), f = text === null ? { fault: NO_LIFE } : readLife(text, at);
    if (text !== null && writes.has(LIFE_PATH) && f.fault) return rejected(`${LIFE_PATH}: ${f.fault}`);
    const rowsWere = standing(tree.read(PENDING_PATH), linesWere, safe(tree.read, LATER_FILE)), laterText = safe(current, LATER_FILE);
    const rows = standing(current(PENDING_PATH), safe(current, SURFACE_FILE), laterText);
    let list = f.list;
    if (!list || text === null) lifeAside = thingOps.length ? f.fault ?? "" : "";
    else {
      const wasDone = doneCount(tree.read(PENDING_PATH)), done = doneCount(current(PENDING_PATH));
      const closed = (id: string) => !rows.open.has(id) && !rows.later?.has(id)
        && ((done.get(id) ?? 0) > (wasDone.get(id) ?? 0) || (rows.later !== null && !!rowsWere.later?.has(id)));
      const c = changeThings(text, list, thingOps, closed, rows, at, MAX_BYTES, was === null ? 0 : highestN(readLife(was, at).list), !!change);
      if ("rejected" in c) return rejected(c.rejected);
      if ("conflict" in c) return conflict(c.conflict);
      if ("full" in c) lifeAside = `it is at its ${MAX_BYTES / 1000} KB limit`;
      else {
        const out = new Set(c.ended.map((id) => rows.later?.get(id)?.line).filter((n) => n !== undefined));
        if (out.size) writes.set(LATER_FILE, laterText!.split("\n").filter((_, i) => !out.has(i)).join("\n"));
        for (const id of c.ended) rows.later?.delete(id);
        const now = c.text === undefined ? f : readLife(c.text, at);
        // One of his that is taken back may put back what was unsound before it (things.ts).
        if (now.fault && !f.fault && thingOps.length && !change) return rejected(`${LIFE_PATH}: ${now.fault}`);
        if (c.text !== undefined) { writes.set(LIFE_PATH, c.text); list = now.list!; }
        ({ made, none, dropped, unmarked } = c);
        const lack = unmarked.filter((u) => u.includes("("));   // why, when a mark was all it sent
        if (lack.length && !writes.size && !explicit && store === undefined && !setAside.length) return rejected(`changes nothing; no mark (shows): ${lack.join(", ")}`);
        const t = tap && thingOf(list, tap.item);
        unmarks = !!change?.was.shows && !t?.shows;
        if (t && tap.act !== "undo") { tapped = tappedOf(change!.was, t, moved.row); broke = brokeBy(change!.was, t, list.tz, at); }
      }
      const before = was === null ? undefined : readLife(was, at).list, off = new Set(before ? thingsOff(before, rowsWere) : []);
      const row = new Set(changedBetween(origOpen, openRows(current(PENDING_PATH))).map((id) => id.toUpperCase()));
      thingsLeft = thingsOff(list, rows).filter((id) => row.has(id) || !off.has(id));
    }
    // With a base it was that change or nothing: its sender would take "done" for changed.
    if (lifeAside && thingOps.some((o) => "base" in o && o.base !== undefined)) return rejected(`${LIFE_PATH}: ${lifeAside}`);
    if (lifeAside) thingsLeft = [...new Set([...asked, ...thingsLeft])];
    if (thingsLeft.length) things = { ...owedOf(thingsLeft), ...(lifeAside ? { why: lifeAside } : {}) };
  }
  // Commitments, once every op is in (docs/design/nothing-stalls.md, sections 1 and 2), judged on the
  // request's final record. Whenever the open list is written, every item that was open at any point
  // while planning (added or reopened in this request included) is checked.
  const after = current(PENDING_PATH);
  if (store !== undefined || writes.has(PENDING_PATH)) {
    if (store === undefined) store = readStore();
    const now = openRows(after);
    const left = [...everOpen].filter((id) => !now.has(id));
    if (store === null) {
      // A store the keeper can't read: an item leaving the open list could drop a missed commitment.
      if (left.length) return rejected(`${storeWhy(tree.read(COMMITMENTS_PATH), ctx.storeSeen)}, so no item closes until it can be read`);
    } else {
      const s = store;
      const outstanding = (id: string) => s.list.filter((c) => c.item === id && c.state === "outstanding");
      // Closing never drops a commitment: an item leaves the open list (row-close, a put of the whole file,
      // a move to another section or a new id) only once every commitment on it is kept or released.
      for (const id of left) {
        const out = outstanding(id);
        if (out.length) return rejected(`${id} still holds outstanding commitments (${out.map((c) => c.id).join(", ")}): keep each with evidence, or he releases it, before it closes`);
      }
      // A gate used as evidence must be closed in the final record: a row in Done, and not open again.
      for (const g of gates)
        if (now.has(g.gate) || !inDone(after, g.gate)) return rejected(`keep ${g.item}: ${g.c}'s gate ${g.gate} isn't closed in the record this request leaves (a row in Done)`);
      // Always an outstanding commitment: every open item this request touched that holds commitments
      // (every one, once the migration has written) still holds one. His release is never refused for
      // it: the keeper names an assistant commitment, due the next day in his time, to name the next.
      const items = new Set([...changedBetween(origOpen, now), ...[...everOpen].filter((id) => now.has(id) && !origOpen.has(id)),
        ...(req.ops ?? []).filter((o: any) => ["commit", "keep", "commit-release"].includes(o.op)).map((o: any) => o.item as string)]);
      for (const id of items) {
        if (!now.has(id) || outstanding(id).length) continue;
        if (!s.enforced && !s.list.some((c) => c.item === id)) continue;
        if (released.has(id) || tap?.item === id) {
          s.list.push({ id: `K${s.next}`, item: id, step: { type: "next-named", text: tap ? "name the next commitment, now that it is back" : "name the next commitment, after his release" },
            due: addDays(dayOf(at, tz), 1), waits: "assistant", class: "assistant", made: iso, by: "keeper", state: "outstanding" });
          s.next++;
          writes.set(COMMITMENTS_PATH, commitmentsText(s));
          continue;
        }
        return rejected(s.list.some((c) => c.item === id)
          ? `${id} would hold no outstanding commitment: name the next one (commit) in the same request, or close it`
          : `${id} needs a first commitment (commit) in the same request`);
      }
    }
  }
  // The one place the store leaves by: read back here as the next round will read it.
  const stored = writes.get(COMMITMENTS_PATH);
  if (typeof stored === "string" && !parseCommitments(stored, ctx.storeSeen))
    return rejected(`this change would leave ${COMMITMENTS_PATH} unreadable, so nothing is written`);
  // A change that changes nothing would be logged as done for nothing.
  if (!explicit && ![...writes].some(([p, c]) => c !== tree.read(p))) return rejected(setAside.length ? `${aside}, so no line was written` : lifeAside ? `${LIFE_PATH}: ${lifeAside}, so no thing was written` : off.note ?? "changes nothing");
  if (wait) return { state: "waiting", reason: wait };
  // The holder's word on its own row renews its hold.
  for (const id of touched) if (holds[id]?.holder === sender) holds[id].renewed = iso;
  // Owed: the lines set aside, and of the items whose row this request changed, or whose line it took away.
  let owed: Owed | undefined;
  if (setAside.length || writes.has(PENDING_PATH) || writes.has(SURFACE_FILE)) {
    const was = owedLines(tree.read(PENDING_PATH), linesWere), row = new Set(changedBetween(origOpen, openNow).map((id) => id.toUpperCase()));
    const left = new Set([...setAside, ...(owedLines(after, safe(current, SURFACE_FILE)) ?? []).filter((id) => row.has(id) || !was?.includes(id))]);
    if (left.size) owed = { ...owedOf([...left]), ...(setAside.length ? { why: aside } : {}) };
  }
  // What Cain hears of a tap: its own line, what went, and what it leaves out of step.
  const lack = tap && [owed && owedText(owed), things && thingsText(things)].filter(Boolean).join("; ");
  const room = dropped.length && `let go to make room, ended long ago: ${dropped.slice(0, OWED_MAX).join(", ")}${dropped.length > OWED_MAX ? ` and ${dropped.length - OWED_MAX} more (all are in its commit: git log -1 -p --grep="request ${req.id}," -- ${LIFE_PATH})` : ""}`;
  const tell = [moved.tell, tap && unmarks && `That took off its mark (shows), as its words changed: read it and set it again.`, tap && broke && `His site can't show all of ${tap.item} since that tap (${broke}): put it right.`, tap && room && `His list was full. Tell him what his tap on ${tap.item} ${room}.`, lack && `After his tap on ${tap.item} the record still needs ${lack}.`].filter(Boolean).join(" ");
  const note = [off.note, none.length ? `${none.join(", ")}: no thing to end` : "", room].filter(Boolean).join("; ");
  return { state: "ok", ...(tapped ? { tapped } : {}), ...(tell ? { tell } : {}), writes, holds, holdsChanged: holdsText(holds) !== holdsText(ctx.holds ?? {}), ...(lent.length ? { lent } : {}), ...(owed ? { owed } : {}), ...(things ? { things } : {}), ...(made.length ? { made } : {}), ...(unmarked.length ? { unmarked } : {}), ...(note ? { note } : {}) };
}

export function frontMatter(text: string): { id?: string; title?: string; sources: string[]; replaces: string[]; aliases: string[] } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = { sources: [] as string[], replaces: [] as string[], aliases: [] as string[] } as any;
  if (!m) return out;
  let key = "";
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      const v = kv[2].trim();
      if (["sources", "replaces", "aliases"].includes(key)) {
        if (v.startsWith("[")) out[key] = v.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
        else if (v) out[key] = [v.replace(/^["']|["']$/g, "")];
      } else if (v) out[key] = v.replace(/^["']|["']$/g, "");
      continue;
    }
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && Array.isArray(out[key])) out[key].push(item[1].trim().replace(/^["']|["']$/g, ""));
  }
  return out;
}

function noteProblem(text: string): string | null {
  const fm = frontMatter(text);
  if (!fm.id) return "a note needs an id";
  if (fm.sources.length === 0) return "a note needs at least one source";
  return null;
}

// ---- Nightly hygiene: deterministic checks only. Judgment goes to Cain. ----

export type Finding = { kind: string; path: string; detail: string };

// files: the text of what's checked; exists: every path in the record (and every
// folder), so links to anything in it count as good.
export function hygiene(files: Map<string, string>, exists: Set<string> = new Set(files.keys())): Finding[] {
  const out: Finding[] = [];
  const known = new Set(exists);
  for (const p of exists) { const parts = p.split("/"); for (let i = 1; i < parts.length; i++) known.add(parts.slice(0, i).join("/")); }
  const ids = new Map<string, string>();
  const titles: { path: string; words: Set<string> }[] = [];
  for (const [path, text] of files) {
    if (!path.endsWith(".md")) continue;
    if (Buffer.byteLength(text) > MAX_BYTES) out.push({ kind: "too big", path, detail: `${Math.round(Buffer.byteLength(text) / 1000)} KB` });
    if (NOTE.test(path)) {
      const fm = frontMatter(text);
      const why = noteProblem(text);
      if (why) out.push({ kind: "incomplete note", path, detail: why });
      if (fm.id) {
        if (ids.has(fm.id)) out.push({ kind: "same id", path, detail: `also used by ${ids.get(fm.id)}` });
        else ids.set(fm.id, path);
      }
      const t = (fm.title ?? path.split("/").pop()!.replace(/\.md$/, "")).toLowerCase();
      titles.push({ path, words: new Set(t.split(/[^a-z0-9]+/).filter((w) => w.length > 2)) });
    }
    // Relative links that point nowhere.
    for (const m of text.matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)/g)) {
      let rel = m[1];
      try { rel = decodeURIComponent(rel); } catch { /* keep it as written */ }
      const target = resolve(path, rel.split(":")[0]);   // file.md:12 line suffixes
      if (!known.has(target)) out.push({ kind: "broken link", path, detail: clean(m[1], 80) });
    }
  }
  // Likely duplicates: titles that share most of their words, within an area.
  for (let i = 0; i < titles.length; i++) for (let j = i + 1; j < titles.length; j++) {
    const a = titles[i], b = titles[j];
    if (a.path.split("/")[1] !== b.path.split("/")[1] || a.words.size === 0 || b.words.size === 0) continue;
    const shared = [...a.words].filter((w) => b.words.has(w)).length;
    if (shared / Math.min(a.words.size, b.words.size) >= 0.8 && shared >= 2)
      out.push({ kind: "possible duplicate", path: a.path, detail: b.path });
  }
  return out;
}

function resolve(from: string, rel: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const seg of rel.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  return parts.join("/");
}

export function hygieneReport(f: Finding[], day: string): string {
  if (f.length === 0) return `# Record check\n\n${day}: nothing found.\n`;
  const rows = f.map((x) => `| ${x.kind} | ${x.path} | ${x.detail.replace(/\|/g, "/")} |`).join("\n");
  return `# Record check\n\n${day}: ${f.length} to look at. Cain fixes these and reports what he did.\n\n| What | File | Detail |\n| --- | --- | --- |\n${rows}\n`;
}
