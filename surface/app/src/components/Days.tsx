// The calendar's pieces: the switch between its views, one day's lines, and the week's days. Every time, title and
// "Leave" is a word, never a colour alone; each line is one control, at least 44 points tall.
import { useContext, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View, type HostInstance } from "react-native";
import { PARTIAL, cap, longDay, over, short, spoken, things, timeLabel, weekday, whole, type Day, type Entry } from "../calendar";
import { RADII, SPACE, TAP, elevate, useTheme } from "../theme";
import { Icon } from "./Icon";
import { Empty } from "./Parts";
import { Press } from "./Press";
import { FontScale, T } from "./Text";

export type View_ = "today" | "week";
const VIEWS: [View_, string][] = [["today", "Today"], ["week", "Week"]];

export function Switch({ view, onView }: { view: View_; onView: (v: View_) => void }) {
  const theme = useTheme();
  return (
    <View role="tablist" aria-label="Show" style={[styles.track, { backgroundColor: theme.dark ? theme.card : theme.soft }]}>
      {VIEWS.map(([v, name]) => {
        const on = v === view;
        return (
          <Press key={v} role="tab" selected={on} label={name} onPress={() => onView(v)} testID={`view-${v}`} containerStyle={{ flex: 1 }} style={[styles.tab, on ? elevate(theme, 2) : styles.off, on && theme.dark ? { backgroundColor: theme.soft2 } : null]}>
            <T variant={on ? "subheadStrong" : "subhead"} color={on ? theme.ink : theme.muted}>
              {name}
            </T>
          </Press>
        );
      })}
    </View>
  );
}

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

function Row({ e, day, next, onOpen }: { e: Entry; day: Day; next: boolean; onOpen: (e: Entry) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  return (
    <Press onPress={() => onOpen(e)} label={`${next ? "Next. " : ""}${spoken(e, day)}`} testID={`event-${e.k}`} style={next ? [styles.next, elevate(theme, 2)] : [styles.row, { borderColor: theme.line }]}>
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
    </Press>
  );
}

// One day: what is over folded to one line, the next thing raised, then the rest, then work in one quiet line.
export function DayList({ day, now, next, onOpen }: { day: Day; now: Date; next: Entry | null; onOpen: (e: Entry) => void }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const done = day.list.filter((e) => over(e, now));
  const rest = day.list.filter((e) => !over(e, now));
  const row = (e: Entry) => <Row key={e.k} e={e} day={day} next={e === next} onOpen={onOpen} />;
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

const lineOf = (e: Entry, d: Day) => (whole(e, d) ? e.title : `${timeLabel(e, d)}  ${e.title}`);

// Each day is one control that opens the day. On a phone the days run down the page; on a desktop they stand side by
// side. `from`: the day he came back from, which takes the focus again.
export function Week({ week, today, empty, columns, from, onDay }: { week: Day[]; today: string; empty: string; columns: boolean; from: string | null; onDay: (day: string) => void }) {
  return (
    <View style={columns ? styles.columns : null} testID="week">
      {week.map((d) => (
        <WeekDay key={d.day} day={d} today={d.day === today} empty={empty} column={columns} focus={from === d.day} onDay={onDay} />
      ))}
    </View>
  );
}

function WeekDay({ day, today, empty, column, focus, onDay }: { day: Day; today: boolean; empty: string; column: boolean; focus: boolean; onDay: (day: string) => void }) {
  const theme = useTheme();
  const max = column ? 6 : 4;
  const shown = day.list.length > max ? day.list.slice(0, max - 1) : day.list;
  const more = day.list.length - shown.length;
  const said = day.list.length ? `${cap(things(day.list.length))}. ${shown.map((e) => spoken(e, day)).join(". ")}${more ? `. ${more} more` : ""}.` : day.partial ? "" : `${empty}.`;
  return (
    <Press
      pressRef={useFocus(focus)}
      onPress={() => onDay(day.day)}
      label={`${today ? "Today, " : ""}${longDay(day.day)}. ${said}${day.partial ? ` ${PARTIAL}` : ""}${day.work ? ` ${day.work}` : ""}`}
      testID={`day-${Number(day.day.slice(8))}`}
      containerStyle={column ? styles.column : null}
      style={[column ? styles.columnIn : styles.weekRow, { borderColor: theme.line }]}
    >
      <View style={column ? styles.columnHead : styles.dayName}>
        <T variant="footnote" color={theme.muted} style={today ? { fontWeight: "700", color: theme.ink } : null}>
          {today ? "Today" : weekday(day.day, "short")}
        </T>
        <T variant="title">{String(Number(day.day.slice(8)))}</T>
      </View>
      <View style={styles.lines}>
        {shown.map((e) => (
          <View key={e.k} style={styles.title}>
            <T variant="subhead" numberOfLines={column ? 3 : 2} style={styles.line}>
              {lineOf(e, day)}
            </T>
            {e.family ? <Family /> : null}
          </View>
        ))}
        {more ? <T variant="subheadStrong" color={theme.muted}>{`${more} more`}</T> : null}
        {day.partial ? <T variant="subhead">{PARTIAL}</T> : null}
        {day.list.length || day.partial ? null : (
          <T variant="subhead" color={theme.muted}>
            {empty}
          </T>
        )}
        {day.work ? (
          <T variant="footnote" color={theme.muted}>
            {day.work}
          </T>
        ) : null}
      </View>
    </Press>
  );
}

export function AllWeek({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Press pressRef={useFocus(true)} onPress={onPress} label="All week" testID="all-week" style={styles.done}>
      <Icon name="back" size={18} color={theme.muted} />
      <T variant="subheadStrong">All week</T>
    </Press>
  );
}

// A view that takes another's place takes the focus too, so the keyboard and a screen reader never lose theirs.
function useFocus(on: boolean) {
  const ref = useRef<HostInstance>(null);
  useEffect(() => {
    if (on && Platform.OS === "web" && ref.current instanceof HTMLElement) ref.current.focus();
  }, [on]);
  return ref;
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", borderRadius: RADII.row, padding: 3, gap: 3, marginTop: SPACE.lg, marginBottom: SPACE.md, maxWidth: 440 },
  tab: { minHeight: TAP, borderRadius: 11, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  off: { borderColor: "transparent" },
  pill: { borderWidth: 1, borderRadius: RADII.pill, paddingHorizontal: 9, minHeight: 24, justifyContent: "center" },
  row: { flexDirection: "row", gap: SPACE.md, minHeight: 60, paddingVertical: SPACE.md, borderBottomWidth: 1 },
  next: { flexDirection: "row", gap: SPACE.md, minHeight: 60, padding: SPACE.lg, marginVertical: SPACE.sm, borderWidth: 1, borderRadius: RADII.row },
  time: { fontVariant: ["tabular-nums"], paddingTop: 1 },
  what: { flex: 1, gap: 3 },
  title: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: SPACE.sm, rowGap: 2 },
  leave: { flexDirection: "row", alignItems: "center", gap: 6 },
  done: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingRight: SPACE.sm },
  weekRow: { flexDirection: "row", gap: SPACE.md, paddingVertical: SPACE.md, borderBottomWidth: 1 },
  dayName: { width: 52 },
  lines: { flex: 1, gap: 5 },
  line: { flexShrink: 1, fontVariant: ["tabular-nums"] },
  columns: { flexDirection: "row", gap: SPACE.sm, marginTop: SPACE.sm },
  column: { flex: 1, flexBasis: 0, minWidth: 0 },
  columnIn: { flex: 1, borderTopWidth: 1, paddingTop: SPACE.sm, gap: SPACE.sm },
  columnHead: { gap: 0 },
});
