import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { makeFixture } from "../src/dev/fixture";
import { toBoard, type Board, type Item } from "../src/snapshot";
import type { BoardState } from "../src/data";

let mockState: BoardState;
const mockPush = jest.fn();
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
let mockArea = "home";
const mockRouter = { push: mockPush };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useLocalSearchParams: () => ({ id: mockArea }) }));
import Cain from "../src/app/cain";
import InMotion from "../src/app/in-motion";
import Roadmap from "../src/app/roadmap";
import Overdue from "../src/app/overdue";
import Area from "../src/app/area/[id]";
import { act, type ReactNode } from "react";
import { shut, unlock } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

// Working on now is only what the board says Cain has, with a recent step; the rest waits, and says for what when known.
const now = new Date("2026-12-03T14:02:00.000Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const row = (id: string, over: Partial<Item>): Item => ({ ...makeFixture(now).items[1], id, area: "home", title: `Thing ${id}`, status: "Where it stands.", waits: null, move: "cain", last_moved: ago(1), fresh: true, ...over });
const show = (items: Item[], over: Partial<Board> = {}, at = now, Page: () => ReactNode = Cain) => {
  mockState = { board: { ...toBoard(makeFixture(now)), items, ...over }, condition: "ready", reason: null, refreshing: false, now: at, refresh: async () => {} };
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <ToastProvider>
        <SheetProvider><Page /></SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const text = (id: string) => screen.getByTestId(id).textContent;
// The rows and headings of the page, in the order drawn.
const drawn = () => screen.getAllByTestId(/^(sec-(working|waiting|motion)|row-.*|more-.*)$/).map((n) => n.getAttribute("data-testid"));

test("one Cain has with a step in the last three days is worked on now, with its own last move", () => {
  show([row("A1", {})]);
  expect(drawn()).toEqual(["sec-working", "row-A1", "sec-motion"]);
  expect(text("row-A1")).toBe("Thing A1Where it stands.Cain's on itLast moved a day ago");
});

test("one waiting on a review is under Waiting with that reason, however lately it moved", () => {
  show([row("A1", {}), row("B1", { move: "queued", waits: "An outside review" })]);
  expect(drawn()).toEqual(["sec-working", "row-A1", "sec-waiting", "row-B1", "sec-motion"]);
  expect(text("row-B1")).toBe("Thing B1Waiting on: An outside reviewQueuedLast moved a day ago");
  expect(screen.getByTestId("row-B1").getAttribute("aria-label")).toBe("Thing B1. Queued. Waiting on: An outside review. Last moved a day ago");
});

test("one Cain has that hasn't moved in three days is not worked on: it waits, and its row says so", () => {
  show([row("C1", { last_moved: ago(9), waits: "A test" })]);
  expect(text("empty-working")).toBe("Nothing is being worked on.");
  expect(drawn()).toEqual(["sec-working", "sec-waiting", "row-C1", "sec-motion"]);
  expect(text("row-C1")).toBe("Thing C1Waiting on: A testNot movingLast moved 9 days ago");
});

test("one the board can't tell about waits with no reason, and none is guessed from its title", () => {
  show([row("D1", { last_moved: "", title: "Review the test", waits: "A test" }), row("D2", { move: "queued" }), row("D3", { move: "queued", waits: "A date", fresh: false })]);
  expect(text("empty-working")).toBe("Can't tell what is being worked on.");
  expect(text("row-D1")).toBe("Review the testUnknownNo recorded step");
  expect(text("row-D2")).toBe("Thing D2QueuedLast moved a day ago");
  // Its words are older than its last move, so they may no longer be true.
  expect(text("row-D3")).toBe("Thing D3QueuedLast moved a day ago");
});

test("what waits on him, or is parked, is in neither", () => {
  show([row("E1", { move: "you" }), row("E2", {}), row("E3", { move: "parked" })], { waiting: [{ item: "E2", title: "A question", posted: ago(0), link: "https://discord.com/channels/@me/1/2" } as never] });
  expect(drawn()).toEqual(["sec-working", "sec-motion"]);
});

test("three of each are shown, the rest one tap away, and an old update says when it was true", () => {
  show([...[1, 2, 3, 4].map((n) => row(`A${n}`, {})), ...[1, 2, 3, 4, 5].map((n) => row(`B${n}`, { move: "queued" }))]);
  expect([text("more-being"), text("more-waiting")]).toEqual(["1 more being worked on", "2 more waiting"]);
  fireEvent.click(screen.getByTestId("more-waiting"));
  expect(mockPush).toHaveBeenCalledWith("/in-motion");
  cleanup();
  show([row("A1", {}), row("B1", { move: "queued" })], {}, new Date(now.getTime() + 5 * 86_400_000));
  expect([text("sec-working"), text("sec-waiting")]).toEqual(["Working on as of Thursday", "Waiting as of Thursday"]);
});

// What the item's sheet keeps behind the lock, no page says in front of it, drawn or read aloud.
describe("the lock over an item's words", () => {
  const it = (id: string, over: Partial<Item> = {}) => row(id, { title: `Name${id}`, status: `Status${id}`, waits: `Reason${id}`, move: "queued", last_moved: ago(9), ...over });
  const kept = [it("H1", { area: "health" }), it("H2", { area: "health", move: "cain", last_moved: ago(1) }), it("H3", { area: "health", move: "parked" }), it("H4", { move: "you" }), it("H5", { area: "farm", title: "NameH5, 4,500 all in" })];
  const sums = [it("M1", { area: "money", waits: "ReasonM1 of $350" }), it("M2", { move: "cain", last_moved: ago(1), status: "StatusM2, 60 dollars so far" }), it("M3", { done: "Paid the 1,200." })];
  const plain = it("N1");
  const later = { list: [{ title: "NameH6", area: "health", asked: null }], unwritten: 0, excluded: 0 } as never;
  const open = () => act(() => unlock(async () => true));
  afterEach(() => act(() => shut()));
  // Everything a page holds, read out or drawn, a few items at a time so that none is only past the rows shown.
  const whole = (Page: () => ReactNode) =>
    [kept.slice(0, 3), kept.slice(3), sums, [plain]].map((some) => {
      show(some, { later, overdue: { count: some.length, list: some.map((i) => ({ item: i.id, days: 2 })) } as never }, now, Page);
      for (const fold of screen.queryAllByTestId(/^fold-/)) fireEvent.click(fold);
      const text = document.body.innerHTML;
      cleanup();
      return text;
    }).join("");
  test.each<[string, () => ReactNode, string, string[]]>([
    ["Cain's page", Cain, "", ["ReasonH1", "StatusH2", "ReasonM1", "StatusM2"]],
    ["In motion", InMotion, "", ["StatusH1", "NameH5", "StatusM2"]],
    ["the Roadmap", Roadmap, "", ["ReasonH1", "NameH6", "NameH5", "ReasonM1"]],
    ["Overdue", Overdue, "", ["StatusH1", "NameH4", "NameH5", "StatusM2"]],
    ["the house", Area, "home", ["NameH4", "StatusM2"]],
    ["the farm", Area, "farm", ["NameH5"]],
    ["health", Area, "health", ["StatusH1", "NameH6"]],
  ])("%s says nothing held while shut, and says it open", async (_n, Page, area, said) => {
    mockArea = area;
    expect(whole(Page).match(/(Name|Status|Reason)H\d|(Status|Reason)M\d|4,500|350|60 dollars|1,200/g)).toBeNull();
    await open();
    const text = whole(Page);
    for (const word of said) expect(text).toContain(word);
  });
  test("an ordinary one is whole, one with a sum keeps its name, a kept one is only its part of life", async () => {
    const rows = () => ["row-N1", "row-M1", "row-H1"].map(text);
    const end = "Not movingLast moved 9 days ago";
    show([kept[0], sums[0], plain]);
    expect(rows()).toEqual([`NameN1Waiting on: ReasonN1${end}`, `NameM1${end}`, `Something private${end}`]);
    await open();
    expect(rows()).toEqual([`NameN1Waiting on: ReasonN1${end}`, `NameM1Waiting on: ReasonM1 of $350${end}`, `NameH1Waiting on: ReasonH1${end}`]);
  });
  test.each([[sums[0], true], [sums[2], true], [kept[0], true], [plain, false]])("a sheet asks for the lock just when its row holds back (%#)", (item, locked) => {
    show([item]);
    fireEvent.click(screen.getByTestId(`row-${item.id}`));
    expect(screen.queryByTestId("item-sheet") === null).toBe(locked);
  });
  test("one filed under Money says only its name, whatever its words, and a number in the name hides that too", async () => {
    const items = [it("P1", { area: "money", status: "Quoted 60", waits: "60 more" }), it("P2", { area: "money" }), it("P3", { area: "money", title: "NameP3, 60 a month" }), it("P4", { area: "money", title: "NameP4 for 2027" })];
    show(items.slice(0, 2));
    expect(["row-P1", "row-P2"].map(text)).toEqual(["NameP1Not movingLast moved 9 days ago", "NameP2Not movingLast moved 9 days ago"]);
    for (const id of ["P1", "P2"]) {
      fireEvent.click(screen.getByTestId(`row-${id}`));
      expect(screen.queryByTestId("item-sheet")).toBeNull();
    }
    const said = [document.body.textContent, ...[...document.querySelectorAll("[aria-label]")].map((n) => n.getAttribute("aria-label"))].join(" ");
    expect(said).not.toMatch(/60|(Status|Reason)P/);
    cleanup();
    show(items.slice(2));
    expect(["row-P3", "row-P4"].map(text)).toEqual(["Something about moneyNot movingLast moved 9 days ago", "NameP4 for 2027Not movingLast moved 9 days ago"]);
    cleanup();
    await open();
    show([items[0]]);
    expect(text("row-P1")).toContain("60 more");
  });
  test.each(["The 2027 plan", "January 9", "Three of 12 files"])("%s is no sum", (waits) => {
    show([it("Y1", { waits })]);
    expect(text("row-Y1")).toContain(waits);
  });
});
