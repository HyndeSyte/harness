import { useState } from "react";
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import type { Tile } from "../areas";
import { useTheme } from "../theme";

// The narrowest a tile gets before the grid drops a column: on a phone one tile fills the width, so a
// large text size wraps inside it; on a wide screen as many fit as the column allows.
const TILE_MIN = 180;
const GAP = 8;

// Home's "Your life": one tile per area, then Everything else. Each shows the area's name and one
// short line from the data. A quiet area (nothing in motion, nothing next) is drawn in the muted grey;
// no counts, no colour but the theme's greys.
export function AreaTiles({ tiles, onOpen }: { tiles: Tile[]; onOpen?: (href: string) => void }) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const cols = width ? Math.max(1, Math.floor((width + GAP) / (TILE_MIN + GAP))) : 1;
  const tileWidth = width && cols > 1 ? (width - GAP * (cols - 1)) / cols : "100%";
  return (
    <View style={styles.grid} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} testID="tiles">
      {tiles.map((t) => (
        <Pressable
          key={t.href}
          accessibilityRole="link"
          accessibilityLabel={`${t.name}. ${t.line}${t.quiet ? ". Quiet" : ""}`}
          onPress={() => onOpen?.(t.href)}
          testID={t.area === null ? "tile-everything-else" : `tile-${t.area}`}
          style={[styles.tile, { width: tileWidth, borderColor: theme.rule, backgroundColor: theme.bg }]}
        >
          <Text style={[styles.name, { color: t.quiet ? theme.muted : theme.text }]}>{t.name}</Text>
          <Text style={[styles.line, { color: theme.muted }]} numberOfLines={2}>
            {t.line}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP, marginTop: 6 },
  // At least 44 points tall whatever the text size.
  tile: { minHeight: 64, borderWidth: 1, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 14, gap: 3, justifyContent: "center" },
  name: { fontSize: 16, lineHeight: 22, fontWeight: "500" },
  line: { fontSize: 14, lineHeight: 20 },
});
