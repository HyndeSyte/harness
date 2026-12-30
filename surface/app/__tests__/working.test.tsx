import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { makeFixture } from "../src/dev/fixture";
import { toBoard, type Board, type Item } from "../src/snapshot";
import type { BoardState } from "../src/data";

let mockState: BoardState;
const mockPush = jest.fn();
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
const mockRouter = { push: mockPush };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/" }));
import Cain from "../src/app/cain";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

// Working on now is only what the board says Cain has, with a recent step; the rest waits, and says for what when known.
const now = new Date("2026-12-03T14:02:00.000Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const row = (id: string, over: Partial<Item>): Item => ({ ...makeFixture(now).items[1], id, area: "home", title: `Thing ${id}`, status: "Where it stands.", waits: null, move: "cain", last_moved: ago(1), fresh: true, ...over });
const show = (items: Item[], over: Partial<Board> = {}, at = now) => {
  mockState = { board: { ...toBoard(makeFixture(now)), items, ...over }, condition: "ready", reason: null, refreshing: false, now: at, refresh: async () => {} };
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <ToastProvider>
        <SheetProvider><Cain /></SheetProvider>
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
