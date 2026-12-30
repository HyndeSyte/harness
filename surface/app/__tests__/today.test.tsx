import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { needsYou } from "../src/model";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { momentOf, type DayEvent, type DaysAhead } from "../../shared/calendar";
import type { Life } from "../../shared/life";
import { dayOf, entries } from "../src/calendar";
import { CALENDAR_OFF, CalendarContext, type Calendar } from "../src/calendar-live";
import type { BoardState } from "../src/data";
import { makeFixture, makeLife } from "../src/dev/fixture";
import type { Need } from "../src/life";
import { OwedContext, OWED_OFF } from "../src/owed-live";
import { toBoard } from "../src/snapshot";
import { skyOf, spoken, stripOf, troubleOf } from "../src/today";

// Today on the days it is easy to get wrong: nothing on, a thing with no place, an old copy, no signal, no calendar.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), useLocalSearchParams: () => ({}), usePathname: () => "/", Redirect: () => null }));
let mockWidth = 390;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
let mockLife: Life | null = null;
let mockLive: unknown = null;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive ?? { state: "off", body: null }, things: mockLife && jest.requireActual("../src/life").laid(mockLife, [], "2027-01-05") }) }));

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
});

describe("the strip", () => {
  const strip = (days: DaysAhead, t = now, width = 375) => stripOf(dayOf(days, entries(days), "2027-01-05", t)!, t, width);
  test("each thing at its time, inside the band, none over another", () => {
    const s = strip(daysOf([...withDrive, ev("b", at(10, 45), at(12)), ev("c", at(21, 30), at(23)), ev("z", at(5), at(5, 30))], { work: [[at(9), at(17)]] }))!;
    const labels = s.marks.filter((m) => m.label);
    expect(labels.map((m) => m.label)).toEqual(["5:00", "10:30", "9:30"]);
    expect(s.marks.find((m) => m.k === "b")!.label).toBeNull();
    for (const [i, m] of labels.entries()) {
      expect(m.x).toBeGreaterThanOrEqual(0);
      expect(m.x + m.w).toBeLessThanOrEqual(375);
      if (i) expect(m.x).toBeGreaterThan(labels[i - 1].x + labels[i - 1].w);
    }
    expect(s.works).toHaveLength(1);
    expect(s.now).toBeGreaterThan(0);
    expect(s.spoken).toContain("work at 9:00 AM");
    expect(s.spoken).toContain("something at 10:45 AM");
    expect(s.spoken).not.toContain("Thing");
  });
  test("a day with no times has none, and all day is no time", () => {
    expect(strip(daysOf([]))).toBeNull();
    expect(strip(daysOf([ev("l", "2027-01-05", "2027-01-06")]))).toBeNull();
  });
});

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const text = (id: string) => screen.getByTestId(id).textContent;
const has = (id: string) => screen.queryByTestId(id) !== null;
const show = (days: DaysAhead | null, { cal = {}, board = {}, life = null, live = null, owed = {} }: { cal?: Partial<Calendar>; board?: Partial<BoardState>; life?: Life | null; live?: unknown; owed?: Partial<typeof OWED_OFF> } = {}) => {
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
            </OwedContext.Provider>
          </SheetProvider>
        </ToastProvider>
      </SafeAreaProvider>
    </CalendarContext.Provider>,
  );
};

describe("the page", () => {
  test("no amount of money is on it: a question with one opens where it is whole, and isn't answered here", () => {
    const row = (n: number, text: string) => ({ text, link: `https://discord.com/channels/@me/100/20${n}`, posted: now.toISOString(), item: null });
    show(daysOf([]), { board: { board: { ...toBoard(makeFixture(now)), waiting: [row(1, "Pay the made-up shop $1,250 today?"), row(2, "Is the made-up plan right?")] } }, life: { v: 1, made, tz: "UTC", things: [], duties: [], more: 0 } });
    expect(document.body.innerHTML).not.toMatch(/\$|1,250/);
    mockPush.mockClear();
    act(() => void fireEvent.click(screen.getByText("Pay the made-up shop today?")));
    expect(mockPush).toHaveBeenCalledWith("/needs-you");
  });
  test("no number of what speaks of money is on it, named or read out, whatever says it: an event, an email, a question or its answers", () => {
    const row = (n: number, text: string, labels: string[]) => ({ text, link: `https://discord.com/channels/@me/100/30${n}`, posted: now.toISOString(), item: null, offer: { card: `30${n}`, rev: "a".repeat(16), choices: labels.map((label) => ({ label, strong: false })) } });
    const thing = { k: "t1", a: "farm" as const, t: "Which made-up saddle", who: "him" as const, next: "Pick one", cost: "812" };
    const matter = (k: string, what: string, who: string, over = {}) => ({ k, what, who, w: "office" as const, n: "lapses" as const, since: "2027-01-04", ...over });
    show(
      daysOf([ev("a", at(10, 30), at(11, 30), { t: "Made-up fence cash 8641", p: PLACE }), ev("d", at(10), at(10, 30), { c: "drive", o: "a", t: "Drive to made-up fence 8641" }), ev("b", at(14), at(15), { t: "8642 dollars", p: "8643 cash at the gate" }), ev("c", at(16), at(17), { t: "Room 12" })]),
      {
        board: { board: { ...toBoard(makeFixture(now)), items: [], asks: {}, waiting: [row(1, "Which made-up size?", ["$8644", "$8645"]), row(2, "Which made-up saddle", ["Take 8646", "None"]), row(3, "Is stall 7 right?", ["Yes", "No"])] } },
        life: { v: 1, made, tz: "UTC", things: [thing], duties: [], more: 0 } as never,
        owed: { state: "open", body: { v: 1, made, tz: "UTC", read: made, stop: null, more: 0, items: [matter("m1", "Pay 8647 to the made-up shop", "Shop 8648"), matter("m2", "Answer before the 8649", "Made-up shop", { n: "costs" })] } as never },
      },
    );
    if (has("more")) act(() => void fireEvent.click(screen.getByTestId("more")));
    const html = document.body.innerHTML.replaceAll(encodeURIComponent(PLACE), "");
    expect(html).not.toMatch(/864\d|812/);
    for (const s of ["Made-up fence", "Which made-up size?", "Which made-up saddle", "Is stall 7 right?"]) expect(html).toContain(s);
  });
  test("a private question on the older list has no to-do line under it", () => {
    const fresh = toBoard(makeFixture(now));
    const item = needsYou(fresh)[0];
    const seen = (area: "farm" | "health") => {
      show(daysOf([]), { board: { board: { ...fresh, items: [{ ...item, area }], waiting: [] } }, life: null });
      const has = document.body.textContent!.includes("To do ·");
      cleanup();
      return has;
    };
    expect([seen("farm"), seen("health")]).toEqual([true, false]);
  });
  test("with no list here to check it against, a question isn't shown or read out: only that there is one, which opens where the lock is", () => {
    const row = { text: "Is the made-up plan right?", link: "https://discord.com/channels/@me/100/203", posted: now.toISOString(), item: null };
    const board = { board: { ...toBoard(makeFixture(now)), items: [], waiting: [row] } };
    show(daysOf([]), { board, life: null, live: { state: "none", body: null } });
    expect(document.body.innerHTML).not.toContain("made-up plan");
    mockPush.mockClear();
    act(() => void fireEvent.click(screen.getByText("A question from Cain")));
    expect(mockPush).toHaveBeenCalledWith("/needs-you");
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
    expect(text("more")).toBe("Two more");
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
    // With no list of his here, it can't know that nothing is late.
    show(daysOf([]));
    expect(has("rest")).toBe(false);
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
  const ask = (words: string) => ({ ...toBoard(makeFixture(now)), items: [], waiting: [{ text: words, link, posted: now.toISOString(), item: null }] });
  const thing = (over: object) => ({ ...makeLife(now), things: [{ k: "form", t: "Post the form", a: "farm" as const, who: "me" as const, when: "later" as const, ...over }] });
  const NEED = /^need-(thing|ask|private)-[^-]+$/;
  test("a question of Cain's is never lost to a thing of the same name, and keeps its own way to answer", () => {
    // Not near, so the list alone wouldn't show it.
    show(daysOf([]), { board: { board: ask("Post the form") }, life: thing({}) });
    expect(has("need-ask-222222222222222222-open")).toBe(true);
    // Near, so both would show: one row, the question's, with the day.
    show(daysOf([]), { board: { board: ask("Post the form") }, life: thing({ when: "now", by: "2027-01-06" }) });
    expect(screen.getAllByTestId(NEED)).toHaveLength(1);
    expect(has("need-ask-222222222222222222-open")).toBe(true);
    expect(text("need-ask-222222222222222222")).toContain("Due tomorrow");
    // About his health: that there is one, and nothing of it.
    show(daysOf([]), { board: { board: ask("Post the form") }, life: thing({ a: "health" }) });
    expect(document.body.textContent).not.toContain("Post the form");
    expect(document.body.textContent).toContain("Something private needs your answer");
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
    const sky = skyOf(daysOf([]), [], true, now);
    expect(spoken(sky, [], 3, true, null, "Couldn't be checked just now: your list.")).toMatch(/Couldn't be checked just now: your list\.$/);
  });
  test("a calendar over a day old says so itself, with no strip and no empty day", () => {
    show(daysOf([], { made: momentOf(now.getTime() - 3 * 86_400_000) }), { life: { ...makeLife(now), things: [] } });
    expect(document.body.textContent).toContain("too old to go by for today");
    expect(has("strip") || has("free")).toBe(false);
  });
});
