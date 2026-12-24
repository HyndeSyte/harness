import { makeFixture } from "../src/dev/fixture";
import {
  AREA_LIST,
  dockSub,
  inMotion,
  notMoving,
  movedLine,
  movedAgoMs,
  isMoving,
  stalled,
  stalledLine,
  motionTitles,
  MOVING_WITHIN_MS,
  CLOCK_SKEW_MS,
  NO_STEP,
  UNCHECKED,
  FUTURE_STEP,
  unchecked,
  motionEmpty,
  unwrittenLine,
  NOT_MOVING,
  motionSummary,
  needsYou,
  nextFromCain,
  notice,
  stateLine,
  talkText,
  THEME_LABEL,
  themeCount,
  tile,
  tileColumns,
  tileLabel,
  whenLine,
  askLine,
  hiddenLine,
  unknownCount,
} from "../src/model";
import { toBoard, type Board } from "../src/snapshot";

const now = new Date("2026-12-03T14:02:00.000Z");
const board = (over = {}): Board => toBoard(makeFixture(now, over));
const fx = board();
const DAY = 86_400_000, H = 3_600_000, MIN = 60_000;
const you = (n: number) => {
  const base = fx.items[0];
  return board({ items: [...Array.from({ length: n }, (_, i) => ({ ...base, id: `Y${i}` })), ...makeFixture(now).items.slice(1)] });
};

describe("the state line, in Cain's voice", () => {
  test("the prototype's line", () => expect(stateLine(fx)).toBe("One thing needs you. Three haven't moved in three days."));
  test("a few, and several with the first up top; never a long count", () => {
    expect(stateLine(you(2))).toBe("A few things need you. Three haven't moved in three days.");
    expect(stateLine(you(5))).toBe("A few things need you. Three haven't moved in three days.");
    expect(stateLine(you(6))).toBe("Several things need you. The first is up top. Three haven't moved in three days.");
    expect(stateLine(you(17))).toBe("Several things need you. The first is up top. Three haven't moved in three days.");
  });
  test("nothing needs him, and nothing open at all", () => {
    expect(stateLine(board({ items: makeFixture(now).items.slice(1) }))).toBe("Nothing needs you. Three haven't moved in three days.");
    // "Cain has it in hand" only when everything not his moved in the last three days.
    expect(stateLine(board({ items: makeFixture(now).items.slice(1, 3) }))).toBe("Nothing needs you. Cain has it in hand.");
    expect(stateLine(board({ items: [fx.items[0], ...makeFixture(now).items.slice(1, 3)] }))).toBe("One thing needs you. Cain has the rest.");
    expect(stateLine(board({ items: [] }))).toBe("Nothing needs you. Cain is working on his own fixes.");
    expect(stateLine(board({ items: [], themes: [] }))).toBe("All clear. Nothing is open.");
    expect(stateLine(board({ items: [fx.items[0]], themes: [] }))).toBe("One thing needs you.");
    // Nor when this update couldn't count the overdue promises: what moves is said, and nothing is vouched for.
    expect(stateLine({ ...board({ items: makeFixture(now).items.slice(1, 3) }), overdue: null })).toBe("Nothing needs you. Two are moving.");
    // Rows still being written up carry no proof: said neutrally, never "Cain has it in hand".
    expect(stateLine(board({ items: [], unwritten_rows: 2 }))).toBe("Nothing needs you. Two are being written up.");
    expect(stateLine(board({ items: [fx.items[0]] }))).toBe("One thing needs you. Cain is working on his own fixes.");
  });
});

describe("where items go", () => {
  test("Needs you is every item that is his move", () => expect(needsYou(fx).map((i) => i.title)).toEqual(["Bike tune-up"]));
  test("Needs you runs most days late first; a tie, one with no promise, and a promise on something not shown change nothing", () => {
    const b = you(5);
    const order = (list: { item: string | null; days: number }[]) => needsYou({ ...b, overdue: { count: list.length, list } }).map((i) => i.id);
    expect(order([])).toEqual(["Y0", "Y1", "Y2", "Y3", "Y4"]);
    // Y3 by its worst promise, not its first or its sum; Y1 and Y2 tie and keep their order.
    expect(order([{ item: "Y2", days: 4 }, { item: "Y3", days: 1 }, { item: "Y3", days: 7 }, { item: "Y1", days: 4 }, { item: "Y4", days: 6 }, { item: null, days: 99 }])).toEqual(["Y3", "Y4", "Y1", "Y2", "Y0"]);
    expect(b.items.slice(0, 5).map((i) => i.id)).toEqual(["Y0", "Y1", "Y2", "Y3", "Y4"]);
  });
  test("Next from Cain is Cain's own work for him, outside Dry dock", () => expect(nextFromCain(fx).map((i) => i.title)).toEqual(["Roof rack for the car"]));
  test("Next from Cain lists the moving ones before the idle ones", () => {
    const f2 = fx.items[2];
    const idle = { ...f2, id: "I1", area: "farm" as const, last_moved: new Date(now.getTime() - 9 * DAY).toISOString() };
    const b = { ...fx, items: [idle, f2] };
    expect(nextFromCain(b).map((i) => i.id)).toEqual(["F2", "I1"]);
    expect(isMoving(b, idle)).toBe(false);
  });
  // Dec 18: moving needs proof, a recorded step in the last three days; who has it is not proof.
  test("Moving now is what moved in the last three days, in the order shown", () =>
    expect(inMotion(fx).map((i) => i.id)).toEqual(["F6", "F2"]));
  test("Not moving is the rest that doesn't need him, Cain's included", () => {
    expect(notMoving(fx).map((i) => i.move)).toEqual(["queued", "queued", "queued", "parked"]);
    const stale = { ...fx.items[2], move: "cain" as const, last_moved: new Date(now.getTime() - 3 * 86_400_000 - 60_000).toISOString() };
    const b = board({ items: [stale] });
    expect(inMotion(b)).toEqual([]);
    expect(notMoving(b).map((i) => i.move)).toEqual(["cain"]);
    const edge = board({ items: [{ ...stale, last_moved: new Date(now.getTime() - 3 * 86_400_000).toISOString() }] });
    expect(inMotion(edge).length).toBe(1);
  });
  test("each row's proof line, and the chip of one not moving", () => {
    expect(movedLine(fx, fx.items[1])).toBe("Last moved 2 hours ago");
    expect(movedLine(fx, fx.items[3])).toBe("Last moved 18 days ago");
    expect(NOT_MOVING).toBe("Not moving");
  });
  test("the In motion row, and rows still being written up in neutral words", () => {
    expect(motionSummary(fx)).toEqual({ title: "2 moving now", line: "Each moved in the last three days. Three more haven't moved in three days. One is parked." });
    // Nothing moving: no "more" after "Nothing moving now".
    expect(motionSummary(board({ items: makeFixture(now).items.slice(3) }))).toEqual({ title: "Nothing moving now", line: "Three haven't moved in three days. One is parked." });
    expect(motionSummary(board({ unwritten_rows: 4 })).line).toBe("Each moved in the last three days. Three more haven't moved in three days. One is parked. Four more are being written up.");
    expect(motionSummary(board({ items: [], unwritten_rows: 1 }))).toEqual({ title: "More on the way", line: "One is being written up." });
    expect(motionSummary(board({ items: [] })).line).toBe("");
  });
});

// The review fixes of Dec 18: one clock, real proof, labels that agree with their section, the same rule
// everywhere, honest words.
const iso = (msBeforeMade: number) => new Date(now.getTime() - msBeforeMade).toISOString();
// F2 (Cain's, vehicles) with its last_moved replaced, built without toBoard so unreadable values get through.
const one = (last_moved: unknown, b: Board = fx) => {
  const item = { ...fx.items[2], last_moved: last_moved as string };
  return { b: { ...b, items: [item] }, item };
};
const section = (b: Board, id: string) => (inMotion(b).some((i) => i.id === id) ? "moving" : notMoving(b).some((i) => i.id === id) ? "still" : "none");

describe("proof must be real", () => {
  test.each([
    ["missing", undefined, "none", NO_STEP],
    ["garbage", "not a time", "none", UNCHECKED],
    ["an ISO time with no offset (a different instant on each phone)", "2026-12-02T14:02:00", "none", UNCHECKED],
    ["one minute after made_at, inside the skew allowance", iso(-MIN), "moving", "Last moved within the hour"],
    ["just past the skew allowance", iso(-CLOCK_SKEW_MS - 1), "none", FUTURE_STEP],
    ["five days after made_at", iso(-5 * DAY), "none", FUTURE_STEP],
    ["exactly three days before", iso(3 * DAY), "moving", "Last moved 3 days ago"],
    ["three days and 1 ms before", iso(3 * DAY + 1), "still", "Last moved over 3 days ago"],
  ])("%s", (_name, lm, where, line) => {
    const { b, item } = one(lm);
    expect(unchecked(b).length).toBe(where === "none" ? 1 : 0);
    expect(section(b, "F2")).toBe(where);
    expect(isMoving(b, item)).toBe(where === "moving");
    expect(movedLine(b, item)).toBe(line);
  });
  test("the window and the allowance are named", () => {
    expect(MOVING_WITHIN_MS).toBe(3 * DAY);
    expect(CLOCK_SKEW_MS).toBe(5 * MIN);
    expect(movedAgoMs(one(iso(-MIN)).b, one(iso(-MIN)).item)).toBe(0);
  });
  test("an unreadable made_at proves nothing: no item is moving or idle, and its line says it can't be checked", () => {
    const b = { ...fx, madeAt: "garbage" };
    expect(inMotion(b)).toEqual([]);
    expect(notMoving(b).map((i) => i.id)).toEqual([]);
    expect(unchecked(b).map((i) => i.id)).toEqual(["F6", "F2", "F4", "F5", "F7", "F3"]);
    expect(movedLine(b, fx.items[1])).toBe(UNCHECKED);
    // The parked one's history can't be told either: it is counted with them (Dec 20), never as parked.
    expect(stateLine(b)).toBe("One thing needs you. Six can't be checked.");
    expect(motionSummary(b, new Date(now.getTime() + 5 * DAY))).toEqual({ title: "Can't tell what's moving", line: "Six can't be checked." });
  });
});

describe("the label agrees with its section", () => {
  test.each([
    [2 * DAY + 23 * H, "moving", "Last moved 2 days ago"],
    [3 * DAY, "moving", "Last moved 3 days ago"],
    [3 * DAY + MIN, "still", "Last moved over 3 days ago"],
    [4 * DAY, "still", "Last moved 4 days ago"],
    [5 * H, "moving", "Last moved 5 hours ago"],
    [H, "moving", "Last moved an hour ago"],
    [DAY + H, "moving", "Last moved a day ago"],
  ])("%d ms before made_at", (ms, where, line) => {
    const { b, item } = one(iso(ms));
    expect(section(b, "F2")).toBe(where);
    expect(movedLine(b, item)).toBe(line);
  });
  test("swept across ten days: nothing under Moving reads past three days, nothing under Not moving reads three or less", () => {
    for (let ms = 0; ms <= 10 * DAY; ms += 7 * MIN) {
      const { b, item } = one(iso(ms));
      const line = movedLine(b, item);
      const days = /(\d+) days ago/.exec(line);
      if (isMoving(b, item)) {
        expect(line).not.toMatch(/over/);
        if (days) expect(Number(days[1])).toBeLessThanOrEqual(3);
      } else {
        expect(line === "Last moved over 3 days ago" || (!!days && Number(days[1]) >= 4)).toBe(true);
      }
    }
  });
});

describe("one clock: everything against made_at", () => {
  const later = (ms: number) => new Date(now.getTime() + ms);
  test("the section and the line don't move with this device's clock", () => {
    // Five days on, F2 (moved two days before the snapshot) is still under Moving, and its line still
    // says two days, not seven.
    expect(inMotion(fx).map((i) => i.id)).toEqual(["F6", "F2"]);
    expect(movedLine(fx, fx.items[2])).toBe("Last moved 2 days ago");
  });
  test("an old snapshot's titles say when they were true", () => {
    expect(motionTitles(fx, later(H))).toEqual({ moving: "Moving now", still: "Not moving" });
    expect(motionTitles(fx, later(4 * H))).toEqual({ moving: "Moving as of 2:02 PM", still: "Not moving as of 2:02 PM" });
    expect(motionTitles(fx, later(5 * DAY))).toEqual({ moving: "Moving as of Thursday", still: "Not moving as of Thursday" });
    expect(motionSummary(fx, later(H)).title).toBe("2 moving now");
    expect(motionSummary(fx, later(5 * DAY)).title).toBe("2 moving as of Thursday");
    expect(motionSummary(board({ items: makeFixture(now).items.slice(3) }), later(26 * H)).title).toBe("Nothing moving as of yesterday at 2:02 PM");
  });
});

describe("the same rule everywhere", () => {
  test("Moving, Not moving and Can't be checked cover every item that isn't his move exactly once", () => {
    const mixed = {
      ...fx,
      items: [
        ...fx.items,
        { ...fx.items[2], id: "G1", last_moved: "garbage" },
        { ...fx.items[2], id: "G2", last_moved: iso(-DAY) },
        { ...fx.items[2], id: "G3", last_moved: iso(3 * DAY + 1) },
        { ...fx.items[6], id: "G4", last_moved: iso(H) },
      ],
    };
    for (const b of [fx, mixed, { ...fx, madeAt: "garbage" }]) {
      const ids = [...inMotion(b), ...notMoving(b), ...unchecked(b)].map((i) => i.id).sort();
      expect(ids).toEqual(b.items.filter((i) => i.move !== "you").map((i) => i.id).sort());
      expect(new Set(ids).size).toBe(ids.length);
      for (const i of b.items) expect(isMoving(b, i)).toBe(inMotion(b).includes(i));
    }
  });
});

describe("honest words", () => {
  test("rows being written up never make Cain 'have it'", () => {
    expect(stateLine(board({ items: [fx.items[0]], unwritten_rows: 2 }))).toBe("One thing needs you. Two are being written up.");
    expect(stateLine(board({ items: [fx.items[0], fx.items[1]], unwritten_rows: 2 }))).toBe("One thing needs you. One is moving.");
    expect(stateLine(board({ items: makeFixture(now).items.slice(1, 3), unwritten_rows: 1 }))).toBe("Nothing needs you. Two are moving.");
  });
  test("long counts are capped as the asks line is", () => {
    expect(stalledLine(1)).toBe("One hasn't moved in three days.");
    expect(stalledLine(12)).toBe("Twelve haven't moved in three days.");
    expect(stalledLine(40)).toBe("Many haven't moved in three days.");
    expect(stalledLine(40, true)).toBe("Many more haven't moved in three days.");
    const idle = (n: number) => Array.from({ length: n }, (_, k) => ({ ...fx.items[3], id: `Q${k}` }));
    for (const [n, w] of [[1, "One hasn't"], [12, "Twelve haven't"], [40, "Many haven't"]] as const) {
      expect(motionSummary({ ...fx, items: idle(n) }).line).toBe(`${w} moved in three days.`);
      expect(motionSummary({ ...fx, items: [fx.items[1], ...idle(n)] }).line).toBe(`Each moved in the last three days. ${w.replace(" ", " more ")} moved in three days.`);
      expect(stateLine({ ...fx, items: idle(n) })).toBe(`Nothing needs you. ${w} moved in three days.`);
    }
  });
  test("parked items are listed under Not moving but raise no alarm", () => {
    const parked = fx.items[6];
    expect(parked.move).toBe("parked");
    const b = { ...fx, items: [fx.items[1], fx.items[2], parked] };
    expect(notMoving(b).map((i) => i.id)).toEqual(["F3"]);
    expect(stalled(b)).toEqual([]);
    expect(movedLine(b, parked)).toBe("Last moved 18 days ago");
    expect(stateLine(b)).toBe("Nothing needs you. Two are moving.");
    expect(motionSummary(b).line).toBe("Each moved in the last three days. One is parked.");
    expect(stateLine({ ...fx, items: [parked] })).toBe("Nothing needs you. One is parked.");
    expect(stateLine({ ...fx, items: [fx.items[0], parked] })).toBe("One thing needs you. One is parked.");
  });
});

describe("tiles", () => {
  test("the nine areas, in their fixed order", () =>
    expect(AREA_LIST.map((a) => a.name)).toEqual(["Farm", "Family", "Home", "Money", "Health", "Vehicles", "Outdoors", "Dry dock", "Everything else"]));
  test("each tile's line and spoken label", () => {
    expect(AREA_LIST.map((a) => tileLabel(fx, a.id))).toEqual([
      "Farm, nothing open",
      "Family, nothing open",
      "Home, Pick a paint colour for the hall",
      "Money, nothing open",
      "Health, nothing open",
      "Vehicles, Roof rack for the car",
      "Outdoors, needs you",
      "Dry dock, 38 fixes, 2 you asked for",
      "Everything else, 2 things",
    ]);
    expect(tile(fx, "outdoors")).toMatchObject({ line: "Needs you", needsYou: true, quiet: false });
    expect(tile(fx, "farm")).toMatchObject({ line: "Nothing open", quiet: true, needsYou: false });
  });
  test("two columns at large text or a narrow screen, else three", () => {
    expect(tileColumns(390, 1)).toBe(3);
    expect(tileColumns(320, 1)).toBe(2);
    expect(tileColumns(390, 1.3)).toBe(2);
    expect(tileColumns(1200, 1)).toBe(3);
  });
});

describe("Dry dock", () => {
  test("the themes in plain words, with paused only when there are some", () => {
    expect(THEME_LABEL.installs.title).toBe("Installing and recovering on his own");
    expect(THEME_LABEL.checks.title).toBe("How his work gets checked");
    expect(THEME_LABEL.calendars.title).toBe("Your calendars");
    expect(THEME_LABEL.discord.title).toBe("Talking with you on Discord");
    expect(THEME_LABEL.app.title).toBe("This app");
    expect(THEME_LABEL.other.title).toBe("Other fixes");
    expect(themeCount({ count: 18, paused: 3 })).toBe("18 · 3 paused");
    expect(themeCount({ count: 10, paused: 0 })).toBe("10");
  });
  test("the line under the title says when something there needs him", () => {
    expect(dockSub(fx)).toBe("Where Cain gets better. Nothing here needs you.");
  });
});

describe("item words", () => {
  const first = fx.items[0];
  test("the sheet's line and the card's line", () => {
    expect(whenLine(first, now)).toBe("Outdoors · You asked 18 days ago · moved 3 days ago");
    expect(askLine(first, now)).toBe("Outdoors · you asked 18 days ago");
    const listed = fx.items.find((i) => i.title === "Renew library card")!;
    expect(whenLine(listed, now)).toBe("Everything else · On the list 18 days");
  });
  test("what Send copies", () => {
    expect(talkText("Bike tune-up", " Yes, book me a tune-up slot this week. ")).toBe("About Bike tune-up: Yes, book me a tune-up slot this week.");
    expect(talkText(null, "Hello")).toBe("Hello");
  });
});

describe("the calm notice", () => {
  const at = "2026-12-03T14:02:00.000Z";
  test("nothing to say when ready or loading", () => {
    expect(notice("ready", null, at, now)).toBeNull();
    expect(notice("loading", null, null, now)).toBeNull();
  });
  test("an old snapshot says nothing: a quiet list isn't a fault (Dec 5)", () => {
    expect(notice("stale", null, "2026-12-03T11:00:00.000Z", now)).toBeNull();
    expect(notice("stale", null, "2026-12-01T20:00:00.000Z", now)).toBeNull();
  });
  test("offline, a failed refresh: plain words and one Retry", () => {
    expect(notice("offline", "offline", at, now)).toEqual({ text: "You're offline. Showing what came in at 2:02 PM.", action: "retry" });
    expect(notice("problem", "unreadable", at, now)).toEqual({ text: "Couldn't get the newest update. Showing what came in at 2:02 PM.", action: "retry" });
    expect(notice("failed", "offline", null, now)).toEqual({ text: "You're offline, so there's nothing to show yet.", action: "retry" });
  });
  test("a day or more old: said by calendar day, never 'for yesterday'", () => {
    expect(notice("offline", "offline", "2026-12-02T08:00:00.000Z", now)?.text).toBe("You're offline. Showing what came in yesterday at 8:00 AM.");
    expect(notice("problem", "unreadable", "2026-12-01T20:00:00.000Z", now)?.text).toBe("Couldn't get the newest update. Showing what came in on Tuesday.");
  });
  test("a sign-in that ran out reloads; a refusal offers nothing to press", () => {
    expect(notice("failed", "signin", null, now)).toEqual({ text: "Your sign-in ran out.", action: "signin" });
    expect(notice("problem", "notallowed", at, now)?.action).toBeNull();
  });
  test("a page too old for the newest update says that, and offers Reload, never a sign-in", () => {
    expect(notice("problem", "unsupported", at, now)).toEqual({ text: "This page is out of date, so it can't read the newest update. Showing what came in at 2:02 PM.", action: "reload" });
  });
  test("no word of the notices is an apology or an alarm", () => {
    const all = (["stale", "offline", "problem", "failed"] as const).flatMap((c) =>
      (["unreadable", "unverified", "unsupported", "signin", "notallowed", "offline"] as const).map((r) => notice(c, r, at, now)?.text ?? ""),
    );
    for (const t of all) expect(t).not.toMatch(/sorry|error|fail|warning|urgent|!/i);
  });
});

describe("rows not shown", () => {
  test("one quiet count, or nothing", () => {
    expect(hiddenLine(board())).toBeNull();
    expect(hiddenLine(board({ skipped_rows: 1 }))).toBe("1 more isn't shown here.");
    expect(hiddenLine(board({ excluded_rows: 2, skipped_rows: 1 }))).toBe("3 more aren't shown here.");
  });
});

describe("the follow-ups", () => {
  const row = (id: string, last_moved: unknown) => ({ ...fx.items[2], id, last_moved: last_moved as string });
  const later = new Date(now.getTime() + 5 * DAY);

  test("unknown history is kept apart from verified idle", () => {
    const b = { ...fx, items: [fx.items[0], row("K1", iso(H)), row("K2", iso(9 * DAY)), row("U1", undefined), row("U2", "2026-12-02T14:02:00"), row("U3", iso(-DAY))] };
    expect([inMotion(b), stalled(b), unchecked(b)].map((l) => l.map((i) => i.id))).toEqual([["K1"], ["K2"], ["U1", "U2", "U3"]]);
    expect(stateLine(b)).toBe("One thing needs you. One hasn't moved in three days. Three can't be checked.");
    expect(motionSummary(b).line).toBe("Each moved in the last three days. One more hasn't moved in three days. Three more can't be checked.");
    expect(motionEmpty({ ...fx, items: [row("U1", "garbage")] })).toBe("Nothing is known to have moved in the three days before this update.");
    expect(stateLine({ ...fx, items: [row("K1", iso(H)), row("U1", "")] })).toBe("Nothing needs you. One can't be checked.");
  });

  test("overdue promises are said on every branch, once, after what stands still, can't be checked or moves", () => {
    const late = { overdue: { count: 2, list: [{ item: null, days: 9 }, { item: null, days: 1 }] } }, two = "Two promises are overdue.";
    const [ask, moving, idle, unsure] = [fx.items[0], fx.items[1], row("K1", iso(4 * DAY)), row("U1", "")], parked = { ...row("L1", iso(4 * DAY)), move: "parked" as const };
    const six = Array.from({ length: 6 }, (_, i) => ({ ...ask, id: `Q${i}` }));
    const say = (items: typeof fx.items, o = {}) => stateLine({ ...fx, themes: [], items, ...late, ...o });
    expect(say([idle])).toBe(`Nothing needs you. One hasn't moved in three days. ${two}`);
    expect(say([unsure])).toBe(`Nothing needs you. One can't be checked. ${two}`);
    expect(say([idle, unsure])).toBe(`Nothing needs you. One hasn't moved in three days. One can't be checked. ${two}`);
    expect(say([moving])).toBe(`Nothing needs you. ${two}`);
    expect(say([moving, parked])).toBe(`Nothing needs you. One is moving. ${two}`);
    expect(say([parked])).toBe(`Nothing needs you. One is parked. ${two}`);
    expect(say([], { unwritten: 2 })).toBe(`Nothing needs you. Two are being written up. ${two}`);
    expect(say([ask, idle])).toBe(`One thing needs you. One hasn't moved in three days. ${two}`);
    expect(say([ask])).toBe(`One thing needs you. ${two}`);
    expect(say(six)).toBe(`Several things need you. The first is up top. ${two}`);
    expect(say([...six, idle])).toBe(`Several things need you. The first is up top. One hasn't moved in three days. ${two}`);
  });

  test("a parked item never counts as moving", () => {
    const held = { ...fx.items[6], last_moved: iso(H) };
    const b = { ...fx, items: [held] };
    expect([held.move, isMoving(b, held), notMoving(b).length]).toEqual(["parked", false, 1]);
    expect([stateLine(b), motionSummary(b).title]).toEqual(["Nothing needs you. One is parked.", "Nothing moving now"]);
    expect(stateLine({ ...fx, items: [fx.items[0], fx.items[1], held] })).toBe("One thing needs you. One is moving.");
  });

  test("an old snapshot is said as old", () => {
    expect(stateLine(fx, later)).toBe("One thing needs you. Three haven't moved in three days, as of Thursday.");
    expect(stateLine(board({ items: makeFixture(now).items.slice(1, 3) }), later)).toBe("Nothing needs you. Cain has it in hand, as of Thursday.");
    expect(motionSummary(fx, later).line).toBe("Each moved in the three days before this update. Three more haven't moved in the three days before this update. One is parked.");
    expect(movedLine(fx, row("K", iso(10 * MIN)), later)).toBe("Last moved within the hour before this update");
  });

  test("six asks with nothing known idle still say what can't be checked; rows being written up are counted in words", () => {
    const asks = Array.from({ length: 6 }, (_, k) => ({ ...fx.items[0], id: `Y${k}` }));
    expect(stateLine({ ...fx, items: [...asks, fx.items[1], row("U", "garbage")] })).toBe("Several things need you. The first is up top. One can't be checked.");
    expect(stateLine({ ...fx, items: [...asks, fx.items[1]] })).toBe("Several things need you. The first is up top.");
    expect(motionSummary(board({ items: makeFixture(now).items.slice(6), unwritten_rows: 2 })).line).toBe("One is parked. Two more are being written up.");
    expect(unwrittenLine(board({ unwritten_rows: 40 }))).toBe("Many more are being written up.");
  });
});

// Dec 20: the follow-ups to the first outside review of the In motion proof's follow-ups.
describe("the second follow-ups", () => {
  const row = (id: string, last_moved: unknown, move = fx.items[2].move) => ({ ...fx.items[2], id, move, last_moved: last_moved as string });
  const parked = (id: string, last_moved: unknown) => ({ ...fx.items[6], id, last_moved: last_moved as string });
  const asks = (n: number) => Array.from({ length: n }, (_, k) => ({ ...fx.items[0], id: `Y${k}` }));
  const later = new Date(now.getTime() + 5 * DAY);
  // One known idle (K2) and three that can't be checked (U1 to U3).
  const mixed = [row("K2", iso(9 * DAY)), row("U1", undefined), row("U2", "garbage"), row("U3", iso(-DAY))];

  test("the state line never drops the unknown count beside the stalled one", () => {
    expect(stateLine({ ...fx, items: mixed })).toBe("Nothing needs you. One hasn't moved in three days. Three can't be checked.");
    expect(stateLine({ ...fx, items: [fx.items[0], ...mixed] })).toBe("One thing needs you. One hasn't moved in three days. Three can't be checked.");
    expect(stateLine({ ...fx, items: [...asks(6), ...mixed] })).toBe("Several things need you. The first is up top. One hasn't moved in three days. Three can't be checked.");
  });

  // Third follow-ups, item 1: six asks, none verified stalled, three that can't be checked.
  test("many asks with nothing stalled still say the unknown count", () => {
    const unknownOnly = [row("U1", undefined), row("U2", "garbage"), row("U3", iso(-DAY))];
    expect(stateLine({ ...fx, items: [...asks(6), ...unknownOnly] })).toBe("Several things need you. The first is up top. Three can't be checked.");
    expect(stateLine({ ...fx, items: [...asks(6), ...unknownOnly] }, later)).toBe("Several things need you. The first is up top. Three can't be checked, as of Thursday.");
  });

  test("Can't tell what's moving only when nothing is known still; otherwise both counts", () => {
    expect(motionSummary({ ...fx, items: [row("U1", "garbage")] }).title).toBe("Can't tell what's moving");
    expect(motionSummary({ ...fx, items: mixed })).toEqual({ title: "1 not moving, 3 unknown", line: "One hasn't moved in three days. Three can't be checked." });
    expect(motionSummary({ ...fx, items: mixed }, later).title).toBe("1 not moving, 3 unknown as of Thursday");
  });

  test("an old snapshot dates every branch of the state line", () => {
    // Asks only.
    expect(stateLine(board({ items: [fx.items[0]], themes: [] }), later)).toBe("One thing needs you, as of Thursday.");
    // More than five asks, with and without a count.
    expect(stateLine({ ...fx, items: asks(6) }, later)).toBe("Several things need you. The first is up top, as of Thursday.");
    expect(stateLine({ ...fx, items: [...asks(6), ...mixed] }, later)).toBe(
      "Several things need you. The first is up top. One hasn't moved in three days. Three can't be checked, as of Thursday.",
    );
    // Cain's own fixes only.
    expect(stateLine(board({ items: [] }), later)).toBe("Nothing needs you. Cain is working on his own fixes, as of Thursday.");
    // Nothing open.
    expect(stateLine(board({ items: [], themes: [] }), later)).toBe("All clear. Nothing is open, as of Thursday.");
    // Unknown only.
    expect(stateLine({ ...fx, items: [row("U1", "garbage")] }, later)).toBe("Nothing needs you. One can't be checked, as of Thursday.");
  });

  test("an old snapshot dates every title and the unchecked line of the In motion row", () => {
    expect(motionSummary({ ...fx, items: [row("U1", "garbage")] }, later)).toEqual({ title: "Can't tell what's moving as of Thursday", line: "One can't be checked as of Thursday." });
    expect(motionSummary(board({ items: [], unwritten_rows: 1 }), later)).toEqual({ title: "More on the way as of Thursday", line: "One is being written up." });
    expect(motionSummary({ ...fx, items: [fx.items[1], row("U1", "garbage")] }, later)).toEqual({
      title: "1 moving as of Thursday",
      line: "Each moved in the three days before this update. One more can't be checked as of Thursday.",
    });
    expect(motionSummary({ ...fx, items: [fx.items[3]] }, later).title).toBe("Nothing moving as of Thursday");
  });

  test("the empty Moving section never says nothing has moved beside a parked row that moved", () => {
    // A recently parked item, nothing else moving.
    const held = { ...fx, items: [parked("P1", iso(H)), row("K2", iso(9 * DAY))] };
    expect(inMotion(held)).toEqual([]);
    expect(movedLine(held, held.items[0])).toBe("Last moved an hour ago");
    expect(motionEmpty(held)).toBe("Nothing that isn't parked has moved in the three days before this update.");
    // An unchecked parked item, nothing else moving: counted as unknown.
    const blind = { ...fx, items: [parked("P2", "garbage"), row("K2", iso(9 * DAY))] };
    expect(motionEmpty(blind)).toBe("Nothing is known to have moved in the three days before this update.");
    // Neither: the plain words.
    expect(motionEmpty({ ...fx, items: [row("K2", iso(9 * DAY))] })).toBe("Nothing has moved in the three days before this update.");
  });

  // Third follow-ups, item 3: one rule for Home and In motion. It is listed under Can't be checked (with its
  // Parked chip), not under Not moving, as Home counts it with the unknown ones.
  test("a parked item whose step can't be read is Parked, can't be checked, and counted as unknown", () => {
    const p = parked("P2", "garbage");
    const b = { ...fx, items: [p, row("K2", iso(9 * DAY))] };
    expect(movedLine(b, p)).toBe(UNCHECKED);
    expect(notMoving(b).map((i) => i.id)).toEqual(["K2"]);
    expect(unchecked(b).map((i) => i.id)).toEqual(["P2"]);
    expect(unknownCount(b)).toBe(unchecked(b).length);
    expect(motionSummary(b)).toEqual({ title: "1 not moving, 1 unknown", line: "One hasn't moved in three days. One can't be checked." });
    expect(stateLine({ ...fx, items: [p] })).toBe("Nothing needs you. One can't be checked.");
    expect(motionSummary({ ...fx, items: [p] })).toEqual({ title: "Can't tell what's moving", line: "One can't be checked." });
  });

  test("more beside rows being written up whenever any other item is listed above them", () => {
    expect(unwrittenLine(board({ items: makeFixture(now).items.slice(6), unwritten_rows: 2 }))).toBe("Two more are being written up.");
    expect(unwrittenLine({ ...fx, items: [fx.items[3]], unwritten: 1 })).toBe("One more is being written up.");
    expect(unwrittenLine({ ...fx, items: [row("U1", "garbage")], unwritten: 2 })).toBe("Two more are being written up.");
    // Only his own items, or none: nothing is listed above, so no "more".
    expect(unwrittenLine({ ...fx, items: [fx.items[0]], unwritten: 2 })).toBe("Two are being written up.");
    expect(unwrittenLine(board({ items: [], unwritten_rows: 2 }))).toBe("Two are being written up.");
  });
});
