import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ComponentProps, useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Thing } from "../../shared/life";
import { ACT_SAID, ACT_SENDING, ACT_TRYING, ACT_WHOLE, ACT_WHY, type ActOn, actSet } from "../../shared/act";
import type { Kept } from "../src/act-keep";
import { afterPick, dayNo, FAILED, isFresh, named, noLater, NOT_TAKEN, NOT_UNDONE, offered, picked, rowOffer, soon, tapLine, underLine } from "../src/act-say";

// His taps as he sees them. The screens run on the sample list with the sample App (src/dev/acts.tsx), which opens the
// same sealed message a real one gets, so a tap here goes the whole way. Against Cain's own code: cain/tests/site-page-acts.
const mockPush = jest.fn();
let mockPath = "/load", mockK = "";
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, replace: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ k: mockK, id: mockK }), usePathname: () => mockPath, Redirect: () => null }));
jest.mock("../src/config", () => ({ config: { ...jest.requireActual("../src/config").config, fixture: true } }));

const mockBoard = { board: null, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ ...mockBoard, now: new Date() }) }));

import { ACTS_OFF, ActsContext, type Acts, useActs } from "../src/acts";
import AsidePage from "../src/app/aside/[id]";
import Decide from "../src/app/decide/[k]";
import Load from "../src/app/load";
import Part from "../src/app/part/[id]";
import Taps from "../src/app/taps";
import { ActRow, TapBar, ThingActs, WORDS } from "../src/components/Acts";
import { FontScale } from "../src/components/Text";
import { ThingSheet } from "../src/components/Thing";
import { SampleActs } from "../src/dev/acts";
import { makeLife } from "../src/dev/fixture";
import { moveLine, needLine, type One } from "../src/life";
import { LIFE_OFF } from "../src/life-live";
import * as lifeNow from "../src/life-now";
import { lockNow, shut, unlock } from "../src/lock";
import { hidden, isBlind } from "../src/sums";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const TODAY = "2027-03-10"; // a Wednesday
// As the page draws them: each option with its button, and the days an option asks for.
const options: NonNullable<ComponentProps<typeof ThingActs>["choose"]> = (pick, days) => <>{[0, 1, 2].map((i) => <div key={i}>{pick(i)}</div>)}{days?.list}</>;
const thing = (over: Partial<Thing> = {}): Thing => ({ k: "a", t: "Fix the gate", a: "farm", who: "me", when: "none", ...over });
const kept = (over: Partial<Kept> = {}): Kept => ({ id: "1", thing: thing(), on: { act: "done" }, at: 1000, state: "waiting", sends: [], ...over }) as Kept;

describe("what is offered, and how it is said", () => {
  test("only what the shared rules would take, the likeliest first", () => {
    const all = (over: Partial<Thing>) => offered(thing(over), TODAY);
    expect(all({})).toEqual({ first: ["done", "later", "gone"], apart: [] });
    expect(all({ can: "Book it" })).toEqual({ first: ["done", "later", "take", "gone"], apart: [] });
    expect(all({ when: "parked" }).first.slice(0, 3)).toEqual(["later", "back", "gone"]);
    expect(all({ end: "done", ended: TODAY, next: "Call" })).toEqual({ first: ["back"], apart: [] });
    // On its last day there is no later day to put it to.
    expect(all({ by: TODAY }).first).not.toContain("later");
  });
  test("with a next step, that he did it comes first, and what ends the whole thing stands apart", () => {
    const all = (over: Partial<Thing>) => offered(thing({ next: "Call a builder", ...over }), TODAY);
    expect(all({ can: "Book it" })).toEqual({ first: ["step", "later", "take"], apart: ["done", "gone"] });
    expect(all({ when: "parked" })).toEqual({ first: ["later", "back", "step"], apart: ["done", "gone"] });
    // Cain's, another's or a question's next step isn't his to have done.
    const none = [{ who: "cain" }, { who: "wait" }, { choice: { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] } }] as Partial<Thing>[];
    expect(none.map((o) => all(o)).every((o) => !o.first.includes("step") && !o.apart.length)).toBe(true);
    expect(tapLine(kept({ state: "applied", on: { act: "step" } }), [], 2000, TODAY)).toBe("You did that. Cain works out what comes next.");
  });
  test("of a thing with steps, what ends all of it always stands apart, and no row has it: it would read as the step's", () => {
    const steps = [{ t: "Call a builder", s: "now" as const }, { t: "Pay", s: "later" as const }];
    const choice = { q: "Which?", opts: [{ t: "One" }, { t: "Two" }] }, next = "Call a builder", end = ["done", "gone"];
    const all = (over: Partial<Thing>) => { const { first, apart } = offered(thing({ steps, ...over }), TODAY); return [first, apart]; };
    expect(all({ next })).toEqual([["step", "later"], end]);
    expect(all({})).toEqual([["later"], end]);
    expect(all({ who: "cain", next })).toEqual([["later"], end]);
    expect(all({ who: "wait", next, can: "Book it" })).toEqual([["later", "take"], end]);
    expect(all({ choice, next })).toEqual([["later"], end]);
    expect(all({ when: "parked" })).toEqual([["later", "back"], end]);
    expect(all({ who: "cain", when: "parked", next })).toEqual([["later", "back"], end]);
    expect(all({ steps: steps.map((s) => ({ ...s, s: "done" })) })).toEqual([["later"], end]);
    expect(all({ by: TODAY, who: "cain" })).toEqual([[], end]);
    expect(all({ end: "done", ended: TODAY })).toEqual([["back"], []]);
    expect([{ next }, {}, { mine: "Pick the day" }, { when: "parked" as const }, { who: "cain" as const }].map((o) => rowOffer(thing({ steps, ...o }), TODAY))).toEqual(["step", null, null, "back", null]);
    // How it went is said under a step too. What is held back says nothing of steps.
    const went = (over: Partial<Thing>, open: boolean) => tapLine(kept({ state: "applied", thing: thing({ steps, ...over }) }), [], 2000, TODAY, undefined, open);
    expect([went({ shows: "all" }, false), went({}, true), went({}, false), went({ steps: undefined }, true)]).toEqual(["All finished.", "All finished.", "Done.", "Done."]);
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
  test("where no day would keep it away Later isn't offered, and the sheet says why and what is left; a guessed day stands in no way", () => {
    const choice = { q: "Which one?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-03-08" };
    const no = (over: Partial<Thing>, choose = false) => [offered(thing(over), TODAY).first.includes("later"), noLater(thing(over), TODAY, choose)];
    const due = "A day on this is today or has gone by, so it can't be put off.";
    expect(no({ by: "2027-03-08" })).toEqual([false, `${due} Do it or let it go.`]);
    expect(no({ choice })).toEqual([false, `${due} Pick one, do it or let it go.`]);
    expect(no({ choice }, true)).toEqual([false, `${due} Pick one or let it go.`]);
    expect(no({ by: TODAY, who: "cain" })).toEqual([false, due]);
    expect(no({ by: "2027-03-08", guess: true })).toEqual([true, null]);
    expect(no({})).toEqual([true, null]);
    expect(no({ by: "2027-03-08", end: "done" })).toEqual([false, null]);
  });
  test("brought back, it says whose move it is", () => {
    const r = kept({ state: "applied", on: { act: "back" } });
    const say = (t?: One) => tapLine(r, [], 2000, TODAY, t);
    expect([thing(), thing({ who: "cain" }), thing({ who: "wait", whom: "The maker" }), hidden(thing()), hidden(thing({ who: "cain" })), undefined].map(say)).toEqual(["Back on your list.", "Brought back. Cain has it.", "Brought back. It waits on The maker.", "Your tap went in.", "Your tap went in.", "Brought back."]);
  });
  test("a put-off line never says it comes back where it is back already", () => {
    const r = kept({ state: "applied", on: { act: "later", day: "2027-03-15" } });
    expect(tapLine(r, [], 2000, TODAY, thing({ back: "2027-03-15" }))).toMatch(/^Put off\. It comes back /);
    expect(tapLine(r, [], 2000, TODAY, thing({ back: "2027-03-15", by: TODAY }))).toBe("It is back on your list.");
  });
  test("under the thing itself, which says whose move it is, a tap's line is only what he did; the two never differ", () => {
    const cain = { who: "cain" } as const, wrote = { ...cain, next: "Cain works out what comes next." };
    const both = (on: Partial<Kept["on"]>, t: Partial<One>) => {
      const line = tapLine(kept({ state: "applied", on: on as Kept["on"] }), [], 2000, TODAY, thing(t), true);
      return [line, underLine(line, thing(t), TODAY), moveLine(thing(t), TODAY)];
    };
    expect(both({ act: "step" }, wrote)).toEqual(["You did that. Cain works out what comes next.", "You did that.", "Waiting on Cain"]);
    expect(both({ act: "take" }, cain)).toEqual(["Cain has it.", "You gave it to Cain.", "Cain has it"]);
    expect(both({ act: "back" }, cain)).toEqual(["Brought back. Cain has it.", "Brought back.", "Cain has it"]);
    // Nothing is said to be in his hands while the thing itself says it waits on him.
    expect(both({ act: "back" }, wrote).slice(1)).toEqual(["Brought back.", "Waiting on Cain"]);
    expect(both({ act: "take" }, wrote).slice(1)).toEqual(["You gave it to Cain.", "Waiting on Cain"]);
    // After none of these its page says that Cain has been told, and so does any other tap's line.
    expect(both({ act: "back" }, { ...cain, told: true })).toEqual(["Brought back. Cain has been told.", "Brought back.", "You said none of these. Cain has been told."]);
    expect(both({ act: "pick", pick: "none" }, { ...cain, told: true }).slice(0, 2)).toEqual(["You said none of these. Cain has been told.", "You said none of these."]);
    expect(both({ act: "step" }, {})[1]).toBe("You did that. It is yours to do now.");
  });
  test("an older tap's line says where the thing is now, once it has moved on since", () => {
    const say = (on: Partial<Kept["on"]>, t: Partial<One>) => tapLine(kept({ state: "applied", on: on as Kept["on"] }), [], 2000, TODAY, thing(t));
    const later = { act: "later", day: "2027-03-15" } as const;
    expect([say(later, { back: "2027-03-22" }), say(later, { who: "cain" }), say(later, { end: "done", back: "2027-03-15" })].filter((s) => s.startsWith("Put off. It comes back"))).toEqual([]);
    expect([say({ act: "step" }, { who: "cain", next: "Cain works out what comes next." }), say({ act: "step" }, { who: "cain" })]).toEqual(["You did that. Cain works out what comes next.", "You did that. Cain has it."]);
    expect([say({ act: "step" }, {}), say({ act: "done" }, {}), say({ act: "gone" }, { who: "cain" })]).toEqual(["You did that. It is yours to do now.", "Done. It is yours to do now.", "Let go. Cain has it."]);
    expect([say({ act: "done" }, { end: "done" }), say({ act: "gone" }, { end: "gone" })]).toEqual(["Done.", "Let go."]);
  });
  test("never done before home says so; two minutes with no word is said; offline and refused are said", () => {
    const line = (o: Partial<Kept>, now = 2000) => tapLine(kept(o), [], now, TODAY);
    expect([line({}), line({}, 1000 + 120_000), line({ failed: "offline" })]).toEqual([ACT_SENDING, ACT_TRYING, "You're offline. It goes once you're online with this site open."]);
    expect(line({ state: "refused", why: "It changed since" })).toBe("Not done. It changed since.");
    // These are taken only from all of the thing, and home doesn't say which it was: what he can do is said, for those four alone.
    const whole = "Not done. It changed, or you didn't have all of it here. Look again, or tell Cain.";
    for (const [on, says] of [...(["done", "gone", "step", "take"] as const).map((act) => [{ act }, whole]), ...(["back", "later", "pick"] as const).map((act) => [{ act }, "Not done. It changed since you saw it."]), [{ act: "undo", of: "x" }, "Not undone. It changed since you saw it."]] as [Kept["on"], string][])
      expect(line({ on, state: "refused", why: ACT_SAID.changed })).toBe(says);
    expect(line({ state: "refused", why: ACT_SAID.home })).toBe("Not done. Not saved at home.");
    expect(line({ state: "applied" })).toBe("Done.");
    expect([isFresh(kept({}), 1e9), isFresh(kept({ state: "applied" }), 1000 + 121_000), isFresh(kept({ state: "refused" }), 1000 + 121_000)]).toEqual([true, false, true]);
  });
  test("a picked option is named only where the thing as it is now says it, whatever its mark was; on its own page, open, it is; the thing itself by its mark", () => {
    const choice = { q: "Which?", opts: [{ t: "The big barrel" }, { t: "Two" }] };
    const NAMED = "You picked: The big barrel.", NOT = "You picked one.", WENT = "Your tap went in.";
    const pick = (now?: One, open?: boolean) => [undefined, "all" as const].map((shows) => tapLine(kept({ state: "applied", on: { act: "pick", pick: "0" }, thing: thing({ choice, shows }) }), [], 2000, TODAY, now, open).replace(" It is yours to do now.", ""));
    const next = "The big barrel";
    expect([thing({ next }), thing({ choice })].map((t) => pick(t))).toEqual([[NAMED, NAMED], [NAMED, NAMED]]);
    expect([undefined, thing({ shows: "all" }), thing({ next: "Order it", shows: "all" }), hidden(thing({ next }))].map((t) => pick(t))).toEqual([[WENT, WENT], [NOT, NOT], [NOT, NOT], [WENT, WENT]]);
    // Nor that it was a pick at all, none of these and a day too.
    for (const on of [{ act: "pick", pick: "none" }, { act: "pick", pick: "0", day: TODAY }] as const) expect([undefined, hidden(thing({ next }))].map((t) => tapLine(kept({ state: "applied", on, thing: thing({ choice }) }), [], 2000, TODAY, t))).toEqual([WENT, WENT]);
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
  test("a pick with a day, or one that is his own to do: the day it takes, and whose move it is after", () => {
    const choice = { q: "Which?", opts: [{ t: "Go and look", day: true as const, who: "me" as const }, { t: "Book one", day: true as const }, { t: "Skip it" }] };
    const on = (day: string) => ({ act: "pick" as const, pick: "0", day }), asked = thing({ choice, by: "2027-03-12" });
    // Today can be the day, and a day gone can't. Nor can an option go without its day, or with one it never asked for.
    expect([dayNo(asked, TODAY, TODAY, on), !!dayNo(asked, "2027-03-09", TODAY, on)]).toEqual([null, true]);
    expect([asked, { ...asked, by: undefined }].map((t) => soon(t, TODAY, on).length)).toEqual([2, 5]);
    // A last day that has gone is replaced by the one he names, and holds none of them back.
    expect([soon({ ...asked, by: "2027-03-01" }, TODAY, on).map((d) => d.name)[0], soon(asked, TODAY).map((d) => d.name)]).toEqual(["Today", ["Tomorrow"]]);
    const went = (pick: string, day?: string) => kept({ state: "applied", on: day ? { act: "pick", pick, day } : { act: "pick", pick }, thing: asked, done: "p" });
    // Whose move it is comes from the thing as it is now, never from the option: it may have moved since.
    const DAY = "The day you picked is tomorrow.", r = went("0", "2027-03-11");
    const says: [Partial<Thing>, string][] = [[{}, "It is yours to do now."], [{ who: "cain" }, "Cain has it."], [{ who: "wait", whom: "The maker" }, "It waits on The maker."], [{ when: "later", back: "2027-03-20" }, "It is set aside and comes back March 20."], [{ when: "parked" }, "It is set aside, with no day to come back."]];
    for (const [now, line] of says) expect(afterPick(r, TODAY, thing(now))).toBe(`${DAY} ${line}`);
    expect([afterPick(r, TODAY), afterPick(r, TODAY, hidden(thing())), afterPick(went("2"), TODAY, thing({ who: "cain" }))]).toEqual(["", "", "Cain has it."]);
    const took = kept({ state: "applied", on: { act: "take" } });
    expect([undefined, { who: "cain" as const }, {}].map((now) => tapLine(took, [], 2000, TODAY, now && thing(now)))).toEqual(["You gave it to Cain.", "Cain has it.", "You gave it to Cain. It is yours to do now."]);
    const his = thing({ who: "me", next: "Go and look", by: "2027-03-11" }), by = went("0", "2027-03-11");
    expect([picked(his, [by])?.name, picked({ ...his, who: "cain" }, [by])]).toEqual(["Go and look", null]);
    // Its day moved since, went, or became a guess: it is no longer what he picked.
    expect([{ by: "2027-03-12" }, { by: undefined }, { guess: true as const }].map((over) => picked({ ...his, ...over }, [by]))).toEqual([null, null, null]);
  });
  test("why home said no is worked out from the whole thing, never from a short one", () => {
    const no = kept({ state: "refused", why: "That can't be done now", on: { act: "take" } });
    expect(tapLine(no, [], 2000, TODAY, thing())).toBe("Not done. There is no part of this Cain can do.");
    // Locked, the no is all there is to say: in one set of words for each reason and each tap.
    const says = (open?: boolean) => new Set([...Object.values(ACT_WHY), ...Object.values(ACT_SAID).filter((w) => w !== ACT_SAID.lost), "Words of another day"].flatMap((why) => (["done", "step", "gone", "take", "back"] as const).map((act) => tapLine({ ...no, why, on: { act } }, [], 2000, TODAY, open ? thing() : hidden(thing())))));
    expect([...says()]).toEqual(["Not done."]);
    expect(says(true).size).toBeGreaterThan(9);
  });
  test("nothing is offered on a thing that is short here: what would turn it down may be the part that is held back", () => {
    const due = { ...hidden(thing({ shows: "name", when: "week" })), decideBy: TODAY };
    expect([offered(due, TODAY), soon(due, TODAY), noLater(due, TODAY)]).toEqual([{ first: [], apart: [] }, [], null]);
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
  test("a day on it gone by: no Later on its sheet, and why stands where it would", async () => {
    const t = { ...of("Fence by the gate"), by: "2020-01-01" };
    render(wrap(<ActsLine t={t} />));
    await ready();
    expect(screen.queryByTestId("act-later")).toBeNull();
    expect(screen.getByTestId("no-later").textContent).toMatch(/can't be put off\. Do it or let it go\.$/);
  });
  test("a thing: sending in its own place, then the App's word, then undone; two quick taps are one", async () => {
    const t = of("Fence by the gate");
    render(wrap(<ThingSheet k={t.k} />));
    await ready();
    const button = screen.getByTestId("act-done");
    act(() => (fireEvent.click(button), void fireEvent.click(button)));
    await said("tap-line", ACT_SENDING);
    expect(screen.queryByTestId("act-done")).toBeNull();
    expect(screen.getByTestId("thing-acts").textContent).not.toMatch(/Done|finished/);
    await said("tap-line", /^Done\.$/);
    expect(live.all).toHaveLength(1);
    expect(screen.getByTestId("act-back").textContent).toBe("Bring back");
    click("tap-undo");
    await said("tap-line", /^Undone/);
    await waitFor(() => expect(screen.getByTestId("act-done")).toBeTruthy());
  }, 20_000);
  test("he did its next step: its words stand once, right over the button, and the thing goes on as Cain's, with Undo", async () => {
    const t = of("Fence by the gate");
    render(wrap(<ThingSheet k={t.k} />));
    await ready();
    await act(() => unlock(async () => true));
    const text = () => screen.getByTestId("thing-sheet").textContent!;
    expect(text().split(t.next!)).toHaveLength(2);
    expect(screen.getByTestId("thing-acts").textContent).toMatch(new RegExp(`Next step${t.next}I did this`));
    expect(screen.getByTestId("act-step").getAttribute("aria-label")).toBe(`I did this: ${t.next}`);
    expect(within(screen.getByTestId("apart")).getAllByRole("button").map((b) => b.textContent)).toEqual(["All finished", "Let go"]);
    // His own part is other words, so it is still said.
    expect(screen.getByTestId("thing-move").textContent).toBe(t.mine);
    click("act-step");
    await said("tap-line", ACT_SENDING);
    expect(screen.getByTestId("step").textContent).toContain(t.next);
    await said("tap-line", "You did that.");
    expect([screen.queryByTestId("act-step"), screen.queryByTestId("act-back"), screen.queryByTestId("step")]).toEqual([null, null, null]);
    expect(screen.getByTestId("thing-move").textContent).toBe("Waiting on Cain");
    click("tap-undo");
    await waitFor(() => expect(screen.getByTestId("act-step")).toBeTruthy(), { timeout: 5000 });
  }, 20_000);
  test("a picked option: the page leads with it once home has it, and Undo asks the question again", async () => {
    const t = of("Winter hay");
    mockK = t.k;
    mockPath = `/decide/${t.k}`;
    render(wrap(<Decide />));
    await ready();
    await act(() => unlock(async () => true));
    click("pick-1");
    await said("tap-line", /^Cain has it\.$/);
    expect(screen.getByTestId("decide").textContent).toContain(`You picked: ${t.choice!.opts[1].t}${t.choice!.q}`);
    click("tap-undo");
    await waitFor(() => expect(screen.getByTestId("pick-1")).toBeTruthy(), { timeout: 5000 });
  }, 20_000);
  test("while someone owes an answer no option is there to tap, and it says why", async () => {
    render(wrap(<ThingActs t={{ ...of("Winter hay"), who: "wait", whom: "The maker" }} today={TODAY} choose={options} />));
    await ready();
    expect([screen.getByTestId("picks-wait").textContent, !!screen.getByTestId("pick-none")]).toEqual(["Someone still owes an answer on this. Pick once it is in.", true]);
    expect(screen.queryByTestId("pick-0")).toBeNull();
  }, 20_000);
  test("an option that needs a day asks for it, sends nothing before, and says the day after", async () => {
    const t = of("Winter hay");
    mockK = t.k;
    mockPath = `/decide/${t.k}`;
    render(wrap(<Decide />));
    await ready();
    await act(() => unlock(async () => true));
    const before = live.all.length;
    click("pick-0");
    expect(screen.getByTestId("days").textContent).toContain(`${t.choice!.opts[0].t}: which day?`);
    click("day-put");
    expect(screen.getByTestId("day-no").textContent).toBe("Pick a day first.");
    expect([live.all.length, screen.getByTestId("tap-line").textContent]).toEqual([before, ""]);
    act(() => void fireEvent.click(within(screen.getByTestId("days")).getByText("Tomorrow")));
    await said("tap-line", /^The day you picked is tomorrow\. Cain has it\.$/);
    expect([live.all.length, live.all[0].on.act]).toEqual([before + 1, "pick"]);
    click("tap-undo");
    await waitFor(() => expect(screen.getByTestId("pick-0")).toBeTruthy(), { timeout: 5000 });
  }, 20_000);
  test("the days open for an option close when it comes to wait on someone else, whose answer comes first", async () => {
    const t: One = { ...of("Winter hay"), choice: { q: "Which?", opts: [{ t: "The barn", day: true }, { t: "The shed" }] } }, page = (now: One) => wrap(<ThingActs t={now} today={TODAY} choose={options} />);
    const { rerender } = render(page(t));
    await ready();
    click("pick-0");
    expect(screen.getByTestId("days")).toBeTruthy();
    rerender(page({ ...t, who: "wait", whom: "the yard" }));
    expect(screen.queryByTestId("days")).toBeNull();
  }, 20_000);
  test.each([["shut", false], ["open", true]])("a choice that waits on someone else has no day to name and nothing to pick, lock %s", async (_, isOpen) => {
    const t: One = { ...of("Winter hay"), shows: "all", who: "wait", whom: "the yard", choice: { q: "Which?", opts: [{ t: "The barn", day: true }, { t: "The shed" }] } };
    render(wrap(<ThingActs t={t} today={TODAY} choose={options} />));
    await ready();
    if (isOpen) await act(() => unlock(async () => true));
    expect([screen.getByTestId("picks-wait").textContent, ...["pick-0", "pick-1", "days"].map((id) => screen.queryByTestId(id))]).toEqual([expect.stringContaining(ACT_WHY.waits), null, null, null]);
  }, 20_000);
  test("the days open for one option close when the choice is another one, and never send the option that took its place", async () => {
    const t = of("Winter hay"), opts = [{ t: "The barn", day: true as const }, { t: "The shed", day: true as const }], one: One = { ...t, choice: { ...t.choice!, opts } };
    const page = (now: One) => wrap(<ThingActs t={now} today={TODAY} choose={options} />);
    const { rerender } = render(page(one));
    await ready();
    const days = () => screen.queryByTestId("days")?.textContent ?? null, before = live.all.length;
    for (const now of [{ ...one, choice: { ...one.choice!, opts: [opts[1], opts[0]] } }, { ...one, choice: { ...one.choice!, q: "Which now?" } }, { ...of("Fence by the gate"), choice: one.choice }]) {
      click("pick-0");
      expect(days()).toContain("The barn: which day?");
      rerender(page({ ...one })); // the same again, as a fresh read brings it
      expect(days()).toContain("The barn: which day?");
      rerender(page(now));
      expect(days()).toBeNull();
      rerender(page(one));
      expect(days()).toBeNull();
    }
    expect(live.all).toHaveLength(before);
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
  test("a row on Load: Sending in the row, then the line under the page with Undo", async () => {
    const t = of("Fence by the gate");
    render(wrap(<Load />));
    await ready();
    expect(screen.queryByTestId("taps")).toBeNull();
    click("lane-farm-open");
    // What he says he did is the step, so the row says that step and not his other part.
    expect([screen.getByTestId(`act-${t.k}`).textContent, screen.getByTestId(`act-${t.k}`).getAttribute("aria-label")]).toEqual(["Did it", `Did it: ${t.next}, ${t.t}`]);
    expect([t.next!, t.mine!].map((w) => screen.getByTestId(`thing-${t.k}`).textContent!.includes(w))).toEqual([true, false]);
    click(`act-${t.k}`);
    await said(`act-${t.k}-line`, ACT_SENDING);
    await said("tap-bar-line", `${t.t}: You did that. Cain works out what comes next.`);
    expect(screen.queryByTestId(`thing-${t.k}`)).toBeNull();
    expect(screen.getByTestId("taps")).toBeTruthy();
    // Undone it is all as it was, its mark too, so it is whole again with the lock still shut.
    click("tap-bar-undo");
    await said("tap-bar-line", `${t.t}: Undone. It is as it was.`);
    expect(screen.getByTestId(`thing-${t.k}`).textContent).toContain(t.next!);
    expect([screen.queryByTestId("tap-bar-undo"), screen.getByTestId(`act-${t.k}`).textContent]).toEqual([null, "Did it"]);
  }, 20_000);
  test("a step undone on its own sheet with the lock shut: said in the same line, and the step is there again", async () => {
    const t = of("Fence by the gate");
    render(wrap(<ThingSheet k={t.k} />));
    await ready();
    click("act-step");
    await said("tap-line", "You did that.");
    const line = screen.getByTestId("tap-line");
    click("tap-undo");
    await said("tap-line", "Undone. It is as it was.");
    // The line a reader listens to, and that has the focus, is the one that was there.
    expect(screen.getByTestId("tap-line")).toBe(line);
    expect(line.parentElement!.parentElement!.contains(document.activeElement)).toBe(true);
    expect([screen.getByTestId("step").textContent, !!screen.getByTestId("act-step")]).toEqual([`Next step${t.next}`, true]);
  }, 20_000);
  test("set aside: bring back and let go in the row", async () => {
    mockK = "all";
    mockPath = "/aside/all";
    render(wrap(<AsidePage />));
    await ready();
    const rows = screen.getAllByTestId(/^gone-/);
    expect(rows.length).toBeGreaterThan(0);
    const k = rows[0].getAttribute("data-testid")!.slice(5);
    expect([screen.getByTestId(`act-${k}`).textContent, rows[0].textContent]).toEqual(["Bring back", "Let go"]);
    click(`act-${k}`);
    await said("tap-bar-line", /Back on your list\.$/);
    click("tap-bar-undo");
    await waitFor(() => expect(screen.getByTestId(`act-${k}`)).toBeTruthy(), { timeout: 5000 });
  }, 20_000);
  test("none of these: the page says so once home has it, the options stay to read, and Undo brings their buttons back", async () => {
    const t = of("Winter hay");
    mockK = t.k;
    mockPath = `/decide/${t.k}`;
    render(wrap(<Decide />));
    await ready();
    await act(() => unlock(async () => true));
    click("pick-none");
    await said("tap-line", ACT_SENDING);
    expect([given().match(/none of these|told/i), screen.queryAllByTestId(/^pick-/)]).toEqual([null, []]);
    await said("tap-line", "You said none of these.");
    expect([screen.queryAllByTestId(/^pick-/), !!screen.getByTestId("options")]).toEqual([[], true]);
    expect(screen.getByTestId("decide").textContent).toContain("You said none of theseCain has been told.");
    // Said by the page itself, so not a second time under it.
    expect(screen.queryByTestId("tap-bar")).toBeNull();
    click("tap-undo");
    await waitFor(() => expect(screen.getByTestId("pick-none")).toBeTruthy(), { timeout: 5000 });
    expect(screen.getByTestId("decide").textContent).not.toContain("You said none of these");
  }, 20_000);

  test("with nothing to say, the lines it will be said on take no room", async () => {
    mockK = of("Fence by the gate").k;
    render(wrap(<Decide />));
    await ready();
    for (const id of ["tap-line", "tap-bar-line"]) {
      const line = screen.getByTestId(id);
      expect([line.textContent, getComputedStyle(line).flexBasis]).toEqual(["", expect.not.stringContaining("px")]);
    }
  });

  const health = life.things.find((t) => t.a === "health")!, farm = of("Fence by the gate");
  const rec = (t: Thing, o: Partial<Kept> = {}): Kept => kept({ id: t.k, thing: t, at: Date.now(), state: "waiting", ...o });
  const acts = (...all: Kept[]): Acts => ({ ...ACTS_OFF, on: true, all, now: Date.now(), today: new Date().toISOString().slice(0, 10), held: () => false, short: (r) => isBlind(hidden(r.thing)), shut: (t) => t.a === "health" || isBlind(hidden(t)) });
  const open = () => act(() => unlock(async () => true));
  test("a pick's button is another one once its words are: a finger on it as a new list comes picks nothing", () => {
    const page = (...opts: string[]) => wrap(<ThingActs t={{ ...farm, end: undefined, choice: { q: "Which?", opts: opts.map((t) => ({ t })) } } as Thing} today={TODAY} choose={options} />, acts());
    const { rerender } = render(page("Small", "Big")), at = () => screen.getByTestId("pick-1"), was = at();
    rerender(page("Small", "Big"));
    expect(at()).toBe(was);
    rerender(page("Big", "Small"));
    expect(at()).not.toBe(was);
  });
  // Everything on the screen or given to a reader: text, labels, and what is spoken as it changes.
  const given = () => [document.body.textContent!, ...[...document.body.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label")!)].join("\n");
  test("a health tap is nowhere while the lock is shut, and here once it is open", async () => {
    mockPath = "/";
    render(wrap(<Taps />, acts(rec(health))));
    expect(document.body.textContent).not.toContain(health.t);
    expect([screen.queryByTestId("tap-bar"), screen.queryByTestId("tap-0")]).toEqual([null, null]);
    expect(screen.getByTestId("locked-sums").textContent).toContain("Some taps may be locked");
    await act(() => unlock(async () => true));
    expect(screen.getByTestId("tap-0").textContent).toContain(hidden(health).t);
    expect(screen.getByTestId("tap-bar-line").textContent).toContain(ACT_SENDING);
    act(shut);
    expect(document.body.textContent).not.toContain(health.t);
  });
  test("on Health and fitness his workouts stand with taps on, a medical row has its one button only once it is open, and each line stands once", async () => {
    mockPath = "/part/health"; mockK = "health";
    render(wrap(<Part />));
    await ready();
    const theirs = life.things.filter((t) => t.a === "health");
    const none = () => {
      const html = document.documentElement.outerHTML;
      for (const t of theirs) for (const s of [t.t, t.k, t.next, ...(t.steps ?? []).map((x) => x.t)]) if (s) expect(html).not.toContain(s);
      expect(document.querySelectorAll('[data-testid^="act-"]')).toHaveLength(0);
    };
    none();
    const did = screen.getByTestId("did-0").textContent!;
    await act(() => unlock(async () => true));
    const all = () => document.body.textContent!;
    for (const s of [did, ...theirs.map((t) => t.t)]) expect(all().split(s).length).toBeLessThanOrEqual(2);
    const button = document.querySelector('[data-testid^="act-"][role="button"], button[data-testid^="act-"]')!;
    const k = button.getAttribute("data-testid")!.slice(4);
    await act(() => void fireEvent.click(button));
    await waitFor(() => expect(live.all[0]).toMatchObject({ thing: { k } }), { timeout: 5000 });
    act(shut);
    none();
    expect(screen.getByTestId("did-0").textContent).toBe(did);
  });
  test("that some may be locked is said the same with none, and the way to the list isn't drawn for them alone", () => {
    const [none, some] = [acts(), acts(rec(health), rec(of("Sample bill")))].map((a) => {
      cleanup();
      mockPath = "/taps";
      render(wrap(<Taps />, a));
      return given();
    });
    expect([some, /Some taps may be locked/.test(none)]).toEqual([none, true]);
    cleanup();
    render(wrap(<Load />, acts(rec(health), rec(of("Sample bill")))));
    expect(screen.queryByTestId("taps")).toBeNull();
  });
  test("the list has only what is whole while shut; open, each is named by its mark, and one short there has its way to its own sheet in place of Undo", async () => {
    // Winter hay is named only, the bill has no mark, the fence is whole.
    const list = [of("Winter hay"), of("Sample bill"), farm].map((t) => rec(t, { state: "applied", on: { act: "later", day: "2099-01-01" }, heard: Date.now(), done: "x", sends: [{ m: "m", at: 1, t: "t" }] }));
    render(wrap(<Taps />, acts(...list)));
    expect([screen.getByTestId("tap-0").getAttribute("aria-label"), screen.queryByTestId("tap-1"), /winter hay|money/i.test(given())]).toEqual([farm.t, null, false]);
    cleanup();
    {
      await open();
      render(wrap(<Taps />, acts(...list)));
      expect([0, 1, 2].map((i) => screen.getByTestId(`tap-${i}`).getAttribute("aria-label"))).toEqual(["Winter hay", "Something about money", farm.t]);
      expect([0, 1, 2].map((i) => [!!screen.queryByTestId(`tap-${i}-undo`), !!screen.queryByTestId(`tap-${i}-open`)])).toEqual([[false, true], [false, true], [true, false]]);
      expect(given()).not.toMatch(/sample bill|64|400|340|bigger bales/i);
      expect(screen.getByTestId("finding-sub").textContent).toBe("Your taps on this device show here for a while.");
      cleanup();
    }
  });
  test("the inbox or the list's word lost for a moment: what he tapped still stands, with no button, not even Undo", () => {
    mockPath = "/load";
    const went = rec(farm, { state: "applied", heard: Date.now(), done: "x", sends: [{ m: "m", at: 1, t: "t" }] });
    render(wrap(<><Load /><ThingSheet k={farm.k} /></>, { ...acts(went), on: false }));
    click("lane-farm-open");
    for (const id of ["tap-line", "tap-bar-line"]) expect(screen.getByTestId(id).textContent).toContain("Done.");
    expect([!!screen.getByTestId("taps"), screen.queryAllByTestId(/^(act|gone|pick)-|-undo$/)]).toEqual([true, []]);
  });
  test("an App that takes no taps: no button, no line, no list", () => {
    render(wrap(<><Load /><ThingSheet k={farm.k} /></>, { ...acts(), on: false }));
    click("lane-farm-open");
    expect(screen.queryAllByTestId(/^(act|gone|pick)-|^thing-acts$|^taps$|^tap-bar$/)).toEqual([]);
  });
  test("a tap the device couldn't keep says it wasn't sent, with its buttons still there", () => {
    render(wrap(<ThingSheet k={farm.k} />, { ...acts(), fail: [{ kind: "tap", thing: farm }] }));
    expect(screen.getByTestId("tap-line").textContent).toBe("This device couldn't save a copy, so nothing was sent.");
    expect(screen.getByTestId("act-done")).toBeTruthy();
  });
  test("on a question's own page a failure on another thing is said under it, and one on its own only there", () => {
    const other = { ...farm, k: "o".repeat(22) };
    mockPath = `/decide/${farm.k}`;
    for (const [thing, says] of [[other, `On something else: ${NOT_UNDONE}`], [farm, ""]] as const) {
      render(wrap(<ActsLine t={farm} />, { ...acts(rec(farm, { state: "applied", heard: Date.now() })), fail: [{ kind: "undo", thing }] }));
      expect([thing.k, screen.getByTestId("tap-bar-line").textContent, screen.getByTestId("tap-line").textContent]).toEqual([thing.k, says, says ? "Done. It is yours to do now." : NOT_UNDONE]);
      cleanup();
    }
  });
  test("a press that wasn't taken is said of a held-back thing too, with no name", () => {
    render(wrap(<ActsLine t={hidden({ ...farm, shows: undefined })} />, { ...acts(), fail: [{ kind: "missed", thing: { k: farm.k } }] }));
    for (const id of ["tap-line", "tap-bar-line"]) expect(screen.getByTestId(id).textContent).toBe(NOT_TAKEN);
    expect(given()).not.toMatch(/fence/i);
  });
  test("the days opened for one thing aren't open on the next, nor when he is back", () => {
    const page = (k: string) => wrap(<ActsLine t={{ ...farm, k, by: undefined }} />, acts()), { rerender } = render(page("a"));
    click("act-later");
    const seen = ["a", "b", "a"].map((k) => (rerender(page(k)), !!screen.queryByTestId("days")));
    expect(seen).toEqual([true, false, false]);
  });
  test("the pick a page leads with: with Cain only once home took it and while it stands", () => {
    const at = Date.now() - 3 * 86_400_000, t = { ...farm, who: "cain" as const, choice: undefined, next: "Steel" };
    const by = (o: Partial<Kept>) => rec({ ...farm, choice: { q: "Which?", opts: [{ t: "Steel" }] } }, { on: { act: "pick", pick: "0" }, at, heard: at, state: "applied", ...o });
    const says = [by({}), by({ state: "waiting", heard: undefined, sends: [{ m: "m", at, t: "t" }] }), by({ state: "refused", why: "It changed since" })].map((led) => {
      render(wrap(<ThingActs t={t} today={TODAY} choose={options} led={led} />, acts(led)));
      const line = screen.getByTestId("tap-line").textContent;
      cleanup();
      return line;
    });
    expect(says).toEqual(["Cain has it.", ACT_TRYING, "Not done. That choice isn't there any more."]);
    // On its own sheet the thing says it is with Cain, so the line doesn't say it again. With someone else's, or one set aside, it says where the thing is.
    const own = ([{}, { who: "wait" }, { when: "parked", by: undefined }] as const).map((is) => {
      render(wrap(<ThingActs t={{ ...t, ...is }} today={TODAY} />, acts(by({ at: Date.now(), heard: Date.now() }))));
      const line = screen.getByTestId("tap-line").textContent;
      cleanup();
      return line;
    });
    expect(own).toEqual(["You picked: Steel.", "You picked: Steel. It waits on someone else.", "You picked: Steel. It is set aside, with no day to come back."]);
  });
  test("a button is another one once its words are, on a sheet and in a row: a finger on it does nothing to the new one", () => {
    const row = (last: boolean) => <span>{`${last}`}</span>;
    const page = (next: string) => wrap(<><ActsLine t={{ ...farm, next }} /><ActRow t={{ ...farm, next }} today={TODAY} last>{row}</ActRow></>, acts());
    const ids = ["act-step", `act-${farm.k}`], at = () => ids.map((id) => screen.getByTestId(id)), { rerender } = render(page("Call")), was = at();
    rerender(page("Call"));
    expect(at().map((el, i) => el === was[i])).toEqual([true, true]);
    rerender(page("Pay"));
    expect(at().map((el, i) => el === was[i])).toEqual([false, false]);
  });
  test("a kept tap on what is held back: none of its words on any page while the lock is shut, whether the list still has it or not", () => {
    const secret = { ...farm, k: "s".repeat(22), t: "Zebrawood", shows: undefined, cost: "$4,321", choice: { q: "Quartz?", opts: [{ t: "Marble", cost: "$4,321" }, { t: "Quillstone" }] } } as Thing;
    const waits = rec(secret, { on: { act: "pick", pick: "0" } });
    for (const [k, how] of [farm.k, secret.k].flatMap((k) => [waits, { ...waits, state: "applied" as const, heard: Date.now() }, { ...waits, state: "refused" as const, why: "It changed since" }].map((r) => [k, r] as const)))
      for (const [path, page] of [["/load", null], ["/taps", <Taps key="t" />], [`/decide/${k}`, <Decide key="d" />]] as const) {
        [mockPath, mockK] = [path, k];
        render(wrap(<>{page}<ActsLine t={hidden({ ...secret })} /></>, acts({ ...how, thing: { ...secret, k } })));
        expect([path, given().match(/zebra|4,321|quartz|marble|quill/i), document.body.innerHTML.match(/zebra|4,321|quartz|marble|quill/i)]).toEqual([path, null, null]);
        cleanup();
      }
  });
  test("a tap whose thing isn't in this list keeps its Undo, in the bar and in the list of taps: only home says it can't be undone", () => {
    const gone = rec({ ...farm, k: "z".repeat(22), shows: "all" }, { state: "applied", heard: Date.now(), done: "x", sends: [{ m: "m", at: 1, t: "t" }] });
    for (const [path, page, line, at] of [["/load", null, "tap-bar-line", "tap-bar-undo"], ["/taps", <Taps />, "tap-0", "tap-0-undo"]] as const) {
      const undo = jest.fn(async () => true as const);
      mockPath = path;
      render(wrap(page, { ...acts(gone), undo }));
      expect([screen.getByTestId(line).textContent, screen.queryByTestId("tap-0-open")]).toEqual([expect.not.stringContaining("can't be undone"), null]);
      click(at);
      expect(undo.mock.calls).toEqual([[gone]]);
      cleanup();
    }
  });
  test("one that is short and isn't in this list has words in place of its Undo in either place, and the Undo once open", async () => {
    const gone = rec({ ...farm, k: "z".repeat(22) }, { state: "applied", heard: Date.now(), done: "x" });
    for (const isOpen of [false, true]) {
      if (isOpen) await open();
      for (const [path, page, at] of [["/load", null, "tap-bar"], ["/taps", <Taps />, "tap-0"]] as const) {
        mockPath = path;
        render(wrap(page, { ...acts(gone), short: () => lockNow() !== "open" })); // short since he tapped it
        expect([isOpen, !!screen.queryByTestId(`${at}-undo`), screen.queryByTestId(`${at}-no-undo`)?.textContent]).toEqual([isOpen, isOpen, isOpen ? undefined : "Open the lock to undo it."]);
        cleanup();
      }
    }
  });
  test("of many that failed the bar says the two newest and counts the rest, and the list of taps says each", () => {
    const fail = life.things.filter((t) => t.shows === "all" && t.a !== "health").slice(0, 5).map((t) => ({ kind: "tap" as const, thing: { k: t.k } }));
    const said = (path: string) => {
      mockPath = path;
      render(wrap(path === "/taps" ? <Taps /> : null, { ...acts(), fail }));
      const all = [screen.getByTestId("tap-bar").textContent!.split(FAILED.tap).length - 1, screen.queryByTestId("tap-bar-all")?.textContent];
      cleanup();
      return all;
    };
    expect([fail.length, said("/load"), said("/taps")]).toEqual([5, [2, "3 more to see"], [5, undefined]]);
  });
  test("a press that wasn't taken leaves the Undo of a tap that still waits, and with no Undo the way to the list", () => {
    const at = (r: Kept, k: string) => {
      render(wrap(null, { ...acts(r), fail: [{ kind: "missed", thing: { k } }] }));
      const all = ["tap-bar-undo", "tap-bar-all"].map((id) => !!screen.queryByTestId(id));
      cleanup();
      return all;
    };
    const waits = rec(farm), done = rec(farm, { state: "applied", heard: Date.now(), done: "x" });
    expect([at(waits, farm.k), at(waits, "z".repeat(22)), at(done, farm.k)]).toEqual([[true, false], [true, false], [false, true]]);
  });
  test("a press that failed is never said as if of the last tap on another thing: each has its own line, by its own name, and that tap its Undo", async () => {
    const shed = life.things.find((t) => t.shows === "all" && t.a !== "health" && t.k !== farm.k)!, held = life.things.find((t) => t.shows !== "all" && t.shows !== "name" && t.a !== "health")!;
    const at = (a: Thing, b: Thing, kind: "missed" | "back" | "undo" | "tap" = "back") => {
      const undo = jest.fn(async (_: Kept) => true as const);
      render(wrap(null, { ...acts(rec(b)), undo, fail: [{ kind, thing: { k: a.k } }] }));
      const [says, kept, back] = ["tap-bar-line", "tap-bar-kept", "tap-bar-undo"].map((id) => screen.queryByTestId(id)), words = given();
      if (back) act(() => void fireEvent.click(back));
      cleanup();
      return { says: says?.textContent, kept: kept?.textContent, undo: back?.getAttribute("aria-label"), put: undo.mock.calls.map(([r]) => r.thing.k), words };
    };
    const no = "Not taken back. It may still go.", beside = { kept: expect.stringMatching(`^${shed.t}: .`), undo: `Undo: ${shed.t}`, put: [shed.k] };
    // The same thing: one line, and its own Undo. Two: whatever failed.
    expect(at(farm, farm)).toMatchObject({ says: no, kept: undefined, undo: `Undo: ${farm.t}`, put: [farm.k] });
    for (const kind of ["missed", "back", "undo", "tap"] as const) expect(at(farm, shed, kind)).toMatchObject({ says: `${farm.t}: ${FAILED[kind]}`, ...beside });
    // The lock shut on the one that failed, or it isn't in the list: no name, nor what kind of thing it is.
    for (const a of [health, held, { ...farm, k: "z".repeat(22) }]) {
      const got = at(a, shed);
      expect(got).toMatchObject({ says: `On something else: ${no}`, ...beside });
      expect(got.words).not.toMatch(/private|something (for|about)/i);
    }
    // Not in the list, but he tapped it: its own tap has its name.
    const left = { ...farm, k: "z".repeat(22) };
    render(wrap(null, { ...acts(rec(shed), rec(left)), fail: [{ kind: "undo", thing: left }] }));
    expect([screen.getByTestId("tap-bar-line").textContent, screen.getByTestId("tap-bar-kept").textContent]).toEqual([`${farm.t}: ${NOT_UNDONE}`, beside.kept]);
    cleanup();
    // Shut on the one he tapped last: nothing says there is one.
    for (const b of [health, held]) expect(at(farm, b)).toMatchObject({ says: no, kept: undefined, undo: undefined });
    await open();
    // Lock open: one held back, as all of Health is, is named on its own page only, so two of a kind would read alike here.
    for (const [a, whose] of [[health, "On something else"], [held, "On something else"]] as const) expect(at(a, shed)).toMatchObject({ says: `${whose}: ${no}`, ...beside });
  });
  test("with the failure said on its thing's own page, the bar there is the last tap's alone", () => {
    const shed = life.things.find((t) => t.shows === "all" && t.a !== "health" && t.k !== farm.k)!;
    mockPath = `/decide/${farm.k}`;
    render(wrap(<ActsLine t={farm} />, { ...acts(rec(shed)), fail: [{ kind: "back", thing: farm }] }));
    expect([screen.getByTestId("tap-line").textContent, screen.getByTestId("tap-bar-line").textContent, !!screen.queryByTestId("tap-bar-undo"), screen.queryByTestId("tap-bar-kept")]).toEqual(["Not taken back. It may still go.", expect.stringContaining(`${shed.t}: `), true, null]);
  });
  test("refused, and its thing has left the list: its line is drawn all the same, and counts as seen, on the bar and in the list", () => {
    const no = rec({ ...farm, k: "z".repeat(22), shows: "all" }, { state: "refused", why: "It is off the list" });
    for (const [path, page, at] of [["/load", null, "tap-bar-line"], ["/taps", <Taps />, "tap-0"]] as const) {
      const drew = jest.fn();
      mockPath = path;
      jest.useFakeTimers();
      render(wrap(page, { ...acts(no), drew }));
      act(() => void jest.advanceTimersByTime(600));
      jest.useRealTimers();
      expect([screen.getByTestId(at).textContent, drew.mock.calls]).toEqual([expect.stringContaining("Not done."), [[no.id]]]);
      cleanup();
    }
  });
  test("how many more he hasn't seen is on the bar, and none of what is held back while the lock is shut", () => {
    const more = (n: number, over: Partial<Thing> = {}) => {
      const all = Array.from({ length: n }, (_, i) => rec({ ...farm, k: `${i}`.padStart(22, "m"), ...(i ? over : null) }, { state: "refused", why: "It changed since" }));
      render(wrap(null, acts(...all)));
      const says = screen.getByTestId("tap-bar-all").textContent;
      cleanup();
      return says;
    };
    expect([more(1), more(3), more(3, { a: "health" }), more(50)]).toEqual(["Last taps", "2 more to see", "Last taps", "49+ more to see"]);
  });
  test("the words in the bar have its width: the way to the list stands there only where the list says more than they do", () => {
    const at = Date.now(), ok = { state: "applied" as const, heard: at, done: "x" }, shed = { ...farm, k: "z".repeat(22), t: "Shed" }, off = rec(shed, { state: "refused", why: "It changed since" });
    const bar = (over: Partial<Acts>, ...all: Kept[]) => {
      mockPath = "/load";
      render(wrap(null, { ...acts(...all), ...over }));
      const has = ["tap-bar-undo", "tap-bar-all"].map((id) => screen.queryByTestId(id)?.textContent);
      cleanup();
      return has;
    };
    expect(bar({}, rec(farm))).toEqual(["Undo", undefined]); // an Undo and nothing more
    expect(bar({}, rec(farm), off)).toEqual(["Undo", "1 more to see"]);
    expect(bar({}, rec(farm, { state: "refused", why: "It changed since" }))).toEqual([undefined, "Last taps"]); // it failed
    expect(bar({ short: () => true }, rec(farm))).toEqual([undefined, "Last taps"]); // locked: the list has the way to open it
    expect(bar({}, rec(farm, { ...ok, on: { act: "undo", undoes: "x" } }))).toEqual([undefined, undefined]); // undone: it is as said
  });
  test("of things whose steps were left out, every button on every page is one home would take", async () => {
    await open();
    const today = new Date().toISOString().slice(0, 10), cut = life.things.map((t): Thing => ({ ...t, steps: undefined, slim: true }));
    const list = jest.spyOn(lifeNow, "useThings").mockReturnValue({ live: { ...LIFE_OFF, state: "live", body: { ...life, things: cut } } as never, things: cut });
    const put: string[] = [], bad: string[] = [];
    const tap = async (on: ActOn, k: string) => {
      const t = cut.find((x) => x.k === k)!;
      put.push(on.act);
      if (ACT_WHOLE.includes(on.act) || on.act === "undo" || "no" in actSet(t, on, today)) bad.push(`${on.act}: ${t.t}`);
      return "waits" as const;
    };
    const row = (gone: boolean) => cut.map((t) => <ActRow key={t.k} t={t} today={today} last gone={gone}>{() => null}</ActRow>);
    const pages: [string, React.ReactNode][] = [["/load", <Load />], ["/aside/all", <AsidePage />], ["/load", row(false)], ["/load", row(true)], ...cut.flatMap((t): [string, React.ReactNode][] => [[`/decide/${t.k}`, <Decide />], ["/load", <ThingSheet k={t.k} />]])];
    for (const [path, page] of pages) {
      mockPath = path;
      mockK = path.split("/")[2] ?? "";
      render(wrap(page, { ...acts(), short: () => false, shut: () => false, tap }));
      for (const b of screen.queryAllByTestId(/^(act|gone|pick)-/)) if (b.getAttribute("role") === "button") act(() => void fireEvent.click(b));
      for (const b of screen.queryAllByTestId(/^day-\d/)) act(() => void fireEvent.click(b));
      cleanup();
    }
    list.mockRestore();
    expect([bad, [...new Set(put)].sort()]).toEqual([[], ["back", "later", "pick"]]);
  }, 30_000);
  test("with no list to show them by, the list of taps says they are kept", () => {
    const at = (state: "opening" | "none" | "off") => {
      const list = jest.spyOn(lifeNow, "useThings").mockReturnValue({ live: { ...LIFE_OFF, state }, things: null });
      const { container } = render(wrap(<Taps />, acts(rec(farm))));
      const says = /Your taps are kept. They show once the list is back./.test(container.textContent!);
      cleanup();
      list.mockRestore();
      return says;
    };
    expect([at("none"), at("opening"), at("off")]).toEqual([true, false, false]);
  });
  test("a take-back or an undo that failed has its own words, on its sheet and under any page", () => {
    const each = [["back", "Not taken back. It may still go."], ["undo", "This device couldn't save the undo, so nothing changed."]] as const;
    for (const [kind, says, path] of each.flatMap(([a, b]) => ["/load", "/taps"].map((p) => [a, b, p] as const))) {
      cleanup();
      mockPath = path;
      render(wrap(<ThingSheet k={farm.k} />, { ...acts(), fail: [{ kind, thing: farm }] }));
      for (const id of ["tap-line", "tap-bar-line"]) expect(screen.getByTestId(id).textContent).toBe(says);
    }
  });
  test("a row's button is beside its words while they have room, by the size of the text; two targets, each with its own name", () => {
    for (const [scale, all] of [[1, []], [2, []], [2, [rec(farm)]]] as const) {
      render(wrap(<FontScale.Provider value={scale}><Load /></FontScale.Provider>, acts(...all)));
      click("lane-farm-open");
      const row = screen.getByTestId(`acted-${farm.k}`), [words, side] = [...row.children] as HTMLElement[], open = screen.getByTestId(`thing-${farm.k}`);
      const css = (e: Element) => getComputedStyle(e);
      // One line of the two that breaks when the words' share of it is no longer there.
      expect([css(row).flexDirection, css(row).flexWrap, css(words).flexBasis, css(words).flexGrow, css(side).maxWidth]).toEqual(["row", "wrap", `${WORDS * scale}px`, "1", "100%"]);
      expect(words.contains(open)).toBe(true);
      if (all.length) expect(side.textContent).toBe(ACT_SENDING);
      else {
        const button = screen.getByTestId(`act-${farm.k}`);
        expect([side.contains(button), open.contains(button), parseInt(css(button).minHeight) >= 44, parseInt(css(open).minHeight) >= 44]).toEqual([true, false, true, true]);
        expect([button, open].map((e) => e.getAttribute("aria-label")!.includes(farm.t))).toEqual([true, true]);
        expect(button.getAttribute("aria-label")).not.toBe(open.getAttribute("aria-label"));
      }
      cleanup();
    }
    // A row with no button of its own is left as it is.
    render(wrap(<Load />, { ...acts(), on: false }));
    click("lane-farm-open");
    expect(screen.queryAllByTestId(/^acted-/)).toEqual([]);
  });
  test("a thing that isn't whole: the way to open it stands where its buttons would, with taps on or off", async () => {
    // One named, with a choice, and one with no mark at all.
    const jobs = [of("Winter hay"), of("Sample bill")];
    for (const { k } of jobs) {
      for (const on of [true, false]) {
        render(wrap(<ThingSheet k={k} />, { ...acts(), on }));
        expect(screen.getAllByTestId("unlock")).toHaveLength(1);
        expect(screen.queryAllByTestId(/^(act|pick|day)-/)).toEqual([]);
        cleanup();
      }
      // Its last tap is said there, and taken back, only once it is whole.
      const r = kept({ at: Date.now(), heard: Date.now(), state: "applied", on: { act: "later", day: "2099-01-01" }, thing: life.things.find((t) => t.k === k)!, sends: [{ m: "m", at: 1, t: "t" }] });
      render(wrap(<ThingSheet k={k} />, acts(r)));
      expect([screen.queryByTestId("tap-line"), screen.queryByTestId("tap-undo"), /put (it )?off/i.test(given())]).toEqual([null, null, false]);
      await open();
      // The list here is as it was before the tap, so its line gives where the thing is by the list.
      expect(screen.getByTestId("tap-line").textContent).toMatch(/^You put it off\. /);
      expect(screen.queryByTestId("locked-sums")).toBeNull();
      expect([!!screen.getByTestId("tap-undo"), screen.queryAllByTestId(/^act-/).length > 0]).toEqual([true, true]);
      act(shut);
      expect([screen.queryByTestId("tap-undo"), screen.queryAllByTestId(/^act-/)]).toEqual([null, []]);
      expect(screen.getAllByTestId("unlock")).toHaveLength(1);
      cleanup();
    }
  });
  test("one that a tap on this page took the mark off is said for two minutes with no name; one that was never whole, or is on health, isn't", async () => {
    const all = { ...farm, choice: { q: "Which wire?", opts: [{ t: "Zebrawood" }, { t: "Steel" }] }, shows: "all" as const };
    const at = Date.now(), r = rec(all, { state: "applied", heard: at, on: { act: "pick", pick: "0" } });
    const dark = (x: Kept, now = at): Acts => ({ ...acts(x), now, short: () => true, shut: () => true, went: (y) => y.thing.shows === "all" });
    const bar = () => screen.getByTestId("tap-bar-line").textContent;
    for (const path of ["/load", "/taps"]) {
      mockPath = path;
      render(wrap(null, dark(r)));
      expect([bar(), screen.queryByTestId("tap-bar-undo")]).toEqual(["Your tap went in. Open the lock to see it.", null]);
      cleanup();
    }
    for (const a of [dark(r, at + 3 * 60_000), dark({ ...r, state: "waiting", heard: undefined }, at + 3 * 60_000), dark({ ...r, thing: { ...all, shows: undefined } })]) (render(wrap(null, a)), expect(bar()).toBe(""), cleanup());
  });
  test("a no on one that went dark is counted behind a newer tap, and has its turn after it or on the list of taps, never by name: that is no seeing of it", () => {
    const at = Date.now(), gate = { ...farm, k: "gate".padStart(22, "0"), t: "Zebrawood", shows: "all" as const };
    const no = rec(gate, { state: "refused", why: "It changed since" }), yes = rec(farm, { state: "applied", heard: at, done: "x" });
    const drew = jest.fn();
    jest.useFakeTimers();
    const bar = (path: string, now = at, older = no) => {
      mockPath = path;
      drew.mockClear();
      const { container } = render(wrap(null, { ...acts(yes, older), now, shut: (t) => t.k === gate.k, short: (r) => ("thing" in r ? r.thing : r).k === gate.k, went: (r) => r.thing.k === gate.k && r.thing.shows === "all", drew }));
      act(() => void jest.advanceTimersByTime(600));
      const says = [screen.getByTestId("tap-bar-line").textContent, screen.queryByTestId("tap-bar-all")?.textContent, drew.mock.calls.length];
      expect(container.innerHTML).not.toContain("Zebra");
      cleanup();
      return says;
    };
    const told = ["Not done. Open the lock to see it.", "Last taps", 0];
    expect(bar("/load").slice(1)).toEqual(["1 more to see", 0]);
    expect([bar("/taps"), bar("/load", at + 3 * 60_000)]).toEqual([told, told]);
    // Never whole here: nothing says it is there.
    expect([bar("/load", at, { ...no, thing: { ...gate, shows: undefined } })[1], bar("/taps", at, { ...no, thing: { ...gate, shows: undefined } })[0]]).toEqual([undefined, ""]);
    jest.useRealTimers();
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
  test("a question that isn't whole: its picks are there only while it is, and one way to open it", async () => {
    mockK = of("Winter hay").k;
    render(wrap(<Decide />, acts()));
    const there = () => [screen.queryAllByTestId(/^(pick|act)-/).length > 0, screen.queryAllByTestId("unlock").length];
    expect(there()).toEqual([false, 1]);
    await open();
    expect(there()).toEqual([true, 0]);
    act(shut);
    expect(there()).toEqual([false, 1]);
  });
  test("one he put off, short: no button in its row; open, one where the page has the whole, and still none on Load", async () => {
    const hay = of("Winter hay"), day = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    const off = acts(rec(hay, { on: { act: "later", day }, state: "applied", made: "9999", heard: Date.now(), done: "x" }));
    mockK = hay.a;
    for (const page of [<AsidePage key="a" />, <Load key="l" />]) {
      render(wrap(page, off));
      if (page.key === "l") (click(`lane-${hay.a}-open`), click(`fold-${hay.a}-aside`));
      expect(screen.getByTestId(`thing-${hay.k}`)).toBeTruthy();
      expect([screen.queryByTestId(`act-${hay.k}`), screen.queryByTestId(`gone-${hay.k}`), screen.queryAllByTestId("unlock").length]).toEqual([null, null, 1]);
      await open();
      expect([screen.queryByTestId(`act-${hay.k}`)?.textContent, screen.queryByTestId("unlock")]).toEqual([page.key === "a" ? "Bring back" : undefined, null]);
      act(shut);
      cleanup();
    }
  });
  test("a tap on a thing that is no longer on the list reads the same while shut, whatever it was", async () => {
    const choice = { q: "Which?", opts: [{ t: "Zebrawood" }, { t: "Steel" }] }, lines = new Set<string>();
    for (const on of [{ act: "done" }, { act: "gone" }, { act: "take" }, { act: "pick", pick: "0" }, { act: "pick", pick: "none" }] as Kept["on"][]) {
      render(wrap(<Taps />, acts(rec(thing({ k: "y".repeat(22), shows: "all", choice }), { state: "applied", heard: Date.now(), on }))));
      for (const id of ["tap-0", "tap-bar-line"]) lines.add(screen.getByTestId(id).textContent!.replace(/Tapped.*$/, "").replace(": ", ""));
      cleanup();
    }
    expect([...lines]).toEqual(["Fix the gateYour tap went in."]);
  });
  test("the line under a page names a thing by its mark, with Undo only on a whole one, and says nothing while shut of one that isn't whole", async () => {
    const tap = (over: Partial<Thing>): Kept => kept({ id: "x", at: Date.now(), state: "applied", heard: Date.now(), thing: thing({ k: life.things[0].k, about: "Zebrawood", ...over }), sends: [{ m: "m", at: 1, t: "t" }] });
    for (const [shows, name] of [[undefined, "Something for the farm"], ["name", "Fix the gate"], ["all", "Fix the gate"]] as const) {
      render(wrap(null, acts(tap({ shows, ...(shows ? {} : { t: "Zebrawood" }) }))));
      for (const lock of ["shut", "open"]) {
        if (lock === "open") await open();
        if (lock === "shut" && shows !== "all") {
          expect([given(), screen.queryByTestId("tap-bar")]).toEqual(["", null]);
          continue;
        }
        expect([lock, screen.getByTestId("tap-bar-line").textContent, given().match(/zebra/i)]).toEqual([lock, `${name}: Done. It is yours to do now.`, null]); // shut too: it is on the list, and whole
        expect(screen.queryByTestId("tap-bar-undo")?.getAttribute("aria-label")).toBe(shows === "all" ? `Undo: ${name}` : undefined);
      }
      act(shut);
      cleanup();
    }
    render(wrap(null, acts(tap({ k: life.things.find((t) => t.a === "health")!.k, t: "Ring about the knee", a: "health" }))));
    expect([given(), screen.queryByTestId("tap-bar")]).toEqual(["", null]);
    await open();
    expect(screen.getByTestId("tap-bar-line").textContent).toBe("Something private: Done.");
    act(shut);
    expect(given()).toBe("");
  });
});
