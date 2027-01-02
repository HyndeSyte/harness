import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { makeFixture } from "../src/dev/fixture";
import { hidBefore } from "./fixtures/amounts-before";
import { toBoard, type Board, type Item } from "../src/snapshot";
import type { BoardState } from "../src/data";

let mockState: BoardState;
const mockPush = jest.fn();
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
const mockRouter = { push: mockPush };
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => mockRouter, usePathname: () => "/" }));
import Cain from "../src/app/cain";
import InMotion from "../src/app/in-motion";
import Roadmap from "../src/app/roadmap";
import Overdue from "../src/app/overdue";
import { act, type ReactNode } from "react";
import { isHeld, shut, told, unlock } from "../src/lock";
import { AREA_NAMES, lanes } from "../src/life";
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
const drawn = () => screen.getAllByTestId(/^(sec-(working|waiting)|row-.*|more-.*)$/).map((n) => n.getAttribute("data-testid"));

const label = (id: string) => screen.getByTestId(id).getAttribute("aria-label");

test("one Cain has with a step in the last three days is worked on, on one line: its name and when it last moved", () => {
  show([row("A1", {})]);
  expect(drawn()).toEqual(["sec-working", "row-A1"]);
  expect([text("row-A1"), label("row-A1")]).toEqual(["Thing A1Moved a day ago", "Thing A1. Last moved a day ago"]);
});

test("one waiting on a review is under Waiting with that reason, however lately it moved, and is in no other row", () => {
  show([row("A1", {}), row("B1", { move: "queued", waits: "An outside review" })]);
  expect(drawn()).toEqual(["sec-working", "row-A1", "sec-waiting", "row-B1"]);
  expect([text("row-B1"), label("row-B1")]).toEqual(["Thing B1An outside review", "Thing B1. Waiting on: An outside review. Last moved a day ago"]);
});

test("one Cain has that hasn't moved in three days waits, and says so by its time alone", () => {
  show([row("C1", { last_moved: ago(9), waits: "A test" })]);
  expect(text("empty-working")).toBe("Nothing is being worked on.");
  expect(drawn()).toEqual(["sec-working", "sec-waiting", "row-C1"]);
  expect(text("row-C1")).toBe("Thing C1A testMoved 9 days ago");
});

test("a board over three hours old is dated beside the heading, with nothing listed too; a newer one is not", () => {
  for (const items of [[row("A1", {})], []])
    for (const [hours, said] of [[4, "Working on as of "], [2, "Working on"]]as const) {
      show(items, {}, new Date(now.getTime() + hours * 3_600_000));
      expect(text("sec-working")).toMatch(hours > 3 ? new RegExp(`^${said}`) : new RegExp(`^${said}$`));
      cleanup();
    }
});

// Everything on the page held to a number of lines, or cut with dots. Only a time may refuse to wrap.
const cut = () =>
  [...document.body.querySelectorAll("*")].filter((n) => {
    const s = getComputedStyle(n);
    return s.textOverflow === "ellipsis" || s.whiteSpace === "nowrap" || (s.getPropertyValue("-webkit-line-clamp") || "none") !== "none";
  }).map((n) => n.textContent);
test("no name and no reason is ever cut short, in the short lists or the opened one, shut or open", async () => {
  const long = "A name as long as a name on the board can well be, with every word of it wanted";
  const why = "A reason just as long, which says what has to happen before this can go on again";
  const items = [row("A1", { title: long }), ...[1, 2, 3, 4, 5].map((n) => row(`B${n}`, { title: `${long} ${n}`, move: "queued", waits: `${why} ${n}`, last_moved: ago(9) })), row("Q1", { move: "you", title: long, status: why })];
  show(items, { waiting: [{ item: null, title: long, posted: ago(0), link: "https://discord.com/channels/@me/1/2" } as never] });
  expect(cut()).toEqual([]);
  fireEvent.click(screen.getByTestId("more-waiting"));
  expect(text("row-B5")).toBe(`${long} 5${why} 5Moved 9 days ago`);
  expect(cut()).toEqual([]);
  await act(() => unlock(async () => true));
  expect(cut()).toEqual([]);
  act(() => shut());
});

test("no row says where a thing stands", () => {
  show([row("A1", {}), row("B1", { move: "queued", waits: "A test", last_moved: ago(9) })]);
  expect(document.body.innerHTML).not.toMatch(/Where it stands|Not moving|Queued/);
});

test("one of Cain's whose last step can't be told is in neither, and one row says how many", () => {
  show([row("D1", { last_moved: "", waits: "A test" }), row("D4", { last_moved: "garbage" }), row("D2", { move: "queued", last_moved: "" })]);
  expect(text("empty-working")).toBe("Can't tell what is being worked on.");
  expect(drawn()).toEqual(["sec-working", "sec-waiting", "row-D2", "more-unknown"]);
  expect([text("row-D2"), text("more-unknown")]).toEqual(["Thing D2", "2 can't be checkedNo step the board can date."]);
  fireEvent.click(screen.getByTestId("more-unknown"));
  expect(mockPush).toHaveBeenCalledWith("/in-motion");
});

test("a reason the board doesn't have, or that is older than the last move, isn't said, and none is guessed from a title", () => {
  show([row("D1", { move: "queued", title: "Review the test" }), row("D3", { move: "queued", waits: "A date", fresh: false })]);
  expect([text("row-D1"), text("row-D3")]).toEqual(["Review the test", "Thing D3"]);
});

test("what waits on him, or is parked, is in neither", () => {
  show([row("E1", { move: "you" }), row("E2", {}), row("E3", { move: "parked" })], { waiting: [{ item: "E2", title: "A question", posted: ago(0), link: "https://discord.com/channels/@me/1/2" } as never] });
  expect(drawn()).toEqual(["sec-working"]);
});

test("Cain's own that stand still lead Waiting, then the longest unmoved, one with no date last", () => {
  show([row("B1", { move: "queued", last_moved: "" }), row("B2", { move: "queued", last_moved: ago(5) }), row("B3", { move: "queued", last_moved: ago(20) }), row("C1", { last_moved: ago(4) }), row("C2", { last_moved: ago(8) })]);
  expect(drawn()).toEqual(["sec-working", "sec-waiting", "row-C2", "row-C1", "row-B3", "more-waiting"]);
  fireEvent.click(screen.getByTestId("more-waiting"));
  expect(drawn().slice(2)).toEqual(["row-C2", "row-C1", "row-B3", "row-B2", "row-B1", "more-waiting"]);
});

test("five worked on and three waiting are shown; the rest open where they are, still apart and with their reasons", () => {
  show([...[1, 2, 3, 4, 5, 6].map((n) => row(`A${n}`, {})), ...[1, 2, 3, 4, 5].map((n) => row(`B${n}`, { move: "queued", waits: `Reason ${n}` }))]);
  const [a, b] = [[1, 2, 3, 4, 5].map((n) => `row-A${n}`), [1, 2, 3].map((n) => `row-B${n}`)];
  expect(drawn()).toEqual(["sec-working", ...a, "more-being", "sec-waiting", ...b, "more-waiting"]);
  expect([text("more-being"), text("more-waiting")]).toEqual(["1 more being worked on", "2 more waiting"]);
  fireEvent.click(screen.getByTestId("more-waiting"));
  expect(drawn()).toEqual(["sec-working", ...a, "more-being", "sec-waiting", ...b, "row-B4", "row-B5", "more-waiting"]);
  expect([text("row-B5"), text("more-waiting"), screen.getByTestId("more-waiting").getAttribute("aria-expanded")]).toEqual(["Thing B5Reason 5", "Show fewer", "true"]);
  fireEvent.click(screen.getByTestId("more-waiting"));
  expect(screen.queryByTestId("row-B4")).toBeNull();
});

test("an old update says when it was true in each heading; no row gives an age as if it were now", () => {
  const items = [row("A1", {}), row("B1", { move: "queued", last_moved: ago(9) }), row("U1", { last_moved: "" })];
  show(items);
  expect([text("row-A1"), text("row-B1")]).toEqual(["Thing A1Moved a day ago", "Thing B1Moved 9 days ago"]);
  cleanup();
  show(items, {}, new Date(now.getTime() + 5 * 86_400_000));
  expect(screen.getAllByRole("heading").map((n) => n.textContent)).toEqual(expect.arrayContaining(["Working on as of Thursday", "Waiting as of Thursday"]));
  expect([text("row-A1"), text("row-B1")]).toEqual(["Thing A1", "Thing B1"]);
  expect(label("row-B1")).toContain("before this update");
});

test("what can't be checked is one set: the empty line, the row's count and the page it opens, with the parked and queued apart", () => {
  const others = [row("P1", { move: "parked", last_moved: "" }), row("Q1", { move: "queued", last_moved: "" })];
  show(others);
  expect([text("empty-working"), screen.queryByTestId("more-unknown")]).toEqual(["Nothing is being worked on.", null]);
  cleanup();
  const all = [row("D1", { last_moved: "" }), ...others];
  show(all);
  expect(text("more-unknown")).toMatch(/^1 can't be checked/);
  cleanup();
  show(all, {}, now, InMotion);
  const ids = screen.getAllByTestId(/^(row-|sec-)/).map((n) => n.getAttribute("data-testid"));
  expect(ids.slice(ids.indexOf("sec-unknown"))).toEqual(["sec-unknown", "row-D1", "sec-unknown-rest", "row-P1", "row-Q1"]);
});

test("opening a list moves the keyboard to its first new row, and each toggle names its list", () => {
  show([...[1, 2, 3, 4, 5, 6].map((n) => row(`A${n}`, {})), ...[1, 2, 3, 4].map((n) => row(`B${n}`, { move: "queued" }))]);
  for (const [id, first, fewer] of [["more-being", "row-A6", "Show fewer being worked on"], ["more-waiting", "row-B4", "Show fewer waiting"]]) {
    fireEvent.click(screen.getByTestId(id));
    expect(document.activeElement).toBe(screen.getByTestId(first));
    expect(label(id) ?? text(id)).toBe(fewer);
  }
});

test("In motion and every part of life's page are a tap from the Roadmap, with nothing moving too", () => {
  show([row("P1", { move: "parked", last_moved: ago(30) })], {}, now, Roadmap);
  fireEvent.click(screen.getByTestId("empty-moving"));
  expect(mockPush).toHaveBeenLastCalledWith("/in-motion");
  fireEvent.click(screen.getByTestId("fold-areas"));
  mockPush.mockClear();
  screen.getAllByTestId(/^area-row-/).forEach((n) => fireEvent.click(n));
  expect(mockPush.mock.calls.map(([to]) => to)).toEqual(Object.keys(AREA_NAMES).map((a) => `/part/${a}`));
  expect(lanes([], [], "2027-01-07").map((l) => l.a).sort()).toEqual(Object.keys(AREA_NAMES).sort()); // each has its page, with an empty list too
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
      for (const fold of screen.queryAllByTestId(/^(fold-|more-(being|waiting)$)/)) fireEvent.click(fold);
      const text = document.body.innerHTML;
      cleanup();
      return text;
    }).join("");
  test.each<[string, () => ReactNode, string[]]>([
    ["Cain's page", Cain, ["ReasonH1", "NameH2", "ReasonM1"]],
    ["In motion", InMotion, ["NameH1", "NameH5", "NameM2"]],
    ["the Roadmap", Roadmap, ["ReasonH1", "NameH6", "NameH5", "ReasonM1"]],
    ["Overdue", Overdue, ["NameH1", "NameH4", "NameH5", "NameM2"]],
  ])("%s says nothing held while shut, and says it open", async (_n, Page, said) => {
    expect(whole(Page).match(/(Name|Status|Reason)H\d|(Status|Reason)M\d|4,500|350|60 dollars|1,200/g)).toBeNull();
    await open();
    const text = whole(Page);
    for (const word of said) expect(text).toContain(word);
  });
  test("an ordinary one is whole; one held is only counted, then named by its part of life, or with its sum left out", async () => {
    const rows = () => ["row-N1", "row-M1", "row-H1"].map(text);
    show([kept[0], sums[0], plain]);
    expect(drawn()).toEqual(["sec-working", "sec-waiting", "row-N1", "more-waiting"]);
    expect(text("more-waiting")).toBe("2 more waiting");
    fireEvent.click(screen.getByTestId("more-waiting"));
    expect(rows()).toEqual(["NameN1ReasonN1Moved 9 days ago", "NameM1Details locked", "Something privateDetails locked"]);
    expect(label("row-H1")).toBe("Something private. Details locked");
    await open();
    expect(rows()).toEqual(["NameN1ReasonN1Moved 9 days ago", "NameM1ReasonM1 of $350Moved 9 days ago", "NameH1ReasonH1Moved 9 days ago"]);
    expect(screen.queryByTestId("more-waiting")).toBeNull();
  });
  test("in an opened list one held gives its name and that it is locked, never when it moved: opened shut, or locked again", async () => {
    const queued = ["Q1", "Q2", "Q3", "Q4"].map((id) => it(id, { area: "health" }));
    const cains = ["C1", "C2"].map((id) => it(id, { area: "health", move: "cain", last_moved: ago(1) }));
    show([...cains, ...queued]);
    for (const id of ["more-being", "more-waiting"]) fireEvent.click(screen.getByTestId(id));
    const shutNow = () => {
      for (const id of ["row-C1", "row-C2", "row-Q1", "row-Q4"]) expect([text(id), label(id)]).toEqual(["Something privateDetails locked", "Something private. Details locked"]);
    };
    shutNow();
    await open();
    expect([text("row-C1"), text("row-Q1")]).toEqual(["NameC1Moved a day ago", "NameQ1ReasonQ1Moved 9 days ago"]);
    if (screen.queryByTestId("row-Q4") === null) fireEvent.click(screen.getByTestId("more-waiting"));
    act(() => shut());
    for (const id of ["more-being", "more-waiting"]) if (screen.getByTestId(id).getAttribute("aria-expanded") !== "true") fireEvent.click(screen.getByTestId(id));
    shutNow();
  });
  test("on the other pages too, one held says so where its reason would be", () => {
    show([it("H1", { area: "health" })], {}, now, Roadmap);
    expect([text("row-H1"), label("row-H1")]).toEqual([expect.stringContaining("Details locked"), expect.stringContaining("Details locked")]);
    cleanup();
    show([it("H1", { area: "health" })], {}, now, InMotion);
    expect([text("row-H1"), label("row-H1")]).toEqual([expect.stringContaining("Details locked"), expect.stringContaining("Details locked")]);
  });
  test("what counts as an amount: one table, by what is told of a thing and by whether it is held", () => {
    const sum = ["Refund 2000", "Charging 2000", "Pricing 2000", "Invoicing 2000", "Charges of 2000", "Billed 2000", "Refunding 2000", "The fee is 2000", "1950 for the invoice", "Two loans of about 2000", "It cost a grand opening the shop", "Two and a half grand opening deposit", "A grand\nopening the shop", "Rent a grand piano", "Grand piano repair", "The grand opening", "A grand plan", "PR 900 refund", "#900 invoice", "Error 450 fee", "A grand should cover repairs", "Sam needs a grand up front", "The roofer wants a grand a month", "Lend Sam a grand before Friday", "A grand will do", "Several grand still outstanding", "Two and a half grand for the roof", "The grand is due", "Five grand plan B", "2 grands", "Pay the roofer a grand", "A grand to the roofer", "Another grand.", "Several grand", "Half the grand is owed", "Issue 1200 refund", "Issue 1,500 to the contractor", "Issue 120", "PR 1,500", "Error 12 grand", "Pay PR 1200", "Payment of 2027", "Quote 2050", "Deposit 2000", "It costs about 1950", "Owes 2026", "Total: 2040", "Rent 2000", "2000 for the rent", "60 cents", "Two million", "USD60", "60USD", "Five grand", "5 grand", "A couple of grand", "PR 564 at $60", "Issue 12, 4,500 all in", "350 for parts",
      "The balance is 2000", "Salary 2000", "Wages of 1950", "Tax 2040", "Tax of 2027", "Budget: 2000", "The 2027 budget is 2000", "Spent 2000 on hay", "Fine 2000", "The fine is 2000", "Parking fine, 2000", "Fined 1950", "Mortgage 2000", "It is worth 2000",
      "Refund (2000)", "Invoice #2000", "Refund - 2000", "2000/month for rent", "Refund of approx. 2000", "The refund we are still waiting on from them is 2000", "2000 is what they say the roof will cost",
      "Pay 2027", "Budget 2027", "Paid in January, 2000", "Issue 564", "Fix PR 564 and pay the vet", "Fixed. Refund PR 900", "PR 564 is merged. Pay the vet", "Issue 564 is fixed",
      "Owe Mark 2030", "Pay septic 2025", "Rent: May 2025/month", "Pay 2035 tax", "Budget for 2035",
      "The 2027 budget", "Budget for 2027", "2026 taxes", "Tax return for 2026", "Tax year 2026", "Time spent in 2027", "Pay the rent in January 2027"];
    const none = ["Call the grandparents", "PR 564", "PR #564", "#564", "Issue #120", "Error 404", "The 2027 plan", "January 9", "Parent night 2027", "Pay it by phone. The 2027 plan",
      "Pay the school for the whole of the 2027 spring term", "The bill is due January 5, 2027", "All fine in 2027", "A fine day in 2027", "It works fine since 2026", "Fine, 2027 it is", "Read the fine print of 2027", "PR 564 is fine",
      "Pay the vet", "Balance the wheels", "Do the taxes"];
    for (const [list, held] of [[sum, true], [none, false]] as const)
      for (const words of list)
        for (const at of ["title", "status", "waits", "done"]) {
          const i = { ...row("T1", { title: "Plain", status: "Plain", waits: null, done: "" }), [at]: words };
          expect([words, at, isHeld(i), told(i, false).held, JSON.stringify(told(i, false)).includes(words)]).toEqual([words, at, held, held, !held && at !== "done" && (at === "title" || !/PR/.test(words))]);
        }
  });
  test("the board's own trade words are left out, locked or open, and the rest of what it says stays", () => {
    for (const open of [false, true])
      expect(told(row("T1", { title: "Plain", status: "Its Ship card is up. The gate is hung.", waits: "PR 564 to merge" }), open)).toMatchObject({ status: "The gate is hung. Part of this has no plain words yet.", waits: "No plain words for it yet" });
  });
  test("the list of words shows nothing it hid before", () => {
    const pay = ["Pay", "Owe Mark", "the rent", "Refund", "Quoted", "Budget", "Fine", "Tax", "It works", "PR", "Issue", "Fixed issue"];
    const gap = [" ", " in ", " for ", ", ", ": ", ". ", "; ", " (", " #", "/", " May ", " a/b/c/d ", " one two three ", " one two three four ", " approx. ", " incl."];
    const sums = ["12", "564", "1950", "2025", "2035", "2050", "2,000", "grand", "2k", "$5"];
    const made = pay.flatMap((p) => gap.flatMap((g) => sums.flatMap((n) => [p + g + n, n + g + p, `${p}${g}${n} tax`, `${n} is fixed${g}${p}`])));
    const texts = (x: unknown): string[] => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x).flatMap(texts) : []);
    const all = [...made, ...texts(makeFixture(now))];
    const hid = all.filter(hidBefore);
    expect(hid.length).toBeGreaterThan(1000);
    expect(hid.filter((w) => !isHeld(row("T1", { title: w, status: "Plain" })) || !isHeld(row("T1", { title: "Plain", status: w })))).toEqual([]);
  });
  test.each([[sums[0], true], [sums[2], true], [kept[0], true], [plain, false]])("a sheet asks for the lock just when its row holds back (%#)", (item, locked) => {
    show([item]);
    if (locked) fireEvent.click(screen.getByTestId(/^more-/));
    fireEvent.click(screen.getByTestId(`row-${item.id}`));
    expect(screen.queryByTestId("item-sheet") === null).toBe(locked);
  });
  test("one filed under Money says only its name, whatever its words, and a number in the name hides that too", async () => {
    const items = [it("P1", { area: "money", status: "Quoted 60", waits: "60 more" }), it("P2", { area: "money" }), it("P3", { area: "money", title: "NameP3, 60 a month" }), it("P4", { area: "money", title: "NameP4 for 2027" })];
    const opened = (some: Item[]) => {
      show(some);
      fireEvent.click(screen.getByTestId("more-waiting"));
    };
    opened(items.slice(0, 2));
    expect(["row-P1", "row-P2"].map(text)).toEqual(["NameP1Details locked", "NameP2Details locked"]);
    for (const id of ["P1", "P2"]) {
      fireEvent.click(screen.getByTestId(`row-${id}`));
      expect(screen.queryByTestId("item-sheet")).toBeNull();
    }
    const said = [document.body.textContent, ...[...document.querySelectorAll("[aria-label]")].map((n) => n.getAttribute("aria-label"))].join(" ");
    expect(said).not.toMatch(/60|(Status|Reason)P/);
    cleanup();
    opened(items.slice(2));
    expect(["row-P3", "row-P4"].map(text)).toEqual(["Something about moneyDetails locked", "NameP4 for 2027Details locked"]);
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
