// The outage count (src/outages.ts): what is one outage, what is none, and each reason it refuses to count.
// The service's answers have the shape its API page shows; every value is made up.
import { describe, expect, test } from "bun:test";
import { COUNT_FROM, countOutages, JOIN_MS, pickCheck, Refused, RULES, SHORTEST_MS, startOf, WINDOW_DAYS, type Rules } from "./src/outages";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.parse("2027-03-20T12:00:00Z");
const OLD = NOW - 50 * DAY;
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "+00:00");

const EXAMPLE: Rules = {
  from: "2027-01-10T00:00:00Z",
  app: { name: "example-app", periodS: 300, graceS: 600 },
  parts: { name: "example-parts", periodS: 300, graceS: 1200 },
};
type Over = Record<string, unknown>;
const check = (which: "app" | "parts", over: Over = {}): Over => ({
  name: EXAMPLE[which].name, grace: EXAMPLE[which].graceS, status: "up", last_ping: iso(NOW - MIN), manual_resume: false,
  unique_key: (which === "app" ? "a" : "b").repeat(40), timeout: 300, ...over,
});
const both = (app: Over = {}, parts: Over = {}) => ({ checks: [check("app", app), check("parts", parts), check("app", { name: "another" })] });
const up = (t: number) => ({ timestamp: iso(t), up: 1 });
const down = (t: number) => ({ timestamp: iso(t), up: 0 });
// A down time of `mins` minutes that began `ago` before now, newest change first as the service lists them.
const out = (ago: number, mins: number) => [up(NOW - ago + mins * MIN), down(NOW - ago)];

// The answer, or the word it refuses with.
type Service = { checks?: unknown; app?: unknown; parts?: unknown };
function count({ checks = both(), app = [up(OLD)], parts = [up(OLD)] }: Service, rules = EXAMPLE) {
  try {
    const from = startOf(rules, NOW);
    return countOutages(from, [[pickCheck(rules.app, checks), app], [pickCheck(rules.parts, checks), parts]], NOW);
  } catch (e) {
    if (e instanceof Refused) return e.why;
    throw e;
  }
}
const counted = (n: number, open = false, days = 30) => ({ v: 1, state: "counted", days, count: n, open });

describe("what the count rests on", () => {
  // The rules COUNT_FROM was set for. To change a rule once counting is on, set a new COUNT_FROM, then both
  // of these; while it is blank nothing is pinned.
  const PINNED = { from: "", rules: "" };
  const line = (r: Rules, join = JOIN_MS, shortest = SHORTEST_MS) => JSON.stringify([r.app, r.parts, join, shortest, WINDOW_DAYS]);
  const drift = (from: string, rules: string, pin = PINNED) => from !== "" && (pin.from !== from || pin.rules !== rules);

  test("COUNT_FROM is blank, or a time set for exactly these rules with every value filled in", () => {
    expect(RULES.from).toBe(COUNT_FROM);
    expect(drift(COUNT_FROM, line(RULES))).toBe(false);
    if (COUNT_FROM) expect(startOf(RULES, Infinity)).toBeGreaterThan(0);
  });
  test("a setting or a 10 minute rule changed under the old COUNT_FROM fails", () => {
    const pin = { from: EXAMPLE.from, rules: line(EXAMPLE) };
    expect(drift(EXAMPLE.from, line(EXAMPLE), pin)).toBe(false);
    expect(drift(EXAMPLE.from, line({ ...EXAMPLE, app: { ...EXAMPLE.app, graceS: 1500 } }), pin)).toBe(true);
    expect(drift(EXAMPLE.from, line(EXAMPLE, 5 * MIN), pin)).toBe(true);
    expect(drift(EXAMPLE.from, line(EXAMPLE, JOIN_MS, 5 * MIN), pin)).toBe(true);
    expect(drift("2027-02-01T00:00:00Z", line(EXAMPLE), pin)).toBe(true);
  });
  test("a missing or bad value, one name for both, or a start still ahead: refused", () => {
    for (const which of ["app", "parts"] as const)
      for (const field of ["name", "periodS", "graceS"]) expect(count({}, { ...EXAMPLE, [which]: { ...EXAMPLE[which], [field]: null } })).toBe("setup");
    for (const over of [{ from: "soon" }, { from: "" }, { from: iso(NOW + DAY) }, { parts: EXAMPLE.app }]) expect(count({}, { ...EXAMPLE, ...over })).toBe("setup");
  });
});

describe("counting", () => {
  test("none; one from either check; both down together are one, open while either is", () => {
    expect(count({})).toEqual(counted(0));
    expect(count({ app: [], parts: [] })).toEqual(counted(0));
    expect(count({ parts: [...out(5 * DAY, 60), up(OLD)] })).toEqual(counted(1));
    expect(count({ app: [...out(5 * DAY, 60), up(OLD)], parts: [...out(5 * DAY - 15 * MIN, 90), up(OLD)] })).toEqual(counted(1));
    expect(count({ app: [...out(2 * HOUR, 60), up(OLD)], checks: both({}, { status: "down" }), parts: [down(NOW - 90 * MIN), up(OLD)] })).toEqual(counted(1, true));
  });
  test("the parts check down for hours while the app check stays up: one, not over", () => {
    expect(count({ checks: both({}, { status: "down", last_ping: iso(NOW - 3 * HOUR) }), parts: [down(NOW - 2 * HOUR), up(OLD)] })).toEqual(counted(1, true));
  });
  test("gaps of 9 and 11 minutes: one, then two; down for 9, 10 and 12 minutes: none, one, one", () => {
    const pair = (gap: number) => [...out(DAY - (20 + gap) * MIN, 20), ...out(DAY, 20), up(OLD)];
    expect([count({ app: pair(9) }), count({ app: pair(11) })]).toEqual([counted(1), counted(2)]);
    for (const [mins, n] of [[1, 0], [9, 0], [10, 1], [12, 1]]) expect([mins, count({ app: [...out(DAY, mins), up(OLD)] })]).toEqual([mins, counted(n)]);
  });
  test("a long outage in one check covers short ones inside it", () => {
    expect(count({ app: [...out(DAY, 300), up(OLD)], parts: [...out(DAY - 200 * MIN, 20), ...out(DAY - 30 * MIN, 20), up(OLD)] })).toEqual(counted(1));
  });
  test("the window: 30 days, or since COUNT_FROM; an outage counts when any part is inside", () => {
    expect(count({ app: [...out(31 * DAY, 60), up(OLD)] })).toEqual(counted(0));
    expect(count({ app: [...out(30 * DAY + 30 * MIN, 60), up(OLD)] })).toEqual(counted(1));
    const since = (ago: number): Rules => ({ ...EXAMPLE, from: iso(NOW - ago) });
    expect(count({ app: [...out(2 * DAY, 60), ...out(5 * DAY, 60), up(OLD)] }, since(3 * DAY + HOUR))).toEqual(counted(1, false, 3));
    expect(count({}, since(HOUR))).toEqual(counted(0, false, 0));
  });
  test("down with no stored change: from the missed ping, so open after 10 minutes", () => {
    const late = (mins: number) => count({ checks: both({ status: "down", last_ping: iso(NOW - (15 + mins) * MIN) }) });
    expect([late(9), late(10)]).toEqual([counted(0), counted(1, true)]);
  });
  test("a late ping still counts as up; a pause the next ping ended in minutes is none", () => {
    expect(count({ checks: both({ status: "grace", last_ping: iso(NOW - 8 * MIN) }), app: [...out(DAY, 4), up(OLD)] })).toEqual(counted(0));
  });
  test("the same changes in another order, twice over, or in the API's other shape: the same number", () => {
    const list = [...out(DAY, 20), ...out(3 * DAY, 45), up(OLD)];
    for (const app of [list, [...list].reverse(), [...list, ...list], { flips: list }]) expect(count({ app })).toEqual(counted(2));
  });
  test("down and up in the same second leaves it as it was", () => {
    const t = NOW - DAY;
    expect(count({ app: [up(t), down(t), up(OLD)] })).toEqual(counted(0));
    expect(count({ app: [up(t + 5 * MIN), down(t), up(t), down(t - 5 * MIN), up(OLD)] })).toEqual(counted(1));
  });
});

describe("refused, never a lower number", () => {
  test("a name missing or found twice", () => {
    expect(count({ checks: { checks: [check("app")] } })).toBe("names");
    expect(count({ checks: { checks: [check("app"), check("parts"), check("parts")] } })).toBe("names");
  });
  test("a setting that isn't the expected one, on either check", () => {
    for (const over of [{ grace: 1500 }, { timeout: 600 }, { timeout: undefined, schedule: "*/5 * * * *" }, { schedule: "* * * * *" }, { manual_resume: true }, { manual_resume: undefined }])
      expect([over, count({ checks: both(over) }), count({ checks: both({}, over) })]).toEqual([over, "settings", "settings"]);
  });
  test("paused, never pinged, or a status it doesn't know", () => {
    expect(count({ checks: both({ status: "paused" }) })).toBe("paused");
    expect(count({ checks: both({}, { status: "new", last_ping: null }) })).toBe("new");
    expect(count({ checks: both({ last_ping: null }) })).toBe("new");
    expect(count({ checks: both({ status: "started" }) })).toBe("shape");
  });
  test("the status and the stored changes disagree", () => {
    expect(count({ app: [down(NOW - DAY), up(OLD)] })).toBe("status");
    expect(count({ checks: both({ status: "down", last_ping: iso(NOW - DAY) }), app: [up(NOW - HOUR), down(NOW - DAY), up(OLD)] })).toBe("status");
    expect(count({ checks: both({ status: "down" }) })).toBe("status");
  });
  test("a check made again inside the window", () => {
    expect(count({ app: [up(NOW - 5 * DAY)] })).toBe("history");
    expect(count({ parts: [...out(DAY, 60), up(NOW - 5 * DAY)] })).toBe("history");
  });
  test("a key that can write: any check shown with its ping or update address", () => {
    for (const field of ["ping_url", "update_url"]) expect(count({ checks: { checks: [...both().checks, check("app", { name: "third", [field]: "https://ping.example/x" })] } })).toBe("key");
  });
  test("an answer of another shape", () => {
    for (const checks of [null, "x", [], { checks: {} }, { checks: [1] }, both({ unique_key: "../x" }), both({ last_ping: "today" })]) expect(count({ checks })).toBe("shape");
    for (const app of [null, "x", { flips: {} }, [1], [{ timestamp: "yesterday", up: 1 }], [{ timestamp: iso(OLD), up: true }], [{ timestamp: iso(OLD) }], [down(NOW + HOUR)]])
      expect([app, count({ app })]).toEqual([app, "shape"]);
  });
});
