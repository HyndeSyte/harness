import { useColorScheme } from "react-native";

// The prototype's palette, light and dark (the approved Dec 3 prototype), with four tokens nudged so
// every text pair reads at 4.5:1 or better (__tests__/theme.test.ts measures each one): light faint,
// accent and ok, and dark faint. The accent is Needs you's alone: its header, its card, the "Your move"
// chip and an area tile's dot. Nothing else uses it, and there is no red or amber anywhere.
export interface Theme {
  dark: boolean;
  bg: string;
  app: string;
  card: string;
  ink: string;
  muted: string;
  faint: string;
  line: string;
  soft: string;
  soft2: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  ok: string;
  okSoft: string;
  queue: string;
  shadow: string;
  scrim: string;
  // The sticky bar's see-through fill (the app colour at 82%).
  barFill: string;
}

export const light: Theme = {
  dark: false,
  bg: "#f3efe8",
  app: "#faf8f4",
  card: "#ffffff",
  ink: "#1c1f22",
  muted: "#5f646a",
  faint: "#656a70",
  line: "#e6e0d6",
  soft: "#f0ebe3",
  soft2: "#e6dfd4",
  accent: "#a84e28",
  accentSoft: "#f7e7dd",
  onAccent: "#ffffff",
  ok: "#2c744d",
  okSoft: "#e3f1e8",
  queue: "#5f6670",
  shadow: "rgba(40, 30, 20, 0.10)",
  scrim: "rgba(0, 0, 0, 0.32)",
  barFill: "rgba(250, 248, 244, 0.82)",
};

export const dark: Theme = {
  dark: true,
  bg: "#0f1012",
  app: "#151619",
  card: "#1f2124",
  ink: "#eceae6",
  muted: "#a3a8ad",
  faint: "#8a8f95",
  line: "#2c2f33",
  soft: "#24272b",
  soft2: "#2e3237",
  accent: "#e58a5f",
  accentSoft: "#3a271e",
  onAccent: "#17181a",
  ok: "#6cc08f",
  okSoft: "#1c3026",
  queue: "#a6adb6",
  shadow: "rgba(0, 0, 0, 0.35)",
  scrim: "rgba(0, 0, 0, 0.5)",
  barFill: "rgba(21, 22, 25, 0.82)",
};

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? dark : light;
}

// The serif is for the wordmark, the state line and sheet titles only; everything else is the system
// UI font. These are the names expo-font registers (src/app/_layout.tsx).
export const SERIF = "InstrumentSerif_400Regular";
export const SERIF_ITALIC = "InstrumentSerif_400Regular_Italic";

// The named type ramp, sizes in points at the default text size. Text scales with the OS setting up
// to MAX_FONT_SCALE (src/components/Text.tsx).
export const RAMP = {
  largeTitle: { fontSize: 34, lineHeight: 37, font: "serif" },
  title: { fontSize: 28, lineHeight: 32, font: "serif" },
  wordmark: { fontSize: 26, lineHeight: 30, font: "serifItalic" },
  headline: { fontSize: 19, lineHeight: 24, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 24 },
  bodyStrong: { fontSize: 17, lineHeight: 23, fontWeight: "600" },
  callout: { fontSize: 16, lineHeight: 22 },
  subhead: { fontSize: 15, lineHeight: 21 },
  subheadStrong: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  footnote: { fontSize: 13, lineHeight: 18 },
  section: { fontSize: 13, lineHeight: 18, fontWeight: "600", caps: true },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "600", caps: true },
} as const;

export type Variant = keyof typeof RAMP;

export const MAX_FONT_SCALE = 1.4;
// The phone column: centred, with a hairline either side, on anything wider.
export const COLUMN = 440;
// Dec 3 ("the site is not desktop friendly"): on a desktop the column widens to a reading width, and
// Home, from WIDE_AT, to two columns: what needs him on the left, the rest on the right.
export const READ_COLUMN = 720;
export const WIDE_COLUMN = 1120;
export const READ_AT = 780;
export const WIDE_AT = 1100;
export function columnFor(width: number, home = false): number {
  if (home && width >= WIDE_AT) return WIDE_COLUMN;
  return width >= READ_AT ? READ_COLUMN : COLUMN;
}
// The side gutter: wider once the column is.
export function gutterFor(width: number): number {
  return width >= READ_AT ? 32 : GUTTER;
}
// The column draws its side hairlines only when the window is wider than it.
export function bordered(width: number, home = false): boolean {
  return width > columnFor(width, home);
}
// The space either side of the column, where the talk bar and the sheet stop.
export function sideOf(width: number, home = false): number {
  return Math.max(0, (width - columnFor(width, home)) / 2);
}
// The width Screen gives its content: the column, less its hairlines and its side padding (the gutter,
// or the safe-area inset where that is wider).
export function contentWidth(width: number, home: boolean, insets: { left: number; right: number }): number {
  const g = gutterFor(width);
  return Math.min(width, columnFor(width, home)) - (bordered(width, home) ? 2 : 0) - Math.max(g, insets.left) - Math.max(g, insets.right);
}
export const RADIUS = 16;
export const GUTTER = 18;
