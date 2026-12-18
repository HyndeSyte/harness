import { makeFixture } from "../src/dev/fixture";
import {
  AREA_LIST,
  dockSub,
  inMotion,
  notMoving,
  movedLine,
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
} from "../src/model";
import { toBoard, type Board } from "../src/snapshot";

const now = new Date("2026-12-03T14:02:00.000Z");
const board = (over = {}): Board => toBoard(makeFixture(now, over));
const fx = board();
const you = (n: number) => {
  const base = fx.items[0];
  return board({ items: [...Array.from({ length: n }, (_, i) => ({ ...base, id: `Y${i}` })), ...makeFixture(now).items.slice(1)] });
};

describe("the state line, in Cain's voice", () => {
  test("the prototype's line", () => expect(stateLine(fx)).toBe("One thing needs you. Four haven't moved in three days."));
  test("a few, and several with the first up top; never a long count", () => {
    expect(stateLine(you(2))).toBe("A few things need you. Four haven't moved in three days.");
    expect(stateLine(you(5))).toBe("A few things need you. Four haven't moved in three days.");
    expect(stateLine(you(6))).toBe("Several things need you. The first is up top.");
    expect(stateLine(you(17))).toBe("Several things need you. The first is up top.");
  });
  test("nothing needs him, and nothing open at all", () => {
    expect(stateLine(board({ items: makeFixture(now).items.slice(1) }))).toBe("Nothing needs you. Four haven't moved in three days.");
    // "Cain has it in hand" only when everything not his moved in the last three days.
    expect(stateLine(board({ items: makeFixture(now).items.slice(1, 3) }))).toBe("Nothing needs you. Cain has it in hand.");
    expect(stateLine(board({ items: [fx.items[0], ...makeFixture(now).items.slice(1, 3)] }))).toBe("One thing needs you. Cain has the rest.");
    expect(stateLine(board({ items: [] }))).toBe("Nothing needs you. Cain is working on his own fixes.");
    expect(stateLine(board({ items: [], themes: [] }))).toBe("All clear. Nothing is open.");
    expect(stateLine(board({ items: [fx.items[0]], themes: [] }))).toBe("One thing needs you.");
    expect(stateLine(board({ items: [], unwritten_rows: 2 }))).toBe("Nothing needs you. Cain has it in hand.");
    expect(stateLine(board({ items: [fx.items[0]] }))).toBe("One thing needs you. Cain is working on his own fixes.");
  });
});

describe("where items go", () => {
  test("Needs you is every item that is his move", () => expect(needsYou(fx).map((i) => i.title)).toEqual(["Deer season"]));
  test("Next from Cain is Cain's own work for him, outside Dry dock", () => expect(nextFromCain(fx).map((i) => i.title)).toEqual(["Second vehicle"]));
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
    expect(movedLine(fx.items[1], now)).toBe("Last moved today");
    expect(movedLine(fx.items[3], now)).toBe("Last moved 18 days ago");
    expect(NOT_MOVING).toBe("Not moving");
  });
  test("the In motion row, and rows still being written up in neutral words", () => {
    expect(motionSummary(fx)).toEqual({ title: "2 moving now", line: "Each moved in the last three days. Four more haven't moved in three days." });
    expect(motionSummary(board({ items: makeFixture(now).items.slice(3) }))).toEqual({ title: "Nothing moving now", line: "Four more haven't moved in three days." });
    expect(motionSummary(board({ unwritten_rows: 4 })).line).toBe("Each moved in the last three days. Four more haven't moved in three days. 4 more being written up.");
    expect(motionSummary(board({ items: [], unwritten_rows: 1 }))).toEqual({ title: "More on the way", line: "1 more being written up." });
    expect(motionSummary(board({ items: [] })).line).toBe("");
  });
});

describe("tiles", () => {
  test("the nine areas, in their fixed order", () =>
    expect(AREA_LIST.map((a) => a.name)).toEqual(["Farm", "Family", "Home", "Money", "Health", "Vehicles", "Outdoors", "Dry dock", "Everything else"]));
  test("each tile's line and spoken label", () => {
    expect(AREA_LIST.map((a) => tileLabel(fx, a.id))).toEqual([
      "Farm, nothing open",
      "Family, nothing open",
      "Home, Seltzer on tap instead of cans",
      "Money, nothing open",
      "Health, nothing open",
      "Vehicles, Second vehicle",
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
  const deer = fx.items[0];
  test("the sheet's line and the card's line", () => {
    expect(whenLine(deer, now)).toBe("Outdoors · You asked 18 days ago · moved 3 days ago");
    expect(askLine(deer, now)).toBe("Outdoors · you asked 18 days ago");
    const l3 = fx.items.find((i) => i.title === "Close Limit3Dition")!;
    expect(whenLine(l3, now)).toBe("Everything else · On the list 18 days");
  });
  test("what Send copies", () => {
    expect(talkText("Deer season", " Yes, find me a sight-in slot this week. ")).toBe("About Deer season: Yes, find me a sight-in slot this week.");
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
