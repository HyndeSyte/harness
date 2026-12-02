// Cain 0.21.0: the seats judge by the owner's severity test word for word, and a pull request's brief can carry the
// real diff (review/diff.ts, review.sh diff), with the privacy backstop unchanged.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { outbound, privacyCheck, prompt, type Brief, type Role } from "../rootfs/opt/cain/review/core.ts";
import { DIFF_ROOM, diffBody, placeholders } from "../rootfs/opt/cain/review/diff.ts";

// The owner's text, as the job gave it, held here as its own literal.
const OWNER_TEST = `A finding holds a piece only if this change itself causes it: the harm comes from what the diff adds or changes. A risk that already exists without the change (older code, live behaviour, another job, a runbook, a step outside the repo) never holds the piece, however serious: it is filed the same turn as its own Build item, named in one line, and that item is reviewed like any other. A change that removes or simplifies something is judged on what it leaves, not on what the whole system still lacks.

Serious, fixed before it ships: in ordinary use it could lose or corrupt something of his (a message, a tap, a card, a calendar change, a record, money), act wrongly or without his go (a wrong, unapproved or repeated action), expose a secret or widen what anyone can reach, or let something fail without anyone hearing of it.
Everything else is a follow-up: a window that needs a crash or a rare timing and fails safe (a repeat notice, a delay, a retry), hardening, an edge case, wording, polish, and tests for those.`;

const ROLES: Role[] = ["reviewer", "facts", "stand-in", "facts-stand-in"];
const brief = (o: Partial<Brief> = {}): Brief => ({ id: "rd-1", topic: "A change", question: "Is it sound?", body: "The plan.", needs_facts: true, consequential: false, ...o });
const TERMS = "# terms\nAcme Corp\nre:zorblax\\d+\n";

describe("the owner's severity test in every prompt", () => {
  test("a full round and a fix-only round carry it whole, for each role; the old wording is gone", () => {
    for (const role of ROLES) {
      for (const o of [outbound(brief()), outbound(brief(), { earlier: ["Gemini: a finding"] })]) {
        const p = prompt(o, role);
        expect(p.system).toContain(OWNER_TEST);
        expect(p.system).toContain('start its problem with "SERIOUS:" or "FOLLOW-UP:"');
        expect(p.system).not.toContain("widen reach, or fail silently");
        expect(p.system).not.toContain("say it is pre-existing");
      }
    }
  });
});

// A diff of one file, with one hunk.
const file = (path: string, lines: string[], extra = "") =>
  `diff --git a/${path} b/${path}\n${extra}index 1234567..7654321 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
const passes = (body: string) => privacyCheck({ ...brief(), body: `Scope: the change below.\n${body}` }, TERMS).ok;

describe("a pull request's diff as a brief's body part", () => {
  test("the code goes in; vendored and generated files are left out and named; index lines are gone", () => {
    const d = file("cain/x.ts", ["const a = 1;"]) + file("cain/vendor/lib.js", ["junk"]) + file("bun.lock", ["lock"]);
    const t = diffBody(d, TERMS);
    expect(t).toContain("+const a = 1;");
    expect(t).toContain("Left out as vendored or generated files: cain/vendor/lib.js, bun.lock.");
    expect(t).not.toContain("junk");
    expect(t).not.toMatch(/^index /m);
    expect(passes(t)).toBe(true);
  });

  test("spans the backstop blocks become plain placeholders, never re-spelled", () => {
    expect(placeholders("x 1234567 100644 y")).toBe("x [mode] y");
    expect(placeholders("due 2026-12-02, mail a.b@example.com")).toBe("due [date], mail [email]");
    expect(privacyCheck({ ...brief(), body: "deadbee 1234567 100644" }, TERMS).ok).toBe(false);
    const d = file("cain/x.ts", ["const due = \"2026-12-02\";", "const to = \"owner@example.com\";", "// 1234567 100644 tree line"]);
    const t = diffBody(d, TERMS);
    expect(t).toContain('+const due = "[date]";');
    expect(t).toContain('+const to = "[email]";');
    expect(t).toContain("+// [mode] tree line");
    expect(t).not.toContain("example.com");
    expect(t).not.toContain("2026");
    expect(passes(t)).toBe(true);
  });

  test("a line the backstop still blocks is left out, with its file and line count named; the term is never sent in any form", () => {
    const d = file("cain/x.ts", ["const ok = 1;", "// for Acme Corp", "const n = 4111 1111 1111 1111;", "// zorblax42 key", "const ok2 = 2;"]);
    const t = diffBody(d, TERMS);
    expect(t).toContain("Left out by the privacy check: 3 lines of cain/x.ts.");
    expect(t).toContain("+const ok = 1;");
    expect(t).toContain("+const ok2 = 2;");
    const flat = t.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const s of ["acmecorp", "zorblax", "4111111111111111"]) expect(flat).not.toContain(s);
    for (const s of ["Acme Corp", "zorblax"]) {
      expect(t).not.toContain(Buffer.from(s).toString("base64"));
      expect(t).not.toContain(encodeURIComponent(s));
    }
    expect(passes(t)).toBe(true);
  });

  test("a file whose name the backstop blocks is never named", () => {
    const t = diffBody(file("cain/x.ts", ["const a = 1;"]) + file("notes/Acme Corp.ts", ["const b = 2;"]), TERMS);
    expect(t).toContain("Left out by the privacy check: 1 file whose name it blocks.");
    expect(t.toLowerCase()).not.toContain("acme");
  });

  test("a term split over two lines fails the whole part rather than going out", () => {
    expect(() => diffBody(file("cain/x.ts", ["// Acme", "// Corp", "const a = 1;"]).replace("+// Corp", " Corp"), TERMS)).toThrow(/privacy check/);
  });

  test("past the room tests and docs go first, named; a code file that still doesn't fit is named plainly", () => {
    const big = (n: number) => Array.from({ length: n }, (_, i) => `line ${"x".repeat(40)} ${i}`);
    const d = file("cain/x.ts", ["const a = 1;"]) + file("cain/tests/x.test.ts", big(100)) + file("cain/DOCS.md", big(100)) + file("cain/rootfs/opt/cain/y.ts", big(50));
    const t = diffBody(d, TERMS, 6_000);
    expect(t.length).toBeLessThanOrEqual(6_000);
    expect(t).toContain("Left out for room (tests and docs): cain/tests/x.test.ts, cain/DOCS.md.");
    expect(t).toContain("+line");
    const u = diffBody(d, TERMS, 1_000);
    expect(u).toContain("Left out for room, not shown and not reviewed here: cain/rootfs/opt/cain/y.ts.");
    expect(u).toContain("+const a = 1;");
    expect(() => diffBody(d, TERMS, 100)).toThrow(/fits in 100/);
  });

  test("a part with no kept code hunk, or no terms list, is refused", () => {
    expect(() => diffBody(file("cain/DOCS.md", ["words"]), TERMS)).toThrow(/no code hunk/);
    expect(() => diffBody("diff --git a/x.png b/x.png\nBinary files differ\n", TERMS)).toThrow(/no code hunk/);
    expect(() => diffBody(file("bun.lock", ["x"]), TERMS)).toThrow(/no file to review/);
    expect(() => diffBody(file("cain/x.ts", ["a"]), null)).toThrow(/private-terms/);
    expect(DIFF_ROOM).toBeLessThan(60_000);
  });

  test("review.sh diff prints it from a local checkout with git", () => {
    const dir = mkdtempSync(join(tmpdir(), "rd-git-"));
    const git = (...a: string[]) => {
      const g = spawnSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
      expect(g.status).toBe(0);
      return g.stdout.trim();
    };
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.ts"), "const a = 1;\n");
    git("add", "."); git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "a.ts"), "const a = 2; // Acme Corp\nconst b = 3;\n");
    mkdirSync(join(dir, "vendor")); writeFileSync(join(dir, "vendor", "v.js"), "v\n");
    git("add", "."); git("commit", "-q", "-m", "head");
    const terms = join(dir, "..", `${dir.split("/").pop()}-terms.txt`);
    writeFileSync(terms, TERMS);
    const cli = join(dirname(import.meta.dir), "rootfs/opt/cain/review/cli.ts");
    const run = (...a: string[]) => spawnSync(process.execPath, [cli, "diff", ...a], { encoding: "utf8", env: { ...process.env, REVIEW_TERMS: terms } });
    const r = run(base, "HEAD", dir);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("+const b = 3;");
    expect(r.stdout).toContain("Left out as vendored or generated files: vendor/v.js.");
    expect(r.stdout).toContain("Left out by the privacy check: 1 line of a.ts.");
    expect(r.stdout.toLowerCase()).not.toContain("acme");
    expect(run("--upload-pack=x", "HEAD", dir).status).not.toBe(0);
    expect(run(base, "nope", dir).status).not.toBe(0);
  });
});
