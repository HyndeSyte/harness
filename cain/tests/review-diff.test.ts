// Cain 0.21.0: the seats judge by the owner's severity test word for word, and a pull request's brief can carry the
// real diff (review/diff.ts, review.sh diff), with the privacy backstop unchanged.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { outbound, privacyCheck, prompt, type Brief, type Role } from "../rootfs/opt/cain/review/core.ts";
import { DIFF_ROOM, diffBody, diffFiles, placeholders, readDiff, unquotePath } from "../rootfs/opt/cain/review/diff.ts";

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

  test("a term split over two lines, once the markers are off, leaves out its hunk, counted and named by file", () => {
    const d = file("cain/x.ts", ["// Acme", "// Corp", "const a = 1;"]).replace("+// Corp", " Corp") + file("cain/y.ts", ["const b = 2;"]);
    const t = diffBody(d, TERMS);
    expect(t).toContain("Left out by the privacy check: 1 hunk of cain/x.ts.");
    expect(t).toContain("+const b = 2;");
    expect(t.toLowerCase()).not.toContain("acme");
    expect(passes(t)).toBe(true);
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
    // A code file whose every line is left out is still no code to review, whatever document comes with it.
    expect(() => diffBody(file("cain/x.ts", ["Acme Corp"]) + file("cain/DOCS.md", ["words"]), TERMS)).toThrow(/no code hunk/);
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

// Round 1 fixes (Cain 0.21.0): file names, placeholders that could hide a term, and terms split by git's markers.
// A temporary git checkout, its own config set the way that would most mislead the reader.
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "rd-r1-"));
  const git = (...a: string[]) => {
    const g = spawnSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    expect(g.status).toBe(0);
    return g.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  for (const [k, v] of [["core.quotePath", "true"], ["diff.noprefix", "true"], ["diff.mnemonicPrefix", "true"], ["diff.renames", "false"], ["diff.suppressBlankEmpty", "true"]]) git("config", k, v);
  const put = (path: string, text: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  const commit = () => { git("add", "-A"); git("commit", "-q", "-m", "c"); return git("rev-parse", "HEAD"); };
  return { dir, git, put, commit };
}
const TERMS_R1 = "Acme Corp\nZoë\nre:zorblax\\d+\nre:quux\\d{4}-\\d{2}-\\d{2}\nre:mail to frobnitz@\nre:blorp deadbeef1\n";
const body = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `const ${tag}${i} = ${i}; // filler for ${tag}`).join("\n") + "\n";

describe("round 1: file names", () => {
  test("a non-ASCII private term in a file name never reaches stdout, literal or escaped, whatever the checkout's config", () => {
    const r = repo();
    r.put("a.ts", "const a = 1;\n"); r.put("Zoë-old.ts", body(12, "old")); r.put("keep.ts", body(12, "keep"));
    const base = r.commit();
    r.put("a.ts", "const a = 2;\n"); r.put("notes/Zoë plan.ts", "const z = 1;\n");
    r.git("mv", "Zoë-old.ts", "moved.ts");            // a rename out of a blocked name
    r.git("mv", "keep.ts", "Zoë.ts");                  // and one into it
    const head = r.commit();
    const home = mkdtempSync(join(tmpdir(), "rd-home-"));
    writeFileSync(join(home, ".gitconfig"), "[core]\n\tquotePath = true\n[diff]\n\tnoprefix = true\n\trenames = false\n");
    const prev = process.env.HOME;
    process.env.HOME = home;
    try {
      const g = readDiff(r.dir, base, head);
      expect(g.ok).toBe(true);
      expect((g as { diff: string }).diff).toContain("rename to moved.ts");
      const t = diffBody((g as { diff: string }).diff, TERMS_R1);
      expect(t).toContain("+const a = 2;");
      expect(t).toContain("Left out by the privacy check: 3 files whose name it blocks.");
      for (const s of ["Zoë", "zoë", "Zo\\303\\253", "\\303", "\\253", "moved.ts", "(unnamed)", "const z"]) expect(t).not.toContain(s);
      expect(t.normalize("NFD").toLowerCase()).not.toContain("zoe");
    } finally { process.env.HOME = prev; }
  });

  test("a name git quoted with octal escapes is decoded and checked; every header's name counts", () => {
    expect(unquotePath('"a/Zo\\303\\253 x.ts"')).toBe("a/Zoë x.ts");
    expect(unquotePath('"a/\\377.ts"')).toBeNull();
    expect(unquotePath('"a/x')).toBeNull();
    const q = `diff --git "a/Zo\\303\\253.ts" "b/Zo\\303\\253.ts"\nnew file mode 100644\n--- /dev/null\n+++ "b/Zo\\303\\253.ts"\n@@ -0,0 +1 @@\n+const q = 1;\n`;
    expect(diffFiles(q)[0].new).toBe("Zoë.ts");
    const t = diffBody(q + file("cain/x.ts", ["const a = 1;"]), TERMS_R1);
    expect(t).toContain("1 file whose name it blocks");
    expect(t).not.toContain("303");
    expect(t).not.toContain("const q");
    // A rename whose only blocked name is the old one, given only by its rename header.
    const ren = "diff --git a/one.ts b/two.ts\nsimilarity index 90%\nrename from Acme Corp.ts\nrename to two.ts\n";
    const v = diffBody(ren + file("cain/x.ts", ["const a = 1;"]), TERMS_R1);
    expect(v).toContain("1 file whose name it blocks");
    expect(v).not.toContain("two.ts");
    const ren2 = "diff --git a/Acme Corp.ts b/two.ts\nsimilarity index 90%\nrename from Acme Corp.ts\nrename to two.ts\n";
    const u = diffBody(ren2 + file("cain/x.ts", ["const a = 1;"]), TERMS_R1);
    expect(u).toContain("1 file whose name it blocks");
    expect(u).not.toContain("two.ts");
  });

  test("a header whose names can't be read or don't agree refuses the whole part, never \"(unnamed)\"", () => {
    const ok = file("cain/x.ts", ["const a = 1;"]);
    for (const bad of [
      "diff --git garbage\n@@ -1 +1 @@\n+const b = 1;\n",
      "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/y.ts\n@@ -1 +1 @@\n+const b = 1;\n",
      'diff --git "a/\\377.ts" "b/\\377.ts"\n@@ -1 +1 @@\n+const b = 1;\n',
      "diff --git a/x.ts b/x.ts\n--- x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n+const b = 1;\n",
    ]) expect(() => diffBody(ok + bad, TERMS_R1)).toThrow(/can't be read/);
  });
});

describe("round 1: a placeholder never hides a private term", () => {
  test("a term that ends in or holds a date, an email or a hash and mode drops the line, counted", () => {
    const d = file("cain/x.ts", ["const ok = 1;", "// zorblax2026-01-15", "// quux2026-01-15 tag", "// mail to frobnitz@example.com", "// blorp deadbeef1 100644 tree", "// due 2026-12-02 only"]);
    const t = diffBody(d, TERMS_R1);
    expect(t).toContain("Left out by the privacy check: 4 lines of cain/x.ts.");
    expect(t).toContain("+// due [date] only");          // a built-in failure alone is still rescued
    const flat = t.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const s of ["zorblax", "quux", "frobnitz", "blorp"]) expect(flat).not.toContain(s);
    expect(passes(t)).toBe(true);
  });
});

describe("round 1: a term split by git's line markers", () => {
  test("real git output: added, removed and context lines that read as the term without markers leave out their hunk", () => {
    const r = repo();
    const far = body(20, "pad");
    r.put("add.ts", "const top = 1;\n" + far + "const end = 1;\n");
    r.put("rem.ts", "// Acme\nCorp\n" + far);
    r.put("ctx.ts", "// Acme\n" + far);
    r.put("code.ts", "const c = 1;\n");
    const base = r.commit();
    r.put("add.ts", "const top = 2;\n" + far + "// Acme\nCorp\nconst end = 1;\n");   // two hunks: the first stays
    r.put("rem.ts", far);
    r.put("ctx.ts", "// Acme\nCorp all\n" + far);
    r.put("code.ts", "const c = 2;\n");
    const head = r.commit();
    const g = readDiff(r.dir, base, head);
    expect(g.ok).toBe(true);
    const raw = (g as { diff: string }).diff;
    expect(raw).toContain("+// Acme\n+Corp");
    expect(raw).toContain("-// Acme\n-Corp");
    expect(raw).toContain(" // Acme\n+Corp all");
    const t = diffBody(raw, TERMS_R1);
    expect(t).toContain("1 hunk of add.ts");
    expect(t).toContain("1 hunk of rem.ts");
    expect(t).toContain("1 hunk of ctx.ts");
    expect(t).toContain("+const top = 2;");
    expect(t).toContain("+const c = 2;");
    expect(t.toLowerCase()).not.toContain("acme");
    expect(passes(t)).toBe(true);
  });

  test("a term on one line that a marker would hide from an anchored pattern still drops that line", () => {
    const t = diffBody(file("cain/x.ts", ["const ok = 1;", "secretword here"]), "re:^secretword\n");
    expect(t).toContain("Left out by the privacy check: 1 line of cain/x.ts.");
    expect(t).not.toContain("secretword");
  });
});

// Round 2 fixes (Cain 0.22.0): what is shown is checked, each side is rebuilt per hunk, and terms test without g or y.
const diffOf = (r: ReturnType<typeof repo>, base: string, head: string) => {
  const g = readDiff(r.dir, base, head);
  expect(g.ok).toBe(true);
  return (g as { diff: string }).diff;
};
const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `  ${tag}${i}();`).join("\n") + "\n";

describe("round 2: what is shown, markers off", () => {
  test("real git output: a removed line beside an added one that reads as the term leaves out its hunk", () => {
    const r = repo();
    r.put("pair.ts", "const x = 1;\n// Acme\nconst y = 1;\n"); r.put("code.ts", "const c = 1;\n");
    const base = r.commit();
    r.put("pair.ts", "const x = 1;\nCorp\nconst y = 1;\n"); r.put("code.ts", "const c = 2;\n");
    const raw = diffOf(r, base, r.commit());
    expect(raw).toContain("-// Acme\n+Corp\n");
    const t = diffBody(raw, TERMS_R1);
    expect(t).toContain("Left out by the privacy check: 1 hunk of pair.ts.");
    expect(t).toContain("+const c = 2;");
    expect(t.toLowerCase()).not.toContain("acme");
    expect(passes(t)).toBe(true);
    expect(passes(t.replace(/^[+\- \\]/gm, ""))).toBe(true);
  });

  test("real git output: an added term half, a line left out for an email, then the other half leaves out its hunk", () => {
    const r = repo();
    r.put("mail.ts", "const x = 1;\nconst y = 1;\n"); r.put("code.ts", "const c = 1;\n");
    const base = r.commit();
    r.put("mail.ts", "const x = 1;\n// Acme\n// mail to frobnitz@example.com\nCorp\nconst y = 1;\n"); r.put("code.ts", "const c = 2;\n");
    const raw = diffOf(r, base, r.commit());
    expect(raw).toContain("+// Acme\n+// mail to frobnitz@example.com\n+Corp\n");
    const t = diffBody(raw, TERMS_R1);
    expect(t).toContain("Left out by the privacy check: 1 hunk of mail.ts.");
    expect(t.toLowerCase()).not.toContain("acme");
    expect(t).not.toContain("frobnitz");
    expect(passes(t.replace(/^[+\- \\]/gm, ""))).toBe(true);
  });

  test("real git output: an @@ header's function text ending in a term half above a line with the other half leaves out the hunk", () => {
    const r = repo();
    const before = "function go() { // Acme\n" + lines(6, "pad") + "Corp();\n" + lines(2, "mid") + "  old();\n" + lines(6, "tail") + "}\n";
    r.put("fn.ts", before); r.put("code.ts", "const c = 1;\n");
    const base = r.commit();
    r.put("fn.ts", before.replace("  old();", "  changed();")); r.put("code.ts", "const c = 2;\n");
    const raw = diffOf(r, base, r.commit());
    expect(raw).toMatch(/^@@ [^\n]*@@ function go\(\) \{ \/\/ Acme\n Corp\(\);$/m);
    const t = diffBody(raw, TERMS_R1);
    expect(t).toContain("Left out by the privacy check: 1 hunk of fn.ts.");
    expect(t.toLowerCase()).not.toContain("acme");
    expect(t).toContain("+const c = 2;");
  });

  test("the whole part is checked with its markers off as well", () => {
    // A term only the marker-stripped header line spells: no single line, hunk or name holds it.
    expect(() => diffBody(file("cain/x.ts", ["const a = 1;"]), "re:\\s\\+\\+ b/cain\n")).toThrow(/still fails the privacy check/);
  });
});

describe("round 2: each side rebuilt per hunk", () => {
  test("real git output: two far-apart hunks whose edges would spell the term are both kept", () => {
    const r = repo();
    const src = (a: string, b: string) => lines(6, "a") + `  ${a}();\n` + lines(2, "b") + "// Acme\n" + lines(12, "gap") + "Corp\n" + lines(2, "c") + `  ${b}();\n` + lines(6, "d");
    r.put("far.ts", src("one", "two"));
    const base = r.commit();
    r.put("far.ts", src("ONE", "TWO"));
    const raw = diffOf(r, base, r.commit());
    expect(raw.match(/^@@/gm)?.length).toBe(2);
    expect(raw).toMatch(/ \/\/ Acme\n@@ /);
    expect(raw).toMatch(/@@[^\n]*\n Corp\n/);
    const t = diffBody(raw, TERMS_R1);
    expect(t).not.toContain("Left out by the privacy check");
    expect(t).toContain("+  ONE();");
    expect(t).toContain("+  TWO();");
    expect(passes(t)).toBe(true);
    expect(passes(t.replace(/^[+\- \\]/gm, ""))).toBe(true);
  });
});

describe("round 2: the raw line before any placeholder, every time", () => {
  test("date, email and hash lines built at runtime: a term on the raw text drops each, in a row; a built-in one alone is rescued", () => {
    const date = ["2026", "11", "30"].join("-"), mail = ["ops", "example.org"].join("@"), hash = ["cafe", "f00d"].join("") + " " + ["100", "644"].join("");
    const terms = `re:${date}\nre:${mail.replace(".", "\\.")}\nre:cafef00d\n`;
    const hit = [`// due ${date}`, `// due ${date} again`, `// to ${mail}`, `// to ${mail} again`, `// tree ${hash}`, `// tree ${hash} again`];
    const t = diffBody(file("cain/x.ts", ["const ok = 1;", ...hit, `// other ${["2027", "01", "02"].join("-")}`]), terms);
    expect(t).toContain("Left out by the privacy check: 6 lines of cain/x.ts.");
    expect(t).toContain("+// other [date]");
    for (const s of [date, mail, "cafef00d", "again"]) expect(t).not.toContain(s);
    expect(t).not.toMatch(/\/\/ (due|to|tree) \[/);
  });
});

// Cain 0.28.8: a line with nothing but whitespace after its marker is never counted as left out.
describe("blank lines in a diff", () => {
  const hunk = (path: string, body: string[]) =>
    `diff --git a/${path} b/${path}\nindex 1234567..7654321 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,4 +1,5 @@\n${body.join("\n")}\n`;

  test("a cut diff with a blank context line and an added blank line passes whole", () => {
    const d = hunk("cain/x.ts", [" const a = 1;", " ", "-const b = 2;", "+const b = 3;", "+", " const c = 4;"]);
    const t = diffBody(d, TERMS, DIFF_ROOM, "git diff base..head", { whole: true });
    expect(t).not.toContain("Left out");
    expect(t.split("\n")).toContain(" ");
    expect(t.split("\n")).toContain("+");
    expect(t).toContain("+const b = 3;");
    expect(passes(t)).toBe(true);
  });

  test("a removed blank line and a whitespace-only line are kept too, in a normal review", () => {
    const d = hunk("cain/x.ts", [" const a = 1;", "-", "+\t  ", "+const b = 3;"]);
    const t = diffBody(d, TERMS);
    expect(t).not.toContain("Left out by the privacy check");
    expect(t.split("\n")).toContain("-");
    expect(t.split("\n")).toContain("+\t  ");
  });

  test("a blank line next to a line a term matches still hides that line", () => {
    const d = hunk("cain/x.ts", [" const a = 1;", " ", "+// Acme Corp owns this", "+", "+const b = 3;"]);
    const t = diffBody(d, TERMS);
    expect(t).toContain("Left out by the privacy check: 1 line of cain/x.ts.");
    expect(t.toLowerCase()).not.toContain("acme");
    expect(t).toContain("+const b = 3;");
    expect(passes(t)).toBe(true);
    expect(() => diffBody(d, TERMS, DIFF_ROOM, "git diff base..head", { whole: true })).toThrow(/1 line of cain\/x\.ts/);
  });
});
