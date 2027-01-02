import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Duty, Life, Thing } from "../../shared/life";
import { CALENDAR_OFF } from "../src/calendar-live";
import { makeFixture, makeHouse, makeLife, sampleDays } from "../src/dev/fixture";
import { shut } from "../src/lock";
import { toBoard } from "../src/snapshot";

// What the pages say while the lock is shut. A thing of his list keeps its day, and nothing says it is a choice or what it is about.
// A regular job has no day and no hours: it is counted, or may be in the way. Every page is walked with everything on it
// opened, first without the locked ones and then with them, and each sentence that is new is read.
let mockId = "money";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: -1 }) }), useRoute: () => ({ key: "k" }), useLocalSearchParams: () => ({ id: mockId }), usePathname: () => "/", Redirect: () => null }));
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
import House from "../src/app/house";
import Today from "../src/app/index";
import Load from "../src/app/load";
import Part from "../src/app/part/[id]";
import Plan from "../src/app/plan";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

type Area = Thing["a"];
const PAGES = { Plan, Today, House, Load, Aside, Part };
const WALK: [keyof typeof PAGES, string][] = [["Plan", ""], ["Today", ""], ["House", ""], ["Load", ""], ["Aside", "all"], ...(["money", "health", "farm", "home", "family"] as const).flatMap((a): [keyof typeof PAGES, string][] => [["Part", a], ["Aside", a]])];

// A thing with each kind of day, and a job with each kind of hours. Every one of their words but the named one's is "Zebra".
const secrets = (a: Area): { things: Thing[]; duties: Duty[] } => {
  const thing = (k: string, over: Partial<Thing>): Thing => ({ k: `${a}${k}`, a, t: `Zebra ${k}`, when: "week", st: "open", who: "me", mine: "Zebra part", time: "35 minutes", ...over }) as Thing;
  return {
    things: [
      thing("due", { by: "2027-01-08" }), thing("gone", { by: "2027-01-02" }), thing("now", { by: "2027-01-05", when: "now" }), thing("far", { by: "2027-01-27", when: "later" }),
      thing("guess", { by: "2027-01-11", guess: true }), thing("back", { back: "2027-01-10", when: "parked" }), thing("late back", { back: "2027-01-20", by: "2027-01-13" }), thing("parked", { when: "parked", by: "2027-01-29" }),
      thing("choice", { choice: { q: "Zebra or not?", safe: "2027-01-09", opts: [{ t: "Zebra" }, { t: "No" }] } }),
      thing("waits", { who: "wait", whom: "Zebra", moved: "2027-01-03", by: "2027-01-12" }), thing("cain", { who: "cain", by: "2027-01-14" }), thing("ended", { end: "done", ended: "2027-01-04" }),
      thing("named", { t: "Heron", shows: "name", by: "2027-01-07" }),
    ],
    duties: [
      { a, t: "Zebra rounds", how: "daily, Zebra", hours: [{ from: "09:20", to: "11:50" }] }, { a, t: "Zebra walk", how: "weekly" },
      { a, t: "Zebra papers", how: "once a year", day: "01-09" }, { a, t: "Zebra wash", how: "once a year", day: "01-16", hours: [{ from: "13:20", to: "15:50" }] },
    ],
  };
};
const plain = makeLife(mockAt);
// The open things have no day of their own, so any day that is said is a locked one's.
const base: Life = { ...plain, more: 0, things: plain.things.filter((t) => t.a !== "health").map((t) => ({ ...t, shows: "all" as const, by: undefined, back: undefined, moved: undefined, ended: undefined, choice: undefined })), duties: [] };
const words = () => {
  const out: string[] = [];
  const at = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (at.nextNode()) out.push(at.currentNode.textContent!);
  document.querySelectorAll("[aria-label]").forEach((e) => out.push(e.getAttribute("aria-label")!));
  return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
};
// Every sentence of a page, each of its folds and days opened once.
function walk(page: keyof typeof PAGES, id: string, body: Life): Set<string> {
  mockId = id;
  mockLife = { ...mockRest, body } as typeof mockLife;
  const Page = PAGES[page];
  render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 375, height: 812 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><ToastProvider><SheetProvider><Page /></SheetProvider></ToastProvider></SafeAreaProvider>);
  const said = new Set(words());
  const did = new Set<string>();
  for (let next: Element | undefined; (next = [...document.querySelectorAll('[aria-expanded="false"], [data-testid="more"]')].find((e) => !did.has(e.getAttribute("data-testid")!))); ) {
    did.add(next.getAttribute("data-testid")!);
    act(() => void fireEvent.click(next!));
    words().forEach((w) => said.add(w));
  }
  cleanup();
  return said;
}
const DAY = /\b(today|tomorrow|yesterday|\w{3,}day|\w+ days? ago|(Jan|Dec)(uary|ember)?)\b/i;
const HOURS = /\b(9:20|11:50|1:20|3:50|35|2\.5|half)\b/;
// A place's own line, on the picture or under it: that says when the place is.
const PLACE = /^((\w{3,}day(, )?)+: )?[\d: APMto,]+( might work)?(, [\d: APMto]+( might work)?)*(: might work\. Something may be in the way\.)?$/;
const AREAS: [Area[]][] = [[["money"]], [["health"]], [["money", "health"]], [["farm"]], [["home", "family"]]];
// What each page says more with these on the list.
function fresh(extra: Partial<Life>): [string, string][] {
  shut();
  const body: Life = { ...base, ...extra, things: [...base.things, ...(extra.things ?? [])] };
  return WALK.flatMap(([page, id]) => {
    const before = walk(page, id, base);
    return [...walk(page, id, body)].filter((s) => !before.has(s)).map((s): [string, string] => [`${page} ${id}`.trim(), s]);
  });
}
const bad = (said: [string, string][], no: RegExp[]) => said.filter(([, s]) => no.some((r) => r.test(s))).map((x) => x.join(": "));

test.each(AREAS)("a locked job of %s has no day and no hours on any page", (areas) => {
  const said = fresh({ duties: areas.flatMap((a) => secrets(a).duties) });
  // The key names Health whether or not it has jobs, and "looks" counts only jobs of other parts.
  const plan = said.filter(([p, s]) => p === "Plan" && !PLACE.test(s) && !/^(looks )?clear of everything outside Health$/.test(s));
  expect(bad(said.filter(([p]) => p !== "Plan"), [/Zebra/, DAY, HOURS])).toEqual([]);
  expect(bad(plan, [/Zebra|Something (?!of yours|on |may be in the way)/, new RegExp(areas.join("|"), "i"), DAY, HOURS])).toEqual([]);
  if (areas.includes("health")) return;
  expect(plan.map(([, s]) => s).join()).toMatch(/regular jobs? ha(?:s|ve) no hours/i);
});
test.each(AREAS)("a locked thing of %s keeps its day, and is never said to be a choice", (areas) => {
  const said = fresh({ things: areas.flatMap((a) => secrets(a).things) });
  expect(bad(said, [/Zebra/, /decide|choose/i, /\b35\b|half an hour/])).toEqual([]);
  const on = (page: string) => said.filter(([p]) => p === page).map(([, s]) => s).join("\n");
  // Health is not on Plan at all: what is new there is only what the other parts bring.
  if (areas.join() === "health") return void expect(on("Plan")).toBe("");
  for (const day of ["Friday", "January 9|Saturday", "January 27"]) expect(on("Plan")).toMatch(new RegExp(day));
  for (const page of ["Load", `Part ${areas[0]}`]) expect(on(page)).toMatch(/Friday/);
});
