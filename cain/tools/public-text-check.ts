// The privacy check for what a push makes public besides its files: commit messages, authors and committers, ref
// names, annotated tags' text, and a pull request's title and description. Same rules as the review's diff check
// (review/core.ts privacyCheck): the owner's private-terms list and the built-in patterns (email, phone, account, SSN).
// Fails closed: no list, an unreadable one or a text too long to check is a problem, never a pass. As in the diff,
// only a hex hash and a no-reply address get a placeholder, and the owner's terms run on the text before any
// placeholder. A finding names where it is and the rule or list line, never the text that matched.
//
//   bun cain/tools/public-text-check.ts [--dir <checkout>] [--base <ref> --head <ref>] [--branch <name>]
//       [--title <text> | --title-file <file>] [--body-file <file>] [--terms <file>]
//   The list: --terms, or PUBLIC_TEXT_TERMS (a copy kept outside any repository). Each option once. Exit 0 clean,
//   1 a finding (on stderr), 2 it couldn't check. Laptop only; the pre-push hook (record-prepush.ts) runs it too.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { LIMITS, TermsUnreadable, loadTerms, normalizeText, privacyCheck, type TermsText } from "../rootfs/opt/cain/review/core.ts";

export type PublicText = { what: string; text: string };

// A no-reply address ends where it ends: <name>@users.noreply.github.com.<more> isn't one.
const NOREPLY = /(?<![A-Z0-9._%+-])(?:noreply@[A-Z0-9.-]+\.[A-Z]{2,}|[A-Z0-9._%+-]+@users\.noreply\.github\.com)(?![A-Z0-9-]|\.[A-Z0-9])/gi;
// A hash never touches an address or a longer token. One with 8 digits in a row stays a number for the rules, unless
// it is a whole commit or digest (40 or 64 hex digits) or the round line's hash (Changelog: <App> <version> <hash>).
const HEX_HASH = /(?<![0-9a-z@+_%])(?<![0-9a-z]\.)(?=[0-9]*[a-f])[0-9a-f]{7,64}(?![0-9a-z@+_%]|\.[0-9a-z])/gi;
const ROUND_HASH = /(?<=Changelog: \w+ \d+\.\d+\.\d+ )(?=[0-9]*[a-f])[0-9a-f]{12}(?![0-9a-z@+_%]|\.[0-9a-z])/gi;
const noReply = (text: string) => normalizeText(text).replace(NOREPLY, "[no-reply address]");
export function shown(text: string): string {
  return noReply(text).replace(ROUND_HASH, "[hash]").replace(HEX_HASH, (h) => (/\d{8}/.test(h) && h.length !== 40 && h.length !== 64 ? h : "[hash]"));
}

// Each plain term is also read as its words, accents folded and case ignored: bounded, with any run of non-letters
// (or none) between its words and punctuation inside one ("Smith-Jones Clinic" is also smith_jonesclinic); and, once
// its words joined are 5 characters or more, anywhere inside a longer token too (zarvo42 for "Zarvo"). No global regex.
const SEPARATORS = /[-_./+]+/g;       // the list's own patterns run once more with these read as a space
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

// Percent-escapes read as the UTF-8 they stand for, up to three times over; a broken escape stays text, never throws.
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

// Every problem, as "<where>: <which rule>"; none means clean. Each text is read as written and percent-decoded.
export function checkPublicText(parts: PublicText[], termsText: TermsText): string[] {
  const loaded = loadTerms(termsText);
  if (termsText === null) return ["can't be checked: there is no private-terms list at the path named (PUBLIC_TEXT_TERMS, or --terms)"];
  if (!loaded.terms) return [`can't be checked: ${loaded.error}`];
  const loose = typeof termsText === "string" ? looseTerms(termsText) : [];
  const own = loaded.terms.entries.map((e) => ({ line: e.line, re: new RegExp(e.re.source, e.re.flags.replace(/[gy]/g, "")) }));
  const rules = (body: string) => { const c = privacyCheck({ id: "public-text", topic: "public text", question: "public text", body, needs_facts: false, consequential: false }, termsText);
    return c.ok ? [] : (c as { why: string[] }).why; };
  const problems: string[] = [];
  for (const p of parts) {
    if (!p.text.trim()) continue;
    const why = new Set<string>();
    for (const reading of new Set([p.text, percentDecoded(p.text)])) {
      const raw = normalizeText(reading), spaced = raw.replace(SEPARATORS, " ");
      for (const e of own) if (e.re.test(raw) || e.re.test(spaced)) why.add(`private term on line ${e.line} of the list`);
      const folded = fold(raw);
      for (const t of loose) if (t.bounded.test(folded) || t.inside?.test(folded)) why.add(`private term on line ${t.line} of the list`);
      const plain = noReply(reading);
      if (plain.length > LIMITS.body) why.add(`over ${LIMITS.body} characters, too long to check`);
      else {
        // The email rule first, before any hash placeholder, so a placeholder never hides an address.
        for (const w of rules(plain)) if (w === "an email address") why.add(w);
        for (const w of rules(shown(reading))) why.add(w);
      }
    }
    for (const w of why) problems.push(`${p.what}: ${w}`);
  }
  return problems;
}

// The commits git lists for these arguments, each as its message, author and committer.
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

// A tag message without its signature's bytes. Only a trailing block that is exactly a known signature loses them:
// from the last BEGIN line (as git reads one) to the message's end, either a PGP signature (armor headers, a blank
// line, base64 of nothing but whole signature packets, an optional =checksum that must match) or an SSH signature
// (base64 of one SSHSIG blob read to its last byte). Only the base64 and the checksum line go: a PGP block's armor
// headers (Comment:, Version:, any) stay, checked as text. Anything else, a quoted header, a fake block, text inside
// or after one, is checked whole; and text a signer put inside a signature (a PGP notation or signer's user id, an SSH
// namespace or reserved field) is added to it decoded, since its base64 shows nothing.
const ARMOR = /^-----BEGIN (PGP|SSH) SIGNATURE-----\n((?:[^\n]*\n)*?)-----END \1 SIGNATURE-----\n?$/;
export function unsigned(message: string): string {
  const at = message.lastIndexOf("-----BEGIN ");
  if (at < 0 || (at > 0 && message[at - 1] !== "\n")) return message;
  const m = ARMOR.exec(message.slice(at));
  if (!m) return message;
  let lines = m[2].split("\n").slice(0, -1), sum: string | undefined, headers = "";
  if (m[1] === "PGP") {
    const blank = lines.indexOf("");
    if (blank < 0 || !lines.slice(0, blank).every((l) => /^[A-Za-z][A-Za-z0-9-]*: \S/.test(l))) return message;
    headers = lines.slice(0, blank).map((l) => `${l}\n`).join("");
    lines = lines.slice(blank + 1);
    if (/^=[A-Za-z0-9+\/]{4}$/.test(lines.at(-1) ?? "")) sum = lines.pop()!.slice(1);
  }
  const b64 = lines.join("");
  if (!lines.every((l) => /^[A-Za-z0-9+\/=]+$/.test(l)) || !/^[A-Za-z0-9+\/]+={0,2}$/.test(b64)) return message;
  const bytes = Buffer.from(b64, "base64");
  if (bytes.toString("base64") !== b64) return message;
  const said: string[] = [];
  const ok = m[1] === "SSH" ? isSshSig(bytes, said) : isPgpSigs(bytes, said) && (sum === undefined || Buffer.from(sum, "base64").readUIntBE(0, 3) === crc24(bytes));
  return ok ? message.slice(0, at) + headers : message + said.map((t) => `${t}\n`).join("");
}
// SSHSIG: magic, version 1, five length-prefixed fields (public key, namespace, reserved, hash, signature), with
// git's namespace and nothing in the reserved field: anything else could carry text, so the block is checked whole.
// The namespace and reserved field are added decoded whenever the block stays, even when the fields after them are cut.
function isSshSig(b: Buffer, said: string[]): boolean {
  if (b.length < 10 || b.toString("latin1", 0, 6) !== "SSHSIG" || b.readUInt32BE(6) !== 1) return false;
  let i = 10;
  const fields: Buffer[] = [];
  while (fields.length < 5 && i + 4 <= b.length && i + 4 + b.readUInt32BE(i) <= b.length) {
    const n = b.readUInt32BE(i);
    fields.push(b.subarray(i + 4, i + 4 + n)); i += 4 + n;
  }
  if (fields.length === 5 && i === b.length && fields[1].toString("latin1") === "git" && fields[2].length === 0) return true;
  said.push(...fields.slice(1, 3).map((f) => f.toString("utf8")));
  return false;
}
// A version 4 signature packet's body read to its last byte: its subpacket areas whole, a creation time among the
// hashed ones, and the signature's own numbers in the shape its algorithm gives. Every subpacket, hashed or not, must
// be one of the plain kinds below at its own size; any other (a notation, a signer's user id, a policy URI, a
// preferred keyserver, a regular expression, a revocation reason, an embedded signature, an experimental or unknown
// kind) could carry text a signer chose: then it isn't left off, and its data is added decoded. A version 5 or 6
// signature, or one by an algorithm not listed, is never left off either. Every subpacket that can be read is decoded,
// whatever else fails: both areas of a version 4, 5 or 6 signature, the second even when the first's subpackets break.
const SIG_SHAPE: Record<number, number[] | number> = { 1: [1], 3: [1], 17: [2], 19: [2], 22: [2], 27: 64, 28: 114 };
// Subpacket kind: the data sizes it may have. Creation and expiry times, exportable, trust level, revocable, key
// expiry, revocation key, issuer key id, primary user id, key flags, keyserver and feature flags, issuer and intended
// recipient fingerprints (version 4 or 6 keys).
const PLAIN_SUBPACKET: Record<number, number[]> = { 2: [4], 3: [4], 4: [1], 5: [2], 7: [1], 9: [4], 12: [22, 34], 16: [8], 23: [1], 25: [1],
  27: [1, 2], 30: [1], 33: [21, 33], 35: [21, 33] };
function isPgpSig(b: Buffer, said: string[]): boolean {
  const width = b[0] === 4 ? 2 : b[0] === 5 || b[0] === 6 ? 4 : 0;   // an area's length field: 4 bytes from version 5
  if (!width) return false;
  const shape = SIG_SHAPE[b[2]];
  let i = 4, created = false, ok = b[0] === 4 && shape !== undefined;
  for (const hashed of [true, false]) {
    if (i + width > b.length) return false;
    const end = i + width + b.readUIntBE(i, width);
    if (end > b.length) return false;
    for (i += width; i < end;) {
      const o = b[i++];
      let len = 0;
      if (o < 192) len = o;
      else if (o < 255) { if (i < end) len = ((o - 192) << 8) + b[i++] + 192; }
      else if (i + 4 <= end) { len = b.readUInt32BE(i); i += 4; }
      if (len < 1 || i + len > end) { ok = false; break; }
      const type = b[i] & 0x7f;
      if (!PLAIN_SUBPACKET[type]?.includes(len - 1)) {
        ok = false;
        const d = b.subarray(i + 1, i + len), n = d.length >= 8 ? d.readUInt16BE(4) : -1, v = d.length >= 8 ? d.readUInt16BE(6) : -1;
        said.push(type === 20 && 8 + n + v === d.length ? `${d.toString("utf8", 8, 8 + n)} ${d.toString("utf8", 8 + n)}` : d.toString("utf8"));
      }
      if (type === 2 && hashed && len === 5) created = true;
      i += len;
    }
    i = end;
  }
  if (!ok || !created || i + 2 > b.length) return false;
  i += 2;   // the hash's first two bytes
  if (typeof shape === "number") return i + shape === b.length;
  for (let n = 0; n < shape[0]; n++) {
    if (i + 2 > b.length) return false;
    const bits = b.readUInt16BE(i);
    i += 2 + Math.ceil(bits / 8);
    if (bits === 0 || i > b.length) return false;
  }
  return i === b.length;
}
// OpenPGP packets, every one a signature (tag 2) of definite length that isPgpSig reads whole. Every packet that can
// be framed is read, whatever the ones before it were: a signature's subpackets, and any other packet (a user id, a
// literal) whole, are added decoded.
function isPgpSigs(b: Buffer, said: string[]): boolean {
  let i = 0, ok = b.length > 0;
  while (i < b.length) {
    const h = b[i++];
    let tag: number, len: number;
    if (!(h & 0x80)) return false;
    if (h & 0x40) {
      tag = h & 0x3f;
      const o = b[i++];
      if (o === undefined || (o >= 224 && o < 255)) return false;
      if (o < 192) len = o;
      else if (o < 224) { if (i >= b.length) return false; len = ((o - 192) << 8) + b[i++] + 192; }
      else { if (i + 4 > b.length) return false; len = b.readUInt32BE(i); i += 4; }
    } else {
      tag = (h >> 2) & 0xf;
      const n = [1, 2, 4][h & 3];
      if (!n || i + n > b.length) return false;
      len = b.readUIntBE(i, n); i += n;
    }
    if (i + len > b.length) return false;
    const body = b.subarray(i, i + len);
    if (tag !== 2) { ok = false; said.push(body.toString("utf8")); }
    else if (!isPgpSig(body, said)) ok = false;
    i += len;
  }
  return ok;
}
function crc24(b: Buffer): number {
  let c = 0xb704ce;
  for (const x of b) { c ^= x << 16; for (let k = 0; k < 8; k++) { c <<= 1; if (c & 0x1000000) c ^= 0x1864cfb; } }
  return c & 0xffffff;
}

// An annotated tag's name, tagger and message (unsigned), and those of any tag it points to in turn.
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

// git's pre-push input, read strictly from the right: each non-empty line ends <local object id> <remote ref> <remote
// object id>, split on single ASCII spaces, each id 40 or 64 lowercase hex digits, and the local ref is everything
// before (a source expression such as main@{1 day ago} holds spaces). Any other shape (a tab, a trailing space, a
// missing field, a short id) is an error the hook refuses on: a field is never guessed at.
export type PushRecord = { localRef: string; localSha: string; remoteRef: string; remoteSha: string };
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export function pushRecords(input: string): PushRecord[] | { error: string } {
  const out: PushRecord[] = [];
  const lines = input.split("\n");
  for (const [n, line] of lines.entries()) {
    if (line === "") continue;
    const f = line.split(" ");
    const [remoteSha, remoteRef, localSha] = [f.pop(), f.pop(), f.pop()], localRef = f.join(" ");
    if (!localRef || !remoteRef || !OBJECT_ID.test(localSha ?? "") || !OBJECT_ID.test(remoteSha ?? ""))
      return { error: `git's push input line ${n + 1} isn't <local ref> <object id> <remote ref> <object id>, read from the right on single spaces with real ids, so what this push would make public can't be read` };
    out.push({ localRef, localSha: localSha!, remoteRef: remoteRef!, remoteSha: remoteSha! });
  }
  return out;
}

// What a push is about to publish: each ref name, each annotated tag's text, and every commit not known to be on the
// destination. Known there means only what that destination has: the remote's own object ids git gives on this push's
// lines, and the refs read from the URL git pushes to, now (git ls-remote). Never a remote name's tracking refs, which
// may hold what was fetched from a URL it no longer has; a commit on a private mirror is never taken as public. The
// URL is read only when it can only be the destination (destinationReadable); otherwise, or when the destination
// can't be read, every commit is checked. A deletion publishes nothing.
export function pushTexts(cwd: string, url: string, records: PushRecord[]): PublicText[] | { error: string } {
  const git = (args: string[], input?: string) => spawnSync("git", args, { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024, input,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  const ids = new Set(records.map((r) => r.remoteSha));
  const listed = destinationReadable(url) && git(["ls-remote", "--get-url", url]).stdout === `${url}\n` ? listRemote(cwd, url) : null;
  if (listed && listed.status !== 0) console.error("privacy check: the destination's refs couldn't be read, so every commit this push carries was checked");
  if (listed?.status === 0) for (const l of String(listed.stdout).split("\n")) { const id = l.split("\t")[0]; if (/^[0-9a-f]{40,64}$/.test(id)) ids.add(id); }
  const asked = [...ids].filter((id) => !/^0+$/.test(id));
  const have = asked.length ? git(["cat-file", "--batch-check=%(objectname)"], asked.join("\n") + "\n") : null;
  const not = have?.status === 0 ? String(have.stdout).split("\n").filter((l) => /^[0-9a-f]{40,64}$/.test(l)) : [];
  const refs = records.map((r) => [r.localRef, r.localSha, r.remoteRef, r.remoteSha]);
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

// git ls-remote of the pushed URL that can't hang: ssh in batch mode (never a passphrase or host key prompt), with the
// ssh command git would use otherwise (GIT_SSH_COMMAND, core.sshCommand, GIT_SSH, ssh), and cut off after 15 seconds.
function listRemote(cwd: string, url: string) {
  const configured = spawnSync("git", ["config", "--get", "core.sshCommand"], { cwd, encoding: "utf8", timeout: 15_000 });
  const ssh = process.env.GIT_SSH_COMMAND || (configured.status === 0 ? String(configured.stdout).replace(/\n$/, "") : "")
    || (process.env.GIT_SSH ? `'${process.env.GIT_SSH.replaceAll("'", "'\\''")}'` : "ssh");
  return spawnSync("git", ["ls-remote", url], { cwd, encoding: "utf8", timeout: 15_000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes` } });
}

// Whether git's pushed URL names one place whatever remotes are configured: an absolute URL (scheme://...), an scp-style
// address (host:path, a colon before any slash) or an absolute path. A relative path could be read as a remote's name
// (git ls-remote pub reads the remote pub, which may fetch from a private mirror), so it is never read; nor is any URL
// git expands to something else (a remote of that name, an insteadOf), which pushTexts asks git with --get-url.
export function destinationReadable(url: string): boolean {
  return !url.startsWith("-") && (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) || /^[^\/:]+:/.test(url) || /^(?:\/|[A-Za-z]:[\\\/]|\\\\)/.test(url));
}

// A remote's identity: its URL exactly as git gives it (never trimmed: a path ending in a space is another
// repository), less only what can't tell two repositories apart (the host's case, an http(s) login, trailing
// slashes). Scheme, ssh user, port and the path's case all count, so ssh://host:2222/Private.git is not
// ssh://host/private.git, and a URL, its scp-like form (host:path) and its .git-less form are three remotes.
export function remoteId(u: string): string {
  const s = u.replace(/(.)\/+$/, "$1");
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:([^@\/]*)@)?([^\/:?#@]+)(?::(\d+))?(\/[^?#]*)?$/i.exec(s);
  if (url) {
    const scheme = url[1].toLowerCase(), user = /^https?$/.test(scheme) ? "" : url[2] ?? "";
    return `${scheme}://${user ? `${user}@` : ""}${url[3].toLowerCase()}${url[4] ? `:${url[4]}` : ""}${url[5] ?? ""}`;
  }
  if (/^[A-Za-z]:/.test(s)) return s;   // a Windows drive (C:/repo, C:\\repo) is a path, never an scp host
  const scp = /^(?:([^@\/:]+)@)?([^\/:]+):([^]*)$/.exec(s);
  return scp ? `scp:${scp[1] ? `${scp[1]}@` : ""}${scp[2].toLowerCase()}:${scp[3]}` : s;
}

// Whether the hook's URL is a remote named private (PUBLIC_TEXT_PRIVATE_REMOTE: whole URLs, space or comma separated,
// each matched to the URL by remoteId, never as part of it; list every form a remote is pushed by). Unset means the
// record's own forms. Set but blank, written as a pattern, or with whitespace at its start or end (which
// could be a separator or part of a path), it names nothing for sure: an error the hook refuses on.
export const PRIVATE_REMOTE_DEFAULT = "https://github.com/HyndeSyte/org.git https://github.com/HyndeSyte/org git@github.com:HyndeSyte/org.git ssh://git@github.com/HyndeSyte/org.git";
export function isPrivateRemote(value: string | undefined, url: string): boolean | { error: string } {
  const v = value ?? PRIVATE_REMOTE_DEFAULT;
  if (!v.trim()) return { error: "PUBLIC_TEXT_PRIVATE_REMOTE is set but empty, so it names no private remote. Set it to the private remote's whole URL, or unset it for the record." };
  if (/^\s|\s$/.test(v))
    return { error: "PUBLIC_TEXT_PRIVATE_REMOTE starts or ends with whitespace, so which remote it names is ambiguous (a path can end in a space). Write each whole URL with nothing before the first or after the last." };
  const entries = v.split(/[\s,]+/).filter(Boolean);
  if (entries.some((e) => /[\\^$*()[\]|?{}]/.test(e)))
    return { error: "PUBLIC_TEXT_PRIVATE_REMOTE looks like a pattern; it takes the private remote's whole URL (space separated for more than one), never a pattern." };
  const to = remoteId(url);
  return to !== "" && entries.some((e) => remoteId(e) === to);
}

if (import.meta.main) {
  const args = process.argv.slice(2), opt: Record<string, string> = {};
  const fail = (m: string): never => { console.error(m); process.exit(2); };
  const usage = "usage: public-text-check.ts [--dir <checkout>] [--base <ref> --head <ref>] [--branch <name>] [--title <text> | --title-file <file>] [--body-file <file>] [--terms <file>]";
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i];
    if (!/^--(dir|base|head|branch|title|title-file|body-file|terms)$/.test(k) || args[i + 1] === undefined) fail(usage);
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
