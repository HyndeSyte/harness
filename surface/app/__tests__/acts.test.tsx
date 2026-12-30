import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Thing } from "../../shared/life";
import { ACT_SENDING, ACT_TRYING } from "../../shared/act";
import type { Kept } from "../src/act-keep";
import { dayNo, isFresh, offered, rowOffer, soon, tapLine } from "../src/act-say";

// His taps as he sees them. The screens run on the sample list with the sample App (src/dev/acts.tsx), which opens the
// same sealed message a real one gets, so a tap here goes the whole way. Against Cain's own code: cain/tests/site-page-acts.
const mockPush = jest.fn();
let mockPath = "/load", mockK = "";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ k: mockK, id: mockK }), usePathname: () => mockPath, Redirect: () => null }));
jest.mock("../src/config", () => ({ config: { ...jest.requireActual("../src/config").config, fixture: true } }));

const mockBoard = { board: null, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ ...mockBoard, now: new Date() }) }));

import { ACTS_OFF, ActsContext, type Acts, useActs } from "../src/acts";
import { TapBar } from "../src/components/Acts";
import { ThingSheet } from "../src/components/Thing";
import { SampleActs } from "../src/dev/acts";
import { makeLife } from "../src/dev/fixture";
import { shut } from "../src/lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const TODAY = "2027-03-10"; // a Wednesday
const thing = (over: Partial<Thing> = {}): Thing => ({ k: "a", t: "Fix the gate", a: "farm", who: "me", when: "none", ...over });
const kept = (over: Partial<Kept> = {}): Kept => ({ id: "1", thing: thing(), on: { act: "done" }, at: 1000, state: "waiting", sends: [], ...over }) as Kept;

describe("what is offered, and how it is said", () => {
  test("only what the shared rules would take, the likeliest first", () => {
    expect(offered(thing(), TODAY)).toEqual(["done", "later", "gone"]);
    expect(offered(thing({ can: "Book it" }), TODAY)).toEqual(["done", "later", "take", "gone"]);
    expect(offered(thing({ when: "parked" }), TODAY).slice(0, 2)).toEqual(["back", "gone"]);
    expect(offered(thing({ end: "done", ended: TODAY }), TODAY)).toEqual(["back"]);
    // On its last day there is no later day to put it to.
    expect(offered(thing({ by: TODAY }), TODAY)).not.toContain("later");
  });
  test("a row has Done on his, Bring back on what he put away, and nothing on Cain's, another's or a question", () => {
    const choice = { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] };
    expect([thing(), thing({ when: "parked" }), thing({ who: "cain" }), thing({ who: "wait" }), thing({ choice })].map((t) => rowOffer(t, TODAY))).toEqual(["done", "back", null, null, null]);
  });
  test("real days first, none past its own last day, and a reason for a day that can't be", () => {
    expect(soon(thing(), TODAY)).toEqual([{ name: "Tomorrow", day: "2027-03-11" }, { name: "Saturday", day: "2027-03-13" }, { name: "Next Monday", day: "2027-03-15" }, { name: "In a month", day: "2027-04-10" }]);
    expect(soon(thing(), "2027-01-31").at(-1)!.day).toBe("2027-02-28");
    expect(soon(thing(), "2027-03-12").map((d) => d.name)).toEqual(["Tomorrow", "Next Monday", "In a month"]);
    const near = thing({ by: "2027-03-14" });
    expect(soon(near, TODAY).map((d) => d.name)).toEqual(["Tomorrow", "Saturday"]);
    expect([dayNo(near, "2027-03-20", TODAY), dayNo(near, "2027-03-01", TODAY), dayNo(near, TODAY, TODAY)].every((s) => !!s)).toBe(true);
    expect(dayNo(near, "2027-03-12", TODAY)).toBeNull();
  });
  test("never done before home says so; two minutes with no word is said; offline and refused are said", () => {
    const line = (o: Partial<Kept>, now = 2000) => tapLine(kept(o), [], now, TODAY);
    expect([line({}), line({}, 1000 + 120_000), line({ failed: "offline" })]).toEqual([ACT_SENDING, ACT_TRYING, "You're offline. It is kept here and goes when you're back."]);
    expect(line({ state: "refused", why: "It changed since" })).toBe("It changed since.");
    expect(line({ state: "applied" })).toBe("Done.");
    expect([isFresh(kept({}), 1e9), isFresh(kept({ state: "applied" }), 1000 + 121_000), isFresh(kept({ state: "refused" }), 1000 + 121_000)]).toEqual([true, false, true]);
  });
  test("no amount in the line of a picked option", () => {
    const pick = (t: string) => tapLine(kept({ state: "applied", on: { act: "pick", pick: "0" }, thing: thing({ choice: { q: "Which?", opts: [{ t }, { t: "Two" }] } }) }), [], 2000, TODAY);
    expect([pick("The big one for $400"), pick("$400")]).toEqual(["You picked: The big one.", "You picked one. Cain has it."]);
  });
});

const life = makeLife(new Date());
const of = (t: string) => life.things.find((x) => x.t === t)!;
let live: Acts = ACTS_OFF;
function Spy() {
  const acts = useActs();
  useEffect(() => void (live = acts));
  return null;
}
const wrap = (page: React.ReactNode, acts?: Acts) => (
  <SafeAreaProvider>
    <ToastProvider>
      {acts ? (
        <ActsContext.Provider value={acts}><SheetProvider>{page}<TapBar /></SheetProvider></ActsContext.Provider>
      ) : (
        <SampleActs><SheetProvider>{page}<TapBar /><Spy /></SheetProvider></SampleActs>
      )}
    </ToastProvider>
  </SafeAreaProvider>
);
const click = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const said = (id: string, text: string | RegExp) => waitFor(() => expect(screen.getByTestId(id).textContent).toMatch(text), { timeout: 5000 });
const ready = () => waitFor(() => expect(live.on).toBe(true), { timeout: 5000 });
beforeEach(() => ((mockPath = "/load"), (live = ACTS_OFF), mockPush.mockClear()));
afterEach(() => (cleanup(), act(shut)));

describe("on the pages", () => {
  test("a thing: sending in its own place, then the App's word, then undone; two quick taps are one", async () => {
    const t = of("Fence by the gate");
    render(wrap(<ThingSheet k={t.k} />));
    await ready();
    const button = screen.getByTestId("act-done");
    act(() => (fireEvent.click(button), void fireEvent.click(button)));
    await said("tap-line", ACT_SENDING);
    expect(screen.queryByTestId("act-done")).toBeNull();
    expect(screen.getByTestId("thing-acts").textContent).not.toContain("Done");
    await said("tap-line", /^Done\.$/);
    expect(live.all).toHaveLength(1);
    expect(screen.getByTestId("act-back").textContent).toBe("Bring back");
    click("tap-undo");
    await said("tap-line", /^Undone/);
    await waitFor(() => expect(screen.getByTestId("act-done")).toBeTruthy());
  }, 20_000);
  test("later: a real day in two taps, and a typed day that can't be says why and sends nothing", async () => {
    const t = of("Fence by the gate");
    render(wrap(<ThingSheet k={t.k} />));
    await ready();
    click("act-later");
    click("day-put");
    expect(screen.getByTestId("day-no").textContent).toBe("Pick a day first.");
    act(() => void fireEvent.change(screen.getByTestId("day-field"), { target: { value: "2020-01-01" } }));
    click("day-put");
    expect(screen.getByTestId("day-no").textContent).toBeTruthy();
    const before = live.all.length;
    act(() => void fireEvent.click(within(screen.getByTestId("days")).getByText("Tomorrow")));
    await said("tap-line", /^Put off\. It comes back tomorrow\.$/i);
    expect(live.all).toHaveLength(before + 1);
    click("tap-undo");
    await said("tap-line", /^Undone/);
  }, 20_000);
  const farm = of("Fence by the gate");
  const acts = (...all: Kept[]): Acts => ({ ...ACTS_OFF, on: true, all, now: Date.now(), today: new Date().toISOString().slice(0, 10), held: () => false });
  test("a tap the device couldn't keep says it wasn't sent, with its buttons still there", () => {
    render(wrap(<ThingSheet k={farm.k} />, { ...acts(), full: farm.k }));
    expect(screen.getByTestId("tap-line").textContent).toBe("This device couldn't save a copy, so nothing was sent.");
    expect(screen.getByTestId("act-done")).toBeTruthy();
  });
});
