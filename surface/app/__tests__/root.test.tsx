import { act, fireEvent, render, screen } from "@testing-library/react";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { toBoard, type Board } from "../src/snapshot";

// Dec 20: the real root (src/app/_layout.tsx), in its own order, with only the router's stack and the
// network stood in for. The sheet sits inside the data cache (it reads the board through useBoard, which
// throws outside one), and the root's one clock is the one every screen, row and the sheet read: an old
// snapshot is worded as old on In motion's title, its row and the sheet the row opens, alike.
const DAY = 86_400_000;
const made = new Date(Date.now() - 5 * DAY);
const mockBoard: Board = { ...toBoard(makeFixture(made)), asks: FIXTURE_ASKS };
let mockClock: { shared: boolean } = { shared: false };

let mockFonts = true;
jest.mock("expo-font", () => ({ ...jest.requireActual("expo-font"), useFonts: () => [mockFonts, null] }));
jest.mock("expo-router", () => {
  const { useNow, useBoard } = jest.requireActual("../src/data");
  const InMotion = jest.requireActual("../src/app/in-motion").default;
  // The stack shows In motion, and says whether the screen's clock is the board's.
  const Stack = () => {
    mockClock.shared = useNow() === useBoard().now;
    return <InMotion />;
  };
  return { Stack, useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true }), usePathname: () => "/in-motion", Redirect: () => null };
});
// The cache starts with the snapshot (as a persisted one would), and the network never answers.
jest.mock("../src/data", () => {
  const actual = jest.requireActual("../src/data");
  return {
    ...actual,
    makeQueryClient: () => {
      const client = actual.makeQueryClient();
      client.setQueryData(actual.BOARD_KEY, mockBoard);
      return client;
    },
  };
});

import Layout, { ErrorBoundary } from "../src/app/_layout";

beforeAll(() => {
  globalThis.fetch = jest.fn(() => new Promise<Response>(() => {}));
});

test("while the page's fonts are on their way nothing shows but the page's own first line, however long they take", async () => {
  mockFonts = false;
  const { container, unmount } = render(<Layout />);
  await act(async () => {});
  expect([container.textContent, container.querySelector("#app")]).toEqual(["", null]);
  unmount();
  mockFonts = true;
  // Once drawn it carries the mark the first line goes by (public/index.html).
  const drawn = render(<Layout />);
  await act(async () => {});
  expect(drawn.container.querySelector("#app")?.textContent).toMatch(/./);
  drawn.unmount();
});

test("a fault that stops the app says so and offers to open it again, never that it is opening", () => {
  const { container } = render(<ErrorBoundary />);
  expect(container.querySelector("#app")?.textContent).toBe("The page stopped working.Open again");
  expect(screen.getByRole("button", { name: "Open again" })).toBeTruthy();
});

test("the root, in its real order: one clock for the titles, the rows and the sheet", async () => {
  render(<Layout />);
  await act(async () => {});
  const text = (id: string) => screen.getByTestId(id).textContent;
  expect(mockClock.shared).toBe(true);
  expect(text("sec-list")).toMatch(/^Moving as of /);
  expect(text("moved-F2")).toBe("Last moved 2 days before this update");
  fireEvent.click(screen.getByTestId("row-F2"));
  expect(text("sheet-moved")).toBe("Last moved 2 days before this update");
});
