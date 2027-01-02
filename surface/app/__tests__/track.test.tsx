import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterStep } from "../../shared/act";
import { AREAS, cleanLife, type Step, type Thing } from "../../shared/life";
import { bigOnes, type One, SHORT, stepSay, stepTurn, turnOf } from "../src/life";
import { day, night } from "../src/look";
import { hidden, NO_NAME } from "../src/sums";

// A thing's steps: on Load as a bar, on its sheet as a list with his buttons under the one that is on. Drawn at the phone's
// width and the desk's, light and dark. The screens run on the sample list with the sample App (src/dev/acts.tsx).
let mockDark = false, mockWidth = 375;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
jest.mock("../src/look", () => { const look = jest.requireActual("../src/look"); return { ...look, useLook: () => (mockDark ? look.night : look.day) }; });
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({}), usePathname: () => "/load", Redirect: () => null }));
jest.mock("../src/config", () => ({ config: { ...jest.requireActual("../src/config").config, fixture: true } }));
const mockBoard = { board: null, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ ...mockBoard, now: new Date() }) }));

import { ACTS_OFF, type Acts, ActsContext, useActs } from "../src/acts";
import Load from "../src/app/load";
import { BigOnes, Steps } from "../src/components/Track";
import { offered, rowOffer } from "../src/act-say";
import { ThingActs } from "../src/components/Acts";
import { ThingSheet } from "../src/components/Thing";
import { SampleActs } from "../src/dev/acts";
import { makeLife } from "../src/dev/fixture";
import { shut, sumless, unlock } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const TODAY = "2027-03-10";
const STEPS: Step[] = [{ t: "Measure", s: "done", on: "2027-03-01", note: "Twice" }, { t: "Choose the wood", s: "now" }, { t: "Build it", s: "later" }];
const thing = (over: Partial<Thing> = {}): Thing => ({ k: "a", t: "The shed", a: "home", who: "me", when: "week", shows: "all", steps: STEPS, ...over });
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
const lum = (c: string) => [0.2126, 0.7152, 0.0722].reduce((n, w, i) => { const v = Number(c.match(/\d+/g)![i]) / 255; return n + w * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }, 0.05);
const ratio = (a: string, b: string) => Math.max(lum(a), lum(b)) / Math.min(lum(a), lum(b));
const ALL_DONE = STEPS.map((s) => ({ ...s, s: "done" as const }));
const said = (o: Partial<Thing>) => [0, 1, 2].map((i) => stepSay(thing(o), TODAY, i));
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
// Whose move it is on a sheet: beside the step that is on, or by itself where no step is.
const move = () => (screen.queryByTestId("thing-move") ?? within(screen.getByTestId("steps")).getByTestId("turn")).textContent;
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
test("health's steps are in no page's hands while the lock is shut, whatever its mark", () => {
  const t = hidden(thing({ a: "health", t: "Checkup", shows: "all" }));
  expect([t.t, t.steps]).toEqual([NO_NAME.health, undefined]);
  const { container } = render(wrap(<><BigOnes things={[t]} today={TODAY} onThing={() => {}} /><ThingActs t={t} today={TODAY} /></>));
  expect(container.innerHTML).not.toMatch(/Measure|Choose the wood|Build it|Step \d/);
});
test("whose move it is, the next step, and when it last moved: only what is known, and no number that scores it", () => {
  big(thing(), thing({ k: "c", who: "cain", moved: "2027-01-08" }), thing({ k: "w", who: "wait", whom: "the mill", moved: "2027-01-08" }), thing({ k: "x", who: "wait" }), thing({ k: "d", steps: ALL_DONE }), thing({ k: "f", who: "cain", steps: ALL_DONE }));
  expect(text("big-a")).toBe("The shedYour moveStep 2 of 3Next: Choose the wood");
  expect(text("big-c")).toBe("The shedCain has itStep 2 of 3Next: Choose the wood");
  expect(text("big-w")).toMatch(/^The shedWaiting on the millStep 2 of 3Next: Choose the woodLast moved .*January 8/);
  expect(text("big-x")).toBe("The shedWaiting on someone elseStep 2 of 3Next: Choose the wood");
  expect([text("big-d"), text("big-f")]).toEqual(["The shedYour moveEvery step is done", "The shedCain has itEvery step is done"]); // which of them is his is said there too
  expect(screen.getByTestId("big-a").getAttribute("aria-label")).toBe("The shed. Step 2 of 3, needs you. Next: Choose the wood");
  expect(screen.getByTestId("big-d").getAttribute("aria-label")).toBe("The shed. Every step is done, needs you");
  expect([{ who: "wait", whom: "the mill" } as const, { who: "cain" } as const].map((is) => stepSay(thing(is), TODAY))).toEqual(["Step 2 of 3, waiting on the mill", "Step 2 of 3, Cain has it"]);
  expect(text("big")).not.toMatch(/%|…|\.\.\./);
});
test("when his next step says something else, that is what is said to come next, and only while it is his", () => {
  big(thing({ next: "Ask for two samples" }), thing({ k: "s", next: "choose the wood." }), thing({ k: "d", next: "Sweep up", steps: ALL_DONE }), thing({ k: "c", who: "cain", next: "Order the wood" }));
  expect(["a", "s", "d", "c"].map((k) => text(`big-${k}`).match(/(Step 2 of 3|Every step is done).*/)![0])).toEqual(["Step 2 of 3Next: Ask for two samples", "Step 2 of 3Next: Choose the wood", "Every step is doneNext: Sweep up", "Step 2 of 3Next: Choose the wood"]);
  expect(screen.getByTestId("big-a").getAttribute("aria-label")).toBe("The shed. Step 2 of 3, needs you. Next: Ask for two samples");
});
test("a thing that says me while its step waits on someone else, or is with Cain, is nowhere his, as home sends it", () => {
  const steps = (who: Thing["who"]) => STEPS.map((s) => (s.s === "now" ? { ...s, who } : s));
  const [a, c, n] = life.things.map((t) => t.k); // keys as home mints them
  const { list } = cleanLife({ ...life, made: "2027-03-10T12:00:00Z", things: [thing({ k: a, steps: steps("wait") }), thing({ k: c, steps: steps("cain") }), thing({ k: n, next: "Ask for two samples", steps: steps("wait") })] });
  big(...list.things);
  expect(list.things.map((t) => t.who)).toEqual(["wait", "cain", "me"]);
  expect([a, c, n].map((k) => within(screen.getByTestId(`big-${k}`)).getByTestId("turn").textContent)).toEqual(["Waiting on someone else", "Cain has it", "Your move"]);
  // Whose each is stands beside its own words: the step's by its place, his by the next step.
  expect(text(`big-${n}`)).toBe("The shedStep 2 of 3. Waiting on someone elseNext: Ask for two samplesYour move");
  // The last one is his, and its step isn't: the bar has the step, the label him, and both are heard.
  expect(getComputedStyle(within(screen.getByTestId(`big-${n}`)).getByTestId("part-now")).borderTopStyle).toBe("dotted");
  expect(screen.getByTestId(`big-${n}`).getAttribute("aria-label")).toBe("The shed. Step 2 of 3, waiting on someone else. Your move. Next: Ask for two samples");
});
test.each([["light", day], ["dark", night]] as const)("%s: filled is done, yellow is his alone, dotted is someone else's, an outline is to come", (name, look) => {
  mockDark = name === "dark";
  const now = (who: Thing["who"]) => {
    big(thing({ who }));
    expect(getComputedStyle(screen.getByTestId("turn")).backgroundColor).toBe(who === "me" ? rgb(look.sun) : "rgba(0, 0, 0, 0)");
    const style = (id: string) => getComputedStyle(screen.getByTestId(id));
    const seen = { done: style("part-done").backgroundColor, now: [style("part-now").backgroundColor, style("part-now").borderTopStyle], later: style("part-later").borderTopColor };
    cleanup();
    expect([seen.done, seen.later]).toEqual([rgb(day.area.home), rgb(look.edge)]);
    return seen.now;
  };
  expect(now("me")).toEqual([rgb(look.sun), "solid"]);
  expect(now("cain")).toEqual(["rgba(0, 0, 0, 0)", "solid"]);
  expect(now("wait")).toEqual(["rgba(0, 0, 0, 0)", "dotted"]);
});
test.each([["light", day], ["dark", night]] as const)("%s: every mark stands out from what it lies on, and a step of the house's that is done from the yellow", (name, look) => {
  mockDark = name === "dark";
  const low: unknown[] = [], least: Record<string, number> = {};
  const see = (what: string, a: string, b: string) => {
    const r = ratio(a, b);
    least[what] = Math.min(least[what] ?? 99, r);
    if (r < 3) low.push([what, a, b, r]);
  };
  for (const a of AREAS)
    for (const who of ["me", "cain", "wait"] as const) {
      const t = thing({ a, who }), bg = rgb(look.bg);
      render(<><Steps t={t} today={TODAY} /><BigOnes things={[t]} today={TODAY} onThing={() => {}} /></>);
      const marks = [...screen.getAllByRole("img").filter((el) => el.getAttribute("aria-label")?.startsWith("Step")), ...["part-done", "part-now", "part-later", "turn"].flatMap((id) => screen.queryAllByTestId(id))];
      expect(marks).toHaveLength(a === "health" ? 4 : 8);
      marks.forEach((el, i) => see(`${el.getAttribute("data-testid") ?? `ring ${i + 1}`} ${who}`, getComputedStyle(el).borderTopColor, bg));
      for (const el of document.querySelectorAll('[data-testid="join"]')) see("join", getComputedStyle(el).backgroundColor, bg);
      const [done, now] = marks.map((el) => getComputedStyle(el).backgroundColor);
      see("tick", bg, done);
      if (who === "me") see("!", getComputedStyle(screen.getByText("!")).color, now);
      if (who === "me" && a === "home") see("done by now", done, now);
      cleanup();
    }
  expect(low).toEqual([]);
  expect(Object.keys(least)).toEqual(expect.arrayContaining(["join", "tick", "!", "done by now"]));
  if (process.env.RATIOS) process.stdout.write(`${name} ${JSON.stringify(least)}\n`);
});
test("over or put off, no step of it asks for him, in colour or in words", () => {
  for (const over of [{ end: "done" }, { end: "gone" }, { when: "parked" }, { back: "2027-04-01" }] as Partial<Thing>[]) {
    render(<Steps t={thing(over)} today={TODAY} />);
    const ring = within(screen.getByTestId("step-2")).getByRole("img");
    expect([getComputedStyle(ring).backgroundColor, getComputedStyle(ring).borderTopColor, ring.textContent]).toEqual(["rgba(0, 0, 0, 0)", rgb(day.edge), ""]);
    cleanup();
  }
  for (const end of ["done", "gone"] as const) expect(said({ end })).toEqual(["Step 1 of 3, done", "Step 2 of 3, not done", "Step 3 of 3, not done"]); // how the whole of it ended is said once, over them
  expect(said({ when: "parked" })).toEqual(["Step 1 of 3, done", "Step 2 of 3, set aside", "Step 3 of 3, later"]);
  expect(said({ back: TODAY })[1]).toBe("Step 2 of 3, needs you"); // its day came
});
test("what Cain has says so from his tap on: waiting on him, until he has written what is next", () => {
  big(thing({ who: "cain", next: afterStep("Measure") }), { ...thing({ k: "t" }), told: true } as Thing, thing({ k: "c", who: "cain", next: "Order the wood" }));
  expect(["a", "t", "c"].map((k) => text(`big-${k}`))).toEqual(["The shedWaiting on Cain", "The shedWaiting on Cain", "The shedCain has it"].map((w) => `${w}Step 2 of 3Next: Choose the wood`));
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
  expect(move()).toBe("Your move");
  expect(within(screen.getByTestId("step-3")).getByRole("img").getAttribute("aria-label")).toBe("Step 3 of 5, needs you");
  // Done: that step is filled with today's day, the next one is on, and it is Cain's until he says what it takes.
  const acts = screen.getByTestId("thing-acts");
  act(() => void fireEvent.click(screen.getByTestId("act-step")));
  // On its way: how it stands is under the step, in place of the buttons, and no step moves before home has it.
  await waitFor(() => expect(text("tap-line")).toMatch(/^Sending/), { timeout: 5000 });
  expect([screen.queryByTestId("act-step"), move(), within(screen.getByTestId("step-3")).getByRole("img").getAttribute("aria-label"), kids[3].contains(screen.getByTestId("tap-line"))]).toEqual([null, "Your move", "Step 3 of 5, needs you", true]);
  await waitFor(() => expect(within(screen.getByTestId("step-4")).getByRole("img").getAttribute("aria-label")).toBe("Step 4 of 5, waiting on Cain"), { timeout: 5000 });
  expect(move()).toBe("Waiting on Cain");
  expect(text("thing-sheet").split("Choose the seats")).toHaveLength(2); // the step says it, so what the tap left as next doesn't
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
// The sheet of the sample's thing with these words on it, as home sends it.
const opened = async (over: Partial<Thing>, see: () => void | Promise<void>, as = (sheet: React.ReactNode) => sheet) => {
  Object.assign(globalThis, { surfaceLife: { ...cleanLife({ ...life, made: `${TODAY}T12:00:00Z`, things: life.things.map((t) => (t.t === "Recital tickets" ? { ...t, ...over } : t)) }).list, made: life.made } });
  try {
    render(wrap(as(<ThingSheet k={of("Recital tickets").k} />)));
    await waitFor(() => expect(live.on).toBe(true), { timeout: 5000 });
    await act(() => unlock(async () => true));
    await see();
  } finally {
    delete (globalThis as { surfaceLife?: unknown }).surfaceLife;
  }
};
test("a thing whose steps stayed home says how to go on, with its next step to read and none of the four buttons home takes only with its track", () =>
  opened({ mine: undefined, next: "Ask for two samples", steps: undefined, slim: true }, () => {
    expect([screen.getByTestId("slim").textContent, screen.queryAllByText("Ask for two samples").length, ...["act-step", "act-take", "act-done", "act-gone"].map((id) => screen.queryByTestId(id)), screen.queryByTestId("act-later") !== null]).toEqual(["Its steps can't be shown here. Tell Cain what you did, or what you want done.", 1, null, null, null, null, true]);
  }), 20_000);
test.each(["all", "name", undefined] as const)("with the lock shut and only %s of it to show, one whose steps stayed home offers none of the four, and keeps its mark or nothing", (shows) =>
  opened({ next: "Ask for two samples", steps: undefined, slim: true, shows }, async () => {
    act(shut);
    const t = hidden({ ...of("Recital tickets"), steps: undefined, slim: true, shows });
    expect([t.slim, t.cut]).toEqual(shows === "all" ? [true, undefined] : [undefined, "shut"]);
    expect([screen.queryByTestId("slim") !== null, ...["act-step", "act-take", "act-done", "act-gone"].map((id) => screen.queryByTestId(id))]).toEqual([shows === "all", null, null, null, null]);
  }), 20_000);
const times = (w: string) => text("thing-sheet").split(w).length - 1;
test("a next step in other words than the step stands in sight over his button, and his tap on it finishes no step", () =>
  opened({ mine: "Ring the box office", next: "Pick the day" }, async () => {
    expect(["Ring the box office", "Pick the day", "Choose the seats"].map(times)).toEqual([1, 1, 1]);
    expect(text("thing-acts")).toMatch(/Next stepPick the dayI did this/);
    expect(move()).toBe("Your move");
    act(() => void fireEvent.click(screen.getByTestId("act-step")));
    await waitFor(() => expect(move()).toBe("Waiting on Cain"), { timeout: 5000 });
    const marks = ["step-3", "step-4"].map((id) => within(screen.getByTestId(id)).getByRole("img").getAttribute("aria-label"));
    expect(marks).toEqual(["Step 3 of 5, waiting on Cain", "Step 4 of 5, later"]);
    expect(times("Pick the day")).toBe(1); // what he did is still said, as no step says it
  }), 20_000);
const apart = () => ["Later", "All finished", "Let go"].map((n) => within(screen.getByTestId("apart")).queryByRole("button", { name: new RegExp(`^${n}:`) }) !== null);
test.each<[string, Partial<Thing>]>([
  ["with Cain", { who: "cain", mine: undefined, steps: STEPS.map((s) => (s.s === "now" ? { ...s, who: "cain" } : s)) }],
  ["waiting on someone", { who: "wait", whom: "The mill", mine: undefined, steps: STEPS.map((s) => (s.s === "now" ? { ...s, who: "wait" } : s)) }],
  ["put away", { when: "parked", back: undefined, by: undefined, choice: undefined, steps: STEPS }],
  ["on its last step", { who: "cain", mine: undefined, steps: [...ALL_DONE.slice(0, 2), { t: "Build it", s: "now", who: "cain" }] }],
  ["every step done", { mine: undefined, next: undefined, steps: ALL_DONE }],
])("no Done under a step: %s, what ends the whole thing stands under those words", (_, over) =>
  opened(over, () => {
    expect(screen.queryByRole("button", { name: /^Done/ })).toBeNull();
    expect(text("apart")).toBe("The whole thingAll finishedLet go");
    expect([screen.getByTestId("steps").contains(screen.getByTestId("apart")), !!(screen.getByTestId("steps").compareDocumentPosition(screen.getByTestId("apart")) & Node.DOCUMENT_POSITION_FOLLOWING)]).toEqual([false, true]);
    expect([apart(), screen.getByTestId("steps").contains(screen.getByTestId("act-later"))]).toEqual([[false, true, true], true]);
  }), 20_000);
test("his step with nothing written next: I did this stands under the step's own words, and ticks it", () =>
  opened({ mine: undefined, next: undefined }, async () => {
    expect([move(), times("Choose the seats"), apart()]).toEqual(["Your move", 1, [false, true, true]]);
    expect(screen.getByTestId("step-3").parentElement!.contains(screen.getByTestId("act-step"))).toBe(true);
    act(() => void fireEvent.click(screen.getByRole("button", { name: "I did this: Choose the seats" })));
    await waitFor(() => expect(within(screen.getByTestId("step-3")).getByRole("img").getAttribute("aria-label")).toBe("Step 3 of 5, done"), { timeout: 5000 });
    expect(move()).toBe("Waiting on Cain");
  }), 20_000);
test("after I did this the two that end it stay apart, and All finished then says so", () =>
  opened({ next: "Choose the seats" }, async () => {
    act(() => void fireEvent.click(screen.getByTestId("act-step")));
    await waitFor(() => expect(text("tap-line")).toMatch(/^Sending/), { timeout: 5000 });
    expect(screen.queryByTestId("act-done")).toBeNull();
    await waitFor(() => expect(move()).toBe("Waiting on Cain"), { timeout: 5000 });
    await waitFor(() => expect(apart()).toEqual([false, true, true]), { timeout: 5000 });
    act(() => void fireEvent.click(screen.getByTestId("act-done")));
    await waitFor(() => expect(text("tap-line")).toBe("All finished."), { timeout: 5000 });
    expect([screen.queryByTestId("apart"), screen.queryByTestId("act-back") !== null]).toEqual([null, true]);
  }), 20_000);
test("how each step stands is in sight: where it is in them, whose the one that is on is, and Done or Later on the rest, each once", () =>
  opened({ mine: undefined, next: undefined, steps: STEPS }, () => {
    expect([text("steps-place"), text("step-2"), text("step-3")]).toEqual(["Step 2 of 3", "!Choose the woodYour move", "Build itLater"]);
    expect(text("step-1")).toMatch(/^MeasureDone .*March 1\. Twice$/);
    expect([times("Your move"), times("Step 2 of 3"), screen.queryByTestId("thing-move")]).toEqual([1, 1, null]);
  }), 20_000);
test("his next step is another than the one that is on, which waits on someone else: that step says so, and the yellow is on his", () =>
  opened({ mine: undefined, next: "Ask for two samples", steps: STEPS.map((s) => (s.s === "now" ? { ...s, who: "wait" } : s)) }, () => {
    expect([text("step-2"), text("step")]).toEqual(["Choose the woodWaiting on someone else", "Your moveAsk for two samples"]);
    const ring = within(screen.getByTestId("step-2")).getByRole("img"), look = (el: Element) => getComputedStyle(el);
    expect([ring.getAttribute("aria-label"), ring.textContent, look(ring).borderTopStyle, look(ring).backgroundColor]).toEqual(["Step 2 of 3, waiting on someone else", "", "dotted", "rgba(0, 0, 0, 0)"]);
    expect([look(within(screen.getByTestId("step")).getByTestId("turn")).backgroundColor, screen.getByTestId("act-step").getAttribute("aria-label"), times("Your move")]).toEqual([rgb(day.sun), "I did this: Ask for two samples", 1]);
  }), 20_000);
test.each([
  ["a question is open in it", { choice: { q: "Which wood?", opts: [{ t: "Oak" }, { t: "Ash" }] } }, undefined],
  ["taps are off", {}, (sheet: React.ReactNode) => <ActsContext.Provider value={ACTS_OFF}>{sheet}</ActsContext.Provider>],
] as [string, Partial<Thing>, ((sheet: React.ReactNode) => React.ReactNode) | undefined][])("his move while someone else has the step that is on is said over the steps where no button says it: %s", (_, over, as) =>
  opened({ mine: undefined, next: "Ask for two samples", steps: STEPS.map((s) => (s.s === "now" ? { ...s, who: "wait" } : s)), ...over }, () => {
    expect([screen.queryByTestId("act-step"), screen.queryByTestId("thing-move")?.textContent, times("Your move"), times("Waiting on someone else"), text("step-2")]).toEqual([null, "Your move", 1, 1, "Choose the woodWaiting on someone else"]);
  }, as), 20_000);
test.each([["his own", "Ask for two samples", 1], ["the same step again", "choose the wood.", 0], ["none", undefined, 0]] as const)("among the big ones his move stands by his own next step alone, and by the name of the thing else: %s", (_, next, apart) => {
  big(thing({ next, steps: STEPS.map((s) => (s.s === "now" ? { ...s, who: "wait" } : s)) }));
  const row = screen.getByTestId("big-a"), line = screen.getByText(/^Next: /), by = line.parentElement!;
  expect([screen.getAllByTestId("turn").map((e) => e.textContent), by.querySelectorAll('[data-testid="turn"]').length, line.textContent]).toEqual([[apart ? "Your move" : "Waiting on someone else"], apart, `Next: ${apart ? next : "Choose the wood"}`]);
  // One step never has two owners: whose it is goes by the step that is on, and his is said only of another next step.
  expect(["Waiting on someone else", "Your move"].map((w) => row.textContent!.includes(w))).toEqual([true, !!apart]);
});
test("on Today, which says no amount, a thing keeps its owner, and his move its mark, whatever words an amount took with it", () => {
  const pays = ["Pay $40 down", "Pay $60 more", "Sort the $900 wood"], wrong: unknown[] = [];
  for (const who of ["me", "cain", "wait"] as const) for (const has of [undefined, "me", "cain", "wait"] as const) for (const next of [undefined, "Ask for two samples", ...pays]) for (const mine of [undefined, "Measure it", ...pays]) {
    const t: One = thing({ who, next, mine, steps: [{ t: pays[2], s: "now", ...(has && { who: has }) }, { t: "Build it", s: "later" }] }), bare = sumless(t);
    if (turnOf(bare, TODAY) !== turnOf(t, TODAY) || stepTurn(bare, TODAY) !== stepTurn(t, TODAY)) wrong.push([who, has, next, mine]);
  }
  expect([wrong.length, wrong[0]]).toEqual([0, undefined]);
  for (const step of ["Choose the wood", pays[2]]) {
    big(sumless(thing({ next: pays[0], steps: STEPS.map((s) => (s.s === "now" ? { ...s, t: step, who: "wait" } : s)) })));
    const turn = screen.getByTestId("turn");
    expect([turn.textContent, turn.parentElement!.textContent, text("place")]).toEqual(["Your move", `${SHORT}Your move`, "Step 2 of 3. Waiting on someone else"]);
    cleanup();
  }
});
test("Today has the same button for a thing as its own page, whatever words an amount took with it, and no amount in it", () => {
  const pays = ["Pay $40 down", "Sort the $900 wood"], made = ["Cain works out what comes next.", afterStep(pays[0])], wrong: unknown[] = [];
  const all = (t: One) => JSON.stringify([rowOffer(t, TODAY), offered(t, TODAY)]);
  for (const who of ["me", "cain", "wait"] as const) for (const has of [undefined, "me", "cain", "wait"] as const) for (const next of [undefined, "Ask for two samples", ...pays, ...made]) for (const mine of [undefined, ...pays]) for (const on of [pays[1], null]) {
    const t: One = thing({ who, next, mine, steps: on === null ? undefined : [{ t: on, s: "now", ...(has && { who: has }) }, { t: "Build it", s: "later" }, { t: "Paint it", s: "later" }] }), bare = sumless(t);
    if (all(bare) !== all(t) || JSON.stringify(bare).includes("$")) wrong.push([who, has, next, mine, on, all(t), all(bare)]);
  }
  expect([wrong.length, wrong[0]]).toEqual([0, undefined]);
  // Both with an amount, the one that is on waiting on someone else: his own next step keeps its button.
  const t = sumless(thing({ next: pays[0], steps: STEPS.map((s) => (s.s === "now" ? { ...s, t: pays[1], who: "wait" } : s)) }));
  expect([t.next, rowOffer(t, TODAY)]).toEqual([SHORT, "step"]);
});
test("a track that can't be read keeps what ends the whole thing off its page, for he never saw it", () => {
  const list = (steps: Step[]) => cleanLife({ v: 1, made: `${TODAY}T12:00:00Z`, tz: "UTC", things: [thing({ k: "a".repeat(22), next: "Call", steps })], more: 0, duties: [] }).list.things[0]!;
  const all = (t: One) => { const { first, apart } = offered(t, TODAY); return [...first, ...apart]; };
  expect([all(list(STEPS)), all(list(STEPS.slice(1)))]).toEqual([["step", "later", "done", "gone"], ["later"]]);
});
test("a track that isn't here says so where it would stand, on its sheet and among the big ones, and its thing is still one of steps", () =>
  opened({ mine: undefined, next: undefined, steps: undefined, slim: true }, () => {
    expect([text("slim"), times("can't be shown"), screen.queryByTestId("steps"), screen.queryByTestId("apart"), screen.queryByTestId("act-done"), screen.queryByTestId("act-later") !== null]).toEqual(["Its steps can't be shown here. Tell Cain what you did, or what you want done.", 1, null, null, null, true]);
    const t = thing({ steps: undefined, slim: true, next: undefined }), sick = thing({ a: "health", steps: undefined, slim: true, shows: "all" });
    // Home takes these four only from all of it (ACT_WHOLE), so they aren't offered here. The others are.
    const all = (o: Partial<Thing>) => { const { first, apart } = offered({ ...t, ...o }, TODAY); return [...first, ...apart]; };
    expect([all({}), all({ next: "Call" }), all({ when: "parked" }), all({ slim: undefined })]).toEqual([["later"], ["later"], ["later", "back"], ["done", "later", "gone"]]);
    expect([rowOffer(t, TODAY), rowOffer({ ...t, next: "Call" }, TODAY), hidden({ ...t, shows: undefined }).slim, hidden(sick).slim]).toEqual([null, null, undefined, undefined]);
    expect([all(hidden(sick)), all(hidden({ ...sick, slim: undefined }))]).toEqual([[], []]);
    cleanup();
    render(<BigOnes things={[t]} today={TODAY} onThing={() => {}} />);
    expect([text("place"), screen.queryByTestId("bar"), screen.getByTestId(`big-${t.k}`).getAttribute("aria-label")]).toEqual(["Its steps can't be shown here", null, expect.stringMatching(/Its steps can't be shown here, needs you/)]);
  }), 20_000);
test("with no step on, a thing that is over says how it ended, not that it isn't done", () => {
  const say = (o: Partial<Thing>) => stepSay(thing({ steps: ALL_DONE, ended: TODAY, ...o }), TODAY);
  expect([say({ end: "done" }), say({ end: "gone" })]).toEqual([expect.stringMatching(/^Every step is done, done /), expect.stringMatching(/^Every step is done, let go/)]);
  expect(stepSay(thing({ end: "done", ended: TODAY }), TODAY)).toMatch(/, not done$/);
  // Only one that had steps and came without them says they can't be shown.
  expect([say({ end: "done", steps: undefined }), say({ end: "gone", steps: undefined, slim: true })]).toEqual([expect.stringMatching(/^Done /), expect.stringMatching(/^Its steps can't be shown here, let go /)]);
});
test("a health thing's steps are in no word of what a page gets while the lock is shut: not as the next step or his part either", () => {
  for (const next of ["Choose the wood", afterStep("Choose the wood"), "Build it"]) expect(JSON.stringify(hidden(thing({ a: "health", shows: "all", next, mine: "Choose the wood" })))).not.toMatch(/Measure|Choose the wood|Build it/);
});
test("over: how it ended is said once, and no step under it reads as done that wasn't", () =>
  opened({ mine: undefined, next: undefined, end: "done", ended: TODAY, steps: STEPS }, () => {
    expect([text("thing-move"), text("step-2"), text("step-3"), screen.queryByTestId("turn")]).toEqual([expect.stringMatching(/^Done /), "Choose the woodNot done", "Build itNot done", null]);
    expect(within(screen.getByTestId("step-3")).getByRole("img").getAttribute("aria-label")).toBe("Step 3 of 3, not done");
  }), 20_000);
test("the same words but for case and stops are said once", () =>
  opened({ mine: "Choose the seats!", next: "choose the seats." }, () => {
    expect(text("thing-sheet").match(/choose the seats/gi)).toHaveLength(1);
    expect(screen.queryByTestId("step")).toBeNull();
  }), 20_000);
test("his part and the next step in the same words are said once", () =>
  opened({ mine: "Pick the day.", next: "Pick the day" }, () => expect(times("Pick the day")).toBe(1)), 20_000);
test("every step done and still his: the sheet says so too", () =>
  opened({ mine: undefined, next: undefined, steps: ALL_DONE }, () => expect(move()).toBe("Your move")), 20_000);
test("one that waits says who on, and when it last moved, once and in sight", () => {
  const t = of("Farrier's new day");
  render(wrap(<ThingSheet k={t.k} />));
  expect(move()).toBe("Waiting on Sam the farrier");
  expect(text("thing-sheet").match(/Last moved/g)).toHaveLength(1);
  expect(within(screen.getByTestId("step-2")).getByRole("img").getAttribute("aria-label")).toBe("Step 2 of 3, waiting on Sam the farrier");
});
