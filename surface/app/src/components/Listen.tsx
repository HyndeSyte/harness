// Listen, at the top of Home: one button that reads the state line and what needs him, stopping at each decision.
// A device with no voice of its own shows nothing here.
import { StyleSheet, View } from "react-native";
import type { Board } from "../snapshot";
import { useCanListen, useListen } from "../speech";
import { RADII, SPACE, useTheme } from "../theme";
import { Press } from "./Press";
import { T } from "./Text";

export function Listen({ board, now }: { board: Board; now: Date }) {
  const theme = useTheme();
  const { state, start, next, stop } = useListen();
  if (!useCanListen()) return null;
  const active = state.phase === "speaking" || state.phase === "paused" ? state : null;
  const line =
    state.phase === "failed"
      ? "Listening didn't work on this device just now. Tap Listen to try again."
      : state.phase === "paused"
        ? `That was ${state.at} of ${state.of}. Answer it below, or tap Next.`
        : "";
  const button = (text: string, label: string, onPress: () => void, testID: string) => (
    <Press onPress={onPress} label={label} testID={testID} style={[styles.btn, { backgroundColor: theme.card, borderColor: theme.edge }]}>
      <T variant="subheadStrong">{text}</T>
    </Press>
  );
  return (
    <View style={styles.box} testID="listen">
      <View style={styles.row}>
        {active ? button("Stop", "Stop reading aloud", stop, "listen-stop") : button("Listen", "Listen: read what needs you aloud", () => start(board, now), "listen-start")}
        {active && active.at < active.of ? button("Next", "Next: read the next thing that needs you", next, "listen-next") : null}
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

const styles = StyleSheet.create({
  box: { marginTop: 14, gap: SPACE.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  btn: { borderWidth: 1, borderRadius: RADII.control, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
});
