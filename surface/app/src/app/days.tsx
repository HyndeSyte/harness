import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useReducer, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useAnswering } from "../answering";
import { CLOCK_WRONG, TOO_OLD, WHY, awayLine, calendarNotice, dayHeading, dayName, dayOf, entries, eventAt, failed, late, missing, nextOf, noCard, nothing, plusDays, todayAt, type Day } from "../calendar";
import { useCalendar } from "../calendar-live";
import { SetupCard, settable } from "../components/Answer";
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
  const answering = useAnswering();
  const { days, reason, offline, busy } = calendar;
  const { now } = board;
  // Its address can name one event (/days#event=<its k>): its sheet opens once there are days, once; the same address opens
  // it again. On the web the page's own # is read, and taken off once it is handled. The one handled is remembered while it
  // is still there, so a closed sheet never comes back by itself.
  const router = useRouter();
  const param = useLocalSearchParams<{ "#"?: string }>()["#"];
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    window.addEventListener("hashchange", look);
    return () => window.removeEventListener("hashchange", look);
  }, []);
  const wanted = eventAt(Platform.OS === "web" ? window.location.hash : param);
  const handled = useRef<string | null>(null);
  const here = !!days;
  useEffect(() => {
    if (!wanted) handled.current = null;
    if (!wanted || !here || handled.current === wanted) return;
    handled.current = wanted;
    openEvent({ k: wanted });
    if (Platform.OS === "web") window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    router.setParams({ "#": undefined });
    look();
  }, [wanted, here, openEvent, router]);
  const refresh = async () => void (await Promise.all([board.refresh(), calendar.refresh()]));
  const state = { ...board, refresh, refreshing: board.refreshing || busy };

  if (!days) {
    const { state: why } = calendar;
    const unadded = why === "add" || why === "removed";
    const card = unadded && settable(answering);
    const line = WHY[why] ?? (unadded && !card ? noCard(answering.phase) : null);
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: failed(calendar), action: "retry" as const } : undefined;
    return (
      <Screen state={state} barTitle="Calendar" note={note} heading={() => (why === "opening" ? "Calendar" : why === "waiting" || why === "joining" ? "Your calendar isn't here yet" : why === "old" ? TOO_OLD : why === "clock" ? CLOCK_WRONG : why === "none" || why === "stopped" || why === "nohome" || why === "noboard" ? "Your calendar isn't here right now" : "Your calendar isn't on this device")} testID="days">
        {() => (
          <View style={styles.why}>
            {line ? <Empty testID="why">{line}</Empty> : null}
            {card ? <SetupCard rows={[]} force id="calendar" noneLine="Your calendar shows on devices you've added. Add this one to see it." go="Add this device" to="see your calendar here" /> : null}
          </View>
        )}
      </Screen>
    );
  }

  // Past an hour old nothing in it is said as true now: the title is its age, and nothing is next or over.
  const live = late(days, now) ? null : now;
  const all = entries(days);
  const day = todayAt(days, now);
  const today = dayOf(days, all, day, live);
  const tomorrow = dayOf(days, all, plusDays(day, 1), live);
  const age = asOf(days.made, now);
  const next = today && live ? nextOf(today, live) : null;
  // Away from home his today may be home's yesterday or tomorrow, so a day goes by its date and says it is home's.
  const away = awayLine(days, now);
  const name = (d: string) => dayName(d, !!away);
  const on = (d: Day, word: string) => (away ? `on ${name(d.day)}` : word.toLowerCase());
  const section = (d: Day | null, word: string) =>
    d && (d.list.length || !live || d !== today) ? (
      <>
        <Section title={away ? name(d.day) : word} testID={`sec-${word.toLowerCase()}`} />
        {d.list.length ? <DayList day={d} now={live} next={d === today ? next : null} onOpen={openEvent} /> : <Empty>{live ? `${nothing(d, on(d, word))}.` : "This copy has nothing on this day."}</Empty>}
      </>
    ) : null;
  return (
    <Screen
      state={state}
      barTitle="Calendar"
      note={calendarNotice(days, reason, offline, now)}
      heading={() => (today && live ? dayHeading(today, on(today, "Today"), live) : `Your calendar, ${age}`)}
      sub={() => (live ? `${name(day)} · ${age}` : name(day))}
      testID="days"
    >
      {() => (
        <>
          {[...missing(days, live), away].map((l) =>
            l ? (
              <Empty key={l} testID="missing">
                {l}
              </Empty>
            ) : null,
          )}
          {section(today, "Today")}
          {section(tomorrow, "Tomorrow")}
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
