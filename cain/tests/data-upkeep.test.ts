// The daily upkeep of /data (rootfs/opt/cain/data-upkeep.ts): what it deletes, when it runs, and who hears when it fails.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AGAIN, LEFTOVERS, SETTLE, relay, restart, sizeLine, upkeep, type Env, type Run } from "../rootfs/opt/cain/data-upkeep.ts";

const HOUR = 3_600_000, DAY = 24 * HOUR, T0 = Date.now();
const real: Run = (cmd) => { const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" }); return { code: p.exitCode ?? 99, out: p.stdout.toString(), err: p.stderr.toString() }; };
const made: string[] = [];
afterAll(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows: a stand-in still sleeps there */ } });
function rig(exec: Run = real, asCain = "env") {
  const R = mkdtempSync(join(tmpdir(), "data-upkeep-")).replaceAll("\\", "/"), log: string[] = [], runs: string[][] = [];
  made.push(R);
  restart();
  for (const d of ["data", "run"]) mkdirSync(`${R}/${d}`);
  const e: Env = { data: `${R}/data`, run: `${R}/run`, queue: `${R}/data/relay.queue`, asCain, now: T0, log: (m) => log.push(m), exec: (c) => (runs.push(c), exec(c)) };
  const put = (rel: string, days: number, dir = false) => {
    const f = `${e.data}/${rel}`, t = new Date(T0 - days * DAY);
    mkdirSync(dir ? f : dirname(f), { recursive: true });
    writeFileSync(dir ? `${f}/x` : f, "x");
    utimesSync(f, t, t);
    return rel;
  };
  const told = () => (existsSync(e.queue) ? readFileSync(e.queue, "utf8").trim().split("\n").map((l) => JSON.parse(l).text as string) : []);
  return { R, e, log, runs, put, told, at: (ms: number) => ((e.now = T0 + ms), upkeep(e)), has: (rel: string) => existsSync(`${e.data}/${rel}`) };
}
const good: Run = (c) => ({ code: 0, err: "", out: c[0] === "du" ? `2048\t${c.at(-1)}\0` : "" });
const bad: Run = (c) => (c.includes("find") ? { code: 1, out: "", err: "find: no" } : good(c));
const PILE = ".bun/install/cache/@t@", folders = (r: ReturnType<typeof rig>) => LEFTOVERS.forEach((l) => mkdirSync(`${r.e.data}/${l.dir}`, { recursive: true }));

describe("what it deletes", () => {
  test("each old leftover goes and each neighbour stays", () => {
    const r = rig();
    const gone = [r.put(`${PILE}/a.pile`, 40), r.put(`cain/${PILE}/b.pile`, 40), r.put("codex/.tmp/plugins-clone-a", 9, true), r.put("codex/.tmp/plugins-backup-b", 9, true),
      r.put("codex/.tmp/marketplaces/.staging/marketplace-upgrade-c", 9, true)];
    const kept = [r.put(`${PILE}/new.pile`, 20), r.put(`${PILE}/a.txt`, 40), r.put(`${PILE}/deeper/a.pile`, 40), r.put(".bun/install/cache/a.pile", 40), r.put(`cain/${PILE}/new.pile`, 20),
      r.put(`work/${PILE}/a.pile`, 40), r.put("codex/.tmp/plugins-clone-live", 5, true), r.put("codex/.tmp/marketplaces/.staging/other", 40, true), r.put("codex/.tmp/marketplaces/m", 40, true), r.put("codex/.tmp/plugins", 40, true), r.put("codex/.tmp/plugins-clone-file", 40),
      r.put("codex/plugins-clone-a", 40, true), ...["codex/auth.json", "record/.git/HEAD", "record-queue/a.json", "record-outcomes/a.json", "relay.queue", "options.json",
        "cain/.claude/.credentials.json", "cain/.claude/projects/p/s.jsonl", "link/state.json", "work/note.md"].map((f) => r.put(f, 400))];
    expect(r.at(0)).toBe("done");
    expect(gone.filter(r.has)).toEqual([]);
    expect(kept.filter((f) => !r.has(f))).toEqual([]);
    expect(r.log.length).toBe(1);
    expect(r.log[0]).toMatch(/^\/data holds \d+ MB\. Biggest: /);
  });
  test("a link in a folder's place, at any step of its path, is never followed", () => {
    for (const [link, to, rest] of [["codex/.tmp", "else", ""], [".bun", "else", "install/cache/@t@/"]]) {
      const r = rig(), old = new Date(T0 - 40 * DAY);
      mkdirSync(`${r.R}/${to}/${rest}plugins-clone-a`, { recursive: true });
      writeFileSync(`${r.R}/${to}/${rest}a.pile`, "x");
      for (const f of ["plugins-clone-a", "a.pile"]) utimesSync(`${r.R}/${to}/${rest}${f}`, old, old);
      mkdirSync(dirname(`${r.e.data}/${link}`), { recursive: true });
      symlinkSync(`${r.R}/${to}`, `${r.e.data}/${link}`, "junction");
      expect(r.at(0)).toBe("failed");
      expect(r.log.at(-1)).toContain("a link or a file is in the folder's place");
      expect(["plugins-clone-a", "a.pile"].filter((f) => !existsSync(`${r.R}/${to}/${rest}${f}`))).toEqual([]);
    }
  });
  test("what lies in Cain's folder is deleted as him, and never as root", () => {
    const r = rig(good, "/opt/cain/as-cain"), old = rig(good, "");
    for (const x of [r, old]) { folders(x); expect(x.at(0)).toBe("done"); }
    const his = (x: typeof r) => x.runs.filter((c) => c.some((a) => a.includes("/data/cain/")));
    expect(his(r).map((c) => c[0])).toEqual(["/opt/cain/as-cain"]);
    expect(his(old)).toEqual([]);
  });
  test("a file that goes away while find looks is no failure, and find's words reach the log as plain characters only", () => {
    const r = rig((c) => (c.includes("find") ? { code: 1, out: "", err: "find: '/data/a\x1b[31m\u202e<b>.pile': no\nmore" } : good(c)));
    folders(r);
    expect(r.at(0)).toBe("failed");
    expect(r.runs.filter((c) => c.includes("find")).map((c) => c[c.indexOf("find") + 2])).toEqual(LEFTOVERS.map(() => "-ignore_readdir_race"));
    expect(r.log[0]).toBe("Bun's compiled copies: find? ?/data/a??31m??b?.pile?? no");
  });
  test("after a restore with every left-out folder gone: a usual run", () => {
    const r = rig();
    expect(r.at(0)).toBe("done");
    expect(r.runs.map((c) => c[0])).toEqual(["du"]);
  });
});

test("the size line names /data's own folders and the known ones, never one from inside Cain's", () => {
  const du = [[900, ""], [600, "/cain"], [500, "/cain/.cache"], [450, "/cain/secret-plan"], [300, "/work"], [290, "/work/secret"], [1, "/odd\nname"]].map(([m, n]) => `${+m * 1024}\t/data${n}`).join("\0");
  expect(sizeLine(du, "/data")).toBe("/data holds 900 MB. Biggest: cain 600 MB, cain/.cache 500 MB, work 300 MB, odd?name 1 MB");
  expect(sizeLine("", "/data")).toBeNull();
});

describe("when it runs", () => {
  test("many restarts and ticks in a day are one run, the next comes a day later, and a clock set far off doesn't stop it", () => {
    const r = rig(good);
    const ran = Array.from({ length: 49 }, (_, h) => r.at(h * HOUR)).flatMap((x, h) => (x === "done" ? [h] : []));
    expect(ran).toEqual([0, 24, 48]);
    expect(r.at(-300 * DAY)).toBe("done");
    expect(r.at(-300 * DAY + HOUR)).toBe("not due");
    expect(r.at(0)).toBe("done");
  });
  test("it waits while an install or a self-restart is near", () => {
    for (const f of ["data/trust/ship-passes.json", "data/probe/install.json", "run/self-restart"]) {
      const r = rig(good), p = `${r.R}/${f}`;
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, "");
      expect([f, r.at(SETTLE / 2)]).toEqual([f, "waits"]);
      expect(r.runs).toEqual([]);
      if (f.startsWith("run")) rmSync(p);
      expect(r.at(SETTLE + 60_000)).toBe("done");
    }
  });
  test("a full disk: the mark waits in /run, so it is still one run a day, and with no mark nothing is deleted", () => {
    const r = rig(good);
    folders(r);
    mkdirSync(`${r.e.data}/data-upkeep.json.tmp`);            // /data takes no mark
    expect([r.at(0), r.at(HOUR), r.at(DAY)]).toEqual(["done", "not due", "done"]);
    rmSync(`${r.e.data}/data-upkeep.json.tmp`, { recursive: true });
    expect([r.at(2 * DAY), existsSync(`${r.e.run}/data-upkeep.json`), r.at(2 * DAY + HOUR)]).toEqual(["done", false, "not due"]);
    for (const d of [r.e.data, r.e.run]) mkdirSync(`${d}/data-upkeep.json.tmp`);
    r.runs.length = 0;
    expect(r.at(3 * DAY)).toBe("failed");
    expect(r.runs).toEqual([]);
    expect(r.log.at(-1)).toMatch(/^didn't run: neither \/data nor \/run takes its mark/);
  });
  test("a mark it can't read is none, and a spare it can't take away is no failure", () => {
    const r = rig(good);
    mkdirSync(`${r.e.data}/data-upkeep.json`);                // /data's mark can't be read or written
    writeFileSync(`${r.e.run}/data-upkeep.json`, "null");
    expect([r.at(0), r.at(HOUR), r.at(DAY)]).toEqual(["done", "not due", "done"]);
    const s = rig(good);
    mkdirSync(`${s.e.run}/data-upkeep.json`);                 // the spare is in the way and can't be removed
    expect([s.at(0), s.at(HOUR), s.at(DAY), s.at(DAY + HOUR)]).toEqual(["done", "not due", "done", "not due"]);
    expect(s.told()).toEqual([]);
  });
});

describe("who hears", () => {
  const days = (r: ReturnType<typeof rig>, from: number, to: number) => { for (let d = from; d <= to; d++) for (const h of [0, 1, 9]) r.at(d * DAY + h * HOUR); };
  test("Cain, once, on the third failed day in a row; a good day starts the count over", () => {
    let exec = bad;
    const r = rig((c) => exec(c));
    folders(r);
    days(r, 0, 1);
    expect(r.told()).toEqual([]);
    days(r, 2, 6);
    expect(r.told().length).toBe(1);
    expect(r.told()[0]).toContain("failed 3 days in a row (Bun's compiled copies: find ended with 1;");
    exec = good; days(r, 7, 7);
    exec = bad; days(r, 8, 9);
    expect(r.told().length).toBe(1);
    days(r, 10, 10);
    expect(r.told().length).toBe(2);
  });
  test("a partial measurement is a failure, and its size line says so; a file gone meanwhile is not", () => {
    const err = "du: cannot read directory '/data/cain/x': Permission denied";
    let du = { code: 1, err };
    const r = rig((c) => (c[0] === "du" ? { ...du, out: `2048\t${c.at(-1)}\0` } : good(c)));
    days(r, 0, 2);
    expect(r.told().length).toBe(1);
    expect(r.told()[0]).toContain("failed 3 days in a row (du ended with 1, so the size is partial)");
    expect(r.log).toContain("/data holds 2 MB. Biggest: . Partial: du ended with 1. Failed days in a row: 3");
    du = { code: 1, err: "du: cannot access '/data/a.pile': No such file or directory\n" };
    expect(r.at(3 * DAY)).toBe("done");
    expect(r.log.at(-1)).toBe("/data holds 2 MB. Biggest: . Failed days in a row: 0");
  });
  test("a failure before the run's first save counts like any other", () => {
    const r = rig(good);
    writeFileSync(`${r.e.data}/probe`, "");               // its install marker can't be read
    days(r, 0, 2);
    expect(r.runs).toEqual([]);
    expect(r.told().length).toBe(1);
    expect(r.told()[0]).toMatch(/failed 3 days in a row \(before the run: .*ENOTDIR/);
    expect(r.log.at(-1)).toMatch(/^failed \(3 days in a row\): before the run/);
  });
  describe("with no place for its mark", () => {
    const start = DAY - (T0 % DAY), TICK = 10 * 60_000;    // the first midnight (UTC) after T0
    const nomark = (exec: Run = good) => {
      const r = rig(exec);
      writeFileSync(`${r.e.data}/probe`, "");                // and a failure before the run
      for (const d of [r.e.data, r.e.run]) mkdirSync(`${d}/data-upkeep.json.tmp`);
      return r;
    };
    test("Cain hears once, then again after each 30 days while it lasts", () => {
      const r = nomark();
      for (let t = start; t < start + 3 * DAY; t += TICK + 7_000) r.at(t);
      expect(r.runs).toEqual([]);
      expect(r.told().length).toBe(1);
      expect(r.told()[0]).toMatch(/can't run \(before the run: .*; neither \/data nor \/run takes its mark/);
      for (let d = 3; d <= 2 * AGAIN + 1; d++) r.at(start + d * DAY + HOUR);
      expect(r.told().length).toBe(3);
    });
    test("two ticks in the day's first ten minutes are one notice", () => {
      const r = nomark();
      for (const t of [start + 60_000, start + 9 * 60_000]) r.at(t);
      expect(r.told().length).toBe(1);
    });
    test("ticks that miss the day's first ten minutes still tell", () => {
      const r = nomark();
      const ticks = Array.from({ length: 85 }, (_, i) => start - 5 * 60_000 + i * 16 * 60_000);   // around midnight: -5 and +11 minutes
      expect(ticks.filter((t) => (T0 + t) % DAY < TICK)).toEqual([]);
      for (const t of ticks) r.at(t);
      expect(r.told().length).toBe(1);
    });
    test("a notice that couldn't be queued is tried at the next tick", () => {
      const r = nomark();
      mkdirSync(r.e.queue);
      r.at(start + HOUR);
      expect(r.log.at(-1)).toBe("Cain couldn't be told of it: tried again at the next tick");
      rmSync(r.e.queue, { recursive: true });
      r.at(start + HOUR + TICK);
      r.at(start + HOUR + 2 * TICK);
      expect(r.told().length).toBe(1);
    });
    test("a restart the same day doesn't tell again while /run keeps the stamp; a kept mark ends it", () => {
      const r = nomark();
      r.at(start + HOUR);
      restart();
      r.at(start + 2 * HOUR);
      expect(r.told().length).toBe(1);
      rmSync(`${r.e.data}/data-upkeep.json.tmp`, { recursive: true });
      rmSync(`${r.e.data}/probe`);
      expect(r.at(start + 3 * HOUR)).toBe("done");
      expect(existsSync(`${r.e.run}/data-upkeep-told.json`)).toBe(false);
    });
    test("two failed days before it: no 3rd-failure notice each tick, at most one notice a day", () => {
      const r = rig(bad);
      folders(r);
      for (const d of [0, 1]) r.at(d * DAY);
      for (const d of [r.e.data, r.e.run]) mkdirSync(`${d}/data-upkeep.json.tmp`);
      writeFileSync(`${r.e.data}/probe`, "");
      for (let t = 2 * DAY; t < 3 * DAY; t += TICK) r.at(t);
      expect(r.told().length).toBe(1);
      expect(r.told()[0]).toContain("can't run");
    });
  });
  test("a failure that lasts is said again after each 30 more failed days", () => {
    const r = rig(bad);
    folders(r);
    days(r, 0, 3 + 2 * AGAIN);
    expect(r.told().map((t) => /failed (\d+) days/.exec(t)![1])).toEqual(["3", "33", "63"]);
  });
  test("the queue is appended to the way notice.sh does: a new one is 0600, one already there keeps its owner and mode", () => {
    const r = rig(), q = r.e.queue;
    relay(q, "a");
    if (process.platform !== "win32") expect(statSync(q).mode & 0o777).toBe(0o600);
    chmodSync(q, 0o640);
    if (process.getuid?.() === 0) chownSync(q, 1000, 1000);
    const was = statSync(q);
    relay(q, "b");
    const now = statSync(q);
    expect([now.mode, now.uid, now.gid]).toEqual([was.mode, was.uid, was.gid]);
    expect(r.told()).toEqual(["a", "b"]);
  });
  test("runs that are cut off count, and a line that couldn't be queued is tried again", () => {
    const r = rig(() => { throw new Error("cut off"); });
    for (const d of [0, 1, 2]) expect(() => r.at(d * DAY)).toThrow();
    mkdirSync(r.e.queue);
    expect(() => r.at(3 * DAY)).toThrow();
    rmSync(r.e.queue, { recursive: true });
    for (const d of [4, 5]) expect(() => r.at(d * DAY)).toThrow();
    expect(r.told().length).toBe(1);
  });
});

test("the run script's loop goes on after an upkeep that fails, and doesn't wait for one that hangs", () => {
  const run = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8").replaceAll("\r\n", "\n"), r = rig();
  const [, fn, loop] = /\n(data_upkeep\(\) .+)\n\( (sleep 60; while true; do .+ done) \) &\n/.exec(run)!;
  const [, keep] = /\n(keep_waits\(\) .+)\n/.exec(run)!;                 // 0.35.41: the failed-switch wait saved beside each tick
  for (const [f, body] of [["notice.sh", "echo tick >> log"], ["bun", 'echo "$1" >> ran; [ -e hang ] && sleep 5; exit 1']]) { writeFileSync(`${r.R}/${f}`, `#!/bin/sh\n${body}\n`); chmodSync(`${r.R}/${f}`, 0o755); }
  for (const hang of [false, true]) {
    if (hang) writeFileSync(`${r.R}/hang`, "");
    const t = Date.now();
    const p = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", `PATH="$PWD:$PATH"; OPT="$PWD"; n=0; sleep() { [ $((n+=1)) -lt 5 ] || exit 0; command sleep 0.3; }\n${keep}\n${fn}\n${loop}`], { cwd: r.R, stdout: "ignore", stderr: "ignore" });
    expect(p.exitCode).toBe(0);
    expect(Date.now() - t).toBeLessThan(5_000);
  }
  expect(readFileSync(`${r.R}/log`, "utf8").trim().split("\n").length).toBe(8);
  expect(readFileSync(`${r.R}/ran`, "utf8")).toContain("/data-upkeep.ts");
}, 20_000);
