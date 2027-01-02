import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life, Thing } from "../../shared/life";
import { ACTS_OFF, ActsContext, type Acts } from "../src/acts";
import type { BoardState } from "../src/data";
import { makeFixture, makeLife } from "../src/dev/fixture";
import { facts, thingLine, type One } from "../src/life";
import type { Live } from "../src/sealed-live";
import { toBoard } from "../src/snapshot";

// Load and a thing's own sheet: what is his comes first, nothing is made up, and no button is drawn that can't be sent.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush }), useLocalSearchParams: () => ({}), usePathname: () => "/load", Redirect: () => null }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
let mockLive: Live<Life>;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive, things: mockLive.body?.things ?? null }) }));
let acts: Acts = ACTS_OFF;

import Load from "../src/app/load";
import { shut, unlock } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const now = new Date(2027, 0, 5, 9, 0);
const today = "2027-01-05";
const life = makeLife(now);
const OFF: Live<Life> = { state: "off", body: null, reason: null, offline: false, busy: false, refresh: async () => {} };
const of = (t: string) => life.things.find((x) => x.t === t)!;
const show = (over: Partial<Live<Life>> = {}) => {
  mockLive = { ...OFF, state: "open", body: life, ...over };
  render(
    <SafeAreaProvider>
      <ActsContext.Provider value={acts}>
        <ToastProvider>
          <SheetProvider>
            <Load />
          </SheetProvider>
        </ToastProvider>
      </ActsContext.Provider>
    </SafeAreaProvider>,
  );
};
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
beforeEach(() => {
  mockState = { board: toBoard(makeFixture(now)), now, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
  acts = ACTS_OFF;
  mockPush.mockClear();
});
afterEach(() => (cleanup(), act(shut)));

test("the crowded part says so and opens to its first two; the rest stay shut", () => {
  show();
  expect(screen.getByTestId("finding-sub").textContent).toContain("Farm is the crowded one.");
  expect(screen.getByTestId("load").textContent!.match(/box is one thing/g)).toHaveLength(1);
  const farm = within(screen.getByTestId("lane-farm"));
  expect(farm.getAllByTestId("block-his")).toHaveLength(4);
  expect(farm.getAllByTestId("block-cain")).toHaveLength(1);
  expect(farm.getAllByTestId("block-waits")).toHaveLength(1);
  expect(within(screen.getByTestId("peek-farm")).getAllByTestId(/^thing-/)).toHaveLength(2);
  expect(screen.queryByTestId("peek-home")).toBeNull();
  tap("more-farm");
  expect(screen.queryByTestId("peek-farm")).toBeNull();
  expect(within(screen.getByTestId("all-farm")).getAllByTestId(/^thing-/)).toHaveLength(5); // his four, and one waiting
  // Shut by him, it stays shut.
  tap("lane-farm-open");
  expect(screen.queryByTestId("peek-farm")).toBeNull();
  expect(screen.queryByTestId("all-farm")).toBeNull();
});

test("Cain's part is one line until it is tapped, and what ended is kept", () => {
  show();
  tap("lane-farm-open");
  const cains = `thing-${of("Compare feed prices").k}`;
  expect(screen.queryByTestId(cains)).toBeNull();
  expect(screen.getByTestId("fold-farm-cain").textContent).toContain("Cain is moving 1");
  tap("fold-farm-cain");
  expect(screen.getByTestId(cains)).toBeTruthy();
  tap("fold-farm-ended");
  expect(screen.getByTestId(`thing-${of("Second water trough").k}`).textContent).toContain("Let go");
});

test("every part has its row, and one that isn't fully known says so", () => {
  show();
  expect(screen.getAllByTestId(/^lane-[a-z]+$/)).toHaveLength(8);
  expect(screen.getByTestId("lane-work").textContent).toContain("Busy hours only");
  expect(screen.getByTestId("lane-family").textContent).toContain("Two regular jobs");
  expect(screen.getByTestId("lane-family").textContent).not.toContain("confirmed");
  tap("lane-family-open");
  expect(screen.getByTestId("lane-family").textContent).toContain("Not confirmed yet");
  expect(screen.getByTestId("lane-farm").textContent).not.toContain("confirmed");
  expect(screen.getByTestId("lane-home").textContent).toContain("was\u00a0due");
});

test("a locked regular job is its name alone, though another is confirmed", () => {
  const duties = [{ a: "family" as const, t: "Pack the lunches", how: "Daily", sure: true as const }, { a: "family" as const, t: "Something locked", how: "" }];
  for (const cut of ["shut", undefined] as const) {
    cleanup();
    show({ body: { ...life, duties: [duties[0], { ...duties[1], ...(cut ? { cut } : {}) }] } });
    tap("lane-family-open");
    expect(screen.getByTestId("lane-family").textContent!.includes("Not confirmed yet")).toBe(!cut);
  }
});

describe("health on Load", () => {
  const sick = (n: number, over: Partial<Thing> = {}): Thing[] => Array.from({ length: n }, (_, i) => ({ k: `sick${i}`.padEnd(22, "0"), t: `Blood test ${i}`, a: "health", who: "me", when: "now", by: "2027-01-07", ...over }));
  const jobs = [{ a: "health" as const, t: "Refill", how: "monthly" }];
  test("locked, its row is its name and a lock, the same whatever it holds, and it leads to its page", () => {
    const rows = [sick(5), sick(1, { when: "parked", by: undefined }), sick(1, { who: "cain" }), []].map((things, i) => {
      show({ body: { ...life, things, duties: i ? [] : jobs } });
      const row = screen.getByTestId("lane-health");
      const drawn = [row.outerHTML, document.body.textContent];
      expect(row.textContent).toBe("Health and fitness");
      expect(screen.getByTestId("lane-health-open").getAttribute("aria-label")).toBe("Health and fitness, locked");
      expect(document.documentElement.outerHTML).not.toContain("Blood test");
      tap("lane-health-open");
      expect(mockPush).toHaveBeenLastCalledWith("/part/health");
      cleanup();
      return drawn[0];
    });
    expect(new Set(rows).size).toBe(1);
  });
  test("unlocked it is a row like the others, and shuts with the lock", async () => {
    show({ body: { ...life, things: sick(5), duties: jobs } });
    await act(() => unlock(async () => true));
    const row = () => screen.getByTestId("lane-health");
    expect(within(row()).getAllByTestId("block-his")).toHaveLength(5);
    expect(row().textContent).toContain("One regular job");
    expect(row().textContent).toContain("Blood test 0, due\u00a0Thursday");
    // Said aloud by the screen reader it is still how many, not which.
    expect(screen.getByTestId("lane-health-open").getAttribute("aria-label")).toBe("Health and fitness. Five yours. One regular job");
    tap("lane-health-open");
    expect(screen.getByTestId("all-health")).toBeTruthy();
    act(shut);
    expect(row().textContent).toBe("Health and fitness");
    expect(document.documentElement.outerHTML).not.toContain("Blood test");
  });
  test.each([false, true])("it is never in the headline or the line under it, even as the only crowded part (open: %s)", async (open) => {
    show({ body: { ...life, things: [...sick(5), ...sick(2, { who: "cain" })], duties: [] } });
    if (open) await act(() => unlock(async () => true));
    expect(screen.getByTestId("finding").textContent).not.toMatch(/health|sick/i);
    expect(screen.getByTestId("finding-sub").textContent).toMatch(/^Cain has nothing under way here\./);
  });
});

test("a thing opens its own sheet, with what is known and no button; one with a question opens its decision page", () => {
  show();
  tap("more-farm");
  tap(`thing-${of("Winter hay").k}`);
  expect(mockPush).toHaveBeenCalledWith(`/decide/${of("Winter hay").k}`);
  expect(screen.queryByTestId("thing-sheet")).toBeNull();
  tap(`thing-${of("Fence by the gate").k}`);
  const sheet = within(screen.getByTestId("thing-sheet"));
  expect(sheet.queryByTestId("thing-acts")).toBeNull();
  // What he would act on is in sight; the background is one tap down, and that tap is the only button.
  expect(sheet.queryAllByRole("button").map((b) => b.textContent)).toEqual(["More about itShow", "All of Farm"]);
  const before = screen.getByTestId("thing-sheet").textContent!;
  tap("thing-more");
  expect([before, screen.getByTestId("thing-sheet").textContent!].map((s) => s.includes("Finished when"))).toEqual([false, true]);
});

test("a row of his has Did it or Done, one that asks or is another's has none, and the sheet has the whole set", () => {
  const did = jest.fn(async () => "kept" as const);
  acts = { ...ACTS_OFF, on: true, held: () => false, tap: did };
  show();
  const k = of("Fence by the gate").k;
  tap("lane-farm-open");
  for (const t of life.things.filter((x) => x.a === "farm" && !x.end)) {
    const b = screen.queryByTestId(`act-${t.k}`);
    if (b) expect([t.who, !!t.choice, b.textContent]).toEqual(["me", false, t.next ? "Did it" : "Done"]);
    else expect(t.who !== "me" || !!t.choice || !!t.back || t.when === "parked").toBe(true);
  }
  tap(`act-${k}`);
  tap(`thing-${k}`);
  tap("act-done");
  expect(did.mock.calls).toEqual([[{ act: "step" }, k], [{ act: "done" }, k]]);
  expect(screen.getByTestId("act-gone").textContent).toBe("Let go");
});
test("with no part of his own, the next step is said once, over its button; with no taps it is said at the top", () => {
  const { mine: _, ...t } = of("Fence by the gate");
  for (const on of [true, false]) {
    acts = { ...ACTS_OFF, on, held: () => false };
    show({ body: { ...life, things: life.things.map((x) => (x.k === t.k ? t : x)) } });
    tap("lane-farm-open");
    tap(`thing-${t.k}`);
    const sheet = within(screen.getByTestId("thing-sheet"));
    expect([sheet.queryByTestId("thing-move")?.textContent, !!sheet.queryByTestId("step"), sheet.getAllByText(t.next!)]).toEqual([on ? undefined : t.next, on, [expect.anything()]]);
    cleanup();
  }
});

test("a field the record doesn't have is not there, and a guess says it is one", () => {
  const bare: Thing = { k: "bare".padEnd(22, "0"), t: "Bare", a: "home", who: "me", when: "none" };
  expect(facts(bare, today)).toEqual([]);
  expect(thingLine(bare, today)).toBeNull();
  expect(thingLine({ ...bare, by: "2027-02-20", guess: true }, today)).toBe("Around February 20, a guess");
  // The move is said once.
  expect(facts({ ...bare, mine: "Pick a colour" }, today)).toEqual([]);
  expect(facts({ ...bare, mine: "Pick a colour", next: "Buy it" }, today)).toEqual([["Next step", "Buy it"]]);
});

test("with no list it says why and claims nothing, and the roadmap is still a tap away", () => {
  const again = jest.fn(async () => {});
  show({ state: "none", body: null, reason: "slow", refresh: again });
  expect(screen.getByTestId("finding").textContent).toBe("Your list isn't here yet");
  expect(screen.queryAllByTestId(/^lane-/)).toHaveLength(0);
  tap("note-act");
  expect(again).toHaveBeenCalled();
  tap("older");
  expect(mockPush).toHaveBeenCalledWith("/roadmap");
});

test("an old list says how old it is", () => {
  show({ body: { ...life, made: makeLife(new Date(2027, 0, 3, 9, 0)).made } });
  expect(screen.getByTestId("note").textContent).toContain("This is from");
});

test("what is set aside with no day to come back is said once, over the list, and one with a day keeps it", () => {
  const aside = (k: string, back?: string): Thing => ({ k: k.padEnd(22, "0"), t: `Aside ${k}`, a: "self", who: "me", when: "parked", ...(back ? { back } : {}) });
  show({ body: { ...life, things: [aside("one"), aside("two"), aside("three", "2099-04-01")] } });
  tap("lane-self-open");
  tap("fold-self-aside");
  const all = screen.getByTestId("all-self").textContent!;
  expect(all.match(/No date yet/g)).toHaveLength(1);
  expect(all.indexOf("Back April 1")).toBeLessThan(all.indexOf("No date yet"));
  expect(screen.getByTestId(`thing-${"one".padEnd(22, "0")}`).textContent).toBe("Aside one");
});

test("a danger is never behind a crowded part's count, and a fold that holds one says so", () => {
  const made = (k: string, over: object = {}) => ({ ...life.things[0], k, t: `Made up ${k}`, a: "farm" as const, choice: undefined, who: "me" as const, whom: undefined, by: undefined, guess: undefined, back: undefined, danger: undefined, ...over });
  const his = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => made(`h${n}`, { by: `2027-02-0${n}` }));
  show({ body: { ...life, things: [...his, made("h9", { by: "2027-02-20", danger: true }), made("c1", { who: "cain", danger: true })] } });
  expect(screen.getByTestId("peek-farm").textContent).toContain("Made up h9Someone could get hurt");
  expect(screen.getByTestId("more-farm").textContent).toBe("6 more of yours");
  act(() => void fireEvent.click(screen.getByTestId("lane-farm-open")));
  expect(screen.getByTestId("fold-farm-cain").textContent).toContain("Someone could get hurt");
});
