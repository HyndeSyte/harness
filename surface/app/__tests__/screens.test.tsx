import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Loaded } from "../src/snapshot";

// The screens' navigation, with the router and the snapshot hook stood in for: Home's tile opens the
// area's own address, and an area's control goes back to wherever the owner came from, or Home when
// the page was opened directly (a reload or a link).
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
let mockParams: Record<string, unknown> = {};
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
const home: Loaded = {
  ok: true,
  snapshot: {
    made_at: "2026-11-18T10:00:00Z",
    threads: [
      { id: "P1", title: "Mend the fence", area: "garden", who: "you", step: "Buy posts.", waits_for: null, outcome: "Done.", last_moved: "2026-11-18T09:00:00Z", state: "moving", phase: "in motion" },
    ],
    next: [],
    later: [],
    hidden: 0,
  },
};
let mockLoaded: Loaded = home;
jest.mock("../src/useSnapshot", () => ({
  useSnapshot: () => ({ loaded: mockLoaded, now: new Date("2026-11-18T10:05:00Z"), retry: jest.fn(), refresh: jest.fn() }),
}));

import { areaFromSegment } from "../src/areas";
import Area from "../src/app/area/[name]";
import EverythingElse from "../src/app/everything-else";
import NoArea from "../src/app/area/index";
import Home from "../src/app/index";

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const show = (el: ReactElement) => render(<SafeAreaProvider initialMetrics={metrics}>{el}</SafeAreaProvider>);

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.canGoBack.mockReturnValue(true);
  mockParams = {};
  mockLoaded = home;
});

test("a tile on Home opens that area's own address", () => {
  show(<Home />);
  fireEvent.click(screen.getByTestId("tile-garden"));
  expect(mockRouter.push).toHaveBeenCalledWith("/area/garden");
});

test("from Home or the Roadmap, the area's control is Back and goes back", () => {
  mockParams = { name: "garden" };
  show(<Area />);
  expect(screen.getByTestId("area-title").textContent).toBe("Garden");
  expect(screen.getByTestId("to-back").textContent).toBe("Back");
  fireEvent.click(screen.getByTestId("to-back"));
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

test("opened directly (a reload or a link), the control is Home and goes Home", () => {
  mockRouter.canGoBack.mockReturnValue(false);
  mockParams = { name: "garden" };
  show(<Area />);
  expect(screen.getByTestId("to-back").textContent).toBe("Home");
  fireEvent.click(screen.getByTestId("to-back"));
  expect(mockRouter.replace).toHaveBeenCalledWith("/");
  expect(mockRouter.back).not.toHaveBeenCalled();
});

test("an unknown name in the address, or none, is the one line with the way Home", () => {
  mockParams = { name: "lawn" };
  const { unmount } = show(<Area />);
  expect(screen.getByTestId("notice").textContent).toBe("There is no area by that name.");
  fireEvent.click(screen.getByTestId("go-home"));
  expect(mockRouter.replace).toHaveBeenCalledWith("/");
  unmount();
  show(<NoArea />);
  expect(screen.getByTestId("notice").textContent).toBe("There is no area by that name.");
});

// What expo-router hands the page for a segment of the address: on web it decodes the segment once
// when it reads the path and once more in useLocalSearchParams, each time leaving a malformed one as
// it is (expo-router's getStateFromPath and useLocalSearchParams).
const delivered = (segment: string) => {
  const once = (v: string) => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  return once(once(segment));
};
const thread = (id: string, area: string) => ({
  id, title: `Title ${id}`, area, who: "the assistant" as const, step: "Step.", waits_for: null, outcome: "Done.",
  last_moved: "2026-11-18T09:00:00Z", state: "moving" as const, phase: "in motion" as const,
});
const snapshotOf = (areas: string[]): Loaded => ({
  ok: true,
  snapshot: { made_at: "2026-11-18T10:00:00Z", threads: areas.map((a, i) => thread(`T${i}`, a)), next: [], later: [], hidden: 0 },
});

describe("point 2: every name round-trips through its address", () => {
  // Names that differ only in the characters a path mangles, each its own area (nine, so each has a
  // tile).
  const names = ["a/b", "a", "100%", "%41", "A", "what?", "c#d", "a.b", "end "];
  const more = [".", "..", "index", "Garden shed", "café"];

  test("each tile opens its own page after a direct load and after a refresh", () => {
    for (const set of [names, more]) {
      mockLoaded = snapshotOf(set);
      for (const name of set) {
        jest.clearAllMocks();
        const home = show(<Home />);
        // By the attribute itself: the testing library's matcher would trim "end ".
        fireEvent.click([...document.querySelectorAll("[data-testid]")].find((e) => e.getAttribute("data-testid") === `tile-${name}`)!);
        const href: string = mockRouter.push.mock.calls[0][0];
        home.unmount();
        // One segment under /area/, never a dot segment, nothing a URL would split or fold.
        expect(href).toMatch(/^\/area\/[A-Za-z0-9_~-]+$/);
        const segment = href.slice("/area/".length);
        expect(areaFromSegment(segment)).toBe(name);
        // A direct load of that address, then a refresh of it: the same page each time.
        for (let load = 0; load < 2; load++) {
          mockParams = { name: delivered(segment) };
          mockRouter.canGoBack.mockReturnValue(false);
          const page = show(<Area />);
          expect(screen.getByTestId("area-title").textContent).toBe(name.charAt(0).toUpperCase() + name.slice(1));
          expect(screen.getAllByTestId(/^row-/).map((r) => r.textContent)).toEqual([expect.stringContaining(`Title T${set.indexOf(name)}`)]);
          page.unmount();
        }
      }
    }
  });

  test("malformed or foreign encodings show the no-area line and never throw", () => {
    mockLoaded = snapshotOf(names);
    for (const name of ["%E0%A4%A", "%", "a%2Fb", "~", "~12", "~00g1", "~D800x", "a b", "a.b", "..", "", undefined, ["a"]]) {
      mockParams = { name };
      const page = show(<Area />);
      expect(screen.getByTestId("notice").textContent).toBe("There is no area by that name.");
      page.unmount();
    }
  });
});

describe("point 3: Everything else has its own fixed address", () => {
  test("a real area named Everything else is a different page from Everything else", () => {
    mockLoaded = snapshotOf(["Everything else", "other"]);
    const home = show(<Home />);
    fireEvent.click(screen.getByTestId("tile-Everything else"));
    fireEvent.click(screen.getByTestId("tile-everything-else"));
    home.unmount();
    const [area, rest] = mockRouter.push.mock.calls.map((c) => c[0]);
    expect(rest).toBe("/everything-else");
    expect(area).not.toBe(rest);
    mockParams = { name: delivered(area.slice("/area/".length)) };
    const page = show(<Area />);
    expect(screen.getByTestId("area-title").textContent).toBe("Everything else");
    expect(screen.getByTestId("row-T0")).toBeTruthy();
    expect(screen.queryByTestId("row-T1")).toBeNull();
    page.unmount();
    show(<EverythingElse />);
    expect(screen.getByTestId("area-title").textContent).toBe("Everything else");
    expect(screen.getByTestId("row-T1")).toBeTruthy();
    expect(screen.queryByTestId("row-T0")).toBeNull();
  });

  test("each group on Everything else links to its own area page, and that link resolves", () => {
    const tiled = ["apple", "banana", "cherry", "date", "elder", "fig", "grape", "honey", "iris"];
    mockLoaded = snapshotOf([...tiled, ...tiled, "kiwi/2", "other"]);
    const list = show(<EverythingElse />);
    const links = screen.getAllByTestId("group-link");
    expect(links.map((l) => l.textContent)).toEqual(["Kiwi/2", "Other"]);
    for (const link of links) fireEvent.click(link);
    list.unmount();
    for (const i of [0, 1]) {
      const href: string = mockRouter.push.mock.calls[i][0];
      mockParams = { name: delivered(href.slice("/area/".length)) };
      const page = show(<Area />);
      expect(screen.getByTestId("area-title").textContent).toBe(["Kiwi/2", "Other"][i]);
      page.unmount();
    }
  });
});

describe("point 7: Back on a cold load", () => {
  test("a deep load then Back goes Home by replace; with history it goes back", () => {
    for (const page of [<Area key="a" />, <EverythingElse key="e" />]) {
      jest.clearAllMocks();
      mockParams = { name: "garden" };
      mockRouter.canGoBack.mockReturnValue(false);
      const cold = show(page);
      fireEvent.click(screen.getByTestId("to-back"));
      expect(mockRouter.canGoBack).toHaveBeenCalled();
      expect(mockRouter.replace).toHaveBeenCalledWith("/");
      expect(mockRouter.back).not.toHaveBeenCalled();
      cold.unmount();
      jest.clearAllMocks();
      mockRouter.canGoBack.mockReturnValue(true);
      const warm = show(page);
      fireEvent.click(screen.getByTestId("to-back"));
      expect(mockRouter.back).toHaveBeenCalledTimes(1);
      expect(mockRouter.replace).not.toHaveBeenCalled();
      warm.unmount();
    }
  });
});

describe("round 2: names that differ by case, normalization or escapes, through the exported routes", () => {
  const open = (name: string) => {
    jest.clearAllMocks();
    const home = show(<Home />);
    fireEvent.click([...document.querySelectorAll("[data-testid]")].find((e) => e.getAttribute("data-testid") === `tile-${name}`)!);
    const href: string = mockRouter.push.mock.calls[0][0];
    home.unmount();
    return href;
  };

  test("case pairs, NFC and NFD pairs and escape-looking names each open only their own page", () => {
    const H = '<img src=x onerror="globalThis.hit=1">';
    // Nine names, so each has a tile: case pairs, both forms of é and of Å, the escape-looking ones, markup.
    const set = ["Garden", "garden", "café", "café", "Å", "Å", "/", "~002F", H];
    mockLoaded = snapshotOf(set);
    const hrefs = set.map(open);
    expect(new Set(hrefs).size).toBe(set.length);
    set.forEach((name, i) => {
      for (const load of [0, 1]) {
        mockRouter.canGoBack.mockReturnValue(load === 0);
        mockParams = { name: delivered(hrefs[i].slice("/area/".length)) };
        const page = show(<Area />);
        expect(screen.getByTestId("area-title").textContent).toBe(name.charAt(0).toUpperCase() + name.slice(1));
        expect(screen.getAllByTestId(/^row-/).map((r) => r.getAttribute("data-testid"))).toEqual([`row-T${i}`]);
        expect(page.container.querySelector("img, script")).toBeNull();
        page.unmount();
      }
    });
    // A second set: Project ~1 and a~002fb beside each other, and the address a~002fb typed by hand.
    mockLoaded = snapshotOf(["Project ~1", "a~002fb", "a/b"]);
    ["Project ~1", "a~002fb", "a/b"].forEach((name, i) => {
      mockParams = { name: delivered(open(name).slice("/area/".length)) };
      const page = show(<Area />);
      expect(screen.getAllByTestId(/^row-/).map((r) => r.getAttribute("data-testid"))).toEqual([`row-T${i}`]);
      page.unmount();
    });
    mockParams = { name: delivered("a~002fb") };
    show(<Area />);
    expect(screen.getAllByTestId(/^row-/).map((r) => r.getAttribute("data-testid"))).toEqual(["row-T2"]);
  });
});
