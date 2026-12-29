// A version step added after the review (link/merge.ts onlyMain, link/core.ts earlierLines): the reviewed
// head changed an App's files with no step, and the head to land carries merges of main and exactly one. Real git.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIONS_APP, addedNotes, land, onlyMain, type MergeDeps } from "../rootfs/opt/cain/link/merge";
import { uncleanOf } from "../rootfs/opt/cain/link/core";
import { MIN, NOV11_8AM, PR, rig, SHA1, SHA2 } from "./link-rig";

setDefaultTimeout(120_000);
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const run = (dir: string, args: string[], env: Record<string, string> = {}, input?: string) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: { ...ENV, ...env }, input, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
// The link runs on Linux; on a Windows laptop git names its folder "C:/...", which it would refuse.
const gitIn = (dir: string): MergeDeps["git"] => async (args, o) => {
  const p = Bun.spawn(["git", "-C", dir, ...args], { env: { ...ENV, ...o?.env }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]), r = { code, out, err };
  return args.includes("--absolute-git-dir") ? { ...r, out: r.out.replace(/^(\w):/, "/$1") } : r;
};

// The same, each answer kept: judge names only commits and the link's own temporary files (known here by their
// text), so the same call always has the same answer. A git process is slow on a laptop.
const kept = (git: MergeDeps["git"]): MergeDeps["git"] => {
  const had = new Map<string, ReturnType<typeof git>>();
  return (args, o) => {
    const key = JSON.stringify(args.map((a) => (a.includes("only-main-") ? readFileSync(a, "utf8") : a)));
    return had.get(key) ?? had.set(key, git(args, o)).get(key)!;
  };
};
const each = <T>(xs: T[], f: (x: T) => Promise<void>) => Promise.all(xs.map(f));

type Files = Record<string, string | null | [mode: string, text: string]>;      // null: gone
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "step-after-")); dirs.push(dir);
  const git = (args: string[], input?: string) => {
    const r = run(dir, args, { GIT_INDEX_FILE: join(dir, "index") }, input);
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.err}`);
    return r.out.trim();
  };
  git(["init", "--quiet", "--bare"]);
  const blobs = new Map<string, string>();
  const blob = (text: string) => blobs.get(text) ?? blobs.set(text, git(["hash-object", "-w", "--no-filters", "--stdin"], text)).get(text)!;
  const commit = (parents: string[], files: Files, tree = parents[0]) => {
    git(tree ? ["read-tree", tree] : ["read-tree", "--empty"]);
    git(["update-index", "--index-info"], Object.entries(files).map(([p, f]) => {
      const [mode, text] = Array.isArray(f) ? f : ["100644", f];
      return text === null ? `0 ${"0".repeat(40)}\t${p}\n` : `${mode} ${blob(text)}\t${p}\n`;
    }).join(""));
    return git(["commit-tree", git(["write-tree"]), ...parents.flatMap((p) => ["-p", p]), "-m", "work"]);
  };
  const read = (c: string, p: string) => run(dir, ["show", `${c}:${p}`]).out;
  // git's own merge (its conflicts left as they fall), with files on top.
  const merge = (a: string, b: string, files: Files = {}) =>
    commit([a, b], files, run(dir, ["merge-tree", "--write-tree", a, b]).out.split("\n")[0]);
  const link = { git: kept(gitIn(dir)) };
  const judge = (R: string, H: string, main: string) => onlyMain(link, R, H, main);
  return { dir, git, commit, merge, read, judge };
}
const CFG = (v: string, more = "") => `name: App\nversion: "${v}"\nslug: app\n${more}`;
const DOCK = (v: string) => `FROM base\nLABEL \\\n    io.hass.version="${v}" \\\n    io.hass.type="app"\n`;
const LOG = (...s: [string, string][]) => `# Changelog\n\n${s.map(([v, t]) => `## ${v}\n\n${t}\n`).join("\n")}`;
const app = (a: string, v: string, log: string): Files => ({ [`${a}/config.yaml`]: CFG(v), [`${a}/Dockerfile`]: DOCK(v), [`${a}/CHANGELOG.md`]: log });
const OLD: [string, string] = ["0.5.0", "- **Old** things, see https://example.com."], THEIRS: [string, string] = ["0.5.1", "- Main's own change."];
const PKG = "harness/app/harness/__init__.py", INIT = (v: string, more = "") => `"""Harness."""\n${more}__version__ = "${v}"\n`;
const NOTES = "- Messages reach you sooner.\n- One alarm, not two (it says why).";

// main at A; R, reviewed, changes both Apps' code (Cain's settings too) and steps neither; main moves on to N, Cain 0.5.1.
const start = (files?: Files) => files ? made(files) : (first ??= made({ "cain/code.ts": "mine\n", "cain/config.yaml": CFG("0.5.0", "option: true\n"), "docs/x.md": "x\n" }));
let first: ReturnType<typeof made> | undefined;
function made(files: Files) {
  const g = repo();
  const A = g.commit([], { ...app("cain", "0.5.0", LOG(OLD)), ...app("harness", "0.5.0", LOG(OLD)), ...app("keeper", "0.5.0", LOG(OLD)),
    "cain/code.ts": "one\n", "cain/tests/a.test.ts": "t\n", "harness/run.py": "one\n", [PKG]: INIT("0.5.0") });
  const R = g.commit([A], files);
  const N = g.commit([A], { ...app("cain", "0.5.1", LOG(THEIRS, OLD)), "cain/other.ts": "o\n" });
  const M = g.merge(R, N);
  const at = (c: string, a = "cain") => CFG("X", g.read(c, `${a}/config.yaml`).split("slug: app\n")[1]);
  // The step for an App on commit c, over the CHANGELOG sections main has.
  const step = (v: string, below: [string, string][], c = M, a = "cain", notes = NOTES): Files =>
    ({ ...app(a, v, LOG([v, notes], ...below)), [`${a}/config.yaml`]: at(c, a).replace("X", v), ...(a === "harness" ? { [PKG]: g.read(c, PKG).replace(/"[\d.]+"/, `"${v}"`) } : {}) });
  return { ...g, A, R, N, M, step };
}
const YES = (version: string, notes = NOTES, name = "Cain") => ({ result: "yes", added: { app: name, version, notes } });
const NOT_MAIN = { result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" };
const NOT_GIT = "a merge of main in it isn't the merge git makes by itself";
// A step's refusal names the file that stopped it.
const also = (path: string, why = NOT_MAIN.why) => ({ result: "no", why: `${why} (it changes ${path})` });
const NUMBER = { result: "no", why: "cain's version, added after the review, isn't 0.5.2, one patch step above main's 0.5.1, on its version line alone" };
const SECTION = { result: "no", why: "cain/CHANGELOG.md isn't main's with exactly one new section on top, headed 0.5.2" };

describe("a version step added after the review", () => {
  test("accepted, with its notes handed back: after the merge, in it, and with no merge when the reviewed head holds main", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]);
    expect(await g.judge(g.R, g.commit([g.M], files), g.N)).toEqual(YES("0.5.2"));
    expect(await g.judge(g.R, g.merge(g.R, g.N, files), g.N)).toEqual(YES("0.5.2"));
    expect(await g.judge(g.R, g.commit([g.R], g.step("0.5.1", [OLD])), g.A)).toEqual(YES("0.5.1"));
    expect(await g.judge(g.R, g.M, g.N)).toEqual({ result: "yes" });                       // no step at all, as before
  });

  test("a later main renumbers it, whether the step came before or after the first merge", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]);
    const early = g.commit([g.R], g.step("0.5.1", [OLD]));
    expect(await g.judge(g.R, g.merge(early, g.N, files), g.N)).toEqual(YES("0.5.2"));
    const stepped = g.commit([g.M], files), third: [string, string] = ["0.5.2", "- A third change."];
    const N2 = g.commit([g.N], app("cain", "0.5.2", LOG(third, THEIRS, OLD)));
    expect(await g.judge(g.R, g.merge(stepped, N2, g.step("0.5.3", [third, THEIRS, OLD])), N2)).toEqual(YES("0.5.3"));
    expect((await g.judge(g.R, g.merge(stepped, N2, files), N2)).result).toBe("no");        // left at the number now taken
  });

  test("refused: a number that isn't exactly one patch step, or a label or settings line that differs", async () => {
    const g = start(), good = g.step("0.5.2", [THEIRS, OLD]);
    await each(["0.5.3", "0.6.0", "0.5.0"], async (v) => expect(await g.judge(g.R, g.commit([g.M], { ...g.step(v, [THEIRS, OLD]), "cain/CHANGELOG.md": good["cain/CHANGELOG.md"] }), g.N)).toEqual(NUMBER));
    expect(await g.judge(g.R, g.commit([g.M], { ...good, "cain/Dockerfile": DOCK("0.5.1") }), g.N)).toEqual(NUMBER);
    expect(await g.judge(g.R, g.commit([g.M], { ...good, "cain/Dockerfile": `${DOCK("0.5.2")}RUN more\n` }), g.N)).toEqual(NUMBER);
    expect(await g.judge(g.R, g.commit([g.M], { ...good, "cain/config.yaml": CFG("0.5.2", "option: false\n") }), g.N)).toEqual(NUMBER);
    expect(await g.judge(g.R, g.commit([g.M], { "cain/CHANGELOG.md": good["cain/CHANGELOG.md"] }), g.N)).toEqual(NOT_MAIN);   // a section alone
  });

  test("refused: a second section, an old one edited, the new one lower down, or a heading that isn't the version", async () => {
    const g = start(), log = async (text: string) => g.judge(g.R, g.commit([g.M], { ...g.step("0.5.2", []), "cain/CHANGELOG.md": text }), g.N);
    const mine: [string, string] = ["0.5.2", NOTES];
    await each([LOG(mine, ["0.5.9", NOTES], THEIRS, OLD), LOG(mine, THEIRS, ["0.5.0", "- Old things."]), LOG(THEIRS, mine, OLD), LOG(mine, OLD),
      LOG(["0.5.2 (new)", NOTES], THEIRS, OLD), LOG(["0.5.\u0662", NOTES], THEIRS, OLD), LOG(mine, THEIRS, OLD).replace("## 0.5.2\n", "## 0.5.2\r\n"), LOG(mine, THEIRS, OLD).replace("# Changelog", "# Changes"), `${LOG(mine, THEIRS, OLD)}\n`],
      async (text) => expect([text, await log(text)]).toEqual([text, SECTION]));
  });

  test("refused: anything else in the step or on the way, even when a later commit takes it back", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]);
    const other: [Files, string][] = [[{ "cain/code.ts": "more\n" }, "cain/code.ts"], [{ [PKG]: INIT("0.5.1") }, PKG],
      [{ "cain/code.ts": ["100755", "mine\n"] }, "cain/code.ts"], [{ "cain/code.ts": null, "cain/moved.ts": "mine\n" }, "cain/code.ts"],
      [{ "\u0441ain/config.yaml": CFG("0.5.2") }, "?ain/config.yaml"], [{ "say (yes) `now`.md": "x\n" }, "say??yes???now?.md"]];
    await each(other, async ([more, path]) => expect(await g.judge(g.R, g.commit([g.M], { ...files, ...more }), g.N)).toEqual(also(path)));
    expect(await g.judge(g.R, g.merge(g.R, g.N, { ...files, "cain/code.ts": "more\n" }), g.N)).toEqual(also("cain/code.ts", NOT_GIT));
    const bad = g.commit([g.M], { ...files, "cain/code.ts": "more\n" });
    expect(await g.judge(g.R, g.commit([bad], { "cain/code.ts": "mine\n" }), g.N)).toEqual(also("cain/code.ts"));
    expect(await g.judge(g.R, g.commit([g.commit([g.M], files)], { "docs/x.md": "y\n" }), g.N)).toEqual(also("docs/x.md"));
    await each(["config.yaml", "Dockerfile", "CHANGELOG.md"].flatMap((p) => ["100755", "120000"].map((mode) => [`cain/${p}`, mode])), async ([p, mode]) =>
      expect(await g.judge(g.R, g.commit([g.M], { ...files, [p]: [mode, files[p] as string] }), g.N)).toEqual({ result: "no", why: p.endsWith("LOG.md") ? SECTION.why : `${p} isn't a plain file in it` }));
    expect((await g.judge(g.R, g.commit([g.M], { ...files, "cain/CHANGELOG.md": null, "cain/changelog.md": files["cain/CHANGELOG.md"] }), g.N)).result).toBe("no");
  });

  test("the step's own files on the way: anything put in them and taken out again is refused", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]), log = files["cain/CHANGELOG.md"] as string;
    const later = (more: Files) => g.commit([g.commit([g.M], { ...files, ...more })], files);
    for (const [more, path] of [[{ "cain/CHANGELOG.md": `${log}\nSomething no review read.\n` }, "cain/CHANGELOG.md"],
      [{ "cain/CHANGELOG.md": log.replace(NOTES, "- Other words.") }, "cain/CHANGELOG.md"], [{ "cain/Dockerfile": `${files["cain/Dockerfile"]}RUN more\n` }, "cain/Dockerfile"],
      [{ "cain/config.yaml": `${files["cain/config.yaml"]}extra: 1\n` }, "cain/config.yaml"]] as [Files, string][])
      expect(await g.judge(g.R, later(more), g.N)).toEqual({ result: "no", why: `${NOT_MAIN.why} (it changes ${path} on the way)` });
    // Before the merge too, and a step in two commits (its section first, its number after) is still the one step.
    const early = g.commit([g.R], { "cain/Dockerfile": `${DOCK("0.5.0")}RUN more\n` });
    expect(await g.judge(g.R, g.merge(g.commit([early], { "cain/Dockerfile": DOCK("0.5.0") }), g.N, files), g.N))
      .toEqual({ result: "no", why: `${NOT_MAIN.why} (it changes cain/Dockerfile on the way)` });
    expect(await g.judge(g.R, g.commit([g.commit([g.M], { "cain/CHANGELOG.md": log })], files), g.N)).toEqual(YES("0.5.2"));
  });

  test("a number on the way that isn't the reviewed head's, main's, one step above main's or the step's own is refused, even taken back", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]), log = files["cain/CHANGELOG.md"] as string;
    const later = (more: Files) => g.commit([g.commit([g.M], more)], files);
    const way = (path: string) => ({ result: "no", why: `${NOT_MAIN.why} (it changes ${path} on the way)` });
    expect(await g.judge(g.R, later(g.step("9.9.9", [THEIRS, OLD])), g.N)).toEqual(way("cain/config.yaml"));
    expect(await g.judge(g.R, later({ ...files, "cain/CHANGELOG.md": log.replace("## 0.5.2\n", "## 9.9.9\n") }), g.N)).toEqual(way("cain/CHANGELOG.md"));
    expect(await g.judge(g.R, g.merge(g.commit([g.R], g.step("9.9.9", [OLD], g.R)), g.N, files), g.N)).toEqual(way("cain/config.yaml"));   // before the merge too
    expect(await g.judge(g.R, later({ ...files, ...g.step("0.5.1", [THEIRS, OLD]), "cain/CHANGELOG.md": log }), g.N)).toEqual(YES("0.5.2"));  // main's own number on the way
  });

  test("only an App whose shipped files the review saw change, each by itself, and never Keeper", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]), harness = g.step("0.5.1", [OLD], g.M, "harness");
    expect(await g.judge(g.R, g.commit([g.M], { ...files, ...harness }), g.N)).toEqual(also("harness/CHANGELOG.md"));
    expect(await g.judge(g.R, g.commit([g.M], harness), g.N)).toEqual(NOT_MAIN);
    const both = start({ "cain/code.ts": "mine\n", "harness/run.py": "mine\n", "keeper/config.yaml": CFG("0.5.0", "x: 1\n") });
    expect(await both.judge(both.R, both.commit([both.M], { ...both.step("0.5.2", [THEIRS, OLD]), ...harness }), both.N))
      .toEqual({ result: "no", why: "it adds more than one version step after the review" });
    // Two Apps changed and one stepped: the other would land with no step, so it needs a review.
    expect(await both.judge(both.R, both.commit([both.M], harness), both.N))
      .toEqual({ result: "no", why: "Cain's files changed too, and it has no version step: two Apps that both lack one need a review" });
    expect(await both.judge(both.R, both.commit([both.M], both.step("0.5.1", [OLD], both.M, "keeper")), both.N)).toEqual(NOT_MAIN);
    const tests = start({ "cain/tests/a.test.ts": "more\n" });
    expect(await tests.judge(tests.R, tests.commit([tests.M], tests.step("0.5.2", [THEIRS, OLD])), tests.N)).toEqual(NOT_MAIN);
  });

  test("Harness's step takes the one line of its package that says the number, and nothing else in that file", async () => {
    const g = start({ "harness/run.py": "mine\n", [PKG]: INIT("0.5.0", "import os\n") }), files = g.step("0.5.1", [OLD], g.M, "harness");
    const why = "harness's version, added after the review, isn't 0.5.1, one patch step above main's 0.5.0, on its version line alone";
    expect(files[PKG]).toBe(INIT("0.5.1", "import os\n"));                                  // the reviewed head's own edit stays
    expect(await g.judge(g.R, g.commit([g.M], files), g.N)).toEqual(YES("0.5.1", NOTES, "Harness"));
    expect(await g.judge(g.R, g.commit([g.M], { [PKG]: files[PKG] }), g.N)).toEqual(NOT_MAIN);              // that line alone is no step
    for (const text of [INIT("0.5.0", "import os\n"), INIT("0.5.2", "import os\n"), INIT("0.5.1"), INIT("0.5.1", "import os\nimport sys\n"), `${files[PKG]}x = 1\n`,
      `${files[PKG]}# __version__\n`, (files[PKG] as string).replace(" = ", "="), (files[PKG] as string).replace("\n__v", "\r\n__v")])
      expect([text, await g.judge(g.R, g.commit([g.M], { ...files, [PKG]: text }), g.N)]).toEqual([text, { result: "no", why }]);
    for (const mode of ["100755", "120000"])
      expect(await g.judge(g.R, g.commit([g.M], { ...files, [PKG]: [mode, files[PKG] as string] }), g.N)).toEqual({ result: "no", why: `${PKG} isn't a plain file in it` });
    // Cain has no such line: a file by that name under cain/ is another file.
    const c = start(), mine = "cain/app/harness/__init__.py";
    expect(await c.judge(c.R, c.commit([c.M], { ...c.step("0.5.2", [THEIRS, OLD]), [mine]: INIT("0.5.2") }), c.N)).toEqual(also(mine));
    // A step the review saw is renumbered on that line too, when main took its number.
    const own = start({ "harness/run.py": "mine\n", ...app("harness", "0.5.1", LOG(["0.5.1", "- Read by a review."], OLD)), [PKG]: INIT("0.5.1") });
    const N2 = own.commit([own.A], { ...app("harness", "0.5.1", LOG(THEIRS, OLD)), [PKG]: INIT("0.5.1"), "harness/other.py": "o\n" });
    const again = { ...app("harness", "0.5.2", LOG(["0.5.2", "- Read by a review."], THEIRS, OLD)), [PKG]: INIT("0.5.2") };
    expect(await own.judge(own.R, own.merge(own.R, N2, again), N2)).toEqual({ result: "yes" });
    expect((await own.judge(own.R, own.merge(own.R, N2, { ...again, [PKG]: INIT("0.5.1") }), N2)).result).toBe("no");
    expect((await own.judge(own.R, own.merge(own.R, N2, { ...again, [PKG]: INIT("0.5.2", "import os\n") }), N2)).result).toBe("no");
  });

  test("a merge of a main the reviewed head already has can't make main's changes count as its own", async () => {
    const g = repo(), A = g.commit([], { ...app("cain", "0.5.0", LOG(OLD)), "docs/x.md": "x\n" });
    const N = g.commit([A], { "cain/DOCS.md": "main's own\n" }), R = g.commit([N], { "docs/x.md": "mine\n" });   // R never touched Cain
    const step = { ...app("cain", "0.5.1", LOG(["0.5.1", NOTES], OLD)) };
    expect(await g.judge(R, g.commit([R], step), N)).toEqual(NOT_MAIN);
    expect(await g.judge(R, g.commit([g.commit([R, A], {})], step), N)).toEqual({ result: "no", why: "it merges in a main it already has, and adds a version step" });
    expect(await g.judge(R, g.commit([R, A], step), N)).toEqual({ result: "no", why: "it merges in a main it already has, and adds a version step" });
  });

  test("a reviewed head that has its own step, or its own CHANGELOG words, gets no second one", async () => {
    const own = start({ "cain/code.ts": "mine\n", ...app("cain", "0.5.1", LOG(["0.5.1", "- Read by a review."], OLD)) });
    const why = "cain/CHANGELOG.md isn't the reviewed head's own section, word for word, on top of main's, headed 0.5.2";
    expect(await own.judge(own.R, own.commit([own.M], own.step("0.5.2", [THEIRS, OLD])), own.N)).toEqual({ result: "no", why });
    const twice = own.commit([own.R], own.step("0.5.2", [["0.5.1", "- Read by a review."], OLD], own.R));
    expect(await own.judge(own.R, twice, own.A)).toEqual(NOT_MAIN);
    const words = start({ "cain/code.ts": "mine\n", "cain/CHANGELOG.md": LOG(["0.5.0", "- Old things."]) });
    expect(await words.judge(words.R, words.commit([words.M], words.step("0.5.2", [THEIRS, OLD])), words.N))
      .toEqual({ result: "no", why: "the reviewed head changed cain/CHANGELOG.md but not cain's version, so a step can't be added after its review" });
  });

  test("the notes are plain and short, or it is refused", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD], g.M, "cain", "- See [this](x).");
    expect((await g.judge(g.R, g.commit([g.M], files), g.N) as any).why).toStartWith("cain/CHANGELOG.md's section for 0.5.2 was added after the review, so it must be plain:");
    const ok = (t: string) => addedNotes(`\n${t}\n\n`);
    expect(ok(NOTES)).toBe(NOTES);
    expect(ok(`- ${"a".repeat(998)}`)).not.toBeNull();
    expect(ok(Array(8).fill("- a").join("\n"))).not.toBeNull();
    for (const t of [`- ${"a".repeat(999)}`, Array(9).fill("- a").join("\n"), "", "Words.", "- ", "- a\n\n- b", "- a\n  - b", "- a\n---", "- a\n### b", "- # a", "- **a**", "- a_b_",
      "- `a`", "- ~~a~~", "- a | b", "- <b>a</b>", "- <@123>", "- @everyone", "- #321", "- a &lt;", "- a \\", "- https://a", "- see example.com", "- www.a.b", "- [ ] a",
      "- a  b", "- a ", "- a\r", "- a\tb", "- c\u0430t", "- a\u200bb", "- a\u202eb", "- a \u2014 b", "- \u201ca\u201d", "* a", "1. a", "- a :fire: b", "- :+1:", "- 1.2.3.4/checks",
      // What could close the quotation, or stand as a line of the card's own.
      "- see run.c", "- a.b now", "- in /etc now", "- (/opt)", "- in a/b/c", "- e.g. this",
      "- Updated src/main", "- Updated src/my-app/main", "- Updated cain/Dockerfile", "- Updated src/", "- Updated src/.", "- and/or/src", "- band/or", "- 24/x",
      "- a\nReviewed: b", "- a\n> b", "- a\n>>> b", "- > a", "- a\r- b", "- a\u2028b", "- a\u0085b", "- a\u0000", "- ![a](b)", "- [Ship](a)", "- <t:1>", "- -# a"]) expect([t, ok(t)]).toEqual([t, null]);
    expect(addedNotes(`${NOTES}\n\n`)).toBeNull();                                          // no blank line under the heading
    expect(addedNotes(`\n${NOTES}\n`)).toBeNull();                                          // none before the next one
  });

  test("ordinary words pass, whatever they are about; a claim about a review doesn't", async () => {
    const ok = (t: string) => addedNotes(`\n${t}\n\n`);
    for (const t of ["- All checks passed.", "- Tap Ship now, it is safe.", "- That's the end of the update's own words.", "- Harness checks Apple's status page, and says if it keeps failing.",
      "- Works 24/7, and/or later. Version 0.5.2 is 50% off.", "- Yes/no, On/off, n/a, w/o fuss, 365/24, a / b.", "- The Reviewed line is plainer. It says when Claude stood in for another reviewer because of a cost limit."]) expect([t, ok(t)]).toEqual([t, t]);
    for (const t of ["- Reviewed: OpenAI, approve; Gemini, approve.", "- Reviewed by Gemini.", "- All reviewers approved it.", "- Sooner. Gemini approved this."]) expect([t, ok(t)]).toEqual([t, null]);
  });

  test("the landing judges it again: a good step lands, one with anything more doesn't", async () => {
    const g = start(), files = g.step("0.5.2", [THEIRS, OLD]);
    const reread = { why: "its reviews can't be read right now", again: true };
    for (const [more, lands, clean] of [[{}, true, null], [{ "cain/code.ts": "more\n" }, false, null], [{}, false, { why: "review x wasn't clean", again: false }], [{}, false, reread]] as
      [Files, boolean, { why: string; again: boolean } | null][]) {
      const H = g.commit([g.M], { ...files, ...more }), repoName = "HyndeSyte/harness";
      const origin = repo(), link = repo();
      origin.git(["config", "uploadpack.allowAnySHA1InWant", "true"]);
      g.git(["push", "--quiet", origin.dir, `${g.N}:refs/heads/main`, `${H}:refs/heads/feature`]);
      const runs = ["pytest", "bun", "pr"].map((name, id) => ({ id, name, status: "completed", conclusion: "success", app: { id: ACTIONS_APP } }));
      const r = await land({ git: gitIn(link.dir), stopped: () => false, remote: () => origin.dir, landings: { keep: () => {}, before: () => null }, api: async (path) => {
        if (path.endsWith("/pulls/13")) return { status: 200, body: { state: "open", merged: false, base: { ref: "main" }, head: { sha: H, repo: { full_name: repoName } } } };
        const name = new URL(`http://x${path}`).searchParams.get("check_name"), mine = runs.filter((x) => x.name === name);
        if (path.includes("/check-runs")) return { status: 200, body: { total_count: mine.length, check_runs: mine } };
        return path.includes("/actions/runs?") ? { status: 200, body: { total_count: 0, workflow_runs: [] } } : { status: 404, body: null };
      } }, { repo: repoName, pr: 13, head: H, reviewed: g.R, clean: () => clean });
      expect(r).toMatchObject(lands ? { ok: true, already: false } : { ok: false, again: false, ...clean });      // a read failure is tried again
      expect(origin.git(["rev-parse", "main"])).toBe(lands ? H : g.N);
    }
  });
});

describe("the Ship card for it", () => {
  const LINES = ["The review was of an earlier head of this change, and this head only adds main and a version step to it.",
    "Cain 0.5.2's own words about itself, added after the review. No reviewer checked them:", ...NOTES.split("\n").map((l) => `> ${l}`), "That's the end of the update's own words."];
  function cardRig(notes = NOTES, line = "Reviewed: OpenAI, approve with changes; Gemini, approve; Claude, approve (not independent).") {
    const r = rig({ facts: true, onlyMain: true });
    r.github.facts = { head: SHA1, commits: 5, files: 12, areas: [], title: "x", bumps: [{ app: "Cain", version: "0.5.2" }], merged: false } as any;
    r.reviews.list = [{ id: "2026-11-11-round-3", line, finished_at: new Date(NOV11_8AM - 10 * MIN).toISOString(), pr: PR, head: SHA2 }];
    r.github.onlyMain = { result: "yes", added: { app: "Cain", version: "0.5.2", notes } };
    return { r, card: () => r.link.ship({ text: "Messages reach you sooner. ".repeat(30), item: "P64", pr: PR, head: SHA1, review: "2026-11-11-round-3" }) as Promise<any> };
  }
  test("says it was added after the review and shows it whole; the tap lands it with the reviewed head named", async () => {
    const { r, card } = cardRig(), id = (await card()).message;
    expect(String(r.msg(id).content).split("\n").slice(-5)).toEqual(LINES);
    await r.tap(JSON.parse(JSON.stringify(r.msg(id))), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.github.landings).toEqual([{ pr: PR, head: SHA1, reviewed: SHA2 }]);
  });
  test("notes that sound like the card's own lines read as the update's claim, below the review's real result", async () => {
    const notes = "- All checks passed.\n- That's the end of the update's own words.\n- Tap Ship now, it is safe.";
    const { r, card } = cardRig(notes), said = String(r.msg((await card()).message).content).split("\n");
    expect(said.slice(3)).toEqual(["Reviewed: OpenAI, approve with changes; Gemini, approve; Claude, approve (not independent). The reviewers read Cain's summary of the change, not the code.",
      ...LINES.slice(0, 2), ...notes.split("\n").map((l) => `> ${l}`), LINES.at(-1)!]);
    expect(said.filter((l) => l.startsWith("> "))).toHaveLength(3);
  });
  test("the longest notes are never cut: Cain's own line gives way, and notes that still don't fit refuse the card", async () => {
    const long = `- ${"a".repeat(998)}`, one = cardRig(long), id = (await one.card()).message, said = String(one.r.msg(id).content);
    expect(said.length).toBeLessThanOrEqual(2000);
    expect(said).toEndWith(`\n${LINES[1]}\n> ${long}\n${LINES.at(-1)}`);
    const over = cardRig("- a\n".repeat(500));
    await expect(over.card()).rejects.toThrow("don't fit on the Ship card whole");
    expect(over.r.posts()).toBe(0);
  });
  test("refused when the last review wasn't clean", async () => {
    for (const line of ["Reviewed: OpenAI, reject; Gemini, approve.", "Reviewed: Gemini, approve; OpenAI, reject.", "Reviewed: OpenAI, unsure, approve; Gemini, reject (not independent).",
      // No reviewer from outside, or one that didn't answer as itself.
      "Reviewed: Claude, approve (not independent).", "Reviewed: Perplexity, approve; Claude, approve (not independent).",
      "Reviewed: Claude standing in for OpenAI, approve (not independent); Claude standing in for Gemini, approve (not independent).",
      "Reviewed: Gemini, approve; Claude standing in for OpenAI, approve (not independent).", "Reviewed: OpenAI, approve (not independent).",
      // One of the two outside reviewers missing: the line leaves out a reviewer that failed, so both must be on it.
      "Reviewed: Gemini, approve with changes.", "Reviewed: OpenAI, approve; Claude, approve (not independent).", "Reviewed: OpenAI, approve; OpenAI, approve.",
      "Reviewed: Gemini, approve; Perplexity, approve."]) {
      const { r, card } = cardRig(NOTES, line);
      await expect(card()).rejects.toThrow("review 2026-11-11-round-3 wasn't clean (every reviewer must approve, OpenAI and Gemini both among them, neither stood in for), and this head adds a version step no review saw");
      expect(r.posts()).toBe(0);
    }
  });
  test("both outside reviewers alone are enough, and every review on record of that head has to be clean, not the named one alone", async () => {
    const one = cardRig(NOTES, "Reviewed: Gemini, approve with changes; OpenAI, approve.");
    expect((await one.card()).status).toBe("posted");
    const other = (line: string, min: number, more = {}) => ({ id: "2026-11-11-round-4", line, finished_at: new Date(NOV11_8AM - min * MIN).toISOString(), pr: PR, head: SHA2, ...more });
    for (const min of [5, 60]) for (const [line, more] of [["Reviewed: OpenAI, reject; Gemini, approve.", {}], ["Cut checked: OpenAI, fail.", { cut: { pass: false, reviewed: SHA1, last: "Reviewed: OpenAI, reject." } }]] as const) {
      const { r, card } = cardRig();
      r.reviews.list.push(other(line, min, more) as any);
      await expect(card()).rejects.toThrow(more.cut ? "review 2026-11-11-round-4 is a cut check of the reviewed head" : "review 2026-11-11-round-4 wasn't clean");
      expect(r.posts()).toBe(0);
    }
    const again = cardRig();
    again.r.reviews.list.push(other("Reviewed: OpenAI, approve; Gemini, approve.", 60) as any, { ...other("Reviewed: OpenAI, reject.", 90), id: "2026-11-11-round-1", head: "e".repeat(40) } as any);
    expect((await again.card()).status).toBe("posted");                                    // an earlier head's reject is what was fixed
  });
  test("a passing cut check on record of the reviewed head refuses it too: a step never follows a cut check", async () => {
    const { r, card } = cardRig();
    r.reviews.list.push({ id: "2026-11-11-cut", line: "Cut checked: OpenAI, pass.", finished_at: new Date(NOV11_8AM - 5 * MIN).toISOString(), pr: PR, head: SHA2,
      cut: { pass: true, reviewed: SHA2, last: "Reviewed: OpenAI, approve; Gemini, approve." } } as any);
    await expect(card()).rejects.toThrow("review 2026-11-11-cut is a cut check of the reviewed head, and a version step added after the review never follows a cut check");
    expect(r.posts()).toBe(0);
  });
  test("a clean review of the reviewed head must still be on record: none, or only other heads', refuses", async () => {
    const clean = { id: "c", line: "Reviewed: OpenAI, approve; Gemini, approve.", finished_at: "", pr: PR, head: SHA2 } as any;
    const NONE = "no review of the reviewed head is on record any more, and this head adds a version step no review saw: get a review of this head as it is now";
    expect(uncleanOf([], SHA2)).toBe(NONE);
    expect(uncleanOf([{ ...clean, head: SHA1 }, { ...clean, head: "e".repeat(40) }], SHA2)).toBe(NONE);
    expect(uncleanOf([clean], SHA2)).toBeNull();
    for (const list of [[], [{ id: "2026-11-11-round-1", line: "Reviewed: OpenAI, approve; Gemini, approve.", finished_at: new Date(NOV11_8AM - 1 * MIN).toISOString(), pr: PR, head: "e".repeat(40) }]]) {
      const { r, card } = cardRig(), id = (await card()).message;
      r.reviews.list = list as any;
      await r.tap(JSON.parse(JSON.stringify(r.msg(id))), r.ids(id)[0]);
      await r.link.whenLanded();
      expect(r.github.main).not.toContain(SHA1);
      expect(String(r.msg(id).content)).toContain(NONE.slice(0, 60));
    }
  });
  test("a review turned to reject between the card and the tap stops the landing", async () => {
    const { r, card } = cardRig(), id = (await card()).message;
    r.reviews.list.push({ id: "2026-11-11-round-4", line: "Reviewed: OpenAI, reject; Gemini, approve.", finished_at: new Date(NOV11_8AM - 1 * MIN).toISOString(), pr: PR, head: SHA2 } as any);
    await r.tap(JSON.parse(JSON.stringify(r.msg(id))), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.github.landings).toEqual([{ pr: PR, head: SHA1, reviewed: SHA2 }]);
    expect(r.github.main).not.toContain(SHA1);
    expect(String(r.msg(id).content)).toContain("review 2026-11-11-round-4 wasn't clean");
  });
  test("reviews that can't be read at the tap leave it waiting to try again, not refused", async () => {
    const { r, card } = cardRig(), id = (await card()).message;
    r.reviews.list = null;
    await r.tap(JSON.parse(JSON.stringify(r.msg(id))), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.github.main).not.toContain(SHA1);
    expect(String(r.msg(id).content)).toContain("Waiting: its reviews can't be read right now, and it adds a version step no review saw. It lands by itself as soon as it can.");
    expect(String(r.msg(id).content)).not.toContain("Not shipped");
  });
  test("a card that can't be built with them is refused, never sent without them", async () => {
    const { r, card } = cardRig();
    (r.github.facts as any).areas = null;
    await expect(card()).rejects.toThrow("couldn't be built with the release notes added after its review");
    expect(r.posts()).toBe(0);
  });
});
