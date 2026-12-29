// A pull request's diff as a ready part of a brief's body (Cain 0.21.0; review.sh diff, from a local checkout
// only). The owner's rule since Dec 2: a review of a pull request carries the real code, not only a summary.
// Vendored and generated files are left out and named. When the rest doesn't fit the room, tests and docs go
// first, named; a code file that still doesn't fit is named plainly as not shown, never swapped for a summary.
// The privacy backstop (core.ts privacyCheck) is not changed: spans it blocks that a reviewer doesn't need (git's
// index lines, a hash then a file mode, a dashed date, an eight-digit date (Cain 0.35.43), an email address) are taken out and a plain placeholder put
// in their place; a line it still blocks is left out, with its file and line count named; and the whole part must
// pass it before it is printed. The brief is checked again as always when it is submitted.
// Round 1 fixes: the owner's terms run on each line as git wrote it, before any placeholder, so a placeholder can
// never hide one; a file is left out unnamed when any of its names (old or new, from every header) is blocked, and a
// name that can't be read refuses the whole part; and a term that runs across two source lines, once git's markers
// are off, leaves out the hunks it touches, counted and named by file.
// Round 2 fixes: what is shown is checked, not only each side: a file's kept hunk lines in display order, markers off,
// headers in, until nothing more is left out; each side is rebuilt per hunk; and the whole part passes with its markers
// off as well as on.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { accountRuns, LIMITS, loadTerms, normalizeText, privacyCheck, shapeSpans, type TermsText } from "./core.ts";

// Of the body's 60,000 characters, leaving room for Cain's short statement of scope above the diff.
export const DIFF_ROOM = 50_000;

const SKIPPED = [/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Cargo\.lock|uv\.lock)$/i,
  /(^|\/)(vendor|vendored|node_modules|generated)\//i, /^(dist|build)\//i, /\.min\.(js|css)$/i, /(^|\/)public_suffix_list[^/]*$/i, /\.snap$/i];
const INDEX_LINE = /^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?$/;
const HASH_MODE = /(?<![0-9a-z])[0-9a-f]{7,64} [0-7]{6}(?![0-9])/gi;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ISO_DATE = /(?<![0-9])\d{4}-\d{2}-\d{2}(?![0-9])/g;
// Cain 0.28.8: a hunk line with nothing but whitespace after its marker (a blank context, added or removed line). The
// privacy check refuses an empty body, so such a line checked alone always failed and was counted as left out, and a
// cut check refused every diff that touched or sat beside a blank line. It is kept as it is; the terms that reach it
// across lines and the whole-part check still run.
const BLANK = /^[ +-]\s*$/;

// A path as git wrote it: plain, or C-quoted ("...", with \\, \", \t-style and octal escapes) when it holds a
// character git always quotes. null when it can't be read: an open quote, an unknown escape, or bytes that aren't UTF-8.
export function unquotePath(s: string): string | null {
  if (!s.startsWith('"')) return s;
  if (s.length < 2 || !s.endsWith('"')) return null;
  const bytes: number[] = [];
  const ESC: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"') return null;
    // Cain 0.32.0: a whole code point at a time, never half of a surrogate pair.
    if (c !== "\\") { const p = String.fromCodePoint(body.codePointAt(i)!); bytes.push(...Buffer.from(p, "utf8")); i += p.length - 1; continue; }
    const n = body[i + 1];
    if (n === undefined) return null;
    if (/[0-3]/.test(n) && /^[0-7]{3}$/.test(body.slice(i + 1, i + 4))) { bytes.push(parseInt(body.slice(i + 1, i + 4), 8)); i += 3; continue; }
    if (!(n in ESC)) return null;
    bytes.push(ESC[n]); i += 1;
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes)); } catch { return null; }
}

// The two names on a "diff --git" line: both quoted, one quoted, or both plain and the same (a/P b/P). A plain pair
// that differs can't be split safely (a name may hold " b/"), so it is null and the other headers must name the file.
function gitLinePaths(rest: string): [string, string] | null {
  const tok = (t: string, pre: string) => { const u = unquotePath(t); return u !== null && u.startsWith(pre) ? u.slice(pre.length) : null; };
  for (let i = 1; i < rest.length - 1; i++) {
    if (rest[i] !== " ") continue;
    const l = rest.slice(0, i), r = rest.slice(i + 1);
    if (!l.startsWith('"') && !r.startsWith('"')) continue;
    const a = tok(l, "a/"), b = tok(r, "b/");
    if (a !== null && b !== null) return [a, b];
  }
  if (rest.length % 2 === 1) {
    const h = (rest.length - 1) / 2;
    if (rest[h] === " " && rest.startsWith("a/") && rest.slice(h + 1).startsWith("b/") && rest.slice(2, h) === rest.slice(h + 3)) return [rest.slice(2, h), rest.slice(h + 3)];
  }
  return null;
}

export type DiffFile = { path: string; old: string; new: string; names: string[]; text: string };
const UNREADABLE = "the diff has a file whose name can't be read, so none of it is shown";

// Each file of a diff made with a/ and b/ prefixes, with its old and new paths from every header that names one
// (diff --git, ---, +++, rename and copy from and to). Every name it finds must agree; a file whose paths can't be read,
// decoded or agreed on refuses the whole diff, so no file is ever shown under a name it might not have.
export function diffFiles(diff: string): DiffFile[] {
  // Cain 0.32.0: a file starts only after a line feed, never after a carriage return or line separator in a line.
  return diff.split(/(?:^|(?<=\n))(?=diff --git )/).filter((p) => p.startsWith("diff --git ")).map((text) => {
    const lines = text.split("\n");
    const olds: string[] = [], news: string[] = [], names: string[] = [lines[0].slice(11)];
    const git = gitLinePaths(lines[0].slice(11));
    if (git) { olds.push(git[0]); news.push(git[1]); }
    for (const l of lines.slice(1)) {
      if (l.startsWith("@@")) break;
      let m: RegExpExecArray | null;
      if ((m = /^(rename|copy) (from|to) (.*)$/.exec(l))) {
        const u = unquotePath(m[3]);
        if (u === null) throw new Error(UNREADABLE);
        (m[2] === "from" ? olds : news).push(u); names.push(m[3]);
      } else if ((m = /^(---|\+\+\+) (.*?)\t?$/.exec(l))) {
        names.push(m[2]);
        if (m[2] === "/dev/null") continue;
        const u = unquotePath(m[2]), pre = m[1] === "---" ? "a/" : "b/";
        if (u === null || !u.startsWith(pre)) throw new Error(UNREADABLE);
        (m[1] === "---" ? olds : news).push(u.slice(pre.length));
      } else if (/^Binary files /.test(l)) names.push(l);
    }
    const one = (l: string[]) => (l.every((x) => x === l[0]) ? l[0] : null);
    const o = olds.length ? one(olds) : undefined, n = news.length ? one(news) : undefined;
    if (o === null || n === null || (o === undefined && n === undefined) || o === "" || n === "") throw new Error(UNREADABLE);
    const old = o ?? n!, nu = n ?? o!;
    return { path: nu, old, new: nu, names: [old, nu, ...names], text };
  });
}

// Placeholders only: a span is taken out whole, never re-spelled, split or encoded.
const spanPlaceholders = (line: string) => line.replace(HASH_MODE, "[mode]").replace(EMAIL, "[email]").replace(ISO_DATE, "[date]");
// Cain 0.35.43: an unbroken eight-digit run that is a valid date written year, month, day, 1900 to 2099 (20261120, a
// compact date a test writes), which the account-or-card pattern matches, becomes "[date]" too, as an ISO date does.
// The runs and the excuse are core.ts's own (accountRuns, excusedRun, the same as for a fix-only round's earlier
// findings since Cain 0.30.4): spaced digits, nine or more digits, Luhn-valid card numbers and eight digits that are no
// date are never excused, so they still fail the privacy check and the line is left out, as before.
// First review fixes: a date run is excused only on its own. One that touches another digit group (a digit reached
// from its first or last digit across at most three of the separators below and nothing else), or that follows a "+"
// across any of them, is not excused; nor is one that an always-on phone or SSN-shaped match (core.ts's own patterns,
// shapeSpans) overlaps, in the line as given or in its canonical form. A run that isn't excused stays as it is, so the
// line still fails the privacy check and is left out, as before Cain 0.35.43.
const SEP = /[\s./()_+-]/;
function touchesGroup(line: string, at: number, end: number): boolean {
  let i = at - 1, n = 0;
  for (; i >= 0 && SEP.test(line[i]); i--, n++) if (line[i] === "+") return true;
  if (i >= 0 && n <= 3 && /\d/.test(line[i])) return true;
  let j = end, k = 0;
  for (; j < line.length && SEP.test(line[j]); j++, k++);
  return j < line.length && k <= 3 && /\d/.test(line[j]);
}
const overlaps = (s: { at: number; end: number }[], at: number, end: number) => s.some((x) => x.at < end && at < x.end);
function excusedRuns(line: string): { run: string; at: number }[] {
  // Positions in the canonical form don't map back exactly (an invisible character dropped, a compatibility character
  // widened), so a phone or SSN-shaped match anywhere in it excuses no run on the line. Such a line fails the privacy
  // check anyway once nothing is blanked, so this leaves out nothing that wasn't left out before Cain 0.35.43.
  if (shapeSpans(normalizeText(line)).length) return [];
  const here = shapeSpans(line);
  return accountRuns(line).filter((r) => {
    const end = r.at + r.run.length;
    return r.excused && !touchesGroup(line, r.at, end) && !overlaps(here, r.at, end);
  });
}
function blankDates(line: string): string {
  let out = line;
  for (const r of excusedRuns(line).reverse()) {
    if (line.slice(r.at, r.at + r.run.length) !== r.run) return line;
    out = out.slice(0, r.at) + "[date]" + out.slice(r.at + r.run.length);
  }
  return out;
}
export function placeholders(line: string): string {
  return blankDates(spanPlaceholders(line));
}

type Kind = "code" | "docs" | "tests";
function kindOf(path: string): Kind {
  if (/(^|\/)(tests?|__tests__)\//.test(path) || /\.test\.[a-z]+$/.test(path) || /(^|\/)test_[^/]*\.py$/.test(path)) return "tests";
  // A shipped rootfs file is behaviour even when it's .md (Cain's own CLAUDE.md).
  if (/\.(md|txt)$/i.test(path) && !/(^|\/)rootfs\//.test(path)) return "docs";
  return "code";
}
// A kept hunk: a hunk header with at least one added or removed line after it.
const HUNK = /^@@ [^\n]*\n(?:[ \\][^\n]*\n)*[+-]/m;

// Each private term (the owner's list) as a global pattern, for finding every match in a run of rebuilt text; a term
// anchored with ^ or $ is matched at each source line's start and end too, as it would be in the file itself.
const globalOf = (re: RegExp) => new RegExp(re.source, [...new Set(re.flags + "gm")].join(""));

// Every match of every term in a run of lines joined with newlines (each line in the canonical form), as the first and
// last line it covers.
function spans(texts: string[], terms: RegExp[]): [number, number][] {
  const norm = texts.map((t) => normalizeText(t));
  const starts: number[] = [];
  let pos = 0;
  for (const t of norm) { starts.push(pos); pos += t.length + 1; }
  const lineAt = (off: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; } return lo; };
  const joined = norm.join("\n"), out: [number, number][] = [];
  if (!norm.length) return out;
  for (const re of terms) {
    for (const m of joined.matchAll(globalOf(re))) out.push([lineAt(m.index!), lineAt(m.index! + Math.max(m[0].length - 1, 0))]);
  }
  return out;
}

// Each hunk line's hunk (-1 before the first @@ header).
function hunksOf(lines: string[]): number[] {
  let hunk = -1;
  return lines.map((l) => (l.startsWith("@@") ? ++hunk : hunk));
}

// The lines of a file's hunks a term reaches once git's markers are taken off. Each hunk's old text (context and
// removed lines) and new text (context and added lines) are rebuilt on their own, as one contiguous run of the source
// each (round 2: never joined across hunks, so two far-apart hunks never spell a term between them), and every match
// of a term there is placed: one on a single line leaves out that line; one across lines can't be pinned on any single
// line, so it leaves out its hunk.
function termReach(lines: string[], terms: RegExp[]): { lines: Set<number>; hunks: Set<number> } {
  const out = { lines: new Set<number>(), hunks: new Set<number>() };
  const hunkOf = hunksOf(lines);
  const runs = new Map<number, { at: number; text: string }[][]>();
  lines.forEach((l, at) => {
    const hunk = hunkOf[at];
    if (hunk < 0 || l.startsWith("@@")) return;
    if (!runs.has(hunk)) runs.set(hunk, [[], []]);
    const sides = runs.get(hunk)!, m = l[0] ?? " ", text = l.slice(1);
    if (m === " " || m === "-") sides[0].push({ at, text });
    if (m === " " || m === "+") sides[1].push({ at, text });
  });
  for (const [hunk, sides] of runs) {
    for (const side of sides) {
      for (const [a, b] of spans(side.map((e) => e.text), terms)) {
        if (a === b) out.lines.add(side[a].at); else out.hunks.add(hunk);
      }
    }
  }
  return out;
}

// Round 2: the hunks a term reaches in what is actually shown. A file's kept hunk lines are read in display order with
// their one-character marker off, each @@ header as shown (its trailing function text sits right above the hunk's first
// line), joined with newlines: a removed line beside an added one, two lines made adjacent by a line left out between
// them, and a header's text above the first line all read as one text there. Any match leaves out every hunk it
// touches. Run on the lines as git wrote them and on their shown forms (placeholders in), until nothing changes.
function shownReach(lines: string[], shown: (string | null)[], terms: RegExp[], gone: Set<number>): Set<number> {
  const hunkOf = hunksOf(lines);
  for (let more = true; more;) {
    more = false;
    for (const form of [(at: number) => lines[at], (at: number) => shown[at]!]) {
      const run: { hunk: number; text: string }[] = [];
      lines.forEach((l, at) => {
        if (hunkOf[at] < 0 || gone.has(hunkOf[at]) || shown[at] === null) return;
        const t = form(at);
        run.push({ hunk: hunkOf[at], text: l.startsWith("@@") ? t : t.slice(1) });
      });
      for (const [a, b] of spans(run.map((e) => e.text), terms)) {
        for (let k = a; k <= b; k++) if (!gone.has(run[k].hunk)) { gone.add(run[k].hunk); more = true; }
      }
    }
  }
  return gone;
}

// what (Cain 0.26.0): how the diff was made, for its first line (the cut check's is two-dot, reviewed head to cut head).
// whole (Cain 0.26.0, the cut check, review round 1): nothing may be left out. Any file or line the part would leave out
// (privacy, vendored or generated, a binary file whose content git doesn't show, or room) throws PartialDiff instead,
// naming what, so a check that saw only part of the cut can never pass.
export class PartialDiff extends Error {}
export const BINARY = /^Binary files .* differ$|^GIT binary patch$/m;
export function diffBody(diff: string, termsText: TermsText, room = DIFF_ROOM, what = "git diff base...head", o: { whole?: boolean } = {}): string {
  const loaded = loadTerms(termsText).terms;
  if (!loaded) throw new Error("no usable private-terms list, so the diff can't be checked");
  const terms = loaded.entries.map((e) => e.re);
  const clean = (body: string) => privacyCheck({ id: "diff-part", topic: "diff", question: "diff", body, needs_facts: false, consequential: false }, termsText);
  // The owner's terms run on the text as git wrote it, before any placeholder: a line a term matches is left out
  // whatever its rewritten form looks like. Placeholders only rescue a line whose only failures are the built-in rules.
  // Round 2: a fresh copy of each pattern without g or y, so no match ever depends on an earlier one's lastIndex.
  const plain = terms.map((re) => new RegExp(re.source, re.flags.replace(/[gy]/g, "")));
  const termHit = (raw: string) => { const t = normalizeText(raw); return plain.some((re) => re.test(t)); };
  // Cain 0.35.43: when a compact date was blanked, the line is also checked with its placeholders put into its canonical
  // form, so a date run that canonical form joins to more digits (a tab or an invisible character between them, a
  // full-width digit beside it) is never excused: the run the check reads there is longer, so the line is left out.
  const keep = (raw: string): string | null => {
    if (termHit(raw)) return null;
    const spans = spanPlaceholders(raw), t = blankDates(spans);
    if (!clean(t).ok) return null;
    if (t !== spans && !clean(placeholders(normalizeText(raw))).ok) return null;
    return t;
  };
  const files = diffFiles(diff);
  const named = (l: { path: string }[]) => l.map((f) => f.path).join(", ");
  const skipped: { path: string }[] = [], hidden: string[] = [], dropped: string[] = [];
  const kept: { path: string; text: string; kind: Kind; i: number }[] = [];
  files.forEach((f, i) => {
    // Every name the file has (old and new, and each header that spells one) must pass, or it is never named.
    if (f.names.some((n) => { const u = unquotePath(n); return termHit(n) || (u !== null && termHit(u)) || keep(u ?? n) === null; })) { hidden.push(f.path); return; }
    const path = placeholders(f.path);
    if (SKIPPED.some((re) => re.test(f.path) || re.test(f.old))) { skipped.push({ path }); return; }
    const all = f.text.replace(/\s*$/, "").split("\n").filter((l) => !INDEX_LINE.test(l));
    const reach = termReach(all, terms);
    const shown = all.map((l, at) => (reach.lines.has(at) ? null : BLANK.test(l) ? l : keep(l)));
    const hunks = shownReach(all, shown, terms, new Set(reach.hunks)), hunkOf = hunksOf(all);
    let n = 0;
    const lines: string[] = [];
    all.forEach((_, at) => {
      if (hunkOf[at] >= 0 && hunks.has(hunkOf[at])) return;
      const k = shown[at];
      if (k === null) n++; else lines.push(k);
    });
    const parts = [...(n ? [`${n} line${n === 1 ? "" : "s"}`] : []), ...(hunks.size ? [`${hunks.size} hunk${hunks.size === 1 ? "" : "s"}`] : [])];
    if (parts.length) dropped.push(`${parts.join(" and ")} of ${path}`);
    kept.push({ path, text: lines.join("\n"), kind: kindOf(f.path), i });
  });
  if (o.whole) {
    const binary = files.filter((f) => !hidden.includes(f.path) && BINARY.test(f.text)).map((f) => placeholders(f.path));
    const parts = [...(hidden.length ? [`${hidden.length} file${hidden.length === 1 ? "" : "s"} the privacy check blocks by name`] : []),
      ...(dropped.length ? [`by the privacy check, ${dropped.join("; ")}`] : []),
      ...(skipped.length ? [`as vendored or generated, ${named(skipped)}`] : []),
      ...(binary.length ? [`as a file type git shows no content of, ${binary.join(", ")}`] : [])];
    if (parts.length) throw new PartialDiff(`the cut diff would leave out ${parts.join("; ")}`);
  }
  if (!kept.length) throw new Error("the diff has no file to review: only vendored or generated files, or none");
  const head = (out: typeof kept) => [
    `The diff (${what}): ${files.length} file${files.length === 1 ? "" : "s"}.`,
    ...(skipped.length ? [`Left out as vendored or generated files: ${named(skipped)}.`] : []),
    ...(hidden.length ? [`Left out by the privacy check: ${hidden.length} file${hidden.length === 1 ? "" : "s"} whose name it blocks.`] : []),
    ...(dropped.length ? [`Left out by the privacy check: ${dropped.join("; ")}.`] : []),
    ...(out.some((f) => f.kind !== "code") ? [`Left out for room (tests and docs): ${named(out.filter((f) => f.kind !== "code"))}.`] : []),
    ...(out.some((f) => f.kind === "code") ? [`Left out for room, not shown and not reviewed here: ${named(out.filter((f) => f.kind === "code"))}.`] : []),
  ].join("\n");
  // Tests first, then docs, then code, the biggest of each first.
  const rank = { tests: 0, docs: 1, code: 2 };
  const order = [...kept].sort((a, b) => rank[a.kind] - rank[b.kind] || b.text.length - a.text.length);
  const out: typeof kept = [];
  for (;;) {
    const shown = kept.filter((f) => !out.includes(f));
    const text = [head(out), ...shown.map((f) => f.text)].join("\n") + "\n";
    if (text.length <= room) {
      // Cain 0.31.1: a cut of a held document has no code hunk. In the cut check (whole: nothing is left out, or it
      // threw above) its docs hunks are what the seat checks, under the same checks below as code.
      const hunk = (kind: Kind) => shown.some((f) => f.kind === kind && HUNK.test(f.text + "\n"));
      if (!hunk("code") && !(o.whole && hunk("docs"))) throw new Error("the diff part keeps no code hunk, so it shows no code to review");
      // Round 2: the part as it reads with git's markers off is checked too.
      const c = [clean(text), clean(text.replace(/^[+\- \\]/gm, ""))].find((r) => !r.ok) ?? { ok: true as const };
      if (!c.ok && o.whole) throw new PartialDiff(`the cut diff still fails the privacy check (${c.why.join("; ")}), so part of it would be hidden`);
      if (!c.ok) throw new Error(`the diff part still fails the privacy check (${c.why.join("; ")}): write the brief by hand or split the change`);
      return text;
    }
    if (o.whole) throw new PartialDiff(`the cut diff is ${text.length} characters, over the ${room} there is room for`);
    const next = order.find((f) => !out.includes(f));
    if (!next) throw new Error(`nothing of the diff fits in ${room} characters`);
    out.push(next);
  }
}

// A pull request's diff from a local git copy, for review.sh diff: both commits must be there; git only, never the
// network and never a credential helper. Neither the system's git config nor the user's global one is read
// (GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL=/dev/null); the checkout's own config is, so every setting that shapes the
// output is given here: names unquoted as UTF-8 (core.quotePath=false), the a/ and b/ prefixes, rename detection
// and blank context lines. Each file's old and new paths are also read from git's NUL-delimited list for the same
// range, and must be the ones its headers give, or nothing is shown. Only PATH and HOME go in: never a key.
// twoDot (Cain 0.26.0, the cut check): exactly what changed from base to head, not from their merge base.
// text (the size measure only): git's --text, so no attribute hides a file's lines.
export function readDiff(dir: string, base: string, head: string, o: { twoDot?: boolean; text?: boolean } = {}): { ok: true; diff: string } | { ok: false; why: string } {
  const git = (args: string[]) => spawnSync("git", ["-c", `safe.directory=${resolve(dir)}`, "-c", "credential.helper=", "-c", "core.quotePath=false",
    "-c", "diff.suppressBlankEmpty=false", "-C", dir, ...args],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  const sha = (ref: string) => { const g = git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]); return g.status === 0 ? String(g.stdout).trim() : null; };
  const b = sha(base), h = sha(head);
  if (!b || !h) return { ok: false, why: `the git copy at ${dir} doesn't have ${!b ? base : head}` };
  const opts = [...(o.text ? ["--text"] : []), "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "--src-prefix=a/", "--dst-prefix=b/", o.twoDot ? `${b}..${h}` : `${b}...${h}`, "--"];
  const g = git(["diff", ...opts]), meta = git(["diff", "--name-status", "-z", ...opts]);
  if (g.status !== 0 || meta.status !== 0) return { ok: false, why: `git couldn't diff ${base}...${head} in ${dir}` };
  const diff = String(g.stdout);
  // The NUL-delimited list: a status, then one path, or two for a rename or a copy.
  const listed: [string, string][] = [];
  const tok = String(meta.stdout).split("\0");
  if (tok[tok.length - 1] === "") tok.pop();
  for (let i = 0; i < tok.length;) {
    const st = tok[i++];
    if (/^[RC]/.test(st)) { listed.push([tok[i], tok[i + 1]]); i += 2; } else { listed.push([tok[i], tok[i]]); i += 1; }
    if (listed[listed.length - 1].some((p) => p === undefined || p === "")) return { ok: false, why: UNREADABLE };
  }
  let files: DiffFile[];
  try { files = diffFiles(diff); } catch { return { ok: false, why: UNREADABLE }; }
  if (files.length !== listed.length || files.some((f, i) => f.old !== listed[i][0] || f.new !== listed[i][1])) return { ok: false, why: UNREADABLE };
  return { ok: true, diff };
}

export const MAX_ROOM = LIMITS.body;

// Size before build (Cain 0.32.0; RELEASING.md). Everything in a diff that affects a release: each file's text as
// diffBody builds it, in UTF-16 code units as the review's room counts them. Only tests and documents are left out,
// a moved file only when both its paths are, and nothing under a rootfs, whatever its name: it ships (the measure's
// own rule, not the review's kindOf). A counted file git shows only as binary throws: read the diff with text. No
// revert is taken off (check_pr.py does, for the backstop alone). check_pr.py's release_size is the same, written
// apart; both are tested against tests/fixtures/size-vectors.json.
export const SIZE_LIMIT = 40_000;
const counted = (path: string) => /(^|\/)rootfs\//.test(path) || kindOf(path) === "code";
export function releaseSize(diff: string): number {
  let n = 0;
  for (const f of diffFiles(diff)) {
    if (!counted(f.new) && !counted(f.old)) continue;
    if (BINARY.test(f.text.split("\n@@")[0])) throw new Error(`git shows no lines of ${f.path}, so it can't be measured`);
    n += f.text.replace(/\s*$/, "").split("\n").filter((l) => !INDEX_LINE.test(l)).join("\n").length + 1;
  }
  return n;
}

// By hand: bun cain/rootfs/opt/cain/review/diff.ts size <base> <head> [checkout folder].
if (import.meta.main) {
  const [cmd, base, head, dir] = process.argv.slice(2);
  const g = cmd === "size" && base && head ? readDiff(dir ?? ".", base, head, { text: true }) : { ok: false as const, why: "usage: size <base> <head> [folder]" };
  if (!g.ok) { console.error(g.why); process.exit(2); }
  let n: number;
  try { n = releaseSize(g.diff); } catch (e) { console.error(String((e as Error).message)); process.exit(2); }
  console.log(`${n} characters that affect a release; a piece holds ${SIZE_LIMIT}${n > SIZE_LIMIT ? ": stack it" : ""}`);
  process.exit(n > SIZE_LIMIT ? 1 : 0);
}
