import { useContext } from "react";
import { Platform, Text, type TextProps, type TextStyle } from "react-native";
import { SAY, useLook, type Say as Size } from "../look";
import { MAX_FONT_SCALE } from "../theme";
import { FontScale } from "./Text";

// Every piece of text on a new screen: one of the named sizes, in ink unless told otherwise, as large as his phone asks.
export function Say({ as = "read", color, style, ...rest }: TextProps & { as?: Size; color?: string }) {
  const look = useLook();
  const scale = useContext(FontScale);
  const k = Platform.OS === "web" ? scale : 1;
  const size: TextStyle = SAY[as];
  const base: TextStyle = { ...size, color: color ?? look.ink, fontSize: Math.round(SAY[as].fontSize * k * 10) / 10, lineHeight: Math.round(SAY[as].lineHeight * k) };
  return <Text allowFontScaling maxFontSizeMultiplier={MAX_FONT_SCALE} {...rest} style={[base, style]} />;
}
