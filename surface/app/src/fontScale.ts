// How much bigger he has set text on this device, capped at MAX_FONT_SCALE. Native: the OS font scale
// (Dynamic Type on iOS). Web: on iPhone Safari the Dynamic Type size, read from the system body font
// (-apple-system-body is 17 points at the default size); elsewhere the browser's own text size (its root
// font size against the default 16px).
import { useEffect, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { MAX_FONT_SCALE } from "./theme";

const clamp = (n: number) => (Number.isFinite(n) && n > 0 ? Math.min(MAX_FONT_SCALE, Math.max(0.85, n)) : 1);

export function webFontScale(): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return 1;
  try {
    const supportsDynamicType = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("font", "-apple-system-body");
    if (supportsDynamicType) {
      const probe = document.createElement("span");
      probe.style.font = "-apple-system-body";
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      document.body.appendChild(probe);
      const px = parseFloat(getComputedStyle(probe).fontSize);
      probe.remove();
      return clamp(px / 17);
    }
    return clamp(parseFloat(getComputedStyle(document.documentElement).fontSize) / 16);
  } catch {
    return 1;
  }
}

export function useFontScale(): number {
  const { fontScale } = useWindowDimensions();
  const [web, setWeb] = useState(1);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const read = () => setWeb(webFontScale());
    read();
    // The text size can change while the app is open (Settings, then back).
    if (typeof window === "undefined") return;
    window.addEventListener("resize", read);
    window.addEventListener("focus", read);
    return () => {
      window.removeEventListener("resize", read);
      window.removeEventListener("focus", read);
    };
  }, []);
  return Platform.OS === "web" ? web : clamp(fontScale);
}
