// His workouts, on Today and on top of Health and fitness (src/moves.ts).
import { useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import type { DaysAhead } from "../../../shared/calendar";
import type { Moves } from "../../../shared/life";
import { useLook } from "../look";
import { dayAlone, didDay, didLine, fits, MOVE_NAMES, toldOf, trainLink } from "../moves";
import { Button, Head, OpenRow, useContent } from "./Page";
import { Press } from "./Press";
import { Say } from "./Say";

// band: in the page's sky, where Start is the one button.
export function MoveButtons({ band }: { band?: boolean }) {
  const [start, short] = [trainLink("next"), trainLink("MVS")];
  if (!start || !short) return null;
  const go = (url: string) => () => void Linking.openURL(url).catch(() => undefined);
  return (
    <View style={band ? styles.band : null}>
      <View style={styles.acts}>
        <Button name="Start" label="Start a workout" kind={band ? "sun" : "soft"} onPress={go(start)} testID="move-start" />
        <Button name="Short" label="Short workout" kind={band ? "sky" : "soft"} onPress={go(short)} testID="move-short" />
      </View>
    </View>
  );
}

// One quiet row: Start and Short, or that one is done. While this site has no address for his training app there is
// nothing to start, so the row is there only once one is done.
export const rowShown = (moves: Moves | undefined, today: string) => !!(toldOf(moves, today).today || trainLink("next"));
export function MoveRow({ moves, days, today, now, onPress }: { moves?: Moves; days: DaysAhead | null; today: string; now: Date; onPress: () => void }) {
  const look = useLook();
  const told = toldOf(moves, today);
  if (told.today) return <OpenRow name="Workout done" under={didLine(told.today)} last onPress={onPress} testID="move" />;
  if (!trainLink("next")) return null;
  const under = fits(days, now);
  return (
    <View style={styles.row} testID="move">
      <Press onPress={onPress} label={["Workout", under].filter(Boolean).join(", ")} testID="move-open" containerStyle={styles.words} style={styles.tall}>
        <Say as="strong">Workout</Say>
        {under ? (
          <Say as="quiet" color={look.mute}>
            {under}
          </Say>
        ) : null}
      </Press>
      <MoveButtons />
    </View>
  );
}

const FEW = 5;
export function moveSub(moves: Moves | undefined, today: string): string | null {
  const { today: done } = toldOf(moves, today);
  return done ? `Done today: ${MOVE_NAMES[done.n]}.` : trainLink("next") && "Start opens your training app.";
}
// This week in one line, and what the log holds. gone: with none here, none is on its way.
export function MoveLog({ moves, gone, today }: { moves?: Moves; gone: boolean; today: string }) {
  const look = useLook();
  const [all, setAll] = useState(false);
  const { two } = useContent();
  const { asOf, week, all: did, ahead } = toldOf(moves, today);
  if (!moves)
    return (
      <Say color={look.mute} style={styles.none} testID="move-none">
        {gone ? "Workout history isn't available" : "History not loaded yet"}
      </Say>
    );
  const shown = all || did.length <= FEW + 1 ? did : did.slice(0, FEW);
  return (
    <View style={styles.log}>
      {week ? (
        <Say style={styles.week} testID="move-week">
          {week}
        </Say>
      ) : null}
      <Head testID="move-history">{asOf ? `History as of ${dayAlone(asOf, today)}` : "History"}</Head>
      {asOf ? null : <Say color={look.mute}>How new it is isn't known</Say>}
      {shown.map((x, i) => (
        <View key={i} style={[styles.did, two && styles.beside, { borderColor: look.line, borderBottomWidth: i === shown.length - 1 && shown.length === did.length ? 0 : 1 }]} testID={`did-${i}`}>
          <Say as="strong" style={styles.day}>
            {didDay(x.d, today)}
          </Say>
          <Say as="quiet" color={look.mute}>
            {didLine(x)}
          </Say>
        </View>
      ))}
      {moves.did.length ? null : <Say color={look.mute}>No workouts in it yet</Say>}
      {ahead ? (
        <Say color={look.mute} testID="move-ahead">
          {`${ahead} dated after ${dayAlone(asOf ?? today, today)} ${ahead === 1 ? "isn't" : "aren't"} shown`}
        </Say>
      ) : null}
      {shown.length < did.length ? <OpenRow name={`${did.length - shown.length} earlier`} last onPress={() => setAll(true)} testID="move-more" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  band: { marginTop: 16 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 6, marginTop: 16 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 150 },
  tall: { minHeight: 46, justifyContent: "center" },
  none: { marginTop: 20 },
  log: { maxWidth: 640 },
  week: { marginTop: 20 },
  did: { minHeight: 46, paddingVertical: 10 }, // what it was under its day on the phone, beside it where there is room: one way for the whole list
  beside: { flexDirection: "row", alignItems: "baseline", columnGap: 12 },
  day: { flexGrow: 1, flexShrink: 1 },
});
