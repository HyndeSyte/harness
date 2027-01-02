import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life, Thing } from "../../shared/life";
import type { BoardState } from "../src/data";
import { makeFixture } from "../src/dev/fixture";
import type { Live } from "../src/sealed-live";

// Every page that says what needs him says the same number, from his own list, and no thing is on one twice.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useLocalSearchParams: () => ({}), usePathname: () => "/", Redirect: () => null }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
let mockLive: Live<Life>;
let mockShort = false;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive, things: mockLive.body && mockLive.body.things.map((t: Thing) => (mockShort ? jest.requireActual("../src/sums").hidden(t) : t)) }) }));

let mockTold: string[] = [];
jest.mock("../src/alerts", () => ({ ...jest.requireActual("../src/alerts"), alerted: async () => mockTold }));

import Cain from "../src/app/cain";
import Today from "../src/app/index";
import Load from "../src/app/load";
import NeedsYou from "../src/app/needs-you";
import Question from "../src/app/question";
import { NeedCard } from "../src/components/Parts";
import { shut, unlock } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { type Ask, type Item, toBoard } from "../src/snapshot";
import { ToastProvider } from "../src/toast";

const now = new Date("2027-01-05T15:00:00.000Z");
const thing = (k: string, over: Partial<Thing> = {}): Thing => ({ k, t: `Thing ${k}`, a: "farm", who: "me", when: "now", ...over });
const THINGS = [
  thing("a", { mine: "Measure the gate" }),
  thing("b", { a: "home", row: "F1" }), // the same as the board's own row
  thing("c", { a: "home", who: "cain", mine: "Sign the form" }), // said to be Cain's, and the only step is his
  thing("d", { who: "cain", next: "Ring the mill", mine: "Be there for it" }),
  thing("e", { when: "later" }),
  thing("h", { a: "health" }),
];
const draw = (page: ReactElement) => render(<SafeAreaProvider><ToastProvider><SheetProvider>{page}</SheetProvider></ToastProvider></SafeAreaProvider>);
const all = () => document.body.textContent!;
const text = (id: string) => screen.getByTestId(id).textContent!;
const PAGES: [string, ReactElement][] = [["Today", <Today />], ["Needs you", <NeedsYou />], ["Cain's corner", <Cain />], ["Load", <Load />]];
const numbers = () => PAGES.map(([, page]) => {
  draw(page);
  const said = all().match(/(\w+) things need you/)?.[1];
  cleanup();
  return said;
});
const row = { text: "Which paint?", link: "https://discord.com/channels/1/2/345", posted: now.toISOString(), item: "F1" };
beforeEach(() => {
  mockPush.mockClear();
  mockShort = false;
  mockLive = { state: "open", body: { v: 1, made: now.toISOString(), tz: "UTC", things: THINGS, duties: [], more: 0 } as Life, reason: null, offline: false, busy: false, refresh: async () => {} };
  mockState = { board: { ...toBoard(makeFixture(now)), waiting: [] }, now, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
});
afterEach(() => (cleanup(), act(shut)));

test("one number on every page, the same with the lock shut, open, and with what is private left out", async () => {
  expect(numbers()).toEqual(["Four", "Four", "Four", "Four"]);
  mockShort = true;
  expect(numbers()).toEqual(["Four", "Four", "Four", "Four"]);
  mockShort = false;
  // Cain asks about one of them: it is the question's row now, and no fifth.
  mockState = { ...mockState, board: { ...mockState.board!, waiting: [row] } };
  expect(numbers()).toEqual(["Four", "Four", "Four", "Four"]);
  await act(() => unlock(async () => true));
  expect(numbers()).toEqual(["Four", "Four", "Four", "Four"]);
});
test("Needs you has each once, from his list, each opening as the thing it is, and what can wait in one line", () => {
  draw(<NeedsYou />);
  expect(["Thing a", "Thing b", "Thing c", "Something private needs a look"].map((t) => screen.queryAllByText(t).length)).toEqual([1, 1, 1, 1]);
  expect(all()).not.toMatch(/Bike tune-up|Thing d|Thing h/);
  fireEvent.click(screen.getByTestId("need-thing-a"));
  expect(screen.getByTestId("thing-sheet")).toBeTruthy();
  expect(text("can-wait")).toContain("One more can wait, not counting health");
});
test("Cain's corner says what he is moving by his own step, never by the part that is for Dane", () => {
  draw(<Cain />);
  expect(text("list-cain")).toContain("Thing dRing the mill");
  expect(text("list-cain")).not.toMatch(/Be there|Thing c/);
  fireEvent.click(screen.getByTestId("list-d"));
  expect(text("thing-sheet")).toMatch(/Yours, laterBe there for it.*Cain's next stepRing the mill/);
});
test("an older row and what his list says of it are one row in all, the same number on Today, Needs you and Cain's corner", async () => {
  const b = THINGS[1];
  const ties: [string, Thing[], number][] = [
    ["open", [b], 1],
    ["ended", [{ ...b, end: "done", ended: "2027-01-04" }], 1],
    ["set aside", [{ ...b, when: "later" }], 0],
    ["set aside to a day", [{ ...b, when: "later", back: "2027-02-01" }], 0],
    ["Cain's", [{ ...b, who: "cain" }], 1],
    ["in Health", [{ ...b, a: "health" }], 1],
    ["none", [], 1],
  ];
  const said = (of: Thing[]) => {
    mockLive = { ...mockLive, body: { ...mockLive.body!, things: [thing("a"), thing("z"), ...of] } };
    return numbers().slice(0, 3);
  };
  const look = () => ties.map(([name, of]) => [name, [false, true].map((short) => ((mockShort = short), said(of)))]);
  const due = ties.map(([name, , n]) => [name, Array(2).fill(Array(3).fill(n ? "Three" : "Two"))]);
  expect(look()).toEqual(due);
  await act(() => unlock(async () => true));
  expect(look()).toEqual(due);
});
describe("Cain's corner, what the board says he is on", () => {
  const item = (id: string, over: object) => ({ ...mockState.board!.items.find((i) => i.move === "cain")!, id, title: `Job ${id}`, held: false, fresh: true, ...over });
  const MOVED = { move: "cain", last_moved: "2027-01-05T09:00:00Z" };
  const IDLE = { move: "cain", last_moved: "2026-12-20T09:00:00Z" };
  const corner = (items: object[], things: Thing[]) => {
    mockState = { ...mockState, board: { ...mockState.board!, asks: {}, items: items as never } };
    mockLive.body!.things = things;
    draw(<Cain />);
  };
  const times = (t: string) => screen.queryAllByText(t).length;
  test.each(["shut", "open"])("is there once each, with a thing for it or with none, and nothing of his is said to be nothing: %s", async (lock) => {
    if (lock === "open") await act(() => unlock(async () => true));
    corner([item("W1", MOVED), item("W2", MOVED), item("S1", IDLE), item("S2", IDLE)], [thing("w", { who: "cain", row: "W1" }), thing("s", { who: "wait", row: "S1" })]);
    expect(["Thing w", "Job W1", "Job W2", "Thing s", "Job S1", "Job S2"].map(times)).toEqual([1, 0, 1, 1, 0, 1]);
    expect(text("list-cain")).toMatch(/Thing w.*Job W2/);
    expect(text("list-waits")).toMatch(/Thing s.*Job S2/);
    cleanup();
    corner([item("W2", MOVED)], []);
    expect(text("list-cain")).toContain("Job W2");
    expect(all()).not.toContain("Nothing just now");
    cleanup();
    // The list names no row for it: the same name is the same thing, and what the list says of it is the one answer.
    corner([item("W1", MOVED)], [thing("w", { t: "Job W1", who: "wait" })]);
    expect([times("Job W1"), text("list-waits").includes("Job W1")]).toEqual([1, true]);
    cleanup();
    // The thing has ended, or is said to be his, and Cain is still on it.
    for (const over of [{ end: "done" }, { who: "me" }] as Partial<Thing>[]) {
      corner([item("W1", MOVED)], [thing("w", { row: "W1", ...over })]);
      expect(text("list-cain")).toContain("Job W1");
      cleanup();
    }
    // Health's is never named here, and that there is any is not told: the same words with it and without.
    const said = ([[[item("W1", MOVED)], [thing("w", { a: "health", who: "cain", row: "W1" })]], [[], [thing("w", { a: "health", who: "wait" })]], [[], []]] as [object[], Thing[]][]).map((of) => {
      corner(...of);
      const words = [text("list-cain"), screen.queryByTestId("list-waits")];
      cleanup();
      return words;
    });
    expect(said[0][0]).toMatch(/Nothing outside Health just now\.$/);
    expect(said).toEqual(Array(3).fill(said[2]));
  });
  test("a danger is never behind its count", () => {
    corner([], ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((k) => thing(k, { who: "cain", danger: k === "j" || undefined })));
    expect(text("list-cain")).toContain("Thing j");
    expect(text("list-cain")).not.toContain("Thing i");
  });
  test("one the board can't date is counted, and with no board his list is still there", () => {
    corner([item("U1", { move: "cain", last_moved: null })], []);
    expect(text("list-cain")).toContain("Can't tell just now.");
    expect(text("more-unknown")).toContain("1 can't be checked");
    cleanup();
    mockState = { ...mockState, board: null, condition: "offline" as never };
    mockLive.body!.things = [thing("w", { who: "cain" })];
    draw(<Cain />);
    expect(text("list-cain")).toContain("Thing w");
    expect(screen.queryByTestId("roadmap-row")).toBeNull();
  });
});
test("the locked box says how many of the rows it is for, while others are in sight", () => {
  mockLive.body!.things = [thing("a")];
  draw(<NeedsYou />);
  expect(text("finding")).toMatch(/Two things need you/);
  expect(text("private-ask")).toMatch(/^One of these is locked/);
});
test("with no list on this device the older rows are still what needs him", () => {
  mockLive = { ...mockLive, state: "off", body: null };
  draw(<NeedsYou />);
  expect(text("needs-you")).toMatch(/needs? you/);
  expect(screen.queryByTestId("can-wait")).toBeNull();
});
test("Today says a danger first, shut and open; one that isn't his move is under it, uncounted, and opens the thing", async () => {
  const things = [thing("b", { a: "home", row: "F1" }), thing("a", { danger: true, when: "later", next: "Hang it" }), thing("c", { who: "cain", danger: true, next: "Ring the mill" })];
  mockLive = { ...mockLive, body: { ...mockLive.body!, things } };
  for (const short of [true, false]) {
    mockShort = short;
    draw(<Today />);
    expect(text("needs")).toMatch(
      short
        ? /^Something for the farmSomeone could get hurt. Details lockedSomething for the houseDetails lockedSomeone could get hurtSomething for the farmCain has itThree of these are locked/
        : /^Thing aSomeone could get hurt.*Thing b.*Someone could get hurtThing cCain has it/,
    );
    fireEvent.click(screen.getByTestId("risk-c"));
    expect(screen.getByTestId("thing-sheet")).toBeTruthy();
    cleanup();
  }
});
test("a question of Cain's about something that could hurt someone is the first, and says so before it asks", async () => {
  await act(() => unlock(async () => true));
  const ask = (n: number, item: string) => ({ ...row, text: `Question ${n}?`, link: `${row.link}${n}`, item });
  mockState = { ...mockState, board: { ...mockState.board!, waiting: [ask(1, "F1"), ask(2, "X1")] } };
  mockLive.body!.things = [thing("b", { a: "home", row: "F1" }), thing("g", { row: "X1", danger: true })];
  draw(<NeedsYou />);
  expect(all()).toMatch(/Someone could get hurt.*Question 2\?.*Question 1\?/);
  expect(all()).not.toMatch(/Question 2\?.*Someone could get hurt/);
  // By ear too: a row of its own is named by the danger before anything else, one about nothing of the kind as it was.
  const named = () => screen.getAllByRole("group").map((g) => g.getAttribute("aria-label")).filter((l) => /on your tap|Needs you/.test(l!));
  expect(named()).toEqual(["Someone could get hurt. Waiting on your tap: Question 2?", "Waiting on your tap: Question 1?"]);
  cleanup();
  const now = new Date("2027-01-05T12:00:00Z"), card = (under: string | null) => <NeedCard under={under} item={{ id: "X1", title: "The stove" } as Item} ask={{ question: "Shall I call?", reply: "Yes" } as Ask} now={now} onOpen={jest.fn()} onTalk={jest.fn()} />;
  draw(<>{card("Someone could get hurt. Was due yesterday")}{card(null)}</>);
  expect(named()).toEqual(["Someone could get hurt. Was due yesterday. Needs you: Shall I call?", "Needs you: Shall I call?"]);
});
test("the phone's Back closes an open sheet, and the page under it stays", async () => {
  draw(<NeedsYou />);
  fireEvent.click(screen.getByTestId("need-thing-a"));
  expect(screen.getByTestId("thing-sheet")).toBeTruthy();
  await waitFor(() => expect(window.history.state?.sheet).toBeTruthy()); // the last test's sheet may still be on its way out
  window.history.back();
  await waitFor(() => expect(screen.queryByTestId("thing-sheet")).toBeNull());
  expect(screen.getByTestId("need-thing-a")).toBeTruthy();
});
test("a row of his that no thing on his list stands for is counted on every page, and read where he opens it", async () => {
  mockLive.body!.things = THINGS.map((t) => (t.k === "b" ? { ...t, row: undefined } : t));
  const loose = mockState.board!.items.find((i) => i.id === "F1")!.title;
  expect(numbers()).toEqual(["Five", "Five", "Five", "Five"]);
  draw(<Today />);
  expect(all()).toMatch(/One to open on Needs you/);
  cleanup();
  await act(() => unlock(async () => true));
  expect(numbers()).toEqual(["Five", "Five", "Five", "Five"]);
  draw(<NeedsYou />);
  expect(screen.getAllByText(loose)).toHaveLength(1);
});
test("how many wait in Discord is said of those alone, never of things of his that happen to be as many", async () => {
  await act(() => unlock(async () => true));
  const more = (waiting: number, his: number) => {
    mockState = { ...mockState, board: { ...mockState.board!, items: [], waitingMore: waiting, dmLink: "https://discord.com/channels/@me/1" } };
    mockLive.body!.things = Array.from({ length: his }, (_, i) => thing(`m${i}`));
    draw(<Cain />);
    const said = screen.queryByTestId("show-all")?.textContent;
    cleanup();
    return said;
  };
  const shown = 6 - Number(more(0, 6)!.match(/\d+/)![0]);
  expect(more(4, shown + 4)).toMatch(/^8 more/);
  expect(more(4, shown)).toMatch(/Discord/);
  act(shut);
  expect(more(4, shown + 4)).toMatch(/^\d+ more/);
});

test("a question says the danger and the day of the one thing it is about where it stands, locked and open", async () => {
  const things = [thing("b", { a: "home", row: "F1", by: "2027-01-04", danger: true }), ...["p", "q", "r"].map((k) => thing(k, { by: "2027-01-05" }))];
  mockLive = { ...mockLive, body: { ...mockLive.body!, things } };
  mockState = { ...mockState, board: { ...mockState.board!, waiting: [row] } };
  draw(<NeedsYou />);
  expect(text("locked-under")).toMatch(/^Someone could get hurt\. .*Was due yesterday/);
  cleanup();
  await act(() => unlock(async () => true));
  draw(<NeedsYou />);
  expect(text("wait-345-under")).toMatch(/^Someone could get hurt\. Was due yesterday/);
  expect(screen.queryByTestId("need-thing-b")).toBeNull();
});

test("the page an alert opens says the same of the thing a question is about as the list does, locked and open", async () => {
  const two = { ...row, text: "Which gate?", link: "https://discord.com/channels/1/2/346", item: "F2" };
  const late = { a: "home", row: "F1", by: "2027-01-04" } as const;
  const WORLDS: [Partial<Thing>, RegExp | null][] = [
    [{ ...late, danger: true }, /^Someone could get hurt\. .*Was due yesterday/],
    [late, /Was due yesterday/],
    [{ ...late, by: "2027-01-09" }, /By|Due/],
    [{ ...late, a: "money", danger: true }, /^Someone could get hurt$/], // of money no day, nor of health
    [{ ...late, a: "health" }, null],
    [{ a: "home", row: "F1" }, null],
  ];
  const of = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
  for (const [over, says] of WORLDS) {
    for (const [told, waiting] of [[["345"], [row]], [["345", "346"], [row, two]]] as const) {
      mockTold = [...told];
      mockLive = { ...mockLive, body: { ...mockLive.body!, things: [thing("b", over), thing("x", { row: "F2" })] } };
      mockState = { ...mockState, board: { ...mockState.board!, waiting: [...waiting] } };
      for (const [lock, id] of [["shut", "locked-under"], ["open", "wait-345-under"]] as const) {
        if (lock === "open") await act(() => unlock(async () => true));
        mockShort = lock === "shut";
        draw(<NeedsYou />);
        const list = of(id);
        cleanup();
        draw(<Question />);
        await waitFor(() => expect(screen.queryByTestId("question-looking")).toBeNull());
        expect([over, lock, told.length, of(id)]).toEqual([over, lock, told.length, list]);
        if (told.length === 1) expect([over, lock, list]).toEqual([over, lock, says ? expect.stringMatching(says) : null]);
        cleanup();
      }
      act(shut);
    }
  }
});
