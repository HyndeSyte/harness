// The privacy check for what a push makes public besides the files themselves: each commit's message and its
// author and committer lines, the branch name, and a pull request's title and description. The review service
// already runs its privacy check over a pull request's diff (review/diff.ts); nothing read this text. The rules are
// the same ones (review/core.ts privacyCheck): the owner's private-terms list, and the built-in patterns for an
// email address, a phone number, an account number and an SSN-shaped number. It fails closed: no list, an
// unreadable list or a text too long to check is a problem, never a pass.
//
// As in the diff, a span the check blocks that carries nothing private is replaced with a placeholder first, and the
// owner's terms run on the text as written, before any placeholder, so a placeholder can never hide one. Two kinds
// only: a hex hash (a commit, a digest: 7 to 64 hex digits with at least one letter, so a run of digits alone still
// counts as a number), and a no-reply address (noreply@<host>, <name>@users.noreply.github.com). Any other email
// address is a finding here: the diff's placeholder for one is for a reviewer's eyes, and this text goes public.
//
// A finding names where it is and the rule's kind or the list's line number, never the text that matched.
//
//   bun cain/tools/public-text-check.ts [--dir <checkout>] [--base <ref> --head <ref>] [--branch <name>]
//       [--title <text> | --title-file <file>] [--body-file <file>] [--terms <file>]
//   The list: --terms, or PUBLIC_TEXT_TERMS (a copy of Cain's /data/review-private-terms.txt kept outside any
//   repository). Exit 0 clean, 1 a finding (on stderr), 2 it couldn't check.
//
// Laptop only, like everything in cain/tools/. The pre-push hook (record-prepush.ts) runs it over the commits and
// the branch name of each push to the harness repository when PUBLIC_TEXT_TERMS is set.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { LIMITS, TermsUnreadable, loadTerms, normalizeText, privacyCheck, type TermsText } from "../rootfs/opt/cain/review/core.ts";

export type PublicText = { what: string; text: string };

// A no-reply address ends where it ends: nothing joined on after it, so <name>@users.noreply.github.com.<more> isn't one.
const NOREPLY = /(?<![A-Z0-9._%+-])(?:noreply@[A-Z0-9.-]+\.[A-Z]{2,}|[A-Z0-9._%+-]+@users\.noreply\.github\.com)(?![A-Z0-9-]|\.[A-Z0-9])/gi;
// A hash never touches an address or a longer token (no @ + _ % beside it, no dot joining it to a letter or digit).
// One with 8 digits in a row reads as a number and stays as written, for the rules to judge, unless it is a whole
// commit or digest (40 or 64 hex digits) or the round line's own hash (Changelog: <App> <version> <hash>): otherwise
// about four commit ids in ten, written in full, would be findings.
const HEX_HASH = /(?<![0-9a-z@+_%])(?<![0-9a-z]\.)(?=[0-9]*[a-f])[0-9a-f]{7,64}(?![0-9a-z@+_%]|\.[0-9a-z])/gi;
const ROUND_HASH = /(?<=Changelog: \w+ \d+\.\d+\.\d+ )(?=[0-9]*[a-f])[0-9a-f]{12}(?![0-9a-z@+_%]|\.[0-9a-z])/gi;
const noReply = (text: string) => normalizeText(text).replace(NOREPLY, "[no-reply address]");
// The text in its canonical form first, so nothing invisible splits an address the placeholder would then miss.
export function shown(text: string): string {
  return noReply(text).replace(ROUND_HASH, "[hash]").replace(HEX_HASH, (h) => (/\d{8}/.test(h) && h.length !== 40 && h.length !== 64 ? h : "[hash]"));
}

// A term as it is written where its own spacing and punctuation can't be, or just isn't (a branch name, an address,
// a login, a sentence that drops a full stop): the list's own patterns (review/core.ts loadTerms) want the term's
// exact characters with whitespace between its words. So each plain term is also read two more ways, both with
// accents folded and case ignored. As its words in a row, whatever non-letters sit between them on either side:
// "St. Mary Hospital" is st-mary-hospital, "St Mary Hospital" and st_mary,hospital. And, for a term that holds
// anything but letters and digits, run together (5 characters or more, so two initials never match everything)
// inside one word of the text reduced the same way: AcmeCorp, claude/acmecorp-fix, obrienco.
const SEPARATORS = /[-_./+]+/g;       // for the list's own patterns: read once more with these as a space
const fold = (t: string) => t.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
const wordsOf = (t: string) => fold(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function looseTerms(termsText: string): { line: number; words: string; joined: string | null }[] {
  const out: { line: number; words: string; joined: string | null }[] = [];
  termsText.split(/\r?\n/).forEach((l, i) => {
    const t = normalizeText(l).trim();
    if (!t || t.startsWith("#") || t.startsWith("re:")) return;
    const w = wordsOf(t), joined = w.join("");
    if (w.length) out.push({ line: i + 1, words: ` ${w.join(" ")} `, joined: /[^\p{L}\p{N}]/u.test(t) && joined.length >= 5 ? joined : null });
  });
  return out;
}

// Every problem in the texts, as "<where>: <which rule>"; none means clean. An empty text has nothing to check.
export function checkPublicText(parts: PublicText[], termsText: TermsText): string[] {
  const loaded = loadTerms(termsText);
  if (termsText === null) return ["can't be checked: there is no private-terms list at the path named (PUBLIC_TEXT_TERMS, or --terms)"];
  if (!loaded.terms) return [`can't be checked: ${loaded.error}`];
  const loose = typeof termsText === "string" ? looseTerms(termsText) : [];
  const problems: string[] = [];
  for (const p of parts) {
    if (!p.text.trim()) continue;
    const why = new Set<string>();
    const raw = normalizeText(p.text), spaced = raw.replace(SEPARATORS, " ");
    for (const e of loaded.terms.entries) if (e.re.test(raw) || e.re.test(spaced)) why.add(`private term on line ${e.line} of the list`);
    // A percent-escape (%20) is the character it stands for, never two digits of a word.
    const open = raw.replace(/%[0-9a-f]{2}/gi, "-");
    const row = ` ${wordsOf(open).join(" ")} `, words = open.split(" ").map((w) => wordsOf(w).join(""));
    for (const t of loose) if (row.includes(t.words) || (t.joined && words.some((w) => w.includes(t.joined!)))) why.add(`private term on line ${t.line} of the list`);
    const rules = (body: string) => { const c = privacyCheck({ id: "public-text", topic: "public text", question: "public text", body, needs_facts: false, consequential: false }, termsText);
      return c.ok ? [] : (c as { why: string[] }).why; };
    const plain = noReply(p.text);
    if (plain.length > LIMITS.body) why.add(`over ${LIMITS.body} characters, too long to check`);
    else {
      // The email rule first, on the text before any hash placeholder, so a placeholder can never hide an address.
      for (const w of rules(plain)) if (w === "an email address") why.add(w);
      for (const w of rules(shown(p.text))) why.add(w);
    }
    for (const w of why) problems.push(`${p.what}: ${w}`);
  }
  return problems;
}

// The commits git lists for these arguments (a range, or a commit with --not ...), each as its message and its
// author and committer lines. cwd is the repository; a hook's own GIT_DIR, when git set one, names the same one.
export function commitTexts(cwd: string, revs: string[]): PublicText[] | { error: string } {
  const g = spawnSync("git", ["log", "-z", "--format=%H%n%an <%ae>%n%cn <%ce>%n%B", ...revs, "--"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  if (g.status !== 0) return { error: `git couldn't list the commits (${revs.join(" ")})` };
  const out: PublicText[] = [];
  for (const rec of String(g.stdout).split("\0")) {
    if (!rec.trim()) continue;
    const [sha, author, committer, ...message] = rec.split("\n");
    const id = `commit ${sha.slice(0, 10)}`;
    out.push({ what: `${id}, its message`, text: message.join("\n") }, { what: `${id}, its author`, text: author }, { what: `${id}, its committer`, text: committer });
  }
  return out;
}

export function readTerms(file: string): TermsText {
  let raw: Buffer;
  try { raw = readFileSync(file); }
  catch (e) { return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? null : new TermsUnreadable(`the private-terms list is there but can't be read (${(e as NodeJS.ErrnoException)?.code ?? "error"})`); }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(raw); }
  catch { return new TermsUnreadable("the private-terms list isn't valid UTF-8 text"); }
}

// What a push is about to publish (the hook's stdin lines): each pushed branch's name, and the commits this checkout
// hasn't seen on a branch of the remote being pushed to (a commit already on another remote is still new there). A
// push by address has no remote name: then the commits not seen on any remote. A deletion publishes nothing.
export function pushTexts(cwd: string, remote: string, lines: string[]): PublicText[] | { error: string } {
  const seen = /^[A-Za-z0-9._-]+$/.test(remote) ? `--remotes=${remote}` : "--remotes";
  const out: PublicText[] = [];
  for (const line of lines) {
    const [, localSha, remoteRef] = line.trim().split(/\s+/);
    if (!remoteRef || !localSha || /^0+$/.test(localSha)) continue;
    out.push({ what: "the branch name", text: remoteRef.replace(/^refs\/(heads|tags)\//, "") });
    const c = commitTexts(cwd, [localSha, "--not", seen]);
    if ("error" in c) return c;
    out.push(...c);
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2), opt: Record<string, string> = {};
  const fail = (m: string): never => { console.error(m); process.exit(2); };
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    if (!/^--(dir|base|head|branch|title|title-file|body-file|terms)$/.test(k) || args[i + 1] === undefined)
      fail("usage: public-text-check.ts [--dir <checkout>] [--base <ref> --head <ref>] [--branch <name>] [--title <text> | --title-file <file>] [--body-file <file>] [--terms <file>]");
    opt[k.slice(2)] = args[i + 1];
  }
  const termsFile = opt.terms ?? process.env.PUBLIC_TEXT_TERMS;
  if (!termsFile) fail("no private-terms list named (--terms <file> or PUBLIC_TEXT_TERMS), so nothing can be checked");
  const ref = /^(?!-)[A-Za-z0-9._\/~^-]{1,200}$/;
  const file = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return fail(`${f} can't be read`); } };
  const parts: PublicText[] = [];
  if ((opt.base === undefined) !== (opt.head === undefined)) fail("--base and --head go together");
  if (opt.base !== undefined) {
    if (!ref.test(opt.base) || !ref.test(opt.head)) fail("--base and --head must be plain refs");
    const c = commitTexts(opt.dir ?? ".", [`${opt.base}..${opt.head}`]);
    if ("error" in c) fail(c.error);
    parts.push(...(c as PublicText[]));
  }
  if (opt.branch !== undefined) parts.push({ what: "the branch name", text: opt.branch });
  if (opt.title !== undefined || opt["title-file"] !== undefined) parts.push({ what: "the pull request's title", text: opt.title ?? file(opt["title-file"]) });
  if (opt["body-file"] !== undefined) parts.push({ what: "the pull request's description", text: file(opt["body-file"]) });
  if (!parts.length) fail("nothing to check: give --base and --head, --branch, --title or --body-file");
  const blank = parts.find((p) => !p.what.startsWith("commit ") && !p.text.trim());
  if (blank) fail(`nothing to check: ${blank.what} is empty`);
  const problems = checkPublicText(parts, readTerms(termsFile!));
  if (problems.length) { console.error(problems.join("\n")); process.exit(problems[0].startsWith("can't be checked") ? 2 : 1); }
  console.log(`clean: ${parts.filter((p) => p.text.trim()).length} text(s) checked`);
}
