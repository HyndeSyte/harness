// Golden case: private detail stays out of the public repository. Nothing read the text that goes public beside a
// diff (commit messages, ref names, tags, a pull request's text). Invented terms only.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TermsUnreadable, privacyCheck } from "../rootfs/opt/cain/review/core.ts";
import { CAPS, PRIVATE_REMOTE_DEFAULT, type PublicText, checkPublicText, destinationReadable, isPrivateRemote, pushRecords, remoteId, shown, signatureHint, tagMessage } from "../tools/public-text-check.ts";
import REAL from "./real-signatures.json";
import { cleanEnv, sh } from "./rig.ts";

const TOOLS = resolve(import.meta.dir, "../tools");
const TERMS = "# the owner's list, invented\nAcme Corp\nZoë\nre:zorblax\\d+\n";
const LONG_TERMS = "Acme Corp\nZoë Zarvolinde\nre:zorblax\\d+\n";   // each too long to turn up by chance in random bytes
const at = (what: string, text: string) => [{ what, text }];
const check = (what: string, text: string, terms = TERMS) => checkPublicText(at(what, text), terms);
const term = (n: number, what = "m") => `${what}: private term on line ${n} of the list`;
const CLEAN_MESSAGE = "Cain 0.40.1: his move carries the Family copy\n\nThe owner moved a session. Item P300.\n\nCo-Authored-By: A Builder <noreply@builder.example>\n";
const CLEAN_BODY = "## What changed\n\nReviewed head 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567, on 2026-12-19.\n\n## How it was tested\n\n"
  + "The replay with invented names (Sam, Example Hall).\n\nChangelog: Cain 0.40.1 0a1b2c3d4e5f\n";

describe("golden: the text a push makes public is checked by the review's privacy rules", () => {
  test("stand-ins pass; a private term fails wherever it is, named by place and list line, never repeated", () => {
    expect(checkPublicText([{ what: "a", text: CLEAN_MESSAGE }, { what: "b", text: "Builder <builder@users.noreply.github.com>" },
      { what: "c", text: "claude/copy-follows-move" }, { what: "d", text: CLEAN_BODY }, { what: "e", text: "  \n" }], TERMS)).toEqual([]);
    for (const [what, text, n] of [["commit 2222222222, its message", "Fix the move\n\nSeen when Zoë moved it.", 3],
      ["commit 2222222222, its author", "Zoë <builder@users.noreply.github.com>", 3], ["the branch name", "claude/zorblax7-fix", 4],
      ["the pull request's title", "Cain 0.40.1: Acme Corp sessions move", 2], ["d", CLEAN_BODY + "\nOn zorblax42's calendar.\n", 4]] as [string, string, number][])
      expect(check(what, text)).toEqual([term(n, what)]);
  });

  test("a term can't hide: split over lines, an invisible character, a placeholder, joined words, punctuation, accents", () => {
    const list = "Acme Corp\nJane Doe\nSmith-Jones Clinic\nSt. Mary Hospital\nO'Brien Co\nÉcole Zoë\nAcmeCorp\nZarvo\n";
    for (const [text, n] of [["Acme\nCorp", 1], ["Ac\u200bme Corp", 1], ["claude/acme-corp-fix", 1], ["the acme_corp plan", 1], ["as jane.doe wrote", 2],
      ["janedoe <12345+janedoe@users.noreply.github.com>", 2], ["SmithJones Clinic", 3], ["claude/smith-jonesclinic", 3], ["stmaryhospital", 4],
      ["the O\u2019Brien Co visit", 5], ["acme:corp", 1], ["Acme\u2013Corp", 1], ["EcoleZoe", 6], ["acme.corp", 7], ["zarvo42", 8],
      ["claude/zarvofix", 8], ["builder-zar.vo-7", 8]] as [string, number][])
      expect(checkPublicText(at("m", text), list)).toContain(term(n));
    for (const text of ["Jane does the filing for a corp that acme owns", "the acme of a corporate plan", "Smith Jonestown Clinic",
      "a saint, a hospital, a co-op", "a zoetrope", "a zar vo note"]) expect(checkPublicText(at("m", text), list)).toEqual([]);
    expect(check("m", "Co-Authored-By: X <zorblax9@users.noreply.github.com>")).toEqual([term(4)]);
    const parts = ["Acme Corp", "Acme Corp", "acmecorp", "acmecorp", "zorblax7", "zorblax8"].map((text, i) => ({ what: `p${i}`, text }));
    expect(checkPublicText(parts, TERMS)).toHaveLength(6);
  });

  test("a placeholder is only for what it names; percent-escapes are decoded; the built-in rules hold", () => {
    for (const a of ["abe1990@mail.example", "sam@abcdef1.example", "sam@users.noreply.github.com.evil.example", "sam@users.noreply.github.com\u200b.evil.example", "sam%40mail.example"])
      expect(check("m", `ask ${a}`)).toEqual(["m: an email address"]);
    for (const text of ["account 4000123456789010abcdef1", "ref 12345678abc", "Changelog: Cain 0.40.1 555501012345"])
      expect(check("m", text)).toContain("m: an account or card number");
    expect(check("m", "call 555%20010%201234")).toContain("m: a phone number");
    for (const text of ["Merged at 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567.", "Changelog: Cain 0.40.1 5555010123a5", "by <12345+builder@users.noreply\u200b.github.com>",
      "digest " + "12345678".repeat(7) + "abcdef12", "100%zz done", "a lone %", "%E2%82 cut"]) expect(check("m", text)).toEqual([]);
    for (const [text, n] of [["see Acm%65%20Corp", 2], ["for Zo%C3%AB", 3], ["for Zo%25C3%25AB", 3]] as [string, number][]) expect(check("m", text)).toEqual([term(n)]);
    const brief = (body: string) => privacyCheck({ id: "public-text", topic: "t", question: "q", body, needs_facts: false, consequential: false }, TERMS).ok;
    expect([brief(shown(CLEAN_MESSAGE)), brief("Fix the move for Acme Corp")]).toEqual([true, false]);
  });

  test("it fails closed: no list, an empty list, one that can't be read, or a text too long to check", () => {
    for (const terms of [null, "# nothing\n", new TermsUnreadable("EACCES")]) expect(checkPublicText(at("m", "plain"), terms)[0]).toStartWith("can't be checked: ");
    expect(check("d", "plain words ".repeat(6000))).toEqual(["d: over 60000 characters, too long to check"]);
  });
});

// A git checkout in dir; each commit changes f.txt and returns its short sha.
function repo(dir: string) {
  const git = (...a: string[]) => sh(["git", "-c", "user.name=Builder", "-c", "user.email=builder@users.noreply.github.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...a], dir);
  let n = 0;
  const commit = (message: string, ...pre: string[]) => { writeFileSync(join(dir, "f.txt"), `${++n}\n`); git("add", "-A"); git(...pre, "commit", "--quiet", "-m", message); return git("rev-parse", "HEAD").slice(0, 10); };
  return { git, commit };
}

describe("golden: the CLI over a branch's commits and a pull request's text", () => {
  test("a term in a commit, its author, a title or a description fails, named; options once; nothing to check is no pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "public-text-")), { git, commit } = repo(dir);
    const file = (name: string, text: string) => { writeFileSync(join(dir, name), text); return join(dir, name); };
    const terms = file("terms.txt", TERMS);
    const cli = (...a: string[]) => { const p = Bun.spawnSync([process.execPath, join(TOOLS, "public-text-check.ts"), ...a], { cwd: dir, env: cleanEnv() });
      return { code: p.exitCode, err: p.stderr.toString().trim() }; };
    git("init", "--quiet", "-b", "main");
    const base = commit("base");
    commit(CLEAN_MESSAGE);
    const range = ["--base", base, "--head", "HEAD", "--terms", terms];
    expect(cli(...range, "--branch", "claude/copy-follows-move")).toEqual({ code: 0, err: "" });
    const two = commit("Fix what Acme Corp saw"), three = commit("Tidy", "-c", "user.name=Zoë");
    expect(cli(...range).err.split("\n")).toEqual([`commit ${three}, its author: ${term(3).slice(3)}`, `commit ${three}, its committer: ${term(3).slice(3)}`,
      `commit ${two}, its message: ${term(2).slice(3)}`]);
    const body = file("body.md", CLEAN_BODY), bad = file("bad.md", CLEAN_BODY + "\nThe Acme Corp one.\n"), title = file("title.txt", "A move carries its copy");
    expect(cli("--title-file", title, "--body-file", body, "--terms", terms).code).toBe(0);
    expect(cli("--title", "Zoë's move", "--terms", terms)).toEqual({ code: 1, err: term(3, "the pull request's title") });
    expect(cli("--title", "x", "--body-file", bad, "--terms", terms)).toEqual({ code: 1, err: term(2, "the pull request's description") });
    for (const args of [["--title", "x", "--title", "y"], ["--body-file", body, "--body-file", bad], ["--body-file", bad, "--body-file", body],
      ["--title", "x", "--title-file", title], ["--title-file", title, "--title", "x"]])
      expect(cli(...args, "--terms", terms)).toMatchObject({ code: 2, err: expect.stringMatching(/given twice|two titles/) });
    for (const args of [["--title", "x"], ["--title", "x", "--terms", join(dir, "none.txt")], ["--terms", terms], ["--title", "", "--terms", terms],
      ["--title", "x", "--body-file", file("blank.md", " \n"), "--terms", terms], ["--base", "--upload-pack=x", "--head", "HEAD", "--terms", terms],
      ["--title", "x", "--terms", file("empty.txt", "# empty\n")]]) expect(cli(...args).code).toBe(2);
    rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});

// A laptop's checkout of origin (the public repository), as the hook sees it; the hold guard off unless a test sets it.
function hookRig() {
  const root = mkdtempSync(join(tmpdir(), "public-hook-")), origin = join(root, "harness.git").replaceAll("\\", "/"), work = join(root, "harness");
  const bare = (d: string) => { sh(["git", "init", "--quiet", "--bare", "-b", "main", d], root); return d; };
  sh(["git", "clone", "--quiet", bare(origin), work], root);
  const { git, commit } = repo(work);
  commit("base");
  git("push", "--quiet", "origin", "HEAD:refs/heads/main");
  git("fetch", "--quiet", "origin");
  const terms = join(root, "terms.txt");
  writeFileSync(terms, TERMS);
  const push = (to: string, ref: string, env: Record<string, string> = {}, drop: string[] = []) => {
    const e = cleanEnv({ RECORD_GUARDED_REMOTE: "no-such-remote$", PUBLIC_TEXT_TERMS: terms, ...env });
    for (const k of drop) delete e[k];
    const p = Bun.spawnSync(["git", "-c", `core.hooksPath=${TOOLS}`, "push", "--quiet", to, ref], { cwd: work, env: e });
    return { code: p.exitCode, err: p.stderr.toString() };
  };
  const pushed = () => sh(["git", "for-each-ref", "--format=%(refname)"], origin).split("\n").filter(Boolean).sort();
  return { root, origin, work, git, commit, push, pushed, mirror: () => bare(join(root, "mirror.git").replaceAll("\\", "/")), done: () => rmSync(root, { recursive: true, force: true }) };
}
const PRIVACY = "push refused: what this push would make public didn't pass the privacy check";
const refused = (p: { code: number | null; err: string }, line = "its message: private term on line 2 of the list") => {
  expect(p.code).not.toBe(0);
  expect(p.err).toContain(PRIVACY);
  expect(p.err).toContain(line);
  expect(p.err.toLowerCase()).not.toMatch(/acme|zorblax/);
};

describe("golden: the pre-push hook checks what a push makes public, on every path", () => {
  test("a term in a commit or the branch name refuses, before the hold guard's every early exit; reworded, it goes", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const guard = { RECORD_GUARDED_REMOTE: "harness\\.git/?$", CLAUDE_CODE_SESSION_ID: "s1" };
    for (const [env, drop] of [[{}, []], [guard, ["CLAUDE_CODE_SESSION_ID"]], [guard, ["RECORD_CLONE"]], [{ ...guard, RECORD_CLONE: join(h.root, "none") }, []]] as
      [Record<string, string>, string[]][]) refused(h.push("origin", "HEAD:refs/heads/claude/stand-in", env, drop));
    // A list named but missing, or set blank, refuses; unset, the push goes as before.
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in", { PUBLIC_TEXT_TERMS: join(h.root, "none.txt") }).err).toContain("can't be checked");
    for (const blank of ["", "   "]) expect(h.push("origin", "HEAD:refs/heads/claude/stand-in", { PUBLIC_TEXT_TERMS: blank }).err).toContain("PUBLIC_TEXT_TERMS is set but empty");
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    expect(h.push("origin", "HEAD:refs/heads/claude/other", {}, ["PUBLIC_TEXT_TERMS"]).code).toBe(0);
    h.git("commit", "--quiet", "--amend", "-m", "Fix what the owner saw");
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in").code).toBe(0);
    refused(h.push("origin", "HEAD:refs/heads/claude/zorblax7-fix"), "the branch name: private term on line 4 of the list");
    h.done();
  }, 120_000);

  test("a commit on a private mirror is still checked by address, or through a remote that fetches from the mirror", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const mirror = h.mirror();
    h.git("remote", "add", "mirror", mirror);
    h.git("push", "--quiet", "--no-verify", "mirror", "HEAD:refs/heads/claude/stand-in");
    h.git("fetch", "--quiet", "mirror");
    refused(h.push(h.origin, "HEAD:refs/heads/claude/stand-in"));
    refused(h.push("origin", "HEAD:refs/heads/claude/stand-in"));
    // A custom fetch refspec that fills origin's own tracking refs from the mirror proves nothing about origin.
    h.git("config", "remote.mirror.fetch", "+refs/heads/*:refs/remotes/origin/*");
    h.git("fetch", "--quiet", "mirror");
    expect(h.git("rev-parse", "refs/remotes/origin/claude/stand-in")).toBe(h.git("rev-parse", "HEAD"));
    refused(h.push("origin", "HEAD:refs/heads/claude/stand-in"));
    h.git("remote", "add", "pub", mirror);
    h.git("config", "remote.pub.pushurl", h.origin);
    h.git("fetch", "--quiet", "pub");
    refused(h.push("pub", "HEAD:refs/heads/claude/stand-in"));
    // Once on origin (pushed past the hook), a push checks only what is new, by name or by address: origin has the rest.
    h.git("push", "--quiet", "--no-verify", "origin", "HEAD:refs/heads/claude/other");
    h.commit("Tidy the move");
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in").code).toBe(0);
    expect(h.push(h.origin, "HEAD:refs/heads/claude/third").code).toBe(0);
    h.done();
  }, 120_000);

  test("PUBLIC_TEXT_PRIVATE_REMOTE blank or a pattern refuses; a word exempts nothing; the whole URL exempts", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const go = (v: string) => h.push("origin", "HEAD:refs/heads/claude/stand-in", { PUBLIC_TEXT_PRIVATE_REMOTE: v });
    for (const blank of ["", "   "]) expect(go(blank).err).toContain("PUBLIC_TEXT_PRIVATE_REMOTE is set but empty");
    expect(go(".*").err).toContain("PUBLIC_TEXT_PRIVATE_REMOTE looks like a pattern");
    refused(go("harness.git"));
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    expect(go(`${h.origin}/`).code).toBe(0);
    h.done();
  }, 120_000);
});

// The outside review's last round of pull request 258: each test failed on its last head.
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const str = (s: string | Buffer) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
const SSHSIG = Buffer.concat([Buffer.from("SSHSIG"), u32(1), str(Buffer.alloc(51, 7)), str("git"), str(""), str("sha512"), str(Buffer.alloc(83, 9))]).toString("base64");
const armor = (kind: string, body: string) => `-----BEGIN ${kind} SIGNATURE-----\n${body}\n-----END ${kind} SIGNATURE-----\n`;
const SSH = armor("SSH", SSHSIG.match(/.{1,70}/g)!.join("\n"));
const PGP = armor("PGP", "Version: GnuPG v2\n\niBQFBQUFBQUFBQUFBQUFBQUFBQUFBQ==\n=NZ/d");
// A version 4 signature packet built to RFC 9580's shape: a subpacket is its length, its type and its data.
const sub = (type: number, data: Buffer | string) => { const d = Buffer.from(data); return Buffer.concat([Buffer.from([d.length + 1, type]), d]); };
const area = (subs: Buffer[]) => { const a = Buffer.concat(subs); return Buffer.concat([Buffer.from([a.length >> 8, a.length & 255]), a]); };
const mpi = (bytes: number) => Buffer.concat([Buffer.from([(bytes * 8) >> 8, (bytes * 8) & 255, 0x80]), Buffer.alloc(bytes - 1, 0x5a)]);
const CREATED = sub(2, Buffer.from([0x69, 0x40, 0, 0])), ISSUER = sub(16, Buffer.alloc(8, 0x11));
function pgpSig(hashed: Buffer[] = [CREATED], unhashed: Buffer[] = [ISSUER], algo = 1, material = mpi(256)) {
  return pgpArmor([Buffer.concat([Buffer.from([4, 0, algo, 8]), area(hashed), area(unhashed), Buffer.from([0xab, 0xcd]), material])]);
}
// Packets (a signature, tag 2, unless tags says otherwise) in one armored block with its checksum.
function pgpArmor(bodies: Buffer[], tags = bodies.map(() => 2)) {
  const packet = Buffer.concat(bodies.map((body, n) =>
    Buffer.concat([Buffer.from(body.length < 192 ? [0xc0 | tags[n], body.length] : [0xc0 | tags[n], 192 + ((body.length - 192) >> 8), (body.length - 192) & 255]), body])));
  return armor("PGP", `\n${packet.toString("base64").match(/.{1,64}/g)!.join("\n")}\n=${Buffer.from([crc24(packet) >> 16, (crc24(packet) >> 8) & 255, crc24(packet) & 255]).toString("base64")}`);
}
function crc24(b: Buffer) {
  let c = 0xb704ce;
  for (const x of b) { c ^= x << 16; for (let k = 0; k < 8; k++) { c <<= 1; if (c & 0x1000000) c ^= 0x1864cfb; } }
  return c & 0xffffff;
}
const sshSig = (namespace: string, reserved: string) =>
  armor("SSH", Buffer.concat([Buffer.from("SSHSIG"), u32(1), str(Buffer.alloc(51, 7)), str(namespace), str(reserved), str("sha512"), str(Buffer.alloc(83, 9))]).toString("base64").match(/.{1,70}/g)!.join("\n"));

// A tag message's findings, each once by its list line, wherever in the message or its block it was.
const inTag = (message: string, terms = TERMS) => {
  const t = tagMessage(message);
  return Array.isArray(t) ? [...new Set(checkPublicText(t, terms).map((f) => f.replace(/^.*?: /, "m: ")))] : [t.error];
};
const signedWith = (block: string, terms = TERMS) => inTag(`Rel\n${block}`, terms);

describe("golden: a private remote is one exact repository, and no signature block is left off a tag", () => {
  test("an exemption never covers another port, path case, scheme, form or ssh user; the record's own forms are listed", () => {
    const v = "ssh://host.example:2222/Private.git";
    for (const u of ["ssh://host.example:22/private.git", "ssh://host.example:22/Private.git", "ssh://host.example:2222/private.git", "ssh://host.example/Private.git",
      "https://host.example/Private.git", "host.example:Private.git", "ssh://host.example:2222/Private", "ssh://bob@host.example:2222/Private.git"])
      expect(isPrivateRemote(v, u)).toBe(false);
    for (const u of [v, "ssh://HOST.example:2222/Private.git/"]) expect(isPrivateRemote(v, u)).toBe(true);
    // Another address of the same repository is exempt only when it is listed itself.
    expect(isPrivateRemote(`${v} host.example:Private.git`, "host.example:Private.git")).toBe(true);
    expect(isPrivateRemote("alice@h.example:r.git", "bob@h.example:r.git")).toBe(false);
    expect(isPrivateRemote("https://h.example/a/B.git", "https://builder@h.example/a/B.git")).toBe(true);
    for (const u of ["https://github.com/HyndeSyte/org.git", "https://github.com/HyndeSyte/org", "git@github.com:HyndeSyte/org.git"]) expect(isPrivateRemote(undefined, u)).toBe(true);
    for (const u of ["https://github.com/hyndesyte/org.git", "https://github.com/HyndeSyte/harness.git", "https://github.com/HyndeSyte/org-public", "https://example.com/HyndeSyte/org", ""])
      expect(isPrivateRemote(undefined, u)).toBe(false);
    for (const w of ["git", "record", "github.com", "HyndeSyte"]) expect(isPrivateRemote(w, "https://github.com/HyndeSyte/org.git")).toBe(false);
  });

  test("a name between signature lines is always checked: as plain text, spelled in the base64, or in any field of a well-formed block", () => {
    const list = "Acme Corp\nZarvo\n", hit = (block: string, n: number) => expect(signedWith(block, list)).toContain(term(n));
    for (const kind of ["SSH", "PGP"]) for (const eol of ["\n", "\r\n"]) for (const [line, n] of [["Zarvo", 2], ["AcmeCorp", 1], ["for Acme Corp", 1]] as [string, number][])
      hit(armor(kind, `\n${line}`).replaceAll("\n", eol), n);
    // A block of exactly the right shape, whose key, hash or signature is made up: every field is read.
    const ssh = (f: (string | Buffer)[]) => armor("SSH", Buffer.concat([Buffer.from("SSHSIG"), u32(1), ...f.map(str)]).toString("base64").match(/.{1,70}/g)!.join("\n"));
    const plain = ["key", "git", "", "sha512", "sig"];
    for (let i = 0; i < 5; i++) for (const eol of ["\n", "\r\n"]) hit(ssh(plain.map((x, n) => (n === i ? "for Acme Corp" : x))).replaceAll("\n", eol), 1);
    const spelled = ssh([Buffer.concat([Buffer.alloc(1), Buffer.from("+Zarvo+Zarvo+Zarvo++", "base64")]), "git", "", "sha512", "sig"]);
    expect(spelled).toContain("Zarvo");
    hit(spelled, 2);
    hit(pgpSig([CREATED], [ISSUER], 27, Buffer.from("for Acme Corp".padEnd(64))), 1);
    hit(pgpSig([CREATED, sub(33, Buffer.from("\x04Acme Corp".padEnd(21)))]), 1);
    // A packet cut short, a block with no END line, a fake block before a real one, text around one.
    hit(armor("PGP", `\n${Buffer.concat([Buffer.from([0xc2, 0xff]), Buffer.from("for Acme Corp")]).toString("base64")}`), 1);
    hit(sshSig("Acme Corp", "").replace(/-----END[^]*/, ""), 1);
    hit(`-----BEGIN PGP SIGNATURE-----\nword\n${sshSig("Acme Corp", "")}`, 1);
    for (const around of [`${SSH}and Acme Corp after\n`, `-----BEGIN PGP SIGNATURE-----\nAs Acme Corp asked\n${SSH}`, `Acme Corp\n${SSH}`]) hit(around, 1);
    // Plain signatures pass, whatever their line ends; a message with none is unchanged.
    for (const sig of [SSH, PGP, pgpSig(), sshSig("git", "")]) for (const eol of ["\n", "\r\n"]) expect(signedWith(sig.replaceAll("\n", eol))).toEqual([]);
    expect(tagMessage("Rel\n\nword\n")).toEqual([{ what: "the tag, its message", text: "Rel\n\nword\n" }]);
  });

  test("a field's neighbour never joins a word: a length that reads as a letter, a notation's name, the next field's length", () => {
    const list = "Zarvo\nAcme\nre:\\bqux\\b\n", hit = (block: string, n: number) => expect(signedWith(block, list)).toEqual([term(n)]);
    const notation = (name: string, value: string) => sub(20, Buffer.concat([Buffer.from([0x80, 0, 0, 0, 0, name.length, 0, Buffer.byteLength(value)]), Buffer.from(name + value)]));
    for (const [word, n] of [["Zoë", 1], ["Acme", 2], ["qux", 3]] as [string, number][]) {
      const terms = list.replace("Zarvo", "Zoë"), caught = (block: string) => expect(signedWith(block, terms)).toEqual([term(n)]);
      const filled = (at: number) => word + " ".repeat(at - Buffer.byteLength(word));
      // 65 bytes: the length's last byte is an A right before the word; then with a control byte in the field too.
      caught(sshSig(filled(65), ""));
      caught(sshSig(`${filled(64)}\x01`, ""));
      expect(Buffer.from(sshSig(filled(65), "").split("\n").slice(1, -2).join(""), "base64").toString()).toContain(`A${word}`);
      // A notation whose name runs into its value, and a value that runs into the next subpacket's length (66, a B).
      caught(pgpSig([CREATED, notation("note", word)]));
      caught(pgpSig([CREATED, notation("note", `for ${word}`), sub(26, "-".repeat(65))]));
      caught(pgpSig([CREATED, notation("note", word), sub(26, "-".repeat(65))]));
      // A kind of subpacket whose number is a letter (100, a d), and a field over 255 bytes in OpenPGP's own length.
      caught(pgpSig([CREATED, sub(100, word)]));
      const long = Buffer.from(filled(300)), wide = 301 - 192;
      caught(pgpSig([CREATED, Buffer.concat([Buffer.from([192 + (wide >> 8), wide & 255, 100]), long])]));
    }
    // The built-in rules read a field on its own too: 53 bytes, a 5 right before the number.
    expect(signedWith(sshSig("555-010-1234".padEnd(53), ""), list)).toEqual(["m: a phone number"]);
    // A term of two words split over a notation's name and value.
    expect(signedWith(pgpSig([CREATED, notation("Jane", "Doe")]), "Jane Doe\n")).toEqual([term(1)]);
    // Base64 as it is seldom written: padding inside a line, indented lines, the url-safe letters, old line ends.
    const b64 = (t: string) => Buffer.from(t).toString("base64"), url = Buffer.from([0xfb, 0xff, 0xbf, ...Buffer.from("for Zarvo")]).toString("base64url");
    expect(url).toMatch(/[-_]/);
    for (const body of [`${b64("a")}${b64("for Zarvo")}`, `  ${b64("for Zarvo")}`, `\t${b64("for Zarvo")}\t`, url]) hit(armor("SSH", body), 1);
    hit(armor("SSH", b64("for Zarvo")).replace(/^/gm, "  "), 1);
    hit(armor("SSH", b64("for Zarvo")).replaceAll("\n", "\r"), 1);
  });

  test("a block too big to read is refused with its reason, fast; a finding says which part of the tag it is in", () => {
    const seconds = (f: () => void) => { const t = Date.now(); f(); return (Date.now() - t) / 1000; };
    const fill = (n: number, byte: (i: number) => number) => Buffer.from(Uint8Array.from({ length: n }, (_, i) => byte(i))).toString("base64").replace(/.{70}/g, "$&\n");
    // 600 KB, and what fits the size limit at its worst: one letter, mixed text, many small blocks, spread bytes.
    for (const block of [armor("SSH", fill(450_000, () => 65)), armor("SSH", fill(40_000, () => 65)), armor("SSH", fill(40_000, (i) => 33 + ((i * i) % 90))),
      armor("SSH", "QUFB").repeat(9_000)]) expect(seconds(() => expect(signedWith(block)).toEqual([expect.stringContaining("signature block too big to check")]))).toBeLessThan(5);
    expect(seconds(() => signedWith(armor("SSH", fill(40_000, (i) => (i * 7919 + (i >> 3) * 104729) & 255))))).toBeLessThan(10);
    // A long but plain note (500 letters) in a signature is still read, not refused.
    expect(signedWith(sshSig("a plain note ".repeat(40), ""))).toEqual([]);
    const found = checkPublicText(tagMessage(`Rel\n${sshSig("for Acme Corp", "")}`, "tag 0a1b2c3") as { what: string; text: string }[], TERMS);
    expect(found).toContain("tag 0a1b2c3, its signature block decoded: private term on line 2 of the list");
    expect(found.join()).not.toContain("its message");
  });

  test("through the hook: a tag's message, tagger and a fake or quoted signature block are checked; a plain signed one goes", () => {
    const h = hookRig();
    const head = h.git("rev-parse", "HEAD");
    const tag = (name: string, message: string) =>
      h.git("update-ref", `refs/tags/${name}`, sh(["git", "mktag"], h.work, { input: `object ${head}\ntype commit\ntag ${name}\ntagger Builder <b@users.noreply.github.com> 1766000000 +0000\n\n${message}` }));
    tag("v1", `Rel\n-----BEGIN PGP SIGNATURE-----\nAs Acme Corp asked\n${SSH}`);
    tag("v2", `Rel\n${armor("SSH", "AcmeCorp")}`);
    // Exactly an SSH signature's shape, with a name for its hash.
    tag("v3", `Rel\n${armor("SSH", Buffer.concat([Buffer.from("SSHSIG"), u32(1), ...["key", "git", "", "for Acme Corp", "sig"].map(str)]).toString("base64"))}`);
    for (const v of ["v1", "v2"]) refused(h.push("origin", `refs/tags/${v}`));
    const p = h.push("origin", "refs/tags/v3");
    refused(p, "its signature block decoded: private term on line 2 of the list");
    expect(p.err).toContain("tag again. If the same line comes back, it is in the public key");
    expect(p.err).not.toContain("Acme");
    h.git("tag", "-a", "v8", "-m", "As Acme Corp asked");
    refused(h.push("origin", "refs/tags/v8"));
    h.git("-c", "user.name=Zoë", "tag", "-a", "v9", "-m", "A plain release");
    refused(h.push("origin", "refs/tags/v9"), "its tagger: private term on line 3 of the list");
    tag("v10", `A plain release\n${SSH}`);
    expect(h.push("origin", "refs/tags/v10").code).toBe(0);
    expect(h.pushed()).toEqual(["refs/heads/main", "refs/tags/v10"]);
    h.done();
  }, 120_000);
});

// The first outside review of pull request 267: each test fails without its fix.
describe("golden: the review of 267, a signature hides nothing and the hook reads only what git gives", () => {
  test("1. a PGP block's armor headers are text: a term in a Comment header is caught, and so is one around the block", () => {
    const real = (headers: string) => pgpSig().replace("-----\n\n", `-----\n${headers}\n`);
    expect(signedWith(real("Version: GnuPG v2\nComment: for Acme Corp\n"))).toEqual([term(2)]);
    expect(signedWith(real("Version: zorblax7\nComment: x\n"))).toEqual([term(4)]);
    expect(signedWith(real("Version: GnuPG v2\nComment: a plain note\n"))).toEqual([]);
    expect(inTag(`Rel for Zoë\n${real("")}`)).toEqual([term(3)]);
  });

  test("2. a notation or a signer's user id in a PGP signature, or an SSH namespace or reserved field, is read", () => {
    const notation = (name: string, value: string) => sub(20, Buffer.concat([Buffer.from([0x80, 0, 0, 0, 0, name.length, 0, value.length]), Buffer.from(name + value)]));
    for (const sig of [pgpSig([CREATED, notation("note@x.example", "for Acme Corp")]), pgpSig([CREATED], [ISSUER, notation("note@x.example", "for Acme Corp")]),
      pgpSig([CREATED, sub(28 | 0x80, "Acme Corp <a@x.example>")]), pgpSig([CREATED], [ISSUER, sub(28, "Acme Corp <a@x.example>")]),
      sshSig("Acme Corp", ""), sshSig("git", "Acme Corp")]) expect(signedWith(sig)).toContain(term(2));
    expect(signedWith(sshSig("Zoë", ""))).toEqual([term(3)]);
  });

  test("3. the hook reads git's input strictly: four fields split by single spaces with real ids, or the push is refused", () => {
    const [a, z] = ["a".repeat(40), "0".repeat(40)];
    expect(pushRecords(`HEAD ${a} refs/heads/x ${z}\nrefs/tags/v1 ${"b".repeat(64)} refs/tags/v1 ${z}\n\n`)).toEqual([
      { localRef: "HEAD", localSha: a, remoteRef: "refs/heads/x", remoteSha: z }, { localRef: "refs/tags/v1", localSha: "b".repeat(64), remoteRef: "refs/tags/v1", remoteSha: z }]);
    // Read from the right, spaces in the local ref are part of it (the second review's point 5).
    for (const local of ["HEAD ", " HEAD"]) expect(pushRecords(`${local} ${a} refs/heads/x ${z}\n`)).toEqual([{ localRef: local, localSha: a, remoteRef: "refs/heads/x", remoteSha: z }]);
    const bad = [`HEAD\t${a}\trefs/heads/x\t${z}`, `HEAD ${a} refs/heads/x ${z} `, `HEAD ${a} refs/heads/x`, `${a} refs/heads/x ${z}`, `HEAD ${a}  ${z}`,
      `HEAD ${a} refs/heads/x ${z}\r`, `HEAD ${a.slice(1)} refs/heads/x ${z}`, `HEAD ${a.toUpperCase()} refs/heads/x ${z}`, `HEAD ${a} refs/heads/x\u00a0y ${z} extra`, " "];
    for (const line of bad) {
      expect(pushRecords(`HEAD ${a} refs/heads/ok ${z}\n${line}\n`)).toEqual({ error: expect.stringContaining("line 2 isn't <local ref> <object id> <remote ref> <object id>") });
      const p = Bun.spawnSync([process.execPath, join(TOOLS, "record-prepush.ts"), "origin", "/elsewhere/notes.git"], { stdin: Buffer.from(`${line}\n`), env: cleanEnv() });
      expect(p.exitCode).toBe(1);
      expect(p.stderr.toString()).toContain("push refused: git's push input line 1 isn't <local ref>");
    }
    // A ref name with a non-breaking space is one field, so the term after it is read.
    const h = hookRig();
    refused(h.push("origin", "HEAD:refs/heads/claude/fix\u00a0zorblax7"), "the branch name: private term on line 4 of the list");
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    h.done();
  }, 60_000);

  test("4. the destination is exactly what git gives: a path ending in a space is another repository; an exemption with edge whitespace refuses", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const exempt = join(h.root, "notes.git"), spaced = `${exempt} `;
    for (const d of [exempt, spaced]) sh(["git", "init", "--quiet", "--bare", "-b", "main", d], h.root);
    const to = (dest: string, v: string) => h.push(dest, "HEAD:refs/heads/claude/stand-in", { PUBLIC_TEXT_PRIVATE_REMOTE: v });
    refused(to(spaced, exempt));
    expect(sh(["git", "for-each-ref"], spaced)).toBe("");
    expect(to(exempt, exempt).code).toBe(0);
    for (const v of [spaced, ` ${exempt}`, `${exempt}\t`]) expect(to(spaced, v).err).toContain("PUBLIC_TEXT_PRIVATE_REMOTE starts or ends with whitespace");
    expect(sh(["git", "for-each-ref"], spaced)).toBe("");
    expect(isPrivateRemote(exempt, spaced)).toBe(false);
    expect(isPrivateRemote(exempt, ` ${exempt}`)).toBe(false);
    h.done();
  }, 60_000);

  test("5. only what the destination has is left out: a branch fetched from a private origin, pushed once origin points elsewhere, is checked whole", () => {
    const h = hookRig();
    const mine = h.commit("Fix what Acme Corp saw");
    h.git("push", "--quiet", "--no-verify", "origin", "HEAD:refs/heads/claude/private");
    h.git("fetch", "--quiet", "origin");
    h.git("reset", "--quiet", "--hard", "HEAD~1");
    h.git("checkout", "--quiet", "-b", "claude/private", "origin/claude/private");
    const pub = join(h.root, "public.git").replaceAll("\\", "/");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", pub], h.root);
    h.git("remote", "set-url", "origin", pub);
    const p = h.push("origin", "claude/private:refs/heads/claude/private");
    refused(p);
    expect(p.err).toContain(`commit ${mine}, its message`);
    expect(sh(["git", "for-each-ref"], pub)).toBe("");
    // The same with a tracking ref of another name pointing at it: still only what the destination has counts.
    h.git("update-ref", "refs/remotes/origin/main", "claude/private");
    refused(h.push("origin", "claude/private:refs/heads/claude/private"));
    expect(sh(["git", "for-each-ref"], pub)).toBe("");
    h.done();
  }, 60_000);

  test("6. never silently off: with no private-terms list, a push to anything but a private remote says the check did not run", () => {
    const h = hookRig();
    const notRun = /^privacy check did not run: PUBLIC_TEXT_TERMS is unset/m;
    const p = h.push("origin", "HEAD:refs/heads/claude/one", {}, ["PUBLIC_TEXT_TERMS"]);
    expect(p.code).toBe(0);
    expect(p.err.split("\n").filter((l) => notRun.test(l))).toHaveLength(1);
    expect(h.push("origin", "HEAD:refs/heads/claude/two", { PUBLIC_TEXT_PRIVATE_REMOTE: h.origin }, ["PUBLIC_TEXT_TERMS"]).err).not.toMatch(notRun);
    expect(h.push("origin", "HEAD:refs/heads/claude/three").err).not.toMatch(notRun);
    h.done();
  }, 60_000);

  test("7. the default exemption is exactly the record's four URL forms; a near miss isn't; a Windows path is never an scp host", () => {
    const four = ["https://github.com/HyndeSyte/org.git", "https://github.com/HyndeSyte/org", "git@github.com:HyndeSyte/org.git", "ssh://git@github.com/HyndeSyte/org.git"];
    expect(PRIVATE_REMOTE_DEFAULT.split(" ")).toEqual(four);
    for (const u of four) expect(isPrivateRemote(undefined, u)).toBe(true);
    for (const u of ["https://github.com/OtherOwner/org.git", "git@github.com:OtherOwner/org.git", "ssh://git@github.com/OtherOwner/org.git",
      "https://github.com/HyndeSyte2/org.git", "https://gitlab.com/HyndeSyte/org.git", "git@github.com:HyndeSyte/org", "ssh://git@github.com/HyndeSyte/org",
      "ssh://other@github.com/HyndeSyte/org.git", "other@github.com:HyndeSyte/org.git", "http://github.com/HyndeSyte/org.git", "https://github.com/HyndeSyte/org.git.evil",
      "https://github.com/HyndeSyte/org/other.git", "github.com:HyndeSyte/org.git"]) expect(isPrivateRemote(undefined, u)).toBe(false);
    for (const p of ["C:/repo", "C:\\repo", "c:/Users/b/notes.git"]) expect(remoteId(p)).toBe(p);
    expect(isPrivateRemote("C:/repo", "C:/repo")).toBe(true);
    for (const [v, u] of [["C:/repo", "c:/repo"], ["c:/repo", "C:/repo"], ["C:/repo", "D:/repo"], ["C:/repo", "C:/Repo"]]) expect(isPrivateRemote(v, u)).toBe(false);
  });
});

// The second outside review of pull request 267: each test fails without its fix.
describe("golden: the second review of 267, the destination read is the destination and every signer's text is read", () => {
  test("1. a relative push URL that is also a remote's name is never read as that remote: every commit is checked", () => {
    const h = hookRig();
    const mine = h.commit("Fix what Acme Corp saw");
    const mirror = h.mirror();
    h.git("push", "--quiet", "--no-verify", mirror, "HEAD:refs/heads/claude/stand-in");
    // A remote named pub fetches from the private mirror; another remote pushes to the relative path pub.
    h.git("remote", "add", "pub", mirror);
    h.git("fetch", "--quiet", "pub");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", join(h.work, "pub")], h.root);
    writeFileSync(join(h.work, ".git", "info", "exclude"), "pub/\n");
    h.git("remote", "add", "out", "pub");
    const p = h.push("out", "HEAD:refs/heads/claude/stand-in");
    refused(p);
    expect(p.err).toContain(`commit ${mine}, its message`);
    expect(sh(["git", "for-each-ref"], join(h.work, "pub"))).toBe("");
    for (const u of ["https://h.example/r.git", "ssh://h.example/r.git", "file:///r.git", "git@h.example:r.git", "/srv/r.git", "C:/r.git"]) expect(destinationReadable(u)).toBe(true);
    for (const u of ["pub", "origin", "../r.git", "r/x.git", "", "--upload-pack=x"]) expect(destinationReadable(u)).toBe(false);
    h.done();
  }, 60_000);

  test("2. any kind of subpacket is read, hashed or not", () => {
    for (const [type, data] of [[26, "https://x.example/for Acme Corp"], [24, "hkps://x.example/Acme Corp"], [6, "Acme Corp\0"], [29, "\0for Acme Corp"],
      [32, "\x04\0\x01\x08for Acme Corp"], [100, "for Acme Corp"], [50, "for Acme Corp"], [16, "for Acme Corp"], [2, "for Acme Corp"]] as [number, string][])
      for (const sig of [pgpSig([CREATED, sub(type, data)]), pgpSig([CREATED], [ISSUER, sub(type, data)])]) expect(signedWith(sig)).toContain(term(2));
  });

  test("3. every packet and subpacket is decoded, so a later one's text is never lost, whatever is broken before it", () => {
    const notation = (value: string) => sub(20, Buffer.concat([Buffer.from([0x80, 0, 0, 0, 0, 14, 0, value.length]), Buffer.from(`note@x.example${value}`)]));
    const body = (hashed: Buffer[], unhashed: Buffer[] = [ISSUER], algo = 1) => Buffer.concat([Buffer.from([4, 0, algo, 8]), area(hashed), area(unhashed), Buffer.from([0xab, 0xcd]), mpi(256)]);
    const wide = (v: number, hashed: Buffer[]) => { const a = Buffer.concat(hashed);
      return Buffer.concat([Buffer.from([v, 0, 27, 10]), u32(a.length), a, u32(0), Buffer.from([0xab, 0xcd, 16]), Buffer.alloc(16, 1), Buffer.alloc(64, 3)]); };
    const blocks = [
      pgpArmor([body([CREATED, notation("a plain note")]), body([CREATED, notation("for Acme Corp")])]),
      pgpArmor([body([CREATED], [ISSUER], 99), body([CREATED], [ISSUER, sub(28, "Acme Corp <a@x.example>")])]),   // an unknown algorithm first
      pgpArmor([body([CREATED]), Buffer.from("Acme Corp <a@x.example>")], [2, 13]),   // a user id packet after a real signature
      pgpArmor([body([CREATED, Buffer.from([0x50, 2])], [ISSUER, notation("for Acme Corp")])]),   // a broken hashed area, text after it
      pgpArmor([wide(6, [CREATED, notation("for Acme Corp")])]), pgpArmor([wide(5, [CREATED, sub(28, "Acme Corp")])]),
      pgpArmor([body([CREATED, notation("for Acme Corp")], [ISSUER], 99)]),
    ];
    for (const sig of blocks) expect(signedWith(sig)).toContain(term(2));
    // SSHSIG: the namespace and reserved field are read even when the fields after them are cut short.
    const cut = (ns: string, reserved: string) => armor("SSH", Buffer.concat([Buffer.from("SSHSIG"), u32(1), str(Buffer.alloc(51, 7)), str(ns), str(reserved), u32(100), Buffer.from("sha")])
      .toString("base64").match(/.{1,70}/g)!.join("\n"));
    for (const sig of [cut("Acme Corp", ""), cut("git", "for Acme Corp")]) expect(signedWith(sig)).toContain(term(2));
  });

  test("4. the destination read can't hang: ssh in batch mode, cut off after about 15 seconds, and a full check said on one line", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const sha = h.git("rev-parse", "HEAD"), args = join(h.root, "ssh-args"), ssh = join(h.root, "fake-ssh");
    // An ssh that would wait for a passphrase forever: it notes how it was called and never answers.
    writeFileSync(ssh, `#!/bin/sh\necho "$@" >> '${args}'\nexec sleep 60 </dev/null >/dev/null 2>&1\n`, { mode: 0o755 });
    const started = Date.now();
    const p = Bun.spawnSync([process.execPath, join(TOOLS, "record-prepush.ts"), "origin", "ssh://git@host.example/r.git"],
      { cwd: h.work, stdin: Buffer.from(`refs/heads/x ${sha} refs/heads/x ${"0".repeat(40)}\n`), env: cleanEnv({ PUBLIC_TEXT_TERMS: join(h.root, "terms.txt"), GIT_SSH_COMMAND: ssh }) });
    expect(Date.now() - started).toBeLessThan(30_000);
    const err = p.stderr.toString();
    refused({ code: p.exitCode, err });
    expect(err.split("\n").filter((l) => /couldn't be read/.test(l))).toEqual([expect.stringContaining("every commit")]);
    expect(sh(["cat", args], h.root)).toContain("-o BatchMode=yes");
    h.done();
  }, 45_000);

  test("5. git's lines are read from the right: a source expression holding a space is the local ref, and the push is checked", () => {
    const [a, z] = ["a".repeat(40), "0".repeat(40)];
    expect(pushRecords(`main@{1 day ago} ${a} refs/heads/x ${z}\n`)).toEqual([{ localRef: "main@{1 day ago}", localSha: a, remoteRef: "refs/heads/x", remoteSha: z }]);
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    refused(h.push("origin", "HEAD^{/Fix what}:refs/heads/claude/stand-in"));
    h.git("commit", "--quiet", "--amend", "-m", "Fix what the owner saw");
    expect(h.push("origin", "HEAD^{/Fix what}:refs/heads/claude/stand-in").code).toBe(0);
    expect(h.pushed()).toEqual(["refs/heads/claude/stand-in", "refs/heads/main"]);
    h.done();
  }, 60_000);
});

// The first outside review of pull request 288: each test fails without its fix.
describe("golden: the review of 288, the decoder keeps what the old one read and decodes each line on its own", () => {
  const notation = (name: string, value: string) => sub(20, Buffer.concat([Buffer.from([0x80, 0, 0, 0, 0, name.length, 0, Buffer.byteLength(value)]), Buffer.from(name + value)]));
  test("1. a term split by a tab in an SSH namespace or reserved field, or a PGP notation's value, is still caught, by a pattern and a plain term", () => {
    // Each field's neighbours join it (a length byte that is a letter, a notation's name, the next length), so only the
    // field read whole with its tab finds it. The text's whitespace, a tab included, is a space to every rule.
    expect(privacyCheck({ id: "t-1", topic: "t", question: "q", body: "Acme\tCorp", needs_facts: false, consequential: false }, "Acme Corp\n").ok).toBe(false);
    const fields = [sshSig("git", "Acme\tCorp".padEnd(65)), sshSig("Acme\tCorp".padEnd(65), ""), pgpSig([CREATED, notation("note", "Acme\tCorp"), sub(26, "-".repeat(65))])];
    for (const list of ["re:\\bAcme\\sCorp\\b\n", "Acme Corp\n"]) for (const sig of fields) expect(signedWith(sig, list)).toEqual([term(1)]);
  });

  test("2. spaces or tabs inside a base64 line are taken out before it is read", () => {
    for (const line of ["WmFy dm8=", "WmFy\tdm8=", "Wm Fy\t dm 8=", "  WmFy dm8=\t"]) expect(signedWith(armor("SSH", line), "Zarvo\n")).toEqual([term(1)]);
  });

  test("3. each line is decoded on its own and in pieces: an extra line before a payload, or a stray character on its line, hides nothing", () => {
    for (const body of ["A\nWmFydm8=", "QUJD\nA\nWmFydm8=\nQUJD", "!WmFydm8=", "WmFydm8=!", "WmFy!dm8=", "Wm#Fy.dm8="]) expect(signedWith(armor("SSH", body), "Zarvo\n")).toEqual([term(1)]);
    // The same is never skipped when it is too much to read: a big block is still refused.
    expect(signedWith(armor("SSH", "A\nQUFB!".repeat(9_000)))).toEqual([expect.stringContaining("signature block too big to check")]);
  });

  test("5. the tag-again hint is only for a hit that is in the decoded block alone; a term in a Comment header gets none", () => {
    const real = pgpSig().replace("-----\n\n", "-----\nVersion: GnuPG v2\nComment: for Acme Corp\n\n");
    const parts = tagMessage(`Rel\n${real}`, "tag 0a1b2c3") as PublicText[], found = checkPublicText(parts, TERMS);
    expect(found).toContain("tag 0a1b2c3, its message: private term on line 2 of the list");
    expect(found.join()).not.toContain("its signature block as written");
    expect(signatureHint(found)).toBe(false);
    expect(signatureHint(found, parts, TERMS)).toBe(false);
    expect(signatureHint(["tag 0a1b2c3, its signature block decoded: private term on line 2 of the list"])).toBe(true);
    expect(signatureHint(["tag 0a1b2c3, its message: a phone number", "tag 0a1b2c3, its signature block's fields (1): private term on line 2 of the list"])).toBe(true);
    // Through the hook: the tag's block carries the Comment armor header; a term only in what a block decodes to gets the hint.
    const h = hookRig(), tagged = (name: string, message: string) => h.git("tag", "-a", "--cleanup=verbatim", name, "-m", message);
    tagged("v1", `Rel\n${pgpSig().replace("-----\n\n", "-----\nVersion: GnuPG v2\nComment: for Acme Corp\n\n")}`);
    expect(h.git("cat-file", "tag", "v1")).toContain("\nComment: for Acme Corp\n");
    const p = h.push("origin", "refs/tags/v1");
    refused(p);
    expect(p.err).not.toContain("tag again");
    tagged("v2", `Rel\n${sshSig("for Acme Corp", "")}`);
    const q = h.push("origin", "refs/tags/v2");
    refused(q, "its signature block decoded: private term on line 2 of the list");
    expect(q.err).not.toContain("its message:");
    expect(q.err).toContain("tag again");
    h.done();
  }, 60_000);
});

// The second outside review of pull request 288: 1, 2, 3 and 5 fail without their fix, 4 measures real signatures, and
// the last documents a known limit.
describe("golden: the second review of 288, each block is read on its own, a field with a control byte whole, real signatures fit", () => {
  const notation = (name: string, value: string) => Buffer.concat([Buffer.from([0x80, 0, 0, 0, 0, name.length, value.length >> 8, value.length & 255]), Buffer.from(name + value)]);
  // A subpacket in OpenPGP's own two-byte length, for one over 191 bytes.
  const wideSub = (type: number, d: Buffer) => { const n = d.length + 1 - 192; return Buffer.concat([Buffer.from([192 + (n >> 8), n & 255, type]), d]); };
  test("1. each block's lines are joined on their own: an unpadded A ending one block doesn't shift the next", () => {
    expect(signedWith(`${armor("SSH", "QUJD\nA")}${armor("SSH", "WmFy\ndm8=")}`, "Zarvo\n")).toEqual([term(1)]);
  });

  test("2. each block is joined as written too: a line with an inner space doesn't shift the payload after it", () => {
    expect(signedWith(armor("SSH", "A A\nWmFy\ndm8="), "Zarvo\n")).toEqual([term(1)]);
  });

  test("3. a field with a control byte is read whole at any length: a long SSH reserved field, a long notation value", () => {
    const value = "Acme\tCorp".padEnd(1100);
    const sigs = [sshSig("git", value), pgpSig([CREATED, wideSub(20, notation("note", value))])];
    for (const list of ["re:\\bAcme\\sCorp\\b\n", "Acme Corp\n"]) for (const sig of sigs) expect(signedWith(sig, list)).toEqual([term(1)]);
    // A shorter frame (the letter before the term, as a length) reaches the term too; the fix is the field read whole.
    for (const sig of sigs) expect((tagMessage(`Rel\n${sig}`) as PublicText[]).some((p) => /fields/.test(p.what) && p.text.split("\n|\n").includes(value))).toBe(true);
  });

  test("4. real signatures fit: an RSA-4096 and an Ed25519 PGP tag signature and an Ed25519 SSH one, with half the work to spare", () => {
    const root = mkdtempSync(join(tmpdir(), "real-sig-")), home = join(root, "gnupg"), env = cleanEnv({ GNUPGHOME: home });
    const run = (cmd: string[], cwd = root) => spawnSync(cmd[0], cmd.slice(1), { cwd, env, encoding: "utf8", timeout: 300_000 });
    sh(["git", "init", "--quiet", "-b", "main", join(root, "r")], root);
    const r = join(root, "r"), git = (...a: string[]) => run(["git", "-c", "user.name=Builder", "-c", "user.email=b@users.noreply.github.com", ...a], r);
    git("commit", "--quiet", "--allow-empty", "-m", "base");
    const tags: [string, string[]][] = [];
    if (run(["gpg", "--version"]).status !== 0) console.log("skipped the PGP signatures: gpg isn't installed");
    else {
      run(["mkdir", "-m", "700", home]);
      for (const [algo, uid] of [["rsa4096", "Rsa Signer <rsa@users.noreply.github.com>"], ["ed25519", "Ed Signer <ed@users.noreply.github.com>"]]) {
        expect(run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-gen-key", uid, algo, "sign", "never"]).status).toBe(0);
        // By fingerprint: named by its email, gpg adds a Signer's UID subpacket, which is a known false positive (a frame
        // cuts the address short, read as an email address) left for later.
        const fpr = /^fpr:+([0-9A-F]+):/m.exec(run(["gpg", "--with-colons", "--list-keys", uid]).stdout)![1];
        tags.push([`PGP ${algo}`, ["-c", "gpg.format=openpgp", "-c", `user.signingkey=${fpr}`]]);
      }
    }
    if (run(["ssh-keygen", "-?"]).error) console.log("skipped the SSH signature: ssh-keygen isn't installed");
    else {
      expect(run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", join(root, "id")]).status).toBe(0);
      tags.push(["SSH ed25519", ["-c", "gpg.format=ssh", "-c", `user.signingkey=${join(root, "id")}`]]);
    }
    for (const [n, [name, how]] of tags.entries()) {
      expect(git(...how, "tag", "-s", "-m", "A plain release", `t${n}`).status).toBe(0);
      const body = git("cat-file", "tag", `t${n}`).stdout.replace(/^[^]*?\n\n/, "");
      expect(body).toContain(`-----BEGIN ${name.slice(0, 3)} SIGNATURE-----`);
      const used = { work: 0, size: 0 }, parts = tagMessage(body, "tag 0a1b2c3", used);
      expect(Array.isArray(parts)).toBe(true);
      expect(used.work).toBeLessThan(CAPS.work / 2);
      expect(used.size).toBeLessThan(CAPS.size);
      // Only its long terms here: a new signature's random letters and digits can spell "Zoë" or look like an account number
      // (about 1 run in 300), so the whole check is over the fixed signatures of 4b.
      expect(checkPublicText(parts as PublicText[], LONG_TERMS).filter((f) => f.includes("private term"))).toEqual([]);
      console.log(`${name}: work ${used.work} of ${CAPS.work}, size ${used.size} of ${CAPS.size}`);
    }
    rmSync(root, { recursive: true, force: true });
  }, 600_000);

  // Made once by gpg and ssh-keygen as in 4, with keys thrown away, so what is in them never changes.
  test("4b. three fixed real signatures hold nothing private: every term and every built-in rule", () => {
    expect(Object.keys(REAL)).toEqual(["PGP rsa4096", "PGP ed25519", "SSH ed25519"]);
    for (const [name, body] of Object.entries(REAL)) {
      const parts = tagMessage(body, "tag 0a1b2c3") as PublicText[];
      expect([name, parts.some((p) => /decoded/.test(p.what)), checkPublicText(parts, TERMS)]).toEqual([name, true, []]);
      // And it is really read: a term put in the message, before the same signature, is found.
      expect(checkPublicText(tagMessage(`For Zoë\n${body}`, "m") as PublicText[], TERMS).join()).toContain("private term on line 3 of the list");
    }
  });

  test("5. the hint's plain text is the message with its blocks' base64 lines blanked: a term only in the base64 gets it", () => {
    const parts = tagMessage(`Rel\n${armor("SSH", "QUJD+Zarvo+QUJD")}`, "tag 0a1b2c3") as PublicText[], found = checkPublicText(parts, "Zarvo\n");
    expect(found).toEqual(["tag 0a1b2c3, its message: private term on line 1 of the list"]);
    expect(signatureHint(found, parts, "Zarvo\n")).toBe(true);
    // The same term outside the block, or in an armor header, is plain text: no hint.
    for (const m of [`Rel for Zarvo\n${armor("SSH", "QUJD+Zarvo+QUJD")}`, `Rel\n${armor("PGP", "Comment: Zarvo\n\nQUJD+Zarvo+QUJD")}`]) {
      const p = tagMessage(m, "tag 0a1b2c3") as PublicText[];
      expect(signatureHint(checkPublicText(p, "Zarvo\n"), p, "Zarvo\n")).toBe(false);
    }
  });

  test("known limit: a stray base64 letter at the start of a payload line shifts its decoding, so the term isn't caught", () => {
    expect(signedWith(armor("SSH", "AWmFydm8="), "Zarvo\n")).toEqual([]);
  });
});
