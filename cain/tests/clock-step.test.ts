// Expiries in run time (own-user review, point 1): the Pi has no clock chip, so its wall clock may be
// unsynchronized and step either way. Nothing the link or the switch keeps for a time may expire
// early because of it: the request log (8 days), the lost-store marker (8 days) and the 6-hour wait
// after three failed switches. Each is judged by boot id and time since boot, never Date.now().
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEEP_MS, RequestLog } from "../rootfs/opt/cain/link/auth";
import { carry, ranSince, systemClock } from "../rootfs/opt/cain/link/clock";
import { stateFile } from "../rootfs/opt/cain/link/publish";
import { failLine, mayRetry, RETRY_WAIT_MS } from "../rootfs/opt/cain/c1/tools";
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
