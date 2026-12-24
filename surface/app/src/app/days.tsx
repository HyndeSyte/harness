import { StyleSheet, View } from "react-native";
import { WHY, awayLine, calendarNotice, dayHeading, dayOf, entries, failed, late, longDay, missing, nextOf, nothing, plusDays, todayAt } from "../calendar";
import { useCalendar } from "../calendar-live";
import { SetupCard } from "../components/Answer";
import { DayList } from "../components/Days";
import { Empty, Section } from "../components/Parts";
import { Press } from "../components/Press";
import { Screen } from "../components/Screen";
import { T } from "../components/Text";
import { useBoard } from "../data";
import { useSheet } from "../sheet";
import { SPACE } from "../theme";
import { asOf } from "../time";

// His calendar: today and tomorrow. It only shows: nothing here changes an event. It needs the board, whose signed list
// says this is one of his devices: with none, the screen says what is wrong with the board.
export default function Days() {
  const board = useBoard();
  const calendar = useCalendar();
  const { openEvent } = useSheet();
  const { days, reason, offline, busy } = calendar;
  const { now } = board;
  const refresh = async () => void (await Promise.all([board.refresh(), calendar.refresh()]));
  const state = { ...board, refresh, refreshing: board.refreshing || busy };

  if (!days) {
    const { state: why } = calendar;
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: failed(calendar), action: "retry" as const } : null;
    return (
      <Screen state={state} barTitle="Calendar" note={note} heading={() => (why === "opening" ? "Calendar" : why === "waiting" ? "Your calendar is on its way" : why === "none" || why === "stopped" ? "Your calendar isn't here right now" : "Your calendar isn't on this device")} testID="days">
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
  return (
    <Screen
      state={state}
      barTitle="Calendar"
      note={calendarNotice(days, reason, offline, now)}
      heading={() => (today && live ? dayHeading(days, today, tomorrow, live) : `Your calendar, ${age}`)}
      sub={() => (live ? `${longDay(day)} · ${age}` : longDay(day))}
      testID="days"
    >
      {() => (
        <>
          {lines.map((l) => (
            <Empty key={l} testID="missing">
              {l}
            </Empty>
          ))}
          {today?.list.length ? (
            <>
              <Section title="Today" testID="sec-today" />
              <DayList day={today} now={live} next={next} onOpen={openEvent} />
            </>
          ) : null}
          {tomorrow ? (
            <>
              <Section title="Tomorrow" testID="sec-tomorrow" />
              {tomorrow.list.length ? <DayList day={tomorrow} now={live} next={null} onOpen={openEvent} /> : <Empty>{live ? `${nothing(days, "tomorrow")}.` : "Nothing on it when this came."}</Empty>}
            </>
          ) : null}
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
  update: { alignSelf: "flex-start", justifyContent: "center", marginTop: SPACE.lg, paddingRight: SPACE.lg },
});
