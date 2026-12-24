// The privacy check over a push's files: the lines its commits add and the names of new files.
// Invented terms only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { TermsUnreadable } from "../rootfs/opt/cain/review/core.ts";
import { addedBy, checkAdded, decoded, fileTerms, leftOut, notRead, readLog } from "../tools/public-lines-check.ts";
import { cleanEnv, sh } from "./rig.ts";

const TOOLS = resolve(import.meta.dir, "../tools");
const HIS = "the private list", TERMS = "# the owner's list, invented\nAcme Corp\nZoë\nre:zorblax\\d+\n";
const made: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "public-lines-")); made.push(d); return d; };
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });

function repo() {
  const dir = temp(), git = (...a: string[]) => sh(["git", "-c", "core.autocrlf=false", "-c", "user.name=Builder", "-c", "user.email=builder@users.noreply.github.com", "-c", "commit.gpgsign=false", ...a], dir);
  git("init", "--quiet", "-b", "main");
  const put = (path: string, text: string | Uint8Array) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
  const commit = (files: Record<string, string | Uint8Array>) => { for (const [p, t] of Object.entries(files)) put(p, t); git("add", "-A"); git("commit", "--quiet", "--allow-empty", "-m", "x"); return git("rev-parse", "HEAD"); };
  return { dir, git, commit };
}
const at = (text: string, path = "a.ts") => ({ files: [{ commit: "c1", path, lines: text.split("\n").map((t, i) => ({ n: i + 1, text: t })) }], names: [] as string[] });
const his = (text: string, terms = TERMS) => checkAdded(at(text), terms);
const hit = (n: number, line = 1, path = "a.ts") => `commit c1, ${path} line ${line}: private term, entry ${n} of ${HIS}`;

describe("the lines a push adds", () => {
  test("a finding names the file, the line and the entry's number, never the word; ordinary code passes", () => {
    expect(his("const a = 1;\n// as Acme Corp asked")).toEqual([hit(2, 2)]);
    for (const text of ["acmeCorp", "ACME_CORP", "acme-corp", "seenAcmeCorpOnce", "\"at\\nAcme Corp\""]) expect(his(text)).toEqual([hit(2)]);
    expect(his("Zoe's day")).toEqual([hit(3)]);
    expect(his("id zorblax7")).toEqual([hit(4)]);
    expect(his("for Acme\nCorp only")).toEqual([hit(2)]);   // over two lines: named by the first
    for (const text of ["zoetrope", "pacmecorporate", "a corp that acme owns", "sam@mail.example 555 010 1234"]) expect(his(text)).toEqual([]);
    expect(his("a Lab day\nacmecorp\nx", "Acme Corp\nLab\n").join()).not.toMatch(/acme|lab/i);
  });

  test("every entry finds itself, however it is written; the owner's first name alone is not looked for, his surname is", () => {
    const entries = ["McAlder", "QVLtrip", "iZorb Labs", "O'Quill", "Zeppo-Bar", "ZORBLAX", "Zoë Linden", "x9Kite", "MilLbrook", "12 N Alder St", "a.zorb@mail.example"];
    for (const e of entries) for (const text of [e, `(${e})`, e.toUpperCase(), e.toLowerCase()]) expect([e, his(`see ${text} now`, `${e}\n`)]).toEqual([e, [hit(1)]]);
    expect(his("Dane said, for dane and DANE", "Dane\nQVL\n")).toEqual([]);
    expect(his("Dane Zorblax said", "Dane\nDane Zorblax\nZorblax\n")).toEqual([hit(2), hit(3)]);
  });

  test("the account's name passes in this repository's address, and only there", () => {
    const me = ["Hynd", "eSyte"].join(""), list = me + "\n";
    for (const t of [`https://github.com/${me}/harness/pull/1`, `/repos\\/${me}\\/harness/`, `${me}@users.noreply.github.com`]) expect(his(t, list)).toEqual([]);
    for (const t of [me, `by ${me.toLowerCase()}`, `${me}@mail.example`, `${me} / x`]) expect(his(t, list)).toEqual([hit(1)]);
  });

  test("a file name that holds a term is not printed, with a finding or as not read", () => {
    const found = checkAdded({ files: [{ commit: "c1", path: "for-acme-corp.txt", lines: [{ n: 1, text: "Zoë" }] }], names: ["for-acme-corp.txt"] }, TERMS);
    expect(found).toEqual([`the name of a file this adds: private term, entry 2 of ${HIS}`, `commit c1, a file whose name isn't shown line 1: private term, entry 3 of ${HIS}`]);
    expect(notRead(["p.png", "acme-corp.gif", "a\x1b[2J.png"], TERMS)).toEndWith(": p.png, a file whose name isn't shown, a?[2J.png");
    expect(notRead([], TERMS)).toBeNull();
    expect(notRead(Array.from({ length: 23 }, (_, i) => `${i}.png`), TERMS)).toEndWith("19.png and 3 more");
    expect(notRead(["p.png"], null)).not.toContain("p.png");
  });

  test("UTF-16 is read, either way round; what isn't text is not", () => {
    const text = "one\r\nfor Acme Corp, Zoë\r\nlast", le = Buffer.from(`\uFEFF${text}`, "utf16le"), split = (b: Buffer) => b.toString("latin1").split("\n");
    for (const b of [le, Buffer.from(le).swap16()]) expect(decoded(split(b))!.join("\n")).toBe(text);
    expect(decoded(split(le).slice(1, 2))).toEqual(["for Acme Corp, Zoë\r"]);   // a line from the middle, with no mark
    expect(decoded(["Zoë"].map((t) => Buffer.from(t).toString("latin1")))).toEqual(["Zoë"]);
    for (const b of [[0x89, 0, 1, 2, 10, 0], [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]]) expect(decoded(split(Buffer.from(b)))).toBeNull();
  });

  test("three letters inside a hash or key are no finding; the same letters in a long word chain are", () => {
    expect(his(`"sha512-${"aB3/Qvl+9".repeat(8)}=="`, "QVL\n")).toEqual([]);
    for (const text of ["from/QVL/to/a/long/path/of/plain/words/only", "Users/Someone1/Trips2/QVL/Archive3/Photos/Summer/Best", "Users/Someone1/Trips2/QvlDays2026/Archive3/Photos/Summer"])
      expect(his(text, "QVL\n")).toEqual([hit(1)]);
    expect(his("Users/Someone1/Trips2/Archive3/MillbrookPhotos20x/Summer", "Millbrook\n")).toEqual([hit(1)]);   // longer: looked for in all of it
  });

  test("it fails closed: no list, an empty one, one that can't be read, an open files: off", () => {
    for (const text of [null, "# nothing\n", new TermsUnreadable("EACCES"), "# files: off\nAcme Corp\n"])
      expect(checkAdded(at("plain"), text)[0]).toStartWith(`the files can't be checked: ${HIS}: `);
    expect(his("Acme Corp and Zoë", "# files: off\nAcme Corp\n# files: on\nZoë\n")).toEqual([hit(4)]);
    expect("terms" in fileTerms(TERMS)).toBe(true);
  });

  test("name lists by design and lock files are left out by path, and nothing beside them", () => {
    for (const p of ["surface/export/names/surnames.txt", "cain/rootfs/opt/cain/surface/export/vocabulary.txt", "surface/export/name-words.txt", "cain/rootfs/opt/cain/pcjobs/public_suffix_list.dat", "surface/app/bun.lock"]) {
      expect(leftOut(p)).toBe(true);
      expect(checkAdded(at("Acme Corp", p), TERMS)).toEqual([]);
    }
    for (const p of ["surface/export/names.ts", "tests/surface/export/vocabulary.txt", "surface/export/vocabulary.txt.md", "x-bun.lock"]) expect(leftOut(p)).toBe(false);
  });

  test("git's own diff is read by each hunk's counts: removed lines never, a line that looks like a header is a line", () => {
    const r = repo();
    const base = r.commit({ "a.txt": "Acme Corp\nkeep\n", "old name.txt": "same\n".repeat(20) });
    r.commit({ "a.txt": "keep\n++ b/fake.txt\n@@ -1 +1 @@\nzorblax7\n", "sp ace.txt": "Zoë" });
    r.git("mv", "old name.txt", "for Acme Corp.txt");
    const head = r.commit({ "p.png": new Uint8Array([0x89, 0, 1, 2, 10, 0]), "u16.txt": new Uint8Array(Buffer.from("\uFEFFx\r\nAcme Corp\r\n", "utf16le")) });
    const got = addedBy(r.dir, [`${base}..${head}`]) as Exclude<ReturnType<typeof addedBy>, { error: string }>;
    expect(got.files.find((f) => f.path === "a.txt")!.lines).toEqual([{ n: 2, text: "++ b/fake.txt" }, { n: 3, text: "@@ -1 +1 @@" }, { n: 4, text: "zorblax7" }]);
    expect(got.unread).toEqual(["p.png"]);
    const found = checkAdded(got, TERMS);
    expect(found).toHaveLength(4);
    expect(found.join()).toContain("u16.txt line 2: private term, entry 2");
    expect(found).toContain(`the name of a file this adds: private term, entry 2 of ${HIS}`);
    expect(found.join()).toContain("a.txt line 4: private term, entry 4");
    expect(found.join()).toContain("sp ace.txt line 1: private term, entry 3");
    expect(found.join()).not.toContain("Acme");
  }, 60_000);

  test("a term added and taken out again is still caught; a merge answers only for what no parent has", () => {
    const r = repo(), base = r.commit({ "a.txt": "1\n", "b.txt": "1\n" });
    r.commit({ "a.txt": "Acme Corp\n" });
    const gone = r.commit({ "a.txt": "2\n" });
    const run = (...revs: string[]) => checkAdded(addedBy(r.dir, revs) as { files: []; names: [] }, TERMS);
    expect(run(`${base}..${gone}`)).toHaveLength(1);
    r.git("checkout", "--quiet", "-b", "side", base);
    const side = r.commit({ "b.txt": "Zoë\n" });
    r.git("merge", "--quiet", "--no-ff", "--no-commit", gone);
    const merge = r.commit({ "a.txt": "zorblax7\n" });
    expect(run(merge, "--not", side, gone)).toEqual([`commit ${merge.slice(0, 10)}, a.txt line 1: private term, entry 4 of ${HIS}`]);
  }, 90_000);

  test("a diff it can't follow, or git failing, is an error and never clean", () => {
    for (const log of ["commit 1\ndiff --git a/a b/a\n+++ b/a\n@@ -0,0 +1,2 @@\n+one", "+++ c/a\n", "@@ -1 +1 @@\n-a\n+b", "commit 1\n+++ b/a\n@@ -1 +1 @@\n*a\n+b", "@@ odd"])
      expect(readLog(log)).toHaveProperty("error");
    expect(addedBy(repo().dir, ["nowhere"])).toHaveProperty("error");
  }, 60_000);
});

describe("through the hook", () => {
  test("a real push: stopped with file and entry number passes when clean, says what it didn't read, refuses a missing list", () => {
    const r = repo(), root = temp(), origin = join(root, "o.git");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", origin], root);
    r.git("remote", "add", "origin", origin);
    const list = (name: string, text: string) => { writeFileSync(join(root, name), text); return join(root, name); };
    const PUBLIC_TEXT_TERMS = list("terms.txt", TERMS);
    const push = (env: Record<string, string>) => {
      const p = Bun.spawnSync(["git", "-c", `core.hooksPath=${TOOLS}`, "push", "--quiet", "origin", "HEAD:refs/heads/x"], { cwd: r.dir, stdout: "pipe", stderr: "pipe", env: cleanEnv({ PUBLIC_TEXT_TERMS, ...env }) });
      return { code: p.exitCode, err: p.stderr.toString() };
    };
    r.commit({ "a.txt": "plain\n", "p.png": new Uint8Array([0, 1]) });
    const alone = push({});
    expect(alone.code).toBe(0);
    expect(alone.err).toContain("not text, so not read (look yourself): p.png");
    r.commit({ "b.txt": "Acme Corp\nto zorblax7\n" });
    const bad = push({});
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain("push refused: the lines this push adds didn't pass the privacy check");
    expect(bad.err).toContain(`b.txt line 1: private term, entry 2 of ${HIS}`);
    expect(bad.err).toContain(`b.txt line 2: private term, entry 4 of ${HIS}`);
    expect(bad.err).not.toMatch(/acme|zorblax/i);
    r.git("reset", "--quiet", "--hard", "HEAD~1");
    r.commit({ "b.txt": "Example Corp\n" });
    for (const v of ["", " ", join(root, "none.txt")]) expect(push({ PUBLIC_TEXT_TERMS: v }).code).not.toBe(0);
    const fine = push({});
    expect(fine.code).toBe(0);
    expect(fine.err).not.toContain("WARNING");
  }, 180_000);
});
