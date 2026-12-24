import { AGAIN, FAILED, awayLine, calendarNotice, dayHeading, dayOf, entries, late, longDay, missing, nextOf, nothing, plusDays, todayAt, type Day } from "../calendar";
import { useCalendar, type Calendar } from "../calendar-live";
import { DayList } from "../components/Days";
import { Empty, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { asOf } from "../time";

// Why there is no calendar on this device, in one line each. Its own title says the rest.
const WHY: Record<Calendar["state"], string | null> = {
  off: "This browser can't open it. It shows on devices you've added.",
  open: null,
  add: "It shows on devices you've added.",
  removed: "This device was removed, so your calendar isn't kept on it.",
  nokey: "This device couldn't make the key that opens your calendar. It tries again each time the site opens.",
  nohome: "Home hasn't sent what this device needs to open your calendar. It's checked again by itself.",
  opening: "Opening your calendar…",
  none: "It shows here as soon as it comes.",
  waiting: "This device is added. Your calendar shows here by itself once home sends it, usually within 15 minutes.",
  stopped: "The site isn't giving this device your calendar right now. That's usual for a few minutes after adding it, and it's checked again by itself.",
};

// His calendar: today and tomorrow. It only shows: nothing here changes an event. It needs the board, whose signed list
// says this is one of his devices: with none, the screen says what is wrong with the board.
export default function Days() {
  const board = useBoard();
  const calendar = useCalendar();
  const { days, reason, offline, busy } = calendar;
  const { now } = board;
  const refresh = async () => void (await Promise.all([board.refresh(), calendar.refresh()]));
  const state = { ...board, refresh, refreshing: board.refreshing || busy };

  if (!days) {
    const { state: why } = calendar;
    const failed = offline ? FAILED.offline : reason && reason !== "signin" ? FAILED[reason] : "Your calendar hasn't come yet.";
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: `${failed} ${AGAIN}`, action: "retry" as const } : undefined;
    return (
      <Screen state={state} barTitle="Calendar" note={note} heading={() => (why === "opening" ? "Calendar" : why === "waiting" ? "Your calendar isn't here yet" : why === "none" || why === "stopped" || why === "nohome" ? "Your calendar isn't here right now" : "Your calendar isn't on this device")} testID="days">
        {() => (WHY[why] ? <Empty testID="why">{WHY[why]}</Empty> : null)}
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
  const name = (d: string) => (away ? `${longDay(d)}, home time` : longDay(d));
  const on = (d: Day, word: string) => (away ? `on ${name(d.day)}` : word.toLowerCase());
  const section = (d: Day | null, word: string) =>
    d && (d.list.length || !live || d !== today) ? (
      <>
        <Section title={away ? name(d.day) : word} testID={`sec-${word.toLowerCase()}`} />
        {d.list.length ? <DayList day={d} now={live} next={d === today ? next : null} /> : <Empty>{live ? `${nothing(d, on(d, word))}.` : "This copy has nothing on this day."}</Empty>}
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
        </>
      )}
    </Screen>
  );
}
