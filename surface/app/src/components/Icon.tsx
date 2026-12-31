import { Platform } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import type { Area } from "../../../shared/v4";

// The prototype's stroke set: 24-point grid, 1.7 stroke, round caps and joins, drawn in the text colour.
// Decorative: the control around an icon carries its label, so the icon itself is hidden from readers.
export type IconName = "chev" | "back" | "x" | "send" | "bubble" | "today" | "load" | "plan" | "house" | "cain" | "lock" | "tick" | Area;

const P: Record<IconName, { d?: string[]; c?: [number, number, number][]; w?: number }> = {
  chev: { d: ["m9 6 6 6-6 6"] },
  tick: { d: ["m5 12.5 4.5 4.5L19 7.5"], w: 3 },
  back: { d: ["m15 5-7 7 7 7"], w: 2.2 },
  x: { d: ["M6 6l12 12M18 6 6 18"], w: 2 },
  send: { d: ["M12 19V5M6 11l6-6 6 6"], w: 2.2 },
  bubble: { d: ["M4.5 18.5 6 15a7 7 0 1 1 3 2.6z"] },
  today: { d: ["M12 7a5 5 0 1 0 .1 0M12 1.5v2M12 20.5v2M1.5 12h2M20.5 12h2M4.6 4.6 6 6M18 18l1.4 1.4M19.4 4.6 18 6M6 18l-1.4 1.4"], w: 1.8 },
  load: { d: ["M3 6h18M3 12h18M3 18h18M7 4.5v3M15 10.5v3M10 16.5v3"], w: 1.8 },
  plan: { d: ["M4 6h16v14H4zM4 10.5h16M8 3.5v4M16 3.5v4"], w: 1.8 },
  house: { d: ["M4 11 12 4l8 7v9H4zM12 11v6M10 12.5h3.5M10.5 15.5H14"], w: 1.8 },
  cain: { d: ["M4 5h16v11h-8l-5 4v-4H4z", "m9 10.5 2.2 2.2L15.5 8.5"], w: 1.8 },
  lock: { d: ["M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"] },
  farm: { d: ["M12 20v-8M12 12c0-4 3-6.5 7-6.5 0 4-3 6.5-7 6.5zM12 14c0-3-2.4-5-5.5-5 0 3 2.4 5 5.5 5z", "M5 20h14"] },
  family: { c: [[8.5, 8, 2.8], [16, 9.5, 2.2]], d: ["M3.5 19a5 5 0 0 1 10 0M13 19a3.5 3.5 0 0 1 7 0"] },
  home: { d: ["M4.5 11 12 4.5l7.5 6.5V19a1 1 0 0 1-1 1h-4v-5h-5v5h-4a1 1 0 0 1-1-1z"] },
  money: {
    c: [[12, 12, 8]],
    d: ["M14.5 9.2c-.5-.8-1.4-1.2-2.5-1.2-1.5 0-2.6.8-2.6 2s1.1 1.7 2.6 2 2.6.8 2.6 2-1.1 2-2.6 2c-1.1 0-2-.4-2.5-1.2M12 6.5v1.5M12 16v1.5"],
  },
  health: { d: ["M12 19.5s-7-4.3-7-9.4A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.1c0 5.1-7 9.4-7 9.4z"] },
  vehicles: {
    c: [[7.5, 16, 1.6], [16.5, 16, 1.6]],
    d: ["M5 16V11l2-4.5h10L19 11v5", "M3.5 16h17v2.5h-17z", "M5 11h14"],
  },
  outdoors: { d: ["M12 3.5 5 14h4l-3 5h12l-3-5h4z", "M12 19v2"] },
  dock: { d: ["M4 15h16l-2 4H6zM12 4v11M12 5l5 7h-5"] },
  else: { c: [[11, 11, 6.5]], d: ["m20 20-4.2-4.2"] },
};

// Hidden from screen readers: aria-hidden on web, the native props elsewhere (web's DOM has neither).
const hidden =
  Platform.OS === "web" ? { "aria-hidden": true } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

export function Icon({ name, size = 24, color }: { name: IconName; size?: number; color: string }) {
  const p = P[name];
  const stroke = { stroke: color, strokeWidth: p.w ?? 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" pointerEvents="none" {...hidden}>
      {p.c?.map(([cx, cy, r], i) => <Circle key={`c${i}`} cx={cx} cy={cy} r={r} {...stroke} />)}
      {p.d?.map((d, i) => <Path key={`p${i}`} d={d} {...stroke} />)}
    </Svg>
  );
}
