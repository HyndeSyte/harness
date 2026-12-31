import { useColorScheme } from "react-native";

import { SAY, day, night, thin, type Look } from "./look";

// The older pages' colours and type, by the names they already use. Every value is the look's own (look.ts) or one
// thinned from it, so there is one look on the site and nothing here to keep in step by hand. The accent is the look's
// act: Needs you's header, its card, the "Your move" mark. Each text pair is measured (__tests__/theme.test.ts).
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

const of = (k: Look) => ({ dark: k.dark, app: k.bg, ink: k.ink, muted: k.mute, line: k.line, edge: k.edge, accent: k.act, onAccent: k.onAct });

export const light: Theme = {
  ...of(day),
  bg: day.bg,
  card: day.bg,
  raised: day.bg,
  sheet: day.bg,
  faint: thin(day.ink, day.mute, 0.1),
  lineRaised: day.line,
  soft: day.soft,
  soft2: day.line,
  accentSoft: thin(day.act, day.bg, 0.08),
  accentLine: thin(day.act, day.bg, 0.32),
  ok: thin(day.ink, day.area.farm, 0.25),
  okSoft: thin(day.area.farm, day.bg, 0.12),
  queue: thin(day.act, day.mute, 0.3),
  shadow: "rgba(16, 36, 58, 0.10)",
  scrim: "rgba(0, 0, 0, 0.32)",
  barFill: "rgba(255, 255, 255, 0.82)",
};

export const dark: Theme = {
  ...of(night),
  bg: thin("#000000", night.bg, 0.15),
  card: thin(night.soft, night.bg, 0.5),
  raised: night.soft,
  sheet: thin(night.soft, night.bg, 0.5),
  faint: thin(night.bg, night.mute, 0.06),
  lineRaised: thin(night.edge, night.line, 0.2),
  soft: thin(night.edge, night.soft, 0.12),
  soft2: thin(night.edge, night.line, 0.2),
  accentSoft: thin(night.act, night.bg, 0.12),
  accentLine: thin(night.act, night.bg, 0.4),
  ok: thin(night.ink, night.area.farm, 0.3),
  okSoft: thin(night.area.farm, night.bg, 0.2),
  queue: thin(night.ink, night.mute, 0.15),
  shadow: "rgba(0, 0, 0, 0.35)",
  scrim: "rgba(0, 0, 0, 0.5)",
  barFill: "rgba(14, 26, 38, 0.82)",
};

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? dark : light;
}

// The named type ramp, each a size of the look's own (SAY), in the system's letters. Text scales with the OS setting up
// to MAX_FONT_SCALE (src/components/Text.tsx). Nothing he reads is under 14 points (a phone at arm's length).
export const RAMP = {
  largeTitle: SAY.finding,
  title: { fontSize: 24, lineHeight: 29, fontWeight: "700" },
  wordmark: SAY.head,
  // A link row's title, or a card's own name.
  lede: SAY.ask,
  headline: SAY.ask,
  body: SAY.read,
  bodyStrong: SAY.strong,
  callout: SAY.read,
  subhead: SAY.quiet,
  subheadStrong: { ...SAY.quiet, fontWeight: "600" },
  footnote: SAY.small,
  section: SAY.head,
  caption: { ...SAY.small, fontWeight: "600" },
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
