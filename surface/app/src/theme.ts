import { useColorScheme } from "react-native";

// The prototype's palette, light and dark (the approved Dec 3 prototype), with four tokens nudged so
// every text pair reads at 4.5:1 or better (__tests__/theme.test.ts measures each one): light faint,
// accent and ok, and dark faint. The accent is Needs you's alone: its header, its card, the "Your move"
// mark and an area tile's dot. Nothing else uses it, and there is no red or amber anywhere.
// Dark is the same warm paper at night: its greys lean brown, as light's do, never blue.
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
  bg: "#0f0e0c",
  app: "#171614",
  card: "#22201d",
  ink: "#efebe4",
  muted: "#b0aaa1",
  faint: "#98928a",
  line: "#34312c",
  soft: "#292623",
  soft2: "#35322d",
  accent: "#e58a5f",
  accentSoft: "#3b271d",
  onAccent: "#1a1613",
  ok: "#74c095",
  okSoft: "#1c3026",
  queue: "#b3aea6",
  shadow: "rgba(0, 0, 0, 0.35)",
  scrim: "rgba(0, 0, 0, 0.5)",
  barFill: "rgba(23, 22, 20, 0.82)",
};

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? dark : light;
}

// The serif is for the wordmark, the state line and sheet titles only; everything else is the system
// UI font. These are the names expo-font registers (src/app/_layout.tsx).
export const SERIF = "InstrumentSerif_400Regular";
export const SERIF_ITALIC = "InstrumentSerif_400Regular_Italic";

// The named type ramp, sizes in points at the default text size. Text scales with the OS setting up
// to MAX_FONT_SCALE (src/components/Text.tsx). Nothing he reads is under 14 points (a phone at arm's
// length), and a section's name is a plain semibold line, not small capitals.
export const RAMP = {
  largeTitle: { fontSize: 34, lineHeight: 38, font: "serif" },
  title: { fontSize: 28, lineHeight: 32, font: "serif" },
  wordmark: { fontSize: 26, lineHeight: 30, font: "serifItalic" },
  headline: { fontSize: 20, lineHeight: 26, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 24 },
  bodyStrong: { fontSize: 17, lineHeight: 23, fontWeight: "600" },
  callout: { fontSize: 16, lineHeight: 23 },
  subhead: { fontSize: 16, lineHeight: 22 },
  subheadStrong: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
  footnote: { fontSize: 14, lineHeight: 19 },
  section: { fontSize: 15, lineHeight: 20, fontWeight: "700" },
  caption: { fontSize: 13, lineHeight: 17, fontWeight: "600", caps: true },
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
export const RADIUS = 18;
export const GUTTER = 18;

// The one spacing scale (points) and the corner sizes: a control, a row, a card, a pill.
export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const RADII = { control: 12, row: 14, card: RADIUS, pill: 999 } as const;
// Every control is at least TAP tall; the one answer a card asks for is TAP_MAIN.
export const TAP = 44;
export const TAP_MAIN = 50;

// The four states a thing can be in, each with its own colour, fill and mark, so a state reads by
// shape and word as well as by colour: his move (a filled dot, the accent), moving (a filled dot,
// green), queued (a ring) and not moving or parked (a short bar).
export type Tone = "you" | "cain" | "queued" | "parked";
export function tone(theme: Theme, t: Tone): { color: string; fill: string; mark: "dot" | "ring" | "bar" } {
  if (t === "you") return { color: theme.accent, fill: theme.accentSoft, mark: "dot" };
  if (t === "cain") return { color: theme.ok, fill: theme.okSoft, mark: "dot" };
  if (t === "queued") return { color: theme.queue, fill: theme.soft, mark: "ring" };
  return { color: theme.faint, fill: theme.soft, mark: "bar" };
}
