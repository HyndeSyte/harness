// Change notes and the stamp (link/release.ts), and a stamped candidate as onlyMain judges it (link/merge.ts), on real git.
import "./own-git.ts";
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ACTIONS_APP, drillRelease, land, onlyMain, type MergeDeps } from "../rootfs/opt/cain/link/merge";
import { DRILL_PROBE, noteRule, stamp, StampRefusal, stampMessage, stampTrailers, type Tree } from "../rootfs/opt/cain/link/release";

const VECTORS = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "tests", "fixtures", "stamp-vectors.json"), "utf8"));
const treeOf = (files: Record<string, string | null>): Tree => ({
  entries: new Map(Object.keys(files).filter((p) => files[p] !== null).map((p) => [p, `100644 blob ${p}`])), read: async (p) => files[p]! });

describe("the stamp", () => {
  for (const v of VECTORS.vectors) test(`golden vector: ${v.name}`, async () => {
    const got = stamp(treeOf({ ...VECTORS.base, ...v.files }));
    if (v.refused) expect(await got.catch((e) => e)).toBeInstanceOf(StampRefusal);
    else expect(Object.fromEntries(await got)).toEqual(v.stamp);
  });
  test("a key written twice, or a note or config that isn't a plain file, is refused", async () => {
    const note = { ...VECTORS.base, "changes/cain/fix.md": "bump: patch\n- x\n" };
    const twice = treeOf({ ...note, "cain/config.yaml": '"\\x76ersion": "0.31.4"\nversion: "0.31.4"\n' });
    expect(await stamp(twice).catch((e) => e)).toBeInstanceOf(StampRefusal);
    for (const p of ["changes/cain/fix.md", "cain/config.yaml", "cain/CHANGELOG.md"]) {
      const t = treeOf(note);
      t.entries.set(p, "120000 blob x");
      expect(await stamp(t).catch((e) => e)).toBeInstanceOf(StampRefusal);
    }
  });
  test("a version that changes on a line that doesn't say so is a version change; an executable Dockerfile is only read", async () => {
    const cfg = (v: string) => `name: cain\ndescription: "its version"\n"\\x76ersion": "${v}"\n`;
    const main = treeOf({ ...VECTORS.base, "cain/config.yaml": cfg("0.31.4") }), note = "bump: patch\n- x\n";
    const after = (v: string) => { const t = treeOf({ ...VECTORS.base, "cain/config.yaml": cfg(v), "changes/cain/fix.md": note }); t.entries.set("cain/config.yaml", `100644 blob ${v}`); return t; };
    expect((await noteRule(main, after("0.32.0"), main).catch((e) => e)).message).toBe("cain/config.yaml's version changed: it is stamped from the change note");
    expect(await noteRule(main, after("0.31.4"), main)).toBeUndefined();
    const t = treeOf({ ...VECTORS.base, "cain/Dockerfile": "FROM x\n", "changes/cain/fix.md": note });
    t.entries.set("cain/Dockerfile", "100755 blob x");
    expect((await stamp(t)).has("cain/config.yaml")).toBe(true);
    t.entries.set("cain/Dockerfile", "120000 blob x");   // a link to a file whose label the stamp would never read
    expect((await stamp(t).catch((e) => e)).message).toBe("cain/Dockerfile isn't a plain file");
  });
  test("only exactly its message reads back", () => {
    const r = "a".repeat(40), m = "b".repeat(40), said = stampMessage(r, m);
    expect(said).toBe(`Stamp versions from change notes\n\nReviewed-head: ${r}\nMain: ${m}\n`);
    expect(stampTrailers(said)).toEqual({ reviewed: r, main: m });
    for (const x of [`${said}\n`, said.slice(0, -1), ` ${said}`, `${said}Main: ${r}\n`, said.replace(m, m.slice(1))]) expect(stampTrailers(x)).toBeNull();
  });
});

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const run = (dir: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: { ...ENV, ...env }, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const NOTE = "bump: patch\n- A typo is fixed.\n";
const CAIN = { "cain/run.sh": "echo hello\n", "changes/cain/fix.md": NOTE };
type Files = Record<string, string | null>;

// main at A with two Apps, a branch from it with the reviewed head R (files), and main moved on to N (moved).
function repo(files: Files, moved?: Files) {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  const git = (...args: string[]) => { const r = run(dir, args); if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err}${r.out}`); return r.out.trim(); };
  const put = (fs: Files) => { for (const [f, s] of Object.entries(fs)) { const p = join(dir, f); if (s === null) rmSync(p); else { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); } } };
  const commit = (fs: Files, message = "work\n") => { put(fs); git("add", "-A"); git("commit", "--quiet", "--allow-empty", "--cleanup=verbatim", "-m", message); return git("rev-parse", "HEAD"); };
  git("init", "--quiet", "-b", "main");
  const A = commit({ ...VECTORS.base, [DRILL_PROBE]: "probe\n", "repository.yaml": "name: x\n" });
  git("checkout", "--quiet", "-b", "feature");
  const R = commit(files);
  git("checkout", "--quiet", "main");
  const N = moved ? commit(moved) : A;
  git("checkout", "--quiet", "feature");
  const d = { git: (async (args, o) => run(dir, args, o?.env)) as MergeDeps["git"] };
  const at = (c: string): Tree => ({ entries: new Map(git("ls-tree", "-r", c).split("\n").map((l) => [l.split("\t")[1], l.split("\t")[0]])), read: async (p) => run(dir, ["show", `${c}:${p}`]).out });
  // The stamp on HEAD, as the lane will make it, with files laid over it (a tampered one).
  const stampHere = async (reviewed = R, main = N, over: Files = {}) => commit({ ...Object.fromEntries(await stamp(at("HEAD"))), ...over }, stampMessage(reviewed, main));
  const judge = (c: string, reviewed = R, stamped = true) => onlyMain(d, reviewed, c, "main", undefined, stamped);
  return { dir, git, put, commit, stampHere, judge, d, A, R, N };
}
const NOTES = "it carries change notes, which only the lane stamps and lands";
const no = (why: string) => ({ result: "no", why }) as const;
const MOVED = { "harness/config.yaml": 'name: harness\nversion: "0.28.10"\nslug: harness\n', "harness/CHANGELOG.md": "# Changelog\n\n## 0.28.10\n\n- Main's.\n\n## 0.28.9\n\n- Older.\n" };

describe("a stamped candidate, as onlyMain judges it", () => {
  test("current with main: the stamp right on the reviewed head, and only when a caller asks for one", async () => {
    const g = repo(CAIN);
    const C = await g.stampHere();
    expect(await g.judge(C)).toEqual({ result: "yes" });
    expect(g.git("show", `${C}:cain/config.yaml`)).toContain('version: "0.31.5"');
    // Its message alone changes nothing.
    expect((await g.judge(C, g.R, false)).result).toBe("no");
    expect(await g.judge(C, g.A)).toEqual(no("its stamp names another reviewed head"));
    expect(await g.judge(g.R)).toEqual(no("it has no stamp on top of the reviewed head"));
    // Main moved on after the stamp.
    g.git("checkout", "--quiet", "main"); g.commit(MOVED);
    expect(await g.judge(C)).toEqual(no("it was stamped for another main"));
  });

  test("behind main: one merge of the reviewed head and main, then the stamp from main's versions", async () => {
    const g = repo({ ...CAIN, "harness/run.py": "pass\n", "changes/harness/fix.md": "bump: minor\n- Both Apps.\n" }, MOVED);
    g.git("merge", "--quiet", "--no-edit", "main");
    expect(await g.judge(g.git("rev-parse", "HEAD"), g.R, false)).toEqual(no(NOTES));      // unstamped: no good for a card either
    const C = await g.stampHere();
    expect(await g.judge(C)).toEqual({ result: "yes" });
    expect([g.git("show", `${C}:cain/config.yaml`), g.git("show", `${C}:harness/config.yaml`)].map((t) => /version: "(.*)"/.exec(t)![1])).toEqual(["0.31.5", "0.29.0"]);
    // Landed since: judged against the main the link recorded, and nothing else.
    g.git("update-ref", "refs/heads/main", C);
    expect(await onlyMain(g.d, g.R, C, "main", { keep: () => {}, before: () => g.N }, true)).toEqual({ result: "yes" });
    expect((await g.judge(C)).result).toBe("no");
  });

  test("behind main, any other commit graph refuses", async () => {
    const g = repo(CAIN, MOVED);
    expect(await g.judge(await g.stampHere())).toEqual(no("its stamp isn't on top of one merge of the reviewed head and main"));
    // The merge made from main's side; a commit between; a stamp that is itself a merge.
    g.git("checkout", "--quiet", "-B", "x", g.N); g.git("merge", "--quiet", "--no-edit", g.R);
    expect(await g.judge(await g.stampHere())).toEqual(no("its stamp isn't on top of one merge of the reviewed head and main"));
    g.git("checkout", "--quiet", "-B", "x", g.R); g.git("merge", "--quiet", "--no-edit", g.N);
    const P = g.git("rev-parse", "HEAD");
    g.commit({});
    expect(await g.judge(await g.stampHere())).toEqual(no("its stamp isn't on top of one merge of the reviewed head and main"));
    g.git("reset", "--quiet", "--hard", P);
    const tree = g.git("rev-parse", `${await g.stampHere()}^{tree}`);
    expect(await g.judge(g.git("commit-tree", tree, "-p", P, "-p", g.N, "-m", stampMessage(g.R, g.N).trim()))).toEqual(no("its stamp commit doesn't have exactly one parent"));
    g.git("reset", "--quiet", "--hard", P); g.put({ "cain/run.sh": "echo evil\n" }); g.git("commit", "--quiet", "-a", "--amend", "--no-edit");
    expect(await g.judge(await g.stampHere())).toEqual(no("its merge of main isn't the merge git makes by itself"));
  });

  test("behind main, a merge that names main as a parent where git doesn't read one refuses", async () => {
    const g = repo(CAIN, MOVED);
    run(g.dir, ["merge", "--quiet", "--no-edit", "main"]);
    const tree = g.git("rev-parse", "HEAD^{tree}"), who = "t <t@example.com> 1700000000 +0000";
    writeFileSync(join(g.dir, ".git/forged"), `tree ${tree}\nparent ${g.R}\nauthor ${who}\ncommitter ${who}\nparent ${g.N}\n\nmerge\n`);
    const P = g.git("hash-object", "-t", "commit", "-w", join(g.dir, ".git/forged"));
    expect(run(g.dir, ["merge-base", "--is-ancestor", g.N, P]).code).toBe(1);   // git keeps it, and main isn't in it
    g.git("reset", "--quiet", "--hard", P);
    expect(await g.judge(await g.stampHere())).toEqual(no("a commit in it names a parent where git doesn't read one"));
  });

  test("a real conflict with main refuses", async () => {
    const g = repo(CAIN, { "cain/run.sh": "echo main\n" });
    run(g.dir, ["merge", "--quiet", "--no-edit", "main"]);
    g.commit({ "cain/run.sh": "echo hello\n" });
    expect(await g.judge(await g.stampHere())).toEqual(no("merging main into the reviewed head has conflicts"));
  });

  test("a forged stamp: the message over other work, or a reviewed head that is itself a stamp, refuses", async () => {
    const g = repo(CAIN);
    const forged = g.commit({ "cain/run.sh": "echo evil\n" }, stampMessage(g.R, g.N));
    expect(await g.judge(forged)).toEqual(no("its stamp commit changes something a stamp doesn't"));
    expect((await g.judge(forged, g.R, false)).result).toBe("no");
    expect(await g.judge(await g.stampHere(forged), forged)).toEqual(no("the reviewed head is itself a stamp commit"));
    g.git("reset", "--quiet", "--hard", g.R);
    expect(await g.judge(g.commit(Object.fromEntries(await stamp(treeOf({ ...VECTORS.base, ...CAIN }))), "Stamp versions\n"))).toEqual(no("its newest commit isn't a stamp commit"));
  });

  test("a tampered stamp refuses: another version, text or file, a note kept, a mode", async () => {
    const g = repo(CAIN);
    const NOT = (p: string) => no(`${p} isn't what the stamp of its change notes gives`);
    for (const [over, why] of [
      [{ "cain/config.yaml": 'name: cain\nversion: "0.32.0"\nslug: cain\n' }, NOT("cain/config.yaml")],
      [{ "cain/CHANGELOG.md": "## 0.31.5\n" }, NOT("cain/CHANGELOG.md")],
      [{ "changes/cain/fix.md": NOTE }, NOT("changes/cain/fix.md")],
      [{ "new.txt": "x\n" }, no("its stamp commit changes something a stamp doesn't")],
    ] as const) {
      g.git("reset", "--quiet", "--hard", g.R);
      expect(await g.judge(await g.stampHere(g.R, g.N, over))).toEqual(why);
    }
    g.git("reset", "--quiet", "--hard", g.R);
    await g.stampHere();
    g.git("update-index", "--chmod=+x", "cain/config.yaml"); g.git("commit", "--quiet", "--amend", "--no-edit", "--cleanup=verbatim");
    expect(await g.judge(g.git("rev-parse", "HEAD"))).toEqual(NOT("cain/config.yaml"));
  });

  test("the unstamped change must follow the note rule by itself, however good its stamp", async () => {
    const own = 'name: cain\nversion: "0.31.5"\nslug: cain\n';
    for (const [files, why] of [
      [{ ...CAIN, "harness/run.py": "pass\n" }, "harness changed with no change note"],
      [{ ...CAIN, "changes/cain/two.md": NOTE }, "cain has 2 new change notes, not one"],
      [{ ...CAIN, "cain/config.yaml": own }, "cain/config.yaml's version changed: it is stamped from the change note"],
      [{ ...CAIN, "cain/CHANGELOG.md": "## 0.31.4\n" }, "cain/CHANGELOG.md changed: its section is stamped from the change note"],
      [{ "repository.yaml": "name: y\n" }, "repository.yaml changed with no change note"],
    ] as const) {
      const g = repo(files as Files);
      expect(await g.judge(await g.stampHere())).toEqual(no(why));
    }
    // Behind main too: a step main has taken as well would be hidden by the merge.
    const g = repo({ ...CAIN, "cain/config.yaml": own }, { "cain/config.yaml": own });
    g.git("merge", "--quiet", "--no-edit", "main");
    expect(await g.judge(await g.stampHere())).toEqual(no("cain/config.yaml's version changed: it is stamped from the change note"));
  });

  test("notes that conflict refuse: a name main has, with other text or the same", async () => {
    const other = repo(CAIN, { "changes/cain/fix.md": "bump: major\n- Main's.\n" });
    run(other.dir, ["merge", "--quiet", "--no-edit", "main"]);
    other.commit({ "changes/cain/fix.md": NOTE });
    expect(await other.judge(await other.stampHere())).toEqual(no("merging main into the reviewed head has conflicts"));
    const same = repo(CAIN, { "changes/cain/fix.md": NOTE });
    same.git("merge", "--quiet", "--no-edit", "main");
    expect(await same.judge(await same.stampHere())).toEqual(no("changes/cain/fix.md is on main: a change only adds its own note, under a name main doesn't have"));
  });

  test("a change with no notes: an empty stamp stands, and git failing is an error, never a yes", async () => {
    const g = repo({ "README.md": "words\n" });
    const C = await g.stampHere();
    expect(await g.judge(C)).toEqual({ result: "yes" });
    for (const word of ["cat-file", "ls-tree", "merge-base"]) for (const code of [0, 128]) {
      const d = { git: (async (args, o) => (args.includes(word) && !args.includes("-e") && !args.includes("--is-ancestor") ? { code, out: "", err: "" } : run(g.dir, args, o?.env))) as MergeDeps["git"] };
      expect((await onlyMain(d, g.R, C, "main", undefined, true)).result).toBe("error");
    }
  });
});

describe("today's landing", () => {
  const landing = (g: ReturnType<typeof repo>, head: string, reviewed?: string, git = g.d.git) => {
    const full_name = "o/r", api: MergeDeps["api"] = async (path) => {
      if (path.endsWith("/pulls/1")) return { status: 200, body: { state: "open", base: { ref: "main" }, head: { sha: head, repo: { full_name } } } };
      const name = new URL(`http://x${path}`).searchParams.get("check_name");
      if (path.includes("/check-runs")) return { status: 200, body: name === "pcjobs-windows" ? { total_count: 0, check_runs: [] }
        : { total_count: 1, check_runs: [{ id: 1, name, status: "completed", conclusion: "success", app: { id: ACTIONS_APP } }] } };
      return path.includes("/actions/runs") ? { status: 200, body: { total_count: 0, workflow_runs: [] } } : { status: 404, body: null };
    };
    g.git("config", "uploadpack.allowAnySHA1InWant", "true");
    return land({ git, api, stopped: () => false, remote: () => g.dir, landings: { keep: () => {}, before: () => null } }, { repo: full_name, pr: 1, head, reviewed });
  };
  test("it lands neither unstamped notes nor a stamp commit; a change without them lands as ever", async () => {
    const g = repo(CAIN);
    expect(await landing(g, g.R)).toEqual({ ok: false, again: false, why: NOTES });
    const C = await g.stampHere();
    for (const reviewed of [undefined, g.R, C]) expect(await landing(g, C, reviewed)).toEqual({ ok: false, again: false, why: "it is a stamped candidate, which only the lane lands" });
    expect(g.git("rev-parse", "main")).toBe(g.A);
    const plain = repo({ "cain/run.sh": "echo hello\n" });
    const broken: MergeDeps["git"] = async (args, o) => (args.includes("ls-tree") ? { code: 128, out: "", err: "fatal: broken" } : plain.d.git(args, o));
    expect(await landing(plain, plain.R, undefined, broken)).toMatchObject({ ok: false, again: true });
    expect(plain.git("rev-parse", "main")).toBe(plain.A);
    expect(await landing(plain, plain.R)).toEqual({ ok: true, already: false });
    expect(plain.git("rev-parse", "main")).toBe(plain.R);
  });
});

describe("the drill rule", () => {
  test("a drill release is one patch note for Cain, and nothing else", async () => {
    const drill = async (files: Files, moved?: Files) => { const g = repo(files, moved); return drillRelease(g.d, g.R, g.N); };
    const note = { "changes/cain/drill.md": "bump: patch\n- A drill release, with nothing new.\n" };
    expect(await drill(note)).toEqual({ result: "yes" });
    expect(await drill(note, MOVED)).toEqual({ result: "yes" });               // behind main: only its own change counts
    expect(await drill({ ...note, [DRILL_PROBE]: "other\n" })).toEqual(no("it changes the probe, so it isn't a drill release"));
    for (const files of [{}, CAIN, { ...note, "changes/cain/two.md": NOTE }, { "changes/harness/drill.md": NOTE }, { "changes/README.md": "x\n" }])
      expect(await drill(files)).toEqual(no("a drill release is one change note for Cain and nothing else"));
    expect(await drill({ "changes/cain/drill.md": "bump: minor\n- x\n" })).toEqual(no("a drill release is a patch"));
    expect((await drill({ "changes/cain/drill.md": "nothing\n" })).result).toBe("no");
  });
});
