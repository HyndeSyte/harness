import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import { usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PAGE, isNew, usePageWidth } from "../frame";
import { useLook } from "../look";
import { useSheet } from "../sheet";
import { elevate, isWide, sideOf, useTheme } from "../theme";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { T } from "./Text";

// Talk to Cain, at the thumb, on every screen and in the same place: it opens the message sheet.
export function TalkBar() {
  const theme = useTheme();
  const look = useLook();
  const insets = useSafeAreaInsets();
  const width = usePageWidth();
  const { openTalk, open } = useSheet();
  // It follows the column of the screen under it: Home's and the calendar's are wider on a desktop.
  const path = usePathname();
  const fresh = isNew(path);
  const side = fresh ? Math.max(0, (width - PAGE) / 2) : sideOf(width, isWide(path));
  // A page in the new look gives it that page's colours and no shadow.
  const c = fresh ? { ground: look.bg, edge: look.edge, words: look.mute, go: look.act, on: look.onAct } : { ground: theme.app, edge: theme.edge, words: theme.muted, go: theme.ink, on: theme.app };
  const fade: ViewStyle =
    Platform.OS === "web"
      ? ({ backgroundImage: `linear-gradient(to top, ${c.ground} 72%, transparent)` } as ViewStyle)
      : { backgroundColor: c.ground };
  if (open) return null;
  return (
    <View
      role="navigation"
      aria-label="Talk to Cain"
      style={[styles.wrap, fade, { left: side, right: side, paddingBottom: 12 + insets.bottom, paddingLeft: Math.max(14, insets.left), paddingRight: Math.max(14, insets.right) }]}
    >
      <Press onPress={() => openTalk(null)} label="Talk to Cain" hint="Opens a message to Cain" testID="talk-bar" containerStyle={{ borderRadius: 24 }} style={[styles.pill, fresh ? { backgroundColor: c.ground } : elevate(theme, 2), { borderColor: c.edge }]}>
        <T variant="callout" color={c.words} style={{ flex: 1 }}>
          Talk to Cain
        </T>
        <View style={[styles.go, { backgroundColor: c.go }]}>
          <Icon name="send" size={18} color={c.on} />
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
