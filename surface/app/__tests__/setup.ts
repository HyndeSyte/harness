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
// The clock starts at noon of today and runs on from there, so a run over midnight never leaves a file with one day in
// its list and another on its page.
{
  const real = Date.now, ahead = new Date(real()).setUTCHours(12, 0, 0, 0) - real(), now = () => real() + ahead;
  Date.now = now;
  g.Date = new Proxy(Date, { construct: (D, args, as) => Reflect.construct(D, args.length ? args : [now()], as), apply: () => new Date(now()).toString() });
}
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
// jsdom lays nothing out: each box of how a tap stands is given a place of its own, in view with nothing over it, but for what a test
// says is out of view (globalThis.mockAway) or has something over it (mockOver).
if (typeof window !== "undefined") {
  const lines: Element[] = [], rect = Element.prototype.getBoundingClientRect;
  const says = (name: string, el: Element) => !!(g[name] as ((e: Element) => boolean) | undefined)?.(el);
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (!this.querySelector(':scope > [role="status"]')) return rect.call(this);
    const top = 10 * (lines.includes(this) ? lines.indexOf(this) : lines.push(this) - 1);
    return { left: 0, top, right: 8, bottom: top + 8, width: 8, height: 8 } as DOMRect;
  };
  document.elementFromPoint = (_x, y) => {
    const el = lines[Math.floor(y / 10)];
    return !el || says("mockAway", el) ? null : says("mockOver", el) ? document.body : el;
  };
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
