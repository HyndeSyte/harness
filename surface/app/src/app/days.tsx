import { StyleSheet, View } from "react-native";
import { away, calendarNotice, dayHeading, dayOf, entries, longDay, missing, nextOf, nothingOn, plusDays, stale, todayAt } from "../calendar";
import { useCalendar, type Calendar } from "../calendar-live";
import { SetupCard } from "../components/Answer";
import { DayList } from "../components/Days";
import { Empty, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { SPACE } from "../theme";
import { asOf } from "../time";

// Why there is no calendar on this device, in one line each. Its own title says the rest.
const WHY: Record<Calendar["state"], string | null> = {
  off: "This browser can't keep the key that opens it.",
  open: null,
  add: null,
  removed: "This device was removed, so its copy of your calendar is gone.",
  nokey: "This device couldn't make or keep the key that opens it.",
  opening: "Opening your calendar…",
  none: "It shows here once it can be fetched.",
  waiting: "This device is added. Your calendar shows here by itself with the next update from home.",
};

// His calendar: today and tomorrow. It only shows: nothing here changes an event.
export default function Days() {
  const board = useBoard();
  const calendar = useCalendar();
  const { days, reason, offline, busy } = calendar;
  const { now } = board;
  const refresh = async () => void (await Promise.all([board.refresh(), calendar.refresh()]));
  const state = { ...board, refresh, refreshing: board.refreshing || busy };

  if (!days) {
    const { state: why } = calendar;
    const off = offline || reason === "offline";
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: off ? "No signal." : "Your calendar hasn't come yet.", action: "retry" as const } : null;
    return (
      <Screen state={state} barTitle="Calendar" note={note} heading={() => (why === "opening" ? "Calendar" : why === "waiting" ? "Your calendar is on its way" : "Your calendar isn't on this device")} testID="days">
        {() => (
          <View style={styles.why}>
            {WHY[why] ? <Empty testID="why">{WHY[why]}</Empty> : null}
            {why === "add" || why === "removed" ? <SetupCard rows={[]} force id="calendar" noneLine="Your calendar shows on devices you've added. Add this one to see it." go="Add this device" /> : null}
          </View>
        )}
      </Screen>
    );
  }

  const all = entries(days);
  const day = todayAt(days, now);
  const today = dayOf(days, all, day);
  const tomorrow = dayOf(days, all, plusDays(day, 1));
  const old = stale(days, now);
  const empty = nothingOn(days);
  const age = asOf(days.made, now);
  const next = today && !old ? nextOf(today, now) : null;
  return (
    <Screen
      state={state}
      barTitle="Calendar"
      note={calendarNotice(days, reason, offline, now)}
      heading={() => (old ? "An old copy" : today ? dayHeading(days, today, now) : "Today isn't in this copy")}
      sub={() => `${longDay(day)} · ${age}`}
      testID="days"
    >
      {() => (
        <>
          {[...missing(days), ...(away(days, now) ? ["Times are on this device's clock, not home's."] : [])].map((l) => (
            <Empty key={l} testID="missing">
              {l}
            </Empty>
          ))}
          {today ? <DayList day={today} now={now} next={next} /> : null}
          {tomorrow ? (
            <>
              <Section title="Tomorrow" testID="sec-tomorrow" />
              {tomorrow.list.length || tomorrow.partial ? null : <Empty>{`${empty}.`}</Empty>}
              <DayList day={tomorrow} now={now} next={null} />
            </>
          ) : null}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  why: { marginTop: SPACE.lg, gap: SPACE.lg },
});
