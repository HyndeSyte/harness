// The changes waiting to ship (Cain 0.32.0, link/catchup.ts): their times kept durably, eager catch-ups when main
// moves (at most three at once, each one's result kept), the landing order (a change at its round cap before one it
// clashes with, the clash read with git before any landing), and a failed catch-up or a cap hold answered at once.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atCapOf, CATCHUPS_AT_ONCE, changeLog, changesOf, clashes, pruneClash, sizeOf, Waiting, type Clash, type Pull } from "../rootfs/opt/cain/link/catchup";
import { landingLog, type MergeDeps } from "../rootfs/opt/cain/link/merge";
import { emptyRounds } from "../rootfs/opt/cain/review/rounds";
import { MIN, PR, rig, SHA1, SHA2 } from "./link-rig";
import { runBounded } from "../rootfs/opt/cain/link/spawn";

// Review round 2, point 4: every key is the canonical address (owner and repository lower-cased).
const pr = (n: number) => `https://github.com/hyndesyte/harness/pull/${n}`;
const PRC = PR.toLowerCase();
const SHA3 = "3".repeat(40), SHA4 = "4".repeat(40);
const snap = (m: any) => JSON.parse(JSON.stringify(m));
function waitingAt(o: { now: { t: number }; cap?: string[]; clash?: Clash[] | null; pulls?: Record<string, Pull | null>; landed?: string[]; main?: { sha: string | null } }) {
  const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
  const log = changeLog(file, () => {});
  const w = new Waiting({ log, now: () => o.now.t, atCap: (p) => (o.cap ?? []).map((x) => x.toLowerCase()).includes(p.toLowerCase()),
    clashes: async () => { if (o.clash === null) throw new Error("git didn't answer"); return { found: o.clash ?? [], unread: [] }; },
    main: async () => (o.main ? o.main.sha : SHA4), inMain: async (h) => (o.landed ?? []).includes(h), pull: async (p: string) => (o.pulls ?? auto)[o.pulls ? p : p.toLowerCase()] ?? null });
  // Without pulls of its own, GitHub's head is the one each ready or ok end names (review round 1, point 4).
  const auto: Record<string, Pull> = {};
  const command = w.command.bind(w);
  w.command = async (b: any) => {
    if (!o.pulls && b?.head && (b.what === "ready" || (b.what === "end" && b.result === "ok"))) auto[String(b.pr).toLowerCase()] = { head: b.head, state: "open", merged: false, ...(b.branch ? { branch: b.branch } : {}) };
    // An end that names no run ends its newest start (review round 1, point 6, is tested with the run named).
    if (b?.what === "end" && b.run === undefined) b = { ...b, run: log.read().filter((l) => l.pr === b.pr && l.event === "start").pop()?.run };
    return command(b);
  };
  return { w, log, file };
}

describe("the times of each change, kept outside the link", () => {
  test("each line is appended and synced; a cut-off last line and a bad line are left out, never the rest", () => {
    const dir = mkdtempSync(join(tmpdir(), "changes-"));
    const file = join(dir, "changes.jsonl");
    const synced: string[] = [];
    const log = changeLog(file, (d) => synced.push(d));
    log.add({ at: "2026-12-20T10:00:00.000Z", event: "ready", pr: pr(6), head: SHA1 });
    expect(synced).toEqual([dir]);                                   // the folder synced when the file is new
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    appendFileSync(file, "not json\n");
    log.add({ at: "2026-12-20T10:20:00.000Z", event: "card", pr: pr(6), head: SHA1 });
    appendFileSync(file, '{"at":"2026-12-20T10:30:00.000Z","event":"tapp');   // cut off mid-write
    expect(log.read().map((l) => l.event)).toEqual(["ready", "card"]);
    log.add({ at: "2026-12-20T10:31:00.000Z", event: "tapped", pr: pr(6) });
    expect(readFileSync(file, "utf8")).not.toContain("tapp\"");         // the cut-off line was cut away first
    expect(log.read().map((l) => l.event)).toEqual(["ready", "card", "tapped"]);
  });

  test("show gives each change's times and how long each wait took", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now });
    await w.command({ what: "ready", pr: pr(6), head: SHA1, branch: "claude/six" });
    now.t += 20 * MIN; w.track("card", pr(6), { head: SHA1 });
    now.t += 3 * MIN; w.track("tapped", pr(6));
    now.t += 1 * MIN; await w.moved(pr(6), SHA1);
    now.t += 30 * MIN; await w.command({ what: "installed", pr: pr(6) });
    const c: any = w.show().changes[0];
    expect(c).toMatchObject({ pr: pr(6), waiting: false, minutes: { ready_to_card: 20, card_to_tap: 3, tap_to_landed: 1, landed_to_installed: 30 } });
  });
});

describe("eager catch-ups when main moves", () => {
  test("his Ship tap landing tells Cain to catch up every other waiting change at once, the one at its cap first", async () => {
    const now = { t: 0 };
    const { w, log } = waitingAt({ now, cap: [pr(8)] });
    const r = rig({ extra: { waiting: w } });
    now.t = r.t.now - 60 * MIN;
    await w.command({ what: "ready", pr: pr(7), head: SHA2, branch: "claude/seven" });
    now.t += MIN;
    await w.command({ what: "ready", pr: pr(8), head: SHA3, branch: "claude/eight" });
    now.t = r.t.now;
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    await r.tap(snap(r.msg(id)), r.ids(id)[0]);
    await r.link.whenLanded();
    const line = r.relayed.find((x) => x.startsWith("Main moved"))!;
    expect(line).toContain(`1. ${pr(8)} on claude/eight (at its review round cap) 2. ${pr(7)} on claude/seven`);
    expect(line).toContain(`up to ${CATCHUPS_AT_ONCE} Builds at once`);
    expect(line).not.toContain(`${PRC} on`);                          // the one that landed isn't caught up
    expect(log.read().filter((l) => l.pr === PRC).map((l) => l.event)).toEqual(["card", "tapped", "landed", "main"]);
  });

  test("at most three run at once; each end is kept with its result and names the next to start", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w, log } = waitingAt({ now });
    for (const n of [6, 7, 8, 9]) { await w.command({ what: "ready", pr: pr(n), head: SHA1, branch: `claude/c${n}` }); now.t += MIN; }
    await w.moved(pr(5), SHA4);
    now.t += MIN;
    for (const n of [6, 7, 8]) expect((await w.command({ what: "start", pr: pr(n) })).status).toBe("started");
    const fourth = await w.command({ what: "start", pr: pr(9) });
    expect(fourth.status).toBe("refused");
    expect(fourth.said).toContain("3 catch-ups run now");
    expect((await w.command({ what: "end", pr: pr(6), result: "ok" })).said).toContain("takes --head");
    now.t += 12 * MIN;
    const done = await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2 });
    expect(done.said).toContain(`Start the next catch-up now: ${pr(9)} on claude/c9`);
    expect((await w.command({ what: "start", pr: pr(9) })).status).toBe("started");
    const c6 = changesOf(log.read()).changes.get(pr(6))!;
    expect(c6).toMatchObject({ head: SHA2, run: { result: "ok" } });
    expect(c6.run!.end! - c6.run!.start).toBe(12 * MIN);
  });

  test("a failed catch-up and a cap hold are answered at once with the line for him and the next step", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now, cap: [pr(7)] });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    await w.command({ what: "start", pr: pr(6) });
    expect((await w.command({ what: "end", pr: pr(6), result: "failed" })).said).toContain("takes --why");
    const failed = await w.command({ what: "end", pr: pr(6), result: "failed", why: "main changed the same lines" });
    expect(failed.said).toContain("Tell him now, in one line, that #6 couldn't catch up with main (main changed the same lines)");
    expect(failed.said).toContain("a Build on its branch merges main by hand, then it gets a fix-only review round");
    await w.command({ what: "start", pr: pr(7) });
    expect((await w.command({ what: "end", pr: pr(7), result: "failed", why: "a clash" })).said).toContain("it is at its review round cap");
    const held = await w.command({ what: "held", pr: pr(7), why: "a serious finding left" });
    expect(held.said).toContain("Tell him now, in one line, that #7 is held at its review round cap (a serious finding left)");
    expect(w.show().changes.find((c: any) => c.pr === pr(7))).toMatchObject({ waiting: false });
  });
});

describe("the landing order", () => {
  test("at its cap counts the change's rounds against the cap and his grants", () => {
    const r = emptyRounds();
    const round = (id: string) => ({ id, at: `2026-12-20T1${id}:00:00.000Z`, kind: "full" as const, state: "answered" as const });
    r.changes["pr-6"] = { rounds: [round("1"), round("2"), round("3")] };
    r.changes["pr-7"] = { rounds: [round("1")] };
    expect(atCapOf(r, null, 3, pr(6))).toBe(true);
    expect(atCapOf(r, null, 3, pr(7))).toBe(false);
    expect(atCapOf(r, null, 3, pr(9))).toBe(false);
  });

  test("a Ship card waits while a clashing change at its cap waits; it goes once that one is dropped or held", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now, cap: [pr(7)], clash: [{ a: PRC, b: pr(7), paths: ["cain/rootfs/opt/cain/link/core.ts"] }] });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    const r = rig({ extra: { waiting: w } });
    await expect(r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })).rejects.toThrow(`${pr(7)} must land first`);
    await w.command({ what: "drop", pr: pr(7) });
    expect(((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).status).toBe("posted");
  });

  test("a clash read that fails never holds a card, and never in silence", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now, cap: [pr(7)], clash: null });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    const r = rig({ extra: { waiting: w } });
    const a = (await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any;
    expect(a.status).toBe("posted");
    expect(a.said).toContain("The landing order was not checked (the read with git failed (Error: git didn't answer))");
    expect(r.logs.some((l) => l.includes(`the landing order for ${PR} was not checked`))).toBe(true);
  });

  test("a clash read that runs past its time lets the card go, saying the order was not checked", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const w = new Waiting({ log: changeLog(file, () => {}), now: () => now.t, atCap: (p) => p === pr(7), clashes: () => new Promise(() => {}),
      pull: async () => ({ head: SHA2, state: "open", merged: false }) });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    const r = rig({ extra: { waiting: w, onlyMainMs: 30 } });
    const a = (await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any;
    expect(a.status).toBe("posted");
    expect(a.said).toContain("The landing order was not checked (the read ran past its time)");
    expect(r.logs.some((l) => l.includes("was not checked: the read ran past its time"))).toBe(true);
  });
});

// Real git, in a temp dir: the clashes among waiting changes, the release bookkeeping set aside.
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const run = (dir: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: { ...ENV, ...env }, encoding: "utf8" });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const ok = (dir: string, args: string[]) => { const r = run(dir, args); if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.err}`); return r.out.trim(); };

describe("clashes, read with git before landing", () => {
  test("two changes to the same lines clash; two version steps of one App and their CHANGELOGs don't", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clash-"));
    ok(dir, ["init", "--quiet", "-b", "main"]);
    ok(dir, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    const put = (f: string, s: string) => { spawnSync("mkdir", ["-p", join(dir, f, "..")]); writeFileSync(join(dir, f), s); };
    const commit = () => { ok(dir, ["add", "-A"]); ok(dir, ["commit", "--quiet", "-m", "c"]); return ok(dir, ["rev-parse", "HEAD"]); };
    const cfg = (v: string, extra = "") => `name: Cain\nversion: "${v}"\nslug: cain\n${extra}`;
    const log = (v: string, s: string) => `# Changelog\n\n## ${v}\n\n- ${s}\n\n## 0.1.0\n\n- first\n`;
    put("cain/config.yaml", cfg("0.1.0")); put("cain/CHANGELOG.md", "# Changelog\n\n## 0.1.0\n\n- first\n");
    put("shared.txt", "one\ntwo\nthree\n"); put("a.txt", "a\n");
    commit();
    const branch = (name: string, f: () => void) => { ok(dir, ["checkout", "--quiet", "-b", name, "main"]); f(); return commit(); };
    const A = branch("a", () => { put("cain/config.yaml", cfg("0.2.0")); put("cain/CHANGELOG.md", log("0.2.0", "a")); put("shared.txt", "ONE\ntwo\nthree\n"); });
    const B = branch("b", () => { put("cain/config.yaml", cfg("0.2.0")); put("cain/CHANGELOG.md", log("0.2.0", "b")); put("shared.txt", "uno\ntwo\nthree\n"); });
    const C = branch("c", () => { put("cain/config.yaml", cfg("0.2.0")); put("cain/CHANGELOG.md", log("0.2.0", "c")); put("c.txt", "c\n"); });
    const D = branch("d", () => { put("cain/config.yaml", cfg("0.1.1", "arch: [aarch64]\n")); put("cain/CHANGELOG.md", log("0.1.1", "d")); });
    const E = branch("e", () => { put("cain/config.yaml", cfg("0.1.1", "arch: [amd64]\n")); put("cain/CHANGELOG.md", log("0.1.1", "e")); });
    const d: Pick<MergeDeps, "git" | "remote"> = { git: async (args, o) => run(dir, args, o?.env), remote: () => dir };
    const found = await clashes(d, "HyndeSyte/harness", [{ pr: pr(1), head: A }, { pr: pr(2), head: B }, { pr: pr(3), head: C }]);
    expect(found).toEqual({ found: [{ a: pr(1), b: pr(2), paths: ["shared.txt"] }], unread: [] });
    // A real change to config.yaml beyond the version line is a clash, not bookkeeping.
    expect(await clashes(d, "HyndeSyte/harness", [{ pr: pr(4), head: D }, { pr: pr(5), head: E }]))
      .toEqual({ found: [{ a: pr(4), b: pr(5), paths: ["cain/config.yaml"] }], unread: [] });
    // A copy that can't fetch them can't tell: each is named unread, never "no clash".
    const empty = mkdtempSync(join(tmpdir(), "empty-"));
    ok(empty, ["init", "--quiet"]);
    expect(await clashes({ git: async (args, o) => run(empty, args, o?.env), remote: () => mkdtempSync(join(tmpdir(), "not-a-repo-")) },
      "HyndeSyte/harness", [{ pr: pr(1), head: A }, { pr: pr(2), head: B }])).toEqual({ found: [], unread: ["#1 (its head couldn't be fetched)", "#2 (its head couldn't be fetched)"] });
    // Review round 1, point 3: one head that can't be fetched spoils nothing else, and a head of another repository is never fetched.
    const fetched: string[] = [];
    const watch: Pick<MergeDeps, "git" | "remote"> = { git: async (args, o) => { if (args.includes("fetch")) fetched.push(args[args.length - 1]); return run(dir, args, o?.env); }, remote: () => dir };
    const other = "https://github.com/someone/else/pull/3";
    expect(await clashes(watch, "HyndeSyte/harness", [{ pr: pr(1), head: A }, { pr: pr(9), head: "9".repeat(40) }, { pr: other, head: C }, { pr: pr(2), head: B }]))
      .toEqual({ found: [{ a: pr(1), b: pr(2), paths: ["shared.txt"] }], unread: ["#9 (its head couldn't be fetched)", "#3 (not a head in HyndeSyte/harness)"] });
    expect(fetched.some((f) => f.includes(C))).toBe(false);
    // Review round 1, point 8: each read's own refs are gone after it, even one stopped part way.
    expect(ok(dir, ["for-each-ref", "refs/waiting"])).toBe("");
    const stop = new AbortController();
    const stopping: Pick<MergeDeps, "git" | "remote"> = { git: async (args, o) => {
      const r = run(dir, args, o?.env);
      if (args.includes("fetch")) stop.abort();                         // its caller gives up after the first fetch
      return r;
    }, remote: () => dir };
    const cut = await clashes(stopping, "HyndeSyte/harness", [{ pr: pr(1), head: A }, { pr: pr(2), head: B }], stop.signal);
    expect(cut.unread[0]).toContain("its caller gave up");
    expect(ok(dir, ["for-each-ref", "refs/waiting"])).toBe("");
  }, 30_000);
});

// Review round 1, point 1: every branch of keeper.sh change answers for itself; none falls through to the refusal.
describe("each change command answers for itself", () => {
  const fresh = () => { const now = { t: Date.UTC(2026, 11, 20, 15) }; return { now, ...waitingAt({ now }) }; };
  test("ready", async () => {
    const { w } = fresh();
    expect(await w.command({ what: "ready", pr: pr(6), head: SHA1 })).toMatchObject({ status: "ok", said: expect.stringContaining("Kept: ready") });
  });
  test("start", async () => {
    const { w } = fresh();
    expect((await w.command({ what: "start", pr: pr(6) })).status).not.toBe("refused");
  });
  test("end ok and end failed", async () => {
    const { w } = fresh();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    expect(await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2 })).toMatchObject({ status: "ok", said: expect.stringContaining("Kept: caught up") });
    await w.command({ what: "start", pr: pr(6) });
    const f = await w.command({ what: "end", pr: pr(6), result: "failed", why: "a clash" });
    expect(f.status).toBe("ok");
    expect(f.said).toMatch(/^Kept: its catch-up failed\. Tell him now, in one line, that #6 couldn't catch up with main \(a clash\) and what you do next: .+\.$/);
  });
  test("installed", async () => {
    const { w } = fresh();
    expect(await w.command({ what: "installed", pr: pr(6) })).toEqual({ status: "ok", said: "Kept: installed." });
  });
  test("held answers with the line for the owner, and a repeated held writes one line", async () => {
    const { w, log } = fresh();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    const one = await w.command({ what: "held", pr: pr(6), why: "a serious finding" });
    expect(one.status).toBe("ok");
    expect(one.said).toContain("Tell him now, in one line, that #6 is held");
    const two = await w.command({ what: "held", pr: pr(6), why: "a serious finding" });
    expect(two).toEqual(one);
    expect(log.read().filter((l) => l.event === "held")).toHaveLength(1);
  });
  test("drop", async () => {
    const { w } = fresh();
    expect(await w.command({ what: "drop", pr: pr(6) })).toEqual({ status: "ok", said: "Kept: no longer waiting." });
  });
  test("anything else is refused by name", async () => {
    const { w } = fresh();
    expect((await w.command({ what: "nope", pr: pr(6) })).said).toContain("takes ready, start, end");
  });
});

// Review round 1, point 2: nothing waits forever.
describe("a change stops waiting", () => {
  const open = (head: string): Pull => ({ head, state: "open", merged: false });
  test("a capped change whose catch-up fails is held in the same write", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w, log, file } = waitingAt({ now, cap: [pr(7)] });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    await w.command({ what: "start", pr: pr(7) });
    await w.command({ what: "end", pr: pr(7), result: "failed", why: "a clash" });
    expect(log.read().map((l) => l.event)).toEqual(["ready", "start", "end", "held"]);
    expect(readFileSync(file, "utf8").trim().split("\n").slice(-2).map((l) => JSON.parse(l).at)).toEqual(Array(2).fill(new Date(now.t).toISOString()));
    expect(w.show().changes.find((c: any) => c.pr === pr(7))).toMatchObject({ waiting: false, held: expect.any(String) });
  });

  test("once its head is in main on GitHub, whatever the lines say", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now, landed: [SHA2] });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    await w.command({ what: "ready", pr: pr(8), head: SHA3 });
    const t = (await w.moved(pr(6), SHA1)).text!;
    expect(t).toContain(pr(8));
    expect(t).not.toContain(pr(7));
    expect(w.show().changes.find((c: any) => c.pr === pr(7))).toMatchObject({ waiting: false });
  });

  test("once it is closed, merged outside the link, or its head moved off the recorded one", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const pulls: Record<string, Pull> = { [pr(6)]: open(SHA1), [pr(7)]: open(SHA2), [pr(8)]: open(SHA3), [pr(9)]: open(SHA4) };
    const { w, log } = waitingAt({ now, pulls });
    for (const [n, h] of [[6, SHA1], [7, SHA2], [8, SHA3], [9, SHA4]] as const) await w.command({ what: "ready", pr: pr(n), head: h });
    pulls[pr(6)] = { head: SHA1, state: "closed", merged: false };
    pulls[pr(7)] = { head: SHA2, state: "closed", merged: true };
    pulls[pr(8)] = open(SHA1);
    const t = (await w.moved(pr(5), SHA4)).text!;
    expect(t).toContain(`1. ${pr(9)}`);
    expect(t).not.toMatch(/pull\/[678]\b/);
    expect(log.read().filter((l) => l.event === "drop").map((l) => [l.pr, l.why])).toEqual([
      [pr(6), "closed"], [pr(7), "merged outside the link"], [pr(8), "its head moved"]]);
  });

  test("a head that moves while its catch-up runs is the catch-up's own: it still waits", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const pulls: Record<string, Pull> = { [pr(6)]: open(SHA1) };
    const { w } = waitingAt({ now, pulls });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    pulls[pr(6)] = open(SHA2);
    expect((await w.moved(pr(5), SHA4)).text).toContain(pr(6));
  });

  test("his Not now on its Ship card drops it", async () => {
    const now = { t: 0 };
    const { w, log } = waitingAt({ now });
    const r = rig({ extra: { waiting: w } });
    now.t = r.t.now;
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    await r.tap(snap(r.msg(id)), r.ids(id)[1]);
    expect(log.read().filter((l) => l.pr === PRC).map((l) => [l.event, l.why])).toEqual([["card", undefined], ["drop", "Not now"]]);
  });

  test("the gate never refuses a card over a capped change that is held, dropped, closed or landed", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const clash = (b: string) => [{ a: PRC, b, paths: ["cain/rootfs/opt/cain/link/core.ts"] }];
    const pulls: Record<string, Pull> = { [pr(7)]: open(SHA2) };
    for (const how of ["held", "drop", "closed", "landed"] as const) {
      const { w } = waitingAt({ now, cap: [pr(7)], clash: clash(pr(7)), pulls, landed: how === "landed" ? [SHA2] : [] });
      await w.command({ what: "ready", pr: pr(7), head: SHA2 });
      if (how === "held") await w.command({ what: "held", pr: pr(7), why: "a finding" });
      if (how === "drop") await w.command({ what: "drop", pr: pr(7) });
      pulls[pr(7)] = how === "closed" ? { head: SHA2, state: "closed", merged: false } : open(SHA2);
      const r = rig({ extra: { waiting: w } });
      expect(((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).status).toBe("posted");
    }
  });
});

// Review round 1, point 4: only this repository's pull requests, only their real heads, and a file that doesn't grow for ever.
describe("what keeper.sh change takes", () => {
  test("a pull request in another repository is refused", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w, log } = waitingAt({ now });
    for (const what of ["ready", "start", "held", "drop", "installed"])
      expect(await w.command({ what, pr: "https://github.com/someone/else/pull/6", head: SHA1, why: "x" }))
        .toEqual({ status: "refused", said: "keeper.sh change is only for pull requests in HyndeSyte/harness" });
    expect(log.read()).toEqual([]);
  });

  test("ready keeps a head only when it is the pull request's actual head on GitHub", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const pulls: Record<string, Pull | null> = { [pr(6)]: { head: SHA2, state: "open", merged: false }, [pr(7)]: null,
      [pr(8)]: { head: SHA1, state: "closed", merged: false } };
    const { w, log } = waitingAt({ now, pulls });
    expect((await w.command({ what: "ready", pr: pr(6), head: SHA1 })).said).toContain(`${SHA1} isn't that pull request's head on GitHub (its head is ${SHA2})`);
    expect((await w.command({ what: "ready", pr: pr(7), head: SHA1 })).said).toContain("couldn't be read");
    expect((await w.command({ what: "ready", pr: pr(8), head: SHA1 })).said).toContain("isn't open");
    expect(log.read()).toEqual([]);
    expect((await w.command({ what: "ready", pr: pr(6), head: SHA2 })).status).toBe("ok");
    expect(log.read().map((l) => [l.event, l.head])).toEqual([["ready", SHA2]]);
  });

  test("the lines of changes landed or dropped over 30 days ago are left out on write", async () => {
    const day = 86_400_000;
    const now = { t: Date.UTC(2026, 10, 1, 12) };
    const { w, log } = waitingAt({ now });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.moved(pr(6), SHA1);                                       // pr 6 lands on Nov 1
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    await w.command({ what: "drop", pr: pr(7) });                     // pr 7 dropped on Nov 1
    await w.command({ what: "ready", pr: pr(8), head: SHA3 });        // pr 8 still waits
    now.t += 20 * day;
    await w.command({ what: "ready", pr: pr(9), head: SHA4 });
    await w.command({ what: "drop", pr: pr(9) });                     // pr 9 dropped on Nov 21
    expect(new Set(log.read().map((l) => l.pr))).toEqual(new Set([pr(6), pr(7), pr(8), pr(9)]));
    now.t += 11 * day;
    await w.command({ what: "installed", pr: pr(5) });
    const left = log.read();
    expect(new Set(left.map((l) => l.pr))).toEqual(new Set([pr(6), pr(8), pr(9), pr(5)]));
    expect(left.filter((l) => l.pr === pr(6)).map((l) => l.event)).toEqual(["main"]);   // the newest main line stays
  });
});

// Review round 1, point 5: the order holds at landing too.
describe("the landing order holds at landing", () => {
  test("a capped clashing change that waits now keeps his tap from landing, and the tap is answered with why", async () => {
    const now = { t: 0 };
    const clash: Clash[] = [];
    const { w } = waitingAt({ now, cap: [pr(7)], clash });
    const r = rig({ extra: { waiting: w } });
    now.t = r.t.now;
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });           // after the card went out
    clash.push({ a: PRC, b: pr(7), paths: ["cain/rootfs/opt/cain/link/core.ts"] });
    await r.tap(snap(r.msg(id)), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.github.landings).toEqual([]);
    expect(r.relayed.find((l) => l.includes("The link didn't land it"))).toContain("another change waiting to ship must land first");
    expect(r.relayed.find((l) => l.startsWith(`His Ship tap on ${PR} doesn't land, by the landing order`))).toContain(`${pr(7)} must land first`);
    expect(r.msg(id).content).toContain("Not shipped: another change waiting to ship must land first.");
  });

  test("two capped changes that clash: the one ready later is refused and held, with the line for him", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w, log } = waitingAt({ now, cap: [pr(7), PR], clash: [{ a: PRC, b: pr(7), paths: ["cain/rootfs/opt/cain/link/core.ts"] }] });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    now.t += MIN;
    await w.command({ what: "ready", pr: PR, head: SHA1 });
    const later = await w.gate(PR, SHA1);
    expect(later.refuse).toContain(`${pr(7)} lands first, and this change is held`);
    expect(later.refuse).toContain("needs a new change made after that one lands");
    expect(log.read().filter((l) => l.event === "held").map((l) => l.pr)).toEqual([PRC]);
    expect(await w.gate(pr(7), SHA2)).toEqual({});                     // the one ready first goes
    await w.gate(PR, SHA1);
    expect(log.read().filter((l) => l.event === "held")).toHaveLength(1);
  });
});

// Review round 1, point 6: a catch-up has an identity.
describe("each catch-up is a run of its own", () => {
  const setup = () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const main = { sha: SHA4 as string | null };
    let n = 0;
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const log = changeLog(file, () => {});
    const pulls: Record<string, Pull> = { [pr(6)]: { head: SHA1, state: "open", merged: false } };
    const w = new Waiting({ log, now: () => now.t, atCap: () => false, clashes: async () => ({ found: [], unread: [] }),
      pull: async (p) => pulls[p] ?? null, main: async () => main.sha, runId: () => `run${++n}` });
    return { now, main, log, w, pulls };
  };

  test("start records its run id and the main it targets, and is an atomic claim", async () => {
    const { w, log } = setup();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    const [a, b] = await Promise.all([w.command({ what: "start", pr: pr(6) }), w.command({ what: "start", pr: pr(6) })]);
    expect(a).toMatchObject({ status: "started", run: "run1" });
    expect(b).toMatchObject({ status: "running", run: "run1" });
    expect(b.said).toContain("already runs (run run1)");
    expect(log.read().filter((l) => l.event === "start").map((l) => [l.run, l.target])).toEqual([["run1", SHA4]]);
  });

  test("an end must name its run; a stale or replaced run's end changes nothing", async () => {
    const { w, log, now, pulls } = setup();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    expect((await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2 })).said).toContain("takes --run");
    now.t += 3 * 3_600_000;                                            // run1 is lost; run2 replaces it
    expect((await w.command({ what: "start", pr: pr(6) })).run).toBe("run2");
    pulls[pr(6)] = { head: SHA2, state: "open", merged: false };       // its catch-up's head, on GitHub
    const before = log.read().length;
    expect((await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2, run: "run1" })).status).toBe("stale");
    expect(log.read()).toHaveLength(before);
    expect((await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2, run: "run2" })).said).toContain("Kept: caught up");
    expect((await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2, run: "run2" })).status).toBe("stale");
  });

  test("if main moved during the run, the change is still behind and offered again", async () => {
    const { w, main, log, pulls } = setup();
    pulls[pr(7)] = { head: SHA3, state: "open", merged: false };
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    main.sha = SHA3;                                                   // another change landed while it ran
    pulls[pr(6)] = { head: SHA2, state: "open", merged: false };
    const end = await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2, run: "run1" });
    expect(end.said).toContain("main moved while it ran");
    expect(log.read().pop()).toMatchObject({ event: "end", behind: true });
    expect(changesOf(log.read()).changes.get(pr(6))).toMatchObject({ stale: true, head: SHA2 });
    // Offered again: the next end of another change names it, and it can start again.
    await w.command({ what: "ready", pr: pr(7), head: SHA3 });
    await w.command({ what: "start", pr: pr(7) });
    expect((await w.command({ what: "end", pr: pr(7), result: "failed", why: "x", run: "run2" })).said).toContain(`Start the next catch-up now: ${pr(6)}`);
    expect((await w.command({ what: "start", pr: pr(6) })).status).toBe("started");
  });

  test("start refuses a change held, dropped or landed", async () => {
    const { w } = setup();
    for (const [how, said] of [["held", "It is held"], ["drop", "It is dropped"]] as const) {
      await w.command({ what: "ready", pr: pr(6), head: SHA1 });
      await w.command({ what: how, pr: pr(6), why: "x" });
      expect(await w.command({ what: "start", pr: pr(6) })).toMatchObject({ status: "refused", said: expect.stringContaining(said) });
    }
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.moved(pr(6), SHA1);
    expect(await w.command({ what: "start", pr: pr(6) })).toMatchObject({ status: "refused", said: expect.stringContaining("It is landed") });
  });
});

// Review round 1, point 7: failures are heard.
describe("a landing the record can't keep is heard", () => {
  test("a landed line that can't be written reaches Cain in one line, and it counts landed once main has its head", async () => {
    const now = { t: 0 };
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const base = changeLog(file, () => {});
    let broken = false;
    const log = { add: (...ls: any[]) => { if (broken) throw new Error("disk full"); base.add(...ls); }, read: () => base.read() };
    const landings: string[] = [];
    const w = new Waiting({ log, now: () => now.t, atCap: () => false, clashes: async () => ({ found: [], unread: [] }),
      inMain: async (h) => landings.includes(h), pull: async (p) => ({ head: p.toLowerCase() === PRC ? SHA1 : SHA2, state: "open", merged: false }) });
    const r = rig({ extra: { waiting: w } });
    now.t = r.t.now;
    await w.command({ what: "ready", pr: PR, head: SHA1 });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    broken = true;
    await r.tap(snap(r.msg(id)), r.ids(id)[0]);
    await r.link.whenLanded();
    const heard = r.relayed.filter((l) => l.includes(`couldn't keep that ${PRC} landed`));
    expect(heard).toHaveLength(1);
    expect(r.logs.some((l) => l.includes(`couldn't keep that ${PRC} landed`))).toBe(true);
    expect(r.relayed.find((l) => l.startsWith("Main moved"))).toContain(pr(7));
    // The record of waiting changes never heard it landed; main has it, so the next read counts it landed.
    broken = false;
    landings.push(SHA1);
    expect((await w.moved(pr(9), SHA3)).text).not.toContain(PRC);
    expect(w.show().changes.find((c: any) => c.pr === PRC)).toMatchObject({ waiting: false, state: "landed" });
  });

  test("a main-moved notice that can't be worked out reaches Cain in one line", async () => {
    const r = rig({ extra: { waiting: { track: () => {}, gate: async () => ({}), moved: async () => { throw new Error("boom"); } } } });
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    await r.tap(snap(r.msg(id)), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.relayed.filter((l) => l.includes("couldn't work out which waiting changes to catch up"))).toHaveLength(1);
  });
});

// Review round 1, point 8: clash reads never touch the landing copy, and are stopped when the time runs out.
describe("clash reads stay in their own copy and stop when given up", () => {
  test("a read past its time is stopped: its signal is aborted", async () => {
    let seen: AbortSignal | undefined;
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const w = new Waiting({ log: changeLog(file, () => {}), now: Date.now, atCap: (p) => p === pr(7),
      clashes: (_h, signal) => { seen = signal; return new Promise(() => {}); },
      pull: async () => ({ head: SHA2, state: "open", merged: false }) });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    const r = rig({ extra: { waiting: w, onlyMainMs: 30 } });
    expect(((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).status).toBe("posted");
    expect(seen?.aborted).toBe(true);
  });

  test("a command whose caller gives up is stopped at once", async () => {
    const stop = new AbortController();
    const t0 = Date.now();
    setTimeout(() => stop.abort(), 50);
    const r = await runBounded(["sleep", "30"], { PATH: process.env.PATH ?? "/usr/bin:/bin" }, 60_000, stop.signal);
    expect(r.code).toBe(124);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  test("the link reads clashes in a bare copy of its own, never the landing copy", () => {
    const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
    expect(main).toMatch(/const CLASH_DIR = `\$\{DIR\}\/clash\.git`;/);
    expect(main).toMatch(/const clashGit = makeGit\(\{ repoDir: CLASH_DIR,/);
    expect(main).toContain("clashes({ git: clashGit }, SHIP_REPO, heads, signal)");
  });
});

// Review round 1, point 9: show keeps the first ready of each waiting period, lists every catch-up and end, and counts first.
describe("change show", () => {
  test("keeps the first ready time of a waiting period, and lists every catch-up and terminal event", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    const first = new Date(now.t).toISOString();
    now.t += 10 * MIN;
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });          // ready again: the period's first time stays
    await w.command({ what: "start", pr: pr(6) });
    now.t += 5 * MIN;
    await w.command({ what: "end", pr: pr(6), result: "failed", why: "a clash" });
    await w.command({ what: "start", pr: pr(6) });
    now.t += 7 * MIN;
    await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2 });
    let c: any = w.show().changes[0];
    expect(c.ready).toBe(first);
    expect(c.catchups.map((r: any) => [r.result, r.minutes])).toEqual([["failed", 5], ["ok", 7]]);
    await w.command({ what: "held", pr: pr(6), why: "a finding" });
    now.t += 60 * MIN;
    await w.command({ what: "ready", pr: pr(6), head: SHA2 });          // a new waiting period
    await w.command({ what: "drop", pr: pr(6), why: "replaced" });
    c = w.show().changes[0];
    expect(c.ready).toBe(new Date(now.t).toISOString());
    expect(c.events.map((e: any) => [e.event, e.why])).toEqual([["held", "a finding"], ["drop", "replaced"]]);
  });

  test("counts every waiting change before the list is cut", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now });
    for (let n = 100; n < 140; n++) { await w.command({ what: "ready", pr: pr(n), head: SHA1 }); now.t += MIN; }
    const s = w.show();
    expect(s.changes).toHaveLength(30);
    expect(s.said).toBe("40 waiting (the newest 30 of 40 changes listed).");
  });
});

// Review round 2, point 1: every head is GitHub's.
describe("every head kept is GitHub's", () => {
  const at = () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const pulls: Record<string, Pull | null> = { [pr(6)]: { head: SHA1, state: "open", merged: false, branch: "claude/six" } };
    const seen: string[][] = [];
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const log = changeLog(file, () => {});
    let n = 0;
    const w = new Waiting({ log, now: () => now.t, atCap: () => false, pull: async (p) => pulls[p] ?? null, runId: () => `run${++n}`, main: async () => SHA4,
      clashes: async (heads) => { seen.push(heads.map((h) => h.head)); return { found: [], unread: [] }; } });
    return { now, pulls, log, w, seen };
  };

  test("start with a head or branch that isn't the pull request's, or a pull request GitHub can't tell, is refused", async () => {
    const { w, log, pulls } = at();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    const n = log.read().length;
    expect((await w.command({ what: "start", pr: pr(6), head: SHA2 })).said).toContain(`${SHA2} isn't that pull request's head on GitHub`);
    expect((await w.command({ what: "start", pr: pr(6), branch: "claude/other" })).said).toContain("claude/other isn't that pull request's branch on GitHub (its branch is claude/six)");
    expect((await w.command({ what: "start", pr: pr(9), head: SHA1 })).said).toContain("couldn't be read");
    expect(log.read()).toHaveLength(n);
    expect((await w.command({ what: "start", pr: pr(6), head: SHA1, branch: "claude/six" })).status).toBe("started");
  });

  test("an ok end keeps its head only when it is GitHub's", async () => {
    const { w, log, pulls } = at();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    expect((await w.command({ what: "end", pr: pr(6), run: "run1", result: "ok", head: SHA2 })).status).toBe("refused");
    pulls[pr(6)] = null;
    expect((await w.command({ what: "end", pr: pr(6), run: "run1", result: "ok", head: SHA2 })).said).toContain("couldn't be read");
    expect(log.read().filter((l) => l.event === "end")).toEqual([]);
    pulls[pr(6)] = { head: SHA2, state: "open", merged: false, branch: "claude/six" };
    expect((await w.command({ what: "end", pr: pr(6), run: "run1", result: "ok", head: SHA2 })).said).toContain("Kept: caught up");
  });

  test("installed keeps a head only when it is GitHub's", async () => {
    const { w, log, pulls } = at();
    pulls[pr(6)] = { head: SHA1, state: "closed", merged: true, branch: "claude/six" };
    expect((await w.command({ what: "installed", pr: pr(6), head: SHA2 })).status).toBe("refused");
    expect(log.read()).toEqual([]);
    expect((await w.command({ what: "installed", pr: pr(6), head: SHA1 })).status).toBe("ok");
  });

  test("a held or drop line's head is never taken, so the clash read never fetches it", async () => {
    const { w, log, seen, pulls } = at();
    pulls[pr(7)] = { head: SHA3, state: "open", merged: false };
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    log.add({ at: new Date().toISOString(), event: "held", pr: pr(6), head: SHA4 });
    log.add({ at: new Date().toISOString(), event: "drop", pr: pr(6), head: SHA4 });
    expect(changesOf(log.read()).changes.get(pr(6))!.head).toBe(SHA1);
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "held", pr: pr(6), head: SHA4, why: "x" });
    expect(log.read().pop()!.head).toBeUndefined();
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "ready", pr: pr(7), head: SHA3 });
    expect(seen.flat()).not.toContain(SHA4);
    // A waiting change whose head moved on GitHub is not fetched by another's ready.
    pulls[pr(6)] = { head: SHA2, state: "open", merged: false };
    pulls[pr(8)] = { head: SHA4, state: "open", merged: false };
    seen.length = 0;
    await w.command({ what: "ready", pr: pr(8), head: SHA4 });
    expect(seen.flat()).not.toContain(SHA1);
  });
});

// Review round 2, point 2: landed means landed.
describe("a change is landed only once its landing is confirmed", () => {
  test("the landings record kept before a push that was refused leaves it waiting", async () => {
    const now = { t: 0 };
    const dir = mkdtempSync(join(tmpdir(), "landings-"));
    const landings = landingLog(join(dir, "landings.jsonl"), () => {});
    const main = new Set<string>();
    const file = join(dir, "changes.jsonl");
    const w = new Waiting({ log: changeLog(file, () => {}), now: () => now.t, atCap: () => false, clashes: async () => ({ found: [], unread: [] }),
      main: async () => SHA4, inMain: async (h) => main.has(h), pull: async (p) => ({ head: p.toLowerCase() === PRC ? SHA1 : SHA2, state: "open", merged: false }) });
    const r = rig({ extra: { waiting: w } });
    now.t = r.t.now;
    await w.command({ what: "ready", pr: PR, head: SHA1 });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    landings.keep(SHA1, SHA4);                                          // the record written before the push
    r.github.answers.push({ ok: false, why: "main moved on while it was landing", again: false });   // and the push refused
    await r.tap(snap(r.msg(id)), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(landings.before(SHA1)).toBe(SHA4);
    expect(w.show().changes.find((c: any) => c.pr === PRC)).toMatchObject({ waiting: true, state: "waiting" });
    expect((await w.command({ what: "start", pr: PR })).status).toBe("started");
    expect((await w.moved(pr(9), SHA3)).text).toContain(PRC);
    // Once main has it, it is landed.
    main.add(SHA1);
    expect((await w.moved(pr(10), SHA4)).text).not.toContain(PRC);
  });

  test("the link counts a landing only from main on GitHub, never from the landings record kept before the push", () => {
    const src = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
    const wiring = src.slice(src.indexOf("const waiting = new Waiting("), src.indexOf("const pullOf ="));
    expect(wiring).not.toContain("landings!.before");
    expect(wiring).not.toContain("landedHead");
    expect(wiring).toContain("/compare/${head}...main");
  });
});

// Review round 2, point 3: a failed catch-up waits on its repair by hand.
describe("a failed catch-up waits on its repair by hand", () => {
  test("another job's end never names it, until a verified ready or a start clears it", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    await w.command({ what: "ready", pr: pr(8), head: SHA3 });
    now.t += MIN;
    await w.moved(pr(5), SHA4);
    now.t += MIN;
    for (const n of [6, 7, 8]) await w.command({ what: "start", pr: pr(n) });
    now.t += MIN;
    expect((await w.command({ what: "end", pr: pr(6), result: "failed", why: "a clash" })).said).not.toContain("Start the next catch-up now");
    now.t += MIN;
    await w.moved(pr(4), SHA4);                                          // main moves again: 6 is behind, but waits on its repair
    now.t += MIN;
    const e7 = await w.command({ what: "end", pr: pr(7), result: "ok", head: SHA2 });
    expect(e7.said).not.toContain(pr(6));
    const t = (await w.moved(pr(3), SHA4)).text!;
    expect(t).toContain(`Not caught up now: ${pr(6)}`);
    expect(t).not.toContain(`. ${pr(6)}`);
    expect(w.show().changes.find((c: any) => c.pr === pr(6))).toMatchObject({ repair: true });
    // A verified ready clears it: the next end names it again.
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    now.t += MIN;
    await w.moved(pr(2), SHA4);
    now.t += MIN;
    expect((await w.command({ what: "end", pr: pr(8), result: "ok", head: SHA3 })).said).toContain(`Start the next catch-up now: ${pr(6)}`);
  });
});

// Review round 2, point 4: a run's identity holds when GitHub can't answer, and one key per pull request.
describe("run identity when GitHub can't answer", () => {
  test("start with no readable main is refused, and nothing is written", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const main = { sha: null as string | null };
    const { w, log } = waitingAt({ now, main });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    const n = log.read().length;
    expect(await w.command({ what: "start", pr: pr(6) })).toMatchObject({ status: "refused", said: expect.stringContaining("main on GitHub couldn't be read") });
    expect(log.read()).toHaveLength(n);
    main.sha = SHA4;
    expect((await w.command({ what: "start", pr: pr(6) })).status).toBe("started");
  });

  test("an ok end whose main can't be read is still behind until a later read finds main where it targeted", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const main = { sha: SHA4 as string | null };
    const { w, log } = waitingAt({ now, main });
    for (const n of [6, 7, 8]) await w.command({ what: "ready", pr: pr(n), head: SHA1 });
    now.t += MIN;
    for (const n of [6, 7, 8]) await w.command({ what: "start", pr: pr(n) });
    now.t += MIN;
    main.sha = null;
    const e6 = await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2 });
    expect(e6.said).toContain("main on GitHub couldn't be read");
    expect(log.read().pop()).toMatchObject({ event: "end", result: "ok", unverified: true });
    expect(changesOf(log.read()).changes.get(pr(6))).toMatchObject({ stale: true });
    // Another end while main still can't be read names it as behind.
    expect((await w.command({ what: "end", pr: pr(7), result: "failed", why: "x" })).said).toContain(`Start the next catch-up now: ${pr(6)}`);
    // Main read again, where 6's catch-up targeted: it was caught up after all, and is named no more.
    main.sha = SHA4;
    expect((await w.command({ what: "end", pr: pr(8), result: "failed", why: "x" })).said).not.toContain(pr(6));
    expect(log.read().filter((l) => l.event === "checked").map((l) => l.pr)).toEqual([pr(6)]);
    expect(changesOf(log.read()).changes.get(pr(6))).toMatchObject({ stale: false, caughtUp: expect.any(Number) });
  });

  test("an ok end read while main is elsewhere stays behind", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const main = { sha: SHA4 as string | null };
    const { w, log } = waitingAt({ now, main });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    main.sha = null;
    await w.command({ what: "end", pr: pr(6), result: "ok", head: SHA2 });
    main.sha = SHA3;
    expect((await w.command({ what: "start", pr: pr(6) })).status).toBe("started");
    expect(log.read().filter((l) => l.event === "checked")).toEqual([]);
  });

  test("a pull request's address is one key whatever the case of its owner and repository", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w, log } = waitingAt({ now });
    await w.command({ what: "ready", pr: "https://github.com/HYNDESYTE/Harness/pull/6", head: SHA1 });
    w.track("card", "https://github.com/HyndeSyte/HARNESS/pull/6", { head: SHA1 });
    expect((await w.command({ what: "start", pr: "https://github.com/hyndesyte/harness/pull/6" })).status).toBe("started");
    expect(log.read().map((l) => [l.event, l.pr])).toEqual([["ready", pr(6)], ["card", pr(6)], ["start", pr(6)]]);
    expect(w.show().changes).toHaveLength(1);
  });
});

// Review round 2, point 5: writes are whole.
describe("each write of the record is whole", () => {
  const writeSyncReal = (fd: number, b: Buffer, off: number, len: number) => writeSync(fd, b, off, len);
  test("an append that writes short is cut back and refused; two lines go in one write", () => {
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    let short = false, calls = 0;
    const log = changeLog(file, () => {}, (fd, b, off, len) => { calls++; return writeSyncReal(fd, b, off, short ? Math.max(1, len >> 1) : len); });
    log.add({ at: "2026-12-20T10:00:00.000Z", event: "ready", pr: pr(6), head: SHA1 });
    const before = readFileSync(file, "utf8");
    short = true;
    calls = 0;
    expect(() => log.add({ at: "2026-12-20T10:01:00.000Z", event: "landed", pr: pr(6), head: SHA1 }, { at: "2026-12-20T10:01:00.000Z", event: "main", pr: pr(6) }))
      .toThrow("wrote");
    expect(calls).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(before);
    short = false;
    calls = 0;
    log.add({ at: "2026-12-20T10:02:00.000Z", event: "landed", pr: pr(6), head: SHA1 }, { at: "2026-12-20T10:02:00.000Z", event: "main", pr: pr(6) });
    expect(calls).toBe(1);
    expect(log.read().map((l) => l.event)).toEqual(["ready", "landed", "main"]);
  });

  test("compaction writes its copy until every byte is written, and refuses a write that makes no progress", () => {
    const dir = mkdtempSync(join(tmpdir(), "changes-"));
    const file = join(dir, "changes.jsonl");
    let mode: "whole" | "short" | "stuck" = "whole";
    const log = changeLog(file, () => {}, (fd, b, off, len) => writeSyncReal(fd, b, off, mode === "whole" ? len : mode === "short" ? Math.min(len, 7) : 0));
    log.add({ at: "2026-11-01T10:00:00.000Z", event: "ready", pr: pr(6), head: SHA1 });
    log.add({ at: "2026-11-01T10:01:00.000Z", event: "drop", pr: pr(6) });
    log.add({ at: "2026-12-20T10:00:00.000Z", event: "ready", pr: pr(7), head: SHA2 });   // 6 is compacted away here
    log.add({ at: "2026-12-20T10:00:00.000Z", event: "ready", pr: pr(8), head: SHA3 });
    log.add({ at: "2026-11-01T10:00:00.000Z", event: "ready", pr: pr(9), head: SHA1 });
    log.add({ at: "2026-11-01T10:01:00.000Z", event: "drop", pr: pr(9) });
    const before = readFileSync(file, "utf8");
    mode = "stuck";
    expect(() => log.add({ at: "2026-12-21T10:00:00.000Z", event: "ready", pr: pr(10), head: SHA4 })).toThrow("no progress");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(() => statSync(`${file}.tmp`)).toThrow();
    mode = "short";                                                       // seven bytes a write: still written whole
    log.add({ at: "2026-12-21T10:00:00.000Z", event: "ready", pr: pr(10), head: SHA4 });
    expect(log.read().map((l) => l.pr)).toEqual([pr(7), pr(8), pr(10)]);
  });
});

// Review round 2, point 6: heard, not only logged.
describe("what the record can't keep, and an order not checked at landing, is heard", () => {
  test("an order that couldn't be checked at landing is said in the tap's answer", async () => {
    const r = rig({ extra: { waiting: { track: () => {}, gate: async () => ({ unchecked: "git couldn't read #7" }), moved: async () => ({ text: null }) } } });
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    await r.tap(snap(r.msg(id)), r.ids(id)[0]);
    await r.link.whenLanded();
    expect(r.relayed.find((l) => l.includes("The link landed it"))).toContain("The landing order was not checked at this landing (git couldn't read #7), so it landed without it");
  });

  const broken = () => {
    const now = { t: 0 };
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const base = changeLog(file, () => {});
    const st = { broken: false };
    const told: string[] = [];
    const pulls: Record<string, Pull> = {};
    const log = { add: (...ls: any[]) => { if (st.broken) throw new Error("disk full"); base.add(...ls); }, read: () => base.read() };
    const w = new Waiting({ log, now: () => now.t, atCap: (p) => p === pr(7) || p === PRC, clashes: async () => ({ found: [{ a: PRC, b: pr(7), paths: ["x"] }], unread: [] }),
      pull: async (p) => pulls[p] ?? null, main: async () => SHA4, tell: (l) => told.push(l) });
    return { now, st, told, pulls, w };
  };

  test("his Not now drop that can't be written reaches Cain", async () => {
    const { now, st, told, w } = broken();
    const r = rig({ extra: { waiting: w } });
    now.t = r.t.now;
    const id = ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message;
    st.broken = true;
    await r.tap(snap(r.msg(id)), r.ids(id)[1]);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`couldn't keep that ${PRC} was dropped (Not now)`);
  });

  test("a hold the gate can't write, and a drop found by a read, reach Cain", async () => {
    const { now, st, told, pulls, w } = broken();
    now.t = Date.UTC(2026, 11, 20, 15);
    pulls[pr(7)] = { head: SHA2, state: "open", merged: false };
    pulls[PRC] = { head: SHA1, state: "open", merged: false };
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    now.t += MIN;
    await w.command({ what: "ready", pr: PRC, head: SHA1 });
    st.broken = true;
    expect((await w.gate(PRC, SHA1)).refuse).toContain("this change is held");
    expect(told.pop()).toContain(`couldn't keep that ${PRC} is held`);
    pulls[pr(7)] = { head: SHA2, state: "closed", merged: false };
    await w.moved(pr(5), SHA3);
    expect(told.some((l) => l.includes(`couldn't keep that ${pr(7)} no longer waits (closed)`))).toBe(true);
  });
});

// Review round 2, point 7: a capped change whose head moved without a run stays protected.
describe("a capped change whose head moved stays protected", () => {
  test("it is marked as needing a ready, still counts in the gate, and its clash is read at GitHub's head", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const pulls: Record<string, Pull> = { [pr(7)]: { head: SHA2, state: "open", merged: false }, [pr(8)]: { head: SHA3, state: "open", merged: false } };
    const read: string[][] = [];
    const file = join(mkdtempSync(join(tmpdir(), "changes-")), "changes.jsonl");
    const log = changeLog(file, () => {});
    const w = new Waiting({ log, now: () => now.t, atCap: (p) => p === pr(7), pull: async (p) => pulls[p] ?? null, main: async () => SHA4,
      clashes: async (heads) => { read.push(heads.map((h) => h.head)); return { found: [{ a: PRC, b: pr(7), paths: ["core.ts"] }], unread: [] }; } });
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    await w.command({ what: "ready", pr: pr(8), head: SHA3 });
    pulls[pr(7)] = { head: SHA4, state: "open", merged: false };         // pushed to by hand, no catch-up run
    pulls[pr(8)] = { head: SHA1, state: "open", merged: false };         // not capped: it waits no more
    expect((await w.gate(PR, SHA1)).refuse).toContain(`${pr(7)} must land first`);
    expect(read.pop()).toEqual([SHA1, SHA4]);
    await w.gate(PR, SHA1);
    expect(log.read().filter((l) => l.event === "unready").map((l) => l.pr)).toEqual([pr(7)]);   // written once
    const t = (await w.moved(pr(5), SHA3)).text!;
    expect(t).toContain(`${pr(7)} (at its review round cap) (its head moved without a catch-up: run keeper.sh change ready`);
    expect(t).not.toContain(pr(8));
    expect(w.show().changes.find((c: any) => c.pr === pr(7))).toMatchObject({ waiting: true, needs_ready: true });
    await w.command({ what: "ready", pr: pr(7), head: SHA4 });
    expect(w.show().changes.find((c: any) => c.pr === pr(7))).not.toHaveProperty("needs_ready");
  });
});

// Review round 2, point 8.
describe("small things kept right", () => {
  test("held, dropped or landed ends the run in its history too, with no unfinished copy", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w, log } = waitingAt({ now });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    await w.command({ what: "start", pr: pr(6) });
    now.t += 5 * MIN;
    await w.command({ what: "held", pr: pr(6), why: "a finding" });
    const c = changesOf(log.read()).changes.get(pr(6))!;
    expect(c.runs).toHaveLength(1);
    expect(c.runs![0]).toBe(c.run!);
    expect((w.show().changes[0] as any).catchups[0]).toMatchObject({ end: new Date(now.t).toISOString(), minutes: 5 });
  });

  test("a repeated ready keeps its place in the order by its first ready time", async () => {
    const now = { t: Date.UTC(2026, 11, 20, 15) };
    const { w } = waitingAt({ now, clash: [{ a: pr(6), b: pr(7), paths: ["x.ts"] }] });
    await w.command({ what: "ready", pr: pr(6), head: SHA1 });
    now.t += MIN;
    await w.command({ what: "ready", pr: pr(7), head: SHA2 });
    now.t += MIN;
    expect((await w.command({ what: "ready", pr: pr(6), head: SHA1 })).said).toContain("#6 lands first");
  });

  test("the clash reads' copy is pruned once past its size, and made again when that isn't enough", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clash-"));
    ok(dir, ["init", "--bare", "--quiet"]);
    const calls: string[][] = [];
    const git: MergeDeps["git"] = async (args) => { calls.push(args); return run(dir, args); };
    expect(await pruneClash(git, dir, 10 * 1024 * 1024)).toBe("kept");
    expect(calls).toEqual([]);
    expect(await pruneClash(git, dir, 1)).toBe("removed");                // gc can't take a copy under one byte: made again
    expect(calls.map((a) => a[0])).toEqual(["gc", "init"]);
    expect(ok(dir, ["rev-parse", "--is-bare-repository"])).toBe("true");
    writeFileSync(join(dir, "big"), Buffer.alloc(4096));
    calls.length = 0;
    const pruning: MergeDeps["git"] = async (args) => { calls.push(args); if (args[0] === "gc") spawnSync("rm", ["-f", join(dir, "big")]); return { code: 0, out: "", err: "" }; };
    expect(await pruneClash(pruning, dir, sizeOf(dir) - 1)).toBe("pruned");
    expect(calls).toEqual([["gc", "--prune=now", "--quiet"]]);
  });

  test("the link prunes its clash copy after each read", () => {
    const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
    expect(main).toContain("void pruneClash(clashGit, CLASH_DIR)");
  });
});
