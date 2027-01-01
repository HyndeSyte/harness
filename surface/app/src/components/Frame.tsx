// The four places, always in the same order: along the bottom on a phone, down the left on a wide screen with Cain's mark
// over them. The page and the talk bar sit in what is left.
import { usePathname, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { CORNER, PLACES, RAIL, RAIL_AT, Rail, placeOf } from "../frame";
import { useLook } from "../look";
import { TapBar } from "./Acts";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { Say } from "./Say";

export function Frame({ children }: { children: ReactNode }) {
  const wide = useWindowDimensions().width >= RAIL_AT;
  const insets = useSafeAreaInsets();
  // The bar takes the phone's own edge under it, or beside it, so the page doesn't leave that room a second time.
  const inner = wide ? { ...insets, left: 0 } : { ...insets, bottom: 0 };
  // One tree at both widths, so turning a tablet never starts a page over.
  return (
    <View style={{ flex: 1, flexDirection: wide ? "row" : "column" }}>
      {wide ? <Bar wide /> : null}
      <View key="page" style={{ flex: 1, minWidth: 0 }}>
        <SafeAreaInsetsContext.Provider value={inner}>
          <Rail.Provider value={wide ? RAIL + insets.left : 0}>
            <View style={{ flex: 1 }}>{children}</View>
            <TapBar />
          </Rail.Provider>
        </SafeAreaInsetsContext.Provider>
      </View>
      {wide ? null : <Bar />}
    </View>
  );
}

function Bar({ wide }: { wide?: boolean }) {
  const look = useLook();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const path = usePathname();
  const here = placeOf(path);
  const go = (to: string) => (path === to ? undefined : router.navigate(to));
  return (
    <View
      role="navigation"
      aria-label="Places"
      testID="places"
      style={[
        { backgroundColor: look.bg, borderColor: look.line },
        wide
          ? { width: RAIL + insets.left, paddingLeft: insets.left, paddingTop: 20 + insets.top, borderRightWidth: 1, gap: 8 }
          : { flexDirection: "row", justifyContent: "center", borderTopWidth: 1, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right },
      ]}
    >
      {wide ? <CornerMark on={here === "cain"} /> : null}
      {PLACES.map((p) => {
        const on = here === p.id;
        const color = on ? look.ink : look.mute;
        return (
          <Press key={p.id} role="link" label={p.name} current={on} onPress={() => go(p.to)} testID={`place-${p.id}`} containerStyle={wide ? undefined : styles.tab} style={styles.in}>
            <Icon name={p.id} size={25} color={color} />
            <Say as="small" color={color} numberOfLines={1} style={{ fontWeight: on ? "700" : "500" }}>
              {p.name}
            </Say>
          </Press>
        );
      })}
    </View>
  );
}

// What Cain is doing: a small mark in the band of every new page, and at the head of the bar on a wide screen.
export function CornerMark({ on, sky }: { on?: boolean; sky?: boolean }) {
  const look = useLook();
  const router = useRouter();
  const fill = sky ? "rgba(255, 255, 255, 0.13)" : on ? look.act : look.soft;
  return (
    <Press role="link" label="What Cain is doing" current={on} onPress={() => (on ? undefined : router.navigate(CORNER))} testID="corner" containerStyle={styles.round} style={[styles.round, styles.mark, { backgroundColor: fill }]}>
      <Icon name="cain" size={26} color={sky ? look.onSky : on ? look.onAct : look.ink} />
    </Press>
  );
}

const styles = StyleSheet.create({
  // Each as wide as its name needs, then an even share of the rest: the longest name fits a small phone.
  tab: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", maxWidth: 155 },
  in: { alignItems: "center", justifyContent: "center", gap: 2, paddingTop: 9, paddingBottom: 8, paddingHorizontal: 2 },
  round: { width: 46, height: 46, borderRadius: 23, alignSelf: "center" },
  mark: { alignItems: "center", justifyContent: "center" },
});
