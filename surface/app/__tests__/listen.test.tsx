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
import { pickVoice, script } from "../src/speech";

let mockPath = "/";
jest.mock("expo-router", () => ({ usePathname: () => mockPath, useRouter: () => ({ push: jest.fn() }) }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState }));

// The browser's voice, stood in for: what it was given, and the ending of what it is saying.
class Said {
  lang = "";
  voice?: SpeechSynthesisVoice;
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
beforeEach(() => {
  spoken = [];
  cancelled = 0;
  voices = [voice("Far", "en-US", false, { default: true }), voice("Near", "en-US")];
  mockPath = "/";
  Object.assign(window, { SpeechSynthesisUtterance: Said, speechSynthesis: { speak: (u: Said) => spoken.push(u), cancel: () => void cancelled++, getVoices: () => voices, addEventListener: (_: string, f: () => void) => (changed = f), removeEventListener: () => {} } });
});
const said = () => spoken.map((u) => u.text);
const ends = () => act(() => spoken[spoken.length - 1].onend?.());
const tap = (id: string) => fireEvent.click(screen.getByTestId(id));

test("it reads in Home's order: the state line, what waits on his tap, then what else needs him", () => {
  const { state, decisions } = script(board, now);
  expect(state).toBe(stateLine(board, now));
  expect(decisions.slice(0, 2)).toEqual(["Question 1?", "Question 2?"]);
  expect(decisions.slice(2).map((t, i) => t.startsWith(FIXTURE_ASKS[needsYou(board)[i].id]?.question ?? needsYou(board)[i].title))).toEqual(needsYou(board).map(() => true));
  expect(moreAsks(board)).toBe(0);
  expect(decisions).toHaveLength(needCount(board));
});

test("nothing is said before his tap; it stops at each decision until Next, and ends after the last", () => {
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
  expect([said().length, !!screen.getByTestId("listen-start"), said().length - 1 === liveAsks(board).length + needsYou(board).length]).toEqual([of + 1, true, true]);
});

test("on Home, the card being read is brought into view and outlined; one not on Home is Show all; its buttons stay in view", () => {
  const full = boardOf([1, 2, 3, 4, 5]);
  mockState = { board: full, condition: "ready", reason: null, refreshing: false, now, refresh: async () => {} };
  const into: [string | undefined, unknown][] = [];
  const of = (el: Element) => el.querySelector("[data-testid^='wait-'], [data-testid^='need-'], [data-testid='show-all']")?.getAttribute("data-testid") ?? undefined;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how) { into.push([of(this), how]); };
  render(<SafeAreaProvider initialMetrics={METRICS}><Home /></SafeAreaProvider>);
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
  // Moved once for each, no further than it takes, and clear of the bar and Listen's own buttons, which are held under it.
  expect(into).toEqual([...shown, "show-all"].map((c) => [c, { block: "nearest" }]));
  const box = getComputedStyle(screen.getByTestId("listen"));
  expect([box.position, box.top]).toEqual(["sticky", `${BAR}px`]);
  ends();
  expect([marked(), getComputedStyle(screen.getByTestId("listen")).position]).toEqual([[], "relative"]);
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

  test("each screen opened is sent once, a moment later: its name and the kind of device, never which area", () => {
    const sent = (globalThis.fetch = jest.fn(async () => ({ ok: true }) as Response));
    const { rerender } = render(<Visits />);
    expect(sent).not.toHaveBeenCalled();
    jest.advanceTimersByTime(2000);
    mockPath = "/area/farm";
    rerender(<Visits />);
    jest.advanceTimersByTime(2000);
    const bodies = () => (sent.mock.calls as unknown[][]).map((c) => [c[0], JSON.parse(String((c[1] as RequestInit).body))]);
    expect(bodies()).toEqual([["/counts", { device: expect.any(String), screen: "home" }], ["/counts", { device: expect.any(String), screen: "area" }]]);
    // Back after a while counts as opening it again; a glance away doesn't.
    const shown = jest.spyOn(document, "visibilityState", "get");
    for (const away of [1000, AWAY_MS]) {
      shown.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(away);
      shown.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(2000);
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
