import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { momentOf, type DayEvent, type DaysAhead } from "../../shared/calendar";
import type { Life } from "../../shared/life";
import { dayOf, entries } from "../src/calendar";
import { CALENDAR_OFF, CalendarContext, type Calendar } from "../src/calendar-live";
import type { BoardState } from "../src/data";
import { makeFixture, makeLife } from "../src/dev/fixture";
import type { Need } from "../src/life";
import { noSum, shut, sumless, unlock } from "../src/lock";
import { OwedContext, OWED_OFF } from "../src/owed-live";
import { toBoard } from "../src/snapshot";
import { DayStrip } from "../src/components/Strip";
import { FontScale } from "../src/components/Text";
import { aheadOf, PILL, skyOf, spoken, stripOf, tomorrowSay, troubleOf } from "../src/today";

// Today on the days it is easy to get wrong: nothing on, a thing with no place, an old copy, no signal, no calendar.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useLocalSearchParams: () => ({}), usePathname: () => "/", Redirect: () => null }));
// The drawing's own elements, so the strip's colours can be followed (setup.ts draws none).
jest.mock("react-native-svg", () => {
  const { createElement } = jest.requireActual("react");
  const as = (tag: string) => ({ children, id, fill }: { children?: unknown; id?: string; fill?: string }) => createElement(tag, { id, fill }, children);
  return { __esModule: true, default: as("svg"), Svg: as("svg"), Path: () => null, Circle: () => null, Line: () => null, Defs: as("defs"), LinearGradient: as("linearGradient"), Rect: as("rect"), Stop: as("stop") };
});
let mockWidth = 390;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
let mockLife: Life | null = null;
let mockLive: unknown = null;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive ?? { state: "off", body: null }, things: mockLife && mockLife.things }) }));

import Today from "../src/app/index";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const now = new Date(2027, 0, 5, 9, 0);
const at = (h: number, m = 0, day = 5) => momentOf(new Date(2027, 0, day, h, m).getTime());
const made = momentOf(now.getTime() - 60_000);
const ev = (k: string, s: string, e: string, over: Partial<DayEvent> = {}): DayEvent => ({ k, t: `Thing ${k}`, s, e, c: "me", ...over });
const daysOf = (events: DayEvent[], over: Partial<DaysAhead> = {}): DaysAhead => ({ v: 1, made, tz: "UTC", from: "2027-01-05", to: "2027-02-15", read: { me: made, family: made, work: made }, events, work: [], ...over });
const PLACE = "Mill House, 12 Mill Lane, Appleford";
const withDrive = [ev("a", at(10, 30), at(11), { p: PLACE }), ev("d", at(10), at(10, 30), { c: "drive", o: "a" })];
const need = (id: string, over: Partial<Need> = {}): Need => ({ id, from: "ask", ref: id, title: `Ask ${id}`, line: null, due: null, aloud: `Ask ${id}`, ...over });
const later = (h: number, m = 0) => new Date(2027, 0, 5, h, m);

describe("the finding", () => {
  test("when to leave, then leave now, then what is on", () => {
    const days = daysOf(withDrive);
    const a = skyOf(days, [], true, now);
    expect(a).toMatchObject({ finding: "Leave by 10:00 AM for Thing a", place: PLACE, aloud: "Leave by 10:00 AM. It starts at 10:30 AM.", empty: false });
    const b = skyOf(days, [], true, later(10, 5));
    expect(b.finding).toBe("Leave now for Thing a");
    expect(b.sub).toContain("The time to leave was 10:00 AM. It starts at 10:30 AM.");
    const c = skyOf(days, [], true, later(10, 40));
    expect(c).toMatchObject({ finding: "Thing a until 11:00 AM", place: null });
  });
  test("a thing with no place gives no leave time and says why; one with a place and no drive says that", () => {
    const a = skyOf(daysOf([ev("a", at(12), at(13))]), [], true, now);
    expect(a.finding).toBe("Thing a at 12:00 PM");
    expect(a.sub).toContain("It has no place, so there's no leave time.");
    expect(a.place).toBeNull();
    const b = skyOf(daysOf([ev("a", at(12), at(13), { p: PLACE })]), [], true, now);
    expect(b.sub).toContain("No drive on your calendar for it.");
    expect(b.place).toBe(PLACE);
    // A place that is only a name isn't sent to a map: it could be the wrong one.
    expect(skyOf(daysOf([ev("a", at(12), at(13), { p: "The barn" })]), [], true, now).place).toBeNull();
  });
  test("the drive after what is on now is said too", () => {
    const s = skyOf(daysOf([ev("x", at(8), at(9, 30)), ...withDrive]), [], true, now);
    expect(s.finding).toBe("Thing x until 9:30 AM");
    expect(s.sub).toContain("Then leave by 10:00 AM for Thing a.");
  });
  test("a day with nothing on it is only called empty when every calendar was read", () => {
    const none = daysOf([ev("t", at(8, 0, 6), at(9, 0, 6))]);
    expect(skyOf(none, [], true, now)).toMatchObject({ finding: "Nothing on your calendar today", empty: true, gaps: [] });
    expect(skyOf(none, [], true, now).sub).toContain("Tomorrow: Thing t at 8:00 AM.");
    const half = skyOf(daysOf([], { read: { me: made, family: null, work: made } }), [], true, now);
    expect(half.empty).toBe(false);
    expect(half.gaps).toContain("Some of Family may be missing.");
    // Work times not read, or read and there: either way it isn't an empty day.
    const noWork = skyOf(daysOf([], { read: { me: made, family: made, work: null } }), [], true, now);
    expect([noWork.empty, noWork.gaps]).toEqual([false, ["Work times aren't here yet."]]);
    const work = (s: string, e: string) => daysOf([], { work: [[s, e]] });
    expect(skyOf(work(at(9), at(17)), [], true, later(18)).empty).toBe(false);
    expect(skyOf(work(at(0), at(0, 0, 6)), [], true, now).empty).toBe(false);
    // His day being over isn't a day with nothing on it.
    expect(skyOf(daysOf(withDrive), [], true, later(20)).empty).toBe(false);
  });
  test("leaving tonight for something after midnight is tonight's", () => {
    const s = skyOf(daysOf([ev("a", at(0, 15, 6), at(1, 0, 6), { p: PLACE }), ev("d", at(23, 30), at(0, 15, 6), { c: "drive", o: "a" })]), [], true, later(22));
    expect(s.finding).toBe("Leave by 11:30 PM for Thing a");
    expect(s).toMatchObject({ empty: false, place: PLACE });
    expect(s.sub).toMatch(/It starts at 12:15 AM, Jan 6\./);
  });
  test("a copy over a day old says nothing about today; an hour old still does", () => {
    const old = (h: number) => daysOf(withDrive, { made: momentOf(now.getTime() - h * 3_600_000) });
    expect(skyOf(old(25), [need("1")], true, now)).toMatchObject({ finding: "One thing needs you", asks: true, day: null, empty: false });
    // Why is said by itself, on the page and aloud, whoever asks.
    for (const s of [skyOf(old(25), [], true, now), skyOf(daysOf([], { from: "2027-01-06" }), [], true, now)]) {
      expect(s.sub).toMatch(/^Tuesday, January 5\. Your calendar here is from .*, too old to go by for today\.$/);
      expect(spoken(s, [], 3, true, null)).toMatch(/^Your calendar here is from .*, too old to go by for today\. /);
    }
    expect(skyOf(old(3), [], true, now).finding).toBe("Leave by 10:00 AM for Thing a");
  });
  test("no calendar: what needs him, and why; nothing at all never reads as nothing to do", () => {
    expect(skyOf(null, [need("1"), need("2")], true, now, "Add this device to see it here.")).toMatchObject({ finding: "Two things need you", asks: true });
    expect(skyOf(null, [], false, now).finding).toBe("Nothing to show yet");
  });
});

describe("an all-day entry that says nothing he can use", () => {
  const whole = (over: Partial<DayEvent> = {}) => ev("w", "2027-01-05", "2027-01-06", { t: "Quiet day", ...over });
  const first = (events: DayEvent[]) => skyOf(daysOf(events), [], true, now);
  test("the next real thing leads, today's or tomorrow's, and it is told that nothing today has a time", () => {
    expect(first([whole(), ev("a", at(12), at(13))]).finding).toBe(first([ev("a", at(12), at(13))]).finding);
    const next = first([whole(), ev("t", at(8, 0, 6), at(9, 0, 6), { t: "Flight" })]);
    expect([next.finding, next.sub]).toEqual(["Tomorrow: Flight at 8:00 AM", expect.stringContaining("Nothing with a time today")]);
    expect(next.day!.list.map((e) => e.title)).toEqual(["Quiet day"]);
    expect(first([whole()]).finding).toBe("Nothing with a time today");
  });
  test("one with a place still leads", () => expect(first([whole({ p: "The barn" })]).finding).toBe("All day: Quiet day"));
});

describe("read out", () => {
  test("no event's name, no money or health; what is left out is said to be on the screen", () => {
    const sky = skyOf(daysOf(withDrive), [], true, now);
    const said = spoken(sky, [need("1"), need("2", { title: "Money needs a look", aloud: "" }), need("3", { aloud: "Send the form?" }), need("4")], 3, true, null);
    expect(said).toBe("Leave by 10:00 AM. It starts at 10:30 AM. Four things need you. Ask 1. Send the form? The rest is on the screen.");
    expect(said).not.toContain("Thing a");
    // What wasn't read comes first, and an all-clear is only of what was.
    const half = (events: DayEvent[], when = now) => spoken(skyOf(daysOf(events, { read: { me: made, family: null, work: made } }), [], true, when), [need("1")], 3, true, null);
    expect(half([])).toBe("Some of Family may be missing. Nothing more to be at today on the calendars that were read. One thing needs you. Ask 1.");
    expect(half(withDrive, later(20))).toContain("Nothing more to be at today on the calendars that were read.");
    expect(half(withDrive)).toMatch(/^Some of Family may be missing\. Leave by 10:00 AM\./);
    expect(spoken(sky, [], 3, false, "No signal.")).toMatch(/^No signal\. Leave by .* What needs you isn't here yet\.$/);
  });
  test("questions that are only in Discord are counted, and said to be there", () => {
    const sky = skyOf(daysOf(withDrive), [], true, now);
    const said = (needs: Need[], unchecked: string | null, more = 2) => spoken(sky, needs, 3, true, null, unchecked, needs.length + more, more).split("10:30 AM. ")[1];
    expect(said([], "Couldn't be checked just now: your list.")).toBe("Couldn't be checked just now: your list. Two things need you. Both are in Discord.");
    expect(said([need("1")], null)).toBe("Three things need you. Two of them wait in Discord. Ask 1.");
    expect(said([need("1"), need("2", { aloud: "" })], null, 1)).toBe("Three things need you. One of them waits in Discord. Ask 1. The rest is on the screen.");
    expect([said([], null, 1), said([], null, 3)]).toEqual(["One thing needs you. It is in Discord.", "Three things need you. All three are in Discord."]);
  });
});

describe("the strip", () => {
  const strip = (days: DaysAhead, t = now, width = 375, scale = 1) => stripOf(dayOf(days, entries(days), "2027-01-05", t)!, t, width, scale);
  test("each thing at its time, inside the band, and the time is said of the next one only", () => {
    const s = strip(daysOf([...withDrive, ev("b", at(10, 45), at(12)), ev("c", at(21, 30), at(23)), ev("z", at(5), at(5, 30))], { work: [[at(9), at(17)]] }))!;
    const labels = s.marks.filter((m) => m.label);
    expect(labels.map((m) => m.label)).toEqual(["Next 10:30"]);
    expect(s.marks).toHaveLength(4);
    expect(strip(daysOf(withDrive), new Date(2027, 0, 5, 23, 0))!.marks.filter((m) => m.label)).toEqual([]);
    for (const m of s.marks) {
      expect(m.x).toBeGreaterThanOrEqual(0);
      expect(m.x + m.w).toBeLessThanOrEqual(375);
    }
    expect(s.works).toHaveLength(1);
    expect(s.now).toBeGreaterThan(0);
    expect(s.spoken).toContain("work at 9:00 AM");
    expect(s.spoken).toContain("something at 10:45 AM");
    expect(s.spoken).not.toContain("Thing");
  });
  test("next is the first still to start, work too, whatever the heading names", () => {
    const early = new Date(2027, 0, 5, 7, 0);
    const label = (days: DaysAhead, t: Date) => [skyOf(days, [], true, t).finding, strip(days, t)!.marks.filter((m) => m.label).map((m) => m.label)];
    const school = { ...ev("s", at(8), at(8, 30)), c: "family" as const };
    expect(label(daysOf([school], { work: [[at(9), at(17)]] }), early)).toEqual(["Work at 9:00 AM", ["Next 8:00"]]);
    expect(label(daysOf([{ ...school, s: at(9, 30), e: at(10) }], { work: [[at(9), at(17)]] }), early)[1]).toEqual(["Next 9:00"]);
    // Both at once: his own, and only one is said.
    const both = strip(daysOf([{ ...school, s: at(9), e: at(10) }], { work: [[at(9), at(17)]] }), early)!;
    expect([both.marks.length, both.marks.map((m) => m.label)]).toEqual([1, ["Next 9:00"]]);
    // Under way, its start has gone by.
    expect(label(daysOf([school], { work: [[at(6), at(17)]] }), early)).toEqual(["Work until 5:00 PM", ["Next 8:00"]]);
    // The heading is about the drive it is time to leave for; what starts first is still the next one.
    const near = [ev("a", at(9, 30), at(9, 40)), ev("b", at(10), at(11), { p: PLACE }), ev("d", at(8, 50), at(10), { c: "drive", o: "b" })];
    expect(label(daysOf(near), now)).toEqual(["Leave now for Thing b", ["Next 9:30"]]);
  });
  test("the label is inside the band at any width and size of text, whole on a phone, and above the dots", () => {
    const late = daysOf([ev("a", at(21, 30), at(23)), ev("b", at(21, 45), at(22))]);
    for (const [width, scale, w] of [[375, 1, 86], [375, 1.4, 120], [320, 1.4, 120], [100, 1.4, 92]]) {
      const [m] = strip(late, now, width, scale)!.marks.filter((x) => x.label);
      expect([width, scale, m.w, m.x >= 4, m.x + m.w <= width - 4]).toEqual([width, scale, w, true, true]);
    }
    const day = dayOf(late, entries(late), "2027-01-05", now)!;
    for (const scale of [1, 1.4]) {
      cleanup();
      render(<FontScale.Provider value={scale}><DayStrip day={day} now={now} onPress={() => undefined} /></FontScale.Provider>);
      const top = (id: string) => parseFloat(getComputedStyle(screen.getByTestId(id)).top);
      const [next, dot] = screen.getAllByTestId(/^strip-(?!work|now)/).sort((p, q) => q.textContent!.length - p.textContent!.length);
      expect([next.textContent, dot.textContent]).toEqual(["Next 9:30", ""]);
      expect(top(dot.dataset.testid!)).toBeGreaterThanOrEqual(top(next.dataset.testid!) + PILL);
    }
  });
  test("a day with no times has none, and all day is no time", () => {
    expect(strip(daysOf([]))).toBeNull();
    expect(strip(daysOf([ev("l", "2027-01-05", "2027-01-06")]))).toBeNull();
  });
});

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const text = (id: string) => screen.getByTestId(id).textContent;
const has = (id: string) => screen.queryByTestId(id) !== null;
const show = (days: DaysAhead | null, { cal = {}, board = {}, life = null, live = null, owed = {}, twice = false }: { cal?: Partial<Calendar>; board?: Partial<BoardState>; life?: Life | null; live?: unknown; twice?: boolean; owed?: Partial<typeof OWED_OFF> } = {}) => {
  cleanup();
  mockLife = life;
  mockLive = live;
  mockState = { board: toBoard(makeFixture(now)), condition: "ready", reason: null, refreshing: false, now, refresh: async () => {}, ...board };
  return render(
    <CalendarContext.Provider value={{ ...CALENDAR_OFF, state: days ? "open" : "none", days, ...cal }}>
      <SafeAreaProvider initialMetrics={metrics}>
        <ToastProvider>
          <SheetProvider>
            <OwedContext.Provider value={{ ...OWED_OFF, ...owed }}>
              <Today />
              {twice ? <Today /> : null}
            </OwedContext.Provider>
          </SheetProvider>
        </ToastProvider>
      </SafeAreaProvider>
    </CalendarContext.Provider>,
  );
};

describe("the page", () => {
  test("two mounted at once, as the menu does, each keep their own colours", () => {
    show(daysOf(withDrive), { twice: true });
    const strips = screen.getAllByTestId("strip");
    expect(strips).toHaveLength(2);
    const ids = strips.map((s) => s.querySelector('[id^="day"]')!.id);
    expect(new Set(ids).size).toBe(2);
    expect(strips.map((s) => s.querySelector("rect")!.getAttribute("fill"))).toEqual(ids.map((id) => `url(#${id})`));
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z][a-zA-Z0-9-]*$/);
  });
  test("a drive: directions, the strip that opens the day, and what needs him under it", () => {
    show(daysOf(withDrive));
    expect(text("finding")).toBe("Leave by 10:00 AM for Thing a");
    expect(has("directions")).toBe(true);
    expect(has("note")).toBe(false);
    expect(text("needs-head")).toMatch(/needs? you/);
    act(() => void fireEvent.click(screen.getByTestId("strip")));
    expect(mockPush).toHaveBeenCalledWith("/days");
  });
  test("three, then the rest behind one line, no day of money's in it, and all of them on one tap", () => {
    show(daysOf([]), { life: makeLife(now) });
    expect(screen.getAllByTestId(/^need-(thing|ask|private)-[^-]+$/)).toHaveLength(3);
    expect(text("more")).toBe("Three more"); // One of them is a row of the board no thing is tied to.
    act(() => void fireEvent.click(screen.getByTestId("more")));
    expect(screen.getAllByTestId(/^need-(thing|ask|private)-[^-]+$/).length).toBeGreaterThan(3);
    expect(text("more")).toBe("Show fewer");
  });
  test("an empty day offers up to three of his things and never says rest is fine when something is due", () => {
    const life = makeLife(now);
    show(daysOf([]), { life });
    expect(text("finding")).toBe("Nothing on your calendar today");
    expect(has("strip")).toBe(false);
    expect(has("free")).toBe(true);
    show(daysOf([]), { life: { ...life, things: [{ k: "due", t: "Post the form", a: "farm", who: "me", when: "now", by: "2027-01-05" }] } });
    expect(has("rest")).toBe(false);
    show(daysOf([]), { life: { ...life, things: [] } });
    expect(text("rest")).toBe("Nothing is late if you rest.");
    show(daysOf([]), { life: { ...life, things: [{ k: "r", t: "Fix the gate", a: "farm", who: "cain", when: "now", danger: true }] } });
    expect([has("risks"), has("rest")]).toEqual([true, false]);
    // With no list of his here, it can't know that nothing is late.
    show(daysOf([]));
    expect(has("rest")).toBe(false);
  });
  test("on an empty day a thing one of Cain's questions stands for is there once, and not among what is good for today", async () => {
    const waiting = [{ text: "Which paint?", link: "https://discord.com/channels/1/2/345", posted: now.toISOString(), item: "F1" }];
    const board = { board: { ...toBoard(makeFixture(now)), waiting } as BoardState["board"] };
    const mk = (k: string, over: object = {}) => ({ k, t: `Thing ${k}`, a: "farm" as const, who: "me" as const, when: "later" as const, shows: "all" as const, ...over });
    for (const open of [false, true]) {
      if (open) await act(async () => void (await unlock(async () => true)));
      show(daysOf([]), { life: { ...makeLife(now), things: [mk("tied", { row: "F1" }), mk("free")] }, board });
      expect([open, has("good-tied"), has("good-free")]).toEqual([open, false, true]);
      expect([open, screen.queryAllByText(open ? "Which paint?" : /^Cain has (a|one) question/).length, screen.queryAllByText("Thing tied").length]).toEqual([open, 1, 0]);
    }
    act(shut);
  });
  test("no signal: still today, with its age; one line of trouble, not two", () => {
    show(daysOf(withDrive), { cal: { offline: true }, board: { condition: "offline" } });
    expect(text("finding")).toBe("Leave by 10:00 AM for Thing a");
    expect(text("note-text")).toMatch(/^No signal\. The oldest of what is here is from /);
    expect(screen.getAllByRole("status").filter((n) => /signal|offline/.test(n.textContent ?? ""))).toHaveLength(1);
  });
  test("nothing loaded: says so, and never that nothing needs him", () => {
    show(null, { board: { board: null, condition: "failed", reason: "offline" } });
    expect(document.body.textContent).not.toContain("Nothing needs you");
    expect(text("finding")).toBe("Nothing to show yet");
    expect(has("retry")).toBe(true);
    show(null, { board: { board: null, condition: "loading" } });
    expect(has("waiting")).toBe(true);
    expect(document.body.textContent).not.toContain("Nothing needs you");
    show(daysOf(withDrive), { board: { board: null, condition: "failed", reason: "slow" } });
    expect(text("finding")).toBe("Leave by 10:00 AM for Thing a");
    expect(text("needs-head")).toBe("What needs you isn't here yet");
  });
  const link = "https://discord.com/channels/@me/111111111111111111/222222222222222222";
  const ask = (words: string) => ({ ...toBoard(makeFixture(now)), items: [], waiting: [{ text: words, link, posted: now.toISOString(), item: null, offer: { card: link.split("/").pop()!, rev: "0123456789abcdef", choices: ["Yes", "No"].map((label) => ({ label, strong: false })) } }] });
  const thing = (over: object) => ({ ...makeLife(now), things: [{ k: "form", t: "Post the form", a: "farm" as const, who: "me" as const, when: "later" as const, ...over }] });
  const NEED = /^need-(thing|ask|private)-[^-]+$/;
  test("a question of Cain's is only that there is one until the lock is open, and never takes a thing's place or day", async () => {
    const own = { shows: "all" as const, choice: { q: "Post the form?", opts: [{ t: "Yes" }, { t: "No" }] }, when: "now" as const, by: "2027-01-06" };
    for (const open of [false, true]) {
      if (open) await act(async () => void (await unlock(async () => true)));
      show(daysOf([]), { board: { board: ask("Post the form?") }, life: thing(own) });
      expect(screen.getAllByTestId(NEED)).toHaveLength(2);
      expect(text("need-thing-form")).toContain("Due tomorrow");
      expect(has("need-ask-222222222222222222-open")).toBe(open);
      expect(has("need-ask-locked")).toBe(!open);
    }
    act(shut);
  });
  test("a failure of the board is never hidden by one of the calendar, and the age is the older one's", () => {
    const old = { condition: "failed" as const, reason: "slow" as const, made: momentOf(now.getTime() - 5 * 86_400_000) };
    const said = troubleOf(old, { days: daysOf([], { made: momentOf(now.getTime() - 7_200_000) }), reason: null, offline: false }, now)!.text;
    expect(said).toMatch(/^The site is taking too long to answer\. Your calendar has no update either\. .*(Dec 31|Thursday)/);
    expect(troubleOf(old, { days: daysOf([]), reason: null, offline: false }, now)!.text).toContain("The site is taking too long");
    expect(troubleOf(old, { days: daysOf([]), reason: "signin", offline: false }, now)!.action).toBe("signin");
  });
  test("nothing needs you is said only when all of it was checked", () => {
    const none = { ...makeLife(now), things: [] };
    const empty = { ...toBoard(makeFixture(now)), items: [], waiting: [] };
    show(daysOf([]), { life: none, board: { board: empty } });
    expect(text("needs-head")).toBe("Nothing needs you");
    expect(has("rest")).toBe(true);
    const mail = (day: number) => ({ state: "open" as const, body: { v: 1 as const, made: momentOf(now.getTime() - day * 86_400_000), more: 0, first: [], wait: [] } as never });
    for (const over of [
      { life: none, board: { board: null, condition: "failed" as const, reason: "slow" as const } },
      { life: none, board: { board: empty, condition: "failed" as const, reason: "slow" as const } },
      ...(["ready", "stale"] as const).map((condition) => ({ life: none, board: { board: { ...empty, madeAt: momentOf(now.getTime() - 3 * 86_400_000) }, condition } })),
      { life: none, board: { board: empty }, owed: mail(3) },
      ...(["none", "waiting", "opening", "add", "nokey", "noboard"] as const).map((state) => ({ life: none, board: { board: empty }, owed: { state } })),
      { life: none, live: { state: "open", body: { ...none, made: momentOf(now.getTime() - 3 * 86_400_000) } }, board: { board: empty } },
      { life: null, live: { state: "none", body: null }, board: { board: empty } },
    ]) {
      show(daysOf([]), over);
      expect(text("needs-head")).toBe("What needs you couldn't all be checked");
      expect(text("unchecked")).toMatch(/^Couldn't be checked just now: (Cain's questions|your mail|your list)\.$/);
      expect(document.body.textContent).not.toMatch(/Nothing needs you|Nothing is late/);
      show(null, over);
      expect(document.body.textContent).not.toContain("Nothing needs you");
    }
    for (const state of ["waiting", "opening", "joining"] as const) {
      show(daysOf([]), { life: none, board: { board: empty }, owed: { state, never: true } }); // no list of his mail ever came: nothing to say
      expect(text("needs-head")).toBe("Nothing needs you");
      expect(has("unchecked")).toBe(false);
    }
    const sky = skyOf(daysOf([]), [], true, now);
    expect(spoken(sky, [], 3, true, null, "Couldn't be checked just now: your list.")).toMatch(/Couldn't be checked just now: your list\.$/);
  });
  test("a calendar over a day old says so itself, with no strip and no empty day", () => {
    show(daysOf([], { made: momentOf(now.getTime() - 3 * 86_400_000) }), { life: { ...makeLife(now), things: [] } });
    expect(document.body.textContent).toContain("too old to go by for today");
    expect(has("strip") || has("free")).toBe(false);
  });
});

describe("his workout's row", () => {
  const life = { ...makeLife(now), moves: { whole: "2027-01-05", next: "B" as const, did: [{ d: "2027-01-05", n: "A" as const, m: 41 }] } };
  const inside = (id: string) => screen.getByTestId(id).contains(screen.getByTestId("move"));
  const after = (id: string) => !!(screen.getByTestId(id).compareDocumentPosition(screen.getByTestId("move")) & Node.DOCUMENT_POSITION_FOLLOWING);
  const size = (w: number) => act(() => void ((mockWidth = w), window.dispatchEvent(new Event("resize"))));
  afterEach(() => size(390));
  test("on a wide window it tops the second column, whatever needs him and with nothing left of the day too", () => {
    size(1400);
    for (const days of [daysOf(withDrive), daysOf([]), null]) {
      show(days, { life, live: { body: life } });
      expect(inside("needs")).toBe(false);
      const column = screen.getByTestId("move").parentElement!;
      expect(column.contains(screen.getByTestId("needs"))).toBe(false);
      expect(column.firstElementChild).toBe(screen.getByTestId("move"));
    }
  });
  test("its day is the list's own, whatever zone the calendar or this device is in", () => {
    const west = { ...life, tz: "Pacific/Pago_Pago" }; // still the 4th there
    show(daysOf([]), { life, live: { body: west } });
    expect(screen.queryByTestId("move")).toBeNull();
    show(daysOf([]), { life, live: { body: { ...west, moves: { ...life.moves, whole: "2027-01-04", did: [{ d: "2027-01-04", n: "A" as const }] } } } });
    expect(screen.getByTestId("move").textContent).toContain("Workout done");
  });
  test("on the phone it is under what needs him, so it never pushes that down", () => {
    show(daysOf(withDrive), { life, live: { body: life } });
    expect(after("needs")).toBe(true);
  });
});

describe.each([375, 1280])("what is ahead, at %i wide", (width) => {
  // The page measures again only when it is told that its size changed.
  const wide = (n: number) => ((mockWidth = n), act(() => void window.dispatchEvent(new Event("resize"))));
  beforeEach(() => void wide(width));
  afterEach(() => void (wide(390), act(shut)));
  const before = (a: string, b: string) => !!(screen.getByTestId(a).compareDocumentPosition(screen.getByTestId(b)) & Node.DOCUMENT_POSITION_FOLLOWING);
  const shed = (k: string, over: object = {}) => ({ k, t: `Shed ${k}`, a: "home" as const, who: "me" as const, when: "week" as const, shows: "all" as const, next: "Pick the wood", steps: [{ t: "Measure", s: "done" as const }, { t: "Pick the wood", s: "now" as const }], ...over });
  const row = (k: string) => (screen.queryByTestId(`big-${k}`) ?? screen.getByTestId(`need-thing-${k}`)).textContent!;
  const put = (things: object[], days: DaysAhead | null = null) => show(days, { life: { ...makeLife(now), things } as Life });
  test("the next five by day, his own and the family's, each opening as on Calendar; work isn't in it", () => {
    const six = [ev("b", at(8, 0, 6), at(9, 0, 6)), ev("f", at(17, 0, 6), at(18, 0, 6), { c: "family" }), ...[9, 10, 11, 12].map((d) => ev(`n${d}`, at(8, 0, d), at(9, 0, d)))];
    show(daysOf([...withDrive, ...six], { work: [[at(9, 0, 7), at(17, 0, 7)]] }));
    expect(text("ahead")).toBe("Coming upTomorrowThing b8:00 AM to 9:00Thing f5:00 PM to 6:00SaturdayThing n98:00 AM to 9:00SundayThing n108:00 AM to 9:00MondayThing n118:00 AM to 9:00Calendar");
    expect(before("needs", "ahead")).toBe(true);
    fireEvent.click(screen.getByTestId("ahead-b"));
    expect(text("event-when")).toMatch(/8:00 AM/);
    fireEvent.click(screen.getByTestId("calendar"));
    expect(mockPush).toHaveBeenLastCalledWith("/days");
  });
  test("nothing ahead is the one row; no calendar is no row; what lasts all of today is on the page", () => {
    show(daysOf([ev("h", "2027-01-05", "2027-01-06", { p: PLACE })]));
    expect([text("finding"), text("ahead"), has("left-h")]).toEqual(["All day: Thing h", "Calendar", false]);
    show(daysOf(["h", "j"].map((k) => ev(k, "2027-01-05", "2027-01-06", { p: PLACE }))));
    expect([text("finding"), has("left-h"), has("left-j")]).toEqual(["Two things all day", true, true]);
    show(null);
    expect([has("ahead"), has("calendar")]).toEqual([false, false]);
    expect(aheadOf(daysOf([ev("b", at(8, 0, 6), at(9, 0, 6))], { made: momentOf(now.getTime() - 25 * 3_600_000) }), now)).toEqual([]);
  });
  test("what the title names is listed nowhere else, and what it can't say whole is", () => {
    const next = [ev("b", at(8, 0, 6), at(9, 0, 6)), ev("c", at(10, 0, 6), at(11, 0, 6))];
    show(daysOf(next));
    expect([document.body.textContent!.split("Thing b").length - 1, has("ahead-b"), has("ahead-c")]).toEqual([1, false, true]);
    show(daysOf([{ ...next[0], t: "Thing b ".repeat(9).trim() }]));
    expect(has("ahead-b")).toBe(true);
    show(daysOf(withDrive));
    expect([has("left-a"), has("ahead-a")]).toEqual([false, false]);
  });
  test("one just after midnight that he leaves for tonight is there once, and a trip he is on isn't ahead", () => {
    const night = [ev("n", at(0, 30, 6), at(2, 0, 6), { p: PLACE }), ev("d", at(23, 50), at(0, 30, 6), { c: "drive", o: "n" })];
    show(daysOf([...withDrive, ...night, ev("trip", "2027-01-04", "2027-01-08")]));
    expect([screen.queryAllByTestId(/^(left|ahead)-n$/).length, has("ahead-trip"), has("left-trip")]).toEqual([1, false, true]);
    expect(tomorrowSay(daysOf([...night, ev("trip", "2027-01-04", "2027-01-08")]), now)).toBe("Tomorrow you have one thing on your calendar.");
  });
  test("a bare number in a name is no amount, and one that is paid is", () => {
    const says = (t: string) => sumless({ k: "x", a: "work", t, steps: [] } as never).t === t;
    expect(["Course 360", "Data 360 exam", "Plan for room 214"].filter((t) => !says(t))).toEqual([]);
    expect(["Shed for $900", "Pay 900 for the shed", "Put 900 bucks aside", "Shed, 4,200", "Shed, 900k", "$500", "€450 roof", "450 dollars for roof", "Roof patch $450", "450 USD roof"].filter(says)).toEqual([]);
  });
  test("an amount is taken out of a name, and a name that is nothing without it has plain words", () => {
    for (const [name, left] of [
      ["Roof patch $450", "Roof patch"], ["€450 roof", "roof"], ["450 dollars for roof", "roof"], ["Roof (1,200 USD)", "Roof"], ["Roof $1.5 million", "Roof"], ["Data 360 exam", "Data 360 exam"], ["Data 360, $200", "Data 360"],
      ["Roof 4500 CAD", "Roof"], ["Roof 450 quid", "Roof"], ["Roof, $450, kitchen", "Roof, kitchen"], ["Roof ($450) kitchen", "Roof kitchen"], ["Roof (kitchen) $450", "Roof (kitchen)"], ["CAD drawing", "CAD drawing"], ["Roof$450", "Roof"], ["Roof US$450", "Roof"], ["Buy $20 K cups", "Buy K cups"], ["Roof $450 for the barn", "Roof for the barn"], ["Zebra 12 run $50", "Zebra 12 run"],
      ...["Roof between $450 and $600", "Roof under $450", "Roof under $450 this week", "Order $450 of gravel", "Roof $400-500", "Roof 400 or 500 dollars", "400-$500 roof", "$500", "Pay $500", "Roof $4 500", "Roof 4 500 €", "Roof 4,200", "Roof four hundred dollars", "Roof, $400-$500", "CAD 4500 roof", "CAD 101 class", "3 x $50 zebra", "Roof $450/month", "Roof $50 each", "Lunch $12.50-15", "Lunch 4.50-5.50 dollars", "Roof 400-1,500 dollars", "Roof $450 + 500", "Roof $450 + 300 extras", "Roof $450, maybe 600", "Roof $450 (was 600)", "Roof $4500 + 1500 extras"].map((t) => [t, "Plain"]),
    ]) expect([name, noSum(name, "Plain")]).toEqual([name, left]);
    // In an event or a place a bare number is its own, unless a word for paying or a mark makes it money.
    for (const name of ["Flight 1234 to Zebra", "Room 2210", "12045 Zebra Road", "Zebra run 360", "Zebra feed, 50 pounds"]) expect(noSum(name, "Plain", true)).toBe(name);
    for (const [name, left] of [["Flight 1234 to Zebra, $450", "Flight 1234 to Zebra"], ["12045 Zebra Road, 450 CAD", "12045 Zebra Road"], ["Flight $4 500", "Plain"]]) expect(noSum(name, "Plain", true)).toBe(left);
    for (const name of ["Pay the zebra man 1500", "Zebra barn $1500", "1,500 dollars for the barn", "Deposit 12000"]) expect(noSum(name, "Plain", true)).not.toMatch(/\d/);
  });
  test("no piece of an amount is ever left, in any words, with any mark, beside any other number, and no text takes long", () => {
    const sums = ["$45", "$4.50", "$4,500", "$4 500", "$ 45", "US$45", "€45", "45 €", "45$", "45 dollars", "4.50 dollars", "4,500 bucks", "45k dollars", "$4.5k", "$45 million", "4500 CAD", "CAD 4500", "45 pesos", "$45 USD"];
    const more = ["", "-54", "–54", "-$54", " - 54", "/54", " to 54", " or $54", " + 54", ", 54", ", maybe 54", " (was 54", " x 5", ".5", ",555", " to fifty", ", or forty-five", "-fifty"];
    const left: string[] = [];
    for (const a of sums) for (const m of more) for (const pre of ["", "Roof ", "Roof, ", "Roof (", "Data 360, ", "Zebra 12 run ", "Roof 54 ", "Roof 54-", "Roof 5 x ", "Roof forty ", "Roof forty to "]) for (const post of ["", ".", ")", " kitchen", ", kitchen", " kitchen 5"]) for (const event of [false, true]) {
      const s = pre + a + m + post, said = noSum(s, "Plain", event);
      if (/[45]|[^\s\p{L}\d)]$|\p{Sc}|dollars|bucks|pesos|CAD|USD|million|fifty|forty/u.test(said)) left.push(`${s} -> ${said}`);
    }
    expect(left).toEqual([]);
    const from = performance.now();
    for (const s of ["!".repeat(40_000) + "$45", "$45" + "-".repeat(40_000) + "a", "a-".repeat(20_000) + "$45", "1,".repeat(20_000) + "a", "$45" + " ".repeat(40_000) + "x"]) noSum(s, "Plain", true);
    expect(performance.now() - from).toBeLessThan(2_000);
  });
  test("an event's amount is nowhere on Today, by eye or by ear: the title, the rest of today, all day and what is ahead", async () => {
    await act(async () => void (await unlock(async () => true)));
    const sum = (k: string, from: string, to: string, over = {}) => ev(k, from, to, { t: `Roof ${k} $450`, ...over });
    const late = [ev("z", at(20), at(21), { t: "$500" }), sum("f", at(21), at(22), { c: "family" })];
    const day = ev("h", "2027-01-05", "2027-01-06", { t: "€450 fair" }), ahead = [sum("n", at(8, 0, 6), at(9, 0, 6)), sum("m", at(8, 0, 7), at(9, 0, 7), { c: "family" })];
    const page = () => [document.body.innerHTML, spy.mock.calls.join()].join();
    const spy = jest.fn();
    for (const some of [[sum("a", at(10, 30), at(11), { p: `12 Mill Lane, $450` }), ev("d", at(10), at(10, 30), { c: "drive", o: "a" }), ...late, day, ...ahead], [day], ahead]) {
      show(daysOf(some));
      expect(page()).not.toMatch(/450|500|[$€]/);
    }
    show(daysOf([...withDrive, ...late, ...ahead]));
    expect([screen.getByTestId("ahead-n").getAttribute("aria-label"), text("ahead-m")]).toEqual([expect.stringMatching(/^Roof n, /), expect.stringContaining("Roof m")]);
    if (width > 1000) expect([text("left-z"), text("left-f")]).toEqual([expect.stringContaining("Something on your calendar"), expect.stringContaining("Roof f")]);
  });
  test("nor is one in a thing, a danger, a good one or a question of Cain's, which is answered where it is read whole", async () => {
    await act(async () => void (await unlock(async () => true)));
    const link = "https://discord.com/channels/@me/111111111111111111/222222222222222222";
    const ask = (words: string, yes: string, n: number) => ({ text: words, link: link.slice(0, -1) + n, posted: now.toISOString(), item: null, offer: { card: `${link.split("/").pop()!.slice(0, -1)}${n}`, rev: "0123456789abcdef", choices: [yes, "No"].map((label) => ({ label, strong: false })) } });
    const board = { ...toBoard(makeFixture(now)), items: [], waiting: [ask("Roof for $450?", "Yes", 1), ask("Which roof?", "The $450 one", 2)] } as never;
    const plain = (k: string, over: object) => shed(k, { steps: undefined, t: `Roof ${k} $450`, next: "Order it, 450 dollars", ...over });
    show(daysOf([]), { board: { board }, life: { ...makeLife(now), things: [plain("a", { when: "now", mine: "Spend 450 dollars" }), plain("b", { who: "cain", danger: true }), plain("c", { when: "later" })] } as Life });
    expect(document.body.innerHTML).not.toMatch(/450|[$€]/);
    expect([has("need-thing-a"), has("risk-b")]).toEqual([true, true]);
    fireEvent.click(screen.getAllByText("Roof")[0]);
    expect(mockPush).toHaveBeenLastCalledWith("/needs-you");
  });
  test("three are drawn large at most, those that need him counted in, and his own part of one is said", async () => {
    await act(async () => void (await unlock(async () => true)));
    put([..."abcd".split("").map((k) => shed(k, { when: "now", danger: true })), shed("e")]);
    expect([screen.getAllByTestId("bar").length, has("need-thing-d"), has("big-e")]).toEqual([3, true, false]);
    const part = (over: object) => (put([shed("a", { when: "now", mine: "Ring the mill", next: "Sign the plan", ...over })]), row("a"));
    expect(part({})).toMatch(/Your part: Ring the mill.*Next: Sign the plan/);
    expect(part({ mine: "Ring for $450" })).not.toMatch(/450/);
    for (const over of [{ mine: "sign the plan." }, { choice: { q: "Which wood?", opts: [{ t: "Oak" }, { t: "Ash" }], pick: 0 } }]) expect(part(over)).not.toMatch(/Your part/);
  });
  test("of five big projects with two that need him three are drawn large, each once, and the line under them says how many more are on Load", async () => {
    await act(async () => void (await unlock(async () => true)));
    const five = [..."ab"].map((k) => shed(k, { when: "now" })).concat([..."cde"].map((k) => shed(k, { who: "cain", next: undefined, by: "2027-01-15" }) as never));
    put(five);
    const drawn = () => screen.queryAllByTestId(/^(need-thing|big|risk|good)-[a-e]$/).map((n) => n.getAttribute("data-testid"));
    expect([screen.getAllByTestId("bar").length, drawn()]).toEqual([3, ["need-thing-a", "need-thing-b", "big-c"]]);
    expect(text("to-load")).toContain("Two more big projects are on Load");
    fireEvent.click(screen.getByTestId("to-load"));
    expect(mockPush).toHaveBeenLastCalledWith("/load");
    put([shed("x", { when: "now" }), ...five]);
    expect([drawn(), text("to-load")]).toEqual([["need-thing-a", "big-b"], expect.stringContaining("Three more big projects are on Load")]);
    put(five.slice(0, 4));
    expect(text("to-load")).toContain("One more big project is on Load");
    put(five.slice(0, 3));
    expect(text("to-load")).not.toContain("more");
  });
  test("with the lock open no project on Today shows an amount, in its name, its steps or what is next, and none of Money's is there", async () => {
    await act(async () => void (await unlock(async () => true)));
    put([
      shed("a", { t: "Shed for $900", next: "Pay the 4,200 dollar deposit" }),
      shed("b", { next: undefined, steps: [{ t: "Spend 300 dollars", s: "now" }] }),
      shed("c", { next: "Call a licensed builder" }),
      shed("m", { a: "money" }),
    ]);
    expect([row("a"), row("b")].map((s) => s.includes("Tap for the details"))).toEqual([true, true]);
    expect(row("a")).toMatch(/^Shed[A-Z]/);
    expect(row("c")).toContain("Next: Call a licensed builder");
    expect([has("big-m") || has("need-thing-m"), /900|4,200|300|Tap for the details\.?Next|Next: Tap/.test(document.body.innerHTML)]).toEqual([false, false]);
  });
  test("a project that a question of Cain's stands for, or that is among the dangers, isn't drawn again", async () => {
    await act(async () => void (await unlock(async () => true)));
    const link = "https://discord.com/channels/@me/111111111111111111/222222222222222222";
    const board = { ...toBoard(makeFixture(now)), items: [], waiting: [{ text: "Which wood?", link, posted: now.toISOString(), item: "Q7", offer: null }] } as never;
    show(null, { board: { board }, life: { ...makeLife(now), things: [shed("a", { row: "Q7" }), shed("b"), shed("c", { who: "cain", next: undefined, by: "2027-01-15", danger: true })] } as Life });
    expect(screen.queryAllByTestId(/^(need-thing|big|risk|good)-[abc]$/).map((n) => n.getAttribute("data-testid"))).toEqual(["need-thing-b", "risk-c"]);
  });
  test("aloud it is how many and when, never a name", () => {
    expect(tomorrowSay(daysOf([ev("b", at(8, 0, 6), at(9, 0, 6)), ev("f", at(17, 0, 6), at(18, 0, 6))]), now)).toBe("Tomorrow you have two things on your calendar.");
    expect(tomorrowSay(daysOf([]), now)).toBeNull();
  });
  test("his projects stand here once each with their steps, three at most, and a row to Load", () => {
    // With his move, or with a day close by; Cain's with neither stays on Load.
    put([shed("a", { when: "now", by: "2027-01-05" }), shed("b"), shed("c", { who: "cain", next: undefined, by: "2027-01-15" }), shed("d", { who: "cain", next: undefined }), shed("e"), shed("f")], daysOf(withDrive));
    for (const k of "abcdef") expect([k, screen.queryAllByText(`Shed ${k}`).length]).toEqual([k, k === "d" || k === "c" || k === "f" ? 0 : 1]);
    expect(screen.getByTestId("need-thing-a").textContent).toContain("Pick the wood");
    expect(before("needs", "projects")).toBe(true);
    fireEvent.click(screen.getByTestId("to-load"));
    expect(mockPush).toHaveBeenLastCalledWith("/load");
    put([shed("c", { who: "cain", next: undefined, by: "2027-01-15" }), shed("d", { who: "cain", next: undefined })]);
    expect([has("big-c"), has("big-d")]).toEqual([true, false]);
    put([{ ...shed("a"), steps: undefined }]);
    expect(has("projects")).toBe(false);
  });
});
