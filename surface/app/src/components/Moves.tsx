// His workouts, on Today and on top of Health and fitness (src/moves.ts).
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DaysAhead } from "../../../shared/calendar";
import type { Moves } from "../../../shared/life";
import { useLook } from "../look";
import { dayAlone, didDay, didLine, fits, MOVE_NAMES, nextLine, onIphone, toldOf, trainLink } from "../moves";
import { Arrow } from "./Arrow";
import { Button, Head, OpenRow, useContent } from "./Page";
import { Press } from "./Press";
import { Say } from "./Say";

// Whether the app opened is never told to a page. One still in front after WAIT may be one where nothing did, or the phone asking
// him first, so the line says only what to do if nothing did. Once the page has been left,
// or slept past its time, it did, and nothing is said then or when he comes back.
const WAIT = 2000, LATE = 1000, STAYS = 6000;
function useOpen() {
  const [tap, setTap] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!tap) return;
    const end = () => (setTap(0), setFailed(false));
    const at = Date.now();
    const said = setTimeout(() => (Date.now() - at > WAIT + LATE ? end() : setFailed(true)), WAIT);
    const gone = setTimeout(end, WAIT + STAYS);
    document.addEventListener("visibilitychange", end);
    return () => {
      clearTimeout(said);
      clearTimeout(gone);
      document.removeEventListener("visibilitychange", end);
    };
  }, [tap]);
  // In this same page: a new one would stay behind, empty.
  const open = (url: string) => () => (setFailed(false), setTap((n) => n + 1), void window.open(url, "_self"));
  return { failed, open };
}

// Start and Short, where they can work: on his iPhone. band: in the page's sky, where Start is the one button.
export function MoveButtons({ band }: { band?: boolean }) {
  const look = useLook();
  const { failed, open } = useOpen();
  const [start, short] = [trainLink("next"), trainLink("MVS")];
  if (!start || !short || !onIphone()) return null;
  return (
    <View style={band ? styles.band : null}>
      <View style={styles.acts}>
        <Button name="Start" label="Start a workout" kind={band ? "sun" : "soft"} onPress={open(start)} testID="move-start" />
        <Button name="Short" label="Short workout" kind={band ? "sky" : "soft"} onPress={open(short)} testID="move-short" />
      </View>
      <View role="status" aria-live="polite" accessibilityLiveRegion="polite" testID="move-shut">
        {failed ? (
          <Say as="quiet" color={band ? look.muteSky : look.mute} style={styles.shut}>
            If nothing opened, open the training app on your iPhone.
          </Say>
        ) : null}
      </View>
    </View>
  );
}

// One quiet row: Start and Short, or that one is done. Off his iPhone it keeps its place and says where workouts are, with what
// fits today, and opens his page. While this site has no link to his training app the row is there only once one is done.
export const rowShown = (moves: Moves | undefined, today: string) => !!(toldOf(moves, today).today || trainLink("next"));
export function MoveRow({ moves, days, today, now, onPress }: { moves?: Moves; days: DaysAhead | null; today: string; now: Date; onPress: () => void }) {
  const look = useLook();
  const told = toldOf(moves, today);
  if (told.today) return <OpenRow name="Workout done" under={didLine(told.today)} last onPress={onPress} testID="move" />;
  if (!trainLink("next")) return null;
  const under = fits(days, now);
  if (!onIphone()) return <OpenRow name="Workout" under={under ? `${under}, on your iPhone` : "On your iPhone"} last onPress={onPress} testID="move" />;
  return (
    <View style={styles.row} testID="move">
      <Press onPress={onPress} label={["Workout", under].filter(Boolean).join(", ")} testID="move-open" containerStyle={styles.words} style={styles.tall}>
        <View style={{ flex: 1 }}>
          <Say as="strong">Workout</Say>
          {under ? (
            <Say as="quiet" color={look.mute}>
              {under}
            </Say>
          ) : null}
        </View>
        <Arrow />
      </Press>
      <MoveButtons />
    </View>
  );
}

const FEW = 5;
export function moveSub(moves: Moves | undefined, today: string): string | null {
  const told = toldOf(moves, today), link = trainLink("next"), next = link && nextLine(told);
  const start = told.today ? `Done today: ${MOVE_NAMES[told.today.n]}.` : link && (onIphone() ? "Start opens your training app." : "Workouts start on your iPhone.");
  return [told.today && start, next && `${next}.`, !told.today && start].filter(Boolean).join(" ") || null;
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
      {shown.length < did.length ? <OpenRow name={`${did.length - shown.length} earlier`} last fold={false} onPress={() => setAll(true)} testID="move-more" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  band: { marginTop: 16 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  shut: { marginTop: 6, width: 0, minWidth: "100%" }, // as wide as the buttons and no wider, so they stay where they are
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 14, rowGap: 6, marginTop: 16 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 150 },
  tall: { flexDirection: "row", alignItems: "center", minHeight: 46 },
  none: { marginTop: 20 },
  log: { maxWidth: 640 },
  week: { marginTop: 20 },
  did: { minHeight: 46, paddingVertical: 10 }, // what it was under its day on the phone, beside it where there is room: one way for the whole list
  beside: { flexDirection: "row", alignItems: "baseline", columnGap: 12 },
  day: { flexGrow: 1, flexShrink: 1 },
});
