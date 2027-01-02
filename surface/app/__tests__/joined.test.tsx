import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { cleanLife, type Life, type Thing } from "../../shared/life";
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
import Cain from "../src/app/cain";
import Decide from "../src/app/decide/[k]";
import House from "../src/app/house";
import Today from "../src/app/index";
import Load from "../src/app/load";
import NeedsYou from "../src/app/needs-you";
import Part from "../src/app/part/[id]";
import Plan from "../src/app/plan";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const PAGES = { Cain, House, Plan, Today, Load, Part, NeedsYou, Aside, Decide, Sheet: () => <ThingSheet k={mockId} /> };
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
  ["a choice gone, its last day ahead", "2027-01-11", { by: "2027-01-11", ...pick("2027-01-03") }],
  ["its last day gone, a choice ahead", "2027-01-11", { by: "2027-01-03", ...pick("2027-01-11") }],
  ["both gone", "2027-01-03", { by: "2027-01-03", ...pick("2027-01-02") }],
  ["a choice and a guess", "2027-01-09", { by: "2027-01-20", guess: true, ...pick("2027-01-09") }],
  ["a choice gone and a guess", "2027-01-03", { by: "2027-01-20", guess: true, ...pick("2027-01-03") }],
  ["a choice, with its hours", "2027-01-09", { time: "2 hours", ...pick("2027-01-09") }],
];
// With one of its days gone by it is for now, and not aside, whatever its other day is: shut and open, every page counts the same.
const GONE = (t: Partial<Thing>) => [t.choice?.safe, t.guess ? undefined : t.by].some((d) => d !== undefined && d < "2027-01-05");
test.each([["open", {}], ["put off", { back: "2027-01-06" }], ["put off past its day", { back: "2027-02-20" }], ["with Cain", { who: "cain" }]] as [string, Partial<Thing>][])("shut, a choice and a plain last day read the same on every page: %s", (_, over) => {
  shut();
  const wide: Page[] = ["Plan", "Today", "Load", "NeedsYou", "Part", "Aside"];
  const said = (list: Thing[]) => [
    ...wide.map((p) => [p, read(p, "home", list)]),
    ...list.flatMap((t, i) => (["Sheet", "Decide"] as Page[]).map((p) => [p, SHAPES[i][0], read(p, t.k, list)])),
  ];
  const [odd, plain] = [SHAPES.map(([, , t], i) => thing(`k${i}`, { ...over, ...t })), SHAPES.map(([, by, t], i) => thing(`k${i}`, { ...over, ...(by > "2027-01-05" && GONE(t) ? { back: undefined, when: "now" } : {}), by }))].map(said);
  expect(odd).toEqual(plain);
  expect(JSON.stringify(odd).match(/.{0,30}(\bDue\b|[Dd]ecide by|safe day|Still open|Your answer was due|Cain was to ask).{0,30}/)?.[0]).toBeUndefined();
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

// Every kind of thing the true list tells apart, each by a name the lock lets through: the one day it has shut, every day it has
// open, and whose move it is. All of them are of the home; money and Health have one each, whose names it keeps.
type Row = [string, string, string, Thing["who"], Partial<Thing>];
const MADE: Row[] = [
  ["his", "Friday", "Friday", "me", { by: "2027-01-08" }],
  ["chosen", "Saturday", "Saturday", "me", { ...pick("2027-01-09") }],
  ["late", "Sunday", "Sunday", "me", { by: "2027-01-03" }],
  ["both", "Monday", "Monday Sunday", "me", { by: "2027-01-11", ...pick("2027-01-03"), when: "later", back: "2027-01-20" }],
  ["guessed", "January 12", "January 12", "me", { by: "2027-01-12", guess: true }],
  ["stepped", "Sunday", "Sunday", "me", { who: "cain", by: "2027-01-10", steps: [{ t: "Dig", s: "now", who: "me" }, { t: "Fill", s: "later" }, { t: "Rake", s: "later" }] }],
  ["old", "", "", "cain", { who: "cain", next: "Dig", mine: "Fill", steps: [{ t: "Dig", s: "done" }, { t: "Rake", s: "done" }, { t: "Fill", s: "done" }] }],
  ["cains", "Thursday", "Thursday", "cain", { who: "cain", by: "2027-01-07" }],
  ["next", "January 20", "January 20", "cain", { who: "cain", by: "2027-01-20", next: "Cain works out what comes after: Dig" }],
  ["asks", "January 15", "January 15", "cain", { who: "cain", ...pick("2027-01-15") }],
  ["hurts", "tomorrow", "tomorrow", "cain", { who: "cain", danger: true, by: "2027-01-06" }],
  ["waits", "January 14", "January 14", "wait", { who: "wait", whom: "Otter", by: "2027-01-14" }],
  ["aside", "January 13", "January 13", "aside" as Thing["who"], { when: "later", back: "2027-01-13" }],
];
const SENT = cleanLife({ ...body, things: [
  ...MADE.map(([k, , , , over]) => thing(k, over)), thing("bill", { a: "money", by: "2027-01-08" }), thing("pill", { a: "health", by: "2027-01-07" }),
].map((t) => ({ ...t, k: t.k.padStart(22, "k"), shows: "name" as const })) });
const LIST = SENT.list.things; // as home sends it
const DAYS = /\b(today|tomorrow|yesterday|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|January \d+)\b/g;
const MOVES: [RegExp, string][] = [[/Your move|Your answer|Yours|needs you/, "me"], [/Cain has it|Waiting on Cain/, "cain"], [/Waiting on (?!Cain)/, "wait"]];
const COUNT = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const number = (s: string | undefined) => (s === undefined ? -1 : /^\d/.test(s) ? Number(s) : COUNT.indexOf(s.toLowerCase()));

test.each(["shut", "open"] as const)("one list, seven pages, %s: each gives the same number, day, move and name", async (how) => {
  if (how === "shut") shut();
  else await act(async () => void (await unlock(async () => true)));
  const pages = { Today: read("Today", "", LIST), Load: read("Load", "", LIST), "Needs you": read("NeedsYou", "", LIST), Plan: read("Plan", "", LIST), House: read("House", "", LIST), Cain: read("Cain", "", LIST), Home: read("Part", "home", LIST) };
  const heard = (page: keyof typeof pages) => [...new Set(pages[page].heard)];
  const of = (page: keyof typeof pages, k: string) => heard(page).filter((s) => new RegExp(`^Heron ${k}([,.]|$)`).test(s));
  const odd: unknown[] = [...SENT.left];
  for (const [k, one, every, who] of MADE) {
    const his = who === "me";
    // Where it has to stand, by its own name.
    const on: (keyof typeof pages)[] = [...(one ? ["Plan"] as const : []), ...(his ? ["Today", "Needs you", "Load", "Home"] as const : who === "wait" ? ["Load", "Cain", "Home"] as const : who === "cain" ? ["Cain", "Home"] as const : ["Load"] as const)];
    for (const page of on) if (!of(page, k).length) odd.push([page, k, "isn't there by its name"]);
    if (!his) for (const page of ["Needs you", "House"] as const) if (of(page, k).length) odd.push([page, k, "stands as his"]);
    for (const page of Object.keys(pages) as (keyof typeof pages)[]) {
      const said = of(page, k).filter((s) => page !== "Today" || k !== "hurts"); // there it is a danger with no day, and its move is asked below
      const days = [...new Set(said.flatMap((s) => s.match(DAYS) ?? []))].sort().join(" ");
      if (days && days !== (how === "shut" ? one : every)) odd.push([page, k, "another day", said]);
      for (const s of of(page, k)) for (const [words, mover] of MOVES) if (words.test(s) && mover !== who) odd.push([page, k, "another has the move", s]);
      // What only Cain can write next waits on him: no page with the lock open says he has it. Shut, no page tells the two apart.
      for (const s of of(page, k)) if (k === "next" && (how === "open" ? /Cain has it/ : /Waiting on Cain|works out/).test(s)) odd.push([page, k, "said two ways", s]);
      if (k === "asks") for (const s of said) if (/(decide|choose) by|Your answer/i.test(s)) odd.push([page, k, "his to decide, before Cain has asked", s]);
    }
  }
  if (how === "open" && !of("Plan", "next").some((s) => s.includes("Waiting on Cain"))) odd.push(["Plan", "next", "doesn't say whose", of("Plan", "next")]);
  expect(odd).toEqual([]);
  // How many need him: one number, in one place on each page that says it, and Cain's corner shows or counts every one of them.
  const need = (["Today", "Load", "Needs you", "Cain"] as const).map((p) => number(pages[p].seen.map((s) => /^(\w+) things? needs? you$/.exec(s)?.[1]).find(Boolean)));
  expect(need).toEqual([9, 9, 9, 9]); // six at home, money, Health, and a question of Cain's
  const rest = Number(heard("Cain").map((s) => /^(\d+) more that needs? you$/.exec(s)?.[1]).find(Boolean));
  expect(rest + heard("Cain").filter((s) => /^(Something private needs|Money needs|Heron (his|chosen|late|both|guessed|stepped)\b|Needs you: |Open in Discord$)/.test(s)).length).toBe(9);
  // How many at home are his.
  const mine = MADE.filter(([, , , who]) => who === "me").map(([k]) => k);
  const shown = (p: keyof typeof pages) => mine.filter((k) => of(p, k).length).length;
  expect({
    Today: shown("Today"), "Needs you": shown("Needs you"),
    Load: number(heard("Load").map((s) => /^Home\. (\w+) yours/.exec(s)?.[1]).find(Boolean)),
    Home: number(pages.Home.seen.map((s) => /^Home: (\w+) things are yours$/.exec(s)?.[1]).find(Boolean)),
    House: shown("House") + number(heard("House").map((s) => /^All of home, (\w+) more of yours/.exec(s)?.[1]).find(Boolean)),
  }).toEqual({ Today: 6, "Needs you": 6, Load: 6, Home: 6, House: 6 });
  // Health is one row while it is shut, with no day, no name and no number; and money keeps its name.
  if (how === "shut") {
    const lines = Object.entries(pages).flatMap(([p, { seen, heard: h }]) => [...new Set([...seen, ...h])].filter((s) => /health|private|pill|bill|about money/i.test(s)).map((s) => `${p}: ${s}`)).sort();
    expect(lines).toEqual([
      "Cain: Something private needs a look",
      "Cain: Something private needs a look, Details locked",
      "Load: Health and fitness",
      "Load: Health and fitness, locked",
      "Load: Something about money",
      "Load: Something about money, By Friday",
      "Load: Something about money, by Friday",
      "Needs you: Something private needs a look",
      "Needs you: Something private needs a look, Details locked",
      "Plan: Clear of everything outside Health",
      "Plan: Health and fitness",
      "Plan: Health and fitness, On its own page",
      "Plan: Something about money",
      "Plan: Something about money, Friday",
      "Plan: Two places for three hours are clear of everything outside Health",
      "Plan: clear of everything outside Health",
      "Today: Something private needs a look",
      "Today: Something private needs a look, Details locked",
    ]);
  }
}, 120_000);
