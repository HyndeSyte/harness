import { Platform, StyleSheet, View, useWindowDimensions, type ViewStyle } from "react-native";
import { usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSheet } from "../sheet";
import { sideOf, useTheme } from "../theme";
import { Icon } from "./Icon";
import { shadow } from "./Parts";
import { Press } from "./Press";
import { T } from "./Text";

// Talk to Cain, at the thumb, on every screen and in the same place: it opens the message sheet.
export function TalkBar() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { openTalk, open } = useSheet();
  // It follows the column of the screen under it: Home's is wider on a desktop.
  const side = sideOf(width, usePathname() === "/");
  const fade: ViewStyle =
    Platform.OS === "web"
      ? ({ backgroundImage: `linear-gradient(to top, ${theme.app} 72%, transparent)` } as ViewStyle)
      : { backgroundColor: theme.app };
  if (open) return null;
  return (
    <View
      role="navigation"
      aria-label="Talk to Cain"
      style={[styles.wrap, fade, { left: side, right: side, paddingBottom: 12 + insets.bottom, paddingLeft: Math.max(14, insets.left), paddingRight: Math.max(14, insets.right) }]}
    >
      <Press onPress={() => openTalk(null)} label="Talk to Cain" hint="Opens a message to Cain" testID="talk-bar" containerStyle={{ borderRadius: 24 }} style={[styles.pill, shadow(theme), { backgroundColor: theme.card, borderColor: theme.line }]}>
        <T variant="callout" color={theme.faint} style={{ flex: 1 }}>
          Talk to Cain
        </T>
        <View style={[styles.go, { backgroundColor: theme.ink }]}>
          <Icon name="send" size={18} color={theme.app} />
        </View>
      </Press>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", bottom: 0, paddingTop: 10, zIndex: 6 },
  pill: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 24, minHeight: 50, paddingVertical: 6, paddingRight: 6, paddingLeft: 16 },
  go: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
});
