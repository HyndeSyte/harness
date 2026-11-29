// A head that only adds main to its reviewed head (Cain 0.19.6; link/merge.ts onlyMain, the
// landing, and the Ship card in link/core.ts). Outside reviews are capped at three rounds a
// change, and the link lands only a fast-forward of main: so a finished pull request left
// behind main by another's landing needs a merge of main, and that new head needs a review no
// round is left for. A review of an earlier head R of the same pull request now stands for a
// head H that differs from R by clean merges of main and nothing else. Real git, in a temp dir.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REVIEW_EARLIER, REVIEW_READ } from "../rootfs/opt/cain/link/core";
import { ACTIONS_APP, land, onlyMain, onlyMainAt, type MergeDeps } from "../rootfs/opt/cain/link/merge";
import { NOV11_8AM, MIN, PR, rig, SHA1, SHA2 } from "./link-rig";

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const run = (dir: string, args: string[]) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: ENV, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const ok = (dir: string, args: string[]) => {
  const r = run(dir, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err}`);
  return r.out.trim();
};
const gitIn = (dir: string): MergeDeps["git"] => async (args) => run(dir, args);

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
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ ok: true });
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("third.txt", "3\n"); g.commit("M3");
    const H2 = g.merge("main");
    expect(await onlyMain(g.d, g.R, H2, "main")).toEqual({ ok: true });
    expect(await onlyMain(g.d, g.R, g.R, "main")).toEqual({ ok: true });     // the reviewed head itself
  });

  test("a merge with a conflict resolved by hand is refused", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "main"]); g.put("shared.txt", "uno\ntwo\nthree\n"); g.commit("M3 clashes");
    ok(g.dir, ["checkout", "--quiet", "feature"]);
    expect(run(g.dir, ["merge", "--quiet", "--no-edit", "main"]).code).not.toBe(0);
    g.put("shared.txt", "ONE uno\ntwo\nthree\n");
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--no-edit"]);
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ ok: false, why: "a merge of main in it had conflicts, resolved by hand" });
  });

  test("an extra commit after the merge is refused, and so is one before it", async () => {
    const g = repo();
    g.merge("main");
    g.put("feature.txt", "f2\n");
    const H = g.commit("more");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ ok: false, why: "it has a commit since the reviewed head that isn't a merge of main" });
    const h = repo();
    ok(h.dir, ["checkout", "--quiet", "feature"]); h.put("feature.txt", "f2\n"); h.commit("before");
    const H2 = h.merge("main");
    expect(await onlyMain(h.d, h.R, H2, "main")).toEqual({ ok: false, why: "it has a commit since the reviewed head that isn't a merge of main" });
  });

  test("a merge of a branch that isn't main is refused", async () => {
    const g = repo();
    ok(g.dir, ["checkout", "--quiet", "-b", "side", g.A]); g.put("side.txt", "s\n"); g.commit("side");
    const H = g.merge("side");
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ ok: false, why: "it merges in a commit that isn't on main" });
  });

  test("a merge whose tree differs from the clean merge is refused", async () => {
    const g = repo();
    g.merge("main");
    g.put("feature.txt", "slipped in\n");
    ok(g.dir, ["add", "-A"]); ok(g.dir, ["commit", "--quiet", "--amend", "--no-edit"]);   // still a merge of R and M2
    const H = ok(g.dir, ["rev-parse", "HEAD"]);
    expect(ok(g.dir, ["rev-parse", `${H}^1`, `${H}^2`]).split("\n")).toEqual([g.R, g.M2]);
    expect(await onlyMain(g.d, g.R, H, "main")).toEqual({ ok: false, why: "a merge of main in it isn't the merge git makes by itself" });
  });

  test("a reviewed head that isn't in this head's history, or isn't a sha, is refused", async () => {
    const g = repo();
    const H = g.merge("main");
    expect((await onlyMain(g.d, g.M2, H, "main")).ok).toBe(false);                // main's own commit isn't the reviewed head
    expect(await onlyMain(g.d, "f".repeat(40), H, "main")).toEqual({ ok: false, why: "the reviewed head isn't in this head's history" });
    expect((await onlyMain(g.d, "main", H, "main")).ok).toBe(false);
    // main merged into R with R the second parent (the merge made from main's side) isn't R's line.
    ok(g.dir, ["checkout", "--quiet", "-b", "flipped", g.M2]); ok(g.dir, ["merge", "--quiet", "--no-edit", g.R]);
    const F = ok(g.dir, ["rev-parse", "HEAD"]);
    expect((await onlyMain(g.d, g.R, F, "main")).ok).toBe(false);
  });
});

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
    git: gitIn(link), stopped: () => false, remote: () => origin,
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
      why: "its review was of an earlier head, and that review can't stand for this one (it has a commit since the reviewed head that isn't a merge of main): it needs a review of its own" });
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
    expect(await onlyMainAt(l.d, l.L.repo, g.R, H)).toEqual({ ok: true });
    const h = repo();
    h.merge("main"); h.put("feature.txt", "f2\n");
    const H2 = h.commit("more");
    const m = landRig(h, H2);
    expect((await onlyMainAt(m.d, m.L.repo, h.R, H2))?.ok).toBe(false);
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
    r.github.onlyMain = { ok: false, why: "it has a commit since the reviewed head that isn't a merge of main" };
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} was of an earlier head, and this head doesn't only add main to it (it has a commit since the reviewed head that isn't a merge of main): get a review of this head as it is now`);
    r.github.onlyMain = null;
    await expect(card(r)).rejects.toThrow(`review ${EARLIER.id} was of an earlier head, and whether this head only adds main to it can't be read right now: try again in a minute`);
    r.github.onlyMain = { ok: false, why: "git couldn't redo a merge of main in it", again: true };
    await expect(card(r)).rejects.toThrow("can't be read right now");
    r.github.onlyMain = { ok: true };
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
