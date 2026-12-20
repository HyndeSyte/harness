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
// Each option once: a repeated option, or --title with --title-file, is a usage error (exit 2).
//
// Laptop only, like everything in cain/tools/. The pre-push hook (record-prepush.ts) runs it first on every push
// (all but one to a remote named private) when PUBLIC_TEXT_TERMS is set: the commits not known to be on the
// destination, annotated tags' text and the ref names.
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
// exact characters with whitespace between its words. So each plain term is also read as its words (its runs of
// letters and digits), accents folded and case ignored, two more ways. Bounded, as a word of its own: between two
// of its words any run of non-letters or none at all, so every mix of joined and separated words counts ("Smith-Jones
// Clinic" is also SmithJones Clinic, smith_jonesclinic, St Mary Hospital is st-mary-hospital), and inside one of its
// words punctuation but no space ("AcmeCorp" is also Acme-Corp, a.c.m.e.corp). And, once its words run together are 5
// characters or more (so two initials never match everything), anywhere, inside a longer token too, its words run
// together with punctuation but no space between letters: jane42 and claude/janefix for "Janef", AcmeCorp42.
// None of these is a global pattern, so a test never carries a position over from one text to the next.
const SEPARATORS = /[-_./+]+/g;       // for the list's own patterns: read once more with these as a space (replace only)
const fold = (t: string) => t.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
const wordsOf = (t: string) => fold(t).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const AN = "\\p{L}\\p{N}";
const escRe = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const inWord = (w: string) => [...w].map(escRe).join(`[^${AN}\\s]*`);
export type LooseTerm = { line: number; bounded: RegExp; inside: RegExp | null };
export function looseTerms(termsText: string): LooseTerm[] {
  const out: LooseTerm[] = [];
  termsText.split(/\r?\n/).forEach((l, i) => {
    const t = normalizeText(l).trim();
    if (!t || t.startsWith("#") || t.startsWith("re:")) return;
    const w = wordsOf(t), joined = w.join("");
    if (!w.length) return;
    out.push({ line: i + 1, bounded: new RegExp(`(?<![${AN}])${w.map(inWord).join(`[^${AN}]*`)}(?![${AN}])`, "u"),
      inside: joined.length >= 5 ? new RegExp(inWord(joined), "u") : null });
  });
  return out;
}

// The text with its percent-escapes read as the UTF-8 they stand for (Acm%65%20Corp is Acme Corp, Zo%C3%AB is Zoë),
// read again up to twice more for an escape escaped once more. A run that isn't valid UTF-8 reads as U+FFFD where it
// breaks, and anything that isn't a %XX escape (%zz, a lone %) stays as written: it never throws.
export function percentDecoded(text: string): string {
  let out = text;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) =>
      new TextDecoder("utf-8").decode(Uint8Array.from(run.slice(1).split("%"), (h) => parseInt(h, 16))));
    if (next === out) break;
    out = next;
  }
  return out;
}

// Every problem in the texts, as "<where>: <which rule>"; none means clean. An empty text has nothing to check. Each
// text is read as written and, when it holds percent-escapes, as they decode, and every rule runs on both readings.
export function checkPublicText(parts: PublicText[], termsText: TermsText): string[] {
  const loaded = loadTerms(termsText);
  if (termsText === null) return ["can't be checked: there is no private-terms list at the path named (PUBLIC_TEXT_TERMS, or --terms)"];
  if (!loaded.terms) return [`can't be checked: ${loaded.error}`];
  const loose = typeof termsText === "string" ? looseTerms(termsText) : [];
  const rules = (body: string) => { const c = privacyCheck({ id: "public-text", topic: "public text", question: "public text", body, needs_facts: false, consequential: false }, termsText);
    return c.ok ? [] : (c as { why: string[] }).why; };
  const problems: string[] = [];
  for (const p of parts) {
    if (!p.text.trim()) continue;
    const why = new Set<string>();
    for (const reading of new Set([p.text, percentDecoded(p.text)])) {
      const raw = normalizeText(reading), spaced = raw.replace(SEPARATORS, " ");
      for (const e of loaded.terms.entries) {
        e.re.lastIndex = 0;
        const hit = e.re.test(raw);
        e.re.lastIndex = 0;
        if (hit || e.re.test(spaced)) why.add(`private term on line ${e.line} of the list`);
        e.re.lastIndex = 0;
      }
      const folded = fold(raw);
      for (const t of loose) if (t.bounded.test(folded) || t.inside?.test(folded)) why.add(`private term on line ${t.line} of the list`);
      const plain = noReply(reading);
      if (plain.length > LIMITS.body) why.add(`over ${LIMITS.body} characters, too long to check`);
      else {
        // The email rule first, on the text before any hash placeholder, so a placeholder can never hide an address.
        for (const w of rules(plain)) if (w === "an email address") why.add(w);
        for (const w of rules(shown(reading))) why.add(w);
      }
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

// A tag message without its signature: only a complete, recognised block at the very end is left off, from the last
// BEGIN line (as git reads a signature) through its own END line as the message's last line, every line between them
// armor (base64 or blank). Anything else, a quoted header, a block with text after it or inside it, is checked whole.
const SIGNATURE = /(?:^|\n)-----BEGIN (PGP SIGNATURE|PGP MESSAGE|SIGNED MESSAGE|SSH SIGNATURE)-----\n(?:[A-Za-z0-9+\/=]*\n)*-----END \1-----\n?$/;
export function unsigned(message: string): string {
  const begin = message.lastIndexOf("-----BEGIN ");
  if (begin < 0 || (begin > 0 && message[begin - 1] !== "\n")) return message;
  const m = SIGNATURE.exec(message.slice(begin > 0 ? begin - 1 : 0));
  return m && m.index === 0 ? message.slice(0, begin) : message;
}

// An annotated tag's own text, as git cat-file tag gives it: its name, its tagger and its message (a trailing signature
// block left off, unsigned above), for the tag object and any tag it points to in turn. Nothing for a commit or anything else.
export function tagTexts(cwd: string, sha: string): PublicText[] | { error: string } {
  const out: PublicText[] = [];
  for (let obj = sha, depth = 0; depth < 10; depth++) {
    const kind = spawnSync("git", ["cat-file", "-t", obj], { cwd, encoding: "utf8", timeout: 60_000 });
    if (kind.status !== 0) return { error: `git couldn't read the object ${obj.slice(0, 10)}` };
    if (String(kind.stdout).trim() !== "tag") return out;
    const g = spawnSync("git", ["cat-file", "tag", obj], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
    if (g.status !== 0) return { error: `git couldn't read the tag ${obj.slice(0, 10)}` };
    const text = String(g.stdout), cut = text.indexOf("\n\n");
    const head = (cut < 0 ? text : text.slice(0, cut)).split("\n"), body = cut < 0 ? "" : text.slice(cut + 2);
    const field = (k: string) => head.find((l) => l.startsWith(`${k} `))?.slice(k.length + 1) ?? "";
    const id = `tag ${obj.slice(0, 10)}`;
    out.push({ what: `${id}, its name`, text: field("tag") },
      { what: `${id}, its tagger`, text: field("tagger").replace(/\s+\d+\s+[+-]\d{4}$/, "") },
      { what: `${id}, its message`, text: unsigned(body) });
    obj = field("object");
    if (!/^[0-9a-f]{40,64}$/.test(obj)) return out;
  }
  return { error: `the tag ${sha.slice(0, 10)} points through too many tags` };
}

// What a push is about to publish (the hook's args and stdin lines): each pushed ref's name, the text of each
// annotated tag pushed, and every commit it carries that isn't known to be on the destination already. Known there
// means only: the remote's own sha on a line of this push (non-zero, and here), and, for a push to a remote named in
// this checkout's config (git passes its name, not its address), that remote's own tracking refs, but only when they
// were fetched from where this push goes: the remote's fetch URL and its one effective push URL both the URL git passes
// the hook. A push by address (git passes the address as the name too), to a name this checkout doesn't know, or to a
// remote that fetches from one place and pushes to another (a private fetch URL, a public pushurl), or whose URLs can't
// be read, has no tracking refs to trust, so every commit it carries is checked; a commit seen on some other remote (a
// private mirror) is never taken as public. A deletion publishes nothing.
export function pushTexts(cwd: string, remote: string, url: string, lines: string[]): PublicText[] | { error: string } {
  const git = (args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 60_000 });
  const urls = (...a: string[]) => { const g = git(["remote", "get-url", ...a, "--", remote]); return g.status === 0 ? String(g.stdout).split("\n").filter(Boolean) : []; };
  const named = remote !== url && /^[A-Za-z0-9._-]+$/.test(remote) && !remote.startsWith(".")
    && git(["config", "--get", `remote.${remote}.url`]).status === 0
    && urls().join("\n") === url && urls("--push", "--all").join("\n") === url;
  const refs = lines.map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 4 && f[2]);
  const known = [...new Set(refs.map((f) => f[3]).filter((sha) => /^[0-9a-f]{40,64}$/.test(sha) && !/^0+$/.test(sha)
    && git(["cat-file", "-e", sha]).status === 0))];
  const not = [...known, ...(named ? [`--glob=refs/remotes/${remote}/*`] : [])];
  const out: PublicText[] = [], seen = new Set<string>();
  for (const [, localSha, remoteRef] of refs) {
    if (!localSha || /^0+$/.test(localSha)) continue;
    out.push({ what: remoteRef.startsWith("refs/tags/") ? "the tag's ref name" : "the branch name", text: remoteRef.replace(/^refs\/(heads|tags)\//, "") });
    const t = tagTexts(cwd, localSha);
    if ("error" in t) return t;
    const c = commitTexts(cwd, [localSha, ...(not.length ? ["--not", ...not] : [])]);
    if ("error" in c) return c;
    for (const p of [...t, ...c]) if (!seen.has(p.what)) { seen.add(p.what); out.push(p); }
  }
  return out;
}

// A remote URL as its host and its address: scheme://[user@]host[:port]/path and [user@]host:path read as host/path
// (lowercase, no trailing / or .git), so one remote in any of its forms is one address; anything else (a local path)
// is only itself, as written. No host there means "".
function address(u: string): { host: string; key: string } {
  const s = u.trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@\/]*@)?([^\/:?#]*)(?::\d*)?(\/[^?#]*)?$/i.exec(s) ?? /^(?:[^@\/:]*@)?([^\/:]+):([^]*)$/.exec(s);
  if (!m || !m[1]) return { host: "", key: s.replace(/(.)\/+$/, "$1") };
  const host = m[1].toLowerCase();
  return { host, key: `${host}/${(m[2] ?? "").replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "").toLowerCase()}` };
}

// Whether the hook's URL is a remote named private (PUBLIC_TEXT_PRIVATE_REMOTE: one or more, space or comma separated).
// Each is a whole remote, matched as a whole, never as part of a URL: a URL in any form (or host/path), the same
// address; or a bare host, the URL's whole host. So "git" or "record" is a host no push goes to, and exempts nothing.
// Unset means the record (github.com/HyndeSyte/org). Set but blank, or written as a pattern, it can't name a remote:
// an error, which the hook refuses on, never a value that matches every URL.
export const PRIVATE_REMOTE_DEFAULT = "github.com/HyndeSyte/org";
export function isPrivateRemote(value: string | undefined, url: string): boolean | { error: string } {
  const v = value ?? PRIVATE_REMOTE_DEFAULT;
  if (!v.trim()) return { error: "PUBLIC_TEXT_PRIVATE_REMOTE is set but empty, so it names no private remote. Set it to the private remote's URL or host, or unset it for the record." };
  const entries = v.split(/[\s,]+/).filter(Boolean);
  if (entries.some((e) => /[\\^$*()[\]|?{}]/.test(e)))
    return { error: "PUBLIC_TEXT_PRIVATE_REMOTE looks like a pattern; it takes the private remote's whole URL or host (space separated for more than one), never a pattern." };
  const to = address(url);
  return entries.some((e) => !/[\/:]/.test(e) ? to.host !== "" && to.host === e.toLowerCase()
    : address(/^[^\/.:][^:]*\//.test(e) && !/^[a-z][a-z0-9+.-]*:/i.test(e) ? `https://${e}` : e).key === to.key);
}

if (import.meta.main) {
  const args = process.argv.slice(2), opt: Record<string, string> = {};
  const fail = (m: string): never => { console.error(m); process.exit(2); };
  const usage = "usage: public-text-check.ts [--dir <checkout>] [--base <ref> --head <ref>] [--branch <name>] [--title <text> | --title-file <file>] [--body-file <file>] [--terms <file>]";
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    if (!/^--(dir|base|head|branch|title|title-file|body-file|terms)$/.test(k) || args[i + 1] === undefined) fail(usage);
    // Each option once: a second one would silently replace the first, so what was checked wouldn't be what was given.
    if (Object.hasOwn(opt, k.slice(2))) fail(`${k} is given twice; give it once. ${usage}`);
    opt[k.slice(2)] = args[i + 1];
  }
  if (opt.title !== undefined && opt["title-file"] !== undefined) fail(`--title and --title-file are two titles; give one. ${usage}`);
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
