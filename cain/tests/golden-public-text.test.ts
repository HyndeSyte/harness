// Golden case: private detail stays out of the public repository.
//
// The gap: the review service's privacy check reads a pull request's diff, but nothing read the text that goes public
// beside the files: commit messages, the branch name, the pull request's title and description. A fix built from a
// real event could name a real person in a commit subject and nothing would say so.
//
// These tests fail on the old behaviour: before this change no check read that text at all, so a private term in a
// commit message or a pull request's text passed, and a push carrying one went through the pre-push hook. The terms
// here are the invented ones the review tests use; no real name, place or address is in this file.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TermsUnreadable, privacyCheck } from "../rootfs/opt/cain/review/core.ts";
import { cycle } from "../rootfs/opt/cain/record/main.ts";
import { checkPublicText, commitTexts, isPrivateRemote, shown, unsigned } from "../tools/public-text-check.ts";
import { SA, cleanEnv, rig, sh } from "./rig.ts";

const TOOLS = resolve(import.meta.dir, "../tools");
const TERMS = "# the owner's list, invented\nAcme Corp\nZoë\nre:zorblax\\d+\n";
const at = (what: string, text: string) => [{ what, text }];
const check = (what: string, text: string, terms = TERMS) => checkPublicText(at(what, text), terms);

const CLEAN_MESSAGE = "Cain 0.40.1: his move carries the Family copy\n\nThe owner moved a session and the copy stayed behind. Item P300.\n\n"
  + "Co-Authored-By: A Builder <noreply@builder.example>\n";
const CLEAN_BODY = ["## What changed", "", "A move he asks for carries its copy. Reviewed head 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567, on 2026-12-19.", "",
  "## How it was tested", "", "The replay with invented names (Sam, Example Hall).", "", "## Not verified", "", "Nothing.", "",
  "Changelog: Cain 0.40.1 0a1b2c3d4e5f", ""].join("\n");

describe("golden: the text a push makes public is checked by the review's privacy rules", () => {
  test("stand-ins pass: a commit message, a branch name, a title and a description with no private term", () => {
    expect(checkPublicText([
      { what: "commit 1111111111, its message", text: CLEAN_MESSAGE },
      { what: "commit 1111111111, its author", text: "Builder <builder@users.noreply.github.com>" },
      { what: "the branch name", text: "claude/copy-follows-move" },
      { what: "the pull request's title", text: "Cain 0.40.1: a move you ask for carries its Family copy" },
      { what: "the pull request's description", text: CLEAN_BODY },
      { what: "an empty description", text: "  \n" },
    ], TERMS)).toEqual([]);
  });

  test("a private term fails wherever it is, named by place and list line, never repeated", () => {
    const cases: [string, string, number][] = [
      ["commit 2222222222, its message", "Fix the move for Acme Corp", 2],
      ["commit 2222222222, its message", "Fix the move\n\nSeen when Zoë moved a session.", 3],
      ["commit 2222222222, its author", "Zoë <builder@users.noreply.github.com>", 3],
      ["the branch name", "claude/zorblax7-fix", 4],
      ["the pull request's title", "Cain 0.40.1: Acme Corp sessions move with their copy", 2],
      ["the pull request's description", CLEAN_BODY + "\nFound on zorblax42's calendar.\n", 4],
    ];
    for (const [what, text, line] of cases) {
      const found = check(what, text);
      expect(found).toEqual([`${what}: private term on line ${line} of the list`]);
      expect(found.join(" ").toLowerCase()).not.toMatch(/acme|zoë|zorblax/);
    }
  });

  test("a term can't hide: split over lines, behind an invisible character, or inside what a placeholder replaces", () => {
    expect(check("m", "the visit to Acme\nCorp moved")).toEqual(["m: private term on line 2 of the list"]);
    expect(check("m", "the visit to Ac\u200bme Corp moved")).toEqual(["m: private term on line 2 of the list"]);
    expect(check("m", "Co-Authored-By: X <zorblax9@users.noreply.github.com>")).toEqual(["m: private term on line 4 of the list"]);
    expect(shown("Co-Authored-By: X <zorblax9@users.noreply.github.com>")).not.toContain("zorblax");
    // The hash placeholder never hides an address made of hex letters and digits, or a long number glued to them.
    for (const address of ["abe1990@mail.example", "sam.abcdef0@mail.example", "sam@abcdef1.example"]) {
      expect(check("m", `ask ${address} about it`)).toEqual(["m: an email address"]);
      expect(shown(`ask ${address} about it`)).toContain(address);
    }
    expect(check("m", "account 4000123456789010abcdef1")).toEqual(["m: an account or card number"]);
    expect(check("m", "Merged at 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567.")).toEqual([]);     // a hash ending a sentence is still a hash
  });

  test("a term of more than one word is found where its words are joined: a branch name, a login, an author line", () => {
    const terms = TERMS + "Jane Doe\n";                                    // line 5
    for (const [what, text, line] of [["the branch name", "claude/acme-corp-fix", 2], ["m", "the acme_corp calendar", 2], ["m", "fix AcmeCorp sessions", 2],
      ["the branch name", "claude/acmecorp-fix", 2], ["m", "as jane.doe wrote", 5], ["m", "Jane-Doe's move", 5],
      ["commit 3333333333, its author", "janedoe <12345+janedoe@users.noreply.github.com>", 5]] as [string, string, number][])
      expect(checkPublicText(at(what, text), terms)).toEqual([`${what}: private term on line ${line} of the list`]);
    // Words that only sit next to each other in a sentence are not the term joined.
    expect(checkPublicText(at("m", "Jane does the filing for a corp that acme owns"), terms)).toEqual([]);
  });

  test("a term with its own punctuation or accents is found without them, joined, hyphenated or re-spaced", () => {
    const terms = "Acme Corp\nJane Doe\nSmith-Jones Clinic\nSt. Mary Hospital\nO'Brien Co\nÉcole Zoë\n";
    for (const [text, line] of [["claude/smith-jones-clinic", 3], ["smith_jones_clinic", 3], ["fix SmithJonesClinic", 3],
      ["claude/st-mary-hospital", 4], ["stmaryhospital", 4], ["at St Mary Hospital today", 4],
      ["claude/obrien-co", 5], ["obrienco", 5], ["the O\u2019Brien Co visit", 5],
      ["acme,corp", 1], ["acme:corp", 1], ["acme%20corp", 1], ["Acme\u2013Corp", 1], ["claude/ecole-zoe", 6], ["EcoleZoe", 6]] as [string, number][])
      expect(checkPublicText(at("m", text), terms)).toEqual([`m: private term on line ${line} of the list`]);
    expect(checkPublicText(at("m", "Jane does the filing; a saint, a hospital, a co-op and a school"), terms)).toEqual([]);
    // The round line's hash is a hash only with a hex letter in it: twelve digits there are a number.
    expect(check("m", "Changelog: Cain 0.40.1 555501012345")).toEqual(["m: an account or card number"]);
    expect(check("m", "Changelog: Cain 0.40.1 5555010123a5")).toEqual([]);
  });

  test("a placeholder is only for what it names: a no-reply look-alike, a split address, a number that looks like a hash", () => {
    expect(check("m", "ask sam@users.noreply.github.com.evil.example")).toEqual(["m: an email address"]);
    expect(check("m", "ask sam@users.noreply.github.com\u200b.evil.example")).toEqual(["m: an email address"]);
    expect(check("m", "by <12345+builder@users.noreply\u200b.github.com>")).toEqual([]);
    expect(check("m", "ref 12345678abc")).toEqual(["m: an account or card number"]);
    expect(check("m", "Changelog: Cain 0.40.1 12345678901a and digest " + "12345678".repeat(7) + "abcdef12")).toEqual([]);
    // No list where the laptop named one: the message names the laptop's setting, not a path on the Pi.
    const none = checkPublicText(at("m", "plain"), null);
    expect(none[0]).toContain("PUBLIC_TEXT_TERMS");
    expect(none[0]).not.toContain("/data/");
  });

  test("the built-in rules hold too: a real address or number fails; a no-reply address, a date and a hash don't", () => {
    expect(check("m", "ask sam@mail.example about it")).toEqual(["m: an email address"]);
    expect(check("m", "call 555 010 1234 first")).toContain("m: a phone number");
    expect(check("m", "account 4000 1234 5678 9010")).toContain("m: an account or card number");
    expect(check("m", "a run of digits alone, 1234567890123456, is still a number")).toContain("m: an account or card number");
    expect(check("m", "Merged at 0a1b2c3d4e5f60718293a4b5c6d7e8f901234567 on 2026-12-19 by <12345+builder@users.noreply.github.com>")).toEqual([]);
    // The same rules as a brief: what passes here passes the review's own check, and what fails there fails here.
    const brief = (body: string) => privacyCheck({ id: "public-text", topic: "t", question: "q", body, needs_facts: false, consequential: false }, TERMS).ok;
    expect(brief(shown(CLEAN_MESSAGE))).toBe(true);
    expect(brief("Fix the move for Acme Corp")).toBe(false);
  });

  test("it fails closed: no list, an empty list, a list that can't be read, or a text too long to check", () => {
    for (const terms of [null, "# nothing yet\n", new TermsUnreadable("the private-terms list is there but can't be read (EACCES)")]) {
      const found = checkPublicText(at("m", "a plain message"), terms);
      expect(found).toHaveLength(1);
      expect(found[0]).toStartWith("can't be checked: ");
    }
    expect(check("the pull request's description", "plain words ".repeat(6000))).toEqual(["the pull request's description: over 60000 characters, too long to check"]);
  });
});

// A checkout with a base commit and a branch on top, as a build leaves it.
function checkout() {
  const dir = mkdtempSync(join(tmpdir(), "public-text-"));
  const git = (...a: string[]) => sh(["git", "-c", "user.name=Builder", "-c", "user.email=builder@users.noreply.github.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], dir);
  git("init", "--quiet", "-b", "main");
  let n = 0;
  const commit = (message: string, ...pre: string[]) => { writeFileSync(join(dir, "f.txt"), `${++n}\n`); git("add", "-A"); git(...pre, "commit", "--quiet", "-m", message); return git("rev-parse", "HEAD"); };
  const terms = join(dir, "..", `${dir.split(/[\\/]/).pop()}-terms.txt`);
  writeFileSync(terms, TERMS);
  const base = commit("base");
  const cli = (...a: string[]) => {
    const p = Bun.spawnSync([process.execPath, join(TOOLS, "public-text-check.ts"), ...a], { cwd: dir, env: cleanEnv(), stdout: "pipe", stderr: "pipe" });
    return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
  };
  return { dir, git, commit, terms, base, cli };
}

describe("golden: the check run over a branch's commits and a pull request's text", () => {
  test("commit messages from base to head: a private term in a subject or a body fails, naming the commit; stand-ins pass", () => {
    const c = checkout();
    const one = c.commit("Cain 0.40.1: his move carries the copy\n\nItem P300.\n\nCo-Authored-By: A Builder <noreply@builder.example>");
    const range = ["--dir", c.dir, "--base", c.base, "--head", "HEAD", "--terms", c.terms];
    expect(c.cli(...range, "--branch", "claude/copy-follows-move")).toEqual({ code: 0, out: "clean: 4 text(s) checked", err: "" });
    const two = c.commit("Fix what Acme Corp saw");
    const three = c.commit("Tidy\n\nAs zorblax7 said this morning.");
    const bad = c.cli(...range);
    expect(bad.code).toBe(1);
    expect(bad.err.split("\n").sort()).toEqual([`commit ${two.slice(0, 10)}, its message: private term on line 2 of the list`,
      `commit ${three.slice(0, 10)}, its message: private term on line 4 of the list`].sort());
    expect((bad.out + bad.err).toLowerCase()).not.toMatch(/acme|zorblax/);
    expect(bad.err).not.toContain(one.slice(0, 10));
    // The author line is public too.
    const four = c.commit("Plain words", "-c", "user.name=Zoë");
    expect(c.cli("--dir", c.dir, "--base", three, "--head", "HEAD", "--terms", c.terms).err.split("\n"))
      .toEqual([`commit ${four.slice(0, 10)}, its author: private term on line 3 of the list`, `commit ${four.slice(0, 10)}, its committer: private term on line 3 of the list`]);
    expect(commitTexts(c.dir, [`${c.base}..HEAD`])).toHaveLength(12);
  }, 60_000);

  test("a pull request's title and description: a private term fails, stand-ins pass, and no list is never a pass", () => {
    const c = checkout();
    const body = join(c.dir, "..", `${c.dir.split(/[\\/]/).pop()}-body.md`);
    writeFileSync(body, CLEAN_BODY);
    expect(c.cli("--title", "Cain 0.40.1: a move you ask for carries its Family copy", "--body-file", body, "--terms", c.terms).code).toBe(0);
    const title = c.cli("--title", "Cain 0.40.1: Zoë's move carries its copy", "--body-file", body, "--terms", c.terms);
    expect(title).toMatchObject({ code: 1, err: "the pull request's title: private term on line 3 of the list" });
    writeFileSync(body, CLEAN_BODY + "\nHe said: \"the Acme Corp one was left behind\".\n");
    const text = c.cli("--title", "Cain 0.40.1: a move carries its copy", "--body-file", body, "--terms", c.terms);
    expect(text).toMatchObject({ code: 1, err: "the pull request's description: private term on line 2 of the list" });
    // No list named, a list that isn't there, an empty one: it couldn't check, and says so.
    expect(c.cli("--title", "x").code).toBe(2);
    expect(c.cli("--title", "x", "--terms", join(c.dir, "no-such-list.txt"))).toMatchObject({ code: 2, err: expect.stringContaining("can't be checked") });
    writeFileSync(c.terms, "# empty\n");
    expect(c.cli("--title", "x", "--terms", c.terms).code).toBe(2);
    expect(c.cli("--terms", c.terms).code).toBe(2);                       // nothing to check is a usage error, not a pass
    writeFileSync(c.terms, TERMS);
    writeFileSync(body, " \n");
    expect(c.cli("--title", "", "--terms", c.terms)).toMatchObject({ code: 2, err: "nothing to check: the pull request's title is empty" });
    expect(c.cli("--title", "x", "--body-file", body, "--terms", c.terms)).toMatchObject({ code: 2, err: "nothing to check: the pull request's description is empty" });
    expect(c.cli("--base", "--upload-pack=x", "--head", "HEAD", "--terms", c.terms).code).toBe(2);
  }, 60_000);
});

describe("golden: the pre-push hook checks what a push makes public", () => {
  test("with the list named, a push with a private term in a commit or the branch name is refused; reworded, it goes", () => {
    const r = rig();
    r.at(new Date());
    const record = join(r.root, "laptop");
    sh(["git", "-c", "core.autocrlf=false", "clone", "--quiet", r.remote, record], r.root);
    r.inbox(["1.json", { id: "lap-take-1", from: `laptop:${SA}`, ops: [{ op: "take", item: "P33", for: "chat: x", branches: ["claude/stand-in", "claude/zorblax7-fix", "claude/no-list"] }] }]);
    cycle(r.cfg);
    const origin = join(r.root, "harness.git"), work = join(r.root, "harness");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", origin], r.root);
    sh(["git", "clone", "--quiet", origin, work], r.root);
    const git = (...a: string[]) => sh(["git", "-c", "user.name=Builder", "-c", "user.email=builder@users.noreply.github.com", "-c", "commit.gpgsign=false", ...a], work);
    let n = 0;
    const commit = (message: string, ...flags: string[]) => { writeFileSync(join(work, "f.txt"), `${++n}\n`); git("add", "-A"); git("commit", "--quiet", ...flags, "-m", message); };
    commit("base");
    git("push", "--quiet", "origin", "HEAD:refs/heads/main");          // no hook: main as it already is
    git("fetch", "--quiet", "origin");
    const terms = join(r.root, "terms.txt");
    writeFileSync(terms, TERMS);
    const guard = { CLAUDE_CODE_SESSION_ID: SA, RECORD_CLONE: record, RECORD_GUARDED_REMOTE: "harness\\.git$", RECORD_HOLDS_FETCH_S: "0" };
    const push = (branch: string, env: Record<string, string>) => {
      const p = Bun.spawnSync(["git", "-c", `core.hooksPath=${TOOLS}`, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], { cwd: work, stdout: "pipe", stderr: "pipe", env: cleanEnv({ ...guard, ...env }) });
      return { code: p.exitCode, err: p.stderr.toString() };
    };
    const pushed = () => sh(["git", "branch", "--list", "--format=%(refname:short)"], origin).split("\n").sort();

    commit("Fix what Acme Corp saw");
    // Already on another remote of this checkout, it is still new to the one being pushed to.
    const mirror = join(r.root, "mirror.git");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", mirror], r.root);
    git("remote", "add", "mirror", mirror);
    git("push", "--quiet", "mirror", "HEAD:refs/heads/kept");
    git("fetch", "--quiet", "mirror");
    const refused = push("claude/stand-in", { PUBLIC_TEXT_TERMS: terms });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain("push refused: what this push would make public didn't pass the privacy check");
    expect(refused.err).toContain("its message: private term on line 2 of the list");
    expect(refused.err.toLowerCase()).not.toContain("acme");
    expect(pushed()).toEqual(["main"]);
    // The old behaviour, still what happens when the laptop names no list: the same push goes through.
    expect(push("claude/no-list", {}).code).toBe(0);
    // A list named but not there refuses: it never counts as a pass.
    const noList = push("claude/stand-in", { PUBLIC_TEXT_TERMS: join(r.root, "no-such-list.txt") });
    expect(noList.code).not.toBe(0);
    expect(noList.err).toContain("can't be checked");
    // Reworded with a stand-in, the push goes.
    commit("Fix what the owner saw", "--amend");
    expect(push("claude/stand-in", { PUBLIC_TEXT_TERMS: terms })).toMatchObject({ code: 0 });
    // The branch's own name is checked too.
    const named = push("claude/zorblax7-fix", { PUBLIC_TEXT_TERMS: terms });
    expect(named.code).not.toBe(0);
    expect(named.err).toContain("the branch name: private term on line 4 of the list");
    expect(pushed()).toEqual(["claude/no-list", "claude/stand-in", "main"]);
    rmSync(r.root, { recursive: true, force: true });
  }, 120_000);
});

// The outside review's first round (pull request 258): the gaps it found in the check, each with a test that failed
// on the head it reviewed.
describe("golden: the check finds a term in every form a push can carry it", () => {
  const LIST = "Acme Corp\nZoë\nSmith-Jones Clinic\nAcmeCorp\nZarvo\nre:zorblax\\d+\n";
  const line = (text: string) => checkPublicText(at("m", text), LIST);

  test("joined and separated words in any mix, punctuation inside a one-word term, and a long one-word term inside a token", () => {
    for (const [text, n] of [["SmithJones Clinic", 3], ["Smith JonesClinic", 3], ["smithjones-clinic", 3], ["claude/smith-jonesclinic", 3],
      ["Acme-Corp", 4], ["acme.corp", 4], ["claude/acme_corp-fix", 1], ["zarvo42", 5], ["claude/zarvofix", 5], ["ZarvoBuild", 5],
      ["builder-zar.vo-7", 5]] as [string, number][])
      expect(line(text)).toContain(`m: private term on line ${n} of the list`);
    // Ordinary words around them aren't the terms.
    for (const text of ["the acme of a corporate plan", "acme corporate", "smith, jones and a clinic", "Smith Jonestown Clinic",
      "a zoetrope", "a zar vo note", "the zarv on the shelf"])
      expect(line(text)).toEqual([]);
  });

  test("percent-escapes are read as what they stand for, the built-in rules too, and a broken escape is only text", () => {
    expect(line("see Acm%65%20Corp")).toEqual(["m: private term on line 1 of the list"]);
    expect(line("for Zo%C3%AB")).toEqual(["m: private term on line 2 of the list"]);
    expect(line("for Zo%25C3%25AB")).toEqual(["m: private term on line 2 of the list"]);   // escaped twice
    expect(line("ask sam%40mail.example")).toEqual(["m: an email address"]);
    expect(line("call 555%20010%201234")).toContain("m: a phone number");
    for (const text of ["100%zz done", "a lone % sign", "half an escape %C3 here", "%E2%82 cut", "%"]) expect(line(text)).toEqual([]);
  });

  test("the same term in parts one after another is found in each, whatever form it takes", () => {
    const parts = ["Acme Corp", "Acme Corp", "acmecorp", "acmecorp", "Zarvo1", "zarvo2", "zorblax7", "zorblax8", "Zoë", "Zoë"]
      .map((text, i) => ({ what: `part ${i}`, text }));
    const found = checkPublicText(parts, LIST);
    for (const p of parts) expect(found.some((f) => f.startsWith(`${p.what}: private term`))).toBe(true);
  });
});

describe("golden: the CLI takes each option once", () => {
  test("a repeated option, or a title given two ways, is a usage error in either order", () => {
    const c = checkout();
    const f = (name: string, text: string) => { const p = join(c.dir, "..", `${c.dir.split(/[\\/]/).pop()}-${name}`); writeFileSync(p, text); return p; };
    const title = f("title.txt", "Cain 0.40.1: a move carries its copy"), one = f("one.md", CLEAN_BODY), two = f("two.md", CLEAN_BODY + "\nAcme Corp\n");
    for (const args of [["--title", "x", "--title", "y"], ["--body-file", one, "--body-file", two], ["--body-file", two, "--body-file", one],
      ["--title", "x", "--title-file", title], ["--title-file", title, "--title", "x"], ["--title-file", title, "--title-file", title],
      ["--title", "x", "--terms", c.terms, "--terms", c.terms], ["--branch", "a", "--branch", "b"]]) {
      const r = c.cli(...args, ...(args.includes("--terms") ? [] : ["--terms", c.terms]));
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/given twice|two titles/);
    }
    expect(c.cli("--title-file", title, "--body-file", one, "--terms", c.terms).code).toBe(0);
  }, 60_000);
});

// A laptop's checkout with origin (the public repository, harness.git) and a record of holds, as the hook sees them.
function hookRig() {
  const r = rig();
  r.at(new Date());
  const record = join(r.root, "laptop");
  sh(["git", "-c", "core.autocrlf=false", "clone", "--quiet", r.remote, record], r.root);
  r.inbox(["1.json", { id: "lap-take-1", from: `laptop:${SA}`, ops: [{ op: "take", item: "P33", for: "chat: x", branches: ["claude/stand-in", "claude/other"] }] }]);
  cycle(r.cfg);
  const origin = join(r.root, "harness.git"), work = join(r.root, "harness");
  sh(["git", "init", "--quiet", "--bare", "-b", "main", origin], r.root);
  sh(["git", "clone", "--quiet", origin, work], r.root);
  const git = (...a: string[]) => sh(["git", "-c", "user.name=Builder", "-c", "user.email=builder@users.noreply.github.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...a], work);
  let n = 0;
  const commit = (message: string, ...flags: string[]) => { writeFileSync(join(work, "f.txt"), `${++n}\n`); git("add", "-A"); git("commit", "--quiet", ...flags, "-m", message); };
  commit("base");
  git("push", "--quiet", "origin", "HEAD:refs/heads/main");
  git("fetch", "--quiet", "origin");
  const terms = join(r.root, "terms.txt");
  writeFileSync(terms, TERMS);
  const guard = { CLAUDE_CODE_SESSION_ID: SA, RECORD_CLONE: record, RECORD_GUARDED_REMOTE: "harness\\.git$", RECORD_HOLDS_FETCH_S: "0" };
  const push = (to: string, ref: string, env: Record<string, string>, drop: string[] = []) => {
    const e = cleanEnv({ ...guard, ...env });
    for (const k of drop) delete e[k];
    const p = Bun.spawnSync(["git", "-c", `core.hooksPath=${TOOLS}`, "push", "--quiet", to, ref], { cwd: work, stdout: "pipe", stderr: "pipe", env: e });
    return { code: p.exitCode, err: p.stderr.toString() };
  };
  const pushed = () => sh(["git", "for-each-ref", "--format=%(refname)"], origin).split("\n").filter(Boolean).sort();
  return { r, origin, work, git, commit, terms, push, pushed, done: () => rmSync(r.root, { recursive: true, force: true }) };
}
const PRIVACY = "push refused: what this push would make public didn't pass the privacy check";

describe("golden: the hook's privacy check runs on every push path", () => {
  test("first, before the hold guard: no session id, a remote the guard doesn't cover, or no record clone never skips it", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const withTerms = { PUBLIC_TEXT_TERMS: h.terms };
    for (const [env, drop] of [[withTerms, ["CLAUDE_CODE_SESSION_ID"]], [{ ...withTerms, RECORD_GUARDED_REMOTE: "no-such-remote$" }, []],
      [withTerms, ["RECORD_CLONE"]], [{ ...withTerms, RECORD_CLONE: join(h.r.root, "no-such-clone") }, []]] as [Record<string, string>, string[]][]) {
      const p = h.push("origin", "HEAD:refs/heads/claude/stand-in", env, drop);
      expect(p.code).not.toBe(0);
      expect(p.err).toContain(PRIVACY);
      expect(p.err).toContain("its message: private term on line 2 of the list");
    }
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    // A remote named private (the record, by default) is left out; any other is checked.
    expect(h.push("origin", "HEAD:refs/heads/claude/other", { ...withTerms, RECORD_GUARDED_REMOTE: "no-such-remote$", PUBLIC_TEXT_PRIVATE_REMOTE: h.origin }).code).toBe(0);
    h.done();
  }, 120_000);

  test("a list variable set but empty or blank refuses the push, saying so; unset, the push goes as before", () => {
    const h = hookRig();
    h.commit("Fix what the owner saw");
    for (const blank of ["", "   "]) {
      const p = h.push("origin", "HEAD:refs/heads/claude/stand-in", { PUBLIC_TEXT_TERMS: blank });
      expect(p.code).not.toBe(0);
      expect(p.err).toContain("PUBLIC_TEXT_TERMS is set but empty");
    }
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in", {}).code).toBe(0);
    h.done();
  }, 120_000);

  test("a commit already on a private mirror is still checked when pushed by address; by name only the remote's own refs count", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const mirror = join(h.r.root, "mirror.git");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", mirror], h.r.root);
    h.git("remote", "add", "mirror", mirror);
    h.git("push", "--quiet", "--no-verify", "mirror", "HEAD:refs/heads/kept");
    h.git("fetch", "--quiet", "mirror");
    const env = { PUBLIC_TEXT_TERMS: h.terms, RECORD_GUARDED_REMOTE: "harness\\.git/?$" };
    const byUrl = h.push(h.origin, "HEAD:refs/heads/claude/stand-in", env);
    expect(byUrl.code).not.toBe(0);
    expect(byUrl.err).toContain(PRIVACY);
    expect(byUrl.err).toContain("its message: private term on line 2 of the list");
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in", env).err).toContain(PRIVACY);
    // Once the commit is on origin (pushed past the hook), a later push by name checks only what is new.
    h.git("push", "--quiet", "--no-verify", "origin", "HEAD:refs/heads/claude/other");
    h.git("fetch", "--quiet", "origin");
    h.commit("Tidy the move");
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in", env)).toMatchObject({ code: 0 });
    // The same commits pushed by address to a new branch: nothing there is known to be public, so all of them are checked.
    const again = h.push(h.origin, "HEAD:refs/heads/claude/third", env);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain("its message: private term on line 2 of the list");
    h.done();
  }, 120_000);

  test("an annotated tag's message and tagger are checked, not only its name", () => {
    const h = hookRig();
    const env = { PUBLIC_TEXT_TERMS: h.terms };
    h.git("tag", "-a", "v1", "-m", "As Acme Corp asked");
    const message = h.push("origin", "refs/tags/v1", env);
    expect(message.code).not.toBe(0);
    expect(message.err).toMatch(/tag [0-9a-f]{10}, its message: private term on line 2 of the list/);
    h.git("-c", "user.name=Zoë", "tag", "-a", "v2", "-m", "A plain release");
    const tagger = h.push("origin", "refs/tags/v2", env);
    expect(tagger.err).toMatch(/tag [0-9a-f]{10}, its tagger: private term on line 3 of the list/);
    expect(tagger.err).not.toContain("its message");
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    h.done();
  }, 120_000);

  test("a remote that fetches from a private mirror and pushes to the public one: its tracking refs don't count", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const mirror = join(h.r.root, "mirror.git");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", mirror], h.r.root);
    h.git("push", "--quiet", "--no-verify", mirror, "HEAD:refs/heads/claude/stand-in");
    h.git("remote", "add", "pub", mirror);
    h.git("config", "remote.pub.pushurl", h.origin);
    h.git("fetch", "--quiet", "pub");
    const p = h.push("pub", "HEAD:refs/heads/claude/stand-in", { PUBLIC_TEXT_TERMS: h.terms, RECORD_GUARDED_REMOTE: "harness\\.git/?$" });
    expect(p.code).not.toBe(0);
    expect(p.err).toContain(PRIVACY);
    expect(p.err).toContain("its message: private term on line 2 of the list");
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    h.done();
  }, 120_000);

  test("a tag message loses only a complete signature block at its very end; a quoted header never hides what follows it", () => {
    const h = hookRig();
    const env = { PUBLIC_TEXT_TERMS: h.terms, RECORD_GUARDED_REMOTE: "no-such-remote$" };
    const head = h.git("rev-parse", "HEAD");
    const tag = (name: string, message: string) => {
      const file = join(h.r.root, `${name}.tag`);
      writeFileSync(file, `object ${head}\ntype commit\ntag ${name}\ntagger Builder <builder@users.noreply.github.com> 1766000000 +0000\n\n${message}`);
      const sha = sh(["sh", "-c", `git mktag < '${file}'`], h.work);
      h.git("update-ref", `refs/tags/${name}`, sha);
    };
    const SIG = "-----BEGIN SSH SIGNATURE-----\nU1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAg\nQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n-----END SSH SIGNATURE-----\n";
    const QUOTED = "A plain release\n-----BEGIN PGP SIGNATURE-----\nAs Acme Corp asked\n";
    tag("v1", QUOTED);
    tag("v2", QUOTED + SIG);
    tag("v3", "A plain release\n" + SIG + "As Acme Corp asked\n");
    for (const v of ["v1", "v2", "v3"]) {
      const p = h.push("origin", `refs/tags/${v}`, env);
      expect(p.code).not.toBe(0);
      expect(p.err).toMatch(/tag [0-9a-f]{10}, its message: private term on line 2 of the list/);
    }
    // A clean message with a complete signature block at its end goes, the block left off.
    tag("v4", "A plain release\n" + SIG);
    expect(h.push("origin", "refs/tags/v4", env)).toMatchObject({ code: 0 });
    expect(h.pushed()).toEqual(["refs/heads/main", "refs/tags/v4"]);
    h.done();
  }, 120_000);

  test("PUBLIC_TEXT_PRIVATE_REMOTE empty, blank or a pattern is refused; a word that is part of a URL exempts nothing", () => {
    const h = hookRig();
    h.commit("Fix what Acme Corp saw");
    const env = { PUBLIC_TEXT_TERMS: h.terms, RECORD_GUARDED_REMOTE: "no-such-remote$" };
    for (const blank of ["", "   "]) {
      const p = h.push("origin", "HEAD:refs/heads/claude/stand-in", { ...env, PUBLIC_TEXT_PRIVATE_REMOTE: blank });
      expect(p.code).not.toBe(0);
      expect(p.err).toContain("PUBLIC_TEXT_PRIVATE_REMOTE is set but empty");
    }
    const pattern = h.push("origin", "HEAD:refs/heads/claude/stand-in", { ...env, PUBLIC_TEXT_PRIVATE_REMOTE: ".*" });
    expect(pattern.err).toContain("PUBLIC_TEXT_PRIVATE_REMOTE looks like a pattern");
    for (const broad of ["git", "record", "harness", "harness.git"]) {
      const p = h.push("origin", "HEAD:refs/heads/claude/stand-in", { ...env, PUBLIC_TEXT_PRIVATE_REMOTE: broad });
      expect(p.code).not.toBe(0);
      expect(p.err).toContain(PRIVACY);
    }
    expect(h.pushed()).toEqual(["refs/heads/main"]);
    // The whole URL, as written or with a trailing slash, names it.
    expect(h.push("origin", "HEAD:refs/heads/claude/stand-in", { ...env, PUBLIC_TEXT_PRIVATE_REMOTE: `${h.origin}/` }).code).toBe(0);
    h.done();
  }, 120_000);

  test("the private remote is matched as a whole address or host, in any of its URL forms", () => {
    const rec = ["https://github.com/HyndeSyte/org.git", "git@github.com:HyndeSyte/org.git", "ssh://git@github.com/hyndesyte/org/"];
    for (const u of rec) expect(isPrivateRemote(undefined, u)).toBe(true);
    for (const u of ["https://github.com/HyndeSyte/harness.git", "https://github.com/HyndeSyte/org-public", "https://example.com/HyndeSyte/org"])
      expect(isPrivateRemote(undefined, u)).toBe(false);
    for (const v of ["git", "record", "org", "HyndeSyte", "github"]) for (const u of [...rec, "https://github.com/HyndeSyte/harness.git"])
      expect(isPrivateRemote(v, u)).toBe(false);
    expect(isPrivateRemote("records.example", "git@records.example:a/b.git")).toBe(true);
    expect(isPrivateRemote("records.example", "https://git.records.example/a/b.git")).toBe(false);
    for (const v of ["", " ", "\t"]) expect(isPrivateRemote(v, rec[0])).toMatchObject({ error: expect.stringContaining("empty") });
    expect(unsigned("Rel\n-----BEGIN PGP SIGNATURE-----\n\nabc+/=\n-----END PGP SIGNATURE-----\n")).toBe("Rel\n");
  });
});
