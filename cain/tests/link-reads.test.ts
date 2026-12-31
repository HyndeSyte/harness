// The link's reads of GitHub: few for a head with many workflow runs, never at the cost of a Windows
// attempt, and a spent limit named with when it returns (link/merge.ts windowsAttempts, limitWatch).
import { describe, expect, setSystemTime, test } from "bun:test";
import { cutChecksRefusal } from "../rootfs/opt/cain/link/core.ts";
import { ACTIONS_APP, gateReport, headChecks, land, type MergeDeps } from "../rootfs/opt/cain/link/merge.ts";

const REPO = "o/r", HEAD = "a".repeat(40), OTHER = "b".repeat(40);
const WIN = "pcjobs-windows";
type Job = { id: number; name: string; status: string; conclusion: string | null };
type Run = { id: number; status: string; conclusion: string | null; head?: string; path?: string; attempts: Job[][] };
type Ans = { status: number; body: any; headers?: Record<string, string> };

let ids = 0;
const job = (name: string, conclusion: string | null = "success"): Job => ({ id: ++ids, name, status: conclusion ? "completed" : "in_progress", conclusion });
const run = (...attempts: Job[][]): Run => {
  const last = attempts[attempts.length - 1], going = last.some((j) => j.status !== "completed");
  return { id: ++ids, attempts, status: going ? "in_progress" : "completed", conclusion: going ? null : last.every((j) => j.conclusion === "success") ? "success" : "failure" };
};
const prRun = (c: string | null = "success") => run([job("pr", c)]);
const testsRun = (win: string | null = "success") => run([job("pytest"), job("bun"), job(WIN, win)]);

// One GitHub, its listings all cut from the same runs. full: its runs carry no check suite, so nothing can be left
// out and the link reads every attempt of every run, as it did before. hidden: a job no check-run listing shows.
function hub(runs: Run[], o: { full?: boolean; hidden?: number[]; answer?: (path: string) => Ans | undefined } = {}) {
  const seen: string[] = [];
  const checks = runs.flatMap((r) => r.attempts.flat().map((j) => ({ ...j, head_sha: r.head ?? HEAD, app: { id: ACTIONS_APP }, check_suite: { id: r.id + 1e6 } })))
    .filter((c) => c.head_sha === HEAD && !o.hidden?.includes(c.id));
  const list = (key: string, all: any[], u: URL) => {
    const page = Number(u.searchParams.get("page"));
    return { status: 200, body: { total_count: all.length, [key]: all.slice((page - 1) * 100, page * 100) } };
  };
  const api = async (path: string): Promise<Ans> => {
    seen.push(path);
    const said = o.answer?.(path);
    if (said) return said;
    const u = new URL(`http://x${path}`), name = u.searchParams.get("check_name");
    if (u.pathname.includes("/contents/")) return { status: 200, body: { encoding: "base64", content: Buffer.from(`jobs:\n  ${WIN}: {}\n`).toString("base64") } };
    if (u.pathname.endsWith("/check-runs")) return list("check_runs", checks.filter((c) => !name || c.name === name), u);
    if (u.pathname.endsWith("/actions/runs")) return list("workflow_runs", runs.map((r) => ({ id: r.id, head_sha: r.head ?? HEAD, run_attempt: r.attempts.length,
      status: r.status, conclusion: r.conclusion, path: r.path ?? `.github/workflows/${r.attempts.flat().some((j) => j.name === WIN) ? "tests" : "pr"}.yml`, ...(o.full ? {} : { check_suite_id: r.id + 1e6 }) })), u);
    const m = /\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/.exec(u.pathname)!;
    return list("jobs", runs.find((r) => r.id === Number(m[1]))!.attempts[Number(m[2]) - 1].map((j) => ({ ...j, head_sha: HEAD })), u);
  };
  return { api, seen };
}
const NOW = Date.parse("2026-11-16T15:00:00Z");
const judged = (h: { api: MergeDeps["api"] }) => gateReport(h, REPO, HEAD, () => new Date(NOW));
async function both(runs: Run[], hidden: number[] = []) {
  const full = hub(runs, { full: true, hidden }), few = hub(runs, { hidden });
  const was = await judged(full), is = await judged(few);
  expect(is).toEqual(was);                      // the decision, its words and every attempt with where it was seen
  return { r: is, before: full.seen.length, after: few.seen.length, seen: few.seen };
}

describe("few reads, no Windows attempt missed", () => {
  test("fourteen runs on one head: 20 reads before, 9 now with one failed among them, and the same answer", async () => {
    const runs = [testsRun(), run([job("surface-bun")]), ...Array.from({ length: 12 }, (_, i) => prRun(i === 3 ? "failure" : "success"))];
    const { r, before, after } = await both(runs);
    expect(r).toMatchObject({ decision: "accept", windows: "passed" });
    expect([before, after]).toEqual([20, 9]);
    expect((await both([testsRun(), run([job("surface-bun")]), ...Array.from({ length: 12 }, () => prRun())])).after).toBe(8);
  });

  test("a head with one or two runs costs no more than before", async () => {
    for (const runs of [[testsRun()], [testsRun(), prRun()]]) { const { before, after } = await both(runs); expect(after).toBeLessThanOrEqual(before); }
  });

  test("a failed or a going Windows attempt is found in whichever run it sits", async () => {
    for (const bad of ["failure", "cancelled", "skipped", null]) for (let at = 0; at < 6; at++) {
      const runs = Array.from({ length: 6 }, (_, i) => i === at ? testsRun(bad) : i === (at + 1) % 6 ? testsRun() : prRun());
      expect((await both(runs)).r.decision).toBe(bad ? "refuse" : "hold");
    }
    const again = [run([job(WIN, "failure")], [job("pytest"), job("bun"), job(WIN)]), prRun(), prRun(), prRun()];
    expect((await both(again)).r.decision).toBe("refuse");
  });

  test("short of proof, the run's own jobs are read: a Windows failure the check runs leave out still refuses", async () => {
    // Its run failed and nothing listed for it did; its run has nothing listed at all; it is on an earlier attempt; its run still goes.
    const failed = testsRun("failure"), bare = run([job(WIN, "failure")]), rerun = run([job("pytest"), job(WIN, "failure")], [job("pytest"), job(WIN)]);
    const going = { ...testsRun("failure"), status: "in_progress", conclusion: null };
    for (const r of [failed, bare, rerun, going]) {
      const lost = r.attempts.flat().filter((j) => j.name === WIN && j.conclusion === "failure").map((j) => j.id);
      expect((await both([testsRun(), prRun(), prRun(), r], lost)).r).toMatchObject({ decision: "refuse", windows: "failed" });
    }
  });

  test("a run that didn't pass is always read, whatever else is listed for it", async () => {
    // Its Windows failure is in no check-run listing, and what is listed is passed, skipped or even failed.
    for (const beside of [["success", "skipped"], ["skipped"], ["neutral"], ["failure"], ["cancelled", "success"]]) {
      const r = { ...run([...beside.map((c) => job("bun", c)), job(WIN, "failure")]), path: ".github/workflows/other.yml" };
      expect((await both([testsRun(), prRun(), prRun(), r], [r.attempts[0].at(-1)!.id])).r).toMatchObject({ decision: "refuse", windows: "failed" });
    }
    for (const how of ["failure", "cancelled", "skipped", "neutral", "timed_out", "startup_failure", "action_required", null]) {
      const r = { ...prRun(), conclusion: how }, { seen } = await both([testsRun(), prRun(), prRun(), r]);
      expect(seen.some((p) => p.includes(`/runs/${r.id}/attempts/1/jobs`))).toBe(true);
    }
    // One that passed with its Windows job skipped or excused, which no listing shows.
    for (const how of ["skipped", "failure"]) {
      const r = { ...testsRun(how), conclusion: "success" };
      expect((await both([testsRun(), prRun(), prRun(), r], [r.attempts[0].at(-1)!.id])).r).toMatchObject({ decision: "refuse", windows: "failed" });
    }
    const listed = run([job("bun", "skipped"), job(WIN, "failure")]), { r, seen } = await both([testsRun(), prRun(), prRun(), listed]);
    expect(r).toMatchObject({ decision: "refuse", windows: "failed" });
    expect(seen.some((p) => p.includes(`/runs/${listed.id}/attempts/1/jobs`))).toBe(true);
  });

  test("the listing of every check isn't whole or doesn't answer: a failed page like any other, so it holds", async () => {
    for (const bad of [{ status: 500, body: null }, { status: 404, body: null }, { status: 429, body: null }, { status: 200, body: { total_count: 9, check_runs: [] } }]) {
      const h = hub([testsRun(), prRun(), prRun()], { answer: (p) => p.includes("/check-runs?app_id=") ? bad : undefined });
      expect((await judged(h)).decision).toBe("hold");
      const c = await headChecks(h, REPO, HEAD);
      expect(bad.status === 429 ? (c as any).limit : c).toEqual(bad.status === 429 ? expect.stringContaining("read limit is spent") : null);
    }
  });

  test("the proof is read after the runs are listed, and a head past the cap still holds", async () => {
    const { seen } = await both([testsRun(), prRun(), prRun()]);
    expect(seen.findIndex((p) => p.includes("/check-runs?app_id="))).toBeGreaterThan(seen.findIndex((p) => p.includes("/actions/runs?")));
    expect((await both([testsRun(), ...Array.from({ length: 29 }, () => prRun())])).r.decision).toBe("accept");
    expect((await both([testsRun(), ...Array.from({ length: 30 }, () => prRun())])).r.decision).toBe("hold");
  });

  test("a thousand made-up heads: the same answer as the full reading each time, never with more than one extra read", async () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = () => ["success", "success", "success", "failure", "cancelled", "skipped", null][rnd(7)];
    let before = 0, after = 0;
    for (let i = 0; i < 1000; i++) {
      const runs = Array.from({ length: 1 + rnd(9) }, () => {
        const r = run(...Array.from({ length: rnd(5) ? 1 : 2 }, () => rnd(3) ? [job("pr", pick())] : [job("pytest"), job("bun"), job(WIN, pick())]));
        return rnd(12) ? r : { ...r, head: OTHER };
      });
      const b = await both(runs);
      expect(b.after).toBeLessThanOrEqual(b.before + 1);
      before += b.before; after += b.after;
    }
    expect(after).toBeLessThan(before);
  });
});

describe("a spent limit is named, with when it returns", () => {
  const spent = (headers: Record<string, string>): Ans => ({ status: 403, body: { message: "API rate limit exceeded" }, headers });
  const full = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW / 1000 + 1801) };      // 10:30:01 AM in New York
  const tap = (answer: (p: string) => Ans | undefined) => {
    const h = hub([testsRun(), prRun(), prRun()], { answer: (p) => answer(p) ?? (p.includes("/pulls/") ? { status: 200, body: { state: "open", merged: false, base: { ref: "main" }, head: { sha: HEAD, repo: { full_name: REPO } } } } : undefined) });
    return { api: h.api, tz: "America/New_York", git: async () => ({ code: 1, out: "", err: "" }), stopped: () => false } as MergeDeps;
  };

  test("his Ship tap waits on it by name, wherever in the reading it ran out", async () => {
    for (const where of ["/pulls/", "/actions/runs?", "/check-runs?app_id=", "/attempts/"])
      expect(await land(tap((p) => p.includes(where) ? spent(full) : undefined), { repo: REPO, pr: 1, head: HEAD }))
        .toEqual({ ok: false, again: true, why: `GitHub's read limit is spent until 10:31 AM, so this couldn't be checked` });
  });

  test("a time GitHub didn't give is never made up, and another failure isn't called a limit", async () => {
    const why = async (a: Ans) => ((await land(tap((p) => p.includes("/actions/runs?") ? a : undefined), { repo: REPO, pr: 1, head: HEAD })) as any).why;
    for (const h of [{ "x-ratelimit-remaining": "0" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "soon" }])
      expect(await why(spent(h))).toBe("GitHub's read limit is spent (GitHub didn't say until when), so this couldn't be checked");
    for (const a of [{ status: 502, body: null }, { status: 403, body: { message: "Forbidden" } }])
      expect(await why(a)).toBe("GitHub didn't answer about its checks");
  });

  test("only this judgement's own refusal is called a limit: not one before it, and not another failure after", async () => {
    let first = true;
    const d = tap((p) => !p.includes("/actions/runs?") ? undefined : first ? spent(full) : { status: 500, body: null });
    expect(await headChecks(d, REPO, HEAD)).toEqual({ limit: "GitHub's read limit is spent until 10:31 AM, so this couldn't be checked" });
    first = false;
    expect(await headChecks(d, REPO, HEAD)).toBeNull();
    expect(await land(d, { repo: REPO, pr: 1, head: HEAD })).toEqual({ ok: false, again: true, why: "GitHub didn't answer about its checks" });
    // Two judgements at once, one of them refused.
    let n = 0; const two = tap((p) => p.includes("/actions/runs?") ? n++ ? { status: 500, body: null } : spent(full) : undefined);
    expect((await Promise.all([headChecks(two, REPO, HEAD), headChecks(two, REPO, HEAD)])).filter((x) => x === null).length).toBe(1);
  });

  test("the reset time counts only with no read left; a burst limit's own wait is taken as GitHub gave it", async () => {
    const said = async (h: Record<string, string>) => await headChecks(tap((p) => p.includes("/actions/runs?") ? { status: 403, body: { message: "You have exceeded a secondary rate limit" }, headers: h } : undefined), REPO, HEAD);
    expect(await said({ ...full, "x-ratelimit-remaining": "41" })).toEqual({ limit: "GitHub's read limit is spent (GitHub didn't say until when), so this couldn't be checked" });
    setSystemTime(new Date(NOW));
    try { expect(await said({ ...full, "retry-after": "61" })).toEqual({ limit: "GitHub's read limit is spent until 10:02 AM, so this couldn't be checked" }); } finally { setSystemTime(); }
  });

  test("a cut change's install card is refused by the limit's name; without one, by the words it had", () => {
    const l = "GitHub's read limit is spent until 10:31 AM, so this couldn't be checked";
    expect(cutChecksRefusal("r1", HEAD, { limit: l }, false)).toBe(`${l}, and a cut check counts only once every required check on it has passed: show the card again once the limit is back`);
    expect(cutChecksRefusal("r1", HEAD, null, false)).toContain("can't be read from GitHub just now");
    expect(cutChecksRefusal("r1", HEAD, { runs: [], windows: false }, false)).toContain("doesn't have every required check");
  });
});
