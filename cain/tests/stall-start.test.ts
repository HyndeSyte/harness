// The nightly stall check started on time (record/stall-start.ts): whole nights on a made-up clock, a pass a
// minute, with a stand-in for GitHub. A start GitHub takes writes the record's "Last run" two minutes later.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASK_MS, lastRun as readLastRun, missedLine, ranTonight, refusedLine, repoOf, stallStarter, takenLine as takenOn, type Post } from "../rootfs/opt/cain/record/stall-start.ts";
import { STALL_REPORT, parseRequest, plan, type Request } from "../rootfs/opt/cain/record/core.ts";
import { keep, type Config } from "../rootfs/opt/cain/record/main.ts";

const TZ = "America/New_York", MIN = 60_000, TOKEN = "made-up-value-for-this-test";
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const lastRun = (t: number) => `# Stall check\n\nLast run: ${iso(t)} (Dec 24, 3:21 AM)\n`;
const local = (t: number) => new Date(t).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });

type Answer = number | "down" | { status: number; headers?: Record<string, string>; body?: string };
function night(o: { answer?: Answer | ((n: number) => Answer); lands?: boolean; report?: string | null; remote?: string; token?: string; badSave?: boolean; badSay?: () => boolean } = {}) {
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
    file: join(dir, "s.json"), report: () => w.report, say: (line) => { if (o.badSay?.()) throw new Error("relay full"); w.said.push({ at: local(w.now), line }); }, log: (l) => w.logs.push(l),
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
const takenLine = takenOn("2026-12-24"), missed = (why: string) => missedLine(why, "2026-12-24");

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

  test("a run from 2 AM local, however started, is enough; one before 2 AM or before midnight is not", async () => {
    const ran = night({ report: lastRun(Date.parse(D("02:00"))) });
    await ran.run(D("00:00"), D("12:00"));
    expect(ran.w.asked).toEqual([]);
    for (const t of [D("01:59"), D("00:05"), D("23:55", 23)]) {   // the last is Dec 24 already by UTC
      const before = night({ report: lastRun(Date.parse(t)) });
      await before.run(D("00:00"), D("12:00"));
      expect(before.w.asked).toEqual(["03:20"]);
    }
  });

  test("only the Last run line at the top of the file is read", async () => {
    const t = iso(Date.parse(D("03:00")));
    expect(readLastRun(`# Stall check\r\n\r\nLast run: ${t}\r\n`)?.toISOString()).toBe(new Date(t).toISOString());
    for (const r of [`# Stall check\n\nNeeds triage: 0\nLast run: ${t}\n`, `# Stall check\n\n- Last run: ${t}\n`, `Last run: ${t} and more words\n`, `  Last run: ${t}\n`]) {
      expect(readLastRun(r)).toBeNull();
      const n = night({ report: r });
      await n.run(D("03:00"), D("04:00"));
      expect(n.w.asked).toEqual(["03:20"]);
    }
    expect(ranTonight(lastRun(Date.parse(D("02:00"))), TZ, new Date(Date.parse(D("03:00"))))).toBe(true);
  });

  test("no request but the check's own marked one may write the report (end to end in expect.test.ts)", () => {
    const tree = { read: () => null, sha: () => null };
    for (const op of [{ op: "put", path: STALL_REPORT, content: "Last run: 2026-12-24T08:00:00Z\n", base: "new" }, { op: "append", path: STALL_REPORT, text: "Last run: 2026-12-24T08:00:00Z" }]) {
      const req = (from: string) => parseRequest(JSON.stringify({ id: "abc123", from, kind: "change", summary: "s", ops: [op] })).req as Request;
      for (const [from, keyed] of [["cain", false], ["cain", true], ["laptop:stall-check", false], ["page", false]] as const)
        expect(plan(req(from), tree, { at: new Date(), ...(keyed ? { keyed } : {}) })).toMatchObject({ state: "rejected", reason: expect.stringContaining("only the nightly stall check's own marked request") });
      expect(plan(req("laptop:stall-check"), tree, { at: new Date(), keyed: true }).state).toBe("ok");
      // Another spelling of it is no place at all, for anyone.
      expect(parseRequest(JSON.stringify({ id: "abc123", from: "cain", kind: "change", summary: "s", ops: [{ ...op, path: "state/Stall-Check.md" }] })).error).toContain("not a place requests may write");
    }
  });

  test("daylight saving: one start at 3:20 on the wall clock on both days", async () => {
    const spring = night(), autumn = night();
    await spring.run("2027-03-14T00:00:00-05:00", "2027-03-14T12:00:00-04:00");
    await autumn.run("2026-11-01T00:00:00-04:00", "2026-11-01T12:00:00-05:00");
    expect(spring.w.asked).toEqual(["03:20"]);
    expect(autumn.w.asked).toEqual(["03:20"]);
    expect([...spring.w.said, ...autumn.w.said]).toEqual([]);
  });

  test("a start GitHub took is the last that night: no second start, and the 5 AM line says so", async () => {
    const slow = night({ lands: false });
    await slow.run(D("00:00"), D("03:30"));
    expect(slow.w.asked).toEqual(["03:20"]);
    slow.w.report = lastRun(Date.parse(D("03:29")));
    await slow.run(D("03:30"), D("12:00"));
    expect([slow.w.asked, slow.w.said]).toEqual([["03:20"], []]);
    const never = night({ lands: false });
    await never.run(D("00:00"), D("23:59"));
    expect(never.w.asked).toEqual(["03:20"]);
    expect(never.w.said).toEqual([{ at: "05:00", line: takenLine }]);
    expect(takenLine).toContain("repository_dispatch stall-check");
  });

  test("a start taken late is given 30 minutes before the line, and checked again just before it", async () => {
    const late = night({ lands: false, answer: (k) => k < 4 ? 502 : 204 });
    await late.run(D("04:00"), D("23:59"));
    expect(late.w.asked).toEqual(["04:00", "04:15", "04:30", "04:45"]);
    expect(late.w.said).toEqual([{ at: "05:15", line: takenLine }]);
    const landed = night({ lands: false, answer: (k) => k < 4 ? 502 : 204 });
    await landed.run(D("04:00"), D("05:14"));
    landed.w.report = lastRun(Date.parse(D("05:14")));
    await landed.run(D("05:14"), D("23:59"));
    expect(landed.w.said).toEqual([]);
  });

  test("a line is marked told only once Cain's queue took it: tried again, never repeated", async () => {
    let fail = 3;
    const n = night({ lands: false, badSay: () => fail-- > 0 });
    await n.run(D("00:00"), D("23:59"));
    expect(n.w.said).toEqual([{ at: "05:03", line: takenLine }]);
    expect(n.w.logs.filter((l) => l.includes("couldn't tell Cain")).length).toBe(1);   // logged once a failing streak
    n.restart(); await n.run(D("05:00"), D("23:59"));
    expect(n.w.said.length).toBe(1);
    let down = true;   // the relay fails until the run lands: the line is dropped, never said late
    const r = night({ lands: false, badSay: () => down });
    await r.run(D("00:00"), D("05:10"));
    r.w.report = lastRun(Date.parse(D("05:09"))); down = false;
    await r.run(D("05:10"), D("23:59"));
    expect(r.w.said).toEqual([]);
    let rf = 2;   // a refusal line too, and it is not lost across a restart
    const q = night({ answer: 401, badSay: () => rf-- > 0 });
    await q.run(D("03:00"), D("03:21"));
    q.restart(); await q.run(D("03:21"), D("23:59"));
    expect(q.w.said).toEqual([{ at: "03:22", line: refusedLine(401) }]);
  });

  test("a miss line Cain's queue couldn't take is kept past midnight, named for its night, and told once", async () => {
    // The relay is down from 5 AM Dec 24 until 1 AM Dec 25; Dec 24's start was taken but never landed.
    let down = false;
    const n = night({ lands: false, badSay: () => down });
    await n.run(D("00:00"), D("05:00"));
    down = true; await n.run(D("05:00"), D("23:59"));
    expect(n.w.said).toEqual([]);
    await n.run(D("00:00", 25), D("01:00", 25));
    down = false; await n.run(D("01:00", 25), D("23:59", 25));
    expect(n.w.said).toEqual([{ at: "01:00", line: takenOn("2026-12-24") }, { at: "05:00", line: takenOn("2026-12-25") }]);   // Dec 25 never lands either
    expect(takenOn("2026-12-24")).toContain("for Dec 24");
    // Up only after the next night's run landed: that night's landing says nothing of Dec 24, so it is still told.
    let off = false;
    const later = night({ answer: (k) => k === 1 ? 502 : k <= 6 ? "down" : 204, badSay: () => off });
    await later.run(D("00:00"), D("05:00"));
    off = true; await later.run(D("05:00"), D("23:59")); await later.run(D("00:00", 25), D("06:00", 25));
    expect(later.w.asked.slice(-1)).toEqual(["03:20"]);   // Dec 25's start went, and landed
    off = false; await later.run(D("06:00", 25), D("23:59", 25)); await later.run(D("00:00", 26), D("02:00", 26));
    expect(later.w.said.map((x) => x.line)).toEqual([missedLine("GitHub couldn't be reached", "2026-12-24")]);
    // Dec 24's own run landed later that day: its line is dropped, never told.
    let gone = true;
    const landed = night({ lands: false, badSay: () => gone });
    await landed.run(D("00:00"), D("10:00"));
    landed.w.report = lastRun(Date.parse(D("10:00")));
    await landed.run(D("10:00"), D("23:59"));
    gone = false; await landed.run(D("00:00", 25), D("02:00", 25));
    expect(landed.w.said).toEqual([]);
  });

  test("a refusal line waiting for Cain's queue never holds the next night's starts, and a start taken clears it", async () => {
    let status = 403, down = true;
    const n = night({ answer: () => status, badSay: () => down });
    await n.run(D("00:00"), D("23:59"));
    expect(n.w.asked).toEqual(["03:20"]);
    status = 204;   // GitHub takes starts again, the relay still down
    await n.run(D("00:00", 25), D("12:00", 25));
    expect(n.w.asked).toEqual(["03:20", "03:20"]);
    down = false; await n.run(D("12:00", 25), D("23:59", 25));
    expect(n.w.said).toEqual([]);   // out of date: a start was taken since
    // Still refused the next night: the line waits, the start is asked, and it is told once the relay is up.
    let d2 = true;
    const r = night({ answer: 401, badSay: () => d2 });
    await r.run(D("00:00"), D("23:59")); await r.run(D("00:00", 25), D("04:00", 25));
    expect(r.w.asked).toEqual(["03:20", "03:20"]);
    d2 = false; await r.run(D("04:00", 25), D("23:59", 25));
    expect(r.w.said.map((x) => x.line)).toEqual([refusedLine(401)]);
  });

  test("the taken-but-nothing line asks Cain to check the run's status and report, and the trigger", () => {
    expect(takenLine).toContain("GitHub took the record keeper's start, but no report has reached the record yet");
    expect(takenLine).toContain("its status and whether it wrote its report");
    expect(takenLine).toContain("listens for repository_dispatch stall-check");
  });

  test("refused: said once and plainly, asked once a night, and said again only after a start was taken", async () => {
    let status = 403;
    const n = night({ answer: () => status });
    for (const day of [24, 25]) await n.run(D("00:00", day), D("23:59", day));
    expect(n.w.asked).toEqual(["03:20", "03:20"]);
    expect(n.w.said).toEqual([{ at: "03:20", line: refusedLine(403) }]);
    status = 204; await n.run(D("00:00", 26), D("23:59", 26));
    status = 401; n.restart(); await n.run(D("00:00", 27), D("23:59", 27));
    expect(n.w.said.map((s) => s.line)).toEqual([refusedLine(403), refusedLine(401)]);
  });

  test("a 404 is a refusal only when seen on two tries 15 minutes apart", async () => {
    const twice = night({ answer: 404 });
    await twice.run(D("00:00"), D("23:59"));
    expect(twice.w.asked).toEqual(["03:20", "03:35"]);
    expect(twice.w.said).toEqual([{ at: "03:35", line: refusedLine(404) }]);
    const once = night({ answer: (k) => k === 1 ? 404 : 204 });
    await once.run(D("00:00"), D("23:59"));
    expect([once.w.asked, once.w.said]).toEqual([["03:20", "03:35"], []]);
  });

  test("a 422 or another 4xx is a failure: tried again within the bound, and the 5 AM line", async () => {
    for (const status of [422, 400, 409]) {
      const n = night({ answer: status });
      await n.run(D("00:00"), D("23:59"));
      expect(n.w.asked).toEqual(["03:20", "03:35", "03:50", "04:05", "04:20", "04:35"]);
      expect(n.w.said).toEqual([{ at: "05:00", line: missed(`GitHub answered HTTP ${status}`) }]);
    }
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
    expect(down.w.said).toEqual([{ at: "05:00", line: missed("GitHub couldn't be reached") }]);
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
    expect(stuck.w.asked).toEqual(["06:00"]);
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
    expect(readLastRun("Last run: soon")).toBeNull();
    expect(readLastRun(null)).toBeNull();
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
    writeFileSync(join(cfg.dir, "state", "stall-check.md"), lastRun(Date.parse(D("02:30"))));
    const refuse: Post = async () => { asked++; return { status: 403, headers: { get: () => null }, text: async () => "" }; };
    await go(refuse);
    expect([asked, existsSync(cfg.relay)]).toEqual([0, false]);
    rmSync(join(cfg.dir, "state", "stall-check.md"));
    await go(refuse);
    expect(asked).toBe(1);
    expect(readFileSync(cfg.relay, "utf8").trim().split("\n").map((l) => JSON.parse(l).text)).toEqual([refusedLine(403)]);
  });

  test("the keeper's relay write fails once: it throws, and the line arrives on a later pass, once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stall-keep-")); made.push(dir);
    mkdirSync(join(dir, "record", "state"), { recursive: true });
    const cfg: Config = { remote: "https://github.com/example/record.git", dir: join(dir, "record"), queue: join(dir, "q"), outcomes: join(dir, "o"), relay: join(dir, "relay"),
      branch: "main", token: TOKEN, hygieneAt: "9999", tz: TZ };
    mkdirSync(cfg.relay);   // a relay file that can't be written: the append throws
    let t = Date.parse(D("03:00")), asked = 0;
    const refuse: Post = async () => { asked++; return { status: 403, headers: { get: () => null }, text: async () => "" }; };
    const sleep = async () => { t += MIN; if (t === Date.parse(D("03:22"))) rmSync(cfg.relay, { recursive: true }); };
    await keep(cfg, { pollMs: MIN, clock: () => t, sleep, run: () => ({ ok: true }), post: refuse, stop: () => t >= Date.parse(D("06:00")) });
    expect(asked).toBe(1);
    expect(readFileSync(cfg.relay, "utf8").trim().split("\n").map((l) => JSON.parse(l).text)).toEqual([refusedLine(403)]);
  });

  test("a start in flight never holds the keeper's loop, and no second one is sent while it is", async () => {
    expect(ASK_MS).toBe(20_000);   // the loop doesn't wait for it, so it can be long
    const n = night({ answer: 204 });
    let release!: () => void; let asked = 0;
    const hang: Post = async () => { asked++; await new Promise<void>((r) => { release = r; }); return { status: 204, headers: { get: () => null }, text: async () => "" }; };
    const tick = stallStarter({ remote: "https://github.com/example/record.git", token: TOKEN, tz: TZ, file: join(n.dir, "h.json"), report: () => null,
      say: () => {}, log: () => {}, save: (f, t) => writeFileSync(f, t), post: hang });
    const first = tick(Date.parse(D("03:20")));
    await tick(Date.parse(D("03:40")));   // a pass while the first is still asking: skipped
    expect(asked).toBe(1);
    release(); await first;
    const dir = mkdtempSync(join(tmpdir(), "stall-keep-")); made.push(dir);
    mkdirSync(join(dir, "record", "state"), { recursive: true });
    const cfg: Config = { remote: "https://github.com/example/record.git", dir: join(dir, "record"), queue: join(dir, "q"), outcomes: join(dir, "o"), relay: join(dir, "relay"),
      branch: "main", token: TOKEN, hygieneAt: "9999", tz: TZ };
    let t = Date.parse(D("03:00")), passes = 0, stuck = 0;
    const never: Post = () => { stuck++; return new Promise(() => {}); };
    await keep(cfg, { pollMs: MIN, clock: () => t, sleep: async () => { t += MIN; passes++; }, run: () => ({ ok: true }), post: never, stop: () => t >= Date.parse(D("06:00")) });
    expect([stuck, passes]).toEqual([1, 180]);
  });
});
