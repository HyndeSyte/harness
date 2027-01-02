import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life } from "../../shared/life";
import { ACTS_OFF, ActsContext, type Acts } from "../src/acts";
import { amount, around, decideHead, grid, safeLine, whoseLine } from "../src/decide";
import { makeFixture, makeLife } from "../src/dev/fixture";
import type { One } from "../src/life";
import { toBoard } from "../src/snapshot";

// The decision page: Cain's pick or plainly none, options side by side, and no number or button nobody has.
let mockK = "";
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ k: mockK }), usePathname: () => `/decide/${mockK}`, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
const mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
let mockLife: Life;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: { state: "open", body: mockLife, reason: null, offline: false, busy: false, refresh: async () => {} }, things: mockLife.things }) }));
let acts: Acts = ACTS_OFF;

import Decide from "../src/app/decide/[k]";
import { shut, unlock } from "../src/lock";
import * as look from "../src/look";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const today = "2027-01-05";
const life = makeLife(mockNow);
const of = (t: string): One => life.things.find((x) => x.t === t)!;
const page = (t: One) => {
  mockK = t.k;
  mockLife = { ...life, things: life.things.map((x) => (x.k === t.k ? t : x)) };
  return (
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>
          <ActsContext.Provider value={acts}>
            <Decide />
          </ActsContext.Provider>
        </SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>
  );
};
let again: (t: One) => void;
const show = (t: One) => {
  const { rerender } = render(page(t));
  again = (now) => rerender(page(now));
};
beforeEach(() => void (acts = ACTS_OFF));
afterEach(() => (cleanup(), act(shut)));

test("Cain's pick is in the title, marked in the options, with why; no button when none can be sent", () => {
  show(of("Winter hay"));
  expect(screen.getByTestId("finding").textContent).toBe("Cain's pick: Same as last year");
  expect(screen.getByTestId("finding-sub").textContent).toBe("Which hay for the winter?");
  expect(screen.getByTestId("opt-0").textContent).toContain("Cain's pick");
  expect(screen.getByTestId("opt-1").textContent).toBe("Bigger bales");
  expect(screen.getByTestId("why").textContent).toContain("It needs no new kit.");
  expect(screen.getByTestId("whose").textContent).toBe("Decide by Saturday");
  expect(screen.getAllByRole("button").map((b) => b.getAttribute("data-testid"))).toEqual(expect.arrayContaining(["about"]));
  expect(screen.queryByTestId("thing-acts")).toBeNull();
  act(() => void fireEvent.click(screen.getByTestId("about")));
  expect(within(screen.getByTestId("thing-sheet")).getByText("Winter hay")).toBeTruthy();
});
test("what is Cain's to prepare is still his to choose, with what Cain is finding out", () => {
  show(of("Where the shed goes"));
  expect(screen.getByTestId("finding").textContent).toBe("No pick yet. Two things aren't known");
  expect(screen.getByTestId("whose").textContent).toBe("The choice is yours. Cain is getting it ready.");
  expect(screen.getByTestId("lacks").textContent).toBe("Cain is still finding outHow steep the ground isWhether the county wants a permit");
  expect(screen.queryByTestId("why")).toBeNull();
  expect(screen.getByTestId("options").textContent).not.toContain("Cain's pick");
  // Every option has one plain sum, so they are drawn against each other; the words stay.
  expect(screen.getAllByTestId(/^bar-cost-/)).toHaveLength(3);
  expect(screen.getByTestId("cost-1").textContent).toBe("$1,500 to $2,100");
  expect(screen.getByTestId("good-1").textContent).toBe("Nothing noted");
});
test("whose move it is comes from the step it is at, and from what he just answered", () => {
  const t = { ...of("Winter hay"), who: "me" as const }, steps = [{ t: "Ask the sellers", s: "now" as const, who: "cain" as const }];
  expect([t, { ...t, steps }, { ...t, told: true as const }].map((x) => whoseLine(x))).toEqual([null, "The choice is yours. Cain is getting it ready.", null]);
  // None of these: the head says that Cain has been told, and nothing under it says whose move it is again.
  show({ ...t, who: "cain", told: true });
  expect([screen.getByTestId("finding-sub").textContent, screen.queryByTestId("whose")]).toEqual([expect.stringContaining("Cain has been told."), null]);
});
test("each option has its Pick under its name, called by that name; none of these and another day stand under them all", () => {
  const did = jest.fn(async () => "kept" as const);
  acts = { ...ACTS_OFF, on: true, held: () => false, tap: did };
  const t = of("Winter hay");
  show(t);
  const picks = within(screen.getByTestId("picks")).getAllByRole("button");
  expect(picks.map((b) => [b.textContent, b.getAttribute("aria-label")])).toEqual(t.choice!.opts.map((o) => ["Pick", `Pick: ${o.t}`]));
  // In the table, right under the names and over what is compared; the two others after it.
  const at = ["opt-0", "pick-0", "cost-0", "pick-none", "act-later"].map((id) => screen.getByTestId(id));
  at.slice(1).forEach((e, i) => expect(at[i].compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  expect([screen.getByTestId("options").contains(at[1]), screen.getByTestId("options").contains(at[3]), screen.getByTestId("opt-0").contains(at[1])]).toEqual([true, false, false]);
  expect(screen.queryByTestId("act-done")).toBeNull();
  act(() => void fireEvent.click(screen.getByTestId("pick-1")));
  act(() => void fireEvent.click(screen.getByTestId("pick-none")));
  expect(screen.getByTestId("act-later").textContent).toBe("Ask me on a day");
  act(() => void fireEvent.click(screen.getByTestId("act-later")));
  act(() => void fireEvent.click(within(screen.getByTestId("days")).getByText("Tomorrow")));
  expect(did.mock.calls).toEqual([[{ act: "pick", pick: "1" }, t.k], [{ act: "pick", pick: "none" }, t.k], [{ act: "later", day: "2027-01-06" }, t.k]]);
});
test("on a question he set aside, another day comes first, then bringing it back, then letting it go", () => {
  acts = { ...ACTS_OFF, on: true, held: () => false };
  show({ ...of("Winter hay"), when: "parked" } as One);
  const said = screen.getAllByTestId(/^act-/).map((b) => b.textContent);
  expect(said.slice(0, 3)).toEqual(["Ask me on a day", "Bring back", "Let go"]);
});
test("a choice in a thing with steps: to let all of it go stands apart, and Done isn't offered beside the options", () => {
  acts = { ...ACTS_OFF, on: true, held: () => false };
  show({ ...of("Winter hay"), steps: [{ t: "Ask the prices", s: "done" }, { t: "Choose one", s: "now" }] });
  expect([screen.getByTestId("apart").textContent, screen.getByTestId("act-later").textContent, screen.queryByTestId("act-done")]).toEqual(["The whole thingLet go", "Ask me on a day", null]);
});
test("a head is no button: Cain's pick has an outline and its words, in no colour a button has; the pick below has that", () => {
  const light = jest.spyOn(look, "useLook");
  for (const l of [look.day, look.night]) {
    light.mockReturnValue(l);
    acts = { ...ACTS_OFF, on: true, held: () => false };
    show(of("Winter hay"));
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
    const [mine, other] = [0, 1].map((i) => getComputedStyle(screen.getByTestId(`opt-${i}`)));
    expect([mine.backgroundColor, other.backgroundColor].map((c) => /^(rgba\(0, 0, 0, 0\)|transparent|)$/.test(c))).toEqual([true, true]);
    expect([mine.borderTopColor, other.borderTopColor]).toEqual([rgb(l.ink), rgb(l.bg)]);
    expect(screen.getByTestId("opt-0").textContent).toContain("Cain's pick");
    const fill = (id: string) => getComputedStyle(screen.getByTestId(id).firstElementChild!).backgroundColor;
    expect([fill("pick-0"), fill("pick-1"), fill("cost-0")].map((c) => c === rgb(l.act))).toEqual([true, false, false]);
    cleanup();
  }
  light.mockRestore();
});
const YES = `rgb(${[1, 3, 5].map((i) => parseInt(look.day.act.slice(i, i + 2), 16)).join(", ")})`;
const yellow = () => screen.queryAllByRole("button").filter((b) => [b, b.firstElementChild].some((e) => e && getComputedStyle(e).backgroundColor === YES)).map((b) => b.textContent);
test("once he picked, the page leads with that and that it is with Cain, said once, with Undo, and no button there asks to be pressed", () => {
  const { choice, ...rest } = of("Winter hay");
  const pick = { id: "1", n: 1, on: { act: "pick", pick: "1" }, thing: { ...rest, choice }, at: 1000, heard: 2000, state: "applied", sends: [], done: "p" } as object as Acts["all"][number];
  const undo = jest.fn(async () => "kept" as const);
  const t: One = { ...rest, who: "cain", next: choice!.opts[1].t };
  // Ten days on it still stands, for as long as it can be undone.
  for (const now of [3000, 10 * 86_400_000]) {
    acts = { ...ACTS_OFF, on: true, held: () => false, all: [pick], now, undo };
    show(t);
    expect(screen.getByTestId("finding").textContent).toBe(`You picked: ${choice!.opts[1].t}`);
    expect(screen.getByTestId("tap-line").textContent).toBe("Cain has it.");
    expect(screen.getByTestId("decide").textContent!.match(/With Cain|Cain has it/g)).toHaveLength(1);
    expect(screen.queryByText(/no question open/)).toBeNull();
    expect(yellow()).toEqual([]);
    act(() => void fireEvent.click(screen.getByTestId("tap-undo")));
    expect(undo).toHaveBeenLastCalledWith(pick);
    cleanup();
  }
  // With no pick of his known here, Cain still has it.
  acts = { ...ACTS_OFF, on: true, held: () => false };
  show(t);
  expect(screen.getByTestId("decide").textContent).toContain("Cain has it. There is no question open here.");
  // Its name is the title, so the line under it has only the part it is in.
  expect(screen.getByTestId("decide").textContent!.match(/Winter hay/g)).toHaveLength(1);
  expect(yellow()).toEqual([]);
});
test("where Cain has still to write what comes next, the head says it the way the thing's own page does", () => {
  const { choice: _, ...plain } = of("Winter hay"), t: One = { ...plain, who: "cain", next: "Cain works out what comes after: Ring the hay man" };
  expect(decideHead(t, today).sub).toBe("Waiting on Cain. There is no question open here.");
});
test("a finger down on one option as a new list comes never comes up on another, nor on none of a choice that changed", () => {
  const tap = jest.fn(async () => "kept" as const), two = [{ t: "Plan", cost: "$40" }, { t: "Plan", cost: "$90" }];
  acts = { ...ACTS_OFF, on: true, held: () => false, tap };
  const w = of("Winter hay"), made = (opts: typeof two): One => ({ ...w, choice: { q: w.choice!.q, opts } });
  const press = (id: string, was: One, now: One) => {
    show(was);
    const down = screen.getByTestId(id);
    fireEvent.mouseDown(down);
    again(now);
    // A browser gives the click to what the finger went down on, and only while that is still there.
    const up = screen.getByTestId(id);
    act(() => { fireEvent.mouseUp(up); if (up === down) fireEvent.click(up); });
    cleanup();
    return tap.mock.calls.splice(0).length;
  };
  const was = made(two), swapped = made([two[1]!, two[0]!]);
  expect([press("pick-0", was, made([...two])), press("pick-none", was, made([...two]))]).toEqual([1, 1]);
  expect([press("pick-0", was, swapped), press("pick-1", was, swapped), press("pick-none", was, swapped)]).toEqual([0, 0, 0]);
});
test("the colour for pressing is on what is his alone", () => {
  acts = { ...ACTS_OFF, on: true, held: () => false };
  const t = of("Winter hay"), { choice: _, ...plain } = t;
  const told = { ...t, told: true };
  for (const x of [{ ...t, who: "cain" }, { ...t, who: "wait" }, { ...plain, who: "cain" }, { ...plain, who: "wait" }, told] as One[]) {
    show(x);
    expect(yellow()).toEqual([]);
    cleanup();
  }
  for (const x of [{ ...t, who: "me" }, { ...plain, who: "me" }] as One[]) {
    show(x);
    expect(yellow().length).toBe(1);
    cleanup();
  }
  // With a next step it is on that he did it, and not on what ends the whole thing.
  show({ ...plain, who: "me", next: "Ring the hay man" } as One);
  expect(yellow()).toEqual(["I did this"]);
  expect(["thing-acts", "apart"].map((id) => screen.getByTestId(id).textContent)).toEqual([expect.stringMatching(/^Next stepRing the hay manI did this/), "The whole thingAll finishedLet go"]);
});
test("two options that read the same are told apart by their place", () => {
  acts = { ...ACTS_OFF, on: true, held: () => false };
  const t = of("Winter hay");
  show({ ...t, choice: { ...t.choice!, opts: [{ t: "Plan" }, { t: "Plan" }] } });
  expect([0, 1].map((i) => screen.getByTestId(`pick-${i}`).getAttribute("aria-label"))).toEqual(["Pick: Choice 1: Plan", "Pick: Choice 2: Plan"]);
});
test("one that ended, or has no question, asks nothing", () => {
  const over: One = { ...of("Winter hay"), end: "done", ended: today };
  expect(decideHead(over, today)).toEqual({ finding: "Winter hay", sub: "Done today" });
  show(over);
  expect(screen.queryByTestId("options")).toBeNull();
  expect(decideHead(of("Old trailer"), today).sub).toBe("There is no question open here.");
});
test("who it waits on is said, and a last safe day gone by says so", () => {
  const t = of("Winter hay");
  expect([whoseLine({ ...t, who: "wait", whom: "Sam" }), whoseLine({ ...t, who: "wait" })]).toEqual(["The choice is yours. It waits on Sam first.", "The choice is yours. It waits on someone else first."]);
  expect(safeLine({ ...t, choice: { ...t.choice!, safe: "2026-12-20" } }, today)).toBe("Your answer was due December 20");
  expect(around({ ...t, next: "Ask", choice: { ...t.choice!, lacks: undefined, none: undefined } })).toEqual([{ name: "Next step", lines: ["Ask"], testID: "next" }]);
});
test("a bar needs one plain number in every option, all of one kind", () => {
  expect(["$400", "about $1,900.", "about $20 to $35 a month", "3 hours", "$1.50", "$90 asking"].map((t) => amount(t))).toEqual([
    { low: 400, high: 400, unit: "$|" },
    { low: 1900, high: 1900, unit: "$|" },
    { low: 20, high: 35, unit: "$|a month" },
    { low: 3, high: 3, unit: "|hour" },
    { low: 1.5, high: 1.5, unit: "$|" },
    { low: 90, high: 90, unit: "$|" },
  ]);
  expect(["$2k", "$400, plus $30 a month", "free", "under $50", "$90 to $20", "an hour", "$1,9", undefined].map((t) => amount(t))).toEqual(Array(8).fill(null));
  const bars = (...costs: (string | undefined)[]) => grid({ q: "Which?", opts: costs.map((cost, i) => ({ t: `${i}`, cost })) })[0]?.bars ?? null;
  expect(bars("$50", "$100")).toEqual([{ low: 0.5, high: 0.5 }, { low: 1, high: 1 }]);
  expect([bars("$50", "$100 a month"), bars("$50", undefined), bars("$0", "$0")]).toEqual([null, null, null]);
});
test("a number whose words change what it means gets no bar, nor does any option beside it", () => {
  const cost = (...costs: string[]) => grid({ q: "Which?", opts: costs.map((c, i) => ({ t: `${i}`, cost: c })) })[0];
  for (const said of ["$400 or more", "$400 plus tax", "3 pm", "5 January", "10", "$5 pm", "2 trips"]) {
    expect(amount(said)).toBeNull();
    expect(cost("$100", said).bars).toBeNull();
  }
  expect(["2 hours a week", "$20 per month", "45 minutes"].map((t) => amount(t)?.unit)).toEqual(["|hour a week", "$|per month", "|minute"]);
});
test("a cost or a time nobody knows is said, and a blank is nothing", () => {
  const rows = grid({ q: "Which?", opts: [{ t: "One", cost: "  ", good: "." }, { t: "Two" }] });
  expect(rows.map((r) => r.id)).toEqual(["cost", "time"]);
  expect(rows.every((r) => r.cells.every((c) => c === null))).toBe(true);
});

test("what he answered leads; the question, kept only on this device, isn't said while the lock is shut, though Cain has marked the thing to be shown since", async () => {
  const was = of("Winter hay"), { choice, ...rest } = was;
  const at = Date.now(), thing = { ...was, shows: undefined };
  acts = { ...ACTS_OFF, on: true, now: at, held: () => false, all: [{ id: "1", thing, on: { act: "pick", pick: "1" }, at, heard: at, state: "applied", done: "p", sends: [] } as object as Acts["all"][number]] };
  const says = () => document.body.innerHTML.includes(choice!.q);
  show({ ...rest, who: "cain", next: choice!.opts[1].t, shows: "all" });
  expect([screen.getByTestId("finding").textContent, screen.queryByTestId("finding-sub"), says()]).toEqual([`You picked: ${choice!.opts[1].t}`, null, false]);
  await act(() => unlock(async () => true));
  expect(screen.getByTestId("finding-sub").textContent).toBe(choice!.q);
  act(shut);
  expect(says()).toBe(false);
  cleanup();
  // Its words are others by now: the option isn't said either.
  show({ ...rest, who: "cain", next: "Ring the farm shop", shows: "all" });
  expect([says(), document.body.innerHTML.includes(choice!.opts[1].t)]).toEqual([false, false]);
});
