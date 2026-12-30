// Expiries in run time (own-user review, point 1): the Pi has no clock chip, so its wall clock may be
// unsynchronized and step either way. Nothing the link or the switch keeps for a time may expire
// early because of it: the request log (8 days), the lost-store marker (8 days) and the 6-hour wait
// after three failed switches. Each is judged by boot id and time since boot, never Date.now().
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEEP_MS, RequestLog } from "../rootfs/opt/cain/link/auth";
import { carry, ranSince, systemClock, validStamp } from "../rootfs/opt/cain/link/clock";
import { stateFile } from "../rootfs/opt/cain/link/publish";
import { failLine, failTick, mayRetry, RETRY_WAIT_MS } from "../rootfs/opt/cain/c1/tools";
import { fakeClock } from "./fake-clock";

const ID = "e".repeat(32);
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const dir = () => mkdtempSync(join(tmpdir(), "clock-step-"));

describe("the request log keeps an operation 8 days of run time, whatever the wall clock does", () => {
  test("a wall clock stepped far forward drops nothing; stepped back, nothing is kept past its time", () => {
    const f = join(dir(), "requests.json"), c = fakeClock();
    new RequestLog(f, T0, undefined, c).put(ID, { at: T0, state: "done", status: 200, body: "{}" });
    // A sync steps the clock 30 days ahead: a restart in the same boot still holds it.
    c.pass(1000);
    expect(new RequestLog(f, T0 + 30 * DAY, undefined, c).get(ID)?.state).toBe("done");
    // Stepped years back: it still goes once 8 days have run.
    c.pass(KEEP_MS);
    expect(new RequestLog(f, T0 - 365 * DAY, undefined, c).get(ID)).toBeNull();
  });

  test("across a reboot the time off isn't counted: what it had lived counts, and this boot's uptime", () => {
    const f = join(dir(), "requests.json"), c = fakeClock();
    const log = new RequestLog(f, T0, undefined, c);
    log.put(ID, { at: T0, state: "done", status: 200, body: "{}" });
    c.pass(3 * DAY);
    log.put("a".repeat(32), { at: T0, state: "received" });        // a save, 3 days into its life
    c.reboot("boot-b", 60_000);                                      // off for an unknown time, wall clock at 1970
    const after = new RequestLog(f, 0, undefined, c);
    expect(after.get(ID)?.state).toBe("done");
    c.pass(5 * DAY - 120_000);
    expect(after.get(ID)?.state).toBe("done");                       // 3 days + 5 days, less a minute
    c.pass(120_000);
    expect(after.get(ID)).toBeNull();
  });

  test("an entry from before stamps starts its 8 days at the load, never judged by its wall time", () => {
    const f = join(dir(), "requests.json"), c = fakeClock();
    writeFileSync(f, JSON.stringify({ gen: 1, ops: { [ID]: { at: 1, state: "done", status: 200, body: "{}" } } }));
    const log = new RequestLog(f, T0, undefined, c);
    expect(log.get(ID)?.state).toBe("done");
    c.pass(KEEP_MS + 1);
    expect(log.get(ID)).toBeNull();
  });

  test("a damaged log's 8-day pause doesn't end early on a forward step", () => {
    const f = join(dir(), "requests.json"), c = fakeClock();
    writeFileSync(f, "{bad"); writeFileSync(`${f}.2`, "{bad");
    expect(new RequestLog(f, T0, undefined, c).damaged()).toBe(true);
    c.pass(DAY);
    expect(new RequestLog(f, T0 + 40 * DAY, undefined, c).damaged()).toBe(true);
    c.pass(KEEP_MS);
    expect(new RequestLog(f, T0 - 40 * DAY, undefined, c).damaged()).toBe(false);
  });
});

describe("the lost-store marker is remembered 8 days of run time", () => {
  test("forward and back steps move nothing; an old marker gets its stamp once", () => {
    const d = dir(), p = join(d, "state.json"), c = fakeClock();
    writeFileSync(p, "{oops"); writeFileSync(`${p}.2`, "{oops");
    let t = T0;
    const s = stateFile(p, () => {}, undefined, () => t, c);
    s.load();
    expect(s.lost()).toBe(T0);
    t = T0 + 30 * DAY; c.pass(1000);
    expect(stateFile(p, () => {}, undefined, () => t, c).lost()).toBe(T0);
    t = T0 - 30 * DAY; c.pass(KEEP_MS);
    expect(stateFile(p, () => {}, undefined, () => t, c).lost()).toBe(0);
    writeFileSync(`${p}.lost`, String(T0));                          // written by an older link
    t = T0 + 30 * DAY;
    expect(stateFile(p, () => {}, undefined, () => t, c).lost()).toBe(T0);
    expect(readFileSync(`${p}.lost`, "utf8")).toStartWith(`${T0} boot-a `);
  });
});

describe("the switch waits 6 hours of run time after three failures", () => {
  test("stepped forward a day within the boot, it still waits; stepped back, it doesn't wait longer", () => {
    const c = fakeClock();
    const three = [0, 1, 2].map((i) => failLine(`try ${i}`, c, T0 + i)).join("\n") + "\n";
    expect(mayRetry(three, T0 + DAY, c)).toBe(false);                // the wall says a day; it ran a moment
    c.pass(RETRY_WAIT_MS - 1);
    expect(mayRetry(three, T0 - DAY, c)).toBe(false);
    c.pass(1);
    expect(mayRetry(three, T0 - DAY, c)).toBe(true);                 // the wall says before the failures
  });

  test("after a reboot, this boot's uptime counts, the wall clock not at all", () => {
    const c = fakeClock();
    const three = [0, 1, 2].map((i) => failLine(`try ${i}`, c, T0)).join("\n") + "\n";
    c.reboot("boot-b", 60_000);
    expect(mayRetry(three, T0 + 30 * DAY, c)).toBe(false);
    c.pass(RETRY_WAIT_MS);
    expect(mayRetry(three, T0, c)).toBe(true);
  });

  test("a failure's line keeps its time first and its reason last, for the alarm", () => {
    const line = failLine("the check failed: x", fakeClock(), T0);
    expect(line).toBe("2027-01-15T08:00:00Z run=boot-a@60000 the check failed: x");
    expect(line.split(" ").slice(1).join(" ").replace(/^run=\S* /, "")).toBe("the check failed: x");
  });
});

describe("the system clock", () => {
  test("reads a boot id and a time since boot that only moves forward", () => {
    const a = systemClock.mono(), b = systemClock.mono();
    expect([systemClock.boot().length > 0, b >= a, a >= 0]).toEqual([true, true, true]);
  });
  test("carrying a stamp across a boot keeps its age", () => {
    const c = fakeClock(5 * DAY, "boot-a");
    const s = { boot: "boot-a", mono: DAY, ran: 0 };
    const saved = { boot: "boot-a", mono: 3 * DAY };
    c.reboot("boot-b", 1000);
    expect(ranSince(carry(s, c, saved), c)).toBe(2 * DAY + 1000);
  });
});

// Own-user leftovers (PR 508's first outside review), points 1 to 4.
const PROC = "process-0b3e1f4c-1111-4222-8333-944455556666";
const KERNEL = "0b3e1f4c-aaaa-4bbb-8ccc-9ddddeeeeeee";

describe("a clock whose identity is uncertain never adds time it can't prove", () => {
  test("fallback to kernel: an entry stamped under a process id doesn't get the machine's whole uptime", () => {
    const f = join(dir(), "requests.json"), c = fakeClock(1000, PROC);
    const log = new RequestLog(f, T0, undefined, c);
    log.put(ID, { at: T0, state: "done", status: 200, body: "{}" });
    c.pass(60_000);
    log.put("a".repeat(32), { at: T0, state: "received" });          // saved a minute into its life
    c.reboot(KERNEL, 10 * DAY);                                       // the same machine, read by its kernel id now
    const after = new RequestLog(f, T0, undefined, c);
    expect(after.get(ID)?.state).toBe("done");                        // a minute old, not ten days
    c.pass(KEEP_MS - 120_000);
    expect(after.get(ID)?.state).toBe("done");
    c.pass(120_000);
    expect(after.get(ID)).toBeNull();
  });

  test("kernel to fallback: only the proven age, then it counts on from the current sample", () => {
    const f = join(dir(), "requests.json"), c = fakeClock(DAY, KERNEL);
    const log = new RequestLog(f, T0, undefined, c);
    log.put(ID, { at: T0, state: "done", status: 200, body: "{}" });
    c.pass(60_000);
    log.put("a".repeat(32), { at: T0, state: "received" });
    c.reboot(PROC, 10 * DAY);                                         // a process clock that has run long
    const after = new RequestLog(f, T0, undefined, c);
    expect(after.get(ID)?.state).toBe("done");
    c.pass(KEEP_MS - 120_000);
    expect(after.get(ID)?.state).toBe("done");
    c.pass(120_000);
    expect(after.get(ID)).toBeNull();
  });
});

describe("a wait's run time adds up across reboots, none as long as the wait", () => {
  test("the damaged log's 8-day pause ends after weekly reboots whose sum passes it", () => {
    const f = join(dir(), "requests.json"), c = fakeClock(0, "boot-1");
    writeFileSync(f, "{bad"); writeFileSync(`${f}.2`, "{bad");
    let log = new RequestLog(f, T0, undefined, c);
    expect(log.damaged()).toBe(true);
    for (let week = 2; week <= 3; week++) {
      for (let h = 0; h < 7 * 24; h += 1) { c.pass(3_600_000); log.checkpoint(); }   // saved as it runs
      c.reboot(`boot-${week}`, 30_000);
      log = new RequestLog(f, T0, undefined, c);
      expect(log.damaged()).toBe(week === 2);                        // 7 days, then 14: past 8
    }
  });

  test("the lost-store marker is forgotten after reboots whose sum passes 8 days", () => {
    const p = join(dir(), "state.json"), c = fakeClock(0, "boot-1");
    writeFileSync(p, "{oops"); writeFileSync(`${p}.2`, "{oops");
    let s = stateFile(p, () => {}, undefined, () => T0, c);
    s.load();
    for (let n = 2; n <= 4; n++) {
      c.pass(3 * DAY); s.checkpoint();                               // a clean stop saves it
      c.reboot(`boot-${n}`, 0);
      s = stateFile(p, () => {}, undefined, () => T0, c);
      expect(s.lost()).toBe(n < 4 ? T0 : 0);                         // 3, 6, then 9 days
    }
  });

  test("the six hours after three failed switches end after reboots of two hours each", () => {
    const c = fakeClock(0, "boot-1");
    let body = [0, 1, 2].map((i) => failLine(`try ${i}`, c, T0 + i)).join("\n") + "\n";
    for (let n = 2; n <= 4; n++) {
      c.pass(2 * 3_600_000 + 1); body = failTick(body, c) ?? body;
      c.reboot(`boot-${n}`, 0);
      expect(mayRetry(body, T0, c)).toBe(n === 4);
    }
    expect(body.split("\n")[0]).toBe("2027-01-15T08:00:00Z run=boot-1@0 try 0");   // only the last line moves
    expect(body.split("\n")[2]).toMatch(/^2027-01-15T08:00:00Z run=boot-3@\d+\+\d+ try 2$/);
  });
});

describe("with a made-up clock id, the run script's seconds move the wait (PR 508's second outside review, point 5)", () => {
  test("fail-tick calls, each from a new process id, add up past six hours", () => {
    let body = [0, 1, 2].map((i) => failLine(`try ${i}`, fakeClock(100, "process-0"), T0 + i)).join("\n") + "\n";
    for (let n = 1; n <= 36; n++) {
      body = failTick(body, fakeClock(150, `process-${n}`), 600_000)!;   // a short helper, 10 minutes after the last
      expect(mayRetry(body, T0, fakeClock(150, `process-${n}-r`))).toBe(n * 600_000 >= RETRY_WAIT_MS);
    }
    expect(mayRetry(body, T0, fakeClock(150, "process-last"))).toBe(true);
  });
  test("without the seconds, or with a kernel clock id, nothing is added", () => {
    let body = [0, 1, 2].map((i) => failLine(`try ${i}`, fakeClock(100, "process-0"), T0 + i)).join("\n") + "\n";
    for (let n = 1; n <= 40; n++) body = failTick(body, fakeClock(150, `process-${n}`))!;
    expect(mayRetry(body, T0, fakeClock(150, "process-last"))).toBe(false);
    const c = fakeClock(1000, "boot-k");
    let kb = [0, 1, 2].map((i) => failLine(`try ${i}`, c, T0 + i)).join("\n") + "\n";
    kb = failTick(kb, c, RETRY_WAIT_MS)!;
    expect(mayRetry(kb, T0, c)).toBe(false);
  });
  test("the run script passes its seconds since the last tick, the loop's and the trap's alike", () => {
    const run = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8");
    expect(run).toContain('fail-tick /data/c1/failed "$(tick_secs)"');
    expect(run.indexOf('echo "$SECONDS" > /data/c1/tick')).toBeLessThan(run.indexOf("( sleep 60; while true; do"));
  });
});

describe("a wait past its time is not saved again (PR 508's second outside review, point 6)", () => {
  test("fail-tick returns nothing once the saved run time reaches six hours", () => {
    const c = fakeClock(0, "boot-1");
    let body = [0, 1, 2].map((i) => failLine(`try ${i}`, c, T0 + i)).join("\n") + "\n";
    c.pass(RETRY_WAIT_MS - 1000); body = failTick(body, c)!;       // just short: saved
    c.pass(2000); body = failTick(body, c)!;                        // the tick that crosses it is saved
    expect(mayRetry(body, T0, c)).toBe(true);
    c.pass(600_000);
    expect(failTick(body, c)).toBeNull();
    c.reboot("boot-2", 0);
    expect(failTick(body, c)).toBeNull();
  });
  test("the damaged log's marker is not rewritten once its 8 days have passed", () => {
    const f = join(dir(), "requests.json"), c = fakeClock(0, "boot-1");
    writeFileSync(f, "{bad"); writeFileSync(`${f}.2`, "{bad");
    const log = new RequestLog(f, T0, undefined, c);
    c.pass(DAY); log.checkpoint();
    const young = readFileSync(`${f}.damaged`, "utf8");
    c.pass(DAY); log.checkpoint();
    expect(readFileSync(`${f}.damaged`, "utf8")).not.toBe(young);   // still young: saved
    c.pass(KEEP_MS); log.checkpoint();                              // the save that crosses it, so a reboot keeps it over
    const before = readFileSync(`${f}.damaged`, "utf8");
    c.pass(600_000); log.checkpoint(); c.pass(600_000); log.checkpoint();
    expect(readFileSync(`${f}.damaged`, "utf8")).toBe(before);
  });
  test("the lost-store marker is not rewritten once its 8 days have passed", () => {
    const p = join(dir(), "state.json"), c = fakeClock(0, "boot-1");
    writeFileSync(p, "{oops"); writeFileSync(`${p}.2`, "{oops");
    const s = stateFile(p, () => {}, undefined, () => T0, c);
    s.load();
    c.pass(DAY); s.checkpoint();
    const young = readFileSync(`${p}.lost`, "utf8");
    c.pass(DAY); s.checkpoint();
    expect(readFileSync(`${p}.lost`, "utf8")).not.toBe(young);
    c.pass(KEEP_MS); s.checkpoint();                              // the save that crosses it, so a reboot keeps it over
    const before = readFileSync(`${p}.lost`, "utf8");
    c.pass(600_000); s.checkpoint(); c.pass(600_000); s.checkpoint();
    expect(readFileSync(`${p}.lost`, "utf8")).toBe(before);
  });
});

describe("carry reads the clock once", () => {
  test("with a clock that moves on every read, the carried age is never negative and never restarts", () => {
    let t = 0;
    const c = { boot: () => "boot-b", mono: () => (t += 1000) };
    const s = { boot: "boot-a", mono: 0, ran: 0 };
    const k = carry(s, c, { boot: "boot-a", mono: 0 });
    expect(k.ran).toBeGreaterThanOrEqual(0);
    expect(validStamp(k)).toBe(true);
    expect(k).toEqual({ boot: "boot-b", mono: 0, ran: 0 });
  });
});

describe("entries from before stamps get theirs on disk once", () => {
  test("reloads with no operation between don't give them a fresh 8 days", () => {
    const f = join(dir(), "requests.json"), c = fakeClock();
    writeFileSync(f, JSON.stringify({ gen: 1, ops: { [ID]: { at: 1, state: "done", status: 200, body: "{}" } } }));
    expect(new RequestLog(f, T0, undefined, c).get(ID)?.state).toBe("done");
    for (let i = 0; i < 4; i++) { c.pass(KEEP_MS / 4); new RequestLog(f, T0, undefined, c); }
    c.pass(1);
    expect(new RequestLog(f, T0, undefined, c).get(ID)).toBeNull();
    const second = JSON.parse(readFileSync(`${f}.2`, "utf8"));
    expect(second.gen).toBeGreaterThan(1);                           // both copies, the second first
  });
});

describe("the run script's printf fallback line (point 7)", () => {
  test("an unstamped line from printf is still read, by the wall clock, until fail-tick first sees it", () => {
    const old = [0, 1, 2].map((i) => `2027-01-15T08:00:0${i}Z the switch ended with 127 before it began`).join("\n") + "\n";
    expect(mayRetry(old, T0 + 1000, fakeClock())).toBe(false);
    expect(mayRetry(old, T0 + RETRY_WAIT_MS + 3000, fakeClock())).toBe(true);
  });
  test("fail-tick stamps an unstamped last line the first time, then counts on from that stamp", () => {
    const c = fakeClock(5_000, "boot-1");
    const old = [0, 1, 2].map((i) => `2027-01-15T08:00:0${i}Z the switch ended with 127 before it began`).join("\n") + "\n";
    const once = failTick(old, c)!;
    expect(once.split("\n")[2]).toBe("2027-01-15T08:00:02Z run=boot-1@5000 the switch ended with 127 before it began");
    expect(once.split("\n")[1]).toBe("2027-01-15T08:00:01Z the switch ended with 127 before it began");   // only the last line
    expect(mayRetry(once, T0 + 30 * DAY, c)).toBe(false);            // judged by its run time now, not the wall
    c.pass(RETRY_WAIT_MS / 2);
    const twice = failTick(once, c)!;
    expect(twice.split("\n")[2]).toMatch(/^2027-01-15T08:00:02Z run=boot-1@\d+\+\d+ the switch ended/);
    c.pass(RETRY_WAIT_MS / 2);
    expect(mayRetry(twice, T0, c)).toBe(true);
  });
  test("a line the shell stamped reads as one fail-add wrote", () => {
    const c = fakeClock(1000, "0123abcd-0123-4567-89ab-0123456789ab");
    const sh = [0, 1, 2].map((i) => `2027-01-15T08:00:0${i}Z run=0123abcd-0123-4567-89ab-0123456789ab@${1000 + i} the switch ended with 127 before it began`).join("\n") + "\n";
    expect(mayRetry(sh, T0 + 30 * DAY, c)).toBe(false);
    c.pass(RETRY_WAIT_MS - 3);
    expect(mayRetry(sh, T0, c)).toBe(false);
    c.pass(5);
    expect(mayRetry(sh, T0, c)).toBe(true);
  });
});
