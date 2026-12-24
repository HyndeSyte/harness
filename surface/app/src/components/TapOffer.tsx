// A thing he can answer with a tap (shared/talk.ts Offer): the calendar App's lines exactly as sent, and a button for
// each answer. His device signs those very lines with the answer (shared/tap.ts): what is drawn is what he signs.
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Offer } from "../../../shared/talk";
import { useTalking } from "../talking";
import { useTheme } from "../theme";
import { Press } from "./Press";
import { T } from "./Text";

export function TapOffer({ offer, out, disabled, testID }: {
  offer: Offer;
  // A tap of his on this offer is out (conversation.ts tapOut): no second one until home has said what came of it.
  out: boolean;
  disabled?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  const { tap: send } = useTalking();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const tap = (answer: string) => {
    setBusy(true);
    void send(offer, answer)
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
          <Press key={word} onPress={() => tap(word)} disabled={disabled || out || busy} label={label} hint="Signs and sends this answer" testID={`${testID}-${word}`} style={[styles.btn, { backgroundColor: theme.soft }]}>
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
