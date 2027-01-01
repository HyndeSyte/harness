import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Thing } from "../../shared/life";
import { ACT_SENDING, ACT_TRYING, ACT_WHY } from "../../shared/act";
import type { Kept } from "../src/act-keep";
import { dayNo, isFresh, named, offered, picked, rowOffer, soon, tapLine } from "../src/act-say";

// His taps as he sees them. The screens run on the sample list with the sample App (src/dev/acts.tsx), which opens the
// same sealed message a real one gets, so a tap here goes the whole way. Against Cain's own code: cain/tests/site-page-acts.
const mockPush = jest.fn();
let mockPath = "/load", mockK = "";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ k: mockK, id: mockK }), usePathname: () => mockPath, Redirect: () => null }));
jest.mock("../src/config", () => ({ config: { ...jest.requireActual("../src/config").config, fixture: true } }));

const mockBoard = { board: null, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ ...mockBoard, now: new Date() }) }));

import { ACTS_OFF, ActsContext, type Acts, useActs } from "../src/acts";
import { ActRow, TapBar, ThingActs, WORDS } from "../src/components/Acts";
import { FontScale } from "../src/components/Text";
import { SampleActs } from "../src/dev/acts";
import { makeLife } from "../src/dev/fixture";
import { needLine, type One } from "../src/life";
import { shut, unlock } from "../src/lock";
import { hidden, isBlind } from "../src/sums";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const TODAY = "2027-03-10"; // a Wednesday
const thing = (over: Partial<Thing> = {}): Thing => ({ k: "a", t: "Fix the gate", a: "farm", who: "me", when: "none", ...over });
const kept = (over: Partial<Kept> = {}): Kept => ({ id: "1", thing: thing(), on: { act: "done" }, at: 1000, state: "waiting", sends: [], ...over }) as Kept;

describe("what is offered, and how it is said", () => {
  test("only what the shared rules would take, the likeliest first", () => {
    const all = (over: Partial<Thing>) => offered(thing(over), TODAY);
    expect(all({})).toEqual({ first: ["done", "later", "gone"], apart: [] });
    expect(all({ can: "Book it" })).toEqual({ first: ["done", "later", "take", "gone"], apart: [] });
    expect(all({ when: "parked" }).first.slice(0, 2)).toEqual(["back", "gone"]);
    expect(all({ end: "done", ended: TODAY, next: "Call" })).toEqual({ first: ["back"], apart: [] });
    // On its last day there is no later day to put it to.
    expect(all({ by: TODAY }).first).not.toContain("later");
  });
  test("with a next step, that he did it comes first, and what ends the whole thing stands apart", () => {
    const all = (over: Partial<Thing>) => offered(thing({ next: "Call a builder", ...over }), TODAY);
    expect(all({ can: "Book it" })).toEqual({ first: ["step", "later", "take"], apart: ["done", "gone"] });
    expect(all({ when: "parked" })).toEqual({ first: ["back", "step", "later"], apart: ["done", "gone"] });
    // Cain's, another's or a question's next step isn't his to have done.
    const none = [{ who: "cain" }, { who: "wait" }, { choice: { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] } }] as Partial<Thing>[];
    expect(none.map((o) => all(o)).every((o) => !o.first.includes("step") && !o.apart.length)).toBe(true);
    expect(tapLine(kept({ state: "applied", on: { act: "step" } }), [], 2000, TODAY)).toBe("You did that. Cain works out what comes next.");
  });
  test("a row has Did it on his next step, Done where there is none, Bring back on what he put away, and nothing on Cain's, another's or a question", () => {
    const choice = { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] };
    const next = "Call a builder";
    expect([thing(), thing({ next }), thing({ when: "parked", next }), thing({ who: "cain", next }), thing({ who: "wait", next }), thing({ choice, next })].map((t) => rowOffer(t, TODAY))).toEqual(["done", "step", "back", null, null, null]);
  });
  test("a row that says Did it says the step it means, whatever else is known of it", () => {
    const t = thing({ mine: "Pick the day", next: "Call a builder", by: "2027-03-12" });
    expect(needLine(t, TODAY)).toMatch(/\. Pick the day$/);
    expect(needLine(t, TODAY, true)).toMatch(/\. Call a builder$/);
    const row = (last: boolean, step: boolean) => <span>{`${step}`}</span>;
    const seen = [t, thing({ mine: "Pick the day" }), { ...t, who: "cain" as const }, hidden(t)].map((x) => {
      const { container } = render(<ActRow t={x} today={TODAY} last>{row}</ActRow>, { wrapper: ({ children }) => <ActsContext.Provider value={{ ...ACTS_OFF, on: true, held: () => false }}>{children}</ActsContext.Provider> });
      const says = container.textContent;
      cleanup();
      return says;
    });
    expect(seen).toEqual(["trueDid it", "falseDone", "false", "false"]);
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
    expect([line({}), line({}, 1000 + 120_000), line({ failed: "offline" })]).toEqual([ACT_SENDING, ACT_TRYING, "You're offline. It goes once you're online with this site open."]);
    expect(line({ state: "refused", why: "It changed since" })).toBe("Not done. It changed since.");
    expect(line({ state: "applied" })).toBe("Done.");
    expect([isFresh(kept({}), 1e9), isFresh(kept({ state: "applied" }), 1000 + 121_000), isFresh(kept({ state: "refused" }), 1000 + 121_000)]).toEqual([true, false, true]);
  });
  test("a picked option is named only where the thing as it is now says it, whatever its mark was; on its own page, open, it is; the thing itself by its mark", () => {
    const choice = { q: "Which?", opts: [{ t: "The big barrel" }, { t: "Two" }] };
    const NAMED = "You picked: The big barrel. Cain has it.", NOT = "You picked one. Cain has it.";
    const pick = (now?: One, open?: boolean) => [undefined, "all" as const].map((shows) => tapLine(kept({ state: "applied", on: { act: "pick", pick: "0" }, thing: thing({ choice, shows }) }), [], 2000, TODAY, now, open));
    const next = "The big barrel";
    expect([thing({ next }), thing({ choice })].map((t) => pick(t))).toEqual([[NAMED, NAMED], [NAMED, NAMED]]);
    expect([undefined, thing({ shows: "all" }), thing({ next: "Order it", shows: "all" }), hidden(thing({ next }))].map((t) => pick(t))).toEqual([[NOT, NOT], [NOT, NOT], [NOT, NOT], [NOT, NOT]]);
    expect(pick(undefined, true)).toEqual([NAMED, NAMED]);
    expect([{}, { shows: "name" }, { shows: "all" }].map((o) => named(kept({ thing: thing(o as Partial<Thing>) })))).toEqual(["Something for the farm", "Fix the gate", "Fix the gate"]);
  });
  test("what he picked is said for as long as the thing is as the pick left it, and Cain's", () => {
    const choice = { q: "Which?", opts: [{ t: "The big barrel" }, { t: "Two" }] };
    const by = kept({ state: "applied", on: { act: "pick", pick: "0" }, thing: thing({ choice }), done: "p" });
    const now = thing({ who: "cain", next: "The big barrel" });
    expect(picked(now, [by], true)).toEqual({ by, name: "The big barrel", q: "Which?" });
    // The question is no longer among its words, so with the lock shut it isn't said, whatever its mark is by now.
    expect([now, { ...now, shows: "all" as const }].map((t) => picked(t, [by])!.q)).toEqual([undefined, undefined]);
    // A tap that was turned down since changes nothing. Any other change does, and so does an undo.
    expect(picked(now, [kept({ id: "2", state: "refused" }), by])?.by).toBe(by);
    const off = [{ ...now, next: "Order it" }, { ...now, who: "me" as const }, { ...now, choice }, { ...now, end: "done" as const }, { ...now, cut: "shut" as const }, { ...now, k: "b" }];
    expect(off.map((t) => picked(t, [by]))).toEqual(off.map(() => null));
    expect(picked(now, [kept({ id: "2", state: "applied", on: { act: "undo", undoes: "p" } }), by])).toBeNull();
    expect(picked(now, [{ ...by, state: "waiting" }])).toBeNull();
    expect(picked(now, [{ ...by, on: { act: "pick", pick: "none" } }])).toBeNull();
  });
  test("why home said no is worked out from the whole thing, never from a short one", () => {
    const no = kept({ state: "refused", why: "That can't be done now", on: { act: "take" } });
    expect(tapLine(no, [], 2000, TODAY, thing())).toBe("Not done. There is no part of this Cain can do.");
    expect(tapLine(no, [], 2000, TODAY, hidden(thing()))).toBe("Not done. That can't be done now.");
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
const ActsLine = ({ t }: { t: Thing }) => <ThingActs t={t} today={new Date().toISOString().slice(0, 10)} />;
const click = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const said = (id: string, text: string | RegExp) => waitFor(() => expect(screen.getByTestId(id).textContent).toMatch(text), { timeout: 5000 });
const ready = () => waitFor(() => expect(live.on).toBe(true), { timeout: 5000 });
beforeEach(() => ((mockPath = "/load"), (live = ACTS_OFF), mockPush.mockClear()));
afterEach(() => (cleanup(), act(shut)));

describe("on the pages", () => {
  const health = life.things.find((t) => t.a === "health")!, farm = of("Fence by the gate");
  const rec = (t: Thing, o: Partial<Kept> = {}): Kept => kept({ id: t.k, thing: t, at: Date.now(), state: "waiting", ...o });
  const acts = (...all: Kept[]): Acts => ({ ...ACTS_OFF, on: true, all, now: Date.now(), today: new Date().toISOString().slice(0, 10), held: () => false, short: (r) => isBlind(hidden(r.thing)), shut: (t) => t.a === "health" || isBlind(hidden(t)) });
  const open = () => act(() => unlock(async () => true));
  test("a pick's button is another one once its words are: a finger on it as a new list comes picks nothing", () => {
    const page = (...opts: string[]) => wrap(<ThingActs t={{ ...farm, end: undefined, choice: { q: "Which?", opts: opts.map((t) => ({ t })) } } as Thing} today={TODAY} choose />, acts());
    const { rerender } = render(page("Small", "Big")), at = () => screen.getByTestId("pick-1"), was = at();
    rerender(page("Small", "Big"));
    expect(at()).toBe(was);
    rerender(page("Big", "Small"));
    expect(at()).not.toBe(was);
  });
  // Everything on the screen or given to a reader: text, labels, and what is spoken as it changes.
  const given = () => [document.body.textContent!, ...[...document.body.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")!)].join("\n");
  test("one that a tap on this page took the mark off is said for two minutes with no name; one that was never whole, or is on health, isn't", async () => {
    const all = { ...farm, choice: { q: "Which wire?", opts: [{ t: "Zebrawood" }, { t: "Steel" }] }, shows: "all" as const };
    const at = Date.now(), r = rec(all, { state: "applied", heard: at, on: { act: "pick", pick: "0" } });
    const dark = (x: Kept, now = at): Acts => ({ ...acts(x), now, short: () => true, shut: () => true, went: (y) => y.thing.shows === "all" });
    const bar = () => screen.getByTestId("tap-bar-line").textContent;
    for (const path of ["/load", "/taps"]) {
      mockPath = path;
      render(wrap(null, dark(r)));
      expect([bar(), screen.queryByTestId("tap-bar-undo")]).toEqual(["You picked one. Cain has it. Open the lock to see it.", null]);
      cleanup();
    }
    for (const a of [dark(r, at + 3 * 60_000), dark({ ...r, state: "waiting", heard: undefined }, at + 3 * 60_000), dark({ ...r, thing: { ...all, shows: undefined } })]) (render(wrap(null, a)), expect(bar()).toBe(""), cleanup());
  });
  test("a step home would turn down says why in his words, from the thing as it is now", () => {
    const no = (over: Partial<Thing>) => {
      const now = { ...farm, ...over };
      render(wrap(<ActsLine t={now} />, acts(rec(now, { state: "refused", heard: Date.now(), why: "It changed since you saw it", on: { act: "step" } }))));
      const words = screen.getByTestId("tap-line").textContent;
      cleanup();
      return words;
    };
    expect(no({ choice: { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] } })).toBe(`Not done. ${ACT_WHY.choose}`);
    expect([no({ who: "wait", whom: "The maker" }), no({ next: undefined })]).toEqual(Array(2).fill(`Not done. ${ACT_WHY.step}`));
  });
  test("the line under a page names a thing by its mark, with Undo only on a whole one, and says nothing while shut of one that isn't whole", async () => {
    const tap = (over: Partial<Thing>): Kept => kept({ id: "x", at: Date.now(), state: "applied", heard: Date.now(), thing: thing({ k: "x".repeat(22), about: "Zebrawood", ...over }), sends: [{ m: "m", at: 1, t: "t" }] });
    for (const [shows, name] of [[undefined, "Something for the farm"], ["name", "Fix the gate"], ["all", "Fix the gate"]] as const) {
      render(wrap(null, acts(tap({ shows, ...(shows ? {} : { t: "Zebrawood" }) }))));
      for (const lock of ["shut", "open"]) {
        if (lock === "open") await open();
        if (lock === "shut" && shows !== "all") {
          expect([given(), screen.queryByTestId("tap-bar")]).toEqual(["", null]);
          continue;
        }
        expect([lock, screen.getByTestId("tap-bar-line").textContent, given().match(/zebra/i)]).toEqual([lock, `${name}: Done.`, null]);
        expect(screen.queryByTestId("tap-bar-undo")?.getAttribute("aria-label")).toBe(shows === "all" ? `Undo: ${name}` : undefined);
      }
      act(shut);
      cleanup();
    }
    render(wrap(null, acts(tap({ t: "Ring about the knee", a: "health" }))));
    expect([given(), screen.queryByTestId("tap-bar")]).toEqual(["", null]);
    await open();
    expect(screen.getByTestId("tap-bar-line").textContent).toBe("Something private: Done.");
    act(shut);
    expect(given()).toBe("");
  });
});
