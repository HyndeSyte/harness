// The lane (link/lane.ts) on real git: a hub standing for GitHub, the link's own copy, and a builder's.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Lane, LANE_ON, RECORD_KEEPS, RECORD_MAX, SETTLE_MS, type LaneDeps } from "../rootfs/opt/cain/link/lane";
import { ACTIONS_APP, CHECKS, landingLog, onlyMain } from "../rootfs/opt/cain/link/merge";
import { stampMessage } from "../rootfs/opt/cain/link/release";

const BASE = JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/stamp-vectors.json"), "utf8")).base;
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const run = (dir: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: { ...ENV, ...env }, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
type Files = Record<string, string>;
const NOTE = "bump: patch\n- A typo is fixed.\n", FIX: Files = { "cain/run.sh": "echo hello\n", "changes/cain/fix.md": NOTE }, repo = "o/r", B = "refs/heads/claude/fix";
const LANDED = "Pull request 1 landed in main through the lane (cain-0.31.5). Nothing was installed.";
const MOVED = { "harness/config.yaml": 'name: harness\nversion: "0.28.10"\nslug: harness\n' };

function rig(files = FIX, moved?: Files) {
  const top = mkdtempSync(join(tmpdir(), "lane-test-")), [hub, link, work] = ["hub", "link", "work"].map((x) => join(top, x));
  for (const x of [hub, link]) run(top, ["init", "--quiet", "--bare", "-b", "main", x]);
  run(hub, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
  run(top, ["clone", "--quiet", hub, work]);
  const git = (...a: string[]) => { const r = run(work, a); if (r.code !== 0) throw new Error(`git ${a.join(" ")}: ${r.err}`); return r.out.trim(); };
  const commit = (branch: string, fs: Files, from?: string, message = "work\n") => {
    if (from) { git("fetch", "--quiet"); git("checkout", "--quiet", "--detach", from); }
    for (const [f, s] of Object.entries(fs)) { mkdirSync(dirname(join(work, f)), { recursive: true }); writeFileSync(join(work, f), s); }
    git("add", "-A"); git("commit", "--quiet", "--cleanup=verbatim", "-m", message); git("push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    return git("rev-parse", "HEAD");
  };
  const A = commit("main", BASE), R = commit("claude/fix", files, A), other = commit("claude/other", { "harness/run.py": "pass\n", "changes/harness/o.md": NOTE }, A);
  const N = moved ? commit("main", moved, A) : A, ref = (r: string) => run(hub, ["rev-parse", "--verify", "--quiet", r]).out.trim();
  const S = { now: 1.8e12, stop: 0, on: false, review: true as boolean | null, checks: "success", windows: false, down: false as boolean | string, calls: 0, remote: 0, pushes: [] as string[], told: [] as string[],
    // slow: the next push to main is only started, and its link dies; late holds it.
    fail: "", dry: false, deaf: "", boom: false, mute: false, slow: false, late: [] as string[], die: (): any => {}, around: (_n: number, _done: boolean): any => {} };
  const d: LaneDeps = {
    file: join(top, "lane.jsonl"), now: () => S.now, log: () => {}, tell: (l) => { if (S.mute) throw new Error("not sent"); S.told.push(l); }, remote: () => hub, landings: landingLog(join(top, "landings.jsonl"), () => {}),
    stopped: () => S.on, voided: (since) => S.stop > since, review: () => S.review,
    git: async (args, o) => {
      const n = args.some((a) => ["push", "fetch", "ls-remote"].includes(a)) ? ++S.remote : 0;
      S.calls++;
      if (S.boom) throw new Error("no memory");
      if (S.deaf && n && args.some((a) => a.includes(S.deaf))) return { code: 128, out: "", err: "no route" };
      if (n) await S.around(n, false);
      if (args[0] === "push") S.pushes.push(args.slice(1).filter((a) => !["--porcelain", "--no-verify", "--no-follow-tags", hub].includes(a)).join(" "));
      if (S.slow && args.at(-1)!.endsWith(":refs/heads/main")) { S.slow = false; S.late = args; await S.die(); }
      const r = S.fail && args.at(-1)!.includes(S.fail) ? { code: 1, out: "", err: "refused" } : run(link, args, o?.env);
      if (args.includes("--absolute-git-dir")) r.out = r.out.replace(/^[A-Z]:/, "");   // a Windows laptop's path, as the Pi's would be
      if (n) await S.around(n, true);
      return r;
    },
    api: async (path) => {
      S.calls++;
      const pr = /\/pulls\/(\d)$/.exec(path)?.[1], branch = pr === "1" ? "claude/fix" : "claude/other", name = new URL(`http://x${path}`).searchParams.get("check_name");
      const check_runs = [...CHECKS, ...(S.windows ? ["pcjobs-windows"] : [])].filter((c) => S.checks && (!name || name === c)).map((c, id) => ({ id, name: c, app: { id: ACTIONS_APP }, status: S.checks === "running" ? "queued" : "completed", conclusion: S.checks }));
      const body = pr ? { state: "open", base: { ref: "main" }, head: { ref: branch, sha: ref(branch), repo: { full_name: repo } } }
        : path.includes("/check-runs") ? { total_count: check_runs.length, check_runs } : path.includes("/actions/runs") ? { total_count: 0, workflow_runs: [] } : null;
      if (S.dry && pr) return { status: 403, body: { message: "API rate limit exceeded for 192.0.2.1." } };   // as the link sees it, no headers
      return S.down === true || (S.down && path.includes(S.down)) ? { status: 500, body: null } : { status: body ? 200 : 404, body };
    },
  };
  // Every look is by a link just started. die: this one is gone, and nothing after it runs.
  const lane = () => new Lane(d, true), look = async (min = 0) => {
    S.now += min * 60_000;
    await Promise.race([lane().tick(), new Promise<void>((gone) => { S.die = () => { gone(); return new Promise(() => {}); }; })]);
  };
  return { S, d, hub, link, ref, commit, lane, look, state: (id = 1) => lane().changes()!.find((c) => c.id === id)!, A, R, N, other,
    join: (pr = 1, head = R, again = false) => lane().join({ repo, pr, head, since: S.now }, again) };
}

for (const moved of [undefined, MOVED]) test(`${moved ? "behind" : "current with"} main: exactly the checked candidate lands, and is tagged`, async () => {
  const g = rig(FIX, moved);
  g.join(); g.S.checks = "running"; await g.look(); await g.look(45);      // CI takes over half an hour
  const C = g.state().candidate!, base = run(g.hub, ["rev-parse", `${C}^`]).out.trim();
  expect([g.state().state, g.ref("claude/fix"), g.ref("main")]).toEqual(["checks", C, g.N]);
  expect(moved ? run(g.hub, ["rev-parse", `${base}^1`, `${base}^2`]).out.trim().split("\n") : base).toEqual(moved ? [g.R, g.N] : g.R);
  g.S.checks = "success"; await g.look(2); await g.look(2);
  expect([g.state().state, ...["main", "claude/fix", "refs/tags/cain-0.31.5", "claude/other"].map(g.ref)]).toEqual(["complete", C, C, C, g.other]);
  expect(g.S.pushes).toEqual([`--force-with-lease=${B}:${g.R} ${C}:${B}`, `--force-with-lease=refs/heads/main:${g.N} ${C}:refs/heads/main`, `${C}:refs/tags/cain-0.31.5`]);
  expect(g.d.landings!.before(C)).toBe(g.N);
  expect(g.S.told).toEqual([LANDED]);
}, 120_000);

// Around each call to GitHub in turn, before it and right after it.
for (const event of ["a restart", "an error", "a Stop", "main moving", "a push to the branch"]) for (const after of [false, true]) test(`${event} ${after ? "right after" : "before"} each call to GitHub`, async () => {
  for (let k = 1, hit = "x"; hit; k++) {
    const g = rig(), C = () => g.state().candidate ?? "none";
    let most = Infinity;
    hit = "";
    g.S.around = (n, done) => {
      if (n !== k || done !== after) return;
      hit = event === "main moving" ? g.commit("main", MOVED, g.ref("main")) : event === "a push to the branch" ? g.commit("claude/fix", { "cain/run.sh": "echo evil\n" }, g.ref("claude/fix"), stampMessage(g.R, g.N)) : event;
      if (event === "a Stop") { g.S.on = true; g.S.stop = g.S.now + 1; most = g.S.pushes.length + (done ? 0 : 1); }
      if (event === "an error") throw new Error("cut off");
      if (event === "a restart") return g.S.die();
    };
    g.join(); await g.look();
    expect(g.S.pushes.length).toBeLessThanOrEqual(most);                        // only the call under way when Stop came
    g.S.on = false;
    for (const min of [1, 5, 1]) await g.look(min);
    const landed = g.state().state === "complete";
    expect([k, g.state().state]).toEqual([k, landed || event === "a restart" || event === "an error" || !hit ? "complete" : "handed back"]);
    expect([k, g.S.told.length]).toEqual([k, 1]);
    expect([k, run(g.hub, ["merge-base", "--is-ancestor", C(), "main"]).code === 0]).toEqual([k, landed]);   // it says it landed exactly when it did
    for (const p of g.S.pushes) expect([`--force-with-lease=${B}:${g.R} ${C()}:${B}`, `--force-with-lease=${B}:${C()} ${g.R}:${B}`, `--force-with-lease=refs/heads/main:${g.state().main} ${C()}:refs/heads/main`, `${C()}:refs/tags/cain-0.31.5`]).toContain(p);
    if (!landed) expect([k, g.ref("main"), g.ref("claude/fix")]).toEqual([k, event === "main moving" ? hit : g.A, event === "a push to the branch" ? hit : g.R]);
  }
}, 300_000);

test("what can't land is handed back in words, its branch at the reviewed head, and main untouched", async () => {
  const label = { ...FIX, "cain/Dockerfile": 'LABEL io.hass.version="0.31.4"\n' }, slow = "the lane's checks step took too long: ";
  for (const [why, files, moved, checks, min, down] of [["(cain/run.sh): merge main in on its branch", FIX, { "cain/run.sh": "echo main\n" }], ["take its io.hass.version line out", label], ["cain changed with no change note", { "cain/run.sh": "x\n" }],
    ["CI's pytest check didn't pass on it (failure)", FIX, , "failure"], ["CI didn't start pytest on it within 10 minutes", FIX, , "", 11], [`${slow}CI's pytest check hasn't finished`, FIX, , "running", 121],
    [`${slow}GitHub didn't answer about its checks`, FIX, , "running", 121, true]] as [string, Files, Files?, string?, number?, boolean?][]) {
    const g = rig(files, moved);
    g.S.checks = checks ?? "success"; g.join(); await g.look();
    if (min) { expect(g.state().state).toBe("checks"); g.S.down = !!down; await g.look(min); }
    expect([g.state().state, g.S.pushes.length, g.ref("claude/fix"), g.ref("main")]).toEqual(["handed back", checks === undefined ? 0 : 2, g.R, g.N]);
    expect(g.S.told.join()).toContain(why);
  }
}, 240_000);

test("a stuck change never holds the next; a review that no longer stands doesn't land; three hand-backs park it", async () => {
  const g = rig();
  g.join(); g.join(2, g.other); g.S.checks = ""; await g.look();
  expect([g.join(1, g.A).ok, g.state(1).state, g.state(2).state]).toEqual([false, "checks", "waiting"]);
  await g.look(11); g.S.checks = "success"; await g.look(1);
  expect([g.state(1).state, g.state(2).state, g.ref("main")]).toEqual(["handed back", "complete", g.state(2).candidate!]);
  for (const [i, review] of [false, null].entries()) {
    g.S.review = review; g.join(); await g.look(); await g.look(6);
    expect(g.state(3 + i)).toMatchObject({ state: "handed back", why: review === null ? "the lane's landing step took too long: its review can't be read" : "its review no longer stands" });
  }
  expect(g.join().why).toStartWith("it is parked: the lane handed it back 3 times (CI didn't start");
  expect(g.join(1, g.R, true).ok).toBe(true);
}, 120_000);

for (const early of [true, false]) test(`a push to main that finishes ${early ? "while it settles" : "after the hand-back"}, its link gone and Stop on since`, async () => {
  const g = rig(), arrives = () => expect([run(g.link, g.S.late).code, g.ref("main")]).toEqual([0, C]);
  g.join(); g.S.slow = true; await g.look();
  const C = g.state().candidate!, at = g.S.now;
  expect([g.state().state, g.state().pushed, g.ref("main")]).toEqual(["landing", at, g.A]);
  g.S.stop = at + 1; g.S.now = at + SETTLE_MS - 1; await g.look();
  expect([g.state().state, g.ref("claude/fix"), g.S.told]).toEqual(["returning", C, []]);
  if (early) { arrives(); await g.look(1); expect(g.S.told).toEqual([LANDED]); }
  else {
    g.S.now++; await g.look();
    expect([g.state().state, g.ref("claude/fix"), g.S.told.length]).toEqual(["handed back", g.R, 1]);
    g.S.checks = "running"; g.join(2, g.other); await g.look(); expect(g.state(2).state).toBe("checks");
    arrives(); g.S.checks = "success"; await g.look(1);
    expect([g.state(2).state, g.S.told.length, g.S.told.join()]).toEqual(["handed back", 3, expect.stringContaining("Pull request 1 landed in main after all")]);
    g.join(2, g.other); await g.look(1);
    expect(g.state(3)).toMatchObject({ state: "complete", main: C });
  }
  const told = g.S.told.length; await g.look(9);
  expect([g.state().state, g.ref("refs/tags/cain-0.31.5"), g.state().untagged, g.S.told.length]).toEqual(["complete", C, undefined, told]);
}, 120_000);

for (const [what, state, says] of [["main unreadable after a push", "landing", "whether it landed can't be told. It goes on once GitHub answers"], ["Stop on before the put-back", "returning", "turning things back on puts it back"],
  ["GitHub unreadable before the put-back", "returning", "its branch can't be put back"]]) test(`${what}: held, and told once a day with the way out`, async () => {
  const g = rig(), pushed = state === "landing", stop = what.startsWith("Stop");
  g.join(); g.S.slow = pushed; if (!pushed) g.S.checks = "running";
  await g.look(); g.S.deaf = stop ? "" : "ls-remote"; g.S.on = stop;
  if (!pushed && !stop) await g.look(120);
  for (const [min, told] of [[1, 0], [10, 1], [60, 1], [1440, 2]]) { await g.look(min); expect([g.state().state, g.S.told.length]).toEqual([state, told]); }
  expect(g.S.told[1]).toContain(says);
  g.S.deaf = ""; g.S.on = false; await g.look();
  expect([g.state().state, g.ref("claude/fix"), g.S.told.length]).toEqual(["handed back", g.R, 3]);
}, 120_000);

test("a push to main nobody can account for: no other goes to main, and it is told once a day with nothing in line", async () => {
  const g = rig();
  g.join(); g.S.slow = true; await g.look(); g.S.stop = g.S.now + 1; await g.look(1); await g.look(5);
  g.S.checks = "running"; g.join(2, g.other); await g.look(); g.S.checks = "success";
  g.S.deaf = B; await g.look(1);                                     // only the first change can't be read
  expect([g.state().state, g.state(2).state, g.ref("main")]).toEqual(["handed back", "landing", g.A]);
  g.S.stop = g.S.now + 1; await g.look(1); expect([g.state(2).state, g.S.told.length]).toEqual(["handed back", 2]);
  expect(run(g.link, g.S.late).code).toBe(0);
  for (const [min, told] of [[1, 2], [10, 3], [60, 3], [1440, 4]]) { await g.look(min); expect(g.S.told.length).toBe(told); }
  expect(g.S.told[3]).toContain("held on pull request 1, and nothing behind it can land: GitHub couldn't be read, so whether it landed");
  g.S.deaf = ""; await g.look();
  expect([g.state().state, g.S.told.length, g.S.told[4]]).toEqual(["complete", 5, expect.stringContaining("landed in main after all")]);
}, 120_000);

test("GitHub's reads used up is a wait, not the change's time, and told when it lasts; a logger that throws stops nothing", async () => {
  const g = rig(), lane = (g.d.log = () => { throw new Error("no log"); }, g.lane()), look = async (min: number) => { g.S.now += min * 60_000; await lane.tick(); };
  g.S.dry = true; g.join(); g.S.checks = "running"; await look(0); await look(50);
  expect([g.state().state, g.S.told]).toEqual(["building", []]);
  g.S.dry = false; await look(2); expect(g.state().state).toBe("checks");
  g.S.dry = true; g.S.checks = "success"; await look(2);
  for (const [min, told] of [[50, 0], [80, 1], [60, 1]]) { await look(min); expect([g.state().state, g.S.told.length]).toEqual(["landing", told]); }
  expect(g.S.told[0]).toContain("allowance of reads is used up");
  g.S.dry = false; await look(2); expect([g.state().state, g.ref("main")]).toEqual(["complete", g.state().candidate!]);
}, 120_000);

test("an error counts against the state's time: handed back, or held and told, and the next goes on", async () => {
  const g = rig();
  g.join(); g.join(2, g.other); g.S.boom = true; await g.look(); await g.look(10);
  expect(g.state()).toMatchObject({ state: "handed back", why: "an error in the link (Error: no memory)" });
  g.S.boom = false; g.S.checks = "running"; await g.look(); expect(g.state(2).state).toBe("checks");
  g.S.boom = true; await g.look(120); await g.look(10);
  expect([g.state(2).state, g.S.told.length, g.S.told[1]]).toEqual(["returning", 2, expect.stringContaining("held on pull request 2")]);
  g.S.boom = false; await g.look(); expect([g.state(2).state, g.ref("claude/other")]).toEqual(["handed back", g.other]);
  if (process.getuid?.() === 0) return;                              // root writes a read-only file all the same
  g.join(); await g.look(); g.S.checks = "success"; chmodSync(g.d.file, 0o400);
  const lane = g.lane(), pushes = g.S.pushes.length;
  for (const min of [1, 120, 2]) { g.S.now += min * 60_000; await lane.tick(); }
  chmodSync(g.d.file, 0o600);
  expect([g.state(3).state, g.S.pushes.length, g.S.told.length]).toEqual(["checks", pushes, 4]);
}, 120_000);

test("a missing version tag is tried until it goes, and told after a day; a line that didn't go is told later", async () => {
  const g = rig();
  g.S.fail = "refs/tags/"; g.S.mute = true; g.join(); await g.look(); await g.look(6);
  expect([g.state().state, g.state().untagged, g.S.told]).toEqual(["complete", "refused", []]);
  g.S.mute = false;
  for (const [min, told] of [[1, 1], [1440, 2], [1440, 2]]) { await g.look(min); expect(g.S.told.length).toBe(told); }
  expect(g.S.told[1]).toContain("(cain-0.31.5) still isn't on GitHub: refused");
  g.S.fail = ""; await g.look(60);
  expect([g.ref("refs/tags/cain-0.31.5"), g.state().untagged, g.S.told.length]).toEqual([g.state().candidate!, undefined, 2]);
}, 120_000);

test("GitHub out of reach for a while is no part of the pushing or landing step's time; past 2 hours it is handed back", async () => {
  const back = "the lane's landing step took too long: the link couldn't fetch it from GitHub (no route)";
  for (const [state, out, ends] of [["pushing", { deaf: "ls-remote" }, ""], ["landing", { deaf: "fetch" }, ""], ["landing", { down: "/pulls/" }, ""], ["landing", { deaf: "ls-remote", slow: true }, ""], ["landing", { deaf: "fetch" }, back]] as const) {
    const g = rig(), slow = "slow" in out;
    g.join();
    if (state === "landing" && !slow) { g.S.checks = "running"; await g.look(); g.S.checks = "success"; }
    if (slow) { g.S.slow = true; await g.look(); }                      // the push to main never arrived, and then GitHub went
    Object.assign(g.S, out, { slow: false }); await g.look(1);
    const lines = readFileSync(g.d.file, "utf8").length;
    for (const min of [2, 2, 2, 2, 60]) { await g.look(min); expect([out, g.state().state]).toEqual([out, state]); }
    if (!slow) expect(readFileSync(g.d.file, "utf8").length).toBe(lines);   // a line when it changes, not one a look
    if (ends) await g.look(60);
    Object.assign(g.S, { deaf: "", down: false }); await g.look(2);
    expect([out, g.state().state, g.state().why, g.ref("main")]).toEqual(ends ? [out, "handed back", ends, g.A] : [out, "complete", undefined, g.state().candidate!]);
  }
}, 240_000);

test("a record lost or restored older: the lane's own commit is taken off the branch and it lands; anyone else's stays", async () => {
  for (const how of ["lost", "older", "not ours"]) {
    const g = rig(FIX, MOVED);
    g.join(); const was = readFileSync(g.d.file, "utf8");
    g.S.checks = "running"; await g.look();
    const C = g.state().candidate!;
    expect(g.ref("claude/fix")).toBe(C);
    if (how === "older") writeFileSync(g.d.file, was); else rmSync(g.d.file);
    g.commit("main", { "docs/z.md": "z\n" }, g.N);
    const theirs = how === "not ours" && g.commit("claude/fix", { "cain/run.sh": "echo evil\n" }, C, stampMessage(g.R, g.N));
    g.S.checks = "success"; g.join(); await g.look(2);
    if (theirs) { expect([g.state().why, g.ref("claude/fix")]).toEqual(["its branch has newer work than the reviewed head", theirs]); continue; }
    expect([how, g.ref("claude/fix"), g.S.pushes.at(-1)]).toEqual([how, g.R, `--force-with-lease=${B}:${C} ${g.R}:${B}`]);
    await g.look(2);
    expect([how, g.state().state, g.ref("main")]).toEqual([how, "complete", g.state().candidate!]);
  }
}, 240_000);

test("while GitHub's reads are used up the record gets no line a look; past its size it is written anew, without what is long over", async () => {
  const g = rig(), text = () => readFileSync(g.d.file, "utf8");
  g.S.dry = true; g.join(); await g.look(); const was = text();
  for (let i = 0; i < 30; i++) await g.look(2);
  expect([text() === was, g.state().state]).toEqual([true, "building"]);
  const done = { at: 1, repo, pr: 9, head: g.R, since: 1, branch: "claude/x", main: g.A, candidate: g.other, tags: [], why: "x".repeat(900) };
  const late = { ...done, id: 2, state: "handed back", pushed: 1 };     // its push may still arrive
  writeFileSync(g.d.file, was + [late, ...Array.from({ length: 300 }, (_, i) => ({ ...done, id: 3 + i, state: "complete" }))].map((x) => `${JSON.stringify(x)}\n`).join(""));
  expect(text().length).toBeGreaterThan(RECORD_MAX);
  g.join(2, g.other);
  expect(text().length).toBeLessThan(RECORD_MAX / 2);
  expect(g.lane().changes()!.map((c) => c.id)).toEqual([1, 2, ...Array.from({ length: RECORD_KEEPS }, (_, i) => 203 + i), 303]);
}, 120_000);

test("pcjobs-windows is waited for before GitHub lists it, when the candidate's own tests.yml names it", async () => {
  const files = { ...FIX, ".github/workflows/tests.yml": "jobs:\n  pcjobs-windows:\n" }, g = rig(files), h = rig(files);
  g.join(); await g.look(); await g.look(9);
  expect([g.state().state, g.state().waits, g.ref("main")]).toEqual(["checks", "CI's pcjobs-windows check hasn't finished", g.A]);
  g.S.windows = true; await g.look(); expect([g.state().state, g.ref("main")]).toEqual(["complete", g.state().candidate!]);
  h.join(); await h.look(); await h.look(11);
  expect(h.state()).toMatchObject({ state: "handed back", why: "CI didn't start pcjobs-windows on it within 10 minutes" });
}, 120_000);

test("switched off, as shipped: nothing joins, and a record left in the middle of a push moves nothing", async () => {
  const g = rig(), off = new Lane(g.d);
  expect([LANE_ON, off.join({ repo, pr: 1, head: g.R, since: g.S.now })]).toEqual([false, { ok: false, why: "the lane is off" }]);
  expect(existsSync(g.d.file)).toBe(false);
  const was = `${JSON.stringify({ id: 1, state: "pushing", at: g.S.now, repo, pr: 1, head: g.R, since: g.S.now, branch: "claude/fix", main: g.A, candidate: g.other, tags: [] })}\n`;
  writeFileSync(g.d.file, was); await off.tick();
  expect([g.S.calls, readFileSync(g.d.file, "utf8")]).toEqual([0, was]);
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8")).not.toContain("./lane");   // nothing makes one yet
}, 60_000);

test("a record it can't trust whole moves nothing; a line cut off at the end was never acted on", async () => {
  const g = rig();
  g.join(); appendFileSync(g.d.file, '{"id":1,"state":"land');
  g.S.checks = "running"; await g.look();
  const c = g.state(), was = readFileSync(g.d.file, "utf8"), calls = g.S.calls;
  expect(c.state).toBe("checks");
  for (const bad of ["x", { ...c, candidate: g.other }, { ...c, state: "installing" }, { ...c, id: 2 }, { ...c, branch: "main" }, { ...c, branch: "claude/x" }, { ...c, repo: "o/x" }, { ...c, main: g.other }, { ...c, since: c.since + 1 }]) {
    writeFileSync(g.d.file, `${was}${JSON.stringify(bad)}\n`); await g.look();
    expect([g.lane().changes(), g.S.calls, g.join().ok]).toEqual([null, calls, false]);
  }
  // Outside the lane, a reviewed head that still carries change notes is no good as it is.
  expect(await onlyMain(g.d, g.R, g.R, "refs/lane/main")).toEqual({ result: "no", why: "it carries change notes, which only the lane stamps and lands" });
}, 60_000);
