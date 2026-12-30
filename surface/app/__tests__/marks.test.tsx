import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { momentOf, type DaysAhead } from "../../shared/calendar";
import type { Choice, Life, Thing } from "../../shared/life";
import type { Pending } from "../src/answers";
import { makeFixture, sampleDays } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { askId } from "../src/model";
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
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn(), dismissTo: jest.fn(), canGoBack: () => true, back: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ id: mockId, k: mockK, at: "1" }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
let mockBoard: Board;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
let mockLife: Life;
let mockState = "open";
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => ({ ...jest.requireActual("../src/life-live").LIFE_OFF, state: mockState, body: mockState === "open" ? mockLife : null }) }));
let mockPending: Pending[] = [];
let mockProve: jest.Mock | null = jest.fn();
let mockPhase = "ready";
const mockChoose = jest.fn();
const mockClear = jest.fn();
jest.mock("../src/answering", () => ({ ...jest.requireActual("../src/answering"), useAnswering: () => ({ ...jest.requireActual("../src/answering").ANSWERING_OFF, phase: mockPhase, prove: mockProve, pending: mockPending, choose: mockChoose, clear: mockClear }) }));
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
import Taps from "../src/app/taps";
import { TapBar } from "../src/components/Acts";
import { RowAnswer } from "../src/components/Answer";
import { TapTrouble } from "../src/components/TapTrouble";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider } from "../src/sheet";
import { hidden, isBlind } from "../src/sums";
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
const choice = (s: string, cost?: string): Choice => ({ q: `Which ${s}?`, opts: [{ t: `Wide ${s}`, good: `Good ${s}`, bad: `Bad ${s}`, crowds: `Out ${s}`, time: `Days ${s}`, ...(cost ? { cost } : {}) }, { t: `Slim ${s}`, ...(cost ? { cost } : {}) }], pick: 0, why: `As ${s}`, lacks: [`If ${s}`] });
const words = (s: string, cost?: string) => ({ about: `Said ${s}`, next: `Send ${s}`, mine: `Bring ${s}`, can: `Order ${s}`, time: `Days ${s}`, ends: `Sent ${s}`, from: `A note on ${s}`, ...(cost ? { cost } : {}) });
const PARTS = ["money", "home", "health"] as const;
const all: Thing[] = PARTS.flatMap((a) =>
  Object.entries(PLACES).flatMap(([place, over]) =>
    (["none", "name", "all"] as const).map((mark): Thing => {
      const s = mark === "all" ? `${SEEN} ${a} ${place}` : `${WORD} ${NUM} ${a} ${place}${mark === "name" ? " too" : ""}`;
      const cost = mark === "all" ? undefined : NUM;
      return { k: `${mark}-${a}-${place}`, a, t: mark === "name" ? `Named ${a} ${place}` : `Thing ${s}`, who: "me", when: "week", ...over, ...words(s, cost), ...(over.who === "wait" ? { whom: `Shop ${s}` } : {}), ...(place === "pick" ? { choice: choice(s, cost) } : {}), ...(mark === "none" ? {} : { shows: mark }) };
    }),
  ),
);
const of = (k: string) => all.find((t) => t.k === k)!;
const LIFE: Life = {
  v: 1, made: momentOf(mockNow.getTime()), tz: "UTC", more: 0, things: all,
  duties: PARTS.flatMap((a) => [{ a, t: `Job ${WORD}`, how: `${NUM} a month` }, { a, t: `Job ${SEEN}`, how: "Daily", shows: "all" as const }]),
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
const HEALTH = /health (now|week|late|later|aside|cain|wait|ended|pick)/;
const boardOf = (waiting: Row[], items: Board["items"] = []): Board => ({ ...toBoard({ ...makeFixture(mockNow), waiting }), items, answers: [], devices: [] });
beforeEach(() => {
  mockLife = LIFE;
  mockState = "open";
  mockBoard = boardOf([good, ...bad, priv]);
  mockIds = [good, ...bad, priv].map(askId);
  mockPending = [];
  taps = actsOf(...all);
  mockPhase = "ready";
  mockProve = jest.fn(async () => true);
  for (const f of [mockChoose, mockClear, mockSaid, mockPush, mockTap]) f.mockClear();
});
afterEach(() => (cleanup(), act(shut)));

// His taps: the App takes them, and one was made on each thing there is, a pick on each with a choice. What it refuses is in
// acts-live.test.tsx; here it is what a page draws and says.
const tapOn = (t: Thing, n = 0): Kept => ({ id: t.k, n, thing: t, on: t.choice ? { act: "pick", pick: "0" } : { act: "later", day: "2027-02-01" }, at: mockNow.getTime() - 1000, set: 0, next: 0, late: 0, heard: mockNow.getTime(), made: "2027-01-04T00:00:00Z", done: `x${t.k}`, state: "applied", sends: [{ m: "m", at: 1, t: "t" }] }) as Kept;
const mockTap = jest.fn();
const actsOf = (...ts: readonly Thing[]): Acts => ({ ...ACTS_OFF, on: true, now: mockNow.getTime(), today: "2027-01-05", all: ts.map(tapOn), held: () => false, short: (r) => isBlind(hidden(r.thing)), tap: mockTap, undo: mockTap });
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

const LISTS: [string, React.JSX.Element, string][] = [["/", <Today key="t" />, ""], ["/load", <Load key="l" />, ""], ["/house", <House key="h" />, ""], ["/plan", <Plan key="p" />, ""], ["/taps", <Taps key="x" />, ""]];
const PAGES: [string, React.JSX.Element, string][] = [
  ...LISTS,
  ...["money", "home", "health"].map((id): [string, React.JSX.Element, string] => [`/part/${id}`, <Part key={`p${id}`} />, id]),
  ...["money", "home", "health", "all"].map((id): [string, React.JSX.Element, string] => [`/aside/${id}`, <Aside key={`a${id}`} />, id]),
  ["/cain", <Cain key="c" />, ""], ["/needs-you", <NeedsYou key="n" />, ""], ["/question", <Question key="q" />, ""],
];
const own = (ts: readonly Thing[]): [string, React.JSX.Element, string][] => ts.flatMap((t): [string, React.JSX.Element, string][] => [["/", <ThingSheet key={`s${t.k}`} k={t.k} />, t.k], ["/decide", <Decide key={`d${t.k}`} />, t.k]]);

test("while it is shut no page, sheet, label or voice has a word of what isn't marked for it", async () => {
  for (const [path, page, id] of [...PAGES, ...own(all)]) {
    await show(page, path, id);
    unfold();
    if (path === "/" && has("read-out")) fireEvent.click(screen.getByTestId("read-out"));
    const said = given();
    expect([path, id, near(said, SECRET), near(said, HEALTH)]).toEqual([path, id, undefined, undefined]);
  }
  expect(mockSaid).toHaveBeenCalledTimes(1);
  const said = mockSaid.mock.calls[0][0];
  expect([near(said, SECRET), near(said, HEALTH)]).toEqual([undefined, undefined]);
  expect(said).toContain(SEEN);
}, 60_000);

test("Today, Load, Plan and the house page stay short after it opened, and so does the voice", async () => {
  await open();
  for (const [path, page, id] of LISTS) {
    await show(page, path, id);
    unfold();
    if (has("read-out")) fireEvent.click(screen.getByTestId("read-out"));
    expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
    if (path !== "/taps") expect(given()).toContain("Open it for the rest");
    if (path === "/") expect(text("need-ask-locked")).toContain("Cain has five questions");
    expect(has("thing-acts")).toBe(false);
  }
  const said = mockSaid.mock.calls[0][0];
  expect([near(said, SECRET), near(said, HEALTH)]).toEqual([undefined, undefined]);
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
});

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
  // One of money's own with no day has its cost there too, and nowhere else on the page.
  unfold();
  expect(text("costs")).toMatch(/Thing zebrawood 73915 money later.*Cost: 73915/);
  expect(document.body.textContent!.split(`Thing ${WORD} ${NUM} money later`)).toHaveLength(2);
  expect(near(given(), HEALTH)).toBeUndefined();
  // All that is short is set aside or a duty: the page still says so.
  mockLife = { ...LIFE, things: [of("none-money-aside")], duties: [] };
  act(shut);
  await show(<Part />, "/part/money", "money");
  expect(has("locked-sums")).toBe(true);
  mockLife = { ...LIFE, things: [of("all-money-now")], duties: [LIFE.duties[0]] };
  await show(<Part />, "/part/money", "money");
  expect(has("locked-sums")).toBe(true);
  mockLife = { ...LIFE, things: [of("all-money-now")], duties: [] };
  await show(<Part />, "/part/money", "money");
  expect(has("locked-sums")).toBe(false);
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
        expect([mark, by, rows.length, rows[0]]).toEqual([mark, by, 2, expect.stringContaining("Decide by today")]);
        expect(near(given(), SECRET)).toBeUndefined();
      }
      act(shut);
    }
});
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
      const whole = t.shows === "all" && t.a !== "health";
      expect([path, id, buttons().length > 0]).toEqual([path, id, whole]);
      await open();
      expect([path, id, buttons().length > 0]).toEqual([path, id, true]);
      act(shut);
      expect([path, id, buttons().length > 0]).toEqual([path, id, whole]);
    }
  }
}, 60_000);
test("the line under a page and the list of taps name each only as its mark allows, and health not at all while shut", async () => {
  const name = { none: { money: "Something about money", home: "Something for the house", health: "Something private" }, name: null, all: null };
  for (const t of all) {
    const mark = t.shows ?? "none", said = mark === "none" ? name.none[t.a as (typeof PARTS)[number]] : t.t;
    taps = actsOf(t);
    for (const lock of ["shut", "open"]) {
      for (const [path, page] of [["/load", <i key="i" />], ["/taps", <Taps key="t" />]] as const) {
        await show(page, path);
        if (lock === "open") await open();
        const gone = lock === "shut" && t.a === "health";
        const now = given();
        expect([t.k, lock, path, near(now, SECRET), now.includes(said)]).toEqual([t.k, lock, path, undefined, !gone]);
        if (gone) expect([t.k, path, near(now, HEALTH), has("tap-bar"), has("tap-0")]).toEqual([t.k, path, undefined, false, false]);
        else expect([t.k, lock, path, buttons().length]).toEqual([t.k, lock, path, mark === "all" ? 1 : 0]);
        act(shut);
      }
    }
  }
  // One that couldn't be kept or read is said with no name at all.
  taps = { ...actsOf(of("none-home-now")), full: "none-home-now", trouble: { unread: ["x"], unsaved: true } };
  await show(<i />, "/load");
  expect([has("tap-trouble"), near(given(), SECRET)]).toEqual([true, undefined]);
}, 60_000);

describe("Cain's questions while it is shut", () => {
  const PAGES_OF: [string, React.JSX.Element, string][] = [["/cain", <Cain key="c" />, "private-ask"], ["/needs-you", <NeedsYou key="n" />, "private-ask"], ["/question", <Question key="q" />, "private-ask"], ["/", <Today key="t" />, "need-ask-locked"]];
  test("one that is a thing's, whole, is read and answered; the rest are how many there are", async () => {
    for (const [path, page, id] of PAGES_OF) {
      await show(page, path);
      unfold();
      expect([path, given().includes(good.text)]).toEqual([path, true]);
      expect(text(id)).toContain("Cain has five questions");
      mockChoose.mockClear();
      const buttons = screen.getAllByRole("button").filter((b) => /-choice-\d$/.test(b.dataset.testid ?? ""));
      expect([path, buttons.map((b) => b.textContent)]).toEqual([path, good.offer!.choices.map((c) => c.label)]);
      fireEvent.click(buttons[0]);
      expect([path, mockChoose.mock.calls]).toEqual([path, [[good, 0]]]);
    }
  });
  test("a row's own buttons hold to that by themselves, whatever page draws them", async () => {
    taps = ACTS_OFF;
    await show(<RowAnswer row={good} now={mockNow} />, "/");
    expect(screen.getAllByRole("button")).toHaveLength(2);
    for (const r of [...bad, priv]) {
      await show(<RowAnswer row={r} now={mockNow} />, "/");
      expect(screen.queryAllByRole("button")).toHaveLength(0);
    }
  });
  test("one that is locked and its own short thing are one row on Today, with the day of the thing", async () => {
    const more = { ...bad[0], link: bad[0].link.replace(/\d$/, "9") };
    for (const [waiting, things, title, rows] of [
      [[bad[0]], ["none-home-pick"], "Cain has a question", 1],
      [[bad[1]], ["name-home-pick", "none-home-now"], "Cain has a question", 2],
      [[bad[0], bad[1], bad[2]], ["none-home-pick", "name-home-pick"], "Cain has three questions", 1],
      [[bad[2]], ["none-home-pick"], "Cain has a question", 2], // not its own
      [[more], ["none-home-pick", "none-home-pick"], "Cain has a question", 3], // two that fit: nothing says which
    ] as const) {
      mockBoard = boardOf([...waiting]);
      mockLife = { ...LIFE, things: things.map((k, i) => ({ ...of(k), k: `${k}-${i}` })) };
      await show(<Today />, "/");
      const got = screen.getAllByTestId(/^need-(ask|thing)-[a-z0-9-]+$/).map((e) => e.textContent!);
      expect([title, got]).toEqual([title, Array(rows).fill(expect.any(String))]);
      const its = text("need-ask-locked");
      expect(its).toContain(title);
      expect([title, /Due tomorrow/.test(its)]).toEqual([title, waiting[0] !== bad[2] && waiting[0] !== more]);
      expect(near(given(), SECRET)).toBeUndefined();
    }
  });
  test("with no list, or with one alone, it is only that he has one", async () => {
    mockState = "off";
    mockBoard = boardOf([good]);
    mockIds = [askId(good)];
    for (const [path, page, id] of PAGES_OF) {
      await show(page, path);
      expect([path, near(given(), new RegExp(SEEN))]).toEqual([path, undefined]);
      expect(text(id)).toMatch(/^Cain has a question/);
    }
  });
  test("a button left from while it was open does nothing, and no line clears one that can't be read", async () => {
    mockBoard = boardOf(bad);
    mockIds = bad.map(askId);
    for (const [path, page] of PAGES_OF.slice(0, 3)) {
      await open();
      await show(page, path);
      const held = screen.getAllByRole("button").filter((b) => /-choice-\d$|^answer-clear-/.test(b.dataset.testid ?? ""));
      expect([path, held.length > 0]).toEqual([path, true]);
      // Shut, and tapped before the page is drawn again.
      act(() => (shut(), held.forEach((b) => b.click())));
      await act(async () => {});
      expect([path, mockChoose.mock.calls.length, mockClear.mock.calls.length]).toEqual([path, 0, 0]);
      expect([path, has("answer-clear"), near(given(), SECRET)]).toEqual([path, false, undefined]);
    }
  });
  test("an answer whose question has left says how it went, and what it was only where it may be read", async () => {
    const sent = (n: number, text: string, label: string, r = bad[0]): Pending => ({ nonce: String(n).repeat(32), card: card(n), text, label, sent: mockNow.toISOString(), state: "sent", offer: r.offer });
    mockBoard = boardOf([]);
    mockPending = [sent(1, good.text, good.offer!.choices[0].label, good), sent(2, bad[0].text, `Wide ${NUM}`), sent(3, priv.text, priv.offer!.choices[0].label, priv), sent(4, good.text, `Wide ${NUM}`)];
    for (const [path, page] of [PAGES_OF[1], PAGES_OF[3]]) {
      await show(page, path);
      expect([path, text(`answered-${card(1)}`).includes(good.text)]).toEqual([path, true]);
      for (const n of [2, 3, 4]) expect([path, text(`answered-${card(n)}`)]).toEqual([path, `An answer of yoursSent, waiting for home since 9:00 AM`]);
      await open();
      expect([path, text(`answered-${card(2)}`).includes(NUM)]).toEqual([path, path !== "/"]);
      act(shut);
    }
  });
  test("how such an answer went is said whole, in the app's own words alone", async () => {
    const p = { nonce: "1".repeat(32), card: card(2), text: bad[0].text, label: `Wide ${NUM}`, sent: mockNow.toISOString(), state: "sent", offer: bad[0].offer } as const;
    const ago = (min: number) => new Date(mockNow.getTime() - min * 60_000).toISOString();
    const why = `Not for ${NUM} of ${WORD}`;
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
  test("one the board has under his health is only counted, though a thing marked all asks the same", async () => {
    const raw = makeFixture(mockNow);
    const id = raw.items[0].id;
    for (const [item, area, seen] of [[id, "home", true], [id, "health", false], ["NONE", "home", false]] as const) {
      const r = { ...good, item };
      mockBoard = { ...toBoard({ ...raw, items: [{ ...raw.items[0], area, move: "cain" }], waiting: [r] }), answers: [], devices: [] };
      for (const [path, page] of PAGES_OF) {
        await show(page, path);
        unfold();
        const taps = screen.queryAllByRole("button").some((b) => /-choice-\d$/.test(b.dataset.testid ?? ""));
        expect([path, item, area, taps, path === "/" || given().includes(good.text)]).toEqual([path, item, area, seen, path === "/" || seen]); // Today has the thing's own row
      }
    }
  });
  test("where it can't be opened, the way to one is Discord, and what sets the device up is there", async () => {
    mockProve = null;
    mockPhase = "none";
    mockLife = { ...LIFE, things: [] };
    const link = jest.spyOn(Linking, "openURL").mockResolvedValue();
    const alone = row(7, `Ship ${WORD}?`, null); // no answers here: it is only in Discord
    for (const [waiting, to] of [[[alone], alone.link], [bad, "https://discord.com/channels/@me/100000000000000001"]] as const) {
      mockBoard = boardOf([...waiting]);
      mockIds = waiting.map(askId);
      for (const [path, page] of PAGES_OF) {
        await show(page, path);
        expect([path, has("answer-setup-go"), near(given(), SECRET)]).toEqual([path, true, undefined]);
        if (path === "/") continue; // its one row leads to the page that has the way
        link.mockClear();
        fireEvent.click(screen.getByTestId("locked-discord"));
        expect([path, link.mock.calls]).toEqual([path, [[to]]]);
      }
    }
    // With a passkey it is the lock's own button.
    [mockProve, mockPhase] = [jest.fn(async () => true), "ready"];
    await show(<NeedsYou />, "/needs-you");
    expect([has("unlock"), has("locked-discord"), has("answer-setup-go")]).toEqual([true, false, false]);
    link.mockRestore();
  });
  test("those that are only in Discord stay in the count, with the way to all of them", async () => {
    mockBoard = { ...boardOf([good, bad[0]]), waitingMore: 3 };
    await show(<Cain />, "/cain");
    expect(text("show-all")).toBe("Show all 53 more need you.");
    mockBoard = boardOf([good, bad[0]]);
    await show(<Cain />, "/cain");
    expect(has("show-all")).toBe(false);
  });
  test("what waits on the older list has no mark, so it is only counted", async () => {
    mockBoard = { ...boardOf([]), items: toBoard(makeFixture(mockNow)).items.filter((i) => i.move === "you").slice(0, 1).map((i) => ({ ...i, title: WORD, status: NUM, waits: WORD })) };
    for (const [path, page, id] of PAGES_OF.filter((p) => p[0] !== "/question" && p[0] !== "/")) {
      await show(page, path);
      expect([path, near(given(), SECRET)]).toEqual([path, undefined]);
      expect(text(id)).toMatch(/^Cain has a question/);
      await open();
      expect([path, SECRET.test(given())]).toEqual([path, true]);
      act(shut);
    }
  });
});
