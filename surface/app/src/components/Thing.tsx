// One open thing: whose move it is, its last day, and what is known about it. A field the record doesn't have is not drawn. A question
// with options has its own page (app/decide), which opens this for the rest.
import { usePathname, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { todayAt } from "../calendar";
import { useNow } from "../data";
import { hasStep } from "../act-say";
import { useActs } from "../acts";
import { AREA_NAMES, dayLines, facts, isUp, moveLine } from "../life";
import { useThings } from "../life-now";
import { isLocked, useLock } from "../lock";
import { useLook } from "../look";
import { useSheet } from "../sheet";
import { isBlind } from "../sums";
import { ThingActs } from "./Acts";
import { Dot } from "./Lane";
import { LockedBlock, LockedSums } from "./Lock";
import { OpenRow } from "./Page";
import { Say, SHEET_TITLE_ID } from "./Say";

export function ThingSheet({ k }: { k: string }) {
  const look = useLook();
  const now = useNow();
  const { live, things } = useThings(true);
  const router = useRouter();
  const path = usePathname();
  const { close } = useSheet();
  const [more, setMore] = useState(false);
  const lock = useLock();
  const acts = useActs();
  const t = things?.find((x) => x.k === k);
  if (!t || !live.body)
    return (
      <View testID="thing-sheet">
        <Say as="head" nativeID={SHEET_TITLE_ID} role="heading" aria-level={2} style={styles.title}>
          This isn't here now
        </Say>
        <Say color={look.mute} role="status">
          It isn't in the newest list on this device.
        </Say>
      </View>
    );
  if (isLocked(t.a) && lock !== "open") return <LockedBlock sheet />;
  const today = todayAt(live.body, now);
  const whole = `/part/${t.a}` as const;
  // Its next step stands right over the button that says he did it (ThingActs), so it isn't said a second time here.
  const step = acts.on && !isBlind(t) && hasStep(t, today);
  const move = moveLine(t, today);
  const known = facts(t, today).filter(([label]) => !step || label !== "Next step");
  const behind = isBlind(t) ? [] : known.filter(([label]) => !isUp(label));
  const choose = t.choice && !t.end && path !== `/decide/${k}` ? t.choice.q : null;
  const fact = ([label, text]: [string, string]) => (
    <View key={label} style={[styles.fact, { borderColor: look.line }]}>
      <Say as="small" color={look.mute}>
        {label}
      </Say>
      <Say>{text}</Say>
    </View>
  );
  return (
    <View testID="thing-sheet">
      <Say as="head" nativeID={SHEET_TITLE_ID} role="heading" aria-level={2} style={styles.title}>
        {t.t}
      </Say>
      <View style={styles.part}>
        <Dot a={t.a} />
        <Say as="quiet" color={look.mute}>
          {AREA_NAMES[t.a]}
        </Say>
      </View>
      {step && move === t.next ? null : (
        <Say as="strong" style={styles.gap} testID="thing-move">
          {move}
        </Say>
      )}
      {(t.end ? [] : dayLines(t, today)).map((l) => <Say key={l}>{l}</Say>)}
      {t.about ? <Say style={styles.gap}>{t.about}</Say> : null}
      <ThingActs t={t} today={today} />
      {known.filter(([label]) => isUp(label)).map(fact)}
      {behind.length ? (
        <View style={styles.gap}>
          <OpenRow name="More about it" line={more ? "Hide" : "Show"} label="More about it" expanded={more} last onPress={() => setMore(!more)} testID="thing-more" />
          {more ? behind.map(fact) : null}
        </View>
      ) : null}
      {choose ? (
        <OpenRow
          name={choose}
          under="See the options side by side"
          last
          onPress={() => {
            close();
            router.push(`/decide/${k}`);
          }}
          testID="thing-choose"
        />
      ) : null}
      {path === whole ? null : (
        <OpenRow
          name={`All of ${AREA_NAMES[t.a]}`}
          last
          onPress={() => {
            close();
            router.push(whole);
          }}
          testID="thing-part"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { paddingRight: 48, marginTop: 10 },
  part: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  gap: { marginTop: 14 },
  fact: { borderTopWidth: 1, paddingTop: 10, marginTop: 12 },
});
