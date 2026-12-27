// The calendar's pieces: the switch between its views, one day's lines, and the week's days. What is on now, next, clashing or Family is a word, never a look alone.
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View, type HostInstance, type LayoutChangeEvent } from "react-native";
import { bandsOf, cap, clash, dayCount, dayName, emptyDay, eventsOf, leaveLine, mark, monthShort, nameAt, opens, over, spoken, things, times, weekday, whole, workLine, type Band, type Cell, type Day, type Entry } from "../calendar";
import { RADII, SPACE, TAP, elevate, useTheme } from "../theme";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { FontScale, T } from "./Text";

const web = Platform.OS === "web";
const unread = web ? { "aria-hidden": true } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

export type View_ = "today" | "week" | "five";

// `day`: what the first is called, "Today" or, away from home, the day's own name.
export function Switch({ view, day, onView }: { view: View_; day: string; onView: (v: View_) => void }) {
  const theme = useTheme();
  return (
    <View role="tablist" aria-label="Show" style={[styles.track, { backgroundColor: theme.dark ? theme.card : theme.soft }]}>
      {([["today", day], ["week", "Week"], ["five", "5 weeks"]] as const).map(([v, name]) => {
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

function Row({ e, day, next, now, onOpen }: { e: Entry; day: Day; next: Entry | null; now: Date | null; onOpen: (e: Entry) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const [at, to] = times(e, day);
  const [on, count, leave, both] = [mark(e, day, next, now), dayCount(e, day), leaveLine(e, now, day), clash(e, day)];
  const up = e === next;
  // With large text the time stands over the title, so neither is squeezed.
  const tall = scale > 1.2;
  const said = spoken(e, day, next, now);
  const look = [up ? [styles.next, elevate(theme, 2)] : [styles.row, { borderColor: theme.line }], tall ? styles.tall : null];
  const drawn = (
    <>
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
        {count ? <T variant="subhead">{count}</T> : null}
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
    </>
  );
  // One stop and one line for a screen reader, none of the drawn pieces. A line with nothing to open has it as text on the
  // web, where a plain item's label isn't read reliably, and as its label in an app.
  return (
    <View role="listitem">
      {!opens(e) ? (
        <View {...(web ? null : { accessible: true, accessibilityLabel: said })} testID={`event-${e.k}`} style={look}>
          {web ? (
            <T style={styles.spoken} testID="spoken">
              {said}
            </T>
          ) : null}
          {drawn}
        </View>
      ) : (
        <Press onPress={() => onOpen(e)} label={said} testID={`event-${e.k}`} style={look}>
          {drawn}
        </Press>
      )}
    </View>
  );
}

// One day: what is over folded to one line, then the rest, the next thing raised. An old copy has no `now`: nothing in it
// is called over, on now or next.
export function DayList({ day, now, next, onOpen }: { day: Day; now: Date | null; next: Entry | null; onOpen: (e: Entry) => void }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const done = now ? day.list.filter((e) => over(e, now)) : [];
  const rest = day.list.filter((e) => !done.includes(e));
  const row = (e: Entry) => <Row key={e.k} e={e} day={day} next={next} now={now} onOpen={onOpen} />;
  return (
    <View testID="day">
      {done.length ? (
        <Press onPress={() => setOpen(!open)} expanded={open} label={`${done.length} earlier`} testID="done" style={styles.done}>
          <T variant="subhead" color={theme.muted}>{`${done.length} earlier`}</T>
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

// `today`: the day called so, none away from home. Each day is one control that opens the day. On a phone the days run down the page; on a desktop they stand side by
// side. `from`: the day he came back from, which takes the focus again.
export function Week({ week, today, now, columns, from, onDay }: { week: Day[]; today: string | null; now: Date | null; columns: boolean; from: string | null; onDay: (day: string) => void }) {
  return (
    <View style={columns ? styles.columns : null} testID="week">
      {week.map((d) => (
        <WeekDay key={d.day} day={d} today={d.day === today} name={dayName(d.day, !today)} empty={emptyDay(d, now)} column={columns} focus={from === d.day} onDay={onDay} />
      ))}
    </View>
  );
}

// Work's line breaks before its times, so no "PM" stands alone. In a narrow column or large text it may break between the two times as well.
const kept = (line: string, narrow: boolean) => line.replace(/from .*$/, (t) => (narrow ? t.replace(/ (?!to )/g, "\u00a0") : t.replaceAll(" ", "\u00a0")));

function WeekDay({ day, today, name, empty, column, focus, onDay }: { day: Day; today: boolean; name: string; empty: string | null; column: boolean; focus: boolean; onDay: (day: string) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const max = column ? 6 : 4;
  const [list, work, both] = [eventsOf(day), workLine(day) ?? day.blocked, day.list.some((e) => clash(e, day)) ? "Some overlap" : null];
  const shown = list.length > max ? list.slice(0, max - 1) : list;
  const more = list.length > shown.length ? `${list.length - shown.length} more` : null;
  const said = [today && "Today", name, list.length ? cap(things(list.length)) : empty, ...shown.map((e) => spoken(e, day, null, null)), more, both, work];
  return (
    <Press
      pressRef={useFocus(focus)}
      onPress={() => onDay(day.day)}
      label={said.filter(Boolean).join(". ")}
      testID={`day-${Number(day.day.slice(8))}`}
      containerStyle={column ? styles.column : null}
      style={[column ? styles.columnIn : styles.weekRow, { borderColor: theme.line }]}
    >
      <View style={column ? null : { width: 52 * scale }}>
        <T variant="footnote" color={theme.muted} style={today ? { fontWeight: "700", color: theme.ink } : null}>
          {today ? "Today" : weekday(day.day, "short")}
        </T>
        <T variant="title">{String(Number(day.day.slice(8)))}</T>
      </View>
      <View style={styles.lines}>
        {shown.map((e) => (
          <View key={e.k} style={styles.title}>
            <T variant="subhead" numberOfLines={column ? 3 : 2} style={[styles.digits, { flexShrink: 1 }]}>
              {whole(e, day) ? null : <T variant="subheadStrong">{`${times(e, day)[0]}  `}</T>}
              {e.title}
            </T>
            {e.family ? <Family /> : null}
            {dayCount(e, day) ? <T variant="footnote" color={theme.muted}>{dayCount(e, day)}</T> : null}
          </View>
        ))}
        {more ? <T variant="subheadStrong" color={theme.muted}>{more}</T> : null}
        {both ? <T variant="subheadStrong">{both}</T> : null}
        {list.length || !empty ? null : (
          <T variant="subhead" color={theme.muted}>
            {empty}
          </T>
        )}
        {work ? (
          <T variant="footnote" color={theme.muted}>
            {kept(work, column || scale > 1.1)}
          </T>
        ) : null}
      </View>
      {column ? null : <Icon name="chev" size={20} color={theme.muted} />}
    </Press>
  );
}

const DOTS = 4;
// A row's own height before its bands, and a band's.
const [CELL, BAND, BAND_PAD] = [62, 22, 4];

// Five weeks as a grid: each day its date and a dot for each event, counted and never told apart; a trip a band with its
// name, said once and whole. Each day is one control that opens the day, and says in words what the dots only count.
export function FiveWeeks({ rows, today, now, from, work, onDay }: { rows: Cell[][]; today: string | null; now: Date | null; from: string | null; work: boolean; onDay: (day: string) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  // What only drawing tells: the grid's width, each trip's name on one line, and the height of one under its band.
  const [size, setSize] = useState<Record<string, number>>({});
  const measure = (key: string, side: "width" | "height") => ({ nativeEvent: { layout } }: LayoutChangeEvent) =>
    setSize((was) => (Math.abs((was[key] ?? -1) - layout[side]) < 0.5 ? was : { ...was, [key]: layout[side] }));
  const banded = rows.map(bandsOf);
  const start = today ?? rows.flat().find((c) => c.day)?.date ?? "";
  const missed = rows.flat().some((c) => c.day && !(c.day.read.me && c.day.read.family));
  const trips = [...new Set(banded.flat().map((b) => b.e))];
  const names = new Map(
    trips.map((e) => {
      const pieces = banded.flat().filter((b) => b.e === e);
      const { at, under } = nameAt(pieces.map((b) => ((b.to - b.from + 1) * (size.grid ?? 7)) / 7 - 2 * BAND_PAD), size.grid ? size[e.k] : undefined);
      return [pieces[at], under];
    }),
  );
  const under = (b: Band) => (names.get(b) ? (size[`${b.e.k} under`] ?? BAND * scale) : 0);
  return (
    <View testID="five" style={styles.five} onLayout={measure("grid", "width")}>
      <View {...unread} style={styles.ruler}>
        <View style={styles.rulerIn}>
          {trips.map((e) => (
            <T key={e.k} variant="footnote" onLayout={measure(e.k, "width")}>
              {e.title}
            </T>
          ))}
        </View>
      </View>
      <View {...unread} style={styles.cells}>
        {rows[0].map((c) => (
          <T key={c.date} variant="footnote" color={theme.muted} style={styles.cellName}>
            {weekday(c.date, "short")}
          </T>
        ))}
      </View>
      {rows.map((row, r) => {
        const bands = banded[r];
        // Each lane is as deep as its band and the names under it, one below the other.
        const lane = (l: number) => bands.filter((b) => b.lane === l);
        const [one, two] = [0, 1].map((l) => (lane(l).length ? BAND * scale + lane(l).reduce((n, b) => n + under(b), 0) : 0));
        const top = (b: Band) => (CELL - 4) * scale + (b.lane ? one : 0);
        return (
          <View key={row[0].date} style={{ borderTopWidth: 1, borderColor: theme.line }}>
            <View style={styles.cells}>
              {row.map((c, i) => (
                <DayCell key={c.date} cell={c} today={c.date === today} name={dayName(c.date, !today)} gone={c.date < start} now={now} banded={bands.filter((b) => b.from <= i && b.to >= i).map((b) => b.e)} height={CELL * scale + one + two} focus={from === c.date} onDay={onDay} />
              ))}
            </View>
            <View {...unread} style={styles.bands}>
              {bands.map((b) => {
                const below = names.get(b);
                const [left, right] = [(b.from * 100) / 7, ((6 - b.to) * 100) / 7];
                const name = (
                  <T variant="footnote" style={below && left > right ? { textAlign: "right" } : null} onLayout={measure(`${b.e.k} under`, "height")}>
                    {b.e.title}
                  </T>
                );
                const before = lane(b.lane).slice(0, lane(b.lane).indexOf(b)).reduce((n, x) => n + under(x), 0);
                return (
                  <Fragment key={b.e.k}>
                    <View testID="band" style={[styles.band, { backgroundColor: theme.soft2, top: top(b), height: (BAND - 3) * scale, left: `${left}%`, right: `${right}%` }]}>{below === false ? name : null}</View>
                    {/* From its band's own side, over the rest of the row. */}
                    {below ? <View style={[styles.band, { top: top(b) + BAND * scale - 2 + before, left: left > right ? 0 : `${left}%`, right: left > right ? `${right}%` : 0 }]}>{name}</View> : null}
                  </Fragment>
                );
              })}
            </View>
          </View>
        );
      })}
      <T variant="footnote" color={theme.muted} style={styles.key}>
        {`Each dot is an event.${work ? " Work times aren't counted." : ""}${missed ? " Not every calendar was read lately, so events may be missing." : ""}`}
      </T>
    </View>
  );
}

function DayCell({ cell: { date, day }, today, name, gone, now, banded, height, focus, onDay }: { cell: Cell; today: boolean; name: string; gone: boolean; now: Date | null; banded: Entry[]; height: number; focus: boolean; onDay: (day: string) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const ref = useFocus(focus);
  const n = Number(date.slice(8));
  const number = (
    // "Feb 1" is wider than a day in large text, so it runs a little past its own on both sides.
    <View {...unread} style={[styles.date, { width: (n === 1 ? 48 : 28) * scale, height: 28 * scale }, today ? { backgroundColor: theme.ink } : null]}>
      <T variant={today ? "subheadStrong" : "subhead"} color={today ? theme.app : day ? theme.ink : theme.faint} style={styles.digits}>
        {n === 1 ? `${monthShort(date)} 1` : String(n)}
      </T>
    </View>
  );
  if (!day) {
    const bare = `${name}. ${gone ? "Gone by" : "Not in this copy"}`;
    return (
      <View {...(web ? null : { accessible: true, accessibilityLabel: bare })} style={[styles.cellBox, styles.cell, { height }]}>
        {web ? <T style={styles.spoken} testID="bare">{bare}</T> : null}
        {number}
      </View>
    );
  }
  const list = eventsOf(day).filter((e) => !banded.includes(e));
  const all = eventsOf(day).length;
  const said = [today && "Today", name, all ? cap(things(all)) : emptyDay(day, now), ...day.list.filter((e) => dayCount(e, day)).map((e) => `${e.title}, ${dayCount(e, day)}`), workLine(day) ?? day.blocked];
  return (
    <Press pressRef={ref} onPress={() => onDay(date)} label={said.filter(Boolean).join(". ")} testID={`cell-${date}`} containerStyle={styles.cellBox} style={[styles.cell, { height }]}>
      {number}
      <View {...unread} style={styles.dots}>
        {list.slice(0, list.length > DOTS ? DOTS - 1 : DOTS).map((e) => (
          <View key={e.k} testID="dot" style={[styles.dot, { backgroundColor: theme.ink }]} />
        ))}
        {list.length > DOTS ? <T variant="caption">{`+${list.length - DOTS + 1}`}</T> : null}
      </View>
    </Press>
  );
}

export function AllWeek({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Press pressRef={useFocus(true)} onPress={onPress} label={label} testID="all-week" style={styles.done}>
      <Icon name="back" size={18} color={theme.muted} />
      <T variant="subheadStrong">{label}</T>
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
  weekRow: { flexDirection: "row", gap: SPACE.md, paddingVertical: SPACE.md, borderBottomWidth: 1 },
  lines: { flex: 1, gap: 5 },
  columns: { flexDirection: "row", gap: SPACE.sm, marginTop: SPACE.sm },
  column: { flex: 1, flexBasis: 0, minWidth: 0 },
  columnIn: { flex: 1, borderTopWidth: 1, paddingTop: SPACE.sm, gap: SPACE.sm },
  five: { maxWidth: 760 },
  cells: { flexDirection: "row" },
  cellName: { flex: 1, textAlign: "center", paddingVertical: 6 },
  cellBox: { flex: 1, minWidth: 0 },
  cell: { alignItems: "center", justifyContent: "flex-start", paddingTop: 6, gap: 4, borderRadius: 0, paddingHorizontal: 0 },
  date: { alignItems: "center", justifyContent: "center", borderRadius: RADII.pill },
  dots: { flexDirection: "row", alignItems: "center", gap: 3, height: 14 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  bands: { ...StyleSheet.absoluteFill, pointerEvents: "none" },
  band: { position: "absolute", borderRadius: 6, paddingHorizontal: BAND_PAD, justifyContent: "center" },
  ruler: { height: 0, overflow: "hidden", opacity: 0 },
  rulerIn: { width: 4000, alignItems: "flex-start" },
  key: { marginTop: SPACE.md },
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
