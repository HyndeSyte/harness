import { act, render, screen } from "@testing-library/react";
import { ExpoRoot, router, Stack } from "expo-router";
import type { BoardState } from "../src/data";
import { makeFixture } from "../src/dev/fixture";
import { toBoard } from "../src/snapshot";

// jsdom measures nothing.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// The router itself, not a stand-in: what it does with the page underneath is what is tested here.
const now = new Date("2026-12-03T14:02:00.000Z");
const mockState: BoardState = { board: toBoard(makeFixture(now)), condition: "ready", reason: null, refreshing: false, now, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
// The package itself is one function that Jest can't load as it ships; this is all that it does.
jest.mock("standard-navigation", () => ({ createStandardNavigator: (NavigatorContent: unknown) => ({ type: "standard", version: 1, NavigatorContent }) }));
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const Layout = () => (
  <ToastProvider>
    <SheetProvider>
      <Stack screenOptions={{ headerShown: false }} />
    </SheetProvider>
  </ToastProvider>
);
const pages: Record<string, () => { default: React.ComponentType }> = {
  "./_layout.tsx": () => ({ default: Layout }),
  "./roadmap.tsx": () => require("../src/app/roadmap"),
  "./in-motion.tsx": () => require("../src/app/in-motion"),
  "./+not-found.tsx": () => require("../src/app/+not-found"),
};
const context = Object.assign((id: string) => pages[id](), { keys: () => Object.keys(pages), resolve: (id: string) => id, id: "app" });

test("each screen has one main part, its heading in it, and the page underneath never adds a second", async () => {
  render(<ExpoRoot context={context} location="/roadmap" />);
  // What a screen reader can reach: getAllByRole leaves out what isn't shown.
  const mains = () => screen.getAllByRole("main").map((m) => m.querySelector("[data-testid='heading']")!.textContent);
  await act(async () => {});
  expect(mains()).toEqual(["Roadmap"]);
  await act(async () => router.push("/in-motion"));
  expect([mains(), document.querySelectorAll("main, [role='main']").length]).toEqual([["What doesn't need you"], 2]); // Roadmap is still there, underneath
  await act(async () => router.push("/nowhere"));
  expect(mains()).toEqual(["There's no page at this address."]);
  await act(async () => router.back());
  await act(async () => router.back());
  expect(mains()).toEqual(["Roadmap"]);
});
