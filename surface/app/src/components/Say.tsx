import { type Ref, useContext } from "react";
import { type HostInstance, Platform, Text, type TextProps, type TextStyle } from "react-native";
import { SAY, useLook, type Say as Size } from "../look";
import { MAX_FONT_SCALE } from "../theme";
import { FontScale } from "./Text";

// Every piece of text on a new screen: one of the named sizes, in ink unless told otherwise, as large as his phone asks.
export const SHEET_TITLE_ID = "sheet-title"; // a sheet's heading, which names the sheet
export function Say({ as = "read", color, style, ...rest }: TextProps & { as?: Size; color?: string; ref?: Ref<HostInstance> }) {
  const look = useLook();
  const scale = useContext(FontScale);
  const k = Platform.OS === "web" ? scale : 1;
  const size: TextStyle = SAY[as];
  const base: TextStyle = { ...size, color: color ?? look.ink, fontSize: Math.round(SAY[as].fontSize * k * 10) / 10, lineHeight: Math.round(SAY[as].lineHeight * k) };
  return <Text allowFontScaling maxFontSizeMultiplier={MAX_FONT_SCALE} {...rest} style={[base, style]} />;
}
