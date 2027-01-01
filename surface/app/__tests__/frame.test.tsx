import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

let mockWidth = 390;
let mockPath = "/";
const mockGo = jest.fn();
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 800 });
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ navigate: mockGo, push: mockGo }), usePathname: () => mockPath }));

import House from "../src/app/house";
import { Frame } from "../src/components/Frame";
import { PLACES, RAIL, nameOf, parentOf, placeOf, usePageWidth } from "../src/frame";

let seen = { width: 0, bottom: 0 };
let mounts = 0;
const Probe = () => {
  seen = { width: usePageWidth(), bottom: useSafeAreaInsets().bottom };
  useEffect(() => void mounts++, []);
  return <View />;
};
const edges = { top: 0, left: 0, right: 0, bottom: 34 };
const tree = () => (
  <SafeAreaInsetsContext.Provider value={edges}>
    <Frame>
      <Probe />
      <House />
    </Frame>
  </SafeAreaInsetsContext.Provider>
);
const size = (w: number) =>
  act(() => {
    mockWidth = w;
    window.dispatchEvent(new Event("resize"));
  });
beforeEach(() => {
  mockGo.mockClear();
  mockPath = "/";
  mounts = 0;
  size(390);
});

test("the four places, in one order, the one he is on said as that; a tap on another opens it and on this one does nothing", () => {
  render(tree());
  const links = PLACES.map((p) => screen.getByTestId(`place-${p.id}`));
  expect(links.map((l) => l.getAttribute("aria-label"))).toEqual(["Today", "Load", "Plan", "Money, home"]);
  expect(links.map((l) => l.getAttribute("aria-current"))).toEqual(["page", null, null, null]);
  fireEvent.click(links[0]);
  expect(mockGo).not.toHaveBeenCalled();
  fireEvent.click(links[2]);
  expect(mockGo).toHaveBeenCalledWith("/plan");
});

test("on a wide screen the bar goes left with Cain's mark in it, the page is told its room, and nothing starts over", () => {
  render(tree());
  expect(seen).toEqual({ width: 390, bottom: 0 }); // the bar holds the phone's edge
  expect(screen.getAllByTestId("corner").length).toBe(1);
  size(1280);
  expect(seen).toEqual({ width: 1280 - RAIL, bottom: 34 });
  expect(screen.getAllByTestId("corner").length).toBe(1);
  expect(screen.getByTestId("places").contains(screen.getByTestId("corner"))).toBe(true);
  expect(mounts).toBe(1);
  fireEvent.click(screen.getByTestId("corner"));
  expect(mockGo).toHaveBeenCalledWith("/cain");
});

test("every page belongs to one place", () => {
  const at = { "/": "today", "/needs-you": "today", "/owed": "today", "/taps": "today", "/plan": "plan", "/days": "plan", "/load": "load", "/roadmap": "load", "/area/farm": "load", "/area/money": "house", "/area/home": "house", "/part/home": "house", "/part/farm": "load", "/aside/all": "load", "/aside/money": "house", "/aside/home": "house", "/aside/vehicles": "house", "/part/vehicles": "house", "/aside/farm": "load", "/decide/x": "load", "/house": "house", "/room/3": "house", "/cain": "cain", "/in-motion": "cain" };
  expect(Object.fromEntries(Object.keys(at).map((p) => [p, placeOf(p)]))).toEqual(at);
});

test("every page below a place has one above it, and a name that never says a private part", () => {
  const up = { "/": null, "/load": null, "/plan": null, "/days": "/plan", "/area/farm": "/roadmap", "/in-motion": "/roadmap", "/roadmap": "/load", "/overdue": "/cain", "/owed": "/", "/question": "/needs-you", "/decide/x": "/load", "/part/farm": "/load", "/part/money": "/house", "/room/3": "/house", "/aside/all": "/load", "/aside/farm": "/part/farm", "/cain": "/", "/taps": "/" };
  expect(Object.fromEntries(Object.keys(up).map((p) => [p, parentOf(p)]))).toEqual(up);
  expect(["/", "/load", "/cain", "/decide/x", "/aside/all", "/part/farm", "/part/health", "/aside/health", "/room/3", "/area/health", "/needs-you", "/in-motion", "/taps"].map(nameOf)).toEqual(["Today", "Load", "Cain", "The choice", "Set aside", "Farm", "Back", "Back", "The room", "Back", "Needs you", "In motion", "Your last taps"]);
});

test("Money and home opens the pages there are and says when there are no readings", () => {
  render(tree());
  expect(screen.getByTestId("finding").textContent).toBe("The house readings aren't here yet");
  fireEvent.click(screen.getByTestId("has-money"));
  expect(mockGo).toHaveBeenCalledWith("/part/money");
  cleanup();
});
