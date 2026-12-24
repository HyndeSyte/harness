import { useState } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { WHY, awayLine, calendarNotice, cap, dayHeading, daySpan, dayOf, entries, failed, late, longDay, missing, nextOf, nothing, over, plusDays, things, todayAt, weekHeading, weekOf, whole } from "../calendar";
import { useCalendar } from "../calendar-live";
import { SetupCard } from "../components/Answer";
import { AllWeek, DayList, Switch, Week, type View_ } from "../components/Days";
import { Empty, Section } from "../components/Parts";
import { Press } from "../components/Press";
import { Screen } from "../components/Screen";
import { T } from "../components/Text";
import { useBoard } from "../data";
import { useSheet } from "../sheet";
import { SPACE, WIDE_AT } from "../theme";
import { asOf } from "../time";

// His calendar: today and tomorrow, or the seven days from today. It only shows: nothing here changes an event. It needs the board, whose signed list
// says this is one of his devices: with none, the screen says what is wrong with the board.
export default function Days() {
  const board = useBoard();
  const calendar = useCalendar();
  const { openEvent } = useSheet();
  const [view, setView] = useState<View_>("today");
  const [picked, setPicked] = useState<string | null>(null); // a day opened from the week
  const [from, setFrom] = useState<string | null>(null); // the one he came back from
  const twoUp = useWindowDimensions().width >= WIDE_AT;
  const { days, reason, offline, busy } = calendar;
  const { now } = board;
  const refresh = async () => void (await Promise.all([board.refresh(), calendar.refresh()]));
  const state = { ...board, refresh, refreshing: board.refreshing || busy };

  if (!days) {
    const { state: why } = calendar;
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: failed(calendar), action: "retry" as const } : null;
    return (
      <Screen state={state} wide barTitle="Calendar" note={note} heading={() => (why === "opening" ? "Calendar" : why === "waiting" ? "Your calendar is on its way" : why === "none" || why === "stopped" ? "Your calendar isn't here right now" : "Your calendar isn't on this device")} testID="days">
        {() => (
          <View style={styles.why}>
            {WHY[why] ? <Empty testID="why">{WHY[why]}</Empty> : null}
            {why === "add" || why === "removed" ? <SetupCard rows={[]} force id="calendar" noneLine="Your calendar shows on devices you've added. Add this one to see it." go="Add this device" to="see your calendar here" /> : null}
          </View>
        )}
      </Screen>
    );
  }

  const all = entries(days);
  const day = todayAt(days, now);
  const today = dayOf(days, all, day);
  const tomorrow = dayOf(days, all, plusDays(day, 1));
  // Past an hour old nothing in it is said as true now: the title is its age, and nothing is next or over.
  const live = late(days, now) ? null : now;
  const age = asOf(days.made, now);
  const next = today && live ? nextOf(today, live) : null;
  const lines = [...missing(days), awayLine(days, now)].filter((l): l is string => !!l);
  const week = weekOf(days, all, now);
  const one = view === "week" && picked ? dayOf(days, all, picked) : null;
  const left = today && live ? today.list.filter((e) => !whole(e, today) && !over(e, live)).length : 0;
  const aged = `Your calendar, ${age}`;
  const [title, when] =
    one ? [longDay(one.day), one.list.length ? cap(things(one.list.length)) : nothing(days, "").trim()]
    : view === "week" && week.length ? [live ? weekHeading(days, week) : aged, daySpan(week[0].day, week[week.length - 1].day)]
    : [today && live ? dayHeading(days, today, tomorrow, live) : aged, longDay(day)];
  const go = (v: View_) => {
    setView(v);
    setPicked(null);
    setFrom(null);
  };
  return (
    <Screen
      // A day opened from the week, and the week again, each start at their own top.
      key={one ? "one" : "all"}
      state={state}
      wide
      barTitle="Calendar"
      note={calendarNotice(days, reason, offline, now)}
      heading={() => title}
      sub={() => (live ? `${when} · ${age}` : when)}
      testID="days"
    >
      {() => (
        <>
          <Switch view={view} onView={go} />
          {lines.map((l) => (
            <Empty key={l} testID="missing">
              {l}
            </Empty>
          ))}
          {one ? (
            <>
              <AllWeek
                onPress={() => {
                  setFrom(one.day);
                  setPicked(null);
                }}
              />
              <DayList day={one} now={live} next={one.day === day ? next : null} onOpen={openEvent} />
            </>
          ) : view === "week" ? (
            <Week week={week} today={day} empty={nothing(days, "").trim()} columns={twoUp} from={from} onDay={setPicked} />
          ) : (
            <View style={twoUp ? styles.split : null}>
              {today?.list.length ? (
                <View style={twoUp ? styles.half : null}>
                  <Section title="Today" right={left ? `${left} to come` : undefined} testID="sec-today" />
                  <DayList day={today} now={live} next={next} onOpen={openEvent} />
                </View>
              ) : null}
              {tomorrow ? (
                <View style={twoUp ? styles.half : null}>
                  <Section title="Tomorrow" testID="sec-tomorrow" />
                  {tomorrow.list.length ? <DayList day={tomorrow} now={live} next={null} onOpen={openEvent} /> : <Empty>{live ? `${nothing(days, "tomorrow")}.` : "Nothing on it when this came."}</Empty>}
                </View>
              ) : null}
            </View>
          )}
          {/* Pulling down does the same; a screen reader or a keyboard can't pull. */}
          <Press onPress={refresh} disabled={state.refreshing} label="Update now" testID="update" style={styles.update}>
            <T variant="subheadStrong">Update now</T>
          </Press>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  why: { marginTop: SPACE.lg, gap: SPACE.lg },
  split: { flexDirection: "row", gap: 40 },
  half: { flex: 1, minWidth: 0 },
  update: { alignSelf: "flex-start", justifyContent: "center", marginTop: SPACE.lg, paddingRight: SPACE.lg },
});
