import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life } from "../../shared/life";
import { makeFixture, makeLife } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { useActs } from "../src/acts";
import { laid } from "../src/life";
import { toBoard } from "../src/snapshot";

// Amounts, with the list read the way the site reads it: on no page while the lock is shut, and after it opens only on the
// money page, a thing's own sheet and its decision.
let mockPath = "";
let mockId = "money";
let mockK = "";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ id: mockId, k: mockK }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
const mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
const made = makeLife(mockNow);
const more: Life["things"] = [
  { k: "made-up-choice-00000001", t: "Which sample plan", a: "money", who: "me", when: "week", choice: { q: "Which plan?", opts: [{ t: "Small", cost: "$11 a month" }, { t: "Big", cost: "$19 a month" }], pick: 0 } },
  { k: "made-up-titled-00000001", t: "Send the $75 deposit", a: "home", who: "me", when: "now", by: "2027-01-06", about: "It was $80 last year." },
  { k: "made-up-health-00000001", t: "Sample lenses", a: "health", who: "me", when: "week", cost: "$222" },
];
// One of each kind of place a thing can stand, with amounts in all its words: only one line of each says it is money.
const S = "$7731 or 8842, or ninety-seven hundred";
const N = "8842 or ninety-seven hundred";
const every = { about: `Said ${N}`, next: `Send ${N}`, mine: `Bring ${N}`, can: `Order ${N}`, time: `${N} days`, ends: `Sent ${N}`, from: S };
const wide: Life["things"] = [
  { k: "made-up-wide-aside-0001", t: `Aside ${N}`, a: "money", who: "me", when: "parked", ...every },
  { k: "made-up-wide-cain-00001", t: `Cain's ${N}`, a: "money", who: "cain", when: "week", ...every },
  { k: "made-up-wide-wait-00001", t: `Wait ${N}`, a: "home", who: "wait", whom: `Shop ${N}`, when: "week", ...every },
  { k: "made-up-wide-now-000001", t: `Now ${N}`, a: "home", who: "me", when: "now", by: "2027-01-05", ...every },
  { k: "made-up-wide-ended-0001", t: `Ended ${N}`, a: "money", who: "me", when: "week", end: "done", ended: "2027-01-04", ...every },
  { k: "made-up-wide-pick-00001", t: `Pick ${N}`, a: "home", who: "me", when: "now", ...every, choice: { q: `Which, ${N}?`, opts: [{ t: `Card ${N}`, good: `Good ${N}`, bad: `Bad ${N}`, crowds: `Out ${N}`, time: `${N} hours` }, { t: N, cost: "a lot" }], pick: 0, why: `As ${N}`, lacks: [`If ${N}`] } },
];
let mockLife: Life = { ...made, things: [...made.things, ...more, ...wide], duties: [...made.duties, { a: "money", t: `Job ${N}`, how: `${N} a month` }] };
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => ({ ...jest.requireActual("../src/life-live").LIFE_OFF, state: "open", body: mockLife }) }));
const mockTap = jest.fn();
jest.mock("../src/taps", () => ({ useTaps: () => (t: { t: string }) => [{ name: "Take it", label: `Take it: ${t.t}`, onPress: mockTap }] }));
jest.mock("../src/answering", () => ({ ...jest.requireActual("../src/answering"), useAnswering: () => ({ ...jest.requireActual("../src/answering").ANSWERING_OFF, phase: "ready", prove: async () => true }) }));

import Decide from "../src/app/decide/[k]";
import House from "../src/app/house";
import Today from "../src/app/index";
import Load from "../src/app/load";
import Part from "../src/app/part/[id]";
import Plan from "../src/app/plan";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const show = (page: React.JSX.Element, path: string, id = "money") => {
  cleanup();
  [mockPath, mockId] = [path, id];
  render(
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>{page}</SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const html = () => document.documentElement.outerHTML;
const text = (id: string) => screen.getByTestId(id).textContent!;
const open = () => act(async () => void (await unlock(async () => true)));
afterEach(() => (cleanup(), act(shut)));
const hay = made.things.find((t) => t.t === "Winter hay")!;

test("the money page says what is to decide, what has a day and what else costs, with no amount until the lock opens", async () => {
  show(<Part />, "/part/money");
  expect(text("choose")).toContain("Which sample plan");
  expect(text("dated")).toMatch(/Sample bill.*Cost: Locked/);
  expect(text("costs")).toMatch(/Winter hay.*Farm.*The cost depends on what you choose/);
  expect(text("part-note")).toMatch(/Until a bank link is chosen/);
  // What to decide, what is due, what can't be seen here, then the rest.
  expect([...document.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid")).filter((id) => ["choose", "dated", "part-note", "costs"].includes(id!))).toEqual(["choose", "dated", "part-note", "costs"]);
  expect(html()).not.toContain("$");
  expect(html()).not.toContain("Sample lenses");
  // Said once: not again among the rest of his.
  expect(html().split(">Sample bill<")).toHaveLength(2);
  await act(async () => void fireEvent.click(screen.getByTestId("unlock")));
  expect(text("dated")).toMatch(/Sample bill.*Cost: \$64/);
  expect(screen.queryByTestId("locked-sums")).toBeNull();
  expect(html()).not.toContain("$222");
  act(shut);
  expect(html()).not.toContain("$");
  expect(screen.getByTestId("locked-sums")).toBeTruthy();
});

test("when all that is locked is set aside, the money page still says so", () => {
  const was = mockLife;
  mockLife = { ...was, things: [wide[0]], duties: [] };
  show(<Part />, "/part/money");
  expect(text("locked-sums")).toContain("The amounts are locked");
  mockLife = was;
});

test("a decision and a thing's sheet show their amounts only while the lock is open", async () => {
  for (const [page, path, sum] of [[<Decide key="d" />, `/decide/${hay.k}`, "$400"], [<ThingSheet key="s" k={more[1].k} />, "/", "$80"]] as const) {
    mockK = hay.k;
    show(page, path);
    expect(html()).not.toContain("$");
    expect(text("locked-sums")).toContain("The amounts are locked");
    await open();
    expect(html()).toContain(sum);
    expect(screen.queryByTestId("locked-sums")).toBeNull();
    act(shut);
    expect(html()).not.toContain("$");
  }
});

test("a choice whose amounts are locked can't be tapped: the button to open them stands where its own do", async () => {
  for (const [page, path] of [[<Decide key="d" />, `/decide/${hay.k}`], [<ThingSheet key="s" k={hay.k} />, "/"]] as const) {
    mockK = hay.k;
    show(page, path);
    expect(screen.queryByTestId("thing-acts")).toBeNull();
    expect(screen.getAllByTestId("unlock")).toHaveLength(1);
    await open();
    expect(screen.getByTestId("thing-act-0")).toBeTruthy();
    act(shut);
    expect(screen.queryByTestId("thing-acts")).toBeNull();
  }
  // A thing with no choice in it keeps its buttons: nothing on them hangs on the amount.
  show(<ThingSheet k={more[1].k} />, "/");
  expect(screen.getByTestId("thing-act-0").getAttribute("aria-label")).toBe("Take it: Send the deposit");
});

test("a tap on a choice is sent once its amounts are open, and never from a button left over from before it was shut", async () => {
  mockK = hay.k;
  show(<Decide />, `/decide/${hay.k}`);
  await open();
  fireEvent.click(screen.getByTestId("thing-act-0"));
  expect(mockTap).toHaveBeenCalledTimes(1);
  const [whole, plain] = laid({ things: [hay, more[1]] }, [], "2027-01-05");
  const held = renderHook(() => useActs()).result.current;
  const [choice, other] = [held(whole)[0], held(plain)[0]];
  act(shut);
  choice.onPress();
  expect(mockTap).toHaveBeenCalledTimes(1);
  other.onPress(); // no choice in it: nothing on the button hangs on the amount
  expect(mockTap).toHaveBeenCalledTimes(2);
  await open();
  choice.onPress();
  expect(mockTap).toHaveBeenCalledTimes(3);
});

// Everything a page puts on the screen or gives a reader: its text, and every label and value in its marks.
const given = () => [document.body.textContent!, ...[...document.body.querySelectorAll("*")].flatMap((e) => [...e.attributes].filter((a) => !/^(class|style|id|data-testid|d|points)$/.test(a.name)).map((a) => a.value))].join("\n");
test("with amounts in every line of every kind of thing, no page or label has a digit or a word of one while it is shut", async () => {
  const LEFT = /7731|8842|ninety|hundred|\$/i;
  const pages: [string, React.JSX.Element, string][] = [["/", <Today key="t" />, ""], ["/load", <Load key="l" />, ""], ["/house", <House key="h" />, ""], ["/part/money", <Part key="m" />, "money"], ["/part/home", <Part key="r" />, "home"]];
  for (const t of wide) pages.push([`/decide/${t.k}`, <Decide key={`d${t.k}`} />, t.k], ["/", <ThingSheet key={`s${t.k}`} k={t.k} />, t.k]);
  for (const [path, page, id] of pages) {
    mockK = id;
    show(page, path, id);
    for (const more of screen.queryAllByRole("button", { expanded: false })) fireEvent.click(more);
    expect([path, given().match(new RegExp(`.{0,40}(?:${LEFT.source}).{0,20}`, "i"))?.[0]]).toEqual([path, undefined]);
  }
  // They were there to find: the same page, opened.
  mockK = wide[5].k;
  show(<Decide />, `/decide/${wide[5].k}`);
  await open();
  expect(given()).toMatch(/8842/);
});

test("no other page has an amount, open or shut, and each still names the thing", async () => {
  const pages: [string, React.JSX.Element, string][] = [["/", <Today key="t" />, "money"], ["/load", <Load key="l" />, "money"], ["/plan", <Plan key="p" />, "money"], ["/house", <House key="h" />, "money"], ["/part/home", <Part key="r" />, "home"]];
  for (const lock of ["shut", "open"]) {
    if (lock === "open") await open();
    for (const [path, page, id] of pages) {
      show(page, path, id);
      expect([lock, path, html().match(/.{0,40}(?:\$|Locked).{0,20}/)?.[0]]).toEqual([lock, path, undefined]);
      if (path !== "/load") expect(html()).toContain("Send the deposit");
    }
  }
});
