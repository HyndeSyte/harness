import { createContext, useContext } from "react";
import { Platform, Text as RNText, type TextProps, type TextStyle } from "react-native";
import { RAMP, MAX_FONT_SCALE, useTheme, type Variant } from "../theme";

// The text scale, provided once at the root (src/app/_layout.tsx) from useFontScale.
export const FontScale = createContext(1);

// Every piece of text: one of the named sizes, the theme's ink unless told otherwise. On native the OS
// scales it (allowFontScaling, capped at MAX_FONT_SCALE); on web the root's scale is applied here.
export function T({
  variant = "body",
  color,
  style,
  ...rest
}: TextProps & { variant?: Variant; color?: string }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const v: TextStyle & { fontSize: number; lineHeight: number } = RAMP[variant];
  const k = Platform.OS === "web" ? scale : 1;
  const base: TextStyle = {
    ...v,
    color: color ?? theme.ink,
    fontSize: Math.round(v.fontSize * k * 10) / 10,
    lineHeight: Math.round(v.lineHeight * k),
  };
  return <RNText allowFontScaling maxFontSizeMultiplier={MAX_FONT_SCALE} {...rest} style={[base, style]} />;
}
