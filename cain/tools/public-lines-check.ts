// The privacy check for what a push makes public in its files: the lines each commit adds and the names of the files
// it adds or renames, read against the owner's private-terms list (PUBLIC_TEXT_TERMS). Every commit is read, not
// only the end state: a line added and taken out again is public all the same. A removed line is never read, so
// taking a detail out always goes through.
// Fails closed: a list that is missing or can't be read, a diff git can't give, or one this can't follow, is a problem.
// A finding names the commit, the file, the line and the entry's number in the list, never the words.
//
// Only list entries run here. The built-in patterns (email, phone, account) stay with the messages: tests are full of
// sample addresses and long numbers. Not seen: a picture's contents, a term split between a new and an unchanged line,
// an hour or a weekday. The owner's first name alone is used all over this code and isn't looked for in files.
// In the list, a stretch between the lines "# files: off" and "# files: on" isn't looked for in files, only in messages.
//
//   bun cain/tools/public-lines-check.ts --base <ref> --head <ref> [--dir <checkout>] [--terms <file>]
//   Exit 0 clean, 1 a finding (on stderr), 2 it couldn't check.
import { spawnSync } from "node:child_process";
import { loadTerms, normalizeText, type TermsText } from "../rootfs/opt/cain/review/core.ts";
import { unquotePath } from "../rootfs/opt/cain/review/diff.ts";
import { readTerms } from "./public-text-check.ts";

// Left out by path: the word and name lists the site's export reads by design, the public list of domains, and lock
// files, whose hashes hold any three letters by chance.
const LISTS = /^(?:cain\/rootfs\/opt\/cain\/)?(?:surface\/export\/(?:names\/[^\/]+|name-words|vocabulary)\.txt|pcjobs\/public_suffix_list\.dat)$|(?:^|\/)(?:bun\.lock|package-lock\.json)$/;
export const leftOut = (path: string) => LISTS.test(path);

export type Added = { commit: string; path: string; lines: { n: number; text: string }[] };
const LIMIT = 64 * 1024 * 1024, WAIT = 60_000;
const git = (cwd: string, args: string[], encoding: "utf8" | "latin1" = "utf8") => spawnSync("git", ["--no-replace-objects", "-c", "log.showRoot=true", "-c", "log.showSignature=false", ...args],
  { cwd, encoding, maxBuffer: LIMIT, timeout: WAIT, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

// git log -p, read by each hunk's own line counts, so a line that looks like a header is never taken for one. A merge
// is shown against all its parents (--cc): only what none of them has is its own.
export function readLog(log: string): Added[] | { error: string } {
  const out: Added[] = [], lines = log.split("\n"), bad = (i: number) => ({ error: `git's diff couldn't be followed at its line ${i + 1}` });
  let commit = "", file: Added | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("commit ")) { commit = l.slice(7, 17); file = null; continue; }
    if (l.startsWith("diff ")) { file = null; continue; }
    if (l.startsWith("+++ ")) {
      const named = l.slice(4), path = named === "/dev/null" ? "" : unquotePath(named.startsWith('"') ? named : named.replace(/\t$/, ""));
      if (path === null || (path && !path.startsWith("b/"))) return bad(i);
      file = { commit, path: path.slice(2), lines: [] };
      if (path) out.push(file);
      continue;
    }
    const h = /^(@@+) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,(\d+))? \1/.exec(l);
    if (!h) { if (l.startsWith("@@")) return bad(i); continue; }
    const old = h[2].trim().split(" ").map((r) => Number(r.split(",")[1] ?? 1)), n = old.length;
    if (!file || h[1].length !== n + 1) return bad(i);
    let left = Number(h[4] ?? 1), at = Number(h[3]);
    while (left > 0 || old.some((c) => c > 0)) {
      const x = lines[++i];
      if (x === undefined) return bad(i);
      if (x.startsWith("\\")) continue;
      const mark = x.slice(0, n), gone = mark.includes("-");
      if (mark.length !== n || /[^ +-]/.test(mark)) return bad(i);
      for (let p = 0; p < n; p++) if (mark[p] === "-" || (!gone && mark[p] === " ")) old[p]--;
      if (!gone) { if (!/[^+]/.test(mark)) file.lines.push({ n: at, text: x.slice(n) }); at++; left--; }
      if (left < 0 || old.some((c) => c < 0)) return bad(i);
    }
  }
  return out.filter((f) => f.lines.length);
}

// A file's added lines from git's bytes (one character a byte): UTF-8, or UTF-16 when that is what they are. git splits
// at the newline's byte, so a UTF-16 line has the other half of a newline at its start (little-endian) or its end.
// null: neither, so not text (a picture, a font).
const utf8 = (t: string) => Buffer.from(t, "latin1").toString("utf8");
const TEXT = /^[\t\r\u0020-\u007e\p{L}\p{M}\p{N}\p{P}\p{S}\p{Z}\p{Cf}]*$/u;
export function decoded(raw: string[]): string[] | null {
  if (!raw.some((l) => l.includes("\0"))) return raw.map(utf8);
  const little = raw.map((l) => Buffer.from(l.replace(/^\0/, ""), "latin1")), big = raw.map((l) => Buffer.from(l.replace(/\0$/, ""), "latin1"));
  const ways = [little, big.map((b) => (b.length % 2 ? b : Buffer.from(b).swap16()))]
    .map((all) => (all.some((b) => b.length % 2) ? null : all.map((b) => b.toString("utf16le").replace(/^\uFEFF/, ""))))
    .filter((t): t is string[] => t !== null && t.every((l) => TEXT.test(l)));
  // Read the wrong way round, or no text at all, it comes out as rare signs: at least half must be plain ones.
  const ascii = (t: string[]) => t.join("").replace(/[^\t\r -~]/g, "").length * 2 >= t.join("").length;
  return ways.find(ascii) ?? null;
}

// What the commits git lists for these arguments add: their lines, and the names of the files they add or rename.
export function addedBy(cwd: string, revs: string[]): { files: Added[]; names: string[]; unread: string[] } | { error: string } {
  const g = git(cwd, ["log", "-p", "--cc", "-U0", "--inter-hunk-context=0", "--format=commit %H", "--no-notes", "--no-color", "--no-ext-diff", "--no-textconv", "--text",
    "--find-renames", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/", ...revs, "--"], "latin1");
  const names = git(cwd, ["log", "--cc", "--format=", "--name-only", "-z", "--diff-filter=ACR", "--find-renames", ...revs, "--"]);
  if (g.status !== 0 || names.status !== 0) return { error: "git couldn't give the lines these commits add (or there are too many to read)" };
  const raw = readLog(String(g.stdout));
  if ("error" in raw) return raw;
  // Not text: its bytes match short terms by chance, so it is named as not read instead.
  const files: Added[] = [], unread = new Set<string>();
  for (const f of raw) {
    const path = utf8(f.path), text = decoded(f.lines.map((l) => l.text));
    if (text) files.push({ commit: f.commit, path, lines: f.lines.map((l, i) => ({ n: l.n, text: text[i] })) });
    else unread.add(path);
  }
  return { files, unread: [...unread], names: [...new Set(String(names.stdout).split("\0").map((p) => p.replace(/^\n+/, "")).filter(Boolean))] };
}

// An entry as it is looked for in code: its words in a row with anything but letters and digits (or nothing) between,
// accents folded, case ignored, as a word of its own; a camelCase or snake_case name is read as its words. The entry is
// split the same way as the text, so one with a capital inside it finds itself.
type Term = { n: number; words: string[]; re: RegExp; written: boolean; long: boolean };
const FIRST_NAME = "dane";   // alone; an entry with his surname always counts
const fold = (t: string) => t.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
const camel = (t: string) => t.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
const asWords = (t: string) => fold(camel(t.replace(/\\[nrt]/g, " ")));
const wordsOf = (t: string) => asWords(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const edge = (c: string) => (/\p{N}/u.test(c) ? "[\\p{L}\\p{N}]" : "\\p{L}");
export function fileTerms(list: TermsText): { terms: Term[] } | { error: string } {
  if (list === null) return { error: "there is no list at the path named" };
  const loaded = loadTerms(list);
  if (!loaded.terms) return { error: loaded.error! };
  const text = (list as string).split(/\r?\n/), off = new Set<number>();
  let since = 0;
  text.forEach((l, i) => {
    const m = /^\s*#\s*files:\s*(off|on)\s*$/i.exec(l);
    if (m) since = m[1].toLowerCase() === "off" ? since || i + 1 : 0;
    if (since) off.add(i + 1);
  });
  if (since) return { error: `the "files: off" on line ${since} has no "files: on" after it` };
  const terms: Term[] = [];
  for (const e of loaded.terms.entries) {
    if (off.has(e.line)) continue;
    const t = normalizeText(text[e.line - 1]).trim();
    if (t.startsWith("re:")) { terms.push({ n: e.line, words: [], re: new RegExp(e.re.source, "iu"), written: true, long: false }); continue; }
    const words = wordsOf(t), all = words.join("");
    if (all && all !== FIRST_NAME) terms.push({ n: e.line, words, re: new RegExp(`(?<!${edge([...all][0])})${words.join("[^\\p{L}\\p{N}]*")}(?!${edge([...all].at(-1)!)})`, "u"), written: false, long: [...all].length > 4 });
  }
  return { terms };
}

// A hash or an encoded key: 40 or more of base64's characters in a row, with at least three each of capitals, small
// letters and digits. Two to four letters in it mean nothing, so a short term is looked for only in the parts between
// slashes that read as words (a long path has the same characters). A longer term is looked for in all of it.
const ENCODED = /[A-Za-z0-9+\/=]{40,}/g;
const mixed = (r: string) => [/[A-Z]/g, /[a-z]/g, /[0-9]/g].every((c) => (r.match(c)?.length ?? 0) >= 3);
const wordy = (p: string) => /^(?:[A-Za-z]+\d*|\d+)$/.test(p) && camel(p).split(" ").length * 3 <= p.length;
const plain = (t: string) => normalizeText(t.replace(ENCODED, (r) => (mixed(r) ? r.split("/").map((p) => (wordy(p) ? p : " ")).join("/") : r)));
// This repository's own address and its no-reply address name the account it is under; anywhere else that name counts.
const ADDRESS = /(?<![\p{L}\p{N}])Hynd[e]Syte(?=\\?\/[a-z]|@users\.noreply\.github\.com)/gu;
function hits(line: string, terms: Term[]): Term[] {
  const text = line.replace(ADDRESS, "");
  const p = plain(text), w = asWords(p), all = asWords(normalizeText(text));
  return terms.filter((t) => { const x = t.long ? all : w; return t.written ? t.re.test(p) : t.words.every((y) => x.includes(y)) && t.re.test(x); });
}

// Every problem, as "<commit>, <file> line <n>: private term, entry <n> of the private list"; none means clean. A name
// that itself holds a term is never printed.
const said = (t: Term) => `private term, entry ${t.n} of the private list`, HIDDEN = "a file whose name isn't shown";
export function checkAdded(added: { files: Added[]; names: string[] }, list: TermsText): string[] {
  const got = fileTerms(list), out: string[] = [];
  if ("error" in got) return [`the files can't be checked: the private list: ${got.error}`];
  for (const n of added.names) out.push(...hits(n, got.terms).map((t) => `the name of a file this adds: ${said(t)}`));
  for (const f of added.files) {
    if (leftOut(f.path)) continue;
    const name = hits(f.path, got.terms).length ? HIDDEN : f.path;
    for (const t of hits(f.lines.map((l) => l.text).join("\n"), got.terms)) {
      // The line it is on; a term over two lines is on the first of the pair.
      const one = f.lines.findIndex((l) => hits(l.text, [t]).length);
      const i = one >= 0 ? one : f.lines.findIndex((l, k) => k + 1 < f.lines.length && hits(`${l.text}\n${f.lines[k + 1].text}`, [t]).length);
      out.push(`commit ${f.commit}, ${name}${i < 0 ? "" : ` line ${f.lines[i].n}`}: ${said(t)}`);
    }
  }
  return [...new Set(out)];
}

// The files that weren't read, by name, for one line on stderr; null when all were.
export function notRead(unread: string[], list: TermsText): string | null {
  const got = fileTerms(list);
  if (!unread.length) return null;
  const names = [...new Set(unread.map((p) => ("error" in got || hits(p, got.terms).length ? HIDDEN : p.replace(/\p{C}/gu, "?"))))];
  return `privacy check: not text, so not read (look yourself): ${names.slice(0, 20).join(", ")}${names.length > 20 ? ` and ${names.length - 20} more` : ""}`;
}

if (import.meta.main) {
  const opt: Record<string, string> = {}, args = process.argv.slice(2);
  const fail = (m: string): never => { console.error(m); process.exit(2); };
  for (let i = 0; i < args.length; i += 2) {
    if (!/^--(dir|base|head|terms)$/.test(args[i]) || args[i + 1] === undefined) fail("usage: public-lines-check.ts --base <ref> --head <ref> [--dir <checkout>] [--terms <file>]");
    opt[args[i].slice(2)] = args[i + 1];
  }
  const terms = opt.terms ?? process.env.PUBLIC_TEXT_TERMS, ref = /^(?!-)[A-Za-z0-9._\/~^-]{1,200}$/;
  if (!terms) fail("no private-terms list named (--terms <file> or PUBLIC_TEXT_TERMS), so nothing can be checked");
  if (!ref.test(opt.base ?? "") || !ref.test(opt.head ?? "")) fail("--base and --head must be plain refs");
  const added = addedBy(opt.dir ?? ".", [`${opt.base}..${opt.head}`]);
  if ("error" in added) fail(added.error);
  const got = added as Exclude<typeof added, { error: string }>, list = readTerms(terms!), problems = checkAdded(got, list), skipped = notRead(got.unread, list);
  if (skipped) console.error(skipped);
  if (problems.length) { console.error(problems.join("\n")); process.exit(problems.some((p) => p.startsWith("the files can't")) ? 2 : 1); }
  console.log("clean");
}
