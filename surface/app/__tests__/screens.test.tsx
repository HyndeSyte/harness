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
const mockLoaded: Loaded = {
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
jest.mock("../src/useSnapshot", () => ({
  useSnapshot: () => ({ loaded: mockLoaded, now: new Date("2026-11-18T10:05:00Z"), retry: jest.fn(), refresh: jest.fn() }),
}));

import Area from "../src/app/area/[name]";
import NoArea from "../src/app/area/index";
import Home from "../src/app/index";

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const show = (el: ReactElement) => render(<SafeAreaProvider initialMetrics={metrics}>{el}</SafeAreaProvider>);

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.canGoBack.mockReturnValue(true);
  mockParams = {};
});

test("a tile on Home opens that area's own address", () => {
  show(<Home />);
  fireEvent.click(screen.getByTestId("tile-garden"));
  expect(mockRouter.push).toHaveBeenCalledWith({ pathname: "/area/[name]", params: { name: "garden" } });
  fireEvent.click(screen.getByTestId("tile-other"));
  expect(mockRouter.push).toHaveBeenLastCalledWith({ pathname: "/area/[name]", params: { name: "other" } });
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
