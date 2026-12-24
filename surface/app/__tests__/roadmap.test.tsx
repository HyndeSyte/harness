import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { BoardState } from "../src/data";
import { makeFixture } from "../src/dev/fixture";
import { laterByArea, roadmap } from "../src/model";
import { toBoard, type Board, type Item } from "../src/snapshot";

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/roadmap" }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));

import Home from "../src/app/index";
import Roadmap from "../src/app/roadmap";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const now = new Date("2026-12-03T14:02:00.000Z");
const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const show = (el: ReactElement, board: Board | null, at = now) => {
  mockState = { board, condition: board ? "ready" : "failed", reason: board ? null : "unreadable", refreshing: false, now: at, refresh: async () => {} };
  return render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ToastProvider>
        <SheetProvider>{el}</SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const text = (id: string) => screen.getByTestId(id).textContent;
const ids = (items: Item[]) => items.map((i) => i.id);
const rows = () => screen.queryAllByTestId(/^row-/).map((n) => n.getAttribute("data-testid")!.slice(4));

const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const base = makeFixture(now).items[3];
const item = (id: string, move: string, since: number, moved: number | null, over = {}) =>
  ({ ...base, id, title: `Thing ${id}`, move, since: ago(since), last_moved: moved === null ? "" : ago(moved), ...over }) as Item;
const board = (items: Item[], over = {}) => toBoard({ ...makeFixture(now, { items, themes: [] }), ...over });

test("every item that isn't his move is in exactly one place, whatever its move and last step", () => {
  // One dated a day ahead (-1) and one with no last step (null) can't be proven to have moved.
  const steps = [0, 3, 3.1, 40, -1, null];
  const b = board(["you", "cain", "queued", "parked", "a new word"].flatMap((m, r) => steps.map((s, c) => item(`T${r}${c}`, m, 50, s))));
  const { moving, next, later } = roadmap(b);
  expect(ids([...moving, ...next, ...later]).sort()).toEqual(ids(b.items.filter((i) => i.move !== "you")).sort());
  expect(ids(moving).sort()).toEqual(["T10", "T11", "T20", "T21", "T40", "T41"]);
  expect(ids(later).sort()).toEqual(steps.map((_, c) => `T3${c}`));
  expect(laterByArea(b).flatMap((a) => ids(a.items)).sort()).toEqual(ids(later).sort());
});

test("Next runs in the open list's order, not the snapshot's: oldest first, then by code as a number", () => {
  const b = board([item("A7", "cain", 5, 4), item("A100", "queued", 9, 4), item("A20", "queued", 9, 6), item("A3", "queued", 30, 29)]);
  expect(ids(roadmap(b).next)).toEqual(["A3", "A20", "A100", "A7"]);
});

test("oldest first goes by the date each row shows: the day he asked, as that day here, before its time on the list", () => {
  const day = (d: number) => ({ asked: `2026-11-${d}T00:00:00.000Z` });
  const eve = { asked: null, since: new Date(2026, 10, 19, 23).toISOString() };   // late the evening before the 20th
  const b = board([item("A1", "queued", 90, 9, day(25)), item("A2", "queued", 1, 9, day(10)), item("A3", "queued", 1, 9, day(20)), item("A4", "queued", 1, 9, eve)]);
  expect(ids(roadmap(b).next)).toEqual(["A2", "A4", "A3", "A1"]);
});

test("one whose time on the list can't be read goes last, with no age, and leaves the others in their order", () => {
  const lost = { since: "x", asked: null, title: "Undated" };
  const b = board([item("A1", "queued", 1, 9, lost), item("A9", "queued", 4, 9), item("A5", "queued", 2, 9), item("A2", "queued", 6, 9)]);
  expect(ids(roadmap(b).next)).toEqual(["A2", "A9", "A5", "A1"]);
  show(<Roadmap />, b);
  expect([text("row-A1"), text("row-A9")]).toEqual(["UndatedWaiting on: Other Cain work first", "Thing A9Waiting on: Other Cain work firstOn the list 4 days"]);
});

test("each row says what it waits on and its age, and opens its sheet; Later stays closed until tapped", () => {
  show(<Roadmap />, toBoard(makeFixture(now)));
  expect(text("sub")).toBe("2 in motion, 3 next. Can't tell how many are for later.");
  expect(text("needs-line")).toBe("One thing needs you, up top on Home.");
  expect(["sec-moving", "sec-next", "sec-later"].map(text)).toEqual(["In motion", "Next", "Later"]);
  expect(rows()).toEqual(["F7", "F4", "F5"]);
  expect(text("row-F4")).toBe("Renew library cardWaiting on: Other Cain work firstOn the list 18 days");
  expect(screen.getByTestId("row-F7").getAttribute("aria-label")).toBe("Cain keeps a reading list. Waiting on: Other Cain work first. You asked 18 days ago.");
  const fold = screen.getByTestId("fold-home");
  expect([fold.textContent, fold.getAttribute("aria-label"), fold.getAttribute("aria-expanded")]).toEqual(["Home1", "Home, 1 for later", "false"]);
  fireEvent.click(fold);
  expect([fold.getAttribute("aria-expanded"), rows().pop()]).toEqual(["true", "F3"]);
  fireEvent.click(screen.getByTestId("row-F3"));
  expect(text("item-sheet")).toContain("Pick a paint colour for the hall");
  fireEvent.click(fold);
  expect(rows()).not.toContain("F3");
});

test("In motion is one row with its count, which opens In motion; with the other parts it still counts every item once", () => {
  const b = board([item("M1", "cain", 9, 1), item("M2", "queued", 9, 2), item("N1", "cain", 9, 5), item("L1", "parked", 9, 5), item("Y1", "you", 9, 1)]);
  show(<Roadmap />, b);
  expect(text("moving-row")).toBe("2 in motionMoved in the three days before this update.");
  expect(rows()).toEqual(["N1"]);
  fireEvent.click(screen.getByTestId("fold-else"));
  expect(2 + rows().length).toBe(b.items.filter((i) => i.move !== "you").length);
  fireEvent.click(screen.getByTestId("moving-row"));
  expect(mockRouter.push).toHaveBeenLastCalledWith("/in-motion");
});

test("a long Next shows its first eight and folds the rest, counted, so Later stays near", () => {
  const many = Array.from({ length: 11 }, (_, n) => item(`N${n + 1}`, "queued", 40 - n, 5));
  show(<Roadmap />, board(many));
  expect(rows()).toEqual(many.slice(0, 8).map((i) => i.id));
  expect(screen.getByTestId("fold-next").getAttribute("aria-label")).toBe("The rest, 3 more next");
  fireEvent.click(screen.getByTestId("fold-next"));
  expect(rows()).toEqual(many.map((i) => i.id));
});

test("one fold is open at a time, and the one he opened is kept in view once those above it have closed, clear of the bars", () => {
  const into: unknown[] = [];
  const open = () => screen.getAllByTestId(/^fold-/).filter((n) => n.getAttribute("aria-expanded") === "true").map((n) => n.getAttribute("data-testid"));
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) { into.push([this.getAttribute("data-testid"), how, open(), rows().length, this.style.scrollMargin]); };
  const next = Array.from({ length: 11 }, (_, n) => item(`N${n}`, "queued", 40 - n, 5));
  show(<Roadmap />, board([...next, item("L1", "parked", 9, 5, { area: "farm" }), item("L2", "parked", 9, 5, { area: "home" })]));
  expect([open(), into]).toEqual([[], []]);
  for (const [id, n] of [["fold-next", 11], ["fold-home", 9], ["fold-farm", 9], ["fold-next", 11]] as const) {
    fireEvent.click(screen.getByTestId(id));
    expect(into.pop()).toEqual([id, { block: "nearest" }, [id], n, "60px 0 110px"]);
  }
  fireEvent.click(screen.getByTestId("fold-next"));
  expect([open(), into]).toEqual([[], []]); // closing one moves nothing
});

test("what isn't listed is counted, and no code is ever on the screen", () => {
  show(<Roadmap />, toBoard(makeFixture(now, { unwritten_rows: 2, excluded_rows: 3, skipped_rows: 1 })));
  fireEvent.click(screen.getByTestId("fold-home"));
  expect(text("not-listed")).toBe("Two more are being written up.4 more aren't shown here.Cain also has 38 of his own fixes open, counted in Dry dock.");
  const said = [...document.querySelectorAll("[aria-label]")].map((n) => n.getAttribute("aria-label")).join(" ") + document.body.textContent;
  expect(said).not.toMatch(/\bF\d\b/);
});

test("nothing open: every part stays with its own line, and Later never says there is nothing", () => {
  show(<Roadmap />, board([]));
  expect(text("sub")).toBe("Nothing in motion or next. Can't tell how many are for later.");
  expect([text("empty-moving"), text("empty-next")]).toEqual(["Nothing has moved in the three days before this update.", "Nothing is waiting its turn."]);
  expect(text("later-note")).toBe("Ideas saved for later that aren't on the open list can't be shown yet.");
  expect(screen.queryByTestId("not-listed")).toBeNull();
});

const idea = (title: string, area = "farm", over = {}) => ({ area, title, asked: null, since: "2026-11-30T00:00:00.000Z", ...over });
test("ideas put off join Later by area after the parked ones, counted, with the day he asked when it is known, and nothing to open", () => {
  const list = [idea("Second gate"), idea("First gate", "farm", { asked: "2026-11-15T00:00:00.000Z" }), idea("Sort the garage", "home", { since: null })];
  show(<Roadmap />, toBoard({ ...makeFixture(now), later: { unwritten: 1, excluded: 2, list } }));
  // Every one is counted: 1 parked, 3 listed, 1 with no title yet, 2 held back.
  expect(text("sub")).toBe("2 in motion, 3 next, 7 later.");
  expect(["fold-farm", "fold-home"].map((f) => screen.getByTestId(f).getAttribute("aria-label"))).toEqual(["Farm, 2 for later", "Home, 2 for later"]);
  fireEvent.click(screen.getByTestId("fold-farm"));
  expect(screen.getAllByTestId("idea").map((n) => n.textContent)).toEqual(["Second gate", "First gateYou asked 18 days ago"]);
  fireEvent.click(screen.getByTestId("fold-home"));
  expect(screen.getAllByTestId("idea").map((n) => n.textContent)).toEqual(["Sort the garage"]);
  expect(rows().pop()).toBe("F3");
  expect(screen.getAllByTestId("later-note").map((n) => n.textContent)).toEqual(["1 more for later is being written up.", "2 more for later aren't shown here."]);
  expect(screen.getAllByRole("button").map((n) => n.textContent)).not.toContain("Sort the garage");
});

test("Later says there is nothing only for a read, empty list; one that couldn't be read or isn't its shape can't be shown", () => {
  const said = (later: unknown) => {
    const { unmount } = show(<Roadmap />, toBoard({ ...makeFixture(now, { items: [], themes: [] }), later }));
    const line = screen.getAllByTestId("later-note").map((n) => n.textContent);
    unmount();
    return line;
  };
  expect(said({ unwritten: 0, excluded: 0, list: [] })).toEqual(["Nothing is saved for later."]);
  expect(said({ unwritten: 0, excluded: 3, list: [] })).toEqual(["3 more for later aren't shown here."]);
  for (const bad of [null, [], { list: [] }, { unwritten: 0, excluded: 0, list: [{ ...idea("x"), id: "L001" }] }, { unwritten: 0, excluded: 0, list: [idea("x", "garden")] }])
    expect([bad, said(bad)]).toEqual([bad, ["Ideas saved for later that aren't on the open list can't be shown right now."]]);
});

test("no snapshot at all draws no lists, only what went wrong", () => {
  show(<Roadmap />, null);
  expect([text("heading"), text("notice-text")]).toEqual(["Nothing to show yet.", "Couldn't get the newest update."]);
  expect(screen.queryByTestId("sec-next")).toBeNull();
});

test("an old snapshot says when its split was true", () => {
  show(<Roadmap />, toBoard(makeFixture(now)), new Date(now.getTime() + 5 * 86_400_000));
  expect([text("sub"), text("sec-moving")]).toEqual(["2 in motion, 3 next, as of Thursday. Can't tell how many are for later.", "In motion as of Thursday"]);
});

const none = { unwritten: 0, excluded: 0, list: [] };
test("Home opens it in one tap, always, with its counts", () => {
  const home = show(<Home />, toBoard({ ...makeFixture(now), later: none }));
  expect(text("roadmap-row")).toBe("Roadmap2 in motion, 3 next, 1 later.");
  fireEvent.click(screen.getByTestId("roadmap-row"));
  expect(mockRouter.push).toHaveBeenCalledWith("/roadmap");
  home.unmount();
  show(<Home />, board([], { later: none }));
  expect(text("roadmap-row")).toBe("RoadmapNothing in motion, next or later.");
});

test("Home never gives a number for later that leaves ideas out: unwritten and held back count, unread says so", () => {
  const said = (later?: unknown) => {
    const { unmount } = show(<Home />, toBoard({ ...makeFixture(now), ...(later === undefined ? {} : { later }) }));
    const line = text("roadmap-row");
    unmount();
    return line;
  };
  expect(said({ unwritten: 2, excluded: 1, list: [idea("Gate"), idea("Shelf")] })).toBe("Roadmap2 in motion, 3 next, 6 later.");
  for (const unread of [undefined, null, { list: [] }]) expect(said(unread)).toBe("Roadmap2 in motion, 3 next. Can't tell how many are for later.");
  show(<Home />, board([], { later: { ...none, excluded: 3 } }));
  expect(text("roadmap-row")).toBe("Roadmap0 in motion, 0 next, 3 later.");
});
