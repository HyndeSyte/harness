// A head that only adds main to its reviewed head (Cain 0.19.6; link/merge.ts onlyMain, the
// landing, and the Ship card in link/core.ts). Outside reviews are capped at three rounds a
// change, and the link lands only a fast-forward of main: so a finished pull request left
// behind main by another's landing needs a merge of main, and that new head needs a review no
// round is left for. A review of an earlier head R of the same pull request now stands for a
// head H that differs from R by merges of main and the version step and CHANGELOG order they need,
// and nothing else. Real git, in a temp dir.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REVIEW_EARLIER, REVIEW_READ } from "../rootfs/opt/cain/link/core";
import { ACTIONS_APP, land, landingLog, mergeFileResult, NO_LANDING, onlyMain, onlyMainAt, PINNED, PINNED_ENV, WALK_MAX, type MergeDeps } from "../rootfs/opt/cain/link/merge";
import { NOV11_8AM, MIN, PR, rig, SHA1, SHA2 } from "./link-rig";

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const run = (dir: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: { ...ENV, ...env }, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const ok = (dir: string, args: string[]) => {
  const r = run(dir, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err}`);
  return r.out.trim();
};
const gitIn = (dir: string): MergeDeps["git"] => async (args, o) => run(dir, args, o?.env);

// A repository: main at A, the branch's reviewed head R (a file of its own and a change to
// shared.txt's first line), then main moves on to M2 (a file of its own, no clash).
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "only-main-"));
  ok(dir, ["init", "--quiet", "-b", "main"]);
  const put = (f: string, s: string) => writeFileSync(join(dir, f), s);
  const commit = (msg: string) => { ok(dir, ["add", "-A"]); ok(dir, ["commit", "--quiet", "-m", msg]); return ok(dir, ["rev-parse", "HEAD"]); };
  put("shared.txt", "one\ntwo\nthree\n"); put("a.txt", "a\n");
  const A = commit("A");
  ok(dir, ["checkout", "--quiet", "-b", "feature"]);
  put("shared.txt", "ONE\ntwo\nthree\n"); put("feature.txt", "f\n");
  const R = commit("R");
  ok(dir, ["checkout", "--quiet", "main"]);
  put("other.txt", "o\n");
  const M2 = commit("M2");
  const merge = (what: string) => { ok(dir, ["checkout", "--quiet", "feature"]); ok(dir, ["merge", "--quiet", "--no-edit", what]); return ok(dir, ["rev-parse", "HEAD"]); };
  return { dir, put, commit, merge, A, R, M2, d: { git: gitIn(dir) } };
}

describe("onlyMain: a head that differs from its reviewed head only by merges of main", () => {
  test("a clean merge of main is accepted, and so are two in a row", async () => {
    const g = repo();
    const H = g.merge("main");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("third.txt", "3\n"); g.commit("M3");
    const H2 = g.merge("main");
    expect(await onlyMain(g.d, g.R, H2, "main")).toEqual({ result: "yes" });
    expect(await onlyMain(g.d, g.R, g.R, "main")).toEqual({ result: "yes" });     // the reviewed head itself
  });

  test("a merge with a conflict resolved by hand is refused", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("shared.txt", "uno\ntwo\nthree\n"); g.commit("M3 clashes");
    ok(g.dir, ["checkout", "--quiet", "feature"]);
    expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).not.toBe(0);
    g.put("shared.txt", "ONE uno\ntwo\nthree\n");
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "a merge of main in it had conflicts, resolved by hand" });
  });

  test("an extra commit after the merge is refused, and so is one before it", async () => {
    const g = repo();
    g.merge("main");
    g.put("feature.txt", "f2\n");
    const H = g.commit("more");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
    const h = repo();
    ok(h.dir, ["checkout", "--quiet", "feature"]); h.put("feature.txt", "f2\n"); h.commit("before");
    const H2 = h.merge("main");
    expect(await onlyMain(h.d, h.R, H2, "main")).toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
  });

  test("a merge of a branch that isn't main is refused", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "side", g.A]); g.put("side.txt", "s\n"); g.commit("side");
    const H = g.merge("side");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
  });

  test("a merge whose tree differs from the clean merge is refused", async () => {
    const g = repo();
    g.merge("main");
    g.put("feature.txt", "slipped in\n");
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--amend", "--no-edit"]);   // still a merge of R and M2
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(ok(g.dir, ["rev-parse", `${H}^1`, `${H}^2`]).split("\n")).toEqual([g.R, g.M2]);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "a merge of main in it isn't the merge git makes by itself" });
  });

  test("a reviewed head that isn't in this head's history, or isn't a sha, is refused", async () => {
    const g = repo();
    const H = g.merge("main");
    expect((await onlyMain(g.d, g.M2, H, "main")).result).not.toBe("yes");                // main's own commit isn't the reviewed head
    expect(await onlyMain(g.d, "f".repeat(40), H, "main")).toEqual({ result: "error", why: "the link doesn't have the reviewed head's commit" });
    expect((await onlyMain(g.d, "main", H, "main")).result).not.toBe("yes");
    // The merge made from main's side, R its second parent, holds the same and stands too (Cain 0.35.43).
    ok(g.dir, ["checkout", "--quiet", "-b", "flipped", g.M2]); ok(g.dir, ["merge", "--quiet", "--no-edit", g.R]);
    expect(await onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "yes" });
  });
});

// The link's landing record, in memory (Cain 0.20.2): the main each head landed on.
function memLandings(seed: Record<string, string> = {}) {
  const kept = new Map(Object.entries(seed));
  return { kept, keep: (head: string, before: string) => { kept.set(head, before); }, before: (head: string) => kept.get(head) ?? null };
}

// The landing, against a real repository standing in for GitHub (its API faked).
function landRig(g: ReturnType<typeof repo>, head: string, runs?: any[]) {
  const origin = mkdtempSync(join(tmpdir(), "only-main-origin-"));
  ok(origin, ["init", "--quiet", "--bare"]);
  ok(origin, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  ok(g.dir, ["push", "--quiet", origin, "main:main", `${head}:refs/heads/feature`]);
  const link = mkdtempSync(join(tmpdir(), "only-main-link-"));
  ok(link, ["init", "--quiet", "--bare"]);
  const REPO = "HyndeSyte/harness";
  const checks = runs ?? ["pytest", "bun", "pr"].map((name, i) => ({ id: 100 + i, name, status: "completed", conclusion: "success", app: { id: ACTIONS_APP } }));
  const d: MergeDeps = {
    api: async (path) => {
      if (path === `/repos/${REPO}/pulls/13`) return { status: 200, body: { state: "open", merged: false, base: { ref: "main" }, head: { sha: head, repo: { full_name: REPO } } } };
      if (path.startsWith(`/repos/${REPO}/commits/${head}/check-runs`)) {
        const name = new URL(`http://x${path}`).searchParams.get("check_name");
        const mine = name ? checks.filter((r) => r.name === name) : checks;
        return { status: 200, body: { total_count: mine.length, check_runs: mine } };
      }
      if (path.startsWith(`/repos/${REPO}/actions/runs?head_sha=${head}`)) return { status: 200, body: { total_count: 0, workflow_runs: [] } };
      return { status: 404, body: null };
    },
    git: gitIn(link), stopped: () => false, remote: () => origin, landings: memLandings(),
  };
  return { d, origin, main: () => ok(origin, ["rev-parse", "main"]), L: { repo: REPO, pr: 13, head } };
}

describe("the landing of a head whose review was of an earlier one", () => {
  test("a clean merge of main lands, as a fast-forward, on the earlier head's review", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: true, already: false });
    expect(l.main()).toBe(H);
  });

  test("anything more than main is refused before the push, and main stays", async () => {
    const g = repo();
    g.merge("main"); g.put("feature.txt", "f2\n");
    const H = g.commit("more");
    const l = landRig(g, H);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: false, again: false,
      why: "its review was of an earlier head, and that review can't stand for this one (it has a commit since the reviewed head that isn't a merge of main or its version step): it needs a review of its own" });
    expect(l.main()).toBe(g.M2);
  });

  test("checks are still required on the new head itself", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H, [{ id: 1, name: "pytest", status: "completed", conclusion: "failure", app: { id: ACTIONS_APP } },
      { id: 2, name: "bun", status: "completed", conclusion: "success", app: { id: ACTIONS_APP } },
      { id: 3, name: "pr", status: "completed", conclusion: "success", app: { id: ACTIONS_APP } }]);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: false, again: false, why: "CI's pytest check didn't pass on it (failure)" });
    expect(l.main()).toBe(g.M2);
  });

  test("main must still be an ancestor of the new head", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H);
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("late.txt", "l\n");
    ok(g.dir, ["push", "--quiet", l.origin, `${g.commit("late")}:refs/heads/main`]);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: false, again: false,
      why: "main moved on since its branch was made: the branch needs main merged in, then a new Ship card" });
  });

  test("the card's own reading fetches the head and main, then judges it", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H);
    expect(await onlyMainAt(l.d, l.L.repo, g.R, H)).toEqual({ result: "yes" });
    const h = repo();
    h.merge("main"); h.put("feature.txt", "f2\n");
    const H2 = h.commit("more");
    const m = landRig(h, H2);
    expect((await onlyMainAt(m.d, m.L.repo, h.R, H2))?.result).not.toBe("yes");
  });
});

// The Ship card (link/core.ts, GitHub and the git reading faked in link-rig.ts).
const FACTS = { head: SHA1, commits: 5, files: 12, areas: ["Cain's link"], title: "x", bumps: [{ app: "Cain", version: "0.19.6" }], merged: false };
const EARLIER = { id: "2026-11-11-round-3", line: "Reviewed: OpenAI, approve; Gemini, approve.",
  finished_at: new Date(NOV11_8AM - 10 * MIN).toISOString(), pr: PR, head: SHA2 };
function cardRig() {
  const r = rig({ facts: true, onlyMain: true });
  r.github.facts = structuredClone(FACTS) as any;
  r.reviews.list = [EARLIER];
  return r;
}
const card = (r: ReturnType<typeof rig>, review = EARLIER.id) => r.link.ship({ text: "Ship cards keep moving.", item: "P64", pr: PR, head: SHA1, review });

describe("a Ship card on a review of an earlier head", () => {
  test("a head that only adds main: the review's line, and one plain line saying so; his tap lands it with the reviewed head named", async () => {
    const r = cardRig();
    const id = ((await card(r)) as any).message as string;
    const lines = String(r.msg(id).content).split("\n");
    expect(lines.slice(-2)).toEqual([`${EARLIER.line} ${REVIEW_READ}`, REVIEW_EARLIER]);
    expect(lines[0]).toBe("Ship Cain 0.19.6?");
    expect(r.github.asked).toContain(`only main ${SHA2} ${SHA1}`);
    await r.tap(JSON.parse(JSON.stringify(r.msg(id))), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.github.landings).toEqual([{ pr: PR, head: SHA1, reviewed: SHA2 }]);
  });

  test("a review of this very head needs no git reading and carries no such line", async () => {
    const r = cardRig();
    r.reviews.list = [{ ...EARLIER, head: SHA1 }];
    const id = ((await card(r)) as any).message as string;
    expect(String(r.msg(id).content)).not.toContain(REVIEW_EARLIER);
    expect(r.github.asked.some((a) => a.startsWith("only main"))).toBe(false);
  });

  test("refused: more than main, git can't tell, a review naming no pull request, and checks still required on the head", async () => {
    const r = cardRig();
    r.github.onlyMain = { result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" };
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} was of an earlier head, and this head doesn't only add main to it (it has a commit since the reviewed head that isn't a merge of main or its version step): get a review of this head as it is now`);
    r.github.onlyMain = null;
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} was of an earlier head, and whether this head only adds main to it can't be read right now: try again in a minute`);
    r.github.onlyMain = { result: "error", why: "git couldn't redo a merge of main in it" };
    await expect(card(r)).rejects.toThrow("can't be read right now");
    r.github.onlyMain = { result: "yes" };
    r.reviews.list = [{ ...EARLIER, pr: null }];
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} was of another head or pull request: get a review of this head as it is now`);
    r.reviews.list = [EARLIER];
    r.github.runs = [{ id: 1, name: "pytest", status: "completed", conclusion: "failure", app: { id: ACTIONS_APP } },
      { id: 2, name: "bun", status: "completed", conclusion: "success", app: { id: ACTIONS_APP } },
      { id: 3, name: "pr", status: "completed", conclusion: "success", app: { id: ACTIONS_APP } }];
    await expect(card(r)).rejects.toThrow("its pytest check didn't pass (failure)");
    expect(r.posts()).toBe(0);
  });

  test("without the git reading (no deploy key), a review of another head is refused as before", async () => {
    const r = rig({ facts: true });
    r.github.facts = structuredClone(FACTS) as any;
    r.reviews.list = [EARLIER];
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} was of another head or pull request`);
  });
});

// Release bookkeeping (0.19.6, its second fix): two changes to the same App, the second landing
// after the first. main at A has Cain 0.19.5; the branch's reviewed head R steps it to 0.19.6
// with a CHANGELOG section of its own; then main takes another change to Cain, also 0.19.6. To
// catch up, R merges main (its CHANGELOG clashes), keeps its own section on top headed 0.19.7,
// and steps the version to 0.19.7: one step above main's, as R stepped.
const CFG = (v: string, extra = "") => `name: Cain\nslug: cain\nversion: "${v}"\n${extra}arch:\n  - aarch64\n`;
const DOCK = (v: string) => `FROM base\nLABEL \\\n    io.hass.name="Cain" \\\n    io.hass.version="${v}" \\\n    io.hass.type="addon"\n`;
const OLD = "## 0.19.5\n\n- Old things.\n";
const LOG = (...sections: string[]) => `# Changelog\n\n${sections.join("\n")}`;
const MINE = "- Several changes can ship one after another.\n- The card says so.\n";
const THEIRS = "- Main's own change.\n";
function appRepo(rStep = "0.19.6", o: { mainCfg?: string; mainDock?: string; rLog?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "only-main-app-"));
  ok(dir, ["init", "--quiet", "-b", "main"]);
  ok(dir, ["config", "core.autocrlf", "false"]);
  const put = (f: string, s: string) => { spawnSync("mkdir", ["-p", join(dir, f, "..")]); writeFileSync(join(dir, f), s); };
  const commit = (msg: string) => { ok(dir, ["add", "-A"]); ok(dir, ["commit", "--quiet", "-m", msg]); return ok(dir, ["rev-parse", "HEAD"]); };
  const cain = (v: string, log: string) => { put("cain/config.yaml", CFG(v)); put("cain/Dockerfile", DOCK(v)); put("cain/CHANGELOG.md", log); };
  cain("0.19.5", LOG(OLD)); put("cain/code.ts", "one\n"); put("harness/config.yaml", CFG("0.24.5")); put("harness/CHANGELOG.md", LOG("## 0.24.5\n\n- h\n"));
  const A = commit("A");
  ok(dir, ["checkout", "--quiet", "-b", "feature"]);
  cain(rStep, o.rLog ?? LOG(`## ${rStep}\n\n${MINE}`, OLD)); put("cain/code.ts", "ONE\n");
  const R = commit("R");
  ok(dir, ["checkout", "--quiet", "main"]);
  cain("0.19.6", LOG(`## 0.19.6\n\n${THEIRS}`, OLD)); put("cain/other.ts", "o\n");
  if (o.mainCfg !== undefined) put("cain/config.yaml", o.mainCfg);
  if (o.mainDock !== undefined) put("cain/Dockerfile", o.mainDock);
  const M2 = commit("M2");
  ok(dir, ["checkout", "--quiet", "feature"]);
  // git merge main, which stops on the CHANGELOG (and on the version lines, when they clash).
  const merge = () => run(dir, ["merge", "--quiet", "--no-edit", "main"]);
  const caughtUp = (v = "0.19.7", mine = MINE) => LOG(`## ${v}\n\n${mine}`, `## 0.19.6\n\n${THEIRS}`, OLD);
  return { dir, put, commit, cain, merge, caughtUp, A, R, M2, d: { git: gitIn(dir) } };
}

describe("onlyMain: a second change to the same App, caught up with its version step", () => {
  test("merged with the CHANGELOG clash resolved by the rule and the version stepped in the merge: accepted", async () => {
    const g = appRepo();
    expect(g.merge().code).not.toBe(0);                     // the CHANGELOG clashes
    g.cain("0.19.7", g.caughtUp());
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(ok(g.dir, ["rev-list", "--parents", "-n", "1", H]).split(" ")).toHaveLength(3);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });
  });

  test("the version step as its own commit after the merge: accepted; and a later main taken in the same way", async () => {
    const g = appRepo();
    g.merge();
    g.put("cain/CHANGELOG.md", g.caughtUp("0.19.6"));       // the clash resolved, the heading not yet renamed
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    g.cain("0.19.7", g.caughtUp());
    const H = g.commit("Cain 0.19.7: step the version above main's");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });
    // main takes a third Cain change, 0.19.7: the branch catches up again, now 0.19.8.
    ok(g.dir, ["checkout", "--quiet", "main"]);
    g.cain("0.19.7", LOG("## 0.19.7\n\n- A third change.\n", `## 0.19.6\n\n${THEIRS}`, OLD)); g.commit("M3");
    ok(g.dir, ["checkout", "--quiet", "feature"]);
    g.merge();
    g.cain("0.19.8", LOG(`## 0.19.8\n\n${MINE}`, "## 0.19.7\n\n- A third change.\n", `## 0.19.6\n\n${THEIRS}`, OLD));
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    expect(await onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "yes" });
  });

  test("a minor step stays a minor step above main's: 0.20.0 over main's 0.19.6", async () => {
    const g = appRepo("0.20.0");
    g.merge();
    g.cain("0.20.0", g.caughtUp("0.20.0"));
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    expect(await onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "yes" });
  });

  const caughtUpWith = async (edit: (g: ReturnType<typeof appRepo>) => void) => {
    const g = appRepo();
    g.merge();
    g.cain("0.19.7", g.caughtUp());
    edit(g);
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    return onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main");
  };
  const LOG_WHY = "cain/CHANGELOG.md isn't the reviewed head's own section, word for word, on top of main's, headed 0.19.7";
  const STEP_WHY = "cain's version isn't 0.19.7, one step above main's 0.19.6 as the reviewed head stepped, on its version line alone";

  test("refused: extra text in its CHANGELOG section, a section left below main's, or main's text changed", async () => {
    expect(await caughtUpWith((g) => g.put("cain/CHANGELOG.md", g.caughtUp("0.19.7", MINE + "- One more thing.\n"))))
      .toEqual({ result: "no", why: LOG_WHY });
    expect(await caughtUpWith((g) => g.put("cain/CHANGELOG.md", LOG(`## 0.19.6\n\n${THEIRS}`, `## 0.19.7\n\n${MINE}`, OLD))))
      .toEqual({ result: "no", why: LOG_WHY });
    expect(await caughtUpWith((g) => g.put("cain/CHANGELOG.md", LOG(`## 0.19.7\n\n${MINE}`, "## 0.19.6\n\n- Main's change, reworded.\n", OLD))))
      .toEqual({ result: "no", why: LOG_WHY });
  });

  test("refused: a version that isn't one step above main's, or left at main's", async () => {
    expect(await caughtUpWith((g) => g.cain("0.19.8", g.caughtUp("0.19.8")))).toEqual({ result: "no", why: STEP_WHY });
    expect(await caughtUpWith((g) => g.cain("0.20.0", g.caughtUp("0.20.0")))).toEqual({ result: "no", why: STEP_WHY });
    expect(await caughtUpWith((g) => g.put("cain/Dockerfile", DOCK("0.19.6")))).toEqual({ result: "no", why: STEP_WHY });
    // the clean merge alone, its versions both 0.19.6: no step at all
    const g = appRepo();
    g.merge();
    g.put("cain/CHANGELOG.md", g.caughtUp("0.19.6"));
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    expect((await onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main")).result).not.toBe("yes");
  });

  test("refused: any other changed line, in those files or anywhere else", async () => {
    expect(await caughtUpWith((g) => g.put("cain/config.yaml", CFG("0.19.7", "init: false\n")))).toEqual({ result: "no", why: STEP_WHY });
    expect(await caughtUpWith((g) => g.put("cain/code.ts", "ONE, and more\n")))
      .toEqual({ result: "no", why: "a merge of main in it isn't the merge git makes by itself" });
    expect(await caughtUpWith((g) => g.put("harness/CHANGELOG.md", LOG("## 0.24.5\n\n- h, edited\n"))))
      .toEqual({ result: "no", why: "a merge of main in it isn't the merge git makes by itself" });
    // a one-parent commit after the merge that touches more than the bookkeeping files
    const g = appRepo();
    g.merge(); g.cain("0.19.7", g.caughtUp());
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    g.put("cain/code.ts", "ONE!\n"); g.put("cain/config.yaml", CFG("0.19.7"));
    expect(await onlyMain(g.d, g.R, g.commit("more"), "main"))
      .toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
  });

  test("an App only the reviewed head stepped needs no bookkeeping: its clean merge is accepted, and a step on it is refused", async () => {
    const g = repo();
    // repo() has no Apps; one stepped only on the branch takes in main with no conflict and no step.
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("x.txt", "x\n"); g.commit("M3");
    const H = g.merge("main");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });
    const h = appRepo();
    ok(h.dir, ["checkout", "--quiet", "main"]); ok(h.dir, ["reset", "--quiet", "--hard", h.A]);
    h.put("harness/other.ts", "o\n"); h.commit("M2 elsewhere");
    ok(h.dir, ["checkout", "--quiet", "feature"]);
    expect(h.merge().code).toBe(0);
    const clean = ok(h.dir, ["rev-parse", "HEAD"]);
    expect(await onlyMain(h.d, h.R, clean, "main")).toEqual({ result: "yes" });
    h.cain("0.19.7", LOG(`## 0.19.7\n\n${MINE}`, OLD));
    expect((await onlyMain(h.d, h.R, h.commit("step anyway"), "main")).result).not.toBe("yes");
  });
});

// ---- Round 1 of its outside review: each point made true in code ------------------------------
const HAD = "a merge of main in it had conflicts, resolved by hand";
const NOT_GIT = "a merge of main in it isn't the merge git makes by itself";
// main changes the branch's files in a way that clashes; the branch merges main, the merge stops,
// and the clash is resolved by hand (keeping the branch's side), then committed.
function resolvedByHand(g: ReturnType<typeof repo>, onMain: () => void, resolve: () => void) {
  ok(g.dir, ["checkout", "--quiet", "main"]); onMain(); g.commit("M3 clashes");
  ok(g.dir, ["checkout", "--quiet", "feature"]);
  expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).not.toBe(0);
  resolve();
  ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
  return ok(g.dir, ["rev-parse", "HEAD"]);
}

describe("round 1, point 1: every kind of conflict outside the exempt paths refuses", () => {
  test("modify/delete, rename/delete, a type and mode clash, and a binary file", async () => {
    let g = repo();
    let H = resolvedByHand(g, () => ok(g.dir, ["rm", "--quiet", "shared.txt"]), () => g.put("shared.txt", "ONE\ntwo\nthree\n"));
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: HAD });
    // rename/delete: the branch renames a.txt, main deletes it.
    g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "r2", g.A]); ok(g.dir, ["mv", "a.txt", "b.txt"]);
    const R2 = g.commit("R2 renames");
    ok(g.dir, ["checkout", "--quiet", "main"]); ok(g.dir, ["rm", "--quiet", "a.txt"]); g.commit("M3 deletes");
    ok(g.dir, ["checkout", "--quiet", "r2"]);
    expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).not.toBe(0);
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    expect(await onlyMain(g.d, R2, ok(g.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "no", why: HAD });
    // a type and mode clash: the branch makes a.txt executable, main makes it a symlink.
    g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "r3", g.A]); chmodSync(join(g.dir, "a.txt"), 0o755);
    const R3 = g.commit("R3 chmod");
    ok(g.dir, ["checkout", "--quiet", "main"]); rmSync(join(g.dir, "a.txt")); symlinkSync("shared.txt", join(g.dir, "a.txt")); g.commit("M3 link");
    ok(g.dir, ["checkout", "--quiet", "r3"]);
    expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).not.toBe(0);
    rmSync(join(g.dir, "a.txt"), { force: true }); rmSync(join(g.dir, "a.txt~HEAD"), { force: true }); rmSync(join(g.dir, "a.txt~main"), { force: true });
    g.put("a.txt", "a\n"); chmodSync(join(g.dir, "a.txt"), 0o755);
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    expect(await onlyMain(g.d, R3, ok(g.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "no", why: HAD });
    // a binary file changed on both sides.
    g = repo();
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("bin.dat", "\0\x01\x02base\0"); const A2 = g.commit("A2 binary");
    ok(g.dir, ["checkout", "--quiet", "-b", "r4", A2]); g.put("bin.dat", "\0\x01\x02mine\0"); const R4 = g.commit("R4");
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("bin.dat", "\0\x01\x02theirs\0"); g.commit("M3 binary");
    ok(g.dir, ["checkout", "--quiet", "r4"]);
    expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).not.toBe(0);
    g.put("bin.dat", "\0\x01\x02mine\0");
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    expect(await onlyMain(g.d, R4, ok(g.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "no", why: HAD });
  });

  test("git's own conflicted output committed as it is: refused, outside the exempt paths and in them", async () => {
    const g = repo();
    const H = resolvedByHand(g, () => g.put("shared.txt", "uno\ntwo\nthree\n"), () => {});   // the markers left in
    expect(ok(g.dir, ["show", `${H}:shared.txt`])).toContain("<<<<<<<");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: HAD });
    const a = appRepo();
    expect(a.merge().code).not.toBe(0);
    a.put("cain/config.yaml", CFG("0.19.7")); a.put("cain/Dockerfile", DOCK("0.19.7"));   // the CHANGELOG keeps git's markers
    ok(a.dir, ["add", "-A"]); ok(a.dir, ["commit", "--quiet", "--no-edit"]);
    expect(await onlyMain(a.d, a.R, ok(a.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "no",
      why: "cain/CHANGELOG.md isn't the reviewed head's own section, word for word, on top of main's, headed 0.19.7" });
  });

  test("git merge-file: 0 clean, more than 0 a conflict, less (255) or a timeout an error; only clean counts", async () => {
    expect([0, 1, 3, 127, 124, 128, 255].map(mergeFileResult)).toEqual(["clean", "conflict", "conflict", "conflict", "error", "error", "error"]);
    const judged = async (code: number) => {
      const g = appRepo();
      g.merge(); g.cain("0.19.7", g.caughtUp());
      ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
      const real = gitIn(g.dir);
      const d = { git: (async (args, o) => (args.includes("merge-file") ? { code, out: "", err: "" } : real(args, o))) as MergeDeps["git"] };
      return onlyMain(d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main");
    };
    expect(await judged(2)).toEqual({ result: "no", why: "cain/config.yaml can't take in main by its version line alone" });
    expect((await judged(255)).result).toBe("error");
    expect((await judged(124)).result).toBe("error");
  });
});

describe("round 1, point 2: no attribute or config steering", () => {
  test("the branch adding \"* merge=union\" to .gitattributes doesn't change the outcome", async () => {
    // A clash on shared.txt that git merge, honouring the branch's union driver, resolves by itself.
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "u", g.A]);
    g.put(".gitattributes", "* merge=union\n"); g.put("shared.txt", "ONE\ntwo\nthree\n");
    const R = g.commit("R with a union driver");
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("shared.txt", "uno\ntwo\nthree\n"); g.commit("M3 clashes");
    ok(g.dir, ["checkout", "--quiet", "u"]);
    expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).toBe(0);   // the union driver took both lines
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(await onlyMain(g.d, R, H, "main")).toEqual({ result: "no", why: HAD });
    // and with the driver, a merge that is clean anyway still stands
    const h = repo();
    ok(h.dir, ["checkout", "--quiet", "-b", "u", h.A]); h.put(".gitattributes", "* merge=union\n"); h.put("mine.txt", "m\n");
    const R2 = h.commit("R with a union driver");
    ok(h.dir, ["merge", "--quiet", "--no-edit", "main"]);
    expect(await onlyMain(h.d, R2, ok(h.dir, ["rev-parse", "HEAD"]), "main")).toEqual({ result: "yes" });
  });

  test("every git call it makes is pinned, and an info/attributes of the copy's own refuses", async () => {
    const g = repo();
    const H = g.merge("main");
    const calls: { args: string[]; env?: Record<string, string> }[] = [];
    const real = gitIn(g.dir);
    const d = { git: (async (args, o) => { calls.push({ args, env: o?.env }); return real(args, o); }) as MergeDeps["git"] };
    expect(await onlyMain(d, g.R, H, "main")).toEqual({ result: "yes" });
    expect(calls.length).toBeGreaterThan(5);
    for (const c of calls) { expect(c.args.slice(0, PINNED.length)).toEqual(PINNED); expect(c.env).toEqual(PINNED_ENV); }
    expect(PINNED).toContain("merge.renormalize=false");
    expect(PINNED_ENV.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    mkdirSync(join(g.dir, ".git", "info"), { recursive: true });
    writeFileSync(join(g.dir, ".git", "info", "attributes"), "* merge=union\n");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "error", why: "the link's copy has an attributes file of its own (info/attributes)" });
  });
});

describe("round 1, point 3: the exempt paths are exact, and compared as whole tree entries", () => {
  const caught = (edit: (g: ReturnType<typeof appRepo>) => void) => {
    const g = appRepo();
    g.merge(); g.cain("0.19.7", g.caughtUp());
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    edit(g);
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "-m", "bookkeeping"]);
    return onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main");
  };
  test("a mode flip, a symlink or a gitlink at an exempt path refuses", async () => {
    expect(await caught((g) => chmodSync(join(g.dir, "cain/CHANGELOG.md"), 0o755)))
      .toEqual({ result: "no", why: "cain/CHANGELOG.md isn't a plain file in it" });
    expect(await caught((g) => { rmSync(join(g.dir, "cain/Dockerfile")); symlinkSync("../cain/code.ts", join(g.dir, "cain/Dockerfile")); }))
      .toEqual({ result: "no", why: "cain/Dockerfile isn't a plain file in it" });
    expect(await caught((g) => {
      ok(g.dir, ["rm", "--quiet", "--cached", "cain/config.yaml"]); rmSync(join(g.dir, "cain/config.yaml"));
      ok(g.dir, ["update-index", "--add", "--cacheinfo", `160000,${g.A},cain/config.yaml`]);
      ok(g.dir, ["commit", "--quiet", "-m", "gitlink"]);
    })).toEqual({ result: "no", why: "cain/config.yaml isn't a plain file in it" });
  });

  test("a rename out of an exempt path, or a path that differs only by case, refuses", async () => {
    expect(await caught((g) => ok(g.dir, ["mv", "cain/CHANGELOG.md", "cain/CHANGES.md"])))
      .toEqual({ result: "no", why: "cain/CHANGELOG.md isn't a plain file in it" });
    expect(await caught((g) => { g.put("cain/changelog.md", "x\n"); }))
      .toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
    expect(await caught((g) => { g.put("Cain/config.yaml", CFG("0.19.7")); }))
      .toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
  });

  test("a one-parent bookkeeping commit is held to the same rule, and must touch an exempt path", async () => {
    expect(await caught((g) => g.put("cain/CHANGELOG.md", g.caughtUp("0.19.7", MINE + "- slipped in\n"))))
      .toEqual({ result: "no", why: "cain/CHANGELOG.md isn't the reviewed head's own section, word for word, on top of main's, headed 0.19.7" });
    const g = appRepo();
    g.merge(); g.cain("0.19.7", g.caughtUp());
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    ok(g.dir, ["commit", "--quiet", "--allow-empty", "-m", "nothing"]);
    expect(await onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main"))
      .toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
  });
});

describe("round 1, point 4: fail closed everywhere", () => {
  test("a missing object, a shallow copy, and git failing or answering empty are errors, never a yes", async () => {
    const g = repo();
    const H = g.merge("main");
    expect(await onlyMain(g.d, g.R, "e".repeat(40), "main")).toEqual({ result: "error", why: "the link doesn't have this head's commit" });
    expect(await onlyMain(g.d, g.R, H, "nothing-here")).toEqual({ result: "error", why: "the link doesn't have main" });
    const shallow = mkdtempSync(join(tmpdir(), "only-main-shallow-"));
    ok(shallow, ["clone", "--quiet", "--depth", "2", "--no-single-branch", `file://${g.dir}`, "."]);
    expect(await onlyMain({ git: gitIn(shallow) }, g.R, H, "origin/main")).toEqual({ result: "error", why: "the link's copy of the repository is shallow" });
    const real = gitIn(g.dir);
    const failing = (word: string, answer: { code: number; out: string; err: string }) =>
      ({ git: (async (args, o) => (args.includes(word) ? answer : real(args, o))) as MergeDeps["git"] });
    for (const word of ["merge-tree", "ls-tree", "rev-list", "merge-base", "cat-file"]) {
      expect((await onlyMain(failing(word, { code: 128, out: "", err: "fatal: broken" }), g.R, H, "main")).result).toBe("error");
      expect((await onlyMain(failing(word, { code: 124, out: "", err: "timed out after 60s" }), g.R, H, "main")).result).toBe("error");
    }
    for (const word of ["merge-tree", "ls-tree", "rev-list", "--all"])
      expect((await onlyMain(failing(word, { code: 0, out: "", err: "" }), g.R, H, "main")).result).toBe("error");
  });

  test("the card's reading over SSH failing is an error", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H);
    const d = { ...l.d, remote: () => join(tmpdir(), "no-such-origin-here") };
    expect((await onlyMainAt(d, l.L.repo, g.R, H)).result).toBe("error");
  });

  test("main moving between the card and the landing: the landing reads it again, and refuses", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H);
    expect(await onlyMainAt(l.d, l.L.repo, g.R, H)).toEqual({ result: "yes" });   // the card's reading
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("late.txt", "l\n");
    const late = g.commit("late");
    ok(g.dir, ["push", "--quiet", l.origin, `${late}:refs/heads/main`]);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: false, again: false,
      why: "main moved on since its branch was made: the branch needs main merged in, then a new Ship card" });
    expect(l.main()).toBe(late);
  });

  test("main moving after the landing judged it: its push goes only from the main it judged", async () => {
    const g = repo();
    const H = g.merge("main");
    const l = landRig(g, H);
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("late.txt", "l\n");
    const late = g.commit("late");
    const pushes: string[][] = [];
    const real = l.d.git;
    l.d.git = async (args, o) => {
      if (args[0] === "push") { pushes.push(args); ok(g.dir, ["push", "--quiet", l.origin, `${late}:refs/heads/main`]); }
      return real(args, o);
    };
    const r = await land(l.d, { ...l.L, reviewed: g.R });
    expect(r.ok).toBe(false);
    expect(pushes[0]).toContain(`--force-with-lease=refs/heads/main:${g.M2}`);
    expect(l.main()).toBe(late);
  });
});

describe("round 1, point 5: one merge base", () => {
  test("a criss-cross (two merge bases) refuses", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("x1.txt", "x\n"); const X1 = g.commit("X1");
    ok(g.dir, ["checkout", "--quiet", "-b", "cc", g.A]); g.put("y1.txt", "y\n"); const Y1 = g.commit("Y1");
    ok(g.dir, ["checkout", "--quiet", "main"]); ok(g.dir, ["merge", "--quiet", "--no-edit", "--no-ff", Y1]);
    ok(g.dir, ["checkout", "--quiet", "cc"]); ok(g.dir, ["merge", "--quiet", "--no-edit", "--no-ff", X1]);
    const R = ok(g.dir, ["rev-parse", "HEAD"]);
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("m3.txt", "m\n"); g.commit("M3");
    expect(ok(g.dir, ["merge-base", "--all", R, "main"]).split("\n")).toHaveLength(2);
    ok(g.dir, ["checkout", "--quiet", "cc"]); ok(g.dir, ["merge", "--quiet", "--no-edit", "main"]);
    expect(await onlyMain(g.d, R, ok(g.dir, ["rev-parse", "HEAD"]), "main"))
      .toEqual({ result: "no", why: "a merge in it has more than one merge base (a criss-cross)" });
  });
});

describe("round 1, point 6: version lines and the CHANGELOG, strictly", () => {
  const caughtUp = async (o: Parameters<typeof appRepo>[1], v = "0.19.7") => {
    const g = appRepo("0.19.6", o);
    const clean = g.merge().code === 0;
    g.cain(v, g.caughtUp(v));
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", ...(clean ? ["-m", "step"] : ["--no-edit"])]);
    return onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main");
  };
  test("none, or several, version lines in config.yaml or the Dockerfile on main refuses", async () => {
    expect(await caughtUp({ mainCfg: CFG("0.19.6", "options:\n  version: \"1.0.0\"\n") }))
      .toEqual({ result: "no", why: "cain/config.yaml doesn't have exactly one version line" });
    expect(await caughtUp({ mainDock: "FROM base\nLABEL io.hass.name=\"Cain\"\n" }))
      .toEqual({ result: "no", why: "cain/Dockerfile doesn't have exactly one version line" });
    expect(await caughtUp({ mainDock: DOCK("0.19.6") + "LABEL io.hass.version=\"0.19.6\"\n" }))
      .toEqual({ result: "no", why: "cain/Dockerfile doesn't have exactly one version line" });
  });
  test("a version line whose rest changed refuses: only the version token may", async () => {
    expect(await caughtUp({ mainCfg: "name: Cain\nslug: cain\nversion: 0.19.6\narch:\n  - aarch64\n" }))
      .toEqual({ result: "no", why: "cain/config.yaml's version line changed beyond its version" });
  });
  test("the reviewed head's CHANGELOG must be one section inserted on top, nothing else", async () => {
    const WHY = { result: "no", why: "cain/CHANGELOG.md on the reviewed head isn't the main it came from with one section of its own on top" };
    expect(await caughtUp({ rLog: LOG(`## 0.19.6\n\n${MINE}`, "## 0.19.5\n\n- Old things, edited.\n") })).toEqual(WHY);
    expect(await caughtUp({ rLog: LOG(`## 0.19.6 (today)\n\n${MINE}`, OLD) })).toEqual(WHY);
    expect(await caughtUp({ rLog: LOG(`## 0.19.6\n\n${MINE}`, "## 0.19.6b\n\n- two\n", OLD) })).toEqual(WHY);
    expect(await caughtUp({ rLog: `# Changes\n\n## 0.19.6\n\n${MINE}\n${OLD}` })).toEqual(WHY);
  });
});

describe("round 1, point 7: only the pull request's newest reviewed head stands", () => {
  test("a review older than the newest of this pull request is refused; a newer one of another pull request doesn't count", async () => {
    const r = cardRig();
    const NEWER = { ...EARLIER, id: "2026-11-11-round-4", finished_at: new Date(NOV11_8AM - 5 * MIN).toISOString(), head: "3".repeat(40) };
    r.reviews.list = [EARLIER, NEWER];
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} isn't of this pull request's newest reviewed head`);
    expect(r.github.asked.some((a) => a.startsWith("only main"))).toBe(false);
    r.reviews.list = [EARLIER, { ...NEWER, pr: "https://github.com/HyndeSyte/harness/pull/99" }];
    const id = ((await card(r)) as any).message as string;
    expect(String(r.msg(id).content)).toContain(REVIEW_EARLIER);
  });
});

describe("round 1, point 8: a walk bound, and only two-parent merges", () => {
  // the merge, then n one-parent commits that leave the bookkeeping as it must end
  const longChain = (n: number) => {
    const g = appRepo();
    const [done, wip] = [g.caughtUp(), g.caughtUp("0.19.7", MINE + "- wip\n")];
    g.merge(); g.cain("0.19.7", n % 2 === 0 ? done : wip);
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    for (let i = 0; i < n; i++) {
      g.put("cain/CHANGELOG.md", (n - 1 - i) % 2 === 0 ? done : wip);
      g.commit(`step ${i}`);
    }
    return onlyMain(g.d, g.R, ok(g.dir, ["rev-parse", "HEAD"]), "main");
  };
  test(`R within ${WALK_MAX} first-parent steps stands; one more refuses`, async () => {
    expect(await longChain(WALK_MAX - 1)).toEqual({ result: "yes" });            // the merge and 49 more: 50 commits since R
    expect(await longChain(WALK_MAX)).toEqual({ result: "no", why: `the reviewed head isn't on this head's first-parent line within ${WALK_MAX} commits` });
  });
  test("an octopus merge refuses", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "side", "main"]); g.put("side.txt", "s\n"); g.commit("side");
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("m3.txt", "m\n"); g.commit("M3");
    ok(g.dir, ["checkout", "--quiet", "feature"]); ok(g.dir, ["merge", "--quiet", "--no-edit", "main", "side"]);
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(ok(g.dir, ["rev-list", "--parents", "-n", "1", H]).split(" ")).toHaveLength(4);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
  });
});

// A head already in main (Cain 0.20.2): it landed but never installed, so its Ship card is shown again on
// the review of its pre-merge head. History after the landing can't be trusted for it (a fast-forward can
// put a side branch on main's first-parent line, and hide a real main merge), so it is judged against the
// main the link recorded at its landing, before main was changed: commits that main had are main, and
// everything else since the reviewed head goes through the same rules as before it landed.
describe("onlyMain: a head already in main, judged against the main the link recorded at its landing", () => {
  const ff = (g: { dir: string }, H: string) => { ok(g.dir, ["checkout", "--quiet", "main"]); ok(g.dir, ["merge", "--quiet", "--ff-only", H]); };
  // The link's landing: the main it lands on kept first, then main fast-forwarded to the head.
  const landAs = (g: { dir: string }, H: string, l = memLandings()) => { l.keep(H, ok(g.dir, ["rev-parse", "main"])); ff(g, H); return l; };
  // A catch-up of the reviewed head: git merge main, the CHANGELOG resolved by the rule, then the version step.
  const caughtUp = (g: ReturnType<typeof appRepo>) => {
    g.merge();
    g.put("cain/CHANGELOG.md", g.caughtUp("0.19.6"));
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    g.cain("0.19.7", g.caughtUp());
    return g.commit("Cain 0.19.7: step the version above main's");
  };

  test("a side branch with an unreviewed change, made to look like main by a fast-forward, is refused", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "side", g.M2]); g.put("side.txt", "unreviewed\n"); g.commit("side");
    const H = g.merge("side");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    const l = landAs(g, H);
    // main's first-parent line now runs through the side branch; the recorded main didn't have it.
    expect(await onlyMain(g.d, g.R, H, "main", l)).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    g.put("later.txt", "l\n"); g.commit("M3, after it landed");
    expect(await onlyMain(g.d, g.R, H, "main", l)).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    // The side branch fast-forwarded onto main by itself, but not through the link: the head's own landing
    // recorded the main before it, so the side branch still isn't main for this head.
    const k = repo();
    ok(k.dir, ["checkout", "--quiet", "-b", "side", k.M2]); k.put("side.txt", "unreviewed\n"); const S = k.commit("side");
    const K = k.merge("side");
    const kl = memLandings({ [K]: k.M2 });
    ff(k, S); ff(k, K);
    expect(await onlyMain(k.d, k.R, K, "main", kl)).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    // A real merge of main, with the side branch merged after it: still refused.
    const j = repo();
    j.merge("main");
    ok(j.dir, ["checkout", "--quiet", "-b", "side", j.M2]); j.put("side.txt", "unreviewed\n"); j.commit("side");
    const J = j.merge("side");
    expect(await onlyMain(j.d, j.R, J, "main", landAs(j, J))).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
  });

  test("a catch-up merge of main, then the version step, landed by the link's fast-forward, stands", async () => {
    const g = appRepo();
    const H = caughtUp(g);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });      // before it lands
    const l = landAs(g, H);
    expect(await onlyMain(g.d, g.R, H, "main", l)).toEqual({ result: "yes" });
    g.put("later.txt", "l\n"); g.commit("M3, after it landed");
    expect(await onlyMain(g.d, g.R, H, "main", l)).toEqual({ result: "yes" });
  });

  test("a head in main with no recorded landing is refused by name, never judged from history", async () => {
    const g = appRepo();
    const H = caughtUp(g);
    ff(g, H);
    const why = "it is already in main, and the link kept no record of the main it landed on (it landed before Cain 0.20.2), so only a fresh review of this head can card it again";
    expect(NO_LANDING).toBe(why);
    expect(await onlyMain(g.d, g.R, H, "main", memLandings())).toEqual({ result: "no", why });
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why });
    expect(await onlyMain(g.d, g.R, H, "main", memLandings({ [g.R]: g.M2 }))).toEqual({ result: "no", why });   // a record of another head
    expect(await onlyMain(g.d, H, H, "main", memLandings())).toEqual({ result: "yes" });                  // the reviewed head itself
  });

  test("a record that can't be read, or doesn't fit the head, is an error, never a yes", async () => {
    const g = appRepo();
    const H = caughtUp(g);
    ff(g, H);
    const throws = { keep: () => {}, before: (): string | null => { throw new Error("EIO"); } };
    expect(await onlyMain(g.d, g.R, H, "main", throws)).toEqual({ result: "error", why: "the link's record of its landings can't be read" });
    expect(await onlyMain(g.d, g.R, H, "main", { keep: () => {}, before: () => "unreadable" })).toEqual({ result: "error", why: "the link's record of its landings can't be read" });
    expect(await onlyMain(g.d, g.R, H, "main", memLandings({ [H]: "f".repeat(40) }))).toEqual({ result: "error", why: "the link doesn't have the main this head landed on" });
    const fits = "the main the link recorded for this head's landing isn't the one it landed on";
    expect(await onlyMain(g.d, g.R, H, "main", memLandings({ [H]: H }))).toEqual({ result: "error", why: fits });
    ok(g.dir, ["checkout", "--quiet", "-b", "elsewhere", g.A]); g.put("x.txt", "x\n"); const X = g.commit("not main");
    expect(await onlyMain(g.d, g.R, H, "main", memLandings({ [H]: X }))).toEqual({ result: "error", why: "the main the link recorded for this head's landing isn't in main's history" });
  });

  test("a head not yet in main is judged against main as before, and never reads the record", async () => {
    const g = appRepo();
    const H = caughtUp(g);
    const never = { keep: () => {}, before: (): string | null => { throw new Error("read"); } };
    expect(await onlyMain(g.d, g.R, H, "main", never)).toEqual({ result: "yes" });
    g.put("feature.txt", "more\n");
    const H2 = g.commit("more");
    expect(await onlyMain(g.d, g.R, H2, "main", never)).toEqual({ result: "no", why: "it has a commit since the reviewed head that isn't a merge of main or its version step" });
  });

  test("the landing keeps the main it lands on, and the card's reading shown again after it stands on that record", async () => {
    const g = appRepo();
    const H = caughtUp(g);
    const l = landRig(g as any, H);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: true, already: false });
    expect(l.main()).toBe(H);
    expect((l.d.landings as ReturnType<typeof memLandings>).kept.get(H)).toBe(g.M2);
    expect(await onlyMainAt(l.d, l.L.repo, g.R, H)).toEqual({ result: "yes" });
    expect(await onlyMainAt({ ...l.d, landings: memLandings() }, l.L.repo, g.R, H)).toEqual({ result: "no", why: NO_LANDING });
  });
});

// R joined in from the side (Cain 0.35.43): X, R's own ancestor, was merged with main (J), then R was merged into that (H).
// Commits are made from their parents and a tree, so each can hold what git's merge wouldn't.
function joins<T extends { dir: string; put: (f: string, s: string) => void; R: string; M2: string }>(g: T, file = "feature.txt") {
  const redo = (a: string, b: string) => run(g.dir, ["merge-tree", "--write-tree", a, b]).out.split("\n")[0];
  const join = (ps: string[], tree = redo(ps[0], ps[1])) => ok(g.dir, ["commit-tree", tree, "-m", "join", ...ps.flatMap((p) => ["-p", p])]);
  const tree = (from: string, files: Record<string, string>) => {        // from's files, some of them changed
    ok(g.dir, ["read-tree", "--reset", "-u", from]);
    for (const [f, s] of Object.entries(files)) g.put(f, s);
    ok(g.dir, ["add", "-A"]);
    return ok(g.dir, ["write-tree"]);
  };
  const on = (p: string, files: Record<string, string>) => join([p], tree(p, files));
  const mode = (from: string, f: string, to: string | null) => {          // from with f given that mode, or gone (made in the index: Windows has no modes)
    ok(g.dir, ["read-tree", "--reset", "-u", from]);
    const oid = ok(g.dir, ["rev-parse", `${from}:${f}`]);
    ok(g.dir, ["update-index", ...(to ? ["--cacheinfo", `${to},${oid},${f}`] : ["--force-remove", f])]);
    return ok(g.dir, ["write-tree"]);
  };
  const main = (c: string) => { ok(g.dir, ["update-ref", "refs/heads/main", c]); return c; };
  ok(g.dir, ["checkout", "--quiet", "--detach"]);
  const X = g.R, R = on(X, { [file]: "f2\n" });
  return { ...g, X, R, redo, join, tree, mode, on, main };
}
const NOT = "it has a commit since the reviewed head that isn't a merge of main or its version step";
const NOT_GITS = "a merge of main in it isn't the merge git makes by itself";

describe("onlyMain: the reviewed head joined in from the side", () => {
  test("R merged into a join of its own ancestor with main stands, a later main on the way too; R first is judged as before", async () => {
    const g = joins(repo()), J = g.join([g.X, g.M2]), H = g.join([J, g.R]);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });
    expect(await onlyMain(g.d, g.R, g.join([g.R, J]), "main")).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    expect(await onlyMain(g.d, g.R, H, "main", undefined, true)).toEqual({ result: "no", why: "its newest commit isn't a stamp commit" });   // the stamped road
    const M3 = g.main(g.on(g.M2, { "third.txt": "3\n" }));
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });                         // main moved on: the landing asks for it
    expect(await onlyMain(g.d, g.R, g.join([g.join([J, M3]), g.R]), "main")).toEqual({ result: "yes" });
  });

  test("a change slipped into a join is refused, taken out again later or not", async () => {
    const g = joins(repo()), clean = g.redo(g.R, g.M2);
    const bad = g.join([g.X, g.M2], g.tree(g.redo(g.X, g.M2), { "slip.txt": "s\n" }));
    const undone = g.join([g.X, g.M2], g.tree(g.redo(g.X, g.M2), { "other.txt": "not main's\n" }));     // main's own change taken back
    for (const H of [g.join([bad, g.R]), g.join([bad, g.R], clean), g.join([undone, g.R], clean), g.join([g.join([g.X, g.M2]), g.R], g.tree(clean, { "slip.txt": "s\n" }))])
      expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: NOT_GITS });
  });

  test("a commit of its own, another branch, a root and an octopus are refused", async () => {
    const g = joins(repo()), J = g.join([g.X, g.M2]), clean = g.redo(g.R, g.M2);
    const slip = g.on(J, { "slip.txt": "s\n" }), back = g.on(slip, { "slip.txt": "" });
    const root = ok(g.dir, ["commit-tree", clean, "-m", "root"]);
    for (const H of [g.join([slip, g.R], clean), g.join([back, g.R], clean), g.on(g.join([J, g.R]), { "slip.txt": "s\n" }),
      g.join([g.join([J, g.on(g.M2, { "side.txt": "s\n" })]), g.R]), g.join([g.join([J, root], clean), g.R], clean), g.join([J, g.M2, g.R], clean)])
      expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: NOT });
  });

  test("a join whose conflict was resolved by hand is refused", async () => {
    const g = joins(repo()), M3 = g.main(g.on(g.M2, { "feature.txt": "main's\n" })), t = g.tree(g.redo(g.X, g.M2), { "feature.txt": "f2\n" });
    expect(await onlyMain(g.d, g.R, g.join([g.join([g.X, M3], t), g.R], t), "main")).toEqual({ result: "no", why: "a merge of main in it had conflicts, resolved by hand" });
  });

  test("joins that are each git's own, but together lose a change of main's, are refused", async () => {
    // main took X's line as well, and R takes it out: git's joins drop it from main, a fresh merge of R keeps it.
    const g = joins(repo()), M3 = g.main(g.on(g.M2, { "shared.txt": "ONE\ntwo\nthree\n" }));
    const R = g.on(g.X, { "shared.txt": "one\ntwo\nthree\n" }), H = g.join([g.join([g.X, M3]), R]);
    expect(g.redo(R, M3)).not.toBe(ok(g.dir, ["rev-parse", `${H}^{tree}`]));
    expect(await onlyMain(g.d, R, H, "main")).toEqual({ result: "no", why: "its files aren't what merging main into the reviewed head gives" });
  });

  test("two mains neither of which holds the other, a criss-cross, and a reviewed head already in main are refused", async () => {
    const g = joins(repo()), a = g.on(g.M2, { "ma.txt": "a\n" }), b = g.on(g.M2, { "mb.txt": "b\n" });
    g.main(g.join([a, b]));
    const two = { result: "no", why: "it merges in two mains, and neither holds the other" } as const;
    expect(await onlyMain(g.d, g.R, g.join([g.join([g.join([g.X, a]), b]), g.R]), "main")).toEqual(two);
    const Ra = g.join([g.R, a]);                                          // the reviewed head came from one, the join from the other
    expect(await onlyMain(g.d, Ra, g.join([g.join([g.X, b]), Ra]), "main")).toEqual(two);
    const cross = g.join([g.join([g.X, g.M2]), g.join([g.M2, g.X])], g.redo(g.X, g.M2));
    expect(await onlyMain(g.d, g.R, g.join([cross, g.R]), "main")).toEqual({ result: "no", why: "a merge in it has more than one merge base (a criss-cross)" });
    const H = g.join([g.join([g.X, g.M2]), g.R]);
    g.main(g.join([g.M2, g.R]));
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: "the reviewed head is already in main, and isn't on this head's first-parent line" });
  });

  const [log, cfg, dock] = ["cain/CHANGELOG.md", "cain/config.yaml", "cain/Dockerfile"];
  const notMade = (p: string) => ({ result: "no", why: `a merge in it gives ${p} what neither git's own merge nor the release step gives` }) as const;
  // A second release caught up in the joins: J (X and main) holding j, then H (J and R) as it must be, or holding h.
  const stepped = () => {
    const g = joins(appRepo(), "cain/code.ts");
    const files = (v = "0.19.7", mine?: string) => ({ [cfg]: CFG(v), [dock]: DOCK(v), [log]: g.caughtUp(v, mine) });
    const clean = g.tree(g.redo(g.R, g.M2), files()), good = g.tree(g.redo(g.X, g.M2), files());
    const J = (j: Record<string, string>) => g.join([g.X, g.M2], g.tree(good, j));
    const judge = (j: string, h = clean) => onlyMain(g.d, g.R, g.join([j, g.R], h), "main");
    return { ...g, files, clean, good, J, judge };
  };

  test("the version step made in the joins stands, a later main on the way too", async () => {
    const g = stepped(), J = g.J({});
    expect(await g.judge(J)).toEqual({ result: "yes" });
    expect(await g.judge(g.join([J, g.M2]))).toEqual({ result: "yes" });                             // the same main again: git's own merge
    const M3 = g.main(g.on(g.M2, { [cfg]: CFG("0.19.7"), [dock]: DOCK("0.19.7"), [log]: LOG("## 0.19.7\n\n- third\n", `## 0.19.6\n\n${THEIRS}`, OLD) }));
    const third = (v: string) => ({ [cfg]: CFG(v), [dock]: DOCK(v), [log]: LOG(`## ${v}\n\n${MINE}`, "## 0.19.7\n\n- third\n", `## 0.19.6\n\n${THEIRS}`, OLD) });
    const K = (v: string) => g.join([J, M3], g.tree(g.good, third(v))), h = g.tree(g.clean, third("0.19.8"));
    expect(await g.judge(K("0.19.8"), h)).toEqual({ result: "yes" });
    expect(await g.judge(K("0.19.9"), h)).toEqual(notMade(cfg));
  });

  const D = DOCK("0.19.7"), C = CFG("0.19.7"), lines = (s: string) => s.split("\n").slice(0, -1);
  const odd: [string, (L: string) => string[]][] = [
    [dock, () => [lines(D).reverse().join("\n") + "\n", D + lines(D).at(-1) + "\n", DOCK("0.19.9"), DOCK("0.19.6")]],
    [cfg, () => [lines(C).slice(0, -1).join("\n") + "\n", CFG("0.19.7", "slipped: in\n"), CFG("0.19.6")]],
    [log, (L) => [L.replace(THEIRS, ""), L.replace(MINE, THEIRS).replace(THEIRS, MINE + THEIRS), L + "## 0.19.8\n", L.replace(MINE, MINE + "- slipped in\n")]],
  ];
  for (const [p, texts] of odd) test(`${p} arranged by hand in a join is refused, though the last join puts it right again`, async () => {
    const g = stepped();
    for (const s of texts(g.caughtUp())) {
      expect([D, C, g.caughtUp()]).not.toContain(s);
      expect(await g.judge(g.J({ [p]: s }))).toEqual(notMade(p));
    }
  });

  test("a step left to the last join, git's conflict marks, or a last join that isn't what is asked is refused", async () => {
    const g = stepped();
    expect(await g.judge(g.J(g.files("0.19.6")))).toEqual(notMade(cfg));
    expect(await g.judge(g.join([g.X, g.M2]))).toEqual(notMade(cfg));
    const slipped = g.files("0.19.7", MINE + "- slipped in\n");
    expect((await g.judge(g.J(slipped), g.tree(g.clean, slipped))).result).toBe("no");
    expect((await g.judge(g.J({}), g.tree(g.clean, g.files("0.19.8")))).result).toBe("no");
  });

  test("a version an earlier join made allows no other one after it", async () => {
    const g = stepped(), J = g.J({});
    for (const [p, s] of [[log, g.caughtUp() + "## 0.19.8\n"], [log, g.caughtUp("0.19.8")], [cfg, CFG("0.19.8")]])
      expect(await g.judge(g.join([J, g.M2], g.tree(g.good, { [p]: s })))).toEqual(notMade(p));
    expect(await g.judge(g.join([J, g.M2], g.tree(g.good, g.files("0.19.8"))))).toEqual(notMade(cfg));
  });

  test("an exempt file deleted, made executable or turned into a link in a join is refused, put right again later or not", async () => {
    const g = stepped();
    for (const p of [log, cfg, dock]) for (const to of [null, "100755", "120000"])
      expect(await g.judge(g.join([g.X, g.M2], g.mode(g.good, p, to)))).toEqual({ result: "no", why: `${p} isn't a plain file in it` });
  });

  test("a step reviewed only after the part joined first: that join is git's own merge, and can't make a step", async () => {
    const g = joins(appRepo("0.19.5", { rLog: LOG(OLD) }), "cain/code.ts");
    const R = g.on(g.X, { "cain/code.ts": "f2\n", [cfg]: CFG("0.19.6"), [dock]: DOCK("0.19.6"), [log]: LOG(`## 0.19.6\n\n${MINE}`, OLD) });
    const step = { [cfg]: CFG("0.19.7"), [dock]: DOCK("0.19.7"), [log]: g.caughtUp() }, clean = g.redo(g.X, g.M2);
    const judge = (j: string) => onlyMain(g.d, R, g.join([g.join([g.X, g.M2], j), R], g.tree(g.redo(R, g.M2), step)), "main");
    expect(await judge(clean)).toEqual({ result: "yes" });
    expect(await judge(g.tree(clean, step))).toEqual(notMade(cfg));
  });

  test("a version step added after the review is refused", async () => {
    const g = joins(appRepo("0.19.5", { rLog: LOG(OLD) }), "cain/code.ts");
    const step = { "cain/config.yaml": CFG("0.19.7"), "cain/Dockerfile": DOCK("0.19.7"), "cain/CHANGELOG.md": g.caughtUp() };
    expect(await onlyMain(g.d, g.R, g.join([g.join([g.X, g.M2]), g.R], g.tree(g.redo(g.R, g.M2), step)), "main"))
      .toEqual({ result: "no", why: "its version step was added after the review, and the reviewed head isn't on its first-parent line" });
  });

  test(`${WALK_MAX} joins since R stand; one more refuses`, async () => {
    const g = joins(repo());
    let H = g.join([g.join([g.X, g.M2]), g.R]);
    const t = `${H}^{tree}`;
    for (let i = 2; i < WALK_MAX; i++) H = g.join([H, g.M2], t);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "yes" });
    expect(await onlyMain(g.d, g.R, g.join([H, g.M2], t), "main")).toEqual({ result: "no", why: `the reviewed head isn't on this head's first-parent line within ${WALK_MAX} commits` });
  });

  test("git failing, or listing the joins in a shape it never should, is an error", async () => {
    const g = joins(repo()), H = g.join([g.join([g.X, g.M2]), g.R]);
    for (const said of [{ code: 128, out: "", err: "fatal" }, { code: 0, out: "", err: "" }, { code: 0, out: `${H} ${g.M2} nonsense\n`, err: "" }, { code: 0, out: `${g.R} ${g.X} ${g.M2}\n`, err: "" }]) {
      const d = { git: (async (args, o) => args.includes("rev-list") && args.includes(`^${g.R}`) ? said : g.d.git(args, o)) as MergeDeps["git"] };
      expect((await onlyMain(d, g.R, H, "main")).result).toBe("error");
    }
  });

  test("a listing that leaves a branch out is an error, never a yes", async () => {
    const g = joins(repo()), J = g.join([g.X, g.M2]);
    const side = g.on(g.X, { "slip.txt": "s\n" }), back = g.join([side], `${g.X}^{tree}`);      // a line put in and taken out again
    const K = g.join([J, back]), H = g.join([K, g.R]);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: NOT });
    const out = `${H} ${K} ${g.R}\n${K} ${J} ${back}\n${J} ${g.X} ${g.M2}\n`;
    const d = { git: (async (args, o) => args.includes("rev-list") && args.includes(`^${g.R}`) ? { code: 0, out, err: "" } : g.d.git(args, o)) as MergeDeps["git"] };
    expect(await onlyMain(d, g.R, H, "main")).toEqual({ result: "error", why: "git listed the commits since the reviewed head in a shape it never should" });
  });

  test("it lands as a fast-forward, and its card shown again stands on the main it landed on; a slipped one doesn't land", async () => {
    const g = joins(repo()), J = g.join([g.X, g.M2]), H = g.join([J, g.R]);
    const bad = landRig(g, g.join([g.join([g.X, g.M2], g.tree(J, { "slip.txt": "s\n" })), g.R], g.redo(g.R, g.M2)));
    expect((await land(bad.d, { ...bad.L, reviewed: g.R })).ok).toBe(false);
    expect(bad.main()).toBe(g.M2);
    const l = landRig(g, H);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: true, already: false });
    expect(l.main()).toBe(H);
    g.main(H);
    expect(await onlyMain(g.d, g.R, H, "main", l.d.landings)).toEqual({ result: "yes" });
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ result: "no", why: NO_LANDING });
  });
});

describe("landingLog: the link's landing record on disk", () => {
  test("kept durably as one line a landing, root's only, the newest for a head winning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "landings-"));
    const path = join(dir, "landings.jsonl");
    const synced: string[] = [];
    const log = landingLog(path, (d) => synced.push(d));
    const [a, b, c] = ["a", "b", "c"].map((x) => x.repeat(40));
    expect(log.before(a)).toBeNull();
    log.keep(a, b);
    expect(synced).toEqual([dir]);                       // the folder synced when the file is new
    expect(statSync(path).mode & 0o777).toBe(0o600);
    log.keep(c, b);
    log.keep(a.toUpperCase(), c);
    expect(log.before(a)).toBe(c);
    expect(log.before(c)).toBe(b);
    expect(log.before(b)).toBeNull();
    expect(readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).head)).toEqual([a, c, a]);
    expect(() => log.keep("main", b)).toThrow();
  });

  test("a write cut off at the end is left out and cut away at the next keep; any other bad line makes it unreadable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "landings-"));
    const path = join(dir, "landings.jsonl");
    const [a, b, c] = ["a", "b", "c"].map((x) => x.repeat(40));
    writeFileSync(path, `${JSON.stringify({ head: a, before: b })}\n{"head": "${c}", "bef`);
    const log = landingLog(path, () => {});
    expect(log.before(a)).toBe(b);
    expect(log.before(c)).toBeNull();
    log.keep(c, a);
    expect(log.before(c)).toBe(a);
    expect(log.before(a)).toBe(b);
    writeFileSync(path, `${JSON.stringify({ head: a, before: b })}\nnot json\n`);
    expect(log.before(a)).toBe("unreadable");
    writeFileSync(path, `${JSON.stringify({ head: a, before: "main" })}\n`);
    expect(log.before(a)).toBe("unreadable");
    rmSync(path); mkdirSync(path);
    expect(log.before(a)).toBe("unreadable");
  });
});

// Cain 0.28.9: a held change's cut head, caught up with main the way any reviewed head is (Build step 10), lands on its
// passed cut check: the link's card hands the landing the cut head as reviewed, and the landing reads onlyMain again from
// its own fetch. Here appRepo's R stands for the cut head.
describe("0.28.9: a cut head caught up with main, landed on its cut check", () => {
  const caughtUpCut = (extra?: (g: ReturnType<typeof appRepo>) => void) => {
    const g = appRepo();
    g.merge();
    g.cain("0.19.7", g.caughtUp());
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    if (extra) { extra(g); g.commit("one more edit"); }
    return { g, H: ok(g.dir, ["rev-parse", "HEAD"]) };
  };
  test("a merge of main with the version step lands as a fast-forward", async () => {
    const { g, H } = caughtUpCut();
    const l = landRig(g as any, H);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: true, already: false });
    expect(l.main()).toBe(H);
  });
  test("the same with an extra edit is refused before the push, and main stays", async () => {
    const { g, H } = caughtUpCut((x) => x.put("cain/code.ts", "ONE, and more\n"));
    const l = landRig(g as any, H);
    expect(await land(l.d, { ...l.L, reviewed: g.R })).toEqual({ ok: false, again: false,
      why: "its review was of an earlier head, and that review can't stand for this one (it has a commit since the reviewed head that isn't a merge of main or its version step): it needs a review of its own" });
    expect(l.main()).toBe(g.M2);
  });
});
