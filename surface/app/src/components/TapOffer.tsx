// An offer (shared/talk.ts): the calendar App's lines as sent and a button per answer. What is drawn is what he signs.
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Offer } from "../../../shared/talk";
import type { TapOut } from "../conversation";
import { lockNow } from "../lock";
import { useTalking } from "../talking";
import { useTheme } from "../theme";
import { Press } from "./Press";
import { T } from "./Text";

export function TapOffer({ offer, out, disabled, testID }: {
  offer: Offer;
  out?: TapOut;
  disabled?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  const talking = useTalking();
  const [busy, setBusy] = useState(false);
  const tap = (answer: string) => {
    if (lockNow() !== "open") return; // shut since this was drawn
    setBusy(true);
    void talking.tap(offer, answer).finally(() => setBusy(false));
  };
  return (
    <View testID={testID} style={[styles.box, { borderColor: theme.lineRaised }]}>
      {offer.strings.map((s, i) => (
        <T key={i} variant="footnote" selectable testID={`${testID}-line-${i}`}>
          {s}
        </T>
      ))}
      <View style={styles.row}>
        {Object.entries(offer.answers).map(([word, label]) => (
          <Press key={word} onPress={() => tap(word)} disabled={disabled || !!out || busy} label={label} hint="Signs and sends this answer" testID={`${testID}-${word}`} style={[styles.btn, { backgroundColor: theme.soft }]}>
            <T variant="subheadStrong">{label}</T>
          </Press>
        ))}
      </View>
      {out || busy ? (
        <T variant="footnote" color={theme.muted} role="status" aria-live="polite" accessibilityLiveRegion="polite" testID={`${testID}-state`}>
          {out?.unsure ? "Not confirmed yet." : "On its way."}
        </T>
      ) : null}
      {out?.unsure ? (
        <Press onPress={() => talking.again(out.nonce)} disabled={disabled} label="Send again" testID={`${testID}-again`} style={[styles.btn, { backgroundColor: theme.soft }]}>
          <T variant="subheadStrong">Send again</T>
        </Press>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 6 },
  row: { flexDirection: "row", gap: 8, marginTop: 4 },
  btn: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", minHeight: 44 },
});
