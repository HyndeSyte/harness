import { act, cleanup, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { BoardState } from "../src/data";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { toBoard } from "../src/snapshot";

// Cain's page at the widths where its layout changes: one column, or what needs him on the left and the rest on the right
// (Page.tsx TWO_AT 860). The talk bar and the sheet follow its column.
let mockWidth = 390;
let mockPath = "/";
// The window's width as react-native-web reads it (the document's client width), changed with a resize.
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 900 });
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), usePathname: () => mockPath, Redirect: () => null }));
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

describe("Home's layout by window width", () => {
  test.each([[390, false], [859, false], [860, true], [1400, true]])("at %i points, side by side is %s", (w, two) => {
    show(w);
    expect(!!screen.queryByTestId("split")).toBe(two);
    const [asks, work] = [screen.getByTestId("asks"), screen.getByTestId("sec-working")];
    expect(asks.compareDocumentPosition(work) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    if (two) expect(Array.from(screen.getByTestId("split").children).map((n) => [n.contains(asks), n.contains(work)])).toEqual([[true, false], [false, true]]);
  });

  test.each([[320, 1], [780, 1], [1100, 1.4]])("at %i points and text %d its size, a question's answers wrap in order, none wider than the page", (w, scale) => {
    show(w, "/", scale);
    const acts = screen.getByTestId("need-F1-acts");
    expect(getComputedStyle(acts).flexWrap).toBe("wrap");
    expect(Array.from(acts.children).map((n) => n.getAttribute("data-testid"))).toEqual(["need-F1-answer", "need-F1-ask"]);
    for (const id of ["need-F1-answer", "wait-200000000000000001-open"]) expect([id, style(id).maxWidth]).toEqual([id, "100%"]);
  });

  test("the talk bar follows Home's column on a desktop, and the reading column elsewhere", () => {
    const left = () => px(getComputedStyle(screen.getByRole("navigation")).left);
    show(1400);
    expect(left()).toBe((1400 - 1120) / 2);
    cleanup();
    show(1400, "/in-motion");
    expect(left()).toBe((1400 - 720) / 2);
  });
});
