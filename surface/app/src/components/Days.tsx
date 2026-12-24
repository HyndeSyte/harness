// The calendar's pieces: one day's lines. Every time, title and "Leave" is a word, never a colour alone.
import { useContext, useState } from "react";
import { StyleSheet, View } from "react-native";
import { PARTIAL, over, short, timeLabel, type Day, type Entry } from "../calendar";
import { RADII, SPACE, TAP, elevate, useTheme } from "../theme";
import { Icon } from "./Icon";
import { Empty } from "./Parts";
import { Press } from "./Press";
import { FontScale, T } from "./Text";

// The one pill: a Family event. His own carry none, and it never names a person: the data doesn't know who.
function Family() {
  const theme = useTheme();
  return (
    <View style={[styles.pill, { borderColor: theme.edge }]}>
      <T variant="footnote" style={{ fontWeight: "600" }}>
        Family
      </T>
    </View>
  );
}

function Row({ e, day, next }: { e: Entry; day: Day; next: boolean }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  return (
    <View testID={`event-${e.k}`} style={next ? [styles.next, elevate(theme, 2)] : [styles.row, { borderColor: theme.line }]}>
      <T variant="subheadStrong" style={[styles.time, { width: 58 * scale }]}>
        {timeLabel(e, day)}
      </T>
      <View style={styles.what}>
        <View style={styles.title}>
          <T variant={next ? "lede" : "bodyStrong"} style={{ flexShrink: 1 }}>
            {e.title}
          </T>
          {e.family ? <Family /> : null}
        </View>
        {e.leave !== null ? (
          <View style={styles.leave}>
            <Icon name="vehicles" size={18} color={theme.muted} />
            <T variant="subheadStrong">{`Leave ${short(e.leave)}`}</T>
          </View>
        ) : null}
        {e.place ? (
          <T variant="subhead" color={theme.muted} numberOfLines={2}>
            {e.place}
          </T>
        ) : null}
      </View>
    </View>
  );
}

// One day: what is over folded to one line, the next thing raised, then the rest, then work in one quiet line.
export function DayList({ day, now, next }: { day: Day; now: Date; next: Entry | null }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const done = day.list.filter((e) => over(e, now));
  const rest = day.list.filter((e) => !over(e, now));
  const row = (e: Entry) => <Row key={e.k} e={e} day={day} next={e === next} />;
  return (
    <View testID="day">
      {done.length ? (
        <Press onPress={() => setOpen(!open)} expanded={open} label={`${done.length} done earlier`} testID="done" style={styles.done}>
          <T variant="subhead" color={theme.muted}>{`${done.length} done earlier`}</T>
          <View style={{ transform: [{ rotate: open ? "-90deg" : "90deg" }] }}>
            <Icon name="chev" size={18} color={theme.muted} />
          </View>
        </Press>
      ) : null}
      {open ? done.map(row) : null}
      {rest.map(row)}
      {day.partial ? <Empty testID="partial">{PARTIAL}</Empty> : null}
      {day.work ? <Empty testID="work">{day.work}</Empty> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { borderWidth: 1, borderRadius: RADII.pill, paddingHorizontal: 9, minHeight: 24, justifyContent: "center" },
  row: { flexDirection: "row", gap: SPACE.md, minHeight: 60, paddingVertical: SPACE.md, borderBottomWidth: 1 },
  next: { flexDirection: "row", gap: SPACE.md, minHeight: 60, padding: SPACE.lg, marginVertical: SPACE.sm, borderWidth: 1, borderRadius: RADII.row },
  time: { fontVariant: ["tabular-nums"], paddingTop: 1 },
  what: { flex: 1, gap: 3 },
  title: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: 2 },
  leave: { flexDirection: "row", alignItems: "center", gap: 6 },
  done: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingRight: SPACE.sm },
});
