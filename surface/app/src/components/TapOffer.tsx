// A thing he can answer with a tap (shared/talk.ts Offer): the calendar App's own lines for it, shown exactly as sent,
// and one button for each answer. His device signs those very lines with the answer (shared/tap.ts), so what is drawn
// here is what he signs. For a change he typed, and for anything else that arrives as strings and answers.
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Offer } from "../../../shared/talk";
import { useTheme } from "../theme";
import { Press } from "./Press";
import { T } from "./Text";

export function TapOffer({ offer, out, disabled, onAnswer, testID }: {
  offer: Offer;
  // A tap of his on this offer is out (conversation.ts tapOut): no second one until home has said what came of it.
  out: boolean;
  disabled?: boolean;
  // Signs and sends his answer; ok false: it didn't go.
  onAnswer: (offer: Offer, answer: string) => Promise<{ ok: boolean }>;
  testID: string;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const tap = (answer: string) => {
    setBusy(true);
    void onAnswer(offer, answer)
      .then((r) => setFailed(!r.ok), () => setFailed(true))
      .finally(() => setBusy(false));
  };
  const at = out || busy ? "sending" : failed ? "failed" : null;
  return (
    <View testID={testID} style={[styles.box, { borderColor: theme.lineRaised }]}>
      {offer.strings.map((s, i) => (
        <T key={i} variant="footnote" selectable testID={`${testID}-line-${i}`}>
          {s}
        </T>
      ))}
      <View style={styles.row}>
        {Object.entries(offer.answers).map(([word, label]) => (
          <Press key={word} onPress={() => tap(word)} disabled={disabled || out || busy} label={label} hint="Signs this answer on this device and sends it to your calendar" testID={`${testID}-${word}`} style={[styles.btn, { backgroundColor: theme.soft }]}>
            <T variant="subheadStrong">{label}</T>
          </Press>
        ))}
      </View>
      {at ? (
        <T variant="footnote" color={theme.muted} role="status" aria-live="polite" accessibilityLiveRegion="polite" testID={`${testID}-state`}>
          {at === "sending" ? "Sent to your calendar." : "That didn't go. Nothing changed."}
        </T>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  row: { flexDirection: "row", gap: 8, marginTop: 4 },
  btn: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", minHeight: 44 },
});
