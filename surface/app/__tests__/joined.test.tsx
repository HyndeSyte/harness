import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life, Thing } from "../../shared/life";
import { CALENDAR_OFF } from "../src/calendar-live";
import { makeFixture, makeHouse, makeLife, sampleDays } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { toBoard } from "../src/snapshot";

// One list, read on every page that shows it. Each page was made on its own: together they give a thing the same day and say
// the same of whose move it is, shut and open.
let mockId = "money";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: -1 }) }), useRoute: () => ({ key: "k" }), useLocalSearchParams: () => ({ id: mockId, k: mockId }), usePathname: () => "/", Redirect: () => null }));
const mockAt = new Date(2027, 0, 5, 7, 0); // a Tuesday
const mockBoard = toBoard(makeFixture(mockAt));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockAt, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockAt }));
const mockRest = { state: "open", reason: null, offline: false, busy: false, refresh: async () => {} };
const mockDays = { ...CALENDAR_OFF, ...mockRest, days: sampleDays(mockAt) };
jest.mock("../src/calendar-live", () => ({ ...jest.requireActual("../src/calendar-live"), useCalendar: () => mockDays }));
const mockHouse = { ...mockRest, body: makeHouse(mockAt) };
jest.mock("../src/house-live", () => ({ useHouse: () => mockHouse }));
let mockLife: { body: Life };
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => mockLife }));

import Aside from "../src/app/aside/[id]";
import Decide from "../src/app/decide/[k]";
import Today from "../src/app/index";
import Load from "../src/app/load";
import NeedsYou from "../src/app/needs-you";
import Part from "../src/app/part/[id]";
import Plan from "../src/app/plan";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const PAGES = { Plan, Today, Load, Part, NeedsYou, Aside, Decide, Sheet: () => <ThingSheet k={mockId} /> };
type Page = keyof typeof PAGES;
const thing = (k: string, over: Partial<Thing>): Thing => ({ k, a: "home", t: `Heron ${k}`, when: "week", st: "open", who: "me", ...over }) as Thing;
const things: Thing[] = [
  thing("a", { by: "2027-01-08", next: "Ring the shop", mine: "Ring the shop" }),
  thing("b", { a: "money", by: "2027-01-11", who: "cain", cost: "$412", steps: [{ t: "Find the form", s: "done", on: "2027-01-03" }, { t: "Pay the man", s: "now" }, { t: "File the slip", s: "later" }] }),
  thing("c", { a: "farm", who: "wait", whom: "Otter", moved: "2027-01-02", by: "2027-01-12" }),
  thing("d", { a: "family", choice: { q: "Red or blue?", safe: "2027-01-09", opts: [{ t: "Red" }, { t: "Blue" }] } }),
  thing("f", { a: "health", by: "2027-01-07" }),
];
const body: Life = { ...makeLife(mockAt), more: 0, things, duties: [] };
// Every line of a page once its folds are open: what is seen, then what is only heard.
function read(page: Page, id = "", list = things): { seen: string[]; heard: string[] } {
  mockId = id;
  mockLife = { ...mockRest, body: { ...body, things: list } } as typeof mockLife;
  const Shown = PAGES[page];
  render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 375, height: 812 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><ToastProvider><SheetProvider><Shown /></SheetProvider></ToastProvider></SafeAreaProvider>);
  const did = new Set<string>();
  for (let next: Element | undefined; (next = [...document.querySelectorAll('[aria-expanded="false"], [data-testid="more"]')].find((e) => !did.has(e.getAttribute("data-testid")!))); ) {
    did.add(next.getAttribute("data-testid")!);
    act(() => void fireEvent.click(next!));
  }
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const seen: string[] = [];
  const at = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (at.nextNode()) seen.push(flat(at.currentNode.textContent!));
  const heard = [...document.querySelectorAll("[aria-label]")].map((e) => flat(e.getAttribute("aria-label")!));
  cleanup();
  return { seen, heard };
}
// The pages a thing is on, with its name there while it is hidden, and the day every one of them gives it.
const WHERE: [string, string, Page[], string, RegExp][] = [
  ["a", "Something for the house", ["Plan", "Today", "Load"], "home", /\bFriday\b/],
  ["b", "Something about money", ["Plan", "Load"], "money", /\bMonday\b/],
  ["c", "Something for the farm", ["Plan", "Load"], "farm", /\bJanuary 12\b/],
  ["d", "Something for the family", ["Plan", "Today", "Load"], "family", /\bSaturday\b/],
];
const rows = (heard: string[], name: string) => heard.filter((s) => s.startsWith(`${name},`));
const all = (): [string, { seen: string[]; heard: string[] }][] => [["Plan", read("Plan")], ["Today", read("Today")], ["Load", read("Load")], ...["home", "money", "farm", "family", "health"].map((id): [string, ReturnType<typeof read>] => [id, read("Part", id)])];

test("shut, each page gives a thing the same day, and none says what it is, what it costs or that it is a choice", () => {
  shut();
  const pages = new Map(all());
  for (const [, name, on, part, day] of WHERE)
    for (const page of [...on, part]) {
      const said = rows(pages.get(page)!.heard, name);
      expect([page, name, said.length > 0, said.filter((s) => !day.test(s))]).toEqual([page, name, true, []]);
    }
  const told = [...pages].flatMap(([page, { seen, heard }]) => [...seen, ...heard].filter((s) => /Heron|Otter|412|Ring the|Red|Blue|the form|the man|the slip|to choose|decide by|January 7|Thursday.*private|private.*Thursday|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/.test(s)).map((s) => `${page}: ${s}`));
  expect(told).toEqual([]);
}, 120_000);

// Every shape of thing with a day, and the one day it shows while it is locked. A list of them reads as a list of
// plain things of those days does, word for word: seen or heard, nothing says which has a choice in it, or a second day.
const pick = (safe: string) => ({ choice: { q: "Red or blue?", safe, opts: [{ t: "Red" }, { t: "Blue" }] } });
const SHAPES: [string, string, Partial<Thing>][] = [
  ["a choice", "2027-01-09", pick("2027-01-09")],
  ["a choice, its day gone", "2027-01-03", pick("2027-01-03")],
  ["a choice today", "2027-01-05", pick("2027-01-05")],
  ["a choice before its last day", "2027-01-07", { by: "2027-01-11", ...pick("2027-01-07") }],
  ["a choice after its last day", "2027-01-07", { by: "2027-01-07", ...pick("2027-01-11") }],
  ["a choice on its last day", "2027-01-07", { by: "2027-01-07", ...pick("2027-01-07") }],
  ["a choice gone, its last day ahead", "2027-01-03", { by: "2027-01-11", ...pick("2027-01-03") }],
  ["its last day gone, a choice ahead", "2027-01-03", { by: "2027-01-03", ...pick("2027-01-11") }],
  ["both gone", "2027-01-02", { by: "2027-01-03", ...pick("2027-01-02") }],
  ["a choice and a guess", "2027-01-09", { by: "2027-01-20", guess: true, ...pick("2027-01-09") }],
  ["a choice gone and a guess", "2027-01-03", { by: "2027-01-20", guess: true, ...pick("2027-01-03") }],
  ["a choice, with its hours", "2027-01-09", { time: "2 hours", ...pick("2027-01-09") }],
];
test.each([["open", {}], ["put off", { back: "2027-01-06" }], ["put off past its day", { back: "2027-02-20" }], ["with Cain", { who: "cain" }]] as [string, Partial<Thing>][])("shut, a choice and a plain last day read the same on every page: %s", (_, over) => {
  shut();
  const wide: Page[] = ["Plan", "Today", "Load", "NeedsYou", "Part", "Aside"];
  const said = (list: Thing[]) => [
    ...wide.map((p) => [p, read(p, "home", list)]),
    ...list.flatMap((t, i) => (["Sheet", "Decide"] as Page[]).map((p) => [p, SHAPES[i][0], read(p, t.k, list)])),
  ];
  const [odd, plain] = [SHAPES.map(([, , t], i) => thing(`k${i}`, { ...over, ...t })), SHAPES.map(([, by], i) => thing(`k${i}`, { ...over, by }))].map(said);
  expect(odd).toEqual(plain);
  expect(JSON.stringify(odd).match(/.{0,30}(\bDue\b|Was due|[Dd]ecide by|safe day|Still open).{0,30}/)?.[0]).toBeUndefined();
}, 120_000);

test("open, each page gives it the same day and the same one to move, and its own page names it once", async () => {
  await act(async () => void (await unlock(async () => true)));
  const pages = new Map(all());
  for (const [k, name, on, part, day] of WHERE) {
    for (const page of on) {
      const said = rows(pages.get(page)!.heard, name);
      expect([page, name, said.length > 0, said.filter((s) => !day.test(s))]).toEqual([page, name, true, []]);
    }
    const own = pages.get(part)!;
    expect(rows(own.heard, `Heron ${k}`).filter((s) => day.test(s))).toHaveLength(1);
    expect(own.seen.filter((s) => s === `Heron ${k}`)).toHaveLength(1);
  }
  // Who it waits on is named only where the whole thing is.
  for (const page of ["Plan", "Load"]) expect([page, rows(pages.get(page)!.heard, "Something for the farm").filter((s) => !s.includes("Waiting on someone else"))]).toEqual([page, []]);
  expect(rows(pages.get("farm")!.heard, "Heron c")[0]).toContain("Waiting on Otter");
  // A day inside a line keeps its capital.
  expect(pages.get("Load")!.heard.filter((s) => /\b(mon|fri|satur)day\b/.test(s))).toEqual([]);
}, 120_000);
