import { StyleSheet, View } from "react-native";
import { canUndo } from "../act-keep";
import { named, tapLine } from "../act-say";
import { useActs, useDrew } from "../acts";
import { todayAt } from "../calendar";
import { inSight } from "../components/Acts";
import { LockedRest } from "../components/Lock";
import { NoList } from "../components/NoList";
import { Button, Page } from "../components/Page";
import { Say } from "../components/Say";
import { useNow } from "../data";
import { useGoThing } from "../go";
import { onDay } from "../life";
import { useThings } from "../life-now";
import { useLock } from "../lock";
import { useLook } from "../look";

// What he tapped here in the last month, and for a day what was turned down, newest first, each with its way back for as long as there is one. One on a
// thing that is held back is here only while the lock is open; that there may be some is said the same way whether there are any or not. Each is named
// only as its mark allows, open or not, and one that is short here is undone on its own sheet.
// Home undoes nothing that left the list.
export default function Taps() {
  const acts = useActs();
  const goThing = useGoThing();
  const look = useLook();
  const lock = useLock();
  const now = useNow();
  const { live, things } = useThings();
  // One that was undone says so in its own place, so the undo itself isn't a second row.
  const list = live.body && things ? inSight(acts, lock).filter((r) => r.on.act !== "undo" || r.state !== "applied") : [];
  useDrew(list);
  if (!live.body || !things)
    return (
      <NoList live={live} name="Your last taps" testID="taps-page">
        {live.state === "opening" || live.state === "off" ? null : <Say style={styles.list}>Your taps are kept. They show once the list is back.</Say>}
      </NoList>
    );
  const { tz } = live.body;
  const today = todayAt(live.body, now);
  const when = (at: number) => {
    const day = new Date(at).toLocaleDateString("en-CA", { timeZone: tz });
    const time = new Date(at).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
    return `${day === today ? "today" : onDay(day, today)}, ${time}`;
  };
  return (
    <Page finding={list.length ? "Your last taps" : "No taps to show"} sub="Your taps on this device show here for a while." testID="taps-page">
      <View style={styles.list}>
        {list.map((r, i) => {
          const name = named(r), thing = things.find((t) => t.k === r.thing.k);
          const can = acts.on ? canUndo(r, acts.all, acts.now) : null, gone = !thing && !!can && (can === "undo" || acts.short(r));
          return (
            <View key={r.id} style={[styles.row, { borderColor: look.line, borderBottomWidth: i === list.length - 1 ? 0 : 1 }]} role="group" aria-label={name} testID={`tap-${i}`}>
              <View style={styles.words}>
                <Say as="ask">{name}</Say>
                <Say role="status" aria-live="polite">{tapLine(r, acts.all, acts.now, today, thing)}</Say>
                <Say as="quiet" color={look.mute}>
                  {`Tapped ${when(r.at)}`}
                </Say>
                {gone ? <Say as="quiet">It isn't in the newest list, so it can't be undone here.</Say> : null}
              </View>
              {!can || gone ? null : !acts.short(r) ? (
                <Button name="Undo" label={`Undo: ${name}`} onPress={() => void acts.undo(r)} testID={`tap-${i}-undo`} />
              ) : (
                <Button name="Open it" label={`Open it: ${name}`} onPress={() => goThing(thing!)} testID={`tap-${i}-open`} />
              )}
            </View>
          );
        })}
      </View>
      {lock === "open" ? null : <LockedRest name="Some taps may be locked" />}
    </Page>
  );
}

const styles = StyleSheet.create({
  list: { marginTop: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 14, paddingVertical: 14 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 200, gap: 2 },
});
