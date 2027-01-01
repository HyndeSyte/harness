import { act, cleanup, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/load" }));

import type { Thing } from "../../shared/life";
import { Where } from "../src/components/Where";
import { shut, unlock } from "../src/lock";
import { hidden } from "../src/sums";

// Where his step is done, under the step.
const thing = (over: Partial<Thing> = {}): Thing => ({ k: "a", t: "Order the feed", a: "farm", who: "me", when: "now", next: "Order it", where: ["https://www.shop.example/cart?a=1", "in your Gmail drafts"], ...over });
const draw = (t: Parameters<typeof Where>[0]["t"]) => render(<SafeAreaProvider><Where t={t} /></SafeAreaProvider>);
beforeEach(() => act(() => void unlock(async () => true)));
afterEach(() => act(() => shut()));

test("an address is a link of its own, in a new tab that isn't told where he came from; plain words are said", () => {
  draw(thing());
  const a = screen.getByRole("link");
  expect([a.textContent, a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel"), a.getAttribute("referrerpolicy"), a.style.minHeight]).toEqual(["Open www.shop.example", "https://www.shop.example/cart?a=1", "_blank", "noopener noreferrer", "no-referrer", "44px"]);
  expect(screen.getByTestId("where").textContent).toBe("Open www.shop.exampleIn your Gmail drafts");
});
test("two at one place are told apart", () => {
  draw(thing({ where: ["https://shop.example/a", "https://shop.example/b"] }));
  expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Open shop.example, 1 of 2", "Open shop.example, 2 of 2"]);
  cleanup();
  // Two hosts are two places, also where one is the other with www, and capitals make no third.
  draw(thing({ where: ["https://www.shop.example/a", "https://shop.example/a", "https://SHOP.example/b"] }));
  expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Open www.shop.example", "Open shop.example, 1 of 2", "Open shop.example, 2 of 2"]);
});
test("locked it isn't there, also on a thing that may be read whole; of one held back nothing is", () => {
  act(() => shut());
  const { container, unmount } = draw(hidden(thing({ shows: "all" })));
  expect([container.querySelector("a"), container.textContent!.includes("Gmail"), container.textContent!.includes("shop"), container.textContent!.includes("Where to find it is locked")]).toEqual([null, false, false, true]);
  unmount();
  // Nothing of it is on the page either, where a reader of the page's own data would find it.
  expect([hidden(thing({ shows: "all" })), hidden(thing({ shows: "all" }), "open")].map((t) => [t.where, t.placed])).toEqual([[undefined, true], [thing().where, undefined]]);
  expect(hidden(thing({ shows: "name" })).where).toBeUndefined();
  expect(draw(hidden(thing())).container.textContent).toBe("");
});
test("it is for his step: none once Cain has it, or it has ended", () => {
  for (const over of [{ who: "cain" }, { end: "done", ended: "2027-01-01" }] as Partial<Thing>[]) {
    const { container, unmount } = draw(thing(over));
    expect(container.textContent).toBe("");
    unmount();
  }
});
