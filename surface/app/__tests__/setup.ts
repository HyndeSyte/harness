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
// jsdom has no matchMedia (react-native-web reads the colour scheme and reduced motion through it).
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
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
// The bottom sheet: its children always render (the published mock's way), and dismiss() calls onDismiss
// as the real sheet does once its close animation ends. Whether the modal is up shows as data-presented
// on it; a test that sets globalThis.mockSheetSilent gets a sheet whose dismiss() never calls onDismiss,
// and one that sets globalThis.mockSheetLate gets one that keeps each onDismiss in mockLateDismiss for the
// test to send later (a close animation still running).
jest.mock("@gorhom/bottom-sheet", () => {
  const React = require("react");
  const { View, TextInput } = require("react-native");
  const BottomSheetModal = React.forwardRef((props: { children: unknown; onDismiss?: () => void }, ref: unknown) => {
    const [presented, setPresented] = React.useState(false);
    const dismiss = () => {
      setPresented(false);
      const g = globalThis as { mockSheetSilent?: boolean; mockSheetLate?: boolean; mockLateDismiss?: (() => void)[] };
      if (g.mockSheetLate) (g.mockLateDismiss ??= []).push(() => props.onDismiss?.());
      else if (!g.mockSheetSilent) props.onDismiss?.();
    };
    React.useImperativeHandle(ref, () => ({ present: () => setPresented(true), dismiss, close: dismiss }));
    return React.createElement(View, { testID: "bottom-sheet", dataSet: { presented: String(presented) } }, props.children);
  });
  const Pass = ({ children }: { children: unknown }) => children;
  return {
    __esModule: true,
    BottomSheetModal,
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
  return { __esModule: true, default: Svg, Svg, Path: () => null, Circle: () => null };
});
