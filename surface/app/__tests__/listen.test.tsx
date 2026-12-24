import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import Home from "../src/app/index";
import { Listen } from "../src/components/Listen";
import { BAR } from "../src/components/Screen";
import { Visits } from "../src/components/Visits";
import { count, screenOf } from "../src/counts";
import type { BoardState } from "../src/data";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { liveAsks, moreAsks, needCount, needsYou, stateLine } from "../src/model";
import { AWAY_MS } from "../src/offline";
import { toBoard, type Board } from "../src/snapshot";
import { SheetProvider, useSheet } from "../src/sheet";
import { pickVoice, script, spoken as read } from "../src/speech";

let mockPath = "/";
jest.mock("expo-router", () => ({ usePathname: () => mockPath, useRouter: () => ({ push: jest.fn() }) }));
let mockState: BoardState;
const mockCount = jest.fn();
jest.mock("../src/counts", () => {
  const real = jest.requireActual("../src/counts");
  return { ...real, count: (what: string) => (mockCount(what), real.count(what)) };
});
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState }));

// The browser's voice, stood in for: what it was given, and the ending of what it is saying.
class Said {
  lang = "";
  voice?: SpeechSynthesisVoice;
  onstart?: () => void;
  onend?: () => void;
  onerror?: () => void;
  constructor(public text: string) {}
}
let spoken: Said[];
const voice = (name: string, lang: string, localService = true, more = {}): SpeechSynthesisVoice => ({ name, lang, localService, default: false, voiceURI: name, ...more });
let voices: SpeechSynthesisVoice[];
let changed: (() => void) | undefined;
let cancelled: number;
const now = new Date();
const link = (n: number) => `https://discord.com/channels/@me/100000000000000000/10000000000000000${n}`;
const boardOf = (waiting: number[]): Board => ({
  ...toBoard({ ...makeFixture(now), waiting: waiting.map((n) => ({ text: `Question ${n}?`, link: link(n), posted: now.toISOString(), item: null })) }),
  asks: FIXTURE_ASKS,
});
const board = boardOf([1, 2]);
const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const Voice = ({ of = board }: { of?: Board }) => (
  <SafeAreaProvider initialMetrics={METRICS}>
    <Listen board={of} now={now} shown={["100000000000000001"]} />
  </SafeAreaProvider>
);
let clock = 0;
let synth: { speaking?: boolean; pending?: boolean; paused?: boolean };
beforeEach(() => {
  spoken = [];
  cancelled = 0;
  jest.spyOn(performance, "now").mockImplementation(() => clock);
  voices = [voice("Far", "en-US", false, { default: true }), voice("Near", "en-US")];
  mockPath = "/";
  synth = { speaking: true };
  HTMLElement.prototype.scrollIntoView = () => {};
  Object.assign(window, { SpeechSynthesisUtterance: Said, speechSynthesis: Object.assign(synth, { speak: (u: Said) => spoken.push(u), cancel: () => void cancelled++, getVoices: () => voices, addEventListener: (_: string, f: () => void) => (changed = f), removeEventListener: () => {} }) });
});
const said = () => spoken.map((u) => u.text);
const ends = () => act(() => spoken[spoken.length - 1].onend?.());
const tap = (id: string, later = 1000) => {
  clock += later;
  fireEvent.click(screen.getByTestId(id));
};
const line = () => screen.queryByTestId("listen-line")?.textContent ?? null;
const marked = () => [...document.querySelectorAll("[aria-current]")].map((el) => el.querySelector("[data-testid^='wait-'], [data-testid^='need-'], [data-testid='show-all']")?.getAttribute("data-testid"));
const stateOf = (b: Board): BoardState => ({ board: b, condition: "ready", reason: null, refreshing: false, now, refresh: async () => {} });
const home = (more: ReactNode = null) => (
  <SafeAreaProvider initialMetrics={METRICS}>
    <Home />
    {more}
  </SafeAreaProvider>
);

test("it reads in Home's order: the state line, what waits on his tap, then what else needs him", () => {
  const { state, decisions } = script(board, now);
  expect(state).toBe(stateLine(board, now));
  expect(decisions.slice(0, 2)).toEqual(["Question 1?", "Question 2?"]);
  expect(decisions.slice(2).map((t, i) => t.startsWith(FIXTURE_ASKS[needsYou(board)[i].id]?.question ?? needsYou(board)[i].title))).toEqual(needsYou(board).map(() => true));
  expect(moreAsks(board)).toBe(0);
  expect(decisions).toHaveLength(needCount(board));
});

test("nothing is said before his tap; it stops at each decision until Next, and at the last until Done", () => {
  render(<Voice />);
  expect(said()).toEqual([]);
  const of = script(board, now).decisions.length;
  tap("listen-start");
  ends();
  expect(said()).toEqual([stateLine(board, now), `1 of ${of}. Question 1?`]);
  expect(screen.queryByTestId("listen-line")).toBeNull(); // nothing for a screen reader to say over the voice
  ends();
  expect([said().length, screen.getByTestId("listen-line").textContent]).toEqual([2, `That was 1 of ${of}. Answer it on the outlined card, or tap Next.`]);
  for (let n = 2; n <= of; n++) {
    tap("listen-next");
    expect(said()[n]).toMatch(new RegExp(`^${n} of ${of}\\. `));
    if (n === of) expect(screen.queryByTestId("listen-next")).toBeNull();
    ends();
  }
  expect([line(), screen.getByTestId("listen-stop").textContent, screen.queryByTestId("listen-next")]).toEqual([`That was ${of} of ${of}. It is under Show all, outlined below.`, "Done", null]);
  tap("listen-stop");
  expect([said().length, !!screen.getByTestId("listen-start"), said().length - 1 === liveAsks(board).length + needsYou(board).length]).toEqual([of + 1, true, true]);
});

test("on Home, the card being read is brought into view and outlined; one not on Home is Show all; its buttons stay in view", () => {
  const full = boardOf([1, 2, 3, 4, 5]);
  mockState = stateOf(full);
  const into: [string | undefined, unknown][] = [];
  const of = (el: Element) => el.querySelector("[data-testid^='wait-'], [data-testid^='need-'], [data-testid='show-all']")?.getAttribute("data-testid") ?? undefined;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) { into.push([of(this), how]); };
  render(home());
  const marked = () => [...document.querySelectorAll("[aria-current]")].map((el) => [of(el), getComputedStyle(el).outlineStyle]);
  const shown = screen.getAllByTestId(/^(wait|need)-[^-]+$/).map((n) => n.getAttribute("data-testid")!);
  const all = script(full, now).cards;
  expect([shown.length < all.length, all.slice(0, shown.length)]).toEqual([true, shown.map((id) => id.slice(5))]);
  tap("listen-start");
  expect([marked(), into]).toEqual([[], []]); // the state line is on no card
  ends();
  for (const [n, id] of all.entries()) {
    const card = shown[n] ?? "show-all";
    expect([id, marked()]).toEqual([id, [[card, "solid"]]]);
    if (n === all.length - 1) break;
    ends();
    expect(screen.getByTestId("listen-line").textContent).toContain(n < shown.length ? "on the outlined card" : "under Show all, outlined below");
    tap("listen-next");
  }
  // Moved for each, and again as it waits there, when Listen's line has pushed it down; no further than it takes, and clear of the bar and Listen's own buttons, which are held under it.
  const each = [...shown, ...all.slice(shown.length).map(() => "show-all")];
  expect(into).toEqual(each.flatMap((c, n) => (n < all.length - 1 ? [c, c] : [c])).map((c) => [c, { block: "nearest" }]));
  const box = getComputedStyle(screen.getByTestId("listen"));
  expect([box.position, box.top]).toEqual(["sticky", `${BAR}px`]);
  ends();
  expect([marked(), line()]).toEqual([[["show-all", "solid"]], expect.stringMatching(/outlined below\.$/)]);
  tap("listen-stop");
  expect([marked(), getComputedStyle(screen.getByTestId("listen")).position]).toEqual([[], "relative"]);
});

test("answered while it waits there: once its card is off the page, the line only says to tap Next, and nothing is outlined", () => {
  for (const waiting of [[1, 2], [1, 2, 3, 4, 5]]) {
    mockState = stateOf(boardOf(waiting));
    const of = script(mockState.board!, now).cards.length;
    const { rerender, unmount } = render(home());
    tap("listen-start");
    ends();
    ends();
    expect([line(), marked()]).toEqual([`That was 1 of ${of}. Answer it on the outlined card, or tap Next.`, ["wait-100000000000000001"]]);
    mockState = stateOf(boardOf(waiting.slice(1)));
    rerender(home());
    expect([line(), marked()]).toEqual([`That was 1 of ${of}. Tap Next.`, []]);
    unmount();
  }
  // The only one: it waits there too, and with it answered there is only Done.
  mockState = stateOf({ ...boardOf([1]), items: [] });
  const { rerender } = render(home());
  tap("listen-start");
  ends();
  ends();
  expect([line(), marked(), screen.queryByTestId("listen-next")]).toEqual(["That was the only one. Answer it on the outlined card.", ["wait-100000000000000001"], null]);
  mockState = stateOf({ ...boardOf([]), items: [] });
  rerender(home());
  expect([line(), marked(), screen.getByTestId("listen-stop").textContent]).toEqual(["That was the only one.", [], "Done"]);
});

test("a double tap is one tap: on Listen it doesn't stop, on Next it skips nothing, on Stop it doesn't start again", () => {
  render(<Voice />);
  tap("listen-start");
  tap("listen-stop", 200);
  expect([said().length, !!screen.queryByTestId("listen-stop")]).toEqual([1, true]);
  tap("listen-next");
  tap("listen-next", 200);
  expect(said()).toHaveLength(2);
  tap("listen-stop");
  tap("listen-start", 200);
  expect([said().length, !!screen.queryByTestId("listen-start")]).toEqual([2, true]);
});

test("ended with no event, by a phone call, say: it waits at that card, silent; at the state line it says to try again", () => {
  jest.useFakeTimers({ doNotFake: ["performance"] });
  const wait = (s: number) => act(() => jest.advanceTimersByTime(s * 1000));
  const of = script(board, now).decisions.length;
  for (const [how, s] of [[{ speaking: false }, 4], [{ speaking: true, paused: true }, 4], [{ speaking: true }, 60]] as const) {
    Object.assign(synth, { speaking: true, paused: false });
    const { unmount } = render(<Voice />);
    tap("listen-start");
    ends();
    wait(5);
    expect([line(), said().length]).toEqual([null, 2]); // still being said
    Object.assign(synth, how);
    const before = cancelled;
    wait(s);
    expect([line(), cancelled]).toEqual([`Reading stopped at 1 of ${of}. Answer it on the outlined card, or tap Next.`, before + 1]);
    ends(); // late, after the call
    expect(said()).toHaveLength(2);
    unmount();
    spoken = [];
  }
  Object.assign(synth, { speaking: false, paused: false });
  render(<Voice />);
  tap("listen-start");
  wait(4);
  expect([line(), !!screen.queryByTestId("listen-start")]).toEqual([expect.stringMatching(/Tap Listen to try again/), true]);
  jest.useRealTimers();
});

test("opening a sheet silences it and keeps his place", () => {
  mockState = stateOf(board);
  let sheet: ReturnType<typeof useSheet>;
  const Opener = () => ((sheet = useSheet()), null);
  const open = () => sheet.openTalk(null);
  render(<SafeAreaProvider initialMetrics={METRICS}><SheetProvider>{home(<Opener />)}</SheetProvider></SafeAreaProvider>);
  tap("listen-start");
  const before = cancelled;
  act(() => open());
  expect([cancelled, !!screen.queryByTestId("listen-start"), line()]).toEqual([before + 1, true, null]);
  tap("listen-start");
  ends();
  act(() => open());
  expect([line(), marked()]).toEqual([expect.stringMatching(/^Reading stopped at 1 of/), ["wait-100000000000000001"]]);
  act(() => open());
  expect(line()).toMatch(/^Reading stopped at 1 of/);
});

test("a link is read as its words or as a link, never as an address", () => {
  for (const [text, want] of [
    ["Pay it at https://shop.example.com/a/b?c=1&d=2.", "Pay it at a link."],
    ["Is [the new plan](https://example.com/x_y) right?", "Is the new plan right?"],
    ["See <https://example.com> (or www.example.com/z), then shop.example.com/q?", "See a link (or a link), then a link?"],
    ["Meet at 5 p.m./6 p.m., 3.5/4 done and/or e.g. later. Fine?", "Meet at 5 p.m./6 p.m., 3.5/4 done and/or e.g. later. Fine?"],
  ])
    expect(read(text)).toBe(want);
  const b = boardOf([1]);
  expect(script({ ...b, waiting: [{ ...b.waiting![0], text: "Open https://example.com/1?" }] }, now).decisions[0]).toBe("Open a link?");
});

test("a Listen is counted once, when its first words begin to sound: not at the tap, and not for each decision", () => {
  mockCount.mockClear();
  render(<Voice />);
  tap("listen-start");
  expect(mockCount).not.toHaveBeenCalled();
  act(() => spoken[0].onstart?.());
  ends();
  act(() => spoken[1].onstart?.());
  act(() => spoken[0].onstart?.()); // a late start of words already left behind
  expect(mockCount.mock.calls).toEqual([["listen"]]);
});

test("Next while it speaks moves on, Stop ends it, and a late ending of what was cut off starts nothing", () => {
  render(<Voice />);
  tap("listen-start");
  tap("listen-next");
  expect(said()[1]).toMatch(/^1 of /);
  act(() => spoken[0].onend?.());
  act(() => spoken[0].onerror?.());
  expect(said()).toHaveLength(2);
  const before = cancelled;
  tap("listen-stop");
  ends();
  expect([cancelled, said().length, !!screen.getByTestId("listen-start")]).toEqual([before + 1, 2, true]);
});

test("it stops when he opens another screen, leaves the site, or Home goes away", () => {
  const all = () => (
    <>
      <Voice />
      <Visits />
    </>
  );
  const { rerender, unmount } = render(all());
  tap("listen-start");
  mockPath = "/roadmap";
  rerender(all());
  expect(screen.getByTestId("listen-start")).toBeTruthy();
  tap("listen-start");
  const shown = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  shown.mockRestore();
  expect(screen.getByTestId("listen-start")).toBeTruthy();
  tap("listen-start");
  const before = cancelled;
  unmount();
  expect(cancelled).toBeGreaterThan(before);
});

test("only a voice on the device reads: his language first, then any English, and never a service's", () => {
  const far = voice("Far", "en-US", false, { default: true });
  const pick = (vs: SpeechSynthesisVoice[], his = "en-US") => pickVoice(vs, his)?.name ?? null;
  expect(pick([far, voice("Sam", "en-GB"), voice("Ann", "en_US")])).toBe("Ann");
  expect(pick([far, voice("Bells", "en-US", true, { voiceURI: "com.apple.speech.synthesis.voice.Bells", default: true }), voice("Ann", "en-US")])).toBe("Ann");
  expect(pick([voice("Ann", "en-US"), voice("Main", "en-US", true, { default: true })])).toBe("Main");
  expect(pick([far, voice("Luc", "fr-FR"), voice("Sam", "en-GB")])).toBe("Sam");
  expect(pick([voice("Sam", "en-GB"), voice("Luc", "fr-FR")], "fr-CA")).toBe("Luc");
  expect([pick([far, voice("Luc", "fr-FR")]), pick([])]).toEqual([null, null]);
});

test("no button while only a service's voices are offered; it shows when one on the device does, and that one speaks", () => {
  const near = voices[1];
  voices = [voices[0]];
  render(<Voice />);
  expect(screen.queryByTestId("listen")).toBeNull();
  voices = [voices[0], near];
  act(() => changed!());
  tap("listen-start");
  expect([spoken[0].voice?.name, spoken[0].lang]).toEqual(["Near", "en-US"]);
  // Gone midway: it stops rather than let the browser choose.
  voices = [voices[0]];
  tap("listen-next");
  expect([said().length, screen.queryByTestId("listen-stop")]).toEqual([1, null]);
  // Gone while it speaks, and the browser says so: silent, with nothing left that looks as if it reads.
  voices = [near];
  tap("listen-start");
  ends();
  voices = [];
  const before = cancelled;
  act(() => changed!());
  expect([cancelled, screen.queryByTestId("listen")]).toEqual([before + 1, null]);
  voices = [near];
  act(() => changed!());
  expect(screen.queryByTestId("listen-start")).not.toBeNull();
});

test("under version 8 it reads what is overdue as counted, and one that couldn't be counted never as all clear", () => {
  const says = (overdue: unknown) => script({ ...toBoard({ ...makeFixture(now), waiting: [], overdue }), items: [], themes: [], unwritten: 0, hidden: 0 }, now).state;
  expect([says({ count: 0, list: [] }), says(null), says({ count: 2, list: [] }), says({ count: 1, list: [{ item: null, days: 3 }] })]).toEqual([
    "All clear. Nothing is open.", "Nothing is open.", "Nothing is open.", "Nothing needs you. One promise is overdue.",
  ]);
});

test("nothing that needs him: the state line, and that is all", () => {
  render(<Voice of={{ ...board, waiting: [], items: [] }} />);
  tap("listen-start");
  ends();
  expect([said().length, !!screen.getByTestId("listen-start")]).toEqual([1, true]);
});

test("a voice that fails says so; a device with none shows no button; every button has its words", () => {
  const { unmount } = render(<Voice />);
  const label = (id: string) => screen.getByTestId(id).getAttribute("aria-label");
  expect(label("listen-start")).toBe("Listen: read what needs you aloud");
  tap("listen-start");
  expect([label("listen-stop"), label("listen-next")]).toEqual(["Stop reading aloud", "Next: read the next thing that needs you"]);
  act(() => spoken[0].onerror?.());
  expect(screen.getByTestId("listen-line").textContent).toMatch(/didn't work on this device/);
  unmount();
  delete (window as { speechSynthesis?: unknown }).speechSynthesis;
  render(<Voice />);
  expect(screen.queryByTestId("listen")).toBeNull();
});

describe("use counts", () => {
  const g = globalThis as { __DEV__?: boolean };
  beforeEach(() => {
    g.__DEV__ = false;
    jest.useFakeTimers();
  });
  afterEach(() => {
    g.__DEV__ = true;
    jest.useRealTimers();
  });

  test("each screen opened is sent once, a moment later: its name and the kind of device, never which area", async () => {
    const says: object = { ok: true, headers: { get: () => "application/json" }, json: async () => ({ v: 1 }) };
    const sent = (globalThis.fetch = jest.fn(async () => says as Response));
    const { rerender } = render(<Visits />);
    expect(sent).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2000);
    mockPath = "/area/farm";
    rerender(<Visits />);
    await jest.advanceTimersByTimeAsync(2000);
    const bodies = () => (sent.mock.calls as unknown[][]).filter((c) => (c[1] as RequestInit).body).map((c) => [c[0], JSON.parse(String((c[1] as RequestInit).body))]);
    expect(bodies()).toEqual([["/counts", { device: expect.any(String), screen: "home" }], ["/counts", { device: expect.any(String), screen: "area" }]]);
    // Back after a while counts as opening it again; a glance away doesn't.
    const shown = jest.spyOn(document, "visibilityState", "get");
    for (const away of [1000, AWAY_MS]) {
      shown.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(away);
      shown.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await jest.advanceTimersByTimeAsync(2000);
    }
    shown.mockRestore();
    expect(bodies()).toHaveLength(3);
  });

  test("a count that fails, or can't be sent, changes nothing; an unknown address isn't counted", async () => {
    for (const fails of [() => Promise.reject(new TypeError("offline")), () => { throw new Error("no fetch"); }]) {
      globalThis.fetch = jest.fn(fails);
      count("home");
      await jest.advanceTimersByTimeAsync(2000);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    }
    expect([screenOf("/"), screenOf("/needs-you"), screenOf("/area/farm"), screenOf("/nowhere")]).toEqual(["home", "needs-you", "area", null]);
  });
});
