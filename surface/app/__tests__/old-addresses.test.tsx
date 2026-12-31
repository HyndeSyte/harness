// The addresses the site no longer has, and one it never had.
import { fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AREA_NAMES } from "../src/life";
import { AREA_LIST } from "../src/model";

let mockId = "";
const mockReplace = jest.fn();
const mockTo = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
  useLocalSearchParams: () => ({ id: mockId }),
  usePathname: () => "/nowhere",
  useRoute: () => ({ key: "here" }),
  useNavigation: () => ({ getState: () => ({ routes: [] }) }),
  Redirect: ({ href }: { href: string }) => (mockTo(href), null),
}));
import NotFound from "../src/app/+not-found";
import OldArea from "../src/app/area/[id]";
import EverythingElse from "../src/app/everything-else";

test("an old area page opens the page its part of life has now, and never an address that isn't there", () => {
  const to = (id: string) => ((mockId = id), render(<OldArea />), mockTo.mock.calls.at(-1)![0]);
  const none = { vehicles: "/roadmap", outdoors: "/roadmap", else: "/roadmap", dock: "/cain" };
  for (const { id } of AREA_LIST) expect([id, to(id)]).toEqual([id, id in AREA_NAMES ? `/part/${id}` : none[id as keyof typeof none]]);
  expect(["garden", "constructor", "__proto__", ""].map(to)).toEqual(Array(4).fill("/roadmap"));
  render(<EverythingElse />);
  expect(mockTo).toHaveBeenLastCalledWith("/roadmap");
});

test("an address the site doesn't have says so in one line, with the way to Today", () => {
  render(<SafeAreaProvider><NotFound /></SafeAreaProvider>);
  expect(screen.getByRole("heading").textContent).toBe("There is no page here");
  fireEvent.click(screen.getByTestId("to-today"));
  expect(mockReplace).toHaveBeenCalledWith("/");
});
