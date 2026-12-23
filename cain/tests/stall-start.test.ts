// The nightly stall check started on time (record/stall-start.ts): whole nights on a made-up clock, a pass a
// minute, with a stand-in for GitHub. A start GitHub takes writes the record's "Last run" two minutes later.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missedLine, ranOn, refusedLine, repoOf, stallStarter, type Post } from "../rootfs/opt/cain/record/stall-start.ts";
import { keep, type Config } from "../rootfs/opt/cain/record/main.ts";

const TZ = "America/New_York", MIN = 60_000, TOKEN = "made-up-value-for-this-test";
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const lastRun = (t: number) => `# Stall check\n\nLast run: ${iso(t)} (Dec 24, 3:21 AM)\n`;
const local = (t: number) => new Date(t).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

type Answer = number | "down" | { status: number; headers?: Record<string, string>; body?: string };
function night(o: { answer?: Answer | ((n: number) => Answer); lands?: boolean; report?: string | null; remote?: string; token?: string; badSave?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "stall-start-")); made.push(dir);
  const w = { now: 0, report: o.report ?? null as string | null, landing: 0, said: [] as { at: string; line: string }[], asked: [] as string[], calls: [] as any[], logs: [] as string[] };
  const post: Post = async (url, init) => {
    w.asked.push(local(w.now)); w.calls.push({ url, ...init });
    const a = typeof o.answer === "function" ? o.answer(w.asked.length) : o.answer ?? 204;
    if (a === "down") throw new Error("no route to host");
    const r = typeof a === "number" ? { status: a } : a;
    if (r.status === 204 && o.lands !== false) w.landing = w.now + 2 * MIN;
    return { status: r.status, headers: { get: (n) => (r as any).headers?.[n] ?? null }, text: async () => (r as any).body ?? "" };
  };
  const start = () => stallStarter({ remote: o.remote ?? "https://github.com/example/record.git", token: "token" in o ? o.token : TOKEN, tz: TZ,
    file: join(dir, "s.json"), report: () => w.report, say: (line) => w.said.push({ at: local(w.now), line }), log: (l) => w.logs.push(l),
    save: (f, t) => { if (o.badSave) throw new Error("disk full"); writeFileSync(f, t); }, post });
  let tick = start();
  const run = async (from: string, to: string) => {
    for (w.now = Date.parse(from); w.now < Date.parse(to); w.now += MIN) {
      if (w.landing && w.now >= w.landing) { w.report = lastRun(w.landing); w.landing = 0; }
      await tick(w.now);
    }
  };
  return { w, run, restart: () => { tick = start(); }, dir };
}
// Dec 24, New York (UTC-5): midnight is 05:00Z.
const D = (hm: string, day = 24) => `2026-12-${day}T${hm}:00-05:00`;

describe("the stall check starts on time", () => {
  test("nothing before 3:20, one start at 3:20, and nothing after its run landed", async () => {
    const n = night({ report: lastRun(Date.parse(D("05:11", 23))) });
    await n.run(D("00:00"), D("03:20"));
    expect(n.w.asked).toEqual([]);
    await n.run(D("03:20"), D("23:59"));
    expect(n.w.asked).toEqual(["03:20"]);
    expect(n.w.said).toEqual([]);
    expect(n.w.calls[0]).toMatchObject({ url: "https://api.github.com/repos/example/record/dispatches", method: "POST", redirect: "error", body: '{"event_type":"stall-check"}' });
    await n.run(D("00:00", 25), D("23:59", 25));
    expect(n.w.asked).toEqual(["03:20", "03:20"]);   // and again the next night
  });

  test("a run since local midnight, however started, is enough; one before midnight is not", async () => {
    const ran = night({ report: lastRun(Date.parse(D("00:05"))) });
    await ran.run(D("00:00"), D("12:00"));
    expect(ran.w.asked).toEqual([]);
    const before = night({ report: lastRun(Date.parse(D("23:55", 23))) });   // Dec 24 already by UTC
    await before.run(D("00:00"), D("12:00"));
    expect(before.w.asked).toEqual(["03:20"]);
  });

  test("daylight saving: one start at 3:20 on the wall clock on both days", async () => {
    const spring = night(), autumn = night();
    await spring.run("2027-03-14T00:00:00-05:00", "2027-03-14T12:00:00-04:00");
    await autumn.run("2026-11-01T00:00:00-04:00", "2026-11-01T12:00:00-05:00");
    expect(spring.w.asked).toEqual(["03:20"]);
    expect(autumn.w.asked).toEqual(["03:20"]);
    expect([...spring.w.said, ...autumn.w.said]).toEqual([]);
  });

  test("a start whose run is still going is waited for, then asked once more, then told at 5", async () => {
    const slow = night({ lands: false });
    await slow.run(D("00:00"), D("03:30"));
    expect(slow.w.asked).toEqual(["03:20"]);
    slow.w.report = lastRun(Date.parse(D("03:29")));
    await slow.run(D("03:30"), D("12:00"));
    expect(slow.w.asked).toEqual(["03:20"]);
    const never = night({ lands: false });
    await never.run(D("00:00"), D("23:59"));
    expect(never.w.asked).toEqual(["03:20", "03:35"]);
    expect(never.w.said).toEqual([{ at: "05:00", line: missedLine("GitHub took the start, but no run has reached the record") }]);
  });

  test("refused: said once and plainly, asked once a night, and said again only after a start was taken", async () => {
    let status = 403;
    const n = night({ answer: () => status });
    for (const day of [24, 25]) await n.run(D("00:00", day), D("23:59", day));
    expect(n.w.asked).toEqual(["03:20", "03:20"]);
    expect(n.w.said).toEqual([{ at: "03:20", line: refusedLine(403) }]);
    status = 204; await n.run(D("00:00", 26), D("23:59", 26));
    status = 404; n.restart(); await n.run(D("00:00", 27), D("23:59", 27));
    expect(n.w.said.map((s) => s.line)).toEqual([refusedLine(403), refusedLine(404)]);
  });

  test("a rate limit is no refusal", async () => {
    for (const first of [{ status: 429 }, { status: 403, headers: { "retry-after": "60" } }, { status: 403, body: "You have exceeded a secondary rate limit" }, 502]) {
      const n = night({ answer: (k) => k === 1 ? first : 204 });
      await n.run(D("00:00"), D("12:00"));
      expect(n.w.asked).toEqual(["03:20", "03:35"]);
      expect(n.w.said).toEqual([]);
    }
  });

  test("the network down: six tries at most, one line at 5; back in time, no line", async () => {
    const down = night({ answer: "down" });
    await down.run(D("00:00"), D("23:59"));
    expect(down.w.asked).toEqual(["03:20", "03:35", "03:50", "04:05", "04:20", "04:35"]);
    expect(down.w.said).toEqual([{ at: "05:00", line: missedLine("GitHub couldn't be reached") }]);
    const back = night({ answer: (k) => k < 4 ? "down" : 204 });
    await back.run(D("00:00"), D("23:59"));
    expect(back.w.asked.length).toBe(4);
    expect(back.w.said).toEqual([]);
  });

  test("the App restarted all night keeps the bound, the wait and what was told", async () => {
    const n = night({ answer: "down" });
    for (let t = Date.parse(D("03:00")); t < Date.parse(D("07:00")); t += 5 * MIN) { n.restart(); await n.run(iso(t), iso(t + 5 * MIN)); }
    expect(n.w.asked).toEqual(["03:20", "03:35", "03:50", "04:05", "04:20", "04:35"]);
    expect(n.w.said.length).toBe(1);
  });

  test("the Pi off until 6 AM starts it then, and tells only after it had its chance; off past 8, it leaves it", async () => {
    const ok = night(), stuck = night({ lands: false }), late = night();
    await ok.run(D("06:00"), D("12:00"));
    expect(ok.w.asked).toEqual(["06:00"]);
    expect(ok.w.said).toEqual([]);
    await stuck.run(D("06:00"), D("12:00"));
    expect(stuck.w.asked).toEqual(["06:00", "06:15"]);
    expect(stuck.w.said.map((s) => s.at)).toEqual(["06:30"]);
    await late.run(D("08:00"), D("23:59"));
    expect([late.w.asked, late.w.said]).toEqual([[], []]);
  });

  test("a disk that takes no file still keeps the bound, and nothing shows the token", async () => {
    const n = night({ answer: "down", badSave: true });
    await n.run(D("00:00"), D("23:59"));
    expect(n.w.asked.length).toBe(6);
    expect(n.w.said.length).toBe(1);
    const r = night({ answer: { status: 403, body: TOKEN } });
    await r.run(D("00:00"), D("06:00"));
    expect(JSON.stringify([n.w.said, n.w.logs, r.w.said, r.w.logs, readFileSync(join(r.dir, "s.json"), "utf8")])).not.toContain(TOKEN);
  });

  test("no token, or a record that isn't on GitHub: nothing is asked", async () => {
    for (const o of [{ token: undefined }, { remote: "/tmp/record.git" }, { remote: "https://github.com.example/a/b" }]) {
      const n = night(o);
      await n.run(D("00:00"), D("12:00"));
      expect([n.w.asked, n.w.said]).toEqual([[], []]);
    }
    expect(repoOf("https://github.com/a/b.git")).toBe("a/b");
    expect(ranOn("Last run: soon", TZ)).toBeNull();
    expect(ranOn(null, TZ)).toBeNull();
  });

  test("the keeper's own loop calls it, reads the record's report and tells Cain through his queue", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stall-keep-")); made.push(dir);
    mkdirSync(join(dir, "record", "state"), { recursive: true });
    const cfg: Config = { remote: "https://github.com/example/record.git", dir: join(dir, "record"), queue: join(dir, "q"), outcomes: join(dir, "o"), relay: join(dir, "relay"),
      branch: "main", token: TOKEN, hygieneAt: "9999", tz: TZ };
    const go = async (post: Post) => {
      let t = Date.parse(D("03:00"));
      await keep(cfg, { pollMs: MIN, clock: () => t, sleep: async () => { t += MIN; }, run: () => ({ ok: true }), post, stop: () => t >= Date.parse(D("06:00")) });
    };
    let asked = 0;
    writeFileSync(join(cfg.dir, "state", "stall-check.md"), lastRun(Date.parse(D("01:00"))));
    const refuse: Post = async () => { asked++; return { status: 403, headers: { get: () => null }, text: async () => "" }; };
    await go(refuse);
    expect([asked, existsSync(cfg.relay)]).toEqual([0, false]);
    rmSync(join(cfg.dir, "state", "stall-check.md"));
    await go(refuse);
    expect(asked).toBe(1);
    expect(readFileSync(cfg.relay, "utf8").trim().split("\n").map((l) => JSON.parse(l).text)).toEqual([refusedLine(403)]);
  });
});
