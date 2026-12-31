import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Step, Thing } from "../../shared/life";
import { bigOnes, stepSay } from "../src/life";
import { day, night } from "../src/look";
import { hidden } from "../src/sums";

// A thing's steps: on Load as a bar, on its sheet as a list with his buttons under the one that is on. Drawn at the phone's
// width and the desk's, light and dark. The screens run on the sample list with the sample App (src/dev/acts.tsx).
let mockDark = false, mockWidth = 375;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
jest.mock("../src/look", () => { const look = jest.requireActual("../src/look"); return { ...look, useLook: () => (mockDark ? look.night : look.day) }; });
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({}), usePathname: () => "/load", Redirect: () => null }));
jest.mock("../src/config", () => ({ config: { ...jest.requireActual("../src/config").config, fixture: true } }));
const mockBoard = { board: null, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ ...mockBoard, now: new Date() }) }));

import { ACTS_OFF, type Acts, useActs } from "../src/acts";
import Load from "../src/app/load";
import { BigOnes, Steps } from "../src/components/Track";
import { ThingSheet } from "../src/components/Thing";
import { SampleActs } from "../src/dev/acts";
import { makeLife } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const TODAY = "2027-03-10";
const STEPS: Step[] = [{ t: "Measure", s: "done", on: "2027-03-01", note: "Twice" }, { t: "Choose the wood", s: "now" }, { t: "Build it", s: "later" }];
const thing = (over: Partial<Thing> = {}): Thing => ({ k: "a", t: "The shed", a: "home", who: "me", when: "week", shows: "all", steps: STEPS, ...over });
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
const life = makeLife(new Date());
const of = (t: string) => life.things.find((x) => x.t === t)!;
let live: Acts = ACTS_OFF;
function Spy() {
  const acts = useActs();
  useEffect(() => void (live = acts));
  return null;
}
const wrap = (page: React.ReactNode) => (
  <SafeAreaProvider>
    <ToastProvider>
      <SampleActs>
        <SheetProvider>
          {page}
          <Spy />
        </SheetProvider>
      </SampleActs>
    </ToastProvider>
  </SafeAreaProvider>
);
const big = (...things: Thing[]) => render(<BigOnes things={things} today={TODAY} onThing={() => {}} />);
const text = (id: string) => screen.getByTestId(id).textContent!;
beforeEach(() => ((mockDark = false), (live = ACTS_OFF)));
afterEach(() => (cleanup(), act(shut)));

test("only an open thing with steps is a big one, those that need him first, and health is never named", () => {
  const all = [thing({ k: "w", who: "wait" }), thing({ k: "c", who: "cain" }), { ...thing({ k: "t" }), told: true as const }, thing({ k: "h", a: "health" }), thing({ k: "p", when: "parked" }), thing({ k: "e", end: "done" }), thing({ k: "n", steps: undefined }), thing({ k: "m" })];
  expect(bigOnes(all, TODAY).map((t) => t.k)).toEqual(["m", "c", "t", "w"]);
  big(thing({ steps: undefined }));
  expect(screen.queryByTestId("big")).toBeNull();
});
test("no step word is on a page while its thing is held back, and none is kept by the short form", () => {
  for (const shows of ["name", undefined] as const) {
    const t = hidden(thing({ shows }));
    expect(t.steps).toBeUndefined();
    big(t);
    expect(screen.queryByTestId("big")).toBeNull();
    cleanup();
  }
});
test("whose move it is, the next step, and when it last moved: only what is known, and no number that scores it", () => {
  big(thing(), thing({ k: "c", who: "cain", moved: "2027-01-08" }), thing({ k: "w", who: "wait", whom: "the mill", moved: "2027-01-08" }), thing({ k: "x", who: "wait" }), thing({ k: "d", steps: STEPS.map((s) => ({ ...s, s: "done" as const })) }));
  expect(text("big-a")).toBe("The shedYour moveNext: Choose the wood");
  expect(text("big-c")).toBe("The shedCain has itNext: Choose the wood");
  expect(text("big-w")).toMatch(/^The shedWaiting on the millNext: Choose the woodLast moved .*January 8/);
  expect(text("big-x")).toBe("The shedWaiting on someone elseNext: Choose the wood");
  expect(text("big-d")).toBe("The shedEvery step is done");
  expect(screen.getByTestId("big-a").getAttribute("aria-label")).toBe("The shed. Step 2 of 3, needs you. Next: Choose the wood");
  expect(screen.getByTestId("big-d").getAttribute("aria-label")).toBe("The shed. Every step is done");
  expect(stepSay(thing({ who: "wait", whom: "the mill" }))).toBe("Step 2 of 3, waiting on the mill");
  expect(text("big")).not.toMatch(/%|\d of \d|…|\.\.\./);
});
test.each([["light", day], ["dark", night]] as const)("%s: filled is done, yellow is his alone, dotted is someone else's, an outline is to come", (name, look) => {
  mockDark = name === "dark";
  const now = (who: Thing["who"]) => {
    big(thing({ who }));
    const style = (id: string) => getComputedStyle(screen.getByTestId(id));
    const seen = { done: style("part-done").backgroundColor, now: [style("part-now").backgroundColor, style("part-now").borderTopStyle], later: style("part-later").borderTopColor };
    cleanup();
    expect([seen.done, seen.later]).toEqual([rgb(look.area.home), rgb(look.edge)]);
    return seen.now;
  };
  expect(now("me")).toEqual([rgb(look.sun), "solid"]);
  expect(now("cain")).toEqual(["rgba(0, 0, 0, 0)", "solid"]);
  expect(now("wait")).toEqual(["rgba(0, 0, 0, 0)", "dotted"]);
});
test.each([[375, "light"], [375, "dark"], [1280, "light"], [1280, "dark"]] as const)("on Load at %i, %s: the big ones stand first, each a button, and no word of them is cut", (width, name) => {
  mockDark = name === "dark";
  act(() => ((mockWidth = width), void window.dispatchEvent(new Event("resize"))));
  render(wrap(<Load />));
  const rows = within(screen.getByTestId("big")).getAllByRole("button");
  expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual(["Recital tickets", "Compare feed prices", "Farrier's new day"].map((t) => `big-${of(t).k}`));
  for (const el of screen.getByTestId("big").querySelectorAll("*")) expect(getComputedStyle(el).textOverflow).not.toBe("ellipsis");
  fireEvent.click(rows[0]);
  expect(screen.getByTestId("steps")).toBeTruthy();
});
test("opened: each step with its day, his buttons right under the one that is on, and nothing said twice", async () => {
  const t = of("Recital tickets");
  render(wrap(<ThingSheet k={t.k} />));
  await waitFor(() => expect(live.on).toBe(true), { timeout: 5000 });
  await act(() => unlock(async () => true));
  const kids = [...screen.getByTestId("steps").children];
  expect(kids.map((c) => !!within(c as HTMLElement).queryByTestId("act-step"))).toEqual([false, false, false, true, false, false]);
  expect(text("step-2")).toMatch(/^Find the day it opens.+\. It opens at noon$/);
  expect(text("thing-sheet").split("Choose the seats")).toHaveLength(2);
  expect(text("thing-move")).toBe("Your move");
  expect(within(screen.getByTestId("step-3")).getByRole("img").getAttribute("aria-label")).toBe("Step 3 of 5, needs you");
  // Done: that step is filled with today's day, the next one is on, and it is Cain's until he says what it takes.
  const acts = screen.getByTestId("thing-acts");
  act(() => void fireEvent.click(screen.getByTestId("act-step")));
  await waitFor(() => expect(within(screen.getByTestId("step-4")).getByRole("img").getAttribute("aria-label")).toBe("Step 4 of 5, Cain has it"), { timeout: 5000 });
  expect(within(screen.getByTestId("step-3")).getByRole("img").getAttribute("aria-label")).toBe("Step 3 of 5, done");
  expect(text("step-3")).toMatch(/^Choose the seats.*today/i);
  expect(screen.getByTestId("thing-acts")).toBe(acts); // the same place on the page, so the focus stays
}, 20_000);
test("his buttons stand after the step that is on, or after them all",  () => {
  render(<Steps t={thing()} today={TODAY}><i data-testid="his" /></Steps>);
  expect([...screen.getByTestId("steps").children].map((c) => !!within(c as HTMLElement).queryByTestId("his"))).toEqual([false, false, true, false]);
  cleanup();
  render(<Steps t={thing({ steps: STEPS.map((s) => ({ ...s, s: "done" })) })} today={TODAY}><i data-testid="his" /></Steps>);
  expect([...screen.getByTestId("steps").children].map((c) => !!within(c as HTMLElement).queryByTestId("his"))).toEqual([false, false, false, true]);
});
test("what the list says of it in other words is one tap down, not said again beside the step", async () => {
  const mine = "Ring the box office. The list is ready.", next = "Choose the seats by the aisle";
  Object.assign(globalThis, { surfaceLife: { ...life, things: life.things.map((t) => (t.t === "Recital tickets" ? { ...t, mine, next } : t)) } });
  try {
    render(wrap(<ThingSheet k={of("Recital tickets").k} />));
    await waitFor(() => expect(live.on).toBe(true), { timeout: 5000 });
    await act(() => unlock(async () => true));
    expect(screen.getByTestId("act-step")).toBeTruthy();
    expect(text("thing-move")).toBe("Your move");
    expect([mine, next].map((w) => text("thing-sheet").includes(w))).toEqual([false, false]);
    fireEvent.click(screen.getByTestId("thing-more"));
    expect([mine, next].map((w) => text("thing-sheet").split(w).length)).toEqual([2, 2]);
  } finally {
    delete (globalThis as { surfaceLife?: unknown }).surfaceLife;
  }
}, 20_000);
test("one that waits says who on, and when it last moved, once and in sight", () => {
  const t = of("Farrier's new day");
  render(wrap(<ThingSheet k={t.k} />));
  expect(text("thing-move")).toBe("Waiting on Sam the farrier");
  expect(text("thing-sheet").match(/Last moved/g)).toHaveLength(1);
  expect(within(screen.getByTestId("step-2")).getByRole("img").getAttribute("aria-label")).toBe("Step 2 of 3, waiting on Sam the farrier");
});
