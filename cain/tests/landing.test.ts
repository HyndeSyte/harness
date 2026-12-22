// The one way into main (link/landing.ts): his Ship taps and the lane taking turns, on real git; and the lane's switch.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GO_MS, LandingPath, laneReady, laneSwitch, NOTHING_INSTALLED, OPEN_MS, reviewStands, SCOPE, type PathDeps } from "../rootfs/opt/cain/link/landing";
import { STOP } from "../rootfs/opt/cain/link/lane";
import { EXPIRED_TAP, LANE_ON_TEXT, siteChoices } from "../rootfs/opt/cain/link/core";
import { ACTIONS_APP, CHECKS, landingLog } from "../rootfs/opt/cain/link/merge";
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
  const S = { now: 1.8e12, stop: { stopped: false, at: null as number | null }, review: true as boolean | null, checks: "success", ships: [] as string[], told: [] as string[], busy: 0, most: 0, mains: [] as string[] };
  const ref = (r: string) => run(hub, ["rev-parse", "--verify", "--quiet", r]).out.trim(), sw = laneSwitch(join(top, "sw.json"), () => S.now);
  if (on) sw.set(true);
  const d: PathDeps = { file: join(top, "lane.jsonl"), now: () => S.now, log: () => {}, sw, cut: true, stop: () => S.stop, review: () => S.review, tell: (l) => { S.told.push(l); }, ships: () => S.ships,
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
    tap: (pr = 1, head = pr === 1 ? doc : app, since = tapped) => path.tap({ repo, pr, head, tapped: since }, stopped),
    look: async (min = 2) => { S.now += min * 60_000; await path.tick(); }, record: () => readFileSync(d.file, "utf8") };
}
const waits = (why: string) => ({ ok: false, why, again: true });

test("a document on his tap: brought up to main, checked again, landed by the lane, recorded first and told; it is never landed twice", async () => {
  const g = rig(); g.S.checks = "running";
  expect(await g.tap()).toEqual(waits("it is in line behind another change"));
  await g.path.settled();
  expect(await g.tap()).toEqual(waits("its checks are running on the version that lands"));
  expect([g.ref("main"), await g.path.landed({ repo, pr: 1, head: g.doc }, async () => false)]).toEqual([g.N, null]);
  const C = g.ref("claude/doc"); expect(C).not.toBe(g.doc);
  g.S.checks = "success"; await g.look();
  expect(await g.tap()).toEqual({ ok: true, already: false, lane: true });
  expect([g.ref("main"), g.S.mains, g.S.told.length]).toEqual([C, [C], 1]);
  expect(g.d.git.landings!.before(C)).toBe(g.N);
  expect(await g.path.landed({ repo, pr: 1, head: g.doc }, async () => false)).toBe("lane");
}, 180_000);

test("a tap and the lane at the same moment: one after the other, never two git calls at once; a Ship never waits for the lane", async () => {
  const g = rig(); g.S.checks = "running"; await g.tap(); await g.path.settled();
  g.S.checks = "success";
  const [, two] = await Promise.all([g.path.tick(), g.tap(2)]);
  expect([g.S.most, g.S.mains.length]).toEqual([1, 1]);
  expect(two.ok).toBe(false);                                         // main moved under it: judged on main as the lane left it
  const h = rig(false); h.S.checks = "running"; await h.tap(); await h.path.settled(); h.S.checks = "success";
  const [one] = await Promise.all([h.tap(2), h.path.tick()]);
  expect([one, h.S.mains, h.S.most]).toEqual([{ ok: true, already: false }, [h.app], 1]);
  await h.look(); expect([(await h.tap() as any).ok, h.ref("claude/doc"), h.S.mains]).toEqual([false, h.doc, [h.app]]);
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

test("main says what landed, not the lane's record: landed and its record lost, a tap finds it there; unreadable, a Ship lands as before", async () => {
  for (const on of [true, false]) {
    const g = rig(false); g.S.checks = "running"; await g.tap(); await g.path.settled(); g.S.checks = "success"; await g.look();
    const C = g.ref("main"); expect(g.S.mains).toEqual([C]);
    rmSync(g.d.file); g.sw.set(on); g.restart();
    expect([await g.tap(1, g.doc, g.S.now), g.S.mains]).toEqual([{ ok: true, already: true }, [C]]);
  }
  const h = rig(false); writeFileSync(h.d.file, "x\n");
  expect([await h.tap(2), h.S.mains]).toEqual([{ ok: true, already: false }, [h.app]]);
}, 180_000);

test("a Ship tap's 2 hours are looked at right before the push to main", async () => {
  const g = rig(false, false), api = g.d.git.api; g.S.now += GO_MS - 1;
  g.d.git.api = async (path) => { g.S.now++; return api(path); };
  expect([await g.tap(2), g.S.mains]).toEqual([{ ok: false, why: "it couldn't land within 2 hours of the tap", again: false }, []]);
}, 60_000);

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

test("while another Ship is open the lane starts nothing and pushes nothing to main, looked at right before the push; a tap lands as before", async () => {
  const g = rig(false); g.S.ships = [g.app]; expect([await g.tap(), g.S.mains]).toEqual([{ ok: true, already: false }, [g.doc]]);
  expect(() => g.record()).toThrow();
  for (const when of ["before", "midway"]) {
    const h = rig(false); h.S.checks = "running"; await h.tap(); await h.path.settled(); h.S.checks = "success"; h.S.ships = [h.doc];
    const api = h.d.git.api; let n = 0;                                // the lane's own tap is no other Ship
    if (when === "before") h.S.ships.push(h.app); else h.d.git.api = async (path) => { if (++n === 2) h.S.ships.push(h.app); return api(path); };
    h.restart();
    await h.look(); await h.look();
    expect([when, h.S.mains, h.record().includes('"waits":"another Ship is open"')]).toEqual([when, [], true]);
    h.S.ships = [h.doc]; await h.look(); expect([when, h.S.mains.length, (await h.tap()).ok]).toEqual([when, 1, true]);
  }
}, 180_000);

test("a review stands only for that very head, the newest one, from both outside seats themselves", () => {
  const r = (line: string, head = "h", t = "2026-01-01T00:00:00Z", more = {}) => ({ id: t, line, finished_at: t, pr: at(1), head, ...more }) as any, ok = "Reviewed: OpenAI, approve with changes; Gemini, approve.";
  const is = (...l: any[]) => reviewStands(l, repo, 1, "h");
  expect([is(r(ok)), is(), is(r(ok, "other")), is(r(ok), r(ok, "other", "2026-01-02T00:00:00Z")), is(r(ok, "h", undefined, { cut: {} })), is(r("Reviewed: OpenAI, approve; Gemini, reject.")),
    is(r("Reviewed: OpenAI, approve; Claude standing in for Gemini, approve.")), is(r("Reviewed: OpenAI, approve.")), reviewStands([r(ok)], repo, 2, "h"), reviewStands(null, repo, 1, "h")])
    .toEqual([true, false, false, false, false, false, false, false, false, null]);
});

test("the switch: off unless his own tap turned it on for what this release does", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "landing-test-")), "sw.json"), sw = laneSwitch(file, () => 5);
  expect(sw.on()).toBe(false);
  for (const bad of ["", "{", "null", "true", '{"on":true}', `{"on":"true","scope":${SCOPE}}`, `{"on":true,"scope":${SCOPE + 1}}`]) { writeFileSync(file, bad); expect([bad, sw.on()]).toEqual([bad, false]); }
  sw.set(false);
  const r = linkRig({ extra: { laneSwitch: { ...sw, ready: async () => null } } }), press = (id: string, over = {}) => r.tap(r.msg(id), r.ids(id)[0], over);
  await expect(r.link.laneCard("yes")).rejects.toThrow("on or off");
  expect((await r.link.laneCard("off")).said).toBe("The lane is off already.");
  const id = (await r.link.laneCard("on")).message!;
  expect([r.msg(id).content, r.buttons(id), sw.on(), siteChoices(r.state(), id, r.t.now)]).toEqual([LANE_ON_TEXT, ["Turn the lane on"], false, null]);
  await press(id, { user: { id: "999" } }); await press(id, { guild_id: "1" }); expect(sw.on()).toBe(false);
  r.stop.stopped = true; await press(id); expect(sw.on()).toBe(false); r.stop.stopped = false;
  await press(id); expect([sw.on(), r.buttons(id), r.relayed.at(-1)]).toEqual([true, [], expect.stringContaining("the landing lane is on")]);
  r.stop.stopped = true;                                              // off works while stopped
  const off = (await r.link.laneCard("off")).message!; await press(off); expect(sw.on()).toBe(false);
  await press(id); expect(sw.on()).toBe(false);                       // the old card is used up
});

test("the card to turn it on: not while main can't take what the lane lands, read again at the tap; only for what it described; and it expires", async () => {
  let on = false, why: string | null = "main says no";
  const r = linkRig({ extra: { laneSwitch: { on: () => on, set: (x: boolean) => { on = x; }, ready: async () => { if (why === "x") throw new Error("no memory"); return why; } } } });
  const press = (id: string) => r.tap(r.msg(id), r.ids(id)[0]), card = async () => { r.t.now += 1000; return (await r.link.laneCard("on")).message!; };
  expect([await r.link.laneCard("on"), r.posts()]).toEqual([{ status: "refused", said: expect.stringContaining("main says no") }, 0]);
  why = "x"; expect((await r.link.laneCard("on")).said).toContain("can't be told (no memory)");
  why = null; const id = await card();
  why = "main changed"; await press(id);
  expect([on, r.buttons(id), r.relayed.at(-1)]).toEqual([false, ["Turn the lane on"], expect.stringContaining("main changed")]);
  why = null; const s = r.state(); s.messages[id].laneScope = SCOPE - 1; r.setState(s);          // a release since lets it do more
  const next = await card(); expect(next).not.toBe(id);
  const t = r.state(); Object.assign(t.messages[next], { laneScope: SCOPE - 1 }); r.setState(t); await press(next);
  expect([on, r.relayed.at(-1), r.ephemerals().at(-1).content]).toEqual([false, expect.stringContaining("show him a new card"), expect.stringContaining("needs a new card")]);
  const old = await card(); r.t.now += 25 * 60 * MIN; await press(old);
  expect([on, r.ephemerals().at(-1).content]).toEqual([false, EXPIRED_TAP]);
  // Two asks at once: one card. A tap while a card is being made waits, and counts on the card that is up.
  r.t.now += 1000; const two = await Promise.all([r.link.laneCard("on"), r.link.laneCard("on")]);
  expect([two.map((x) => x.status), two[0].message === two[1].message]).toEqual([["posted", "open"], true]);
  await Promise.all([press(two[0].message!), press(two[0].message!)]); expect([on, r.relayed.filter((l) => l.includes("lane is on")).length]).toEqual([true, 1]);
});

test("main is ready for the lane only with the note form on and its whole history fetched for the pr check, by its own files", async () => {
  const g = rig(false), real = (p: string) => readFileSync(join(import.meta.dir, "../..", p), "utf8").replaceAll("\r", ""), PY = ".github/scripts/check_pr.py", YML = ".github/workflows/pr.yml";
  const py = (v: string) => { const s = real(PY).replace(/^NOTE_FORM_ON = (?:True|False)$/m, `NOTE_FORM_ON = ${v}`); expect(s).toContain(`\nNOTE_FORM_ON = ${v}\n`); return s; };
  const bare = real(YML).replace(/^ +fetch-depth: .*\n/m, ""), whole = bare.replace(/^( +)persist-credentials: false$/m, "$&\n$1fetch-depth: 0"), NOTE = "NOTE_FORM_ON = True", DEPTH = "fetch-depth: 0";
  expect(whole).not.toBe(bare);
  let from = g.A;
  const says = async (files: Files) => { from = commit(g.top, "main", files, from); return laneReady(g.d.git, repo); };
  expect(await laneReady(g.d.git, repo)).toContain(NOTE);                // neither file there
  expect(await says({ [PY]: py("False"), [YML]: whole })).toContain(NOTE);
  expect(await says({ [PY]: `${py("True")}NOTE_FORM_ON = False\n` })).toContain(NOTE);
  expect(await says({ [PY]: py("True"), [YML]: bare })).toContain(DEPTH);
  for (const bad of [whole.replace("fetch-depth: 0", "fetch-depth: 50"), whole.replace("fetch-depth: 0", "# fetch-depth: 0"), whole.replace("git fetch --no-tags", "git fetch --depth=1 --no-tags")]) expect(await says({ [YML]: bad })).toContain(DEPTH);
  // Another step's, or the checkout's own environment, is no depth of the checkout.
  for (const bad of [bare.replace(/^( +)persist-credentials: false$/m, "$&\n        env:\n$1fetch-depth: 0"), bare.replace(/^( +)python-version: .*$/m, "$&\n$1fetch-depth: 0")]) { expect(bad).not.toBe(bare); expect(await says({ [YML]: bad })).toContain(DEPTH); }
  expect(await says({ [YML]: whole })).toBeNull();
  // main moving (another look's fetch) between the two files: both are still read from the one commit.
  const later = commit(g.top, "main", { [YML]: bare }, from);
  run(join(g.top, "hub"), ["update-ref", "refs/heads/main", from]);
  const git: typeof g.d.git.git = async (args, o) => { const r = await g.d.git.git(args, o); if (args.at(-1)!.endsWith("check_pr.py")) { run(join(g.top, "link"), ["fetch", "--quiet", join(g.top, "work"), later]); run(join(g.top, "link"), ["update-ref", "refs/ship/ready", later]); } return r; };
  expect(await laneReady({ ...g.d.git, git }, repo)).toBeNull();
  expect(await laneReady({ ...g.d.git, git: async () => ({ code: 128, out: "", err: "no route" }) }, repo)).toContain("can't be read");
}, 60_000);

test("his card and Cain's line: the lane's landing gives no Ship token, and a Stop never denies what landed", async () => {
  const HEAD = "a".repeat(40), pr = "https://github.com/HyndeSyte/harness/pull/7";
  const go = async (answer: any, on = false, stop = false) => {
    const r = linkRig({ extra: { laneOn: () => on } }); r.github.answers.push(answer);
    const { message } = await r.link.ship({ text: "A page is clearer.", item: "none", pr, head: HEAD });
    if (stop) r.github.hold = true;
    const tap = r.tap(r.msg(message), r.ids(message)[0]);
    while (!r.github.landings.length) await Bun.sleep(1);
    if (stop) { r.t.now += 5; r.stop.stopped = true; r.stop.at = r.t.now; r.go(); }
    await tap; await r.link.whenLanded();
    return { r, now: () => r.msg(message).content as string, card: r.msg(message).content as string, said: r.relayed.join("\n") };
  };
  const lane = await go({ ok: true, already: false, lane: true });
  expect(lane.card).toContain("Nothing installs from it."); expect(lane.said).not.toContain("Ship token:"); expect(lane.r.link.openShips(OPEN_MS)).toEqual([]);
  const plain = await go({ ok: true, already: false }), open = () => plain.r.link.openShips(OPEN_MS);
  expect([plain.said.includes("Ship token:"), open()]).toEqual([true, [HEAD]]);   // open for as long as its token and its run may last
  plain.r.t.now += OPEN_MS - 1; expect(open()).toEqual([HEAD]); plain.r.t.now++; expect(open()).toEqual([]);
  // Stopped once the lane had begun landing it: his card says it waits for that, not that it lands by itself.
  const held = await go(waits("it is landing now"), true, true); expect(held.r.link.openShips(OPEN_MS)).toEqual([HEAD]);
  expect(held.card).toContain("Waiting: you stopped the lane. Nothing more is sent to main for it"); expect(held.card + held.said).not.toContain("by itself");
  const r = linkRig({ extra: { laneOn: () => true } }); r.github.answers.push(waits("it is landing now"), waits("its branch is being put back"));
  const { message } = await r.link.ship({ text: "A page is clearer.", item: "none", pr, head: HEAD });
  await r.tap(r.msg(message), r.ids(message)[0]); await r.link.whenLanded();
  expect(r.msg(message).content).toContain("Waiting: it is landing now. It lands by itself");
  r.t.now += 5; await r.tap(r.msg(message), "k:stop"); expect(r.msg(message).content).toContain("Waiting: you stopped the lane");
  // Then main is read, whatever became of the lane's record, before the card says how it ended.
  r.github.readable = false; r.t.now += 16 * MIN; await r.link.sweep(); await r.link.whenLanded(); expect(r.msg(message).content).toContain("Waiting: you stopped the lane");
  r.github.readable = true; r.github.main.push(HEAD); r.t.now += 16 * MIN; await r.link.sweep(); await r.link.whenLanded();
  expect([r.msg(message).content.includes("Shipped: it's in main"), r.github.landings.length]).toEqual([true, 1]);
  held.r.t.now += 16 * MIN; await held.r.link.sweep(); await held.r.link.whenLanded(); expect(held.now()).toContain("Stop came before it landed");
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
  expect(main).toMatch(/^  laneSwitch: \{ \.\.\.laneSw,/m);             // there without a deploy key or a timeout program too: off always works
  expect(readFileSync(join(import.meta.dir, "../config.yaml"), "utf8")).toContain('  - "link/lane-switch*"');
});
