// A thing he can answer with a tap (shared/talk.ts Offer): the calendar App's own lines for it, shown exactly as sent,
// and one button for each answer. His device signs those very lines with the answer (shared/tap.ts), so what is drawn
// here is what he signs. For a change he typed, and for anything else that arrives as strings and answers.
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Offer } from "../../../shared/talk";
import { useTheme } from "../theme";
import { Press } from "./Press";
import { T } from "./Text";

export type OfferState = "sending" | "failed" | null;

export function TapOffer({ offer, shown, disabled, onAnswer, state, testID }: {
  offer: Offer;
  // The lines to draw, when they are not all of what is signed (offer.strings may end in marks that are never shown).
  // Left out: every string is drawn.
  shown?: string[];
  disabled?: boolean;
  // Signs and sends his answer; ok false: it didn't go.
  onAnswer: (offer: Offer, answer: string) => Promise<{ ok: boolean }>;
  // How his tap stands, when the caller knows it (an invitation's day does); otherwise kept here until the offer goes.
  state?: OfferState;
  testID: string;
}) {
  const theme = useTheme();
  const [own, setOwn] = useState<OfferState>(null);
  // Home's answer to a tap it didn't take comes into his talk as words; after a while he can tap again.
  useEffect(() => {
    if (own !== "sending") return;
    const t = setTimeout(() => setOwn(null), 30_000);
    return () => clearTimeout(t);
  }, [own]);
  const at = state === undefined ? own : state;
  const tap = (answer: string) => {
    setOwn("sending");
    void onAnswer(offer, answer).then(
      (r) => setOwn(r.ok ? "sending" : "failed"),
      () => setOwn("failed"),
    );
  };
  return (
    <View testID={testID} style={[styles.box, { borderColor: theme.lineRaised }]}>
      {(shown ?? offer.strings).map((s, i) => (
        <T key={i} variant="footnote" selectable testID={`${testID}-line-${i}`}>
          {s}
        </T>
      ))}
      <View style={styles.row}>
        {Object.entries(offer.answers).map(([word, label]) => (
          <Press key={word} onPress={() => tap(word)} disabled={disabled || at === "sending"} label={label} hint="Signs this answer on this device and sends it to your calendar" testID={`${testID}-${word}`} style={[styles.btn, { backgroundColor: theme.soft }]}>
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
