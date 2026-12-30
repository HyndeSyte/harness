import { act, cleanup, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { BoardState } from "../src/data";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { toBoard } from "../src/snapshot";

// Home at the widths where its layout changes (theme.ts READ_AT 780 and WIDE_AT 1100): the column's
// width and hairlines, the desktop split, and tiles per row, as rendered, from the content width Screen
// gives (the column less its hairlines and padding). The talk bar and the sheet follow Home's column.
let mockWidth = 390;
let mockPath = "/";
// The window's width as react-native-web reads it (the document's client width), changed with a resize.
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 900 });
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => mockPath, Redirect: () => null }));
const now = new Date("2026-12-03T14:02:00.000Z");
const wait = { text: "Is the packet filed?", link: "https://discord.com/channels/@me/100000000000000001/200000000000000001", posted: now.toISOString(), item: null };
const boardOf = (over = {}) => ({ ...toBoard({ ...makeFixture(now, over), waiting: [wait] }), asks: FIXTURE_ASKS });
const mockState: BoardState = { board: boardOf(), condition: "ready", reason: null, refreshing: false, now, refresh: async () => {} };
// The board and the app's one clock (a row reads only the clock: useNow).
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));

import Home from "../src/app/cain";
import { TalkBar } from "../src/components/TalkBar";
import { FontScale } from "../src/components/Text";
import { shut, unlock } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

// These are about the layout of the cards, so the lock is open. What they are while it is shut is in marks.test.tsx.
beforeEach(async () => void (await unlock(async () => true)));
afterEach(shut);

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const show = (width: number, path = "/", scale = 1) => {
  mockWidth = width;
  mockPath = path;
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  return render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ToastProvider>
        <SheetProvider>
          <FontScale.Provider value={scale}>
            <Home />
            <TalkBar />
          </FontScale.Provider>
        </SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const style = (id: string) => getComputedStyle(screen.getByTestId(id));
const px = (v: string) => (v === "" ? NaN : parseFloat(v));
const tileWidth = () => px(style("tile-farm").width);

describe("Home's layout by window width", () => {
  // [window, column max width, hairlines, two-up, main, side, tiles per row]
  // 779: the phone column (440), its padding 18 a side, hairlines: 440 - 2 - 36 = 402 for content.
  // 780: the reading column (720), padding 32: 720 - 2 - 64 = 654.
  // 1099: still the reading column, one column.
  // 1100: Home's wide column (1120) fills a 1100 window, so no hairlines: 1100 - 64 = 1036, split 40 apart.
  test.each([
    [779, 440, true, false, 402, 402, 3],
    [780, 720, true, false, 654, 654, 3],
    [1099, 720, true, false, 654, 654, 3],
    [1100, 1120, false, true, 1036 - 40 - 438, 438, 3],
  ])("at %i points", (w, column, lines, twoUp, main, side, perRow) => {
    show(w);
    expect(px(style("column").maxWidth)).toBe(column);
    expect(px(style("column").borderLeftWidth) > 0).toBe(lines);
    if (twoUp) {
      expect(px(style("split-main").width)).toBe(main);
      expect(px(style("split-side").width)).toBe(side);
    } else {
      expect(screen.queryByTestId("split")).toBeNull();
    }
    const tile = tileWidth();
    expect(Math.floor((side + 8) / (tile + 8))).toBe(perRow);
    expect(tile * perRow + 8 * (perRow - 1)).toBeLessThanOrEqual(side);
  });

  // The answer and Ask Cain stack on a phone by rule (a column, the answer first, neither given a width of
  // its own), and share a row from the reading width up.
  test.each([[320, "column"], [390, "column"], [779, "column"], [780, "row"], [1100, "row"]])("at %i points a card's answers lie in a %s", (w, dir) => {
    show(w);
    const acts = screen.getByTestId("need-F1-acts");
    expect(getComputedStyle(acts).flexDirection).toBe(dir);
    expect(Array.from(acts.children).map((n) => n.getAttribute("data-testid"))).toEqual(["need-F1-answer", "need-F1-ask"]);
    const basis = getComputedStyle(screen.getByTestId("need-F1-answer")).flexBasis;
    expect(basis === "240px").toBe(dir === "row");
  });

  test("with large text a card's answers stack at every width, and a lone button never runs past its card", () => {
    for (const w of [780, 1100]) {
      show(w, "/", 1.4);
      expect([w, style("need-F1-acts").flexDirection]).toEqual([w, "column"]);
      expect([w, style("wait-200000000000000001-open").maxWidth]).toEqual([w, "100%"]);
      cleanup();
    }
  });

  test("on a desktop what Cain is doing goes under the tiles once the cards alone fill the left", () => {
    const order = (col: string) => screen.getAllByTestId(/^sec-/).filter((n) => screen.getByTestId(col).contains(n)).map((n) => n.getAttribute("data-testid"));
    show(1400);
    expect([order("split-main"), order("split-side")]).toEqual([["sec-needs", "sec-working", "sec-waiting", "sec-motion"], ["sec-areas", "sec-alerts"]]);
    cleanup();
    const item = makeFixture(now).items[0];
    mockState.board = boardOf({ items: Array.from({ length: 8 }, (_, i) => ({ ...item, id: `Y${i}` })) });
    try {
      show(1400);
      expect([order("split-main"), order("split-side")]).toEqual([["sec-needs"], ["sec-areas", "sec-working", "sec-motion", "sec-alerts"]]);
    } finally {
      mockState.board = boardOf();
    }
  });

  test("the talk bar follows Home's column on a desktop, and the reading column elsewhere", () => {
    const left = () => px(getComputedStyle(screen.getByRole("navigation")).left);
    show(1400);
    expect(left()).toBe((1400 - 1120) / 2);
    cleanup();
    show(1400, "/needs-you");
    expect(left()).toBe((1400 - 720) / 2);
  });
});
