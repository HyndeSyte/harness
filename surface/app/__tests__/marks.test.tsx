import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { momentOf, type DaysAhead } from "../../shared/calendar";
import type { Choice, Life, Thing } from "../../shared/life";
import type { Pending } from "../src/answers";
import { makeFixture, makeLife, sampleDays } from "../src/dev/fixture";
import { lockNow, shut, unlock } from "../src/lock";
import { askId, liveAsks } from "../src/model";
import { toBoard, type Board, type Row } from "../src/snapshot";

// Every mark a thing can have, on every page that names one, with the lock shut and open. What must not be seen is a made-up
// word and a made-up number, looked for in the page's text, in every label and value, and in what is read aloud: nothing here
// can lean on how an amount is written.
const WORD = "zebrawood";
const NUM = "73915";
const SECRET = /zebrawood|73915|7391|3915/i;
const SEEN = "bluegate"; // in every line of what is marked "all"

let mockPath = "";
let mockId = "money";
let mockK = "";
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, replace: jest.fn(), dismissTo: jest.fn(), canGoBack: () => true, back: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ id: mockId, k: mockK, at: "1" }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
let mockBoard: Board;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
let mockLife: Life;
let mockState = "open";
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => ({ ...jest.requireActual("../src/life-live").LIFE_OFF, state: mockState, body: mockState === "open" ? mockLife : null }) }));
let mockPending: Pending[] = [];
let mockPhase = "ready";
let mockProve: jest.Mock | null = jest.fn();
let mockSetup: object = {}; // the rest of a set-up: whose code waits, and what starts one
const mockChoose = jest.fn();
const mockClear = jest.fn();
jest.mock("../src/answering", () => ({ ...jest.requireActual("../src/answering"), useAnswering: () => ({ ...jest.requireActual("../src/answering").ANSWERING_OFF, phase: mockPhase, prove: mockProve, pending: mockPending, choose: mockChoose, clear: mockClear, ...mockSetup }) }));
const mockSaid = jest.fn();
jest.mock("../src/aloud", () => ({ useAloud: () => ({ on: false, toggle: mockSaid }) }));
let mockDays: DaysAhead | null = null;
jest.mock("../src/calendar-live", () => {
  const real = jest.requireActual("../src/calendar-live");
  return { ...real, useCalendar: () => (mockDays ? { ...real.CALENDAR_OFF, state: "open", days: mockDays } : real.CALENDAR_OFF) };
});
let mockIds: string[] = [];
jest.mock("../src/alerts", () => ({ ...jest.requireActual("../src/alerts"), alerted: async () => mockIds }));

import type { Kept } from "../src/act-keep";
import { NOT_KEPT } from "../src/act-say";
import { ACTS_OFF, ActsContext, type Acts } from "../src/acts";
import Aside from "../src/app/aside/[id]";
import Cain from "../src/app/cain";
import Decide from "../src/app/decide/[k]";
import House from "../src/app/house";
import Today from "../src/app/index";
import Load from "../src/app/load";
import NeedsYou from "../src/app/needs-you";
import Part from "../src/app/part/[id]";
import Plan from "../src/app/plan";
import Question from "../src/app/question";
import { AnswerBlock, RowAnswer } from "../src/components/Answer";
import { LockedAsks, LockedRest, lockWords } from "../src/components/Lock";
import { cap } from "../src/calendar";
import { word } from "../src/time";
import Taps from "../src/app/taps";
import { TapBar } from "../src/components/Acts";
import { TapTrouble } from "../src/components/TapTrouble";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider } from "../src/sheet";
import { hidden, isBlind, isShut } from "../src/sums";
import { ToastProvider } from "../src/toast";

// One of each place a thing can stand in, for each mark and in three parts of life.
const PLACES: Record<string, Partial<Thing>> = {
  now: { who: "me", when: "now", by: "2027-01-05" },
  week: { who: "me", when: "week", by: "2027-01-08" },
  late: { who: "me", when: "now", by: "2027-01-01" },
  later: { who: "me", when: "later" },
  aside: { who: "me", when: "parked", back: "2027-03-01" },
  cain: { who: "cain", when: "week" },
  wait: { who: "wait", when: "week" },
  ended: { who: "me", when: "week", end: "done", ended: "2027-01-04" },
  pick: { who: "me", when: "now", by: "2027-01-06" },
};
// What could hurt someone, whoever has it, and one with steps and a place to look. Only the lock's first test needs them.
const ALSO: Record<string, Partial<Thing>> = {
  risk: { who: "cain", when: "now", danger: true },
  hurt: { who: "wait", when: "now", danger: true },
  ask: { who: "me", when: "now", by: "2027-01-06", danger: true },
  steps: { who: "cain", when: "week" },
};
const choice = (s: string, cost?: string): Choice => ({ q: `Which ${s}?`, opts: [{ t: `Wide ${s}`, good: `Good ${s}`, bad: `Bad ${s}`, crowds: `Out ${s}`, time: `Days ${s}`, ...(cost ? { cost } : {}) }, { t: `Slim ${s}`, ...(cost ? { cost } : {}) }], pick: 0, why: `As ${s}`, lacks: [`If ${s}`] });
const words = (s: string, cost?: string) => ({ about: `Said ${s}`, next: `Send ${s}`, mine: `Bring ${s}`, can: `Order ${s}`, time: `Days ${s}`, ends: `Sent ${s}`, from: `A note on ${s}`, ...(cost ? { cost } : {}) });
const PARTS = ["money", "home", "health"] as const;
const made = (places: Record<string, Partial<Thing>>): Thing[] => PARTS.flatMap((a) =>
  Object.entries(places).flatMap(([place, over]) =>
    (["none", "name", "all"] as const).map((mark): Thing => {
      const s = mark === "all" ? `${SEEN} ${a} ${place}` : `${WORD} ${NUM} ${a} ${place}${mark === "name" ? " too" : ""}`;
      const cost = mark === "all" ? undefined : NUM;
      return { k: `${mark}-${a}-${place}`, a, t: mark === "name" ? `Named ${a} ${place}` : `Thing ${s}`, who: "me", when: "week", ...over, ...words(s, cost), ...(over.who === "wait" ? { whom: `Shop ${s}` } : {}), ...(["pick", "ask"].includes(place) ? { choice: choice(s, cost) } : {}), ...(place === "steps" ? { steps: [{ t: `Call ${s}`, s: "done" }, { t: `Sign ${s}`, s: "now", note: `Note ${s}` }, { t: `Post ${s}`, s: "later" }], where: [`https://${mark === "all" ? SEEN : WORD}-${a}-${place}.example/`] } : {}), ...(mark === "none" ? {} : { shows: mark }) };
    }),
  ),
);
const all = made(PLACES), also = made(ALSO);
const of = (k: string) => all.find((t) => t.k === k)!;
const LIFE: Life = {
  v: 1, made: momentOf(mockNow.getTime()), tz: "UTC", more: 0, things: all,
  duties: PARTS.flatMap((a) => [{ a, t: `Job ${WORD}`, how: `${NUM} a month` }, { a, t: `Job ${SEEN} ${a} duty`, how: "Daily", shows: "all" as const }]),
};
// Cain's questions: one for each choice there is, one that is nobody's, and one whose answers aren't quite the thing's.
const card = (n: number) => String(200000000000000000n + BigInt(n));
const row = (n: number, text: string, labels: string[] | null): Row => ({
  text, link: `https://discord.com/channels/@me/100000000000000001/${card(n)}`, posted: new Date(mockNow.getTime() - n * 3_600_000).toISOString(), item: null,
  ...(labels ? { offer: { card: card(n), rev: "0123456789abcdef", choices: labels.map((label) => ({ label, strong: false })) } } : {}),
});
const askOf = (n: number, k: string) => row(n, of(k).choice!.q, of(k).choice!.opts.map((o) => o.t));
const good = askOf(1, "all-home-pick");
const bad = [askOf(2, "none-home-pick"), askOf(3, "name-home-pick"), row(4, `Ship ${WORD}?`, [`Yes ${NUM}`, "Not needed"]), row(5, of("all-money-pick").choice!.q, [`Wide ${NUM}`, "Not needed"])];
const priv = askOf(6, "all-health-pick"); // its words are its own, so they are looked for by themselves
const HEALTH = /health[ -](now|week|late|later|aside|cain|wait|ended|pick|risk|hurt|ask|steps|duty)/;
const boardOf = (waiting: Row[], items: Board["items"] = []): Board => ({ ...toBoard({ ...makeFixture(mockNow), waiting }), items, answers: [], devices: [] });
beforeEach(() => {
  mockLife = LIFE;
  mockState = "open";
  mockBoard = boardOf([good, ...bad, priv]);
  mockIds = [good, ...bad, priv].map(askId);
  mockPending = [];
  taps = actsOf(...all);
  mockPhase = "ready";
  mockSetup = {};
  mockProve = jest.fn(async () => true);
  for (const f of [mockChoose, mockClear, mockSaid, mockPush, mockTap]) f.mockClear();
});
afterEach(() => (cleanup(), act(shut)));

// His taps: the App takes them, and one was made on each thing there is, a pick on each with a choice. What it refuses is in
// acts-live.test.tsx; here it is what a page draws and says.
const tapOn = (t: Thing, n = 0): Kept => ({ id: t.k, n, thing: t, on: t.choice ? { act: "pick", pick: "0" } : { act: "later", day: "2027-02-01" }, at: mockNow.getTime() - 1000, set: 0, next: 0, late: 0, heard: mockNow.getTime(), made: "2027-01-04T00:00:00Z", done: `x${t.k}`, state: "applied", sends: [{ m: "m", at: 1, t: "t" }] }) as Kept;
const mockTap = jest.fn();
const actsOf = (...ts: readonly Thing[]): Acts => ({ ...ACTS_OFF, on: true, now: mockNow.getTime(), today: "2027-01-05", all: ts.map(tapOn), held: () => false, short: (r) => isBlind(hidden(r.thing, lockNow() === "open" ? "open" : "shut")), shut: (t) => t.a === "health" || isBlind(hidden(t)), tap: mockTap, undo: mockTap });
let taps: Acts = ACTS_OFF;
const show = async (page: React.JSX.Element, path: string, id = "") => {
  cleanup();
  [mockPath, mockId, mockK] = [path, id, id];
  render(
    <SafeAreaProvider>
      <ToastProvider>
        <ActsContext.Provider value={taps}>
          <SheetProvider>
            {page}
            <TapTrouble />
            <TapBar />
          </SheetProvider>
        </ActsContext.Provider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
  await act(async () => {});
};
const open = () => act(async () => void (await unlock(async () => true)));
const unfold = () => {
  screen.queryAllByRole("button", { expanded: false }).forEach((b) => fireEvent.click(b));
  screen.queryAllByTestId("more").forEach((b) => fireEvent.click(b));
};
// Everything a page puts on the screen or gives a reader: its text, and every label and value in its marks.
const given = () => [document.body.textContent!, ...[...document.body.querySelectorAll("*")].flatMap((e) => [...e.attributes].filter((a) => !/^(class|style|id|data-testid|d|points)$/.test(a.name)).map((a) => a.value))].join("\n");
const near = (s: string, what: RegExp) => s.match(new RegExp(`.{0,40}(?:${what.source}).{0,20}`, "i"))?.[0];
const has = (id: string) => screen.queryByTestId(id) !== null;
const text = (id: string) => screen.getByTestId(id).textContent!;
// A box with what the page says above it: the count is in one of them, once.
const ASKED = [["/cain", <Cain key="c" />], ["/needs-you", <NeedsYou key="n" />]] as const;
const told = (id: string) => `${screen.queryByTestId("finding")?.textContent ?? ""} ${text(id)}`;

const LISTS: [string, React.JSX.Element, string][] = [["/", <Today key="t" />, ""], ["/load", <Load key="l" />, ""], ["/house", <House key="h" />, ""], ["/plan", <Plan key="p" />, ""], ["/taps", <Taps key="x" />, ""]];
const PAGES: [string, React.JSX.Element, string][] = [
  ...LISTS,
  ...["money", "home", "health"].map((id): [string, React.JSX.Element, string] => [`/part/${id}`, <Part key={`p${id}`} />, id]),
  ...["money", "home", "health", "all"].map((id): [string, React.JSX.Element, string] => [`/aside/${id}`, <Aside key={`a${id}`} />, id]),
  ["/cain", <Cain key="c" />, ""], ["/needs-you", <NeedsYou key="n" />, ""], ["/question", <Question key="q" />, ""],
];
const own = (ts: readonly Thing[]): [string, React.JSX.Element, string][] => ts.flatMap((t): [string, React.JSX.Element, string][] => [["/", <ThingSheet key={`s${t.k}`} k={t.k} />, t.k], ["/decide", <Decide key={`d${t.k}`} />, t.k]]);

// Of money and health not one word while it is shut, whatever the mark and wherever the thing stands. So every word of theirs
// has its part of life beside it here, and that pair is looked for.
const PRIVATE = /(money|health)[ -](now|week|late|later|aside|cain|wait|ended|pick|risk|hurt|ask|steps|duty)/;
test("while it is shut no page, sheet, label or voice has a word of what isn't marked for it", async () => {
  for (const [path, page, id] of [...PAGES, ...own(also)]) {
    mockLife = { ...LIFE, things: also };
    await show(page, path, id);
    unfold();
    expect([path, id, near(given(), SECRET), near(given(), PRIVATE)]).toEqual([path, id, undefined, undefined]);
  }
  mockLife = LIFE;
  for (const [path, page, id] of [...PAGES, ...own(all)]) {
    await show(page, path, id);
    unfold();
    if (path === "/" && has("read-out")) fireEvent.click(screen.getByTestId("read-out"));
    const said = given();
    expect([path, id, near(said, SECRET), near(said, PRIVATE)]).toEqual([path, id, undefined, undefined]);
  }
  expect(mockSaid).toHaveBeenCalledTimes(1);
  const said = mockSaid.mock.calls[0][0];
  expect([near(said, SECRET), near(said, PRIVATE)]).toEqual([undefined, undefined]);
  expect(said).toContain(SEEN);
}, 60_000);

test("Today, Load, Plan and the house page stay short after it opened, and so does the voice", async () => {
  mockBoard = boardOf([]); // a question of Cain's is another matter: below
  await open();
  for (const [path, page, id] of LISTS) {
    await show(page, path, id);
    unfold();
    if (has("read-out")) fireEvent.click(screen.getByTestId("read-out"));
    expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
    expect(has("thing-acts")).toBe(false);
  }
  const said = mockSaid.mock.calls[0][0];
  expect([near(said, SECRET), near(said, HEALTH)]).toEqual([undefined, undefined]);
});

test("a big project with a cost: while shut nothing says there is one, and open it is drawn whole on Load, and on Today with no amount", async () => {
  mockBoard = boardOf([]);
  const steps = [{ t: `Ask ${WORD}`, s: "done" as const }, { t: `Pay ${NUM}`, s: "now" as const }];
  const big = (k: string) => ({ ...of(k), next: undefined, steps });
  mockLife = { ...LIFE, things: [big("none-home-now"), big("name-money-now"), big("none-health-now"), of("none-money-now")] };
  const kept = () => [...document.querySelectorAll("[data-testid^=big-]")].map((e) => e.getAttribute("data-testid")).sort();
  await show(<Load />, "/load");
  expect([kept(), near(given(), SECRET)]).toEqual([[], undefined]);
  expect([has("big"), screen.getAllByTestId("locked-sums").length]).toEqual([false, 1]);
  const page = given();
  cleanup();
  mockLife = { ...LIFE, things: mockLife!.things.map((t) => ({ ...t, steps: undefined })) };
  await show(<Load />, "/load");
  expect(given()).toBe(page);
  cleanup();
  mockLife = { ...LIFE, things: [big("none-home-now"), big("name-money-now"), big("none-health-now"), of("none-money-now")] };
  await show(<Load />, "/load");
  await open();
  expect(kept()).toEqual(["big-name-money-now", "big-none-home-now"]);
  expect([text("big-none-home-now").replace(/Your part: Bring .*?(?=Next: )/, "|").includes(`Step 2 of 2|Next: Pay ${NUM}`), has("locked-sums"), near(given(), HEALTH)]).toEqual([true, false, undefined]);
  await show(<Today />, "/");
  expect(screen.getAllByTestId("bar")).toHaveLength(1);
  expect([given().includes("Step 2 of 2Due todayTap for the details"), given().includes(NUM), near(given(), HEALTH)]).toEqual([true, false, undefined]);
  act(shut);
  expect([has("bar"), near(given(), SECRET), near(given(), HEALTH)]).toEqual([false, undefined, undefined]);
}, 60_000);

test("Today counts the same on one list, shut and open: what is short still counts", async () => {
  const said = () => given().match(/(\w+ (?:things? needs?|things need)) you/i)?.[1];
  const lists: [Life, Board][] = [[LIFE, mockBoard], [makeLife(mockNow), toBoard(makeFixture(mockNow))], [{ ...LIFE, things: [of("none-money-now"), of("name-health-now"), of("all-home-now")] }, boardOf([])]];
  for (const [life, board] of lists) {
    act(shut);
    [mockLife, mockBoard] = [life, board];
    await show(<Today />, "/");
    // Before the rest is opened it counts only what is in view.
    if (has("more")) {
      const before = text("locked-rows");
      fireEvent.click(screen.getByTestId("more"));
      expect(text("locked-rows")).not.toBe(before);
    }
    const [head, rows] = [said(), screen.queryAllByTestId(/^need-/)];
    expect(head).toMatch(/need/);
    // One button there opens what is locked, and it says how many of the rows it stands under are: all but those that say it all.
    const plain = rows.map((r) => r.dataset.testid!).filter((id) => life.things.some((t) => `need-thing-${t.k}` === id));
    const away = rows.some((r) => r.dataset.testid === "need-ask-locked") && !liveAsks(board).length ? 1 : 0; // it is on Needs you, and no lock opens it here
    const locked = text("locked-rows");
    expect(screen.getAllByTestId("unlock")).toHaveLength(1);
    await open();
    const whole = plain.filter((id) => !isShut(hidden(life.things.find((t) => `need-thing-${t.k}` === id)!))).length;
    expect(locked).toMatch(new RegExp(`^${cap(word(rows.length - whole - away))} of these (is|are) locked`));
    expect([said(), has("locked-rows")]).toEqual([head, false]);
  }
  expect(said()).toMatch(/^Three/);
  // Questions that are only in Discord count the same too.
  mockBoard = { ...boardOf([]), waitingMore: 2, dmLink: "https://discord.com/channels/@me/1" };
  act(shut);
  await show(<Today />, "/");
  expect(said()).toMatch(/^Five/);
  // One row says there are two questions, so it is one of the rows and not two, and none that opening shows.
  fireEvent.click(screen.getByTestId("more"));
  expect([text("need-ask-locked"), screen.getAllByTestId(/^need-/).length]).toEqual(["Cain has two questionsThey are only in Discord.", 4]);
  expect(text("locked-rows")).toMatch(/^Two of these are locked/);
  await open();
  expect(said()).toMatch(/^Five/);
  // Nothing is offered where nothing here can open it, or nothing is locked.
  act(shut);
  mockProve = null;
  await show(<Today />, "/");
  expect([has("locked-rows"), has("unlock")]).toEqual([true, false]);
  [mockLife, mockBoard] = [{ ...LIFE, things: [of("all-home-now")] }, boardOf([])];
  await show(<Today />, "/");
  expect(has("locked-rows")).toBe(false);
});
test("where all there is to read is in sight and no tap is taken yet, the way to open it is there and says what for", async () => {
  const bare = (k: string, over: Partial<Thing> = {}): Thing => ({ k, t: `Gate ${k}`, a: "home", who: "me", when: "now", by: "2027-01-05", shows: "name", ...over });
  const pages = [["/", <Today key="t" />], ["/plan", <Plan key="p" />], ["/house", <House key="h" />], ["/cain", <Cain key="c" />]] as const;
  mockBoard = boardOf([]);
  for (const [path, page] of pages) for (const [things, said] of [
    [[bare("1")], /^One of these is locked/],
    [[bare("1"), bare("2")], /^Two of these are locked/],
    [[bare("1"), bare("2", { about: "More" })], /^Two of these are locked/], // the same: that one holds more is not told
    [[bare("1", { shows: "all" })], null],
  ] as const) {
    act(shut);
    mockLife = { ...LIFE, duties: [], things: [...things] };
    await show(page, path);
    expect([path, screen.queryByTestId("locked-rows")?.textContent ?? null, has("unlock")]).toEqual([path, said && expect.stringMatching(said), !!said]);
    await open();
    expect([path, has("locked-rows")]).toEqual([path, false]);
  }
});
test("Today counts the same shut and open once a short thing is done: its own tap is what takes it off", async () => {
  const said = () => given().match(/(\w+ (?:things? needs?|things need)) you/i)?.[1];
  const life = { ...LIFE, things: [of("none-money-now"), of("name-health-now"), of("all-home-now")] }, at = mockNow.getTime();
  [mockLife, mockBoard] = [life, boardOf([])];
  const now = { ...ACTS_OFF, on: true, now: at, today: "2027-01-05" };
  const counts = async (all: readonly Kept[]) => {
    taps = { ...now, all };
    act(shut);
    await show(<Today />, "/");
    const closed = said();
    await open();
    return [closed, said()];
  };
  expect(await counts([])).toEqual([expect.stringMatching(/^Three/), expect.stringMatching(/^Three/)]);
  const one: Kept = { ...tapOn(of("none-money-now")), on: { act: "done" }, set: at, at };
  expect(await counts([one])).toEqual([expect.stringMatching(/^Three/), expect.stringMatching(/^Three/)]);
  expect(await counts([{ ...one, state: "applied", heard: at, made: life.made }])).toEqual([expect.stringMatching(/^Two/), expect.stringMatching(/^Two/)]);
});
test("Plan leaves a health name out of his calendar's titles though the list it draws has none, shut or open", async () => {
  const days = sampleDays(mockNow);
  const [a, b] = days.events.filter((e) => e.c !== "drive" && e.s.startsWith("2027-01-06"));
  mockDays = { ...days, events: days.events.map((e) => (e === a ? { ...e, t: `Go to ${of("none-health-now").t} at 9` } : e === b ? { ...e, t: "Bring the made-up hay" } : e)) };
  for (const lock of ["shut", "open"]) {
    if (lock === "open") await open();
    await show(<Plan key={lock} />, "/plan");
    fireEvent.click(screen.getByTestId("day-2027-01-06"));
    expect(text("day")).toContain("Something private");
    expect(text("day")).toContain("Bring the made-up hay");
    expect(near(given(), new RegExp(of("none-health-now").t, "i"))).toBeUndefined();
  }
  mockDays = null;
});

test("the pages that ask for the whole have it while it is open, and lose it again", async () => {
  const pages = [...PAGES.filter(([path]) => !LISTS.some((l) => l[0] === path)), ...own([of("none-home-now"), of("name-money-pick"), of("none-home-pick")])];
  for (const [path, page, id] of pages) {
    await open();
    await show(page, path, id);
    expect([path, id, SECRET.test(given())]).toEqual([path, id, true]);
    expect([has("locked-sums"), has("private-ask")]).toEqual([false, false]);
    act(shut);
    await act(async () => {});
    expect([path, id, near(given(), SECRET)]).toEqual([path, id, undefined]);
    if (!has("locked-page") && !/health/.test(id)) expect([path, has("unlock")]).toEqual([path, true]);
  }
}, 60_000);

test("a locked row has no line that says it is locked: each list page says it once, over the one button", async () => {
  mockBoard = boardOf([]);
  for (const [path, page, id] of LISTS.filter(([p]) => p !== "/taps")) {
    act(shut);
    await show(page, path, id);
    unfold();
    expect([path, screen.queryAllByTestId("unlock").length]).toEqual([path, 1]);
    expect([path, given().match(/Open it for|(rest|this|these) (is|are) locked/g)?.length]).toEqual([path, 1]);
    await open();
    expect([path, has("unlock")]).toEqual([path, false]);
  }
  // Nothing locked, nothing said. Health's own row says for itself that it is.
  act(shut);
  mockLife = { ...LIFE, things: [of("all-home-now")], duties: [] };
  await show(<Load />, "/load");
  expect(has("locked-sums")).toBe(false);
}, 60_000);

test("what is seen of each mark, in words he can act on", async () => {
  await show(<Part />, "/part/home", "home");
  unfold();
  const said = given();
  for (const s of ["Something for the house", "Named home now", `Thing ${SEEN} home now`, "The rest is locked", `Job ${SEEN}`]) expect(said).toContain(s);
  // The money page counts nothing it can't show: no cost, and not that there is one.
  await show(<Part />, "/part/money", "money");
  expect(near(given(), /Cost|depends on what/)).toBeUndefined();
  expect(text("locked-sums")).toMatch(/^The rest is locked/);
  await act(async () => void fireEvent.click(screen.getByTestId("unlock")));
  expect(text("choose")).toMatch(/Named money pick.*Thing zebrawood 73915 money pick/);
  expect(text("dated")).toContain(`Cost: ${NUM}`);
  expect(text("costs")).toContain(`Thing ${WORD} ${NUM} home now`);
  // Some of Cain's stand above, so what is left is no second number for what he is moving.
  expect(text("finding-sub")).toMatch(/Cain is moving \w+/);
  expect(text("fold-cain")).toBe("The rest of what Cain is movingShow");
  // One of money's own with no day has its cost there too, and nowhere else on the page.
  unfold();
  expect(text("costs")).toMatch(/Thing zebrawood 73915 money later.*Cost: 73915/);
  expect(document.body.textContent!.split(`Thing ${WORD} ${NUM} money later`)).toHaveLength(2);
  expect(near(given(), HEALTH)).toBeUndefined();
  // With all of them in the fold it gives no number either: the page has said how many.
  mockLife = { ...LIFE, things: [of("all-money-now"), of("all-money-cain")], duties: [] };
  await show(<Part />, "/part/money", "money");
  expect([text("finding-sub").includes("Cain is moving one."), text("fold-cain")]).toEqual([true, "What Cain is movingShow"]);
  // All that is short is set aside or a duty: the page still says so.
  mockLife = { ...LIFE, things: [of("none-money-aside")], duties: [] };
  act(shut);
  await show(<Part />, "/part/money", "money");
  expect(has("locked-sums")).toBe(true);
  for (const [a, job, locked] of [["home", true, true], ["home", false, false], ["money", false, true]] as const) {
    mockLife = { ...LIFE, things: [of(`all-${a}-now`)], duties: job ? LIFE.duties.filter((d) => d.a === a && !d.shows) : [] };
    await show(<Part />, `/part/${a}`, a);
    expect([a, has("locked-sums")]).toEqual([a, locked]); // money's is locked whatever its mark
  }
});

test("a decision not marked for it still has its last safe day on Today, first, shut and open", async () => {
  mockBoard = boardOf([]);
  for (const mark of ["none", "name"])
    for (const by of [undefined, "2027-03-01", "2027-01-06"]) {
      const t = of(`${mark}-home-pick`);
      mockLife = { ...LIFE, things: [of("all-home-pick"), { ...t, when: "later", by, choice: { ...t.choice!, safe: "2027-01-05" } }] };
      for (const go of [shut, () => unlock(async () => true)]) {
        await act(async () => void (await go()));
        await show(<Today />, "/");
        const rows = screen.getAllByTestId(/^need-thing-[a-z-]+$/).map((e) => e.textContent);
        expect([mark, by, rows.length, rows[0]]).toEqual([mark, by, 2, expect.stringContaining(go === shut ? "By today" : "Decide by today")]);
        expect(near(given(), SECRET)).toBeUndefined();
      }
      act(shut);
    }
});
test("the last safe day of a choice is the day said, sorted and counted by on every page, shut and open", async () => {
  mockBoard = boardOf([]);
  const [SAFE, DUE] = ["Decide by tomorrow", { undefined: "", "2027-03-01": "Due March 1", "2027-01-04": "Was guessed for yesterday" }];
  for (const a of ["money", "home"] as const)
    for (const mark of ["none", "name", "all"])
      for (const by of [undefined, "2027-03-01", "2027-01-04"] as const) {
        const [t, bill] = [of(`${mark}-${a}-pick`), of(`all-${a}-week`)];
        const it: Thing = { ...t, when: "later", by, ...(by === "2027-01-04" ? { guess: true as const } : {}), choice: { ...t.choice!, safe: "2027-01-06" } };
        mockLife = { ...LIFE, things: [bill, it], duties: [] };
        for (const go of [shut, () => unlock(async () => true)]) {
          const at = [a, mark, by, go === shut ? "shut" : "open"];
          await act(async () => void (await go()));
          await show(<Today />, "/");
          if (a === "home") expect([at, screen.getAllByTestId(/^need-thing-/).map((e) => [/tomorrow/i.test(e.textContent!), /Decide by/.test(e.textContent!)])]).toEqual([at, [[true, go !== shut || mark === "all"], [false, false]]]);
          else expect([at, has("need-private-money")]).toEqual([at, true]);
          // What is short has only the one day on these.
          const whole = go !== shut || (mark === "all" && a !== "money");
          const plain = /^(?!.*decide by).*tomorrow/i;
          await show(<Load />, "/load");
          expect([at, text(`lane-${a}`).replace(/\u00a0/g, " ")]).toEqual([at, expect.stringMatching(whole ? /decide by tomorrow/i : plain)]);
          await show(<Plan />, "/plan");
          expect([at, text("last-0")]).toEqual([at, whole ? expect.stringMatching(/tomorrow.*To decide|To decide.*tomorrow/i) : expect.stringMatching(/^(?!.*(Decide|choose)).*tomorrow$/i)]);
          await show(<Part />, `/part/${a}`, a);
          // The bill of the 8th is after it, wherever its own day is.
          const rows = screen.getAllByTestId(/^(thing|choose|dated)-/).map((e) => e.textContent!).filter((s) => /Decide by|Due|By /.test(s));
          expect([at, rows[0], rows.length]).toEqual([at, whole ? expect.stringContaining(SAFE) : expect.stringMatching(plain), 2]);
          if (a === "money") expect([at, has("choose")]).toEqual([at, whole]);
          await show(<Decide />, `/decide/${it.k}`, it.k);
          expect([at, /(^|\. )By tomorrow$/.test(text("finding-sub"))]).toEqual([at, !whole]);
          await show(<ThingSheet k={it.k} />, "/", it.k);
          expect([at, text("thing-sheet")]).toEqual([at, expect.stringContaining(whole ? SAFE + DUE[`${by}`] : "By tomorrow")]);
          // Locked it has one day, and nothing tells of another.
          if (!whole && by) expect([at, /March 1|yesterday|\bDue\b/.test(text("thing-sheet"))]).toEqual([at, false]);
        }
        act(shut);
      }
}, 60_000);
test("a thing that isn't whole has one button, that opens it, with a choice in it or not", async () => {
  for (const [path, page, id] of own([of("none-home-now"), of("name-home-now"), of("none-home-pick"), of("name-home-pick")])) {
    if (path === "/decide" && !of(id).choice) continue;
    await show(page, path, id);
    expect([id, screen.getAllByTestId("unlock").length]).toEqual([id, 1]);
    await open();
    expect([id, has("unlock")]).toEqual([id, false]);
    act(shut);
    expect([id, has("unlock")]).toEqual([id, true]);
  }
});

test("a tap on a short row opens the thing's own sheet and asks for the passkey, and there it is whole", async () => {
  mockLife = { ...LIFE, things: [of("none-home-now"), of("name-home-pick")] };
  mockBoard = boardOf([]);
  for (const k of ["none-home-now", "name-home-pick"]) {
    await show(<Today />, "/");
    await act(async () => void fireEvent.click(screen.getByTestId(`need-thing-${k}`)));
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockProve).toHaveBeenCalledTimes(1);
    expect(SECRET.test(text("thing-sheet"))).toBe(true);
    act(shut);
    expect(near(given(), SECRET)).toBeUndefined();
    mockProve!.mockClear();
  }
  // With no passkey here it still says what it is, and stays shut.
  mockProve = null;
  await show(<Today />, "/");
  await act(async () => void fireEvent.click(screen.getByTestId("need-thing-none-home-now")));
  expect(text("thing-sheet")).toMatch(/Something for the house[\s\S]*locked/);
  expect(near(given(), SECRET)).toBeUndefined();
});

// Every button that would send a tap, whatever it stands on.
const BUTTONS = /^(act|gone|pick)-(?!.*-line$)|-undo$|^day-/;
const buttons = () => screen.queryAllByTestId(BUTTONS).map((b) => b.getAttribute("data-testid")!);
test("no button of a tap is on a thing that isn't whole there, and none names one", async () => {
  for (const lock of ["shut", "open"]) {
    for (const [path, page, id] of PAGES) {
      await show(page, path, id);
      if (lock === "open") await open();
      unfold();
      const whole = lock === "open" && /^\/(part|aside)/.test(path);
      const ids = buttons().filter((b) => /(none|name)-(money|home|health)-/.test(b));
      expect([lock, path, id, whole || !ids.length, ids]).toEqual([lock, path, id, true, whole ? ids : []]);
      if (/^\/(load)?$/.test(path)) expect([path, buttons().some((b) => b.includes("all-home-"))]).toEqual([path, true]);
      act(shut);
    }
  }
}, 60_000);
test("a thing's own sheet and page have its buttons only while it is whole, and one left over is asked again at the tap", async () => {
  for (const t of all.filter((t) => !t.end && t.who === "me")) {
    for (const [path, page, id] of own([t])) {
      await show(page, path, id);
      const whole = t.shows === "all" && !["health", "money"].includes(t.a);
      // The line under every page is about the last tap, not about this thing.
      const its = () => buttons().filter((b) => !b.startsWith("tap-bar")).length > 0;
      expect([path, id, its()]).toEqual([path, id, whole]);
      await open();
      expect([path, id, its()]).toEqual([path, id, true]);
      act(shut);
      expect([path, id, its()]).toEqual([path, id, whole]);
    }
  }
}, 60_000);
test("no page, sheet or question draws a button of a tap when the list doesn't say taps are taken, shut or open", async () => {
  for (const lock of ["shut", "open"]) {
    let drawn = 0;
    for (const on of [true, false]) {
      taps = { ...actsOf(...all.map((t) => t)), on };
      for (const [path, page, id] of [...PAGES, ...own(all), ["/taps", <Taps key="t" />, ""] as (typeof PAGES)[number]]) {
        await show(page, path, id);
        if (lock === "open") await open();
        unfold();
        // Plan's own days are named as the days of "Ask me later" are, and only choose what Plan shows.
        const found = buttons().filter((b) => path !== "/plan" || !b.startsWith("day-"));
        if (on) drawn += found.length;
        else expect([lock, path, id, found]).toEqual([lock, path, id, []]);
        act(shut);
      }
    }
    expect(drawn).toBeGreaterThan(5);
  }
}, 300_000);
test("while shut nothing says a thing that is held back was tapped: no waiting line, refusal, undo, notice or what he said to it", async () => {
  // The choices have no last day near, or "none of these" would be over and say nothing anyway.
  const things = all.map((t): Thing => (t.choice ? { ...t, by: undefined, choice: { ...t.choice, safe: "2027-02-01" } } : t));
  mockLife = { ...LIFE, things };
  const back = things.filter((t) => t.a !== "home" || t.shows !== "all"), now = mockNow.getTime(), made = "9999";
  const kinds: ((t: Thing) => Partial<Kept>)[] = [
    () => ({ state: "waiting", sends: [] }),
    () => ({ state: "refused", why: "It changed since you looked" }),
    (t) => ({ state: "applied", made, heard: now, on: t.choice ? { act: "pick", pick: "none" } : { act: "later", day: "2027-01-06" } }),
  ];
  for (const kind of kinds) {
    const its = back.map((t): Kept => ({ ...tapOn(t), id: t.k, at: now, ...kind(t) }));
    taps = { ...actsOf(), all: its, fail: [{ kind: "tap", thing: back[0] }], trouble: { unread: ["x"], unsaved: its.map((r) => r.id) } };
    for (const [path, page, id] of [...PAGES, ...own(back), ["/taps", <Taps key="t" />, ""] as (typeof PAGES)[number]]) {
      await show(page, path, id);
      unfold();
      const undo = buttons().filter((b) => /undo/.test(b));
      // That one couldn't be written down is said, as any press that did nothing, and names nothing.
      expect([path, id, given().replaceAll(NOT_KEPT, "").match(/sending|still trying|changed since|put off\.|none of these|couldn't save|can't save|can't be read|tapped/i)?.[0], undo]).toEqual([path, id, undefined, []]);
      expect([path, id, ["tap-bar-undo", "tap-bar-all", "tap-trouble", "tap-0", "taps"].filter(has)]).toEqual([path, id, []]);
    }
  }
}, 300_000);
test("a question he said none of these to isn't counted or shown as his, and comes back to him when he undoes it", async () => {
  const asked = of("all-home-pick"), it: Thing = { ...asked, by: undefined, choice: { ...asked.choice!, safe: "2027-02-01" } };
  mockLife = { ...LIFE, things: [it] };
  mockBoard = boardOf([]);
  const none = { ...tapOn(it), on: { act: "pick", pick: "none" } } as Kept;
  const rows = async (...list: Kept[]) => {
    taps = { ...actsOf(), all: list };
    await show(<Today />, "/");
    return has("need-thing-all-home-pick");
  };
  expect([await rows(), await rows(none), await rows({ ...none, state: "waiting" })]).toEqual([true, false, true]);
  expect(await rows({ ...none, id: "u", on: { act: "undo", undoes: none.done! } }, none)).toBe(true);
});
test("the line under a page and the list of taps name each only as its mark allows, and none that is held back while shut", async () => {
  const name = { none: { money: "Something about money", home: "Something for the house", health: "Something private" }, name: null, all: null };
  for (const t of all) {
    const mark = t.shows ?? "none", said = mark === "none" || t.a === "health" ? name.none[t.a as (typeof PARTS)[number]] : t.t;
    taps = actsOf(t);
    for (const lock of ["shut", "open"]) {
      for (const [path, page] of [["/load", <i key="i" />], ["/taps", <Taps key="t" />]] as const) {
        await show(page, path);
        if (lock === "open") await open();
        const gone = lock === "shut" && (t.a !== "home" || mark !== "all");
        const now = given();
        expect([t.k, lock, path, near(now, SECRET), now.includes(said)]).toEqual([t.k, lock, path, undefined, !gone]);
        if (gone) expect([t.k, path, near(now, PRIVATE), has("tap-bar"), has("tap-0")]).toEqual([t.k, path, undefined, false, false]);
        else expect([t.k, lock, path, buttons().length]).toEqual([t.k, lock, path, mark === "all" && t.a !== "health" ? 1 : 0]);
        act(shut);
      }
    }
  }
  // One that couldn't be kept or read is said with no name at all.
  taps = { ...actsOf(of("none-home-now")), fail: [{ kind: "tap", thing: of("none-home-now") }], trouble: { unread: ["x"], unsaved: [] } };
  await show(<i />, "/load");
  expect([has("tap-trouble"), screen.getByTestId("tap-bar").textContent, near(given(), SECRET)]).toEqual([false, NOT_KEPT, undefined]);
  await open();
  expect([has("tap-trouble"), near(given(), SECRET)]).toEqual([true, undefined]);
}, 60_000);

describe("Cain's questions while it is shut", () => {
  const PAGES_OF: [string, React.JSX.Element, string][] = [["/cain", <Cain key="c" />, "private-ask"], ["/needs-you", <NeedsYou key="n" />, "private-ask"], ["/question", <Question key="q" />, "private-ask"], ["/", <Today key="t" />, "need-ask-locked"]];
  // As a stranger would try it: a thing marked "all" with the same words and answers, the same question twice, one with no
  // item behind it, one the board has under another part, one only answered in Discord.
  const twins = [good, { ...good, link: `https://discord.com/channels/@me/100000000000000001/${card(9)}`, offer: { ...good.offer!, card: card(9) } }];
  const lone = { ...good, offer: undefined };
  const marked = { ...LIFE, things: all.filter((t) => t.shows === "all") }; // so what is found of a secret is a question's
  test("not one is read or answered, whatever stands on the list: only how many there are", async () => {
    mockLife = marked;
    taps = { ...actsOf(), all: [] }; // a tap on a thing marked "all" may be named under any page
    for (const [waiting, state, line] of [
      [[good, ...bad, priv], "open", /Cain(?: has|'s) six questions/],
      [[good], "open", /Cain(?: has a|'s) question/],
      [[good], "off", /Cain(?: has a|'s) question/],
      [twins, "open", /Cain(?: has|'s) two questions/],
      [[lone], "open", /Cain(?: has a|'s) question/],
    ] as const) {
      [mockState, mockBoard, mockIds] = [state, boardOf([...waiting]), waiting.map(askId)];
      for (const [path, page, id] of PAGES_OF) {
        await show(page, path);
        unfold();
        expect(told(id)).toMatch(line);
        expect([path, near(given(), SECRET), document.body.innerHTML.includes(card(1))]).toEqual([path, undefined, false]);
        expect([path, screen.queryAllByRole("button").filter((b) => /choice|answer-clear/.test(b.dataset.testid ?? "")).length]).toEqual([path, 0]);
        // The pages with his list have the thing's own row, by the thing's own mark. The question's own page has none of its words.
        if (path === "/question") expect([path, near(given(), new RegExp(SEEN))]).toEqual([path, undefined]);
        else if (path === "/") expect(screen.getAllByTestId(/^need-ask-/)).toHaveLength(1);
      }
    }
  });
  test("open, each is read and answered, the same on Today", async () => {
    await open();
    for (const [path, page] of PAGES_OF) {
      // One with an amount has no answers on Today: it leads to Needs you.
      const ask = path === "/" ? good : bad[0];
      [mockBoard, mockIds] = [boardOf([ask]), [askId(ask)]];
      mockChoose.mockClear();
      await show(page, path);
      unfold();
      expect([path, given().includes(ask.text)]).toEqual([path, true]);
      fireEvent.click(screen.getAllByRole("button").filter((b) => /-choice-0$/.test(b.dataset.testid ?? ""))[0]);
      expect([path, mockChoose.mock.calls]).toEqual([path, [[ask, 0]]]);
    }
  });
  test("a thing and a question in the same words are two rows, shut and open: neither takes the other's place", async () => {
    mockLife = { ...LIFE, things: [of("all-home-pick")] };
    mockBoard = boardOf([good]);
    for (const go of [null, open]) {
      await go?.();
      await show(<Today />, "/");
      expect([has("need-thing-all-home-pick"), screen.getAllByTestId(/^need-ask-[a-z0-9]+$/).length]).toEqual([true, 1]);
      expect(text("need-thing-all-home-pick")).toContain("tomorrow");
    }
  });
  test("several are said to open, and one thing or one question does", async () => {
    for (const n of [1, 2]) {
      await show(<LockedAsks rows={bad.slice(0, n)} />, "/cain");
      expect([n, /opens them for today\./.test(text("private-ask")!), /opens it for today\./.test(text("private-ask")!)]).toEqual([n, n > 1, n === 1]);
    }
    await show(<LockedRest />, "/");
    expect(text("locked-sums")).toContain("opens it for today.");
    // The other two ways it can stand.
    for (const [many, it] of [[true, /^They didn't|they stay locked/], [false, /^It didn't|it stays locked/]] as const)
      for (const w of [lockWords("failed", "ready", true, many), lockWords("shut", "off", false, many), lockWords("shut", "none", false, many)]) expect(w).toMatch(it);
  });
  test("a row's own buttons hold to that by themselves, whatever page draws them", async () => {
    taps = ACTS_OFF;
    for (const r of [good, ...bad, priv]) {
      await show(<RowAnswer row={r} now={mockNow} />, "/");
      expect(screen.queryAllByRole("button")).toHaveLength(0);
    }
    const all = <AnswerBlock rows={bad} results={[]} now={mockNow} clear />;
    await show(all, "/");
    expect(has("answer-clear")).toBe(false);
    await open();
    await show(all, "/");
    expect(has("answer-clear")).toBe(true);
  });
  test("Today counts them as the one line they are", async () => {
    [mockLife, mockBoard] = [{ ...LIFE, things: [] }, boardOf([good, ...bad])];
    await show(<Today />, "/");
    expect([screen.getAllByTestId(/^need-/).filter((e) => e.dataset.testid !== "needs-head").map((e) => e.dataset.testid), has("more")]).toEqual([["need-ask-locked"], false]);
    await open();
    await show(<Today />, "/");
    expect(has("more")).toBe(true);
  });
  test("a button left from while it was open does nothing, and no line clears one that can't be read", async () => {
    mockLife = marked;
    for (const [path, page] of PAGES_OF) {
      const asks = path === "/" ? [good, ...bad] : bad;
      [mockBoard, mockIds] = [boardOf(asks), asks.map(askId)];
      await open();
      await show(page, path);
      unfold();
      const held = screen.getAllByRole("button").filter((b) => /-choice-\d$|^answer-clear-/.test(b.dataset.testid ?? ""));
      expect([path, held.length > 0]).toEqual([path, true]);
      // Shut, and tapped before the page is drawn again.
      act(() => (shut(), held.forEach((b) => b.click())));
      await act(async () => {});
      expect([path, mockChoose.mock.calls.length, mockClear.mock.calls.length]).toEqual([path, 0, 0]);
      expect([path, has("answer-clear"), near(given(), SECRET)]).toEqual([path, false, undefined]);
    }
  });
  test("an answer whose question has left says only how it went, in the page's own words, until it is open", async () => {
    const sent = (n: number, q: Row): Pending => ({ nonce: String(n).repeat(32), card: card(n), text: q.text, label: `Wide ${NUM}`, sent: mockNow.toISOString(), state: "sent" });
    mockLife = marked;
    mockBoard = { ...boardOf([]), answers: [{ nonce: "3".repeat(32), state: "refused", why: `Over ${NUM}, ${WORD}` }] };
    mockPending = [sent(1, good), sent(2, bad[0]), sent(3, good)];
    for (const [path, page] of [PAGES_OF[0], PAGES_OF[1], PAGES_OF[3]]) {
      await show(page, path);
      expect([path, ...[1, 2, 3].map((n) => text(`answered-${card(n)}`))]).toEqual([path, ...["Sent, waiting for home since 9:00 AM", "Sent, waiting for home since 9:00 AM", "It wasn't taken."].map((l) => `An answer of yours${l}`)]);
      expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
      await open();
      expect([path, text(`answered-${card(2)}`).includes(NUM), text(`answered-${card(3)}`).includes(WORD)]).toEqual([path, true, true]);
      act(shut);
    }
  });
  test("how such an answer went is said whole, in the app's own words alone", async () => {
    const p = { nonce: "1".repeat(32), card: card(2), text: bad[0].text, label: `Wide ${NUM}`, sent: mockNow.toISOString(), state: "sent" } as const;
    const ago = (min: number) => new Date(mockNow.getTime() - min * 60_000).toISOString();
    const why = `Not for ${NUM} of ${WORD}`;
    mockLife = marked;
    for (const [over, state, line] of [
      [{}, "applied", "Done"],
      [{}, "refused", "It wasn't taken."],
      [{}, "expired", "It ran out of time."],
      [{ state: "sending" }, null, "Sent"],
      [{ sent: ago(4) }, null, "Home hasn't picked this up. Sent at 8:56 AM."],
      [{ sent: ago(16) }, null, "No word from home on it. Check Discord before you answer again."],
      [{ unconfirmed: true }, null, "Not confirmed yet. Checking with home."],
      [{ unconfirmed: true, sent: ago(4) }, null, "No word from home, so it may not have gone. You can answer again, but if it did go, home keeps that first answer."],
    ] as const) {
      mockPending = [{ ...p, ...over }];
      mockBoard = { ...boardOf([]), answers: state ? [{ nonce: p.nonce, state, why }] : [] };
      await show(<NeedsYou />, "/needs-you");
      expect(text(`answered-${card(2)}`)).toBe(`An answer of yours${line}`);
      expect(near(given(), SECRET)).toBeUndefined();
    }
    mockBoard = { ...boardOf([]), answers: [{ nonce: p.nonce, state: "refused", why }] };
    await show(<NeedsYou />, "/needs-you");
    await open();
    expect(text(`answered-${card(2)}`)).toContain(why);
  });
  test("a new device can be set up on Cain's page with no question there, once and only while it is shut", async () => {
    mockLife = { ...LIFE, things: [] };
    for (const phase of ["none", "ready", "off"] as const) {
      [mockPhase, mockProve, mockBoard, mockIds] = [phase, phase === "ready" ? jest.fn(async () => true) : null, boardOf([]), []];
      await show(<Cain />, "/cain");
      expect([phase, screen.queryAllByTestId("answer-setup-go").length, has("private-ask")]).toEqual([phase, phase === "none" ? 1 : 0, false]);
    }
  });
  test("where it can't be opened, the way to them is Discord, and what sets the device up is there", async () => {
    [mockProve, mockPhase, mockLife] = [null, "none", { ...LIFE, things: [] }];
    const link = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const alone = row(7, `Ship ${WORD}?`, null); // no answers here: it is only in Discord
    const older = toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).map((i) => ({ ...i, title: WORD }));
    const dm = "https://discord.com/channels/@me/100000000000000001";
    for (const [waiting, items, to] of [
      [[alone], [], alone.link],
      [bad, [], dm],
      [[alone], older, dm], // two of them on Needs you, so not the one's own message
      [[], older, "https://discord.com/channels/@me"], // on the older list alone: no message of theirs is known
    ] as const) {
      [mockBoard, mockIds] = [boardOf([...waiting], [...items]), waiting.map(askId)];
      for (const [path, page] of PAGES_OF.filter((p) => p[0] !== "/question" || !items.length)) {
        mockState = path === "/" ? "open" : "off"; // the older list is his own list's place where this device has none
        await show(page, path);
        expect([path, has("answer-setup-go"), near(given(), SECRET)]).toEqual([path, path !== "/" || !items.length || !!waiting.length, undefined]);
        if (path === "/") continue; // its one row leads to the page that has the way
        link.mockClear();
        // Cain's page has only the questions: with none, no way to them.
        const here = path === "/cain" && items.length ? (waiting.length ? alone.link : null) : to;
        if (here) fireEvent.click(screen.getByTestId("locked-discord"));
        expect([path, has("locked-discord"), link.mock.calls]).toEqual([path, !!here, here ? [[here]] : []]);
      }
    }
    // One that doesn't open is said, with the way there to copy.
    link.mockRejectedValue(new Error("no"));
    mockBoard = boardOf(bad);
    await show(<NeedsYou />, "/needs-you");
    expect(has("locked-failed")).toBe(false);
    await act(async () => void fireEvent.click(screen.getByTestId("locked-discord")));
    expect(text("locked-failed")).toContain(dm);
    // With a passkey it is the lock's own button.
    [mockProve, mockPhase] = [jest.fn(async () => true), "ready"];
    await show(<NeedsYou />, "/needs-you");
    expect([has("unlock"), has("locked-discord"), has("answer-setup-go")]).toEqual([true, false, false]);
    link.mockRestore();
  });
  // How many is said once, over one box with the one next step: open them, set the device up, or go to Discord.
  test.each([
    ["ready", "unlock"],
    ["none", "answer-setup-go"],
    ["off", "locked-discord"],
  ] as const)("shut and %s: the page counts them once, and one box has the one button", async (phase, only) => {
    [mockPhase, mockProve, mockLife] = [phase, phase === "ready" ? jest.fn(async () => true) : null, { ...LIFE, things: [] }];
    [mockBoard, mockIds] = [boardOf([good, bad[0]]), [good, bad[0]].map(askId)];
    for (const [path, page] of ASKED) {
      await show(page, path);
      expect([path, text("finding")]).toEqual([path, "Two things need you"]);
      expect([path, given().match(/two questions|Set this device up/gi)?.length]).toEqual([path, phase === "none" ? 2 : 1]);
      const box = screen.getByTestId("private-ask");
      expect(box.textContent).toMatch(/^Cain's two questions are locked/);
      expect([path, box.contains(screen.getByTestId(only)), has("answer-block"), has("show-all")]).toEqual([path, true, false, false]);
      expect([path, ["unlock", "answer-setup-go"].filter(has)]).toEqual([path, only === "locked-discord" ? [] : [only]]);
    }
  });
  test("his to-dos are one row on Cain's page, by their count alone, with no list of his own here, and only a question of Cain's is called one", async () => {
    const mine = toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).map((i) => ({ ...i, id: "T1", title: WORD }));
    const two = [mine[0], { ...mine[0], id: "T2" }];
    for (const [waiting, state, finding] of (["off", "loading"] as const).flatMap((s) => [[[], s, "Cain has no questions."] as const, [[good], s, "Cain has a question."] as const])) {
      [mockLife, mockState, mockBoard, mockIds] = [{ ...LIFE, things: [] }, state, { ...boardOf([...waiting], two), asks: undefined }, waiting.map(askId)];
      for (const go of [null, open]) {
        await show(<Cain />, "/cain");
        await go?.();
        expect([state, text("finding"), text("todos-row")]).toEqual([state, finding, "Your to-dos with Cain2"]);
        expect([state, has("need-T1"), has("show-all"), !go && near(given(), SECRET)]).toEqual([state, false, false, go ? false : undefined]);
      }
      // One of them that Cain asks about stands as a question.
      mockBoard = { ...mockBoard!, asks: { T2: { question: "Which one?", reply: null, replyText: null } as never } };
      await show(<Cain />, "/cain");
      expect([state, has("need-T1"), has("need-T2"), text("todos-row")]).toEqual([state, false, true, "Your to-dos with Cain1"]);
      act(shut);
      // They are all on the page it leads to.
      await show(<NeedsYou />, "/needs-you");
      await open();
      expect([finding, has("need-T1"), has("need-T2")]).toEqual([finding, true, true]);
      act(shut);
    }
  });
  test("those that are only in Discord stay in the count, with the way to all of them", async () => {
    mockLife = { ...LIFE, things: [] };
    mockBoard = { ...boardOf([good, bad[0]]), waitingMore: 3 };
    await show(<Cain />, "/cain");
    expect([told("private-ask"), has("show-all")]).toEqual([expect.stringMatching(/Five things need you.*Two of Cain's questions are locked/), false]);
    // One row on Today for all of them, and their own way once it is open.
    await show(<Today />, "/");
    expect([text("need-ask-locked"), has("more-discord")]).toEqual(["Cain has five questions", false]);
    await open();
    expect([has("need-ask-locked"), has("more-discord")]).toEqual([false, true]);
    fireEvent.click(screen.getByTestId("read-out"));
    expect(mockSaid.mock.calls.at(-1)![0]).toMatch(/Five things need you\. Three of them wait in Discord\. /);
    expect(text("more-discord")).toMatch(/^Three of them wait in Discord\.$/);
    await show(<Cain />, "/cain");
    expect(text("show-all")).toBe("Three of them wait in Discord.");
    act(shut);
    mockBoard = boardOf([good, bad[0]]);
    await show(<Cain />, "/cain");
    expect(has("show-all")).toBe(false);
  });
  test("with only those, the page they are on counts them, has the way out and sets the device up", async () => {
    const link = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const dm = "https://discord.com/channels/@me/100000000000000001";
    mockLife = { ...LIFE, things: [] };
    const alone = { ...row(7, `Ship ${WORD}?`, null) }; // no answers here, so nothing but the lock asks for set-up
    for (const [waiting, more, line, held] of [
      [[], 1, "One thing needs you", "It is in Discord."],
      [[], 2, "Two things need you", "Both are in Discord."],
      [[alone], 1, "Two things need you", "One of them waits in Discord."],
    ] as const) {
      [mockBoard, mockIds] = [{ ...boardOf([...waiting]), waitingMore: more, dmLink: dm }, waiting.map(askId)];
      for (const phase of ["none", "off", "ready"] as const) {
        [mockPhase, mockProve] = [phase, phase === "ready" ? jest.fn(async () => true) : null];
        for (const [path, page] of [["/cain", <Cain key="c" />], ["/needs-you", <NeedsYou key="n" />]] as const) {
          await show(page, path);
          expect([path, text("finding")]).toEqual([path, line]);
          // The way there stands whether or not the lock can be opened, and nothing offers to open it for those alone.
          expect([path, phase, has("answer-setup-go"), has("locked-setup"), has("locked-discord"), has("unlock"), has("wait-more")]).toEqual([path, phase, phase === "none" && !!waiting.length, phase === "none" && !waiting.length, true, phase === "ready" && !!waiting.length, false]);
          expect([path, near(text("private-ask"), /Face ID|passkey|Set this device up once/) !== undefined]).toEqual([path, !!waiting.length]);
          expect(text("private-ask")).toMatch(waiting.length ? /^One of Cain's questions is locked.*One is only in Discord\./ : more > 1 ? /^Cain's two questions are only in Discord\./ : /^Cain's question is only in Discord\./);
          expect(has("show-all")).toBe(false);
          link.mockClear();
          fireEvent.click(screen.getByTestId("locked-discord"));
          expect([path, link.mock.calls]).toEqual([path, [[dm]]]); // never one message's own, which is only one of them
        }
      }
      await open();
      await show(<NeedsYou />, "/needs-you");
      expect([has("private-ask"), text("wait-more")]).toEqual([false, `${held}Open in Discord`]);
      await show(<Cain />, "/cain");
      expect(text("show-all")).toBe(held);
      act(shut);
    }
    link.mockRestore();
  });
  const DM = "https://discord.com/channels/@me/100000000000000001";
  test("with only those on a device not set up there is one box, nothing is called locked, and the set-up is its quiet second way", async () => {
    const setUp = jest.fn();
    mockLife = { ...LIFE, things: [] };
    [mockBoard, mockIds, mockPhase, mockProve] = [{ ...boardOf([]), waitingMore: 2, dmLink: DM }, [], "none", null];
    for (const [path, page] of ASKED) {
      mockSetup = { setUp };
      await show(page, path);
      expect([path, screen.getAllByTestId("private-ask").length, has("answer-setup"), has("locked-count")]).toEqual([path, 1, false, false]);
      expect(document.body.textContent).not.toMatch(/locked/i);
      setUp.mockClear();
      fireEvent.click(screen.getByTestId("locked-setup"));
      expect([path, setUp.mock.calls.length]).toEqual([path, 1]);
      mockSetup = { setUp, error: "It didn't work." };
      await show(page, path);
      expect(text("private-ask")).toContain("It didn't work.");
    }
  });
  test("a set-up that waits for its code hides no count, and its code is in sight with any mix of questions", async () => {
    mockLife = { ...LIFE, things: [] };
    const alone = row(7, `Ship ${WORD}?`, null);
    for (const [waiting, more, count] of [
      [[alone], 1, /One of Cain's questions is locked.*One is only in Discord/],
      [[alone], 0, /Cain's question is locked/],
      [[], 2, /Cain's two questions are only in Discord/],
    ] as const)
      for (const [enrollment, code, said] of [["yours", "123456", /123456/], ["home", null, /Your code shows here/]] as const)
        for (const prove of [null, jest.fn(async () => true)])
          for (const [path, page] of ASKED) {
            [mockBoard, mockIds] = [{ ...boardOf([...waiting]), waitingMore: more, dmLink: DM }, waiting.map(askId)];
            [mockPhase, mockProve, mockSetup] = ["waiting", prove, { enrollment, code }];
            await show(page, path);
            expect([path, enrollment, document.body.textContent]).toEqual([path, enrollment, expect.stringMatching(count)]);
            expect([path, screen.getAllByTestId("answer-setup").length]).toEqual([path, 1]);
            expect(text("answer-setup")).toMatch(said);
          }
    mockSetup = {};
    [mockBoard, mockIds] = [{ ...boardOf([alone]), waitingMore: 1, dmLink: DM }, [askId(alone)]];
    for (const phase of ["loading", "off", "none", "busy", "ready"])
      for (const [path, page] of ASKED) {
        [mockPhase, mockProve] = [phase, phase === "ready" ? jest.fn(async () => true) : null];
        await show(page, path);
        // Before this device's keys are read nothing says a question is locked.
        if (phase === "loading") expect([path, screen.queryByTestId("private-ask")]).toEqual([path, null]);
        else expect([phase, path, text("private-ask")]).toEqual([phase, path, expect.stringMatching(/One of Cain's questions is locked.*One is only in Discord/)]);
      }
  });
  test("with nothing locked, setting the device up is said to be for answering", async () => {
    mockLife = { ...LIFE, things: [] };
    [mockBoard, mockIds, mockPhase, mockProve] = [boardOf([]), [], "none", null];
    await show(<NeedsYou />, "/needs-you");
    expect(document.body.textContent).toContain("Set this device up once to answer here.");
    expect(document.body.textContent).not.toMatch(/locked/);
  });
  test("a question or the rest in Discord that didn't open says so, and the next try clears it", async () => {
    const link = jest.spyOn(Linking, "openURL").mockRejectedValue(new Error("no app"));
    mockLife = { ...LIFE, things: [] };
    [mockBoard, mockIds] = [{ ...boardOf([row(7, "Book the tune-up?", null)]), waitingMore: 1 }, []];
    await open();
    await show(<NeedsYou />, "/needs-you");
    for (const press of screen.getAllByTestId(/^wait-(\d+|more)-open$/)) {
      const id = press.getAttribute("data-testid")!.replace(/open$/, "failed");
      expect(has(id)).toBe(false);
      await act(async () => void fireEvent.click(press));
      expect(text(id)).toMatch(/Discord/);
      link.mockResolvedValueOnce(undefined as never);
      await act(async () => void fireEvent.click(press));
      expect(has(id)).toBe(false);
    }
    expect(screen.getAllByTestId(/^wait-(\d+|more)-open$/).length).toBe(2);
    link.mockRestore();
  });
  test("Today offers no Face ID for those that are only in Discord, and says where they are", async () => {
    const dm = "https://discord.com/channels/@me/100000000000000001";
    mockLife = { ...LIFE, things: [] };
    const tapRow = () => act(async () => void fireEvent.click(screen.getByTestId("need-ask-locked")));
    for (const [waiting, more, line, opens] of [
      [[], 1, "Cain has a questionIt is only in Discord.", false],
      [[], 2, "Cain has two questionsThey are only in Discord.", false],
      [[good], 1, "Cain has two questions", true],
      [[good], 0, "Cain has a question", true],
    ] as const) {
      [mockBoard, mockIds] = [{ ...boardOf([...waiting]), waitingMore: more, dmLink: dm }, waiting.map(askId)];
      await show(<Today />, "/");
      expect([line, text("need-ask-locked"), has("locked-rows"), has("unlock"), near(given(), /Face ID|passkey/) !== undefined]).toEqual([line, line, opens, opens, opens]);
      // The row leads to the page with the way to Discord, and asks for the passkey only when that shows something.
      await tapRow();
      expect([line, mockPush.mock.calls, mockProve!.mock.calls.length]).toEqual([line, [["/needs-you"]], opens ? 1 : 0]);
      act(shut);
      [mockPush, mockProve!].forEach((f) => f.mockClear());
    }
    // With the older list alone, the count is the same shut and open, and what is on Needs you is never said to be only in Discord.
    const mine = { ...toBoard(makeFixture(mockNow)).items.find((i) => i.move === "you")!, id: "T1", title: WORD };
    for (const [items, waiting, more, head, row, afar] of [
      [[mine], [good], 1, "Three things need you", "One to open on Needs you", "One of them waits in Discord."],
      [[mine], [], 1, "Two things need you", "One to open on Needs you", "One of them waits in Discord."],
      [[], [], 1, "One thing needs you", null, "It is in Discord."],
      [[], [], 2, "Two things need you", null, "Both are in Discord."],
    ] as const) {
      [mockState, mockBoard, mockIds] = ["off", { ...boardOf([...waiting], [...items]), asks: undefined, waitingMore: more, dmLink: dm }, waiting.map(askId)];
      act(shut);
      await show(<Today />, "/");
      expect(given()).toContain(head);
      await open();
      expect(given()).toContain(head);
      expect([screen.queryByTestId("need-ask-locked")?.textContent ?? null, text("more-discord")]).toEqual([row, expect.stringContaining(afar)]);
      expect(given()).not.toContain("only in Discord");
      // Shut they are one row, which says the heading's number no second time.
      act(shut);
      await show(<Today />, "/");
      if (row) expect([row, text("need-ask-locked")]).toEqual([row, "Open them on Needs you"]);
    }
    act(shut);
    mockState = "open";
    // Beside a thing that is locked the offer is that thing's alone.
    [mockLife, mockBoard] = [{ ...LIFE, things: [of("none-home-now")] }, { ...boardOf([]), waitingMore: 2, dmLink: dm }];
    await show(<Today />, "/");
    expect([text("locked-rows"), has("unlock")]).toEqual([expect.stringMatching(/^One of these is locked/), true]);
  });
  test("a Face ID that fails or is cancelled leaves the way to Discord, and shows nothing", async () => {
    const link = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    const dm = "https://discord.com/channels/@me/100000000000000001";
    mockLife = { ...LIFE, things: [] };
    mockProve = jest.fn(async () => false);
    const one = { ...row(7, `Ship ${WORD}?`, ["Ship it"]) };
    for (const waiting of [[one], []]) {
      [mockBoard, mockIds] = [{ ...boardOf(waiting), waitingMore: 2, dmLink: dm }, waiting.map(askId)];
      for (const [path, page] of [["/cain", <Cain key="c" />], ["/needs-you", <NeedsYou key="n" />]] as const) {
        act(shut);
        await show(page, path);
        if (waiting.length) await act(async () => void fireEvent.click(screen.getByTestId("unlock")));
        else await act(async () => void (await unlock(async () => false)));
        expect(text("private-ask")).toContain(waiting.length ? "It didn't open, so it is still locked. Two are only in Discord." : "Cain's two questions are only in Discord.");
        link.mockClear();
        fireEvent.click(screen.getByTestId("locked-discord"));
        expect([path, link.mock.calls]).toEqual([path, [[dm]]]);
        expect([path, near(given(), SECRET), near(given(), /Ship it/)]).toEqual([path, undefined, undefined]);
      }
    }
    link.mockRestore();
  });
  test("read out never says a question's words, one about his health either, shut or open", async () => {
    const asks = [row(1, "Should Cain move the blood test?", ["Move it", "Keep it"]), row(2, `Ship ${WORD}?`, null)];
    mockLife = { ...LIFE, things: [] };
    for (const waiting of [asks.slice(0, 1), asks]) {
      [mockBoard, mockIds] = [boardOf(waiting), waiting.map(askId)];
      for (const go of [null, open]) {
        await go?.();
        await show(<Today />, "/");
        mockSaid.mockClear();
        fireEvent.click(screen.getByTestId("read-out"));
        // Open, they are on the screen: opening is the proof. The voice is for anyone in the room.
        expect(waiting.map((r) => given().includes(r.text))).toEqual(waiting.map(() => !!go));
        const said = mockSaid.mock.calls[0][0] as string;
        expect(said).toMatch(go ? /A question from Cain\./ : /Cain has (a question|two questions)\./);
        expect(waiting.flatMap((r) => [r.text, "blood", "Move it", WORD]).filter((w) => said.includes(w))).toEqual([]);
      }
      act(shut);
    }
  });
  test("Today counts as locked only what opening it shows: not the older list, which it can't read here", async () => {
    mockState = "off";
    const items = toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).flatMap((i) => ["a1", "a2"].map((id) => ({ ...i, id, title: WORD })));
    for (const [waiting, said] of [[[good, bad[0]], "One of these is locked"], [[], null]] as const) {
      mockBoard = boardOf([...waiting], items);
      await show(<Today />, "/");
      expect([text("need-ask-locked"), screen.queryByTestId("locked-rows")?.textContent ?? null]).toEqual(["Open them on Needs you", said && expect.stringContaining(said)]);
      await open();
      expect(text("need-ask-locked")).toBe(waiting.length ? "Two to open on Needs you" : "Open them on Needs you"); // still there, and still not readable here
      act(shut);
    }
  });
  test("what waits on the older list has no mark, so it is only counted", async () => {
    mockState = "off";
    mockBoard = { ...boardOf([]), items: toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).map((i) => ({ ...i, title: WORD, status: NUM, waits: WORD })) };
    for (const [path, page, id] of PAGES_OF.filter((p) => p[0] !== "/question" && p[0] !== "/")) {
      await show(page, path);
      expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
      const cain = path === "/cain";
      if (cain) expect([text("todos-row"), has(id)]).toEqual(["Your to-dos with Cain1", false]);
      else expect(told(id)).toMatch(/One thing needs you/);
      await open();
      expect([path, SECRET.test(given())]).toEqual([path, !cain]);
      act(shut);
    }
  });
});
