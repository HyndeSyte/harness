// The new look: clear white or deep blue, one sky band at the top with the finding in it, one yellow for what is live. The
// screens made new use this; the ones not made new yet keep theme.ts until their turn. Every text pair is measured at 4.5:1
// or better and every mark at 3:1 (__tests__/look.test.ts).
import { useColorScheme } from "react-native";
import type { AREAS } from "../../shared/life";

export type AreaId = (typeof AREAS)[number];
export interface Look {
  dark: boolean;
  bg: string;
  ink: string;
  mute: string;
  line: string; // decoration, under no text
  edge: string; // the outline of a control that has no fill
  soft: string; // a quiet button, a pill
  sky: string; // the band at the top, the same in both
  onSky: string;
  muteSky: string;
  sun: string; // now, and the one thing to do in the band
  onSun: string;
  act: string; // the answer Cain would give, the chosen tab
  onAct: string;
  // One colour for each part of his life, never with another meaning, and always with its name beside it. Six, then the
  // shared neutral: health and Cain.
  area: Record<AreaId, string>;
}

export const day: Look = {
  dark: false,
  bg: "#ffffff",
  ink: "#10243a",
  mute: "#52647a",
  line: "#d9e0e7",
  edge: "#74859a",
  soft: "#edf1f4",
  sky: "#164a78",
  onSky: "#ffffff",
  muteSky: "#cfe1f0",
  sun: "#ffc233",
  onSun: "#10243a",
  act: "#164a78",
  onAct: "#ffffff",
  area: { family: "#2a78d6", work: "#d9561f", farm: "#14875e", money: "#4a3aa7", home: "#a87100", self: "#c94f80", health: "#52647a", cain: "#52647a" },
};
export const night: Look = {
  dark: true,
  bg: "#0e1a26",
  ink: "#eef4f8",
  mute: "#a3b4c4",
  line: "#26384a",
  edge: "#7c90a4",
  soft: "#1a2a3a",
  sky: "#164a78",
  onSky: "#ffffff",
  muteSky: "#cfe1f0",
  sun: "#ffc233",
  onSun: "#10243a",
  act: "#ffc233",
  onAct: "#10243a",
  area: { family: "#4a93e8", work: "#e06a3c", farm: "#1fa87a", money: "#9085e9", home: "#c98500", self: "#db6390", health: "#a3b4c4", cain: "#a3b4c4" },
};
export const useLook = (): Look => (useColorScheme() === "dark" ? night : day);

// A colour laid thin over the page: a strip of standing duties. `by` is how much of it shows.
export function thin(color: string, on: string, by = 0.2): string {
  const at = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(at(color, i) * by + at(on, i) * (1 - by)).toString(16).padStart(2, "0")).join("")}`;
}

// The type of the new screens, in points at the phone's usual text size: the finding, a section's name, what he reads, the
// quiet line beside it. The system's own letters, which follow his phone.
export const SAY = {
  finding: { fontSize: 32, lineHeight: 35, fontWeight: "700", letterSpacing: -0.6 },
  findingWide: { fontSize: 46, lineHeight: 50, fontWeight: "700", letterSpacing: -0.9 },
  head: { fontSize: 20, lineHeight: 25, fontWeight: "700" },
  ask: { fontSize: 18, lineHeight: 25, fontWeight: "600" },
  read: { fontSize: 16, lineHeight: 23 },
  strong: { fontSize: 16, lineHeight: 23, fontWeight: "600" },
  quiet: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 14, lineHeight: 19 },
} as const;
export type Say = keyof typeof SAY;
