// Test environment only. jsdom has no TextEncoder, though every runtime the app ships to does (browsers,
// Hermes): Node's stands in, so the shared canonical form runs unchanged under test. The native modules
// the app uses are swapped for their published test doubles.
import { TextDecoder, TextEncoder } from "util";

const g = globalThis as Record<string, unknown>;
if (typeof g.TextEncoder === "undefined") g.TextEncoder = TextEncoder;
if (typeof g.TextDecoder === "undefined") g.TextDecoder = TextDecoder;
// jsdom's crypto has no subtle; every browser the site runs in has WebCrypto, and Node's stands in for it
// (answering from the site signs with it: src/answers.ts, shared/answer.ts).
if (!(g.crypto as Crypto | undefined)?.subtle) Object.defineProperty(globalThis, "crypto", { configurable: true, value: require("crypto").webcrypto });
// jsdom has no matchMedia (react-native-web reads the colour scheme and reduced motion through it). A test that
// sets globalThis.mockDark is on a dark phone.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string): MediaQueryList => ({
    get matches() {
      return !!g.mockDark && /prefers-color-scheme: dark/.test(query);
    },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}
// jsdom lays nothing out: every line is in view with nothing over it, but for what a test says is out of view (globalThis.mockAway) or
// has something over it (mockOver). mockScroll: what is in view has changed.
if (typeof window !== "undefined") {
  const lines: Element[] = [], eyes = new Set<() => void>();
  window.IntersectionObserver = class {
    private of: (() => void)[] = [];
    constructor(private tell: (es: { intersectionRatio: number }[]) => void) {}
    observe(el: Element) {
      const top = lines.push(el), look = () => this.tell([{ intersectionRatio: (g.mockAway as ((e: Element) => boolean) | undefined)?.(el) ? 0 : 1 }]);
      el.getBoundingClientRect = () => ({ left: 0, top, width: 0, height: 0 }) as DOMRect;
      this.of.push(look);
      eyes.add(look);
      look();
    }
    disconnect() {
      this.of.forEach((f) => eyes.delete(f));
    }
  } as never;
  document.elementFromPoint = (_x, y) => ((g.mockOver as ((e: Element) => boolean) | undefined)?.(lines[y - 1]) ? document.body : lines[y - 1]);
  g.mockScroll = () => eyes.forEach((f) => f());
}

jest.mock("react-native-reanimated", () => require("react-native-reanimated/mock"));
jest.mock("@react-native-community/netinfo", () => require("@react-native-community/netinfo/jest/netinfo-mock.js"));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(async () => {}),
  notificationAsync: jest.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light" },
  NotificationFeedbackType: { Success: "success" },
}));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock("expo-blur", () => ({ BlurView: () => null }));
// The bottom sheet: there while it is mounted; its close() slides out at once and says so (onClose), or does
// nothing while globalThis.mockSheetStuck is set. globalThis.mockSheets holds each sheet's onClose in the order
// they opened: a test calls one for a swipe down, or for a close that comes late.
jest.mock("@gorhom/bottom-sheet", () => {
  const React = require("react");
  const { View, TextInput } = require("react-native");
  const g = globalThis as { mockSheets?: (() => void)[]; mockSheetStuck?: boolean };
  const BottomSheet = React.forwardRef((props: { children: unknown; onClose?: () => void }, ref: unknown) => {
    const latest = React.useRef(props);
    latest.current = props;
    const closed = () => latest.current.onClose?.();
    React.useImperativeHandle(ref, () => ({ close: () => void (g.mockSheetStuck || closed()) }));
    React.useEffect(() => void (g.mockSheets ??= []).push(closed), []);
    return React.createElement(View, { testID: "bottom-sheet" }, props.children);
  });
  const Pass = ({ children }: { children: unknown }) => children;
  return {
    __esModule: true,
    default: BottomSheet,
    BottomSheetModalProvider: Pass,
    BottomSheetBackdrop: () => null,
    BottomSheetScrollView: View,
    BottomSheetView: View,
    BottomSheetTextInput: TextInput,
  };
});
// Icons draw nothing under test; the control around each carries its name.
jest.mock("react-native-svg", () => {
  const React = require("react");
  const { View } = require("react-native");
  const Svg = ({ children }: { children: unknown }) => React.createElement(View, { "aria-hidden": true }, children);
  return { __esModule: true, default: Svg, Svg, Path: () => null, Circle: () => null, Line: () => null, Defs: () => null, LinearGradient: () => null, Stop: () => null, Rect: () => null };
});
