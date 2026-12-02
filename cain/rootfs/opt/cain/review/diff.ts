// A pull request's diff as a ready part of a brief's body (Cain 0.21.0; review.sh diff, from a local checkout
// only). The owner's rule since Dec 2: a review of a pull request carries the real code, not only a summary.
// Vendored and generated files are left out and named. When the rest doesn't fit the room, tests and docs go
// first, named; a code file that still doesn't fit is named plainly as not shown, never swapped for a summary.
// The privacy backstop (core.ts privacyCheck) is not changed: spans it blocks that a reviewer doesn't need (git's
// index lines, a hash then a file mode, a dashed date, an email address) are taken out and a plain placeholder put
// in their place; a line it still blocks is left out, with its file and line count named; and the whole part must
// pass it before it is printed. The brief is checked again as always when it is submitted.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { LIMITS, loadTerms, privacyCheck } from "./core.ts";

// Of the body's 60,000 characters, leaving room for Cain's short statement of scope above the diff.
export const DIFF_ROOM = 50_000;

const SKIPPED = [/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Cargo\.lock|uv\.lock)$/i,
  /(^|\/)(vendor|vendored|node_modules|generated)\//i, /^(dist|build)\//i, /\.min\.(js|css)$/i, /(^|\/)public_suffix_list[^/]*$/i, /\.snap$/i];
const INDEX_LINE = /^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?$/;
const HASH_MODE = /(?<![0-9a-z])[0-9a-f]{7,64} [0-7]{6}(?![0-9])/gi;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ISO_DATE = /(?<![0-9])\d{4}-\d{2}-\d{2}(?![0-9])/g;

export function diffFiles(diff: string): { path: string; text: string }[] {
  return diff.split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git ")).map((text) => {
    const m = /^diff --git a\/(.*?) b\/(.*)$/m.exec(text);
    return { path: m ? m[2] : "(unnamed)", text };
  });
}

// Placeholders only: a span is taken out whole, never re-spelled, split or encoded.
export function placeholders(line: string): string {
  return line.replace(HASH_MODE, "[mode]").replace(EMAIL, "[email]").replace(ISO_DATE, "[date]");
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

export function diffBody(diff: string, termsText: string | null, room = DIFF_ROOM): string {
  if (!loadTerms(termsText).terms) throw new Error("no usable private-terms list, so the diff can't be checked");
  const clean = (body: string) => privacyCheck({ id: "diff-part", topic: "diff", question: "diff", body, needs_facts: false, consequential: false }, termsText);
  const files = diffFiles(diff);
  const named = (l: { path: string }[]) => l.map((f) => f.path).join(", ");
  const skipped: { path: string }[] = [], hidden: string[] = [], dropped: string[] = [];
  const kept: { path: string; text: string; kind: Kind; i: number }[] = [];
  files.forEach((f, i) => {
    const path = placeholders(f.path);
    if (!clean(path).ok) { hidden.push(f.path); return; }       // never named: its name is what's private
    if (SKIPPED.some((re) => re.test(f.path))) { skipped.push({ path }); return; }
    let n = 0;
    const lines = f.text.replace(/\s*$/, "").split("\n").filter((l) => !INDEX_LINE.test(l)).map(placeholders)
      .filter((l) => (clean(l).ok ? true : (n++, false)));
    if (n) dropped.push(`${n} line${n === 1 ? "" : "s"} of ${path}`);
    kept.push({ path, text: lines.join("\n"), kind: kindOf(f.path), i });
  });
  if (!kept.length) throw new Error("the diff has no file to review: only vendored or generated files, or none");
  const head = (out: typeof kept) => [
    `The diff (git diff base...head): ${files.length} file${files.length === 1 ? "" : "s"}.`,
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
      if (!shown.some((f) => f.kind === "code" && HUNK.test(f.text + "\n"))) throw new Error("the diff part keeps no code hunk, so it shows no code to review");
      const c = clean(text);
      if (!c.ok) throw new Error(`the diff part still fails the privacy check (${c.why.join("; ")}): write the brief by hand or split the change`);
      return text;
    }
    const next = order.find((f) => !out.includes(f));
    if (!next) throw new Error(`nothing of the diff fits in ${room} characters`);
    out.push(next);
  }
}

// A pull request's diff from a local git copy, for review.sh diff: both commits must be there; git only, never the
// network, and never a credential helper or the system's git config. Only PATH and HOME go in: never a key.
export function readDiff(dir: string, base: string, head: string): { ok: true; diff: string } | { ok: false; why: string } {
  const git = (args: string[]) => spawnSync("git", ["-c", `safe.directory=${resolve(dir)}`, "-c", "credential.helper=", "-C", dir, ...args],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" } });
  const sha = (ref: string) => { const g = git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]); return g.status === 0 ? String(g.stdout).trim() : null; };
  const b = sha(base), h = sha(head);
  if (!b || !h) return { ok: false, why: `the git copy at ${dir} doesn't have ${!b ? base : head}` };
  const g = git(["diff", "--no-color", "--no-ext-diff", "--no-textconv", `${b}...${h}`, "--"]);
  if (g.status !== 0) return { ok: false, why: `git couldn't diff ${base}...${head} in ${dir}` };
  return { ok: true, diff: String(g.stdout) };
}

export const MAX_ROOM = LIMITS.body;
