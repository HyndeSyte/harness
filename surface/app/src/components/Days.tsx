// The calendar's pieces: one day's lines. What is on now, next, clashing or Family is a word, never a look alone.
import { useContext, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { clash, leaveLine, mark, over, spoken, times, type Day, type Entry } from "../calendar";
import { RADII, SPACE, TAP, elevate, useTheme } from "../theme";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { FontScale, T } from "./Text";

const web = Platform.OS === "web";
const unread = web ? { "aria-hidden": true } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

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

function Row({ e, day, next, now }: { e: Entry; day: Day; next: Entry | null; now: Date | null }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const [at, to] = times(e, day);
  const [on, leave, both] = [mark(e, day, next, now), leaveLine(e, now), clash(e, day)];
  const said = spoken(e, day, next, now);
  const up = e === next;
  // With large text the time stands over the title, so neither is squeezed.
  const tall = scale > 1.2;
  return (
    // A screen reader gets one line that says it all and none of the drawn pieces: text on the web, the row's label in an app.
    <View {...(web ? null : { accessible: true, accessibilityLabel: said })} role="listitem" testID={`event-${e.k}`} style={[up ? [styles.next, elevate(theme, 2)] : [styles.row, { borderColor: theme.line }], tall ? styles.tall : null]}>
      {web ? (
        <T style={styles.spoken} testID="spoken">
          {said}
        </T>
      ) : null}
      <View {...unread} style={tall ? styles.title : styles.time}>
        <T variant="subheadStrong" style={styles.digits}>
          {at}
        </T>
        {to ? (
          <T variant="footnote" color={theme.muted} style={styles.digits}>
            {to}
          </T>
        ) : null}
      </View>
      <View {...unread} style={tall ? styles.rows : styles.what}>
        {on ? (
          <T variant="footnote" color={theme.accent} style={{ fontWeight: "700" }}>
            {on}
          </T>
        ) : null}
        <View style={styles.title}>
          <T variant={e.work ? "body" : up ? "lede" : "bodyStrong"} color={e.work ? theme.muted : theme.ink} style={{ flexShrink: 1 }}>
            {e.title}
          </T>
          {e.family ? <Family /> : null}
        </View>
        {leave ? (
          <View style={styles.leave}>
            <Icon name="vehicles" size={18} color={theme.muted} />
            <T variant="subheadStrong" style={{ flexShrink: 1 }}>
              {leave}
            </T>
          </View>
        ) : null}
        {both ? <T variant="subheadStrong">{both}</T> : null}
        {e.place ? (
          <T variant="subhead" color={theme.muted}>
            {e.place}
          </T>
        ) : null}
      </View>
    </View>
  );
}

// One day: what is over folded to one line, then the rest, the next thing raised. An old copy has no `now`: nothing in it
// is called over, on now or next.
export function DayList({ day, now, next }: { day: Day; now: Date | null; next: Entry | null }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const done = now ? day.list.filter((e) => over(e, now)) : [];
  const rest = day.list.filter((e) => !done.includes(e));
  const row = (e: Entry) => <Row key={e.k} e={e} day={day} next={next} now={now} />;
  return (
    <View testID="day">
      {done.length ? (
        <Press onPress={() => setOpen(!open)} expanded={open} label={`${done.length} earlier today`} testID="done" style={styles.done}>
          <T variant="subhead" color={theme.muted}>{`${done.length} earlier today`}</T>
          <View style={{ transform: [{ rotate: open ? "-90deg" : "90deg" }] }}>
            <Icon name="chev" size={18} color={theme.muted} />
          </View>
        </Press>
      ) : null}
      <View role="list">
        {open ? done.map(row) : null}
        {rest.map(row)}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { borderWidth: 1, borderRadius: RADII.pill, paddingHorizontal: 9, minHeight: 24, justifyContent: "center" },
  row: { flexDirection: "row", gap: SPACE.md, minHeight: 60, paddingVertical: SPACE.md, borderBottomWidth: 1 },
  next: { flexDirection: "row", gap: SPACE.md, minHeight: 60, padding: SPACE.lg, marginVertical: SPACE.sm, borderWidth: 1, borderRadius: RADII.row },
  tall: { flexDirection: "column", gap: 2 },
  time: { width: 84, paddingTop: 1 },
  digits: { fontVariant: ["tabular-nums"] },
  what: { flex: 1, gap: 3 },
  rows: { gap: 3 },
  spoken: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, overflow: "hidden", opacity: 0 },
  title: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: 2 },
  leave: { flexDirection: "row", alignItems: "center", gap: 6 },
  done: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingRight: SPACE.sm },
});
