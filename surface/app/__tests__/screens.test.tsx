import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { BoardState, Condition } from "../src/data";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { stateLine } from "../src/model";
import { toBoard, type Board, type Item, type Reason } from "../src/snapshot";

// The screens with the router and the data hook stood in for: what he sees for each state of the data,
// that every section header is always there, and that one tap reaches an item's sheet and from there a
// message to Cain.
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), dismissTo: jest.fn(), canGoBack: jest.fn(() => true) };
let mockParams: Record<string, unknown> = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams, usePathname: () => "/", Redirect: () => null }));

const now = new Date("2026-12-03T14:02:00.000Z");
const fixture = (over = {}): Board => ({ ...toBoard(makeFixture(now, over)), asks: FIXTURE_ASKS });
const refresh = jest.fn(async () => {});
let mockState: BoardState;
const set = (board: Board | null, condition: Condition = "ready", reason: Reason | null = null) => {
  mockState = { board, condition, reason, refreshing: false, now, refresh };
};
// The board and the app's one clock (a row reads only the clock: useNow). A test that sets mockNoBoard has a
// useBoard that throws, so whatever calls it shows.
let mockNoBoard = false;
jest.mock("../src/data", () => ({
  ...jest.requireActual("../src/data"),
  useBoard: () => {
    if (mockNoBoard) throw new Error("useBoard called");
    return mockState;
  },
  useNow: () => mockState.now,
}));
const mockSend = jest.fn(async () => ({ copied: true, told: "Copied. Paste it to Cain." }));
jest.mock("../src/talk", () => ({ send: (...a: unknown[]) => mockSend(...(a as [])) }));

import AreaScreen from "../src/app/area/[id]";
import NotFound from "../src/app/+not-found";
import Home from "../src/app/index";
import InMotion from "../src/app/in-motion";
import NeedsYou from "../src/app/needs-you";
import Overdue from "../src/app/overdue";
import { ItemRow, QUESTION_LONG } from "../src/components/Parts";
import { TalkBar } from "../src/components/TalkBar";
import { OUT_MS, SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const show = (el: ReactElement) =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ToastProvider>
        <SheetProvider>
          {el}
          <TalkBar />
        </SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  set(fixture());
});

describe("Home", () => {
  test("the skeleton in its fixed order, with the prototype's words", () => {
    show(<Home />);
    expect(text("heading")).toBe("One thing needs you. Three haven't moved in three days.");
    expect(text("sub")).toBe("Thursday, December 3");
    expect(text("updated")).toBe("Updated 2:02 PM");
    // When it was updated is the control that updates it: named, 44 points tall, one tap.
    const again = screen.getByTestId("refresh");
    expect(again.getAttribute("aria-label")).toBe("Updated 2:02 PM. Update now");
    expect(getComputedStyle(again).minHeight).toBe("44px");
    fireEvent.click(again);
    expect(mockState.refresh).toHaveBeenCalledTimes(1);
    const order = ["sec-needs", "sec-next", "sec-motion", "sec-areas"].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order.map((n) => n.textContent)).toEqual(["Needs you", "Next from Cain", "In motion", "Your life"]);
    expect(text("need-F1-open")).toContain("Should Cain book a tune-up slot this week?");
    expect(text("need-F1-question")).toBe("Your yes or no on Cain booking a tune-up slot.");
    expect(text("need-F1-answer")).toBe("Yes, book one");
    expect(text("motion-row")).toBe("2 moving nowEach moved in the last three days. Three more haven't moved in three days. One is parked.");
  });

  test("a Needs you card says only what the snapshot carries: no made-up default, the waits line as its question", () => {
    const base = makeFixture(now).items[0];
    set(fixture({ items: [{ ...base, id: "Q1", title: "Roof quote", waits: null }] }));
    show(<Home />);
    const card = text("need-Q1")!;
    expect(card).not.toMatch(/if you do nothing/i);
    expect(card).not.toMatch(/booked/i);
    expect(screen.queryByTestId("need-Q1-question")).toBeNull();
    expect(screen.getByTestId("need-Q1-open").getAttribute("aria-label")).toBe(`Roof quote. ${base.status}`);
  });

  test("every section header stays, each with a quiet line, when nothing is open", () => {
    set(fixture({ items: [], themes: [] }));
    show(<Home />);
    expect(text("heading")).toBe("All clear. Nothing is open.");
    for (const id of ["sec-needs", "sec-next", "sec-motion", "sec-areas"]) expect(screen.getByTestId(id)).toBeTruthy();
    expect(text("empty-needs")).toBe("Nothing needs you right now.");
    expect(text("empty-next")).toBe("Nothing new from Cain yet.");
    expect(text("empty-motion")).toBe("Nothing is moving right now.");
    expect(screen.getAllByRole("link").filter((n) => n.getAttribute("data-testid")?.startsWith("tile-")).length).toBe(9);
  });

  test("the tiles say their line out loud, and the one that needs him has the dot", () => {
    show(<Home />);
    expect(screen.getByTestId("tile-outdoors").getAttribute("aria-label")).toBe("Outdoors, needs you");
    expect(screen.getByTestId("tile-farm").getAttribute("aria-label")).toBe("Farm, nothing open");
    expect(screen.getByTestId("dot-outdoors")).toBeTruthy();
    expect(screen.queryByTestId("dot-home")).toBeNull();
    fireEvent.click(screen.getByTestId("tile-dock"));
    expect(mockRouter.push).toHaveBeenCalledWith("/area/dock");
  });

  test("many things that need him: three cards, then Show all", () => {
    const base = makeFixture(now).items[0];
    set(fixture({ items: Array.from({ length: 17 }, (_, i) => ({ ...base, id: `Y${i}`, title: `Ask ${i}` })) }));
    show(<Home />);
    expect(text("heading")).toBe("Several things need you. The first is up top.");
    expect(screen.getAllByTestId(/^need-Y\d+-open$/).length).toBe(3);
    expect(text("show-all")).toContain("Show all 17");
    fireEvent.click(screen.getByTestId("show-all"));
    expect(mockRouter.push).toHaveBeenCalledWith("/needs-you");
  });

  // Cain 0.27.0 (snapshot version 5): what waits on his tap in Discord, live, above the things to do.
  const DM = "100000000000000001";
  const wait = (n: number, text: string, hoursAgo: number, item: string | null = null) => ({
    text,
    link: `https://discord.com/channels/@me/${DM}/${String(200000000000000000n + BigInt(n))}`,
    posted: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
    item,
  });
  const withWaiting = (waiting: ReturnType<typeof wait>[]): Board => ({ ...toBoard({ ...makeFixture(now), waiting }), asks: FIXTURE_ASKS });

  test("an open ask shows first, with its question, its age and Open in Discord, which opens that very message", () => {
    const open = jest.spyOn(window, "open").mockImplementation(() => null);
    set(withWaiting([wait(1, "Is the business-license packet filed?", 2)]));
    show(<Home />);
    expect(text("heading")).toBe("A few things need you. Three haven't moved in three days.");
    const id = "200000000000000001";
    expect(text(`wait-${id}-line`)).toBe("In Discord · asked today");
    expect(text(`wait-${id}`)).toContain("Is the business-license packet filed?");
    expect(screen.getByTestId(`wait-${id}`).compareDocumentPosition(screen.getByTestId("need-F1")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text("need-F1-line")).toMatch(/^To do · /);
    fireEvent.click(screen.getByTestId(`wait-${id}-open`));
    expect(open.mock.calls[0][0]).toBe(`https://discord.com/channels/@me/${DM}/${id}`);
    open.mockRestore();
  });

  test("answered and expired asks leave: the next snapshot without them shows only the things to do", () => {
    set(withWaiting([]));
    show(<Home />);
    expect(screen.queryAllByTestId(/^wait-/).length).toBe(0);
    expect(text("heading")).toBe("One thing needs you. Three haven't moved in three days.");
  });

  test("a held text shows only the generic line, with its link", () => {
    set(withWaiting([wait(2, "A question waits in Discord", 30)]));
    show(<NeedsYou />);
    expect(text("wait-200000000000000002")).toBe("A question waits in DiscordIn Discord · asked yesterdayOpen in Discord");
  });

  test("a hand-kept row and a live ask for the same item show once, as the ask", () => {
    set(withWaiting([wait(3, "Book a tune-up slot this week?", 1, "F1")]));
    show(<NeedsYou />);
    expect(screen.queryByTestId("need-F1")).toBeNull();
    expect(screen.getAllByTestId(/^wait-\d+$/).length).toBe(1);
    expect(text("sub")).toBe("One thing waiting on you.");
  });

  test("round 1, fix 5: past the 50 rows sent, the count waiting in Discord shows with a link to the conversation", () => {
    const open = jest.spyOn(window, "open").mockImplementation(() => null);
    const rows = Array.from({ length: 50 }, (_, i) => wait(i + 1, `Question ${i + 1}?`, i + 1));
    set({ ...toBoard({ ...makeFixture(now), waiting: rows, waiting_more: 7 }), asks: FIXTURE_ASKS });
    show(<NeedsYou />);
    expect(text("wait-more")).toBe("Seven things more wait on your tap in Discord.Open in Discord");
    fireEvent.click(screen.getByTestId("wait-more-open"));
    expect(open.mock.calls[0][0]).toBe(`https://discord.com/channels/@me/${DM}`);
    expect(text("sub")).toMatch(/^58 things waiting on you\.$/);
    open.mockRestore();
  });

  test("the In motion row says what is still being written up, in neutral words", () => {
    set(fixture({ unwritten_rows: 3 }));
    show(<Home />);
    expect(text("motion-row")).toContain("Three more are being written up.");
    fireEvent.click(screen.getByTestId("motion-row"));
    expect(mockRouter.push).toHaveBeenCalledWith("/in-motion");
  });
});

describe("the overdue count", () => {
  const over = (overdue?: unknown): Board => toBoard({ ...makeFixture(now), overdue });
  const five = { count: 5, list: [{ item: "F2", days: 9 }, { item: "F4", days: 12 }, { item: null, days: 3 }, { item: "F2", days: 1 }, { item: null, days: 2 }] };

  test("Home says it once, and one tap opens the things it counts, the latest first", () => {
    set(over(five));
    const home = show(<Home />);
    expect(text("overdue-row")).toBe("5 overdue promisesThe oldest is 12 days late.");
    expect(screen.getByTestId("overdue-row").getAttribute("aria-label")).toBe("5 overdue promises. The oldest is 12 days late.");
    fireEvent.click(screen.getByTestId("overdue-row"));
    expect(mockRouter.push).toHaveBeenCalledWith("/overdue");
    home.unmount();
    show(<Overdue />);
    expect(text("sec-overdue")).toBe("5 overdue promises");
    expect(screen.getAllByTestId(/^row-/).map((n) => n.getAttribute("data-testid"))).toEqual(["row-F4", "row-F2"]);
    expect([text("moved-F4"), text("moved-F2")]).toEqual(["12 days late", "2 promises late, the oldest by 9 days"]);
    expect(text("overdue-elsewhere")).toBe("2 more are on things not shown here.");
    fireEvent.click(screen.getByTestId("row-F4"));
    expect(text("item-sheet")).toContain("Renew library card");
  });

  test("none is said only for a counted zero; a missing, unknown or broken count can't be told, on both screens", () => {
    const said = (b: Board) => [<Home />, <Overdue />].map((el) => {
      set(b);
      const { unmount } = show(el);
      expect(screen.queryByTestId("overdue-row")).toBeNull();
      const line = text("overdue-none");
      unmount();
      return line;
    });
    const none = "No overdue promises.", unknown = "Can't tell what's overdue right now.";
    expect(said(over({ count: 0, list: [] }))).toEqual([none, none]);
    for (const bad of [null, 0, { count: 0 }, { count: 0, list: [{ item: "F2", days: 1 }] }, { count: 1, list: [] }, { count: 1, list: [{ item: "F2", days: 0 }] }, { count: 1, list: [{ item: "GONE", days: 1 }] }, { count: 0, list: [], stale: true }])
      expect([bad, said(over(bad))]).toEqual([bad, [unknown, unknown]]);
    expect(said({ ...over({ count: 0, list: [] }), madeAt: "x" })).toEqual([unknown, unknown]);
  });

  test("until an update carries the count, Home shows no row for it", () => {
    set(over());
    show(<Home />);
    expect([screen.queryByTestId("overdue-row"), screen.queryByTestId("overdue-none")]).toEqual([null, null]);
  });

  test("the line at the top never says all is clear or in hand above an overdue promise", () => {
    const line = (items: Item[], overdue?: unknown) => stateLine({ ...over(overdue), items, themes: [], unwritten: 0, hidden: 0 }, now);
    const moving = [{ ...fixture().items.find((i) => i.move === "cain")!, last_moved: now.toISOString() }];
    const two = { count: 2, list: [{ item: null, days: 9 }, { item: null, days: 1 }] };
    expect([line([]), line([], { count: 0, list: [] }), line([], two), line([], null)]).toEqual([
      "All clear. Nothing is open.", "All clear. Nothing is open.", "Nothing needs you. Two promises are overdue.", "Nothing is open.",
    ]);
    expect([line(moving), line(moving, two)]).toEqual(["Nothing needs you. Cain has it in hand.", "Nothing needs you. Two promises are overdue."]);
  });

  test("an old snapshot says when its count was true", () => {
    const later = new Date(now.getTime() + 5 * 86_400_000);
    const line = (n: number) => {
      mockState = { ...mockState, board: over({ count: n, list: Array.from({ length: n }, () => ({ item: "F2", days: 1 })) }), now: later };
      const { unmount } = show(<Home />);
      const said = text(n ? "overdue-row" : "overdue-none");
      unmount();
      return said;
    };
    expect([line(0), line(1)]).toEqual(["No overdue promises as of Thursday.", "1 overdue promise as of ThursdayIt was 1 day late as of Thursday."]);
    show(<Overdue />);
    expect(text("moved-F2")).toBe("1 day late as of Thursday");
  });
});

describe("loading, stale, offline and failing, calmly", () => {
  test("first load: the skeleton only", () => {
    set(null, "loading");
    show(<Home />);
    expect(screen.getByTestId("skeleton")).toBeTruthy();
    expect(screen.queryByTestId("heading")).toBeNull();
    expect(screen.queryByTestId("notice")).toBeNull();
  });

  test("stale: the bar says how old, plainly, and nothing else (no notice, no Retry)", () => {
    set(toBoard(makeFixture(new Date("2026-12-03T11:00:00.000Z"))), "stale");
    show(<Home />);
    expect(text("updated")).toBe("Updated 3 hours ago");
    expect(screen.queryByTestId("notice")).toBeNull();
    expect(screen.queryByTestId("retry")).toBeNull();
    expect(screen.getByTestId("sec-needs")).toBeTruthy();
  });

  test("offline with the last snapshot: it stays on screen, with one line and Retry", () => {
    set(fixture(), "offline", "offline");
    show(<Home />);
    expect(text("notice-text")).toBe("You're offline. Showing what came in at 2:02 PM.");
    expect(screen.getAllByTestId("retry").length).toBe(1);
    expect(text("heading")).toBe("One thing needs you. Three haven't moved in three days.");
  });

  test("nothing yet and offline: one line and Retry, no data invented", () => {
    set(null, "failed", "offline");
    show(<Home />);
    expect(text("heading")).toBe("Nothing to show yet.");
    expect(text("notice-text")).toBe("You're offline, so there's nothing to show yet.");
    expect(screen.queryByTestId("sec-needs")).toBeNull();
  });

  test("a sign-in that ran out offers Sign in again", () => {
    set(null, "failed", "signin");
    show(<Home />);
    expect(text("sign-in")).toBe("Sign in again");
  });

  test("a page that is out of date offers Reload, which opens the whole page again", () => {
    set(fixture(), "problem", "unsupported");
    show(<Home />);
    expect([text("reload"), screen.queryByTestId("retry"), screen.queryByTestId("sign-in")]).toEqual(["Reload", null, null]);
    fireEvent.click(screen.getByTestId("reload"));
    expect(refresh).not.toHaveBeenCalled(); // reading again would bring the same view
  });

  test("an address with no page says so, whatever became of the update, and its one way on is Home", () => {
    for (const [board, condition, reason] of [[fixture(), "ready", null], [null, "loading", null], [null, "failed", "offline"]] as const) {
      set(board, condition, reason);
      const { unmount } = show(<NotFound />);
      expect([text("heading"), screen.queryByTestId("notice"), screen.queryByTestId("skeleton")]).toEqual(["There's no page at this address.", null, null]);
      fireEvent.click(screen.getByTestId("back"));
      unmount();
    }
    expect(mockRouter.dismissTo.mock.calls).toEqual([["/"], ["/"], ["/"]]);
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  test("no red or amber anywhere in either theme", () => {
    const { light, dark } = require("../src/theme");
    for (const t of [light, dark])
      for (const v of Object.values(t)) if (typeof v === "string" && v.startsWith("#")) {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
        // Red or amber: a strong red channel well above green and blue, short of the accent's muted clay.
        expect(r > 200 && g < 120 && b < 90).toBe(false);
      }
  });
});

describe("the sheet", () => {
  test("one tap from an item opens where it stands, waiting on, done when", () => {
    show(<Home />);
    expect(screen.queryByTestId("item-sheet")).toBeNull();
    fireEvent.click(screen.getByTestId("row-F2"));
    expect(screen.getByTestId("sheet").getAttribute("role")).toBe("dialog");
    expect(screen.getByTestId("sheet").getAttribute("aria-modal")).toBe("true");
    const sheet = text("item-sheet")!;
    expect(sheet).toContain("Cain's on it");
    expect(sheet).toContain("Roof rack for the car");
    // Its last move is said once, as the proof line against the snapshot's made_at, as its row says it.
    expect(sheet).toContain("Vehicles · You asked 17 days ago");
    expect(sheet).not.toContain("· moved");
    expect(text("sheet-moved")).toBe("Last moved 2 days ago");
    expect(sheet).toContain("Where it stands");
    expect(sheet).toContain("Waiting onCain's answer");
    expect(sheet).toContain("Done whenA rack bought on your go, or you drop it.");
    expect(screen.queryByTestId("talk-bar")).toBeNull();
  });

  test("from the sheet, Talk to Cain about this opens the message with the item pinned; Send copies and says so", async () => {
    show(<Home />);
    fireEvent.click(screen.getByTestId("row-F2"));
    fireEvent.click(screen.getByTestId("sheet-talk"));
    expect(text("talk-pin")).toBe("About: Roof rack for the car");
    const input = screen.getByTestId("talk-input") as HTMLTextAreaElement;
    expect(input.value).toBe("");
    expect(screen.getByTestId("talk-send").getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(input, { target: { value: "What about a cheaper one?" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("talk-send"));
    });
    expect(mockSend).toHaveBeenCalledWith("Roof rack for the car", "What about a cheaper one?");
    expect(screen.queryByTestId("talk-sheet")).toBeNull();
    expect(text("toast")).toBe("Copied. Paste it to Cain.");
  });

  test("when copying doesn't work, the message stays open with his words and he is told plainly", async () => {
    mockSend.mockResolvedValueOnce({ copied: false, told: "Couldn't copy it. Your message is still here to copy by hand." });
    show(<Home />);
    fireEvent.click(screen.getByTestId("talk-bar"));
    fireEvent.change(screen.getByTestId("talk-input"), { target: { value: "Hello" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("talk-send"));
    });
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("Hello");
    expect(text("toast")).toBe("Couldn't copy it. Your message is still here to copy by hand.");
  });

  test("the card's answer opens the message prefilled; Close shuts the sheet", () => {
    show(<Home />);
    fireEvent.click(screen.getByTestId("need-F1-answer"));
    expect(text("talk-pin")).toBe("About: Bike tune-up");
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("Yes, book me a tune-up slot this week.");
    fireEvent.click(screen.getByTestId("sheet-close"));
    expect(screen.queryByTestId("talk-sheet")).toBeNull();
    expect(screen.getByTestId("talk-bar")).toBeTruthy();
  });

  test("from an item's detail to the message, focus moves into the new sheet", async () => {
    const frame = () => act(() => new Promise((r) => setTimeout(r, 40)));
    show(<Home />);
    fireEvent.click(screen.getByTestId("row-F2"));
    await frame();
    expect(document.activeElement?.getAttribute("data-testid")).toBe("sheet-close");
    const talk = screen.getByTestId("sheet-talk");
    talk.focus();
    fireEvent.click(talk);
    await frame();
    expect(screen.getByTestId("talk-sheet")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByTestId("sheet").contains(document.activeElement)).toBe(true);
  });

  test("Escape closes it on web", () => {
    show(<Home />);
    fireEvent.click(screen.getByTestId("row-F2"));
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(screen.queryByTestId("item-sheet")).toBeNull();
  });

  test("the talk bar opens a message with nothing pinned", () => {
    show(<Home />);
    fireEvent.click(screen.getByTestId("talk-bar"));
    expect(screen.queryByTestId("talk-pin")).toBeNull();
    expect(text("talk-sheet")).toContain("Say anything. Cain files it and keeps it moving.");
  });
});

// Dec 18 review: one clock (made_at), and the same proof rule on every screen an item is drawn.
describe("moving needs proof, on every screen", () => {
  const DAY = 86_400_000;
  // F2 (Cain's, vehicles) idle for ten days before the snapshot, and a second Cain item that moved.
  const idleBoard = () => {
    const items = makeFixture(now).items.map((i) => (i.id === "F2" ? { ...i, last_moved: new Date(now.getTime() - 10 * DAY).toISOString() } : i));
    items.push({ ...items.find((i) => i.id === "F2")!, id: "F8", area: "farm", title: "Fence line", last_moved: new Date(now.getTime() - DAY).toISOString() });
    return fixture({ items });
  };

  test("a snapshot five days old: every line is measured against made_at, and the titles say as of when", () => {
    mockState = { board: fixture(), condition: "stale", reason: null, refreshing: false, now: new Date(now.getTime() + 5 * DAY), refresh };
    show(<InMotion />);
    expect(text("sec-list")).toBe("Moving as of Thursday");
    expect(text("sec-still")).toBe("Not moving as of Thursday");
    const moving = screen.getAllByTestId(/^moved-/).filter((n) => ["moved-F6", "moved-F2"].includes(n.getAttribute("data-testid")!));
    expect(moving.map((n) => n.textContent)).toEqual(["Last moved 2 hours before this update", "Last moved 2 days before this update"]);
    for (const n of moving) {
      const d = /(\d+) days/.exec(n.textContent ?? "");
      if (d) expect(Number(d[1])).toBeLessThanOrEqual(3);
    }
  });

  test("Home's In motion row says as of when for an old snapshot", () => {
    mockState = { board: fixture(), condition: "stale", reason: null, refreshing: false, now: new Date(now.getTime() + 5 * DAY), refresh };
    show(<Home />);
    expect(text("motion-row")).toContain("2 moving as of Thursday");
  });

  test("Home's Next from Cain: the moving one first, an idle one says Not moving, never Cain's on it", () => {
    set(idleBoard());
    show(<Home />);
    const rows = screen.getAllByTestId(/^row-/).map((n) => n.getAttribute("data-testid"));
    expect(rows).toEqual(["row-F8", "row-F2"]);
    expect(text("chip-F8")).toBe("Cain's on it");
    expect(text("chip-F2")).toBe("Not moving");
    expect(text("moved-F2")).toBe("Last moved 10 days ago");
  });

  test("an area screen and the item sheet follow the same rule", () => {
    set(idleBoard());
    mockParams = { id: "vehicles" };
    show(<AreaScreen />);
    expect(text("chip-F2")).toBe("Not moving");
    expect(text("row-F2")).not.toContain("Cain's on it");
    fireEvent.click(screen.getByTestId("row-F2"));
    expect(text("item-sheet")).toContain("Not moving");
    expect(text("item-sheet")).not.toContain("Cain's on it");
    expect(text("sheet-moved")).toBe("Last moved 10 days ago");
  });

  test("In motion with nothing moving: no 'more', and the heading doesn't say moving", () => {
    set(fixture({ items: makeFixture(now).items.slice(3) }));
    show(<Home />);
    expect(text("motion-row")).toBe("Nothing moving nowThree haven't moved in three days. One is parked.");
  });

  test("an old snapshot is said as old on Home, an area row and the sheet", () => {
    mockState = { board: fixture(), condition: "stale", reason: null, refreshing: false, now: new Date(now.getTime() + 5 * DAY), refresh };
    const home = show(<Home />);
    expect(text("heading")).toBe("One thing needs you. Three haven't moved in three days, as of Thursday.");
    expect(text("moved-F2")).toBe("Last moved 2 days before this update");
    expect(text("motion-row")).toContain("Each moved in the three days before this update.");
    home.unmount();
    mockParams = { id: "vehicles" };
    show(<AreaScreen />);
    expect(text("moved-F2")).toBe("Last moved 2 days before this update");
    fireEvent.click(screen.getByTestId("row-F2"));
    expect(text("sheet-moved")).toBe("Last moved 2 days before this update");
  });

  test("unknown history has its own title and chip; a parked item with a recent hold stays Parked", () => {
    const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
    // F4's last move has no offset: it stays on the board (toBoard keeps it) and can't be checked.
    const moved: Record<string, string> = { F2: at(DAY), F3: at(-3_600_000), F4: "2026-11-15T14:02:00" };
    set(fixture({ items: makeFixture(now).items.map((i) => (moved[i.id] ? { ...i, last_moved: moved[i.id] } : i)) }));
    show(<InMotion />);
    const ids = screen.getAllByTestId(/^(row-|sec-)/).map((n) => n.getAttribute("data-testid"));
    expect(ids).toEqual(["sec-list", "row-F6", "sec-still", "row-F5", "row-F7", "row-F3", "sec-unknown", "row-F2", "row-F4"]);
    expect(text("sec-unknown")).toBe("Can't be checked");
    expect([text("chip-F2"), text("moved-F2")]).toEqual(["Unknown", "Last step is dated after this update"]);
    expect([text("chip-F4"), text("moved-F4")]).toEqual(["Unknown", "Last move can't be checked"]);
    expect([text("chip-F3"), text("moved-F3")]).toEqual(["Parked", "Last moved an hour ago"]);
  });

  // Third follow-ups, item 3: Home and In motion agree on a parked item whose step can't be read. Home counts
  // it as unknown; In motion lists it under Can't be checked, its chip still Parked.
  test("a parked item whose step can't be read is unknown on Home and under Can't be checked on In motion", () => {
    // Through toBoard, as a received snapshot comes in.
    set(fixture({ items: makeFixture(now).items.map((i) => (i.id === "F3" ? { ...i, last_moved: "garbage" } : i)) }));
    const home = show(<Home />);
    expect(text("motion-row")).toBe("2 moving nowEach moved in the last three days. Three more haven't moved in three days. One more can't be checked.");
    expect(text("heading")).toBe("One thing needs you. Three haven't moved in three days. One can't be checked.");
    home.unmount();
    // The same board on In motion.
    show(<InMotion />);
    const ids = screen.getAllByTestId(/^(row-|sec-)/).map((n) => n.getAttribute("data-testid"));
    expect(ids).toEqual(["sec-list", "row-F6", "row-F2", "sec-still", "row-F4", "row-F5", "row-F7", "sec-unknown", "row-F3"]);
    expect([text("chip-F3"), text("moved-F3")]).toEqual(["Parked", "Last move can't be checked"]);
  });

  test("an open sheet follows the current board, and closes when its item has gone", () => {
    const tree = () => <SafeAreaProvider initialMetrics={metrics}><ToastProvider><SheetProvider><InMotion /></SheetProvider></ToastProvider></SafeAreaProvider>;
    const view = render(tree());
    fireEvent.click(screen.getByTestId("row-F2"));
    expect(text("item-sheet")).toContain("Cain's on it");
    const idle = new Date(now.getTime() - 9 * DAY).toISOString();
    set(fixture({ items: makeFixture(now).items.map((i) => (i.id === "F2" ? { ...i, last_moved: idle } : i)) }));
    view.rerender(tree());
    expect(screen.getAllByTestId("chip-F2").map((n) => n.textContent)).toEqual(["Not moving", "Not moving"]);
    expect(text("sheet-moved")).toBe("Last moved 9 days ago");
    set(fixture({ items: makeFixture(now).items.filter((i) => i.id !== "F2") }));
    view.rerender(tree());
    expect(screen.queryByTestId("item-sheet")).toBeNull();
  });

  // Each opening is its own sheet, and a close counts only for the opening it names.
  describe("a close is for the sheet it names", () => {
    const g = globalThis as { mockSheets?: (() => void)[]; mockSheetStuck?: boolean };
    const tree = () => <SafeAreaProvider initialMetrics={metrics}><ToastProvider><SheetProvider><InMotion /><TalkBar /></SheetProvider></ToastProvider></SafeAreaProvider>;
    const sheets = () => screen.queryAllByTestId("bottom-sheet").length;
    const title = (id: string) => makeFixture(now).items.find((i) => i.id === id)!.title;
    const without = (id: string) => set(fixture({ items: makeFixture(now).items.filter((i) => i.id !== id) }));
    beforeEach(() => void (g.mockSheets = []));

    test("a sheet whose own close does nothing is taken away all the same, and the screen is his at once", () => {
      jest.useFakeTimers();
      g.mockSheetStuck = true;
      try {
        render(tree());
        fireEvent.click(screen.getByTestId("row-F2"));
        fireEvent.click(screen.getByTestId("sheet-close"));
        expect([sheets(), !!screen.queryByTestId("talk-bar")]).toEqual([1, true]);
        act(() => void jest.advanceTimersByTime(OUT_MS));
        expect(sheets()).toBe(0);
        // Reopened while the last one is still leaving: only the new one, and the old one's time doesn't end it.
        fireEvent.click(screen.getByTestId("row-F2"));
        fireEvent.click(screen.getByTestId("sheet-close"));
        fireEvent.click(screen.getByTestId("row-F4"));
        act(() => void jest.advanceTimersByTime(OUT_MS * 2));
        expect([sheets(), text("item-sheet").includes(title("F4"))]).toEqual([1, true]);
      } finally {
        g.mockSheetStuck = false;
        jest.useRealTimers();
      }
    });

    test("its item gone, the sheet goes too, and the screen behind is usable", () => {
      const view = render(tree());
      expect(sheets()).toBe(0);
      fireEvent.click(screen.getByTestId("row-F2"));
      expect([sheets(), screen.queryByTestId("talk-bar")]).toEqual([1, null]);
      without("F2");
      view.rerender(tree());
      expect(sheets()).toBe(0);
      expect(screen.getByTestId("talk-bar")).toBeTruthy();
      // Another row opens its own sheet, and closing it at once counts, whether or not the old one ever said it closed.
      fireEvent.click(screen.getByTestId("row-F4"));
      expect(text("item-sheet")).toContain(title("F4"));
      fireEvent.click(screen.getByTestId("sheet-close"));
      expect(sheets()).toBe(0);
      expect(screen.getByTestId("talk-bar")).toBeTruthy();
    });

    test("a late close of an earlier sheet, however late, leaves the one he opened since; its own closes it", () => {
      render(tree());
      fireEvent.click(screen.getByTestId("row-F2"));
      fireEvent.click(screen.getByTestId("sheet-close"));
      fireEvent.click(screen.getByTestId("row-F4"));
      expect(g.mockSheets!.length).toBe(2);
      act(() => g.mockSheets![0]());
      expect(text("item-sheet")).toContain(title("F4"));
      expect(screen.queryByTestId("talk-bar")).toBeNull();
      // A swipe down on the new sheet.
      act(() => g.mockSheets![1]());
      expect(sheets()).toBe(0);
      expect(screen.getByTestId("talk-bar")).toBeTruthy();
    });

    test("a message still being copied closes only its own sheet", async () => {
      let done = (_: { copied: boolean; told: string }) => {};
      mockSend.mockImplementationOnce(() => new Promise((r) => (done = r)));
      render(tree());
      fireEvent.click(screen.getByTestId("talk-bar"));
      fireEvent.change(screen.getByTestId("talk-input"), { target: { value: "Hello" } });
      fireEvent.click(screen.getByTestId("talk-send"));
      fireEvent.click(screen.getByTestId("sheet-close"));
      fireEvent.click(screen.getByTestId("row-F4"));
      await act(async () => done({ copied: true, told: "Copied." }));
      expect(text("item-sheet")).toContain(title("F4"));
    });
  });

  test("with no board loaded, an open sheet shows its item as it was opened", () => {
    const tree = () => <SafeAreaProvider initialMetrics={metrics}><ToastProvider><SheetProvider><InMotion /></SheetProvider></ToastProvider></SafeAreaProvider>;
    const view = render(tree());
    fireEvent.click(screen.getByTestId("row-F2"));
    const before = [text("item-sheet"), text("sheet-moved")];
    set(null, "failed", "offline");
    view.rerender(tree());
    expect(screen.queryByTestId("row-F2")).toBeNull();
    expect([text("item-sheet"), text("sheet-moved")]).toEqual(before);
    expect(text("sheet-moved")).toBe("Last moved 2 days ago");
  });

  // Dec 20: one clock. A row reads the app's one clock (useNow), so outside any SheetProvider it still words
  // an old snapshot as old, the same as the titles above it.
  test("a row outside the sheet's provider reads the board's clock", () => {
    mockState = { board: fixture(), condition: "stale", reason: null, refreshing: false, now: new Date(now.getTime() + 5 * DAY), refresh };
    render(
      <SafeAreaProvider initialMetrics={metrics}>
        <ToastProvider>
          <InMotion />
        </ToastProvider>
      </SafeAreaProvider>,
    );
    expect(text("sec-list")).toBe("Moving as of Thursday");
    expect(text("moved-F2")).toBe("Last moved 2 days before this update");
  });
});

// Third follow-ups, item 4: a row reads the shared clock (useNow), never useBoard, so a list of rows doesn't
// open a board query each.
test("a row reads only the shared clock, not the board query", () => {
  const later = new Date(now.getTime() + 5 * 86_400_000);
  mockState = { board: fixture(), condition: "stale", reason: null, refreshing: false, now: later, refresh };
  const b = fixture();
  mockNoBoard = true;
  try {
    render(
      <SafeAreaProvider initialMetrics={metrics}>
        <ItemRow item={b.items.find((i) => i.id === "F2")!} board={b} onOpen={() => {}} />
      </SafeAreaProvider>,
    );
    expect(text("moved-F2")).toBe("Last moved 2 days before this update");
  } finally {
    mockNoBoard = false;
  }
});

describe("the other screens", () => {
  test("In motion: everything that doesn't need him, and what is still being written up", () => {
    set(fixture({ unwritten_rows: 2 }));
    show(<InMotion />);
    expect(text("heading")).toBe("What doesn't need you");
    expect(text("bar-title")).toBe("In motion");
    expect(screen.getAllByTestId(/^row-/).map((n) => n.getAttribute("data-testid"))).toEqual(["row-F6", "row-F2", "row-F4", "row-F5", "row-F7", "row-F3"]);
    // Dec 18: split by proof, each row with its last move, and a row not moving never says Cain's on it.
    expect(text("sec-list")).toBe("Moving now");
    expect(text("sec-still")).toBe("Not moving");
    expect(text("moved-F2")).toBe("Last moved 2 days ago");
    expect(text("moved-F4")).toBe("Last moved 18 days ago");
    expect(text("row-F4")).toContain("Not moving");
    expect(text("row-F2")).toContain("Cain's on it");
    expect(text("moved-F6")).toBe("Last moved 2 hours ago");
    // A parked one keeps its own word, claiming no motion.
    expect(text("chip-F3")).toBe("Parked");
    expect(text("unwritten")).toBe("Two more are being written up.");
    expect(screen.queryByTestId("hidden")).toBeNull();
    fireEvent.click(screen.getByTestId("back"));
    expect(mockRouter.back).toHaveBeenCalled();
  });

  test("In motion: rows left out or that couldn't be drawn are counted in one quiet line", () => {
    set(fixture({ excluded_rows: 2, skipped_rows: 1 }));
    show(<InMotion />);
    expect(text("hidden")).toBe("3 more aren't shown here.");
    expect(text("hidden")).not.toMatch(/excluded|skipped|private|malformed/i);
  });

  test("Back opened directly (a reload or a link) goes Home by replace", () => {
    mockRouter.canGoBack.mockReturnValue(false);
    show(<InMotion />);
    fireEvent.click(screen.getByTestId("back"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
    mockRouter.canGoBack.mockReturnValue(true);
  });

  test("an area: its items, or a quiet line", () => {
    mockParams = { id: "else" };
    show(<AreaScreen />);
    expect(text("heading")).toBe("Everything else");
    expect(text("sub")).toBe("Two things on the list.");
    expect(screen.getAllByTestId(/^row-/).length).toBe(2);
  });

  const idea = (title: string, area: string, asked: string | null = null) => ({ area, title, asked, since: "2026-12-02T00:00:00.000Z" });
  const five = ["One budget", "Compare insurers", "Close the old account", "Name a target", "Ask about fees"].map((t) => idea(t, "money"));
  const ideas = (list: unknown[], over = {}) => ({ unwritten: 0, excluded: 0, list, ...over });
  const money = (over = {}) => {
    const items = makeFixture(now).items.map((i) => (["F4", "F5"].includes(i.id) ? { ...i, area: "money" as const } : i));
    set(toBoard({ ...makeFixture(now, { items }), later: ideas([...five, idea("Fix the gate", "farm")]), ...over }));
    mockParams = { id: "money" };
    return show(<AreaScreen />);
  };

  test("an area's page has its open items and its own saved ideas: two and five are seven things", () => {
    money();
    expect(text("sec-saved")).toBe("Saved for later");
    expect(screen.getAllByTestId("idea").map((n) => n.textContent)).toEqual(five.map((i) => i.title));
    expect(screen.getAllByTestId(/^(row-|idea$)/).length).toBe(7);
  });

  test("an area's late item says how late it is; the others keep their proof line, and no list hides a late one", () => {
    const overdue = { count: 3, list: [{ item: "F5", days: 5 }, { item: "F7", days: 2 }, { item: "F7", days: 8 }] };
    const page = money({ overdue });
    expect([text("moved-F4"), text("moved-F5")]).toEqual(["Last moved 18 days ago", "5 days late"]);
    expect(screen.getByTestId("row-F5").getAttribute("aria-label")).toMatch(/\. 5 days late$/);
    page.unmount();
    mockParams = { id: "dock" };
    show(<AreaScreen />);
    expect([text("moved-F6"), text("moved-F7")]).toEqual(["Last moved 2 hours ago", "2 promises late, the oldest by 8 days"]);
  });

  test("ideas that are missing or can't be read say so on every kind of area; none has no section", () => {
    const said = (id: string, later?: unknown) => {
      set(toBoard({ ...makeFixture(now), ...(later === undefined ? {} : { later }) }));
      mockParams = { id };
      const { unmount } = show(<AreaScreen />);
      const out = [screen.queryByTestId("sec-saved") !== null, screen.queryByTestId("saved-note")?.textContent ?? null];
      unmount();
      return out;
    };
    const cant = (when: string) => [true, `Ideas saved for later that aren't on the open list can't be shown ${when}.`];
    for (const id of ["money", "dock"]) {
      expect([said(id), said(id, null), said(id, { list: [] })]).toEqual([[false, null], cant("right now"), cant("right now")]);
      expect([said(id, ideas([])), said(id, ideas([idea("Fix the gate", "farm")], { excluded: 2 }))]).toEqual([[false, null], [false, null]]);
      expect(said(id, ideas([idea("Something", id)]))).toEqual([true, null]);
    }
  });

  test("Needs you puts the latest first and keeps the rest in order, on Home and on its own page", () => {
    const base = makeFixture(now).items[0];
    const items = ["Y1", "Y2", "Y3", "Y4", "Y5"].map((id) => ({ ...base, id, title: `Ask ${id}` }));
    const order = (overdue?: unknown) =>
      [<Home />, <NeedsYou />].map((el) => {
        set(toBoard({ ...makeFixture(now, { items }), overdue }));
        const { unmount } = show(el);
        const got = screen.getAllByTestId(/^need-Y\d-open$/).map((n) => n.getAttribute("data-testid")!.slice(5, 7));
        unmount();
        return got;
      });
    const list = [{ item: "Y3", days: 2 }, { item: "Y5", days: 9 }];
    expect(order({ count: 2, list })).toEqual([["Y5", "Y3", "Y1"], ["Y5", "Y3", "Y1", "Y2", "Y4"]]);
    for (const none of [undefined, null, { count: 0, list: [] }]) expect(order(none)).toEqual([["Y1", "Y2", "Y3"], ["Y1", "Y2", "Y3", "Y4", "Y5"]]);
  });

  test("an empty area keeps its header and says so", () => {
    mockParams = { id: "farm" };
    show(<AreaScreen />);
    expect(text("sec-list")).toBe("On the list");
    expect(text("empty-list")).toBe("Nothing in Farm is open.");
  });

  test("an unknown area is one plain line", () => {
    mockParams = { id: "garden" };
    show(<AreaScreen />);
    expect(text("heading")).toBe("There is no area by that name.");
  });

  test("Dry dock: his asks, then Cain's own fixes by theme in plain words, and the footnote", () => {
    mockParams = { id: "dock" };
    show(<AreaScreen />);
    expect(text("sub")).toBe("Where Cain gets better. Nothing here needs you.");
    expect(screen.getAllByTestId(/^row-/).map((n) => n.getAttribute("data-testid"))).toEqual(["row-F6", "row-F7"]);
    expect(text("sec-fixes")).toBe("Cain's own fixes");
    expect(text("theme-installs-n")).toBe("18 · 3 paused");
    expect(text("theme-checks-n")).toBe("10");
    expect(screen.queryByTestId("theme-other")).toBeNull();
    expect(text("dock-foot")).toBe("Paused means a check found problems, and Cain is making the fix smaller before trying again.");
  });

  test("Needs you, all of them", () => {
    const base = makeFixture(now).items[0];
    set(fixture({ items: Array.from({ length: 7 }, (_, i) => ({ ...base, id: `Y${i}` })) }));
    show(<NeedsYou />);
    expect(text("sub")).toBe("Seven things waiting on you.");
    expect(screen.getAllByTestId(/^need-Y\d+$/).length).toBe(7);
  });
});

// The look carries meaning (theme.ts, elevate): what is live sits raised, what is quiet lies flat in the
// muted colour, and what needs him is the one tinted surface.
describe("raised, flat and tinted", () => {
  const { light } = require("../src/theme") as typeof import("../src/theme");
  // A colour as its channels, however the style sheet wrote it; no fill at all is null.
  const rgb = (v: string) => {
    const n = (v.match(/[\d.]+/g) ?? []).map(Number);
    if (v.startsWith("#")) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
    return v === "transparent" || v === "" || n[3] === 0 ? null : n.slice(0, 3);
  };
  // A control's look is on the view inside its pressable.
  const look = (id: string) => getComputedStyle(screen.getByTestId(id).firstElementChild as Element);
  const fill = (id: string) => rgb(look(id).backgroundColor);

  test("a moving row is raised and one not moving lies flat", () => {
    show(<InMotion />);
    expect(fill("row-F2")).toEqual(rgb(light.raised));
    expect(look("row-F2").boxShadow).not.toBe("");
    expect(fill("row-F4")).toBeNull();
    expect(look("row-F4").boxShadow).toBe("");
  });

  test("a quiet tile lies flat with its name in the muted colour; one with something in it is raised, in ink", () => {
    show(<Home />);
    const name = (id: string, word: string) => rgb(getComputedStyle(Array.from(screen.getByTestId(id).querySelectorAll("div")).find((n) => n.textContent === word && !n.children.length) as Element).color);
    expect(fill("tile-farm")).toBeNull();
    expect(name("tile-farm", "Farm")).toEqual(rgb(light.muted));
    expect(fill("tile-outdoors")).toEqual(rgb(light.raised));
    expect(name("tile-outdoors", "Outdoors")).toEqual(rgb(light.ink));
  });

  test("what needs him is the one tinted card, its answer taller than any other control", () => {
    show(<Home />);
    expect(rgb(getComputedStyle(screen.getByTestId("need-F1")).backgroundColor)).toEqual(rgb(light.accentSoft));
    expect(fill("need-F1-answer")).toEqual(rgb(light.accent));
    expect(look("need-F1-answer").minHeight).toBe("54px");
    expect(look("need-F1-ask").minHeight).toBe("54px");
    for (const id of ["motion-row", "row-F2", "tile-outdoors"]) expect(fill(id)).not.toEqual(rgb(light.accentSoft));
  });

  test("an outlined answer is edged in the accent itself, and a long question steps down a size", () => {
    const { unmount } = show(<Home />);
    expect(rgb(look("need-F1-ask").borderTopColor)).toEqual(rgb(light.accent));
    expect(screen.getByTestId("need-F1-heading").style.fontSize).toBe("28px");
    unmount();
    const long = "Should Cain book a tune-up slot this week, or wait until the new tyres are fitted?";
    expect(long.length).toBeGreaterThan(QUESTION_LONG);
    set({ ...fixture(), asks: { F1: { ...FIXTURE_ASKS.F1, question: long } } });
    show(<Home />);
    expect(text("need-F1-heading")).toBe(long);
    expect(screen.getByTestId("need-F1-heading").style.fontSize).toBe("22px");
  });

  // In dark each step is its own fill and hairline (in light raised and resting share a fill), so a row that slid
  // down a step shows here.
  test("in dark: a moving row and a full tile are raised, idle ones flat, and what needs him is tinted", () => {
    const { dark } = require("../src/theme") as typeof import("../src/theme");
    const g = globalThis as { mockDark?: boolean };
    g.mockDark = true;
    try {
      show(<Home />);
      for (const id of ["row-F2", "tile-outdoors", "motion-row"]) expect([id, fill(id), rgb(look(id).borderTopColor)]).toEqual([id, rgb(dark.raised), rgb(dark.lineRaised)]);
      expect([fill("tile-farm"), rgb(look("tile-farm").borderTopColor)]).toEqual([null, rgb(dark.line)]);
      expect(rgb(getComputedStyle(screen.getByTestId("need-F1")).backgroundColor)).toEqual(rgb(dark.accentSoft));
    } finally {
      g.mockDark = false;
    }
  });

  test("the Updated line keeps its full strength and says Updating beside the age while it updates, and its mark has a shape for fresh and one for stale", () => {
    mockState = { ...mockState, refreshing: true };
    const { unmount } = show(<Home />);
    expect(screen.getByTestId("refresh").getAttribute("aria-disabled")).toBe("true");
    expect(look("refresh").opacity).not.toBe("0.5");
    expect([text("updated"), screen.getByTestId("refresh").getAttribute("aria-label")]).toEqual(["Updated 2:02 PM · Updating…", "Updated 2:02 PM. Updating…"]);
    expect(screen.getByTestId("fresh-dot")).toBeTruthy();
    unmount();
    set(fixture(), "stale");
    show(<Home />);
    expect(screen.queryByTestId("fresh-dot")).toBeNull();
    expect(getComputedStyle(screen.getByTestId("stale-ring")).borderTopWidth).toBe("2px");
  });
});

describe("accessibility", () => {
  test("headers are headers, and every control has a name", () => {
    show(<Home />);
    expect(screen.getByTestId("heading").getAttribute("role")).toBe("heading");
    expect(screen.getByTestId("sec-needs").getAttribute("role")).toBe("heading");
    for (const b of [...screen.getAllByRole("button"), ...screen.getAllByRole("link")]) expect(b.getAttribute("aria-label") || b.textContent).toBeTruthy();
  });
});
