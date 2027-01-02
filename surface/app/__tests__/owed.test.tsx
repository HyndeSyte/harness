import { QueryClient, QueryClientProvider, dehydrate } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useCallback, useState, type ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { momentOf } from "../../shared/calendar";
import { mailProblem, sealMail, type MailOwed, type Matter } from "../../shared/mail";
import { DEVICE_HEADER } from "../../shared/sealed";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { TOLD_KEY } from "../src/act-keep";
import { AnsweringProvider, useAnswering, type WebEnv } from "../src/answering";
import { BOARD_KEY, persistOptions, type BoardState } from "../src/data";
import type { StoredDevice } from "../src/device";
import { makeFixture } from "../src/dev/fixture";
import { OPEN_MAIL, SHOWN, byLine, dayWord, findLine, heading, homeRow, mark, readLines, sorted, sub, spoken, whoLine } from "../src/owed";
import { OWED_OFF, OwedContext, useOwed, useOwedLive, type Owed } from "../src/owed-live";
import { toBoard, type Board } from "../src/snapshot";
import { countCrypto, settle } from "./fixtures/settle";

// The mail he owes on the site: what a list becomes on the page and on Home, that nothing is called "nothing waiting"
// unless the mail was read lately, and that this device takes it from /mail as it takes his calendar. Made-up people.
const mockPush = jest.fn();
let mockPath = "/owed";
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), usePathname: () => mockPath, Redirect: () => null }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));

import Home from "../src/app/cain";
import OwedMail from "../src/app/owed";
import { Matters } from "../src/components/Owed";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

// Far above any wait in here, as in calendar.test.tsx.
jest.setTimeout(60_000);
// Thursday January 7, 2027, 9:00 in the morning (the tests run in UTC, and home here is UTC).
const now = new Date(2027, 0, 7, 9, 0);
const TODAY = "2027-01-07";
const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
// A key as home mints it is 22 characters; the tests name a matter by its first letter.
const key = (k: string) => `${k}-made-up-key-000000000`.slice(0, 22);
const T = (id: string) => id.replace(/^(matter|find|open|left)-(.+)$/, (_, kind: string, k: string) => `${kind}-${key(k)}`);
const text = (id: string) => screen.getByTestId(T(id)).textContent;
const label = (id: string) => screen.getByTestId(T(id)).getAttribute("aria-label");
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(T(id))));
const setBoard = (at: Date, board = toBoard(makeFixture(at))) => (mockState = { board, condition: "ready", reason: null, refreshing: false, now: at, refresh: async () => {} });
const page = (el: ReactElement) => (
  <SafeAreaProvider initialMetrics={metrics}>
    <ToastProvider>
      <SheetProvider>{el}</SheetProvider>
    </ToastProvider>
  </SafeAreaProvider>
);
const show = (list: MailOwed | null, over: Partial<Owed> = {}, el = <OwedMail />) => {
  setBoard(now);
  return render(<OwedContext.Provider value={{ ...OWED_OFF, state: list ? "open" : "none", body: list, ...over }}>{page(el)}</OwedContext.Provider>);
};
beforeEach(() => {
  mockPush.mockClear();
  mockPath = "/owed";
});
afterEach(cleanup);

const m = (k: string, over: Partial<Matter> = {}): Matter => ({ k: key(k), what: `Do thing ${k}`, who: `Sender ${k}`, w: "person", n: "keeps_waiting", since: "2027-01-05", ...over });
const school = m("a", { what: "Send the signed trip form back", who: "Maple School office", w: "office", n: "lapses", since: "2027-01-04", by: "2027-01-08", subj: "Trip form for Thursday" });
const dana = m("b", { what: "Tell Dana if Saturday works", who: "Dana Ortiz", since: "2027-01-06" });
const read = momentOf(now.getTime() - 8 * 60_000);
const listOf = (items: Matter[], over: Partial<MailOwed> = {}): MailOwed => {
  const l: MailOwed = { v: 1, made: momentOf(now.getTime() - 60_000), tz: "UTC", read, stop: null, items, more: 0, ...over };
  expect(mailProblem(l)).toBeNull();
  return l;
};

describe("a list as lines", () => {
  test("days are said from today; the last day carries what follows in fixed words", () => {
    expect(["2027-01-07", "2027-01-08", "2027-01-06", "2027-01-11", "2027-01-04", "2027-01-31", "2026-12-20"].map((d) => dayWord(d, TODAY))).toEqual(["today", "tomorrow", "yesterday", "Monday", "Monday", "January 31", "December 20"]);
    expect(byLine(school, TODAY)).toBe("Last day tomorrow, then it lapses");
    expect(byLine(m("x", { by: "2027-01-07", n: "costs" }), TODAY)).toBe("Last day today, then it costs more");
    expect(byLine(m("x", { by: "2027-01-11" }), TODAY)).toBe("Last day Monday");
    expect(byLine(m("x", { by: "2027-01-06", n: "lapses" }), TODAY)).toBe("Its last day was yesterday");
    // A last notice: the day was gone before the mail came.
    expect(byLine(m("x", { by: "2027-01-02", since: "2027-01-05" }), TODAY)).toBe("Its last day was Saturday");
    // Unsure: the date is said, never what follows.
    expect(byLine(m("x", { by: "2027-01-08", n: "lapses", u: true }), TODAY)).toBe("Last day tomorrow");
    expect(byLine(dana, TODAY)).toBeNull();
  });
  test("who waits, since when, and what the mailbox showed since", () => {
    expect(whoLine(school, TODAY)).toBe("Maple School office · since Monday");
    expect(whoLine(dana, TODAY)).toBe("Dana Ortiz · since yesterday · keeps waiting");
    expect(whoLine(m("x", { since: TODAY, n: "costs" }), TODAY)).toBe("Sender x · new today · costs more if left");
    expect(whoLine(m("x", { n: "unknown" }), TODAY)).toBe("Sender x · since Tuesday");
    expect(whoLine(m("x", { u: true }), TODAY)).toBe("Sender x · since Tuesday · not clear if anyone is waiting");
    expect(whoLine(m("x", { st: "replied", on: "2027-01-06" }), TODAY)).toBe("Sender x · since Tuesday · you replied yesterday, still open");
    expect(whoLine(m("x", { st: "archived", on: TODAY }), TODAY)).toBe("Sender x · since Tuesday · archived, not answered");
    expect(spoken(school, TODAY, true)).toBe("First. Send the signed trip form back. Last day tomorrow, then it lapses. Maple School office · since Monday");
    expect([findLine(school), findLine(dana)]).toEqual(["Find it in your mail: “Trip form for Thursday”, from Maple School office.", "Find it in your mail under Dana Ortiz."]);
  });
  test("at most three are shown; the unsure, the stepped back and the gone never take a place among them", () => {
    const l = listOf([m("1"), m("2", { u: true }), m("3", { f: true }), m("4"), m("5", { st: "left", on: TODAY, why: "reply" }), m("6"), m("7")]);
    const s = sorted(l);
    expect([s.first, s.wait, s.unsure, s.left].map((x) => x.map((y) => y.k[0]).join(""))).toEqual(["146", "37", "2", "5"]);
    expect(s.first.length).toBe(SHOWN);
  });
  test("the title counts what is sure, and gives only an age when the reading is behind or the copy old", () => {
    expect(heading(listOf([school, dana]), now)).toBe("Two things wait on you");
    expect(heading(listOf([school]), now)).toBe("One thing waits on you");
    expect(heading(listOf([m("u", { u: true })]), now)).toBe("Nothing clear in your Gmail is waiting on you");
    expect(heading(listOf([m("g", { st: "left", on: TODAY, why: "day" })]), now)).toBe("Nothing in your Gmail is waiting on you");
    const early = momentOf(now.getTime() - 3 * 3_600_000);
    for (const l of [listOf([], { read: early }), listOf([], { stop: "limit" }), listOf([school], { made: early, read: early })]) expect(heading(l, now)).toMatch(/^Mail you owe, as of /);
    expect(heading(listOf([], { read: null }), now)).toBe("Mail you owe");
  });
  test("the reading's age is by the clock now: past two hours nothing is called nothing waiting, however fresh the list", () => {
    const ago = (min: number) => momentOf(now.getTime() - min * 60_000);
    // Read two hours before the list was made, and the list 59 minutes old: 2 hours 59 in all.
    const old = listOf([], { made: ago(59), read: ago(179) });
    expect([heading(old, now), homeRow(old, now, null).title, sub(old, now)]).toEqual(["Mail you owe, as of 6:01\u00a0AM", "Mail not read since 6:01\u00a0AM", "Thursday, January 7"]);
    expect(heading(listOf([], { read: ago(121) }), now)).toBe("Mail you owe, as of 6:59\u00a0AM");
    expect(heading(listOf([], { read: ago(120) }), now)).toBe("Nothing in your Gmail is waiting on you");
    // Unreadable, or later than the list: the shape refuses both, and the page would still never say it.
    for (const read of ["zebra", momentOf(now.getTime() - 1000)]) {
      const l = { ...listOf([]), read };
      expect([heading(l, now), homeRow(l, now, null).title, readLines(l, now)]).toEqual(["Mail you owe", "It isn't known when your mail was last read", ["It isn't known when your mail was last read."]]);
    }
  });
  test("just after midnight, how far the mail was read says it was yesterday", () => {
    const night = new Date(2027, 0, 8, 0, 30), at = (min: number) => momentOf(night.getTime() - min * 60_000);
    const l = listOf([dana], { made: at(1), read: at(60) });
    expect([sub(l, night), homeRow(l, night, null).line]).toEqual(["Friday, January 8 · mail read to yesterday at 11:30\u00a0PM", "Read to yesterday at 11:30\u00a0PM."]);
  });
  test("a reading that stopped or fell behind is said in full, and why", () => {
    expect(readLines(listOf([school]), now)).toEqual([]);
    const early = momentOf(now.getTime() - 3 * 3_600_000);
    expect(readLines(listOf([], { read: early }), now)).toEqual(["Your mail hasn't been read since 6:00\u00a0AM. Newer mail isn't in this list."]);
    expect(readLines(listOf([], { stop: "limit", more: 2 }), now)).toEqual(["Your mail hasn't been read since 8:52\u00a0AM. Newer mail isn't in this list.", "The check stopped at this month's spending limit.", "2 more are kept at home and not shown here."]);
    // Home stopped counting at its cap: the page says so, and never a smaller number as if it were the whole.
    expect(readLines(listOf([school], { more: 9999 }), now)).toEqual(["9999 or more are kept at home and not shown here."]);
    expect([heading(listOf([school], { more: 9999 }), now), heading(listOf([school], { more: 2 }), now), heading(listOf([], { more: 1 }), now)]).toEqual(["At least 10000 things wait on you", "Three things wait on you", "One thing waits on you"]);
    expect(homeRow(listOf([school], { more: 9999 }), now, null).line).toBe("Last day tomorrow, then it lapses. At least 9999 more waiting. Read to 8:52\u00a0AM.");
    expect(homeRow(listOf([], { more: 3 }), now, null)).toEqual({ card: true, link: true, title: "Mail is waiting on you", line: "3 kept at home and not shown here. Read to 8:52\u00a0AM." });
    expect(homeRow(listOf([school], { more: 1 }), now, null).line).toBe("Last day tomorrow, then it lapses. One more waiting. Read to 8:52\u00a0AM.");
    expect(readLines(listOf([], { read: null, stop: "mailbox" }), now)).toEqual(["Your mail hasn't been read yet.", "Home can't reach your mailbox right now."]);
  });
});

describe("Home's one row", () => {
  test("it names one sender and why now; once he has seen the list it steps back to one quiet line", () => {
    const l = listOf([school, dana]);
    expect(homeRow(l, now, null)).toEqual({ card: true, link: true, title: "Mail: Maple School office is waiting", line: "Last day tomorrow, then it lapses. One more waiting. Read to 8:52\u00a0AM." });
    expect(homeRow(l, now, mark(l, now))).toEqual({ card: false, link: true, title: "Gmail: two still waiting, nothing new." });
    expect(homeRow(listOf([dana]), now, null).line).toBe("Read to 8:52\u00a0AM.");
    expect(homeRow(listOf([m("n", { since: TODAY })]), now, null).line).toBe("New today. Read to 8:52\u00a0AM.");
    expect(homeRow(listOf([m("w", { since: "2026-12-31" })]), now, null).line).toBe("Waiting a week. Read to 8:52\u00a0AM.");
  });
  test("it is loud again when a matter comes, goes or changes, and each day while a last day is near", () => {
    const l = listOf([school, dana]);
    const seen = mark(l, now);
    expect(mark(listOf([school, dana, m("c")]), now)).not.toBe(seen);
    expect(mark(listOf([school]), now)).not.toBe(seen);
    expect(mark(listOf([school, { ...dana, st: "archived", on: TODAY }]), now)).not.toBe(seen);
    expect(mark(l, new Date(now.getTime() + 3_600_000))).toBe(seen);
    // One more kept at home, which he can't see here, is something new too.
    expect(mark(listOf([school, dana], { more: 1 }), now)).not.toBe(seen);
    expect(homeRow(listOf([school, dana], { more: 1 }), now, seen).card).toBe(true);
    // The same list a day on, the form's last day now today.
    const next = new Date(2027, 0, 8, 9, 0), at = momentOf(next.getTime() - 60_000);
    expect(mark({ ...l, made: at, read: at }, next)).not.toBe(seen);
    // Nothing near: a new day alone changes nothing.
    const far = listOf([dana]);
    expect(mark({ ...far, made: at, read: at }, next)).toBe(mark(far, now));
    // Unsure ones never make it loud.
    expect(mark(listOf([school, dana, m("u", { u: true })]), now)).toBe(seen);
  });
  test("nothing waiting is said only of mail that was read; unsure ones get no name; old data says its age", () => {
    expect(homeRow(listOf([]), now, null)).toEqual({ card: false, link: false, title: "Nothing in your Gmail is waiting on you. Read to 8:52\u00a0AM." });
    expect(homeRow(listOf([m("u", { u: true }), m("v", { u: true })]), now, null)).toEqual({ card: false, link: true, title: "Gmail: nothing clear is waiting. 2 might need you." });
    const early = momentOf(now.getTime() - 3 * 3_600_000);
    for (const l of [listOf([], { read: early }), listOf([], { stop: "off" }), listOf([school], { made: early, read: early })])
      expect(homeRow(l, now, null)).toEqual({ card: true, link: true, title: expect.stringMatching(/^Mail not read since (6:00|8:52)\u00a0AM$/), line: "Newer mail may be missing from the list." });
    expect(homeRow(listOf([], { read: null }), now, null).title).toBe("Your mail hasn't been read yet");
  });
  test("on Home: the row leads to the page; where no list was ever opened Home says nothing, and one that is missed is said quietly", () => {
    setBoard(now);
    const home = (body: MailOwed | null, seen: string | null = null, lost = false) => render(<OwedContext.Provider value={{ ...OWED_OFF, state: body ? "open" : "none", body, seen, lost }}>{page(<Home />)}</OwedContext.Provider>);
    home(null);
    expect(screen.queryByTestId("mail-row")).toBeNull();
    cleanup();
    home(null, null, true);
    expect([label("mail-row"), screen.getByTestId("mail-row").getAttribute("role")]).toEqual(["The list of your mail isn't here right now.", "button"]);
    cleanup();
    const l = listOf([school, dana]);
    home(l);
    expect(label("mail-row")).toBe("Mail: Maple School office is waiting. Last day tomorrow, then it lapses. One more waiting. Read to 8:52\u00a0AM.");
    tap("mail-row");
    expect(mockPush).toHaveBeenCalledWith("/owed");
    cleanup();
    home(l, mark(l, now));
    expect(label("mail-row")).toBe("Gmail: two still waiting, nothing new.");
    cleanup();
    home(listOf([]));
    expect([text("mail-row"), screen.getByTestId("mail-row").getAttribute("role")]).toEqual(["Nothing in your Gmail is waiting on you. Read to 8:52\u00a0AM.", null]);
  });
});

describe("the page", () => {
  test("a full day: three lines and a fold, the first one named First, each one stop for a screen reader", () => {
    show(listOf([school, m("2", { by: "2027-01-11", n: "lapses" }), dana, m("4"), m("5"), m("6")]));
    expect([text("heading"), text("sub")]).toEqual(["Six things wait on you", "Thursday, January 7 · mail read to 8:52\u00a0AM"]);
    expect(label("matter-a")).toBe("First. Send the signed trip form back. Last day tomorrow, then it lapses. Maple School office · since Monday");
    expect(label("matter-b")).toBe("Tell Dana if Saturday works. Dana Ortiz · since yesterday · keeps waiting");
    expect(screen.queryByTestId(T("matter-4"))).toBeNull();
    expect([label("fold"), screen.getByTestId("fold").getAttribute("aria-expanded")]).toEqual(["3 more can wait", "false"]);
    tap("fold");
    expect(label("matter-6")).toBe("Do thing 6. Sender 6 · since Tuesday · keeps waiting");
    expect(text("foot")).toBe("Your Gmail only. Not texts, apps or work mail.");
    expect(screen.queryByTestId("notice")).toBeNull();
  });
  test("a line opens to how to find the mail, and to no button: no link is proven to land on it", () => {
    show(listOf([school, dana]));
    expect(screen.queryByTestId(T("find-a"))).toBeNull();
    tap("matter-a");
    expect([text("find-a"), screen.getByTestId(T("matter-a")).getAttribute("aria-expanded")]).toEqual(["Find it in your mail: “Trip form for Thursday”, from Maple School office.", "true"]);
    expect(OPEN_MAIL).toBeNull();
    expect(screen.queryByTestId(T("open-a"))).toBeNull();
    cleanup();
    // The button is one constant away, and is drawn only then.
    render(page(<Matters list={[school]} today={TODAY} first open={(x) => `made-up-mail-app://${x.k}`} />));
    tap("matter-a");
    expect(label("open-a")).toBe("Open the mail");
  });
  test("what came from outside is shown as plain text, never as markup or a link", () => {
    const odd = m("o", { what: "<b>Pay</b> [now](x) & <a href='x'>here</a>", who: "<i>Sender</i>", subj: "<img src=x onerror=alert(1)>" });
    const { container } = show(listOf([odd]));
    tap("matter-o");
    expect(label("matter-o")).toContain("<b>Pay</b> [now](x) & <a href='x'>here</a>. <i>Sender</i>");
    expect(text("find-o")).toBe("Find it in your mail: “<img src=x onerror=alert(1)>”, from <i>Sender</i>.");
    expect(container.querySelectorAll("b, i, img, a[href], script").length).toBe(0);
  });
  test("a site name, a number or an address in a line stays text: the page makes no link of it", () => {
    const named = listOf([m("z", { what: "Reply to Zebra.example", who: "Zebra.example", subj: "form.pdf for dana@zebra.example, call 555 0100" })]);
    const { container } = show(named);
    tap("matter-z");
    expect([label("matter-z"), text("find-z")]).toEqual(["First. Reply to Zebra.example. Zebra.example · since Tuesday · keeps waiting", "Find it in your mail: “form.pdf for dana@zebra.example, call 555 0100”, from Zebra.example."]);
    const links = "a, [href]";
    expect(container.querySelectorAll(links).length).toBe(0);
    cleanup();
    show(named, {}, <Home />);
    const row = screen.getByTestId("mail-row");
    expect([row.textContent, row.matches(links), row.querySelectorAll(links).length]).toEqual([expect.stringContaining("Mail: Zebra.example is waiting"), false, 0]);
  });
  test("only seeing the list quiets Home's row: not a page behind another, a hidden tab, or a list in doubt", () => {
    const l = listOf([school, dana]);
    const see = jest.fn();
    mockPath = "/";
    show(l, { see });
    cleanup();
    mockPath = "/owed";
    const hidden = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    show(l, { see });
    cleanup();
    hidden.mockRestore();
    show({ ...l, read: momentOf(now.getTime() - 179 * 60_000) }, { see });
    cleanup();
    expect(see).not.toHaveBeenCalled();
    show(l, { see });
    expect(see.mock.calls).toEqual([[mark(l, now)]]);
  });
  test("one closed in the fold hasn't been shown: Home stays a card that names it until the fold is opened, and one that stepped back asks for nothing", () => {
    const five = [school, dana, m("c"), m("d"), m("e", { f: true })];
    const l = listOf(five);
    // What was shown comes back to the page, as the real one keeps it.
    let seen: string | null = null;
    const Kept = ({ list }: { list: MailOwed }) => {
      const [, drawn] = useState(0);
      const see = useCallback((s: string) => ((seen = s), drawn((n) => n + 1)), []);
      return <OwedContext.Provider value={{ ...OWED_OFF, state: "open", body: list, seen, see }}>{page(<OwedMail />)}</OwedContext.Provider>;
    };
    const visit = (list: MailOwed) => (cleanup(), setBoard(now), render(<Kept list={list} />));
    visit(l);
    expect(homeRow(l, now, seen)).toMatchObject({ card: true, title: "Mail: Sender d is waiting" });
    tap("fold");
    expect(homeRow(l, now, seen)).toMatchObject({ card: false, title: "Gmail: five still waiting, nothing new." });
    // Closed again, and on a later visit: what was shown stays shown.
    tap("fold");
    expect(homeRow(l, now, seen).card).toBe(false);
    visit(l);
    expect(homeRow(l, now, seen).card).toBe(false);
    // One more comes into the closed fold.
    const more = listOf([...five, m("g")]);
    visit(more);
    expect(homeRow(more, now, seen)).toMatchObject({ card: true, title: "Mail: Sender g is waiting" });
    // Only one that stepped back is in there: seen with the rest.
    seen = null;
    const back = listOf([school, dana, m("c"), m("e", { f: true })]);
    visit(back);
    expect(homeRow(back, now, seen).card).toBe(false);
  });
  test("drawn behind another tab it isn't seen; it is the moment the tab comes to the front", () => {
    const l = listOf([school, dana]);
    const see = jest.fn();
    const at = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    show(l, { see });
    expect(see).not.toHaveBeenCalled();
    at.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(see.mock.calls).toEqual([[mark(l, now)]]);
    at.mockRestore();
  });
  test("none, and unsure: lower, in doubt's own words, with nothing named First", () => {
    show(listOf([m("g", { what: "Rebook the tuning", st: "left", on: TODAY, why: "reply" })]));
    expect([text("heading"), text("left-g")]).toEqual(["Nothing in your Gmail is waiting on you", "Rebook the tuning. You replied today."]);
    expect(screen.queryByTestId("fold")).toBeNull();
    cleanup();
    show(listOf([m("u", { u: true }), m("r", { u: true, st: "replied", on: "2027-01-05" })]));
    expect([text("heading"), text("sec-unsure")]).toEqual(["Nothing clear in your Gmail is waiting on you", "Might need you"]);
    expect([label("matter-u"), label("matter-r")]).toEqual(["Do thing u. Sender u · since Tuesday · not clear if anyone is waiting", "Do thing r. Sender r · since Tuesday · you replied Tuesday, still open"]);
  });
  test("old data: the title is its age, the reason is said, nothing is First, and it never reads as nothing waiting", () => {
    const early = momentOf(now.getTime() - 3 * 3_600_000);
    show(listOf([school], { stop: "limit", read: early }));
    expect(text("heading")).toBe("Mail you owe, as of 6:00\u00a0AM");
    expect(screen.getAllByTestId("reading").map((e) => e.textContent)).toEqual(["Your mail hasn't been read since 6:00\u00a0AM. Newer mail isn't in this list.", "The check stopped at this month's spending limit."]);
    expect(label("matter-a")).not.toMatch(/^First/);
    cleanup();
    // This device's copy is old: the calendar's own notice, which retries by itself.
    show(listOf([], { made: early, read: early }), { offline: true });
    expect(text("heading")).toBe("Mail you owe, as of 6:00\u00a0AM");
    expect(text("notice-text")).toBe("No signal. This is from 6:00 AM, and changes since may be missing. It's tried again every few minutes.");
  });
  test.each<[Owed["state"], Owed["reason"], string, string, string | null]>([
    ["add", null, "The list of your mail isn't on this device", "It shows on devices you've added.", null],
    ["waiting", null, "No list of your mail yet", "Nothing has been sent for this device yet. It shows here by itself once it is.", null],
    ["none", "slow", "The list of your mail isn't here right now", "It shows here as soon as it comes.", "The site is taking too long to answer. It's tried again every few minutes."],
  ])("with none to show (%s, %s) the page says why", (state, reason, head, why, note) => {
    show(null, { state, reason });
    expect([text("heading"), text("why"), screen.queryByTestId("notice-text")?.textContent ?? null]).toEqual([head, why, note]);
  });
});

// The real parts together, as the calendar's are (calendar.test.tsx): this device's keys, the fetch from /mail, the sealed copy.
describe("this device's copy", () => {
  let last: QueryClient;
  const flush = () => settle(last);
  beforeAll(countCrypto);
  const ID = "0123456789abcdef";
  const mine = `cain-owed-seen:${ID}`;
  const real = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = real));
  // One list for this device, on the page or on Home, over a store that outlives the app.
  const rig = async (kv = new Map([["cain-answers-enrolled", ID]])) => {
    const today = new Date();
    const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
    const made = momentOf(today.getTime() - 60_000);
    const list: MailOwed = { v: 1, made, tz: "UTC", read: made, stop: null, more: 0, items: [m("z", { what: "Feed the zebra", since: made.slice(0, 10) })] };
    const parcel = await sealMail(pi.privateKey, list, { [ID]: await rawOf(box.publicKey) }, today.getTime() + 5);
    const board = { ...toBoard(makeFixture(today)), answers: [], devices: [{ id: ID, label: "Phone" }], talk: { inbox: await rawOf(pi.publicKey), thread: [] } } as Board;
    const answer: { now: unknown } = { now: parcel };
    const asked: Record<string, string>[] = [];
    globalThis.fetch = jest.fn(async (url: string, init: { headers: Record<string, string> }) => {
      if (url !== "/mail") return { ok: false, status: 404, type: "basic", redirected: false, json: async () => ({}) };
      asked.push(init.headers);
      const a = answer.now as { status?: number };
      return { ok: !a.status, status: a.status ?? 200, type: "basic", redirected: false, json: async () => a };
    }) as never;
    const ls: Storage = { get length() { return kv.size; }, key: (i) => [...kv.keys()][i] ?? null, getItem: (k) => kv.get(k) ?? null, setItem: (k, v) => void kv.set(k, v), removeItem: (k) => void kv.delete(k), clear: () => kv.clear() };
    const device: StoredDevice = { id: ID, pair: box, box, credential: "Y3JlZC0x", code: "123 456", made: today.toISOString() };
    const none = async () => null;
    const env: WebEnv = { credentials: { create: none, get: none, preventSilentAccess: async () => {}, store: async () => {} }, ua: "Chrome", touchPoints: 0, standalone: false, ls, store: { load: async () => device, save: async () => {}, clear: async () => {} } };
    const grabbed = { over: () => {} };
    const Grab = () => ((grabbed.over = useAnswering().startOver), null);
    // Opened anew, as after a reload: with the board in hand, or still to come.
    const start = async (el: ReactElement, loaded: Board | null = board, retry: number | false = false) => {
      cleanup();
      setBoard(today, board);
      last = new QueryClient({ defaultOptions: { queries: { retry } } });
      if (loaded) last.setQueryData(BOARD_KEY, loaded);
      render(<QueryClientProvider client={last}><AnsweringProvider env={env}><Grab />{page(el)}</AnsweringProvider></QueryClientProvider>);
      await flush();
    };
    const boardIs = async (b: Board) => {
      await act(async () => void last.setQueryData(BOARD_KEY, b));
      await flush();
    };
    return { today, list, board, answer, asked, kv, start, boardIs, over: () => grabbed.over() };
  };
  const again = async () => {
    await act(async () => void (await last.refetchQueries({ queryKey: ["owed"] })));
    await flush();
  };
  test("it says the list was never turned on only when the site has none for it and nothing went wrong", async () => {
    const Never = () => <p data-testid="never">{String(useOwed().never)}</p>;
    const none = { status: 404 };
    const at = async (first: unknown, then?: unknown, had = false, broken = false) => {
      const x = await rig();
      if (broken) x.kv.get = (k: string) => { if (k.includes("mail-floor")) throw new Error("no"); return Map.prototype.get.call(x.kv, k) as string | undefined; };
      if (had) await x.start(<Never />); // one opens first
      x.answer.now = first;
      await (had ? again() : x.start(<Never />));
      if (then) { x.answer.now = then; await again(); }
      return text("never");
    };
    const live = async (list: () => Promise<unknown>, retry: number | false = false) => {
      const x = await rig();
      const other = globalThis.fetch;
      globalThis.fetch = ((url: string, init: never) => (url === "/mail" ? list() : other(url, init))) as never;
      await x.start(<Never />, undefined, retry);
      return text("never");
    };
    let first = "";
    const slow = async () => {
      await new Promise((r) => setTimeout(r, 50));
      first ||= text("never")!;
      throw new Error("no");
    };
    expect(await live(slow)).toBe("false");
    expect(first).toBe("true"); // still asking for the first time: nothing had failed
    expect(await live(() => Promise.reject(new Error("no")), 3)).toBe("false"); // while it is tried again too
    expect(await at(none)).toBe("true");
    for (const bad of [{ status: 500 }, { status: 403 }, { not: "a parcel" }]) {
      expect(await at(bad)).toBe("false"); // the first look failed: his mail may well be on
      expect(await at(none, bad)).toBe("false");
    }
    expect(await at(none, undefined, true)).toBe("false"); // one was here
    expect(await at(none, undefined, false, true)).toBe("false"); // nothing can say none was
  });
  test("a failed check is said until a load comes or the device changes, also while it asks again", async () => {
    const box = await makeBoxPair();
    const inbox = await rawOf(box.publicKey);
    const kv = (await rig()).kv;
    const ls = { length: 0, key: () => null, getItem: (k: string) => kv.get(k) ?? null, setItem: () => {}, removeItem: () => {}, clear: () => {} } as Storage;
    const args = (id: string) => ({ device: { id, box }, phase: "ready", removed: false, ls, board: true, inbox, now: new Date() }) as never;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let answer: (status: number) => void = () => {};
    globalThis.fetch = (() => new Promise((r) => (answer = (status) => r({ ok: false, status, type: "basic", redirected: false, json: async () => ({}) })))) as never;
    const { result, rerender } = renderHook(({ id }) => useOwedLive(args(id)), { initialProps: { id: ID }, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    const says = async (status?: number) => {
      if (status) answer(status);
      await wait();
      return !result.current.never; // what Today says "Couldn't be checked" by
    };
    const ask = () => void client.refetchQueries({ queryKey: ["owed"] });
    expect(await says()).toBe(false);
    expect(await says(500)).toBe(true);
    ask();
    expect(await says()).toBe(true);
    expect(client.isFetching()).toBe(1);
    expect(await says(404)).toBe(false); // it came, and there is no list
    ask();
    await wait();
    expect(await says(500)).toBe(true);
    rerender({ id: "fedcba9876543210" });
    expect(await says()).toBe(false);
    client.clear();
  });
  test("it asks /mail by its own name, opens the list in memory, keeps only the sealed one, and drops it when told it isn't a device", async () => {
    const x = await rig();
    await x.start(<OwedMail />);
    expect(text("heading")).toBe("One thing waits on you");
    expect(x.asked[0]).toEqual({ [DEVICE_HEADER]: ID });
    expect(label("matter-z")).toMatch(/^First\. Feed the zebra\./);
    const kept = JSON.stringify(dehydrate(last, persistOptions.dehydrateOptions));
    expect(kept).toContain('"purpose":"heycain-mail"');
    expect(kept).not.toContain("zebra");
    // What it showed is kept under this device's own id.
    expect([x.kv.get(mine), [...x.kv.keys()].filter((k) => k.includes("owed-seen"))]).toEqual([mark(x.list, x.today), [mine]]);
    x.answer.now = { status: 410, error: "not a device" };
    await again();
    expect(screen.queryByTestId(T("matter-z"))).toBeNull();
    expect(text("heading")).toBe("The list of your mail isn't here right now");
  });
  test("what he has been shown outlives a reload, the site still loading, and a list that can't be shown; it goes when the device is removed or starts over", async () => {
    const x = await rig();
    await x.start(<OwedMail />);
    const seen = mark(x.list, x.today);
    x.kv.set("cain-owed-seen:feedfeedfeedfeed", "an earlier set-up's");
    // The device's keys are read and there is no board yet: not in any list, and not removed either.
    await x.start(<Home />, null);
    expect(x.kv.get(mine)).toBe(seen);
    await x.boardIs(x.board);
    expect([x.kv.get(mine), x.kv.has("cain-owed-seen:feedfeedfeedfeed")]).toEqual([seen, false]);
    expect(label("mail-row")).toBe("Gmail: one still waiting, nothing new.");
    x.answer.now = { status: 410, error: "not a device" };
    await again();
    expect(x.kv.get(mine)).toBe(seen);
    // Home's signed list no longer names it.
    await x.boardIs({ ...x.board, devices: [] });
    expect(x.kv.has(mine)).toBe(false);
    await x.boardIs(x.board);
    x.kv.set(mine, seen);
    x.kv.set(TOLD_KEY, "[]"); // and the taps he was told can't be read
    act(() => x.over());
    await flush();
    expect([x.kv.has(mine), x.kv.has(TOLD_KEY)]).toEqual([false, false]);
  });
  test("Home misses a list only on a device that once opened one, whatever keeps it away now", async () => {
    const x = await rig();
    const row = () => screen.queryByTestId("mail-row")?.getAttribute("aria-label") ?? null;
    const AWAY = "The list of your mail isn't here right now.";
    x.answer.now = { status: 503 };
    await x.start(<Home />);
    expect(row()).toBeNull();
    x.answer.now = { status: 410, error: "not a device" };
    await again();
    expect(row()).toBeNull();
    const y = await rig();
    await y.start(<Home />);
    expect(row()).toMatch(/^Mail: Sender z is waiting/);
    // Then a reload each time, with no copy left.
    for (const a of [{ status: 503 }, { status: 404 }, { status: 410, error: "not a device" }]) {
      y.answer.now = a;
      await y.start(<Home />);
      expect([a.status, row()]).toEqual([a.status, AWAY]);
    }
    // The board names no key of home's, so it can't be opened.
    await y.start(<Home />, { ...y.board, talk: undefined });
    expect(row()).toBe(AWAY);
    // Taken off his list: that isn't missing it.
    await y.boardIs({ ...y.board, devices: [] });
    expect(row()).toBeNull();
  });
});
