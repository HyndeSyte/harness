// Listen, at the top of Home: one button that reads the state line and what needs him, stopping at each decision.
// The card it is on is brought into view and outlined (Read), and its own buttons stay under the bar meanwhile.
// A device with no voice of its own shows nothing here.
import { useEffect, useRef, type ComponentRef, type ReactNode } from "react";
import { Platform, StyleSheet, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Board } from "../snapshot";
import { placeOf, useCanListen, useListen, useWaiting } from "../speech";
import { RADII, SPACE, useTheme } from "../theme";
import { Press } from "./Press";
import { BAR } from "./Screen";
import { T } from "./Text";

// Two taps this close are one double tap: the second would land on the button that took the first one's place.
const DOUBLE_MS = 500;

// shown: the ids of the cards on this screen. One read that isn't among them is behind Show all, or gone.
export function Listen({ board, now, shown }: { board: Board; now: Date; shown: readonly string[] }) {
  const theme = useTheme();
  const top = useSafeAreaInsets().top + BAR;
  const { state, card, start, next, stop } = useListen();
  const tapped = useRef(-DOUBLE_MS);
  const can = useCanListen();
  // The device's voices went away: nothing is being read, and there is no button to stop it with.
  useEffect(() => {
    if (!can) stop();
  }, [can, stop]);
  if (!can) return null;
  const active = state.phase === "speaking" || state.phase === "paused" ? state : null;
  const more = !!active && active.at < active.of;
  const done = state.phase === "paused" && !more;
  const place = state.phase === "paused" && card !== null ? placeOf(card, board, now, shown) : "gone";
  const line =
    state.phase === "failed"
      ? "Listening didn't work on this device just now. Tap Listen to try again."
      : state.phase === "paused"
        ? [
            state.cut ? `Reading stopped at ${state.at} of ${state.of}.` : state.of === 1 ? "That was the only one." : `That was ${state.at} of ${state.of}.`,
            place === "gone" ? (more ? "Tap Next." : "") : `${place === "here" ? "Answer it on the outlined card" : "It is under Show all, outlined below"}${more ? ", or tap Next." : "."}`,
          ].join(" ").trim()
        : "";
  const once = (act: () => void) => () => {
    const at = performance.now();
    if (at - tapped.current < DOUBLE_MS) return;
    tapped.current = at;
    act();
  };
  const button = (text: string, label: string, onPress: () => void, testID: string) => (
    <Press onPress={once(onPress)} label={label} testID={testID} style={[styles.btn, { backgroundColor: theme.card, borderColor: theme.edge }]}>
      <T variant="subheadStrong">{text}</T>
    </Press>
  );
  return (
    <View style={[styles.box, active ? [sticky, { top, backgroundColor: theme.app }] : null]} testID="listen">
      <View style={styles.row}>
        {active ? button(done ? "Done" : "Stop", done ? "Done listening" : "Stop reading aloud", stop, "listen-stop") : button("Listen", "Listen: read what needs you aloud", () => start(board, now), "listen-start")}
        {more ? button("Next", "Next: read the next thing that needs you", next, "listen-next") : null}
      </View>
      {/* Silent while the voice speaks, so a screen reader never talks over it. */}
      <View role="status" aria-live="polite" accessibilityLiveRegion="polite">
        {line ? (
          <T variant="subhead" color={theme.muted} testID="listen-line">
            {line}
          </T>
        ) : null}
      </View>
    </View>
  );
}

const sticky = { position: "sticky", zIndex: 2, paddingVertical: SPACE.sm } as object as ViewStyle;

// Round a card: while it is the one read, it is brought into view, moving the page no more than that takes, and
// outlined; and again as it waits there, since Listen's line then takes room above it. The room kept is for the bar
// with Listen's own buttons and line above it, at the largest text, and Talk to Cain's below.
const ROOM = { above: BAR + 140, below: 110 };
export function Read({ on, children, testID }: { on: boolean; children: ReactNode; testID?: string }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const ref = useRef<ComponentRef<typeof View>>(null);
  const waits = useWaiting();
  useEffect(() => {
    const el: unknown = ref.current;
    if (!on || Platform.OS !== "web" || !(el instanceof HTMLElement)) return;
    el.style.scrollMarginTop = `${insets.top + ROOM.above}px`;
    el.style.scrollMarginBottom = `${insets.bottom + ROOM.below}px`;
    el.scrollIntoView?.({ block: "nearest" });
  }, [on, waits, insets.top, insets.bottom]);
  return (
    <View ref={ref} aria-current={on || undefined} testID={testID} style={on ? { borderRadius: RADII.card, outlineWidth: 3, outlineStyle: "solid", outlineColor: theme.accent, outlineOffset: 3 } : null}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { marginTop: 14, gap: SPACE.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  btn: { borderWidth: 1, borderRadius: RADII.control, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
});
