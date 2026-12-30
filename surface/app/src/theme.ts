import { useColorScheme } from "react-native";

// The prototype's palette, light and dark (the approved Dec 3 prototype), with four tokens nudged so
// every text pair reads at 4.5:1 or better (__tests__/theme.test.ts measures each one): light faint,
// accent and ok, and dark faint. The accent is Needs you's alone: its header, its card (the one tinted
// surface on any screen), the "Your move" mark and an area tile's mark. Nothing else uses it, and there is
// no red or amber anywhere. Dark is the same warm paper at night: its greys lean brown, never blue.
// Surfaces step up in a fixed order: bg (behind the column), app (the page), card (resting), raised (what
// is live: a moving row, the talk bar); a sheet sits at card height. In light the shadow carries the step;
// in dark, where a shadow can't show, each step is a lighter fill with a lighter hairline.
export interface Theme {
  dark: boolean;
  bg: string;
  app: string;
  card: string;
  raised: string;
  sheet: string;
  ink: string;
  muted: string;
  faint: string;
  line: string;
  lineRaised: string;
  // The edge of a control that only its outline sets off (the message box, the talk bar, a notice's button): 3:1
  // or better on every surface one sits on. The hairlines above are decoration and fall short of that.
  edge: string;
  soft: string;
  // Under no text but ink (faint and accent fail on it): the skeleton's bars, the sheet's handle, the chosen view's
  // tab in dark and a long trip's band.
  soft2: string;
  accent: string;
  accentSoft: string;
  // The hairline round the Needs you card: the accent, thinned. Decoration only (a card's edge, a rule),
  // never a control's boundary: an outlined button's edge is the accent itself.
  accentLine: string;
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
  raised: "#ffffff",
  sheet: "#faf8f4",
  ink: "#1c1f22",
  muted: "#5f646a",
  faint: "#656a70",
  line: "#e6e0d6",
  lineRaised: "#e6e0d6",
  edge: "#8a8378",
  soft: "#f0ebe3",
  soft2: "#e6dfd4",
  accent: "#a84e28",
  accentSoft: "#f7e7dd",
  accentLine: "rgba(168, 78, 40, 0.32)",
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
  bg: "#0c0b0a",
  app: "#151412",
  card: "#1f1d1a",
  raised: "#2b2824",
  sheet: "#1f1d1a",
  ink: "#efebe4",
  muted: "#b0aaa1",
  faint: "#a29c94",
  line: "#312e29",
  lineRaised: "#45403a",
  edge: "#8c857b",
  soft: "#34302c",
  soft2: "#423d37",
  accent: "#e58a5f",
  accentSoft: "#3b271d",
  accentLine: "rgba(229, 138, 95, 0.4)",
  onAccent: "#1a1613",
  ok: "#74c095",
  okSoft: "#1c3026",
  queue: "#b3aea6",
  shadow: "rgba(0, 0, 0, 0.35)",
  scrim: "rgba(0, 0, 0, 0.5)",
  barFill: "rgba(21, 20, 18, 0.82)",
};

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? dark : light;
}

// The serif is the site's voice: the wordmark, the state line, every section's name, the question on a
// Needs you card, a link row's title and sheet titles. What he reads at length (a row, a status, a
// button) stays the system UI font. These are the names expo-font registers (src/app/_layout.tsx).
export const SERIF = "InstrumentSerif_400Regular";
export const SERIF_ITALIC = "InstrumentSerif_400Regular_Italic";

// The named type ramp, sizes in points at the default text size. Text scales with the OS setting up
// to MAX_FONT_SCALE (src/components/Text.tsx). Nothing he reads is under 14 points (a phone at arm's
// length). A section's name is a serif line with a hairline running on from it.
export const RAMP = {
  largeTitle: { fontSize: 34, lineHeight: 38, font: "serif" },
  title: { fontSize: 28, lineHeight: 32, font: "serif" },
  wordmark: { fontSize: 26, lineHeight: 30, font: "serifItalic" },
  // A link row's title, or a card's own name.
  lede: { fontSize: 22, lineHeight: 27, font: "serif" },
  headline: { fontSize: 20, lineHeight: 26, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 24 },
  bodyStrong: { fontSize: 17, lineHeight: 23, fontWeight: "600" },
  callout: { fontSize: 16, lineHeight: 23 },
  subhead: { fontSize: 16, lineHeight: 22 },
  subheadStrong: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
  footnote: { fontSize: 14, lineHeight: 19 },
  section: { fontSize: 24, lineHeight: 28, font: "serif" },
  caption: { fontSize: 14, lineHeight: 18, fontWeight: "600", caps: true },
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
// The pages that take the wide column: Home, and the calendar (/days) for its week.
export const isWide = (path: string) => ["/", "/load", "/cain", "/days", "/plan"].includes(path);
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
export const RADII = { control: 12, row: 14, card: RADIUS, need: 22, pill: 999 } as const;
// From this text size up, things that share a row stack instead: a card's answers, and the area tiles sooner.
export const BIG_TEXT = 1.2;
// Every control is at least TAP tall; the one answer a card or a sheet asks for is TAP_MAIN.
export const TAP = 44;
export const TAP_MAIN = 54;

// A surface's fill, hairline and shadow by its step: 0 lies flat on the page (a hairline and nothing
// else), 1 is a resting card, 2 is raised (what is live).
export type Level = 0 | 1 | 2;
export function elevate(theme: Theme, level: Level) {
  if (level === 0) return { backgroundColor: "transparent", borderColor: theme.line };
  const up = level === 2;
  return {
    backgroundColor: up ? theme.raised : theme.card,
    borderColor: up ? theme.lineRaised : theme.line,
    shadowColor: "#000",
    shadowOpacity: theme.dark ? (up ? 0.45 : 0.25) : up ? 0.09 : 0.04,
    shadowRadius: up ? 14 : 6,
    shadowOffset: { width: 0, height: up ? 5 : 2 },
    elevation: level,
  };
}

// The four states a thing can be in, each with its own colour, fill and mark, so a state reads by
// shape and word as well as by colour: his move (a diamond, the accent), moving (a filled dot, green),
// queued (a ring) and not moving or parked (a short bar). No two share a shape.
export type Tone = "you" | "cain" | "queued" | "parked";
export function tone(theme: Theme, t: Tone): { color: string; fill: string; mark: "diamond" | "dot" | "ring" | "bar" } {
  if (t === "you") return { color: theme.accent, fill: theme.accentSoft, mark: "diamond" };
  if (t === "cain") return { color: theme.ok, fill: theme.okSoft, mark: "dot" };
  if (t === "queued") return { color: theme.queue, fill: theme.soft, mark: "ring" };
  return { color: theme.faint, fill: theme.soft, mark: "bar" };
}
