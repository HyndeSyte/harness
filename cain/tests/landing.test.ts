// The one way into main (link/landing.ts): his Ship taps and the lane taking turns, on real git; and the lane's switch.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GO_MS, INSTALL_MS, LandingPath, laneSwitch, NOTHING_INSTALLED, openInstall, reviewStands, SCOPE, type PathDeps } from "../rootfs/opt/cain/link/landing";
import { STOP } from "../rootfs/opt/cain/link/lane";
import { ACTIONS_APP, CHECKS, landingLog } from "../rootfs/opt/cain/link/merge";
import { passId } from "../rootfs/opt/cain/link/ship-pass";
import { MIN, rig as linkRig } from "./link-rig";

const BASE = JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/stamp-vectors.json"), "utf8")).base;
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const run = (dir: string, args: string[], env = {}) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: { ...ENV, ...env }, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const repo = "o/r", at = (pr: number) => `https://github.com/${repo}/pull/${pr}`;

// Pull request 1 changes a document, 2 an App; main has moved on since 1 began when behind. Made once, then copied.
type Files = Record<string, string>;
const commit = (top: string, branch: string, files: Files, from?: string) => {
  const work = join(top, "work"), hub = join(top, "hub");
  if (from) run(work, ["checkout", "--quiet", "--detach", from]);
  for (const [f, s] of Object.entries(files)) { mkdirSync(dirname(join(work, f)), { recursive: true }); writeFileSync(join(work, f), s); }
  for (const a of [["add", "-A"], ["commit", "--quiet", "-m", "work"], ["push", "--quiet", hub, `HEAD:refs/heads/${branch}`]]) if (run(work, a).code) throw new Error(a.join(" "));
  return run(work, ["rev-parse", "HEAD"]).out.trim();
};
const made = new Map<boolean, { from: string; A: string; N: string; doc: string; app: string }>();
function start(behind: boolean) {
  const from = mkdtempSync(join(tmpdir(), "landing-test-"));
  for (const x of ["hub", "link"]) run(from, ["init", "--quiet", "--bare", "-b", "main", x]);
  run(join(from, "hub"), ["config", "uploadpack.allowAnySHA1InWant", "true"]); run(from, ["init", "--quiet", "work"]);
  const A = commit(from, "main", BASE), doc = commit(from, "claude/doc", { "docs/a.md": "words\n" }, A);
  const N = behind ? commit(from, "main", { "docs/b.md": "other\n" }, A) : A, app = commit(from, "claude/app", { "cain/run.sh": "echo hello\n" }, N);
  made.set(behind, { from, A, N, doc, app });
  return made.get(behind)!;
}
function rig(behind = true, on = true) {
  const { from, A, N, doc, app } = made.get(behind) ?? start(behind), top = mkdtempSync(join(tmpdir(), "landing-test-")), hub = join(top, "hub"), link = join(top, "link");
  cpSync(from, top, { recursive: true });
  const S = { now: 1.8e12, stop: { stopped: false, at: null as number | null }, review: true as boolean | null, checks: "success", installing: null as string | null, told: [] as string[], busy: 0, most: 0, mains: [] as string[] };
  const ref = (r: string) => run(hub, ["rev-parse", "--verify", "--quiet", r]).out.trim(), sw = laneSwitch(join(top, "sw.json"), () => S.now);
  if (on) sw.set(true);
  const d: PathDeps = { file: join(top, "lane.jsonl"), now: () => S.now, log: () => {}, sw, cut: true, stop: () => S.stop, review: () => S.review, tell: (l) => { S.told.push(l); }, installing: () => S.installing,
    git: { remote: () => hub, stopped: () => S.stop.stopped, landings: landingLog(join(top, "landings.jsonl"), () => {}),
      git: async (args, o) => {
        S.most = Math.max(S.most, ++S.busy); await new Promise((ok) => setTimeout(ok, 1));
        const r = run(link, args, o?.env); S.busy--;
        if (args.includes("--absolute-git-dir")) r.out = r.out.replace(/^[A-Z]:/, "");   // a Windows laptop's path, as the Pi's would be
        if (args[0] === "push" && args.at(-1)!.endsWith(":refs/heads/main")) S.mains.push(args.at(-1)!.split(":")[0].replace("+", ""));
        return r;
      },
      api: async (path) => {
        const pr = /\/pulls\/(\d)$/.exec(path)?.[1], branch = pr === "1" ? "claude/doc" : "claude/app", name = new URL(`http://x${path}`).searchParams.get("check_name");
        const check_runs = CHECKS.filter((c) => !name || name === c).map((c, id) => ({ id, name: c, app: { id: ACTIONS_APP }, status: S.checks === "running" ? "queued" : "completed", conclusion: S.checks }));
        const body = pr ? { state: "open", base: { ref: "main" }, head: { ref: branch, sha: ref(branch), repo: { full_name: repo } } }
          : path.includes("/check-runs") ? { total_count: check_runs.length, check_runs } : path.includes("/actions/runs") ? { total_count: 0, workflow_runs: [] } : null;
        return { status: body ? 200 : 404, body };
      } } };
  let path = new LandingPath(d);
  const tapped = S.now, stopped = () => S.stop.stopped || (S.stop.at ?? 0) > tapped;
  return { S, d, top, ref, A, N, doc, app, sw, tapped, get path() { return path; }, restart: () => { path = new LandingPath(d); },
    tap: (pr = 1, head = pr === 1 ? doc : app, since = tapped) => path.tap({ repo, pr, head, tapped: since, address: at(pr) }, stopped),
    look: async (min = 2) => { S.now += min * 60_000; await path.tick(); }, record: () => readFileSync(d.file, "utf8") };
}
const waits = (why: string) => ({ ok: false, why, again: true });

test("a document on his tap: brought up to main, checked again, landed by the lane, recorded first and told; it is never landed twice", async () => {
  const g = rig(); g.S.checks = "running";
  expect(await g.tap()).toEqual(waits("it is in line behind another change"));
  await g.path.settled();
  expect(await g.tap()).toEqual(waits("its checks are running on the version that lands"));
  expect([g.ref("main"), g.path.has({ repo, pr: 1, head: g.doc }), await g.path.landed({ repo, pr: 1, head: g.doc }, async () => false)]).toEqual([g.N, false, null]);
  const C = g.ref("claude/doc"); expect(C).not.toBe(g.doc);
  g.S.checks = "success"; await g.look();
  expect(await g.tap()).toEqual({ ok: true, already: false, lane: true });
  expect([g.ref("main"), g.S.mains, g.S.told.length, g.path.has({ repo, pr: 1, head: g.doc })]).toEqual([C, [C], 1, true]);
  expect(g.d.git.landings!.before(C)).toBe(g.N);
  expect(await g.path.landed({ repo, pr: 1, head: g.doc }, async () => false)).toBe("lane");
}, 180_000);

test("a tap and the lane at the same moment: one after the other, never two git calls at once, and the tap waits its turn", async () => {
  const g = rig(); g.S.checks = "running"; await g.tap(); await g.path.settled();
  g.S.checks = "success";
  const [, two] = await Promise.all([g.path.tick(), g.tap(2)]);
  expect([g.S.most, g.S.mains.length]).toEqual([1, 1]);
  expect(two.ok).toBe(false);                                         // main moved under it: judged on main as the lane left it
  const h = rig(false); h.S.checks = "running"; await h.tap(); await h.path.settled();
  const [one] = await Promise.all([h.tap(2), h.path.tick()]);
  expect([one, h.S.mains, h.S.most]).toEqual([waits("another change is landing"), [], 1]);
}, 180_000);

test("Stop in the middle halts it, and one undone since still voids his tap", async () => {
  const g = rig(); g.S.checks = "running"; await g.tap(); await g.path.settled();
  g.S.checks = "success"; g.S.stop = { stopped: true, at: g.S.now + 1 }; await g.look();
  expect([g.ref("main"), g.S.mains]).toEqual([g.N, []]);
  g.S.stop = { stopped: false, at: g.S.now }; await g.look();
  expect([g.ref("main"), g.ref("claude/doc"), (await g.tap() as any).why]).toEqual([g.N, g.doc, STOP]);
}, 180_000);

test("a restart in the middle goes on from the record, and lands once", async () => {
  const g = rig(); g.S.checks = "running"; await g.tap(); await g.path.settled();
  const C = g.ref("claude/doc"); g.restart(); g.S.checks = "success"; await g.look(); g.restart(); await g.look();
  expect([g.ref("main"), g.S.mains, await g.tap()]).toEqual([C, [C], { ok: true, already: false, lane: true }]);
}, 180_000);

test("an approval past 2 hours, a switch turned off, and a head that changed meanwhile: handed back, main untouched", async () => {
  for (const [how, why] of [["late", "his Ship tap was over 2 hours old"], ["off", "the lane was switched off before it landed"], ["head", "its branch has newer work than the lane's"]] as const) {
    const g = rig(false); g.S.checks = "running"; await g.tap(); await g.path.settled();
    g.S.checks = "success";
    if (how === "off") g.sw.set(false);
    if (how === "head") commit(g.top, "claude/doc", { "docs/a.md": "newer\n" }, (run(join(g.top, "work"), ["fetch", "--quiet", join(g.top, "hub"), "claude/doc"]), g.ref("claude/doc")));
    await g.look(how === "late" ? GO_MS / 60_000 : 2);
    expect([how, g.ref("main"), g.S.mains, (await g.tap() as any).why]).toEqual([how, g.A, [], why]);
  }
}, 180_000);

test("the lane's record lost and its switch off: his tap takes the lane's own commit off the branch, then lands as before", async () => {
  const g = rig(false); g.S.checks = "running"; await g.tap(); await g.path.settled();
  const C = g.ref("claude/doc"), l = { repo, pr: 1, head: g.doc };
  expect([C === g.doc, await g.path.made(l, C), await g.path.made(l, g.app), await g.path.made(l, g.doc)]).toEqual([false, true, false, false]);
  rmSync(g.d.file); g.sw.set(false); g.restart(); g.S.checks = "success"; g.S.now += 60_000;
  expect(await g.tap(1, g.doc, g.S.now)).toEqual(waits("its branch held the lane's own commit and is back at the reviewed head"));
  expect([g.ref("claude/doc"), await g.tap(1, g.doc, g.S.now), g.ref("main")]).toEqual([g.doc, { ok: true, already: false }, g.doc]);
}, 180_000);

test("only a change that installs nothing, with its own review, goes through the lane; anything else lands as before", async () => {
  const g = rig(false);
  expect(await g.tap(2)).toEqual({ ok: true, already: false });      // an App's file: today's way, no lane record
  expect(() => g.record()).toThrow();
  for (const p of ["docs/a.md", "tests/x.py", "cain/tests/a.test.ts", "keeper/tools/x.sh", "README.md"]) expect([p, NOTHING_INSTALLED.test(p)]).toEqual([p, true]);
  for (const p of [".github/workflows/tests.yml", ".claude/settings.json", "repository.yaml", "keeper/run.py", "surface/tests/a.ts", "cain/SHIP_KEY_FINGERPRINT", "cain/config.yaml", "cain/CHANGELOG.md", "cain/rootfs/opt/cain/CLAUDE.md",
    "cain/rootfs/opt/cain/link/lane.ts", "cain/rootfs/docs/a.md", "changes/cain/a.md", "harness/run.py", "docs", "x/docs/a.md"]) expect([p, NOTHING_INSTALLED.test(p)]).toEqual([p, false]);
  for (const [review, on, cut] of [[false, true, true], [null, true, true], [true, false, true], [true, true, false]] as const) {
    const h = rig(false, on); h.S.review = review; h.d.cut = cut;
    expect(await h.tap()).toEqual({ ok: true, already: false });
    await h.look(); expect(() => h.record()).toThrow();
  }
}, 180_000);

test("while an install is open nothing lands, by tap or lane; a tap that had to wait goes first", async () => {
  const g = rig(false), why = "the change before it is still being installed"; g.S.installing = why;
  expect(await g.tap(2)).toEqual(waits(why));
  expect(await g.tap()).toEqual(waits("it is in line behind another change")); await g.look();
  expect([g.S.mains, g.record().includes(`"waits":"another Ship tap goes first"`)]).toEqual([[], true]);
  g.S.installing = null; await g.look(); expect(g.S.mains).toEqual([]);
  expect(await g.tap(2)).toEqual({ ok: true, already: false });
  await g.look(); expect([g.S.mains.length, (await g.tap()).ok]).toEqual([2, true]);
}, 180_000);

test("an install is open from its token until its run is refused or its time is over", () => {
  const x = { pr: at(1), head: "a", at: 1000, pass: "p" }, go = { stopped: false, at: null }, p = (state: string, t = 1000) => [{ id: "p", state, at: t }];
  const open = (passes: any, now: number, stop: any = go, but?: any) => openInstall([x], passes, stop, now, but) !== null;
  expect([open([], 1000 + GO_MS - 1), open([], 1000 + GO_MS), open([], 3000, { stopped: false, at: 2000 }), open([], 3000, go, x)]).toEqual([true, false, false, false]);
  expect([open(p("registering"), 2000), open(p("passed", 5000), 5000 + INSTALL_MS - 1), open(p("passed", 5000), 5000 + INSTALL_MS), open(p("refused"), 2000)]).toEqual([true, true, false, false]);
  expect([open(null, 3000, { stopped: false, at: 2000 }), open(null, 1000 + GO_MS + INSTALL_MS)]).toEqual([true, false]);   // the passes can't be read
});

test("a review stands only for that very head, the newest one, from both outside seats themselves", () => {
  const r = (line: string, head = "h", t = "2026-01-01T00:00:00Z", more = {}) => ({ id: t, line, finished_at: t, pr: at(1), head, ...more }) as any, ok = "Reviewed: OpenAI, approve with changes; Gemini, approve.";
  const is = (...l: any[]) => reviewStands(l, repo, 1, "h");
  expect([is(r(ok)), is(), is(r(ok, "other")), is(r(ok), r(ok, "other", "2026-01-02T00:00:00Z")), is(r(ok, "h", undefined, { cut: {} })), is(r("Reviewed: OpenAI, approve; Gemini, reject.")),
    is(r("Reviewed: OpenAI, approve; Claude standing in for Gemini, approve.")), is(r("Reviewed: OpenAI, approve.")), reviewStands([r(ok)], repo, 2, "h"), reviewStands(null, repo, 1, "h")])
    .toEqual([true, false, false, false, false, false, false, false, false, null]);
});

test("the switch: off unless it says on for what this release does", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "landing-test-")), "sw.json"), sw = laneSwitch(file, () => 5);
  expect(sw.on()).toBe(false);
  for (const bad of ["", "{", "null", "true", '{"on":true}', `{"on":"true","scope":${SCOPE}}`, `{"on":true,"scope":${SCOPE + 1}}`]) { writeFileSync(file, bad); expect([bad, sw.on()]).toEqual([bad, false]); }
  sw.set(true); expect(sw.on()).toBe(true);
});

test("his card and Cain's line: the lane's landing gives no Ship token, a plain one is an open install, and a Stop never denies what landed", async () => {
  const HEAD = "a".repeat(40), pr = "https://github.com/HyndeSyte/harness/pull/7";
  const go = async (answer: any, has = false, stop = false) => {
    const r = linkRig({ extra: { laneHas: () => has } }); r.github.answers.push(answer);
    const { message } = await r.link.ship({ text: "A page is clearer.", item: "none", pr, head: HEAD });
    if (stop) r.github.hold = true;
    const tap = r.tap(r.msg(message), r.ids(message)[0]);
    while (!r.github.landings.length) await Bun.sleep(1);
    if (stop) { r.t.now += 5; r.stop.stopped = true; r.stop.at = r.t.now; r.go(); }
    await tap; await r.link.whenLanded();
    return { r, card: r.msg(message).content as string, said: r.relayed.join("\n") };
  };
  const lane = await go({ ok: true, already: false, lane: true });
  expect(lane.card).toContain("Nothing installs from it."); expect(lane.said).not.toContain("Ship token:"); expect(lane.r.link.installing()).toEqual([]);
  const plain = await go({ ok: true, already: false });
  expect(plain.r.link.installing()).toEqual([{ pr, head: HEAD, at: expect.any(Number), pass: passId(/Ship token: (\S+)/.exec(plain.said)![1]) }]);
  // Stopped once the lane had begun landing it: his card says it waits for that, not that it lands by itself.
  const held = await go(waits("it is landing now"), true, true);
  expect(held.card).toContain("It waits because you stopped the lane."); expect(held.card + held.said).not.toContain("by itself");
  const r = linkRig({ extra: { laneHas: () => true } }); r.github.answers.push(waits("it is landing now"), waits("its branch is being put back"));
  const { message } = await r.link.ship({ text: "A page is clearer.", item: "none", pr, head: HEAD });
  await r.tap(r.msg(message), r.ids(message)[0]); await r.link.whenLanded();
  expect(r.msg(message).content).toContain("Waiting: it is landing now. It lands by itself");
  r.t.now += 5; await r.tap(r.msg(message), "k:stop"); expect(r.msg(message).content).toContain("because you stopped the lane");
  r.stop.stopped = false; r.t.now += 16 * MIN; await r.link.sweep(); await r.link.whenLanded();
  expect(r.msg(message).content).toContain("its branch is being put back. Nothing more is sent to main for it");
  expect((await go(waits("its checks are running"), false, true)).card).toContain("Stop came before it landed");
});

test("a Ship card for the reviewed head is still good while the branch holds the lane's own commit for it", async () => {
  const HEAD = "a".repeat(40), pr = "https://github.com/HyndeSyte/harness/pull/7", ship = (mine: boolean) => {
    const r = linkRig({ facts: true, extra: { laneMade: async (s: { head: string }, tip: string) => mine && s.head === HEAD && tip === "c".repeat(40) } });
    r.github.facts = { head: "c".repeat(40), commits: 1, files: 1, areas: [], title: "Words", bumps: [] };
    return r.link.ship({ text: "A page is clearer.", item: "none", pr, head: HEAD });
  };
  await expect(ship(false)).rejects.toThrow("newer head");
  expect((await ship(true)).status).toBe("posted");
});

test("the link makes one path, and lands by nothing else", () => {
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  expect([main.split("new LandingPath(").length, /\bland\(|new Lane\(/.test(main), main.includes("landing.tap(")]).toEqual([2, false, true]);
});
