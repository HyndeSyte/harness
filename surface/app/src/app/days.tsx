import { AGAIN, FAILED, awayLine, calendarNotice, dayHeading, dayOf, entries, late, longDay, missing, nextOf, nothing, plusDays, todayAt } from "../calendar";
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
  removed: "This device was removed, so your calendar was cleared from it.",
  nokey: "This device couldn't finish setting up for your calendar. It tries again each time the site opens.",
  opening: "Opening your calendar…",
  none: "It shows here as soon as it comes.",
  waiting: "This device is added. Your calendar shows here by itself, usually within 15 minutes.",
  stopped: "This device can't get your calendar right now. Checking whether it's still one of your devices.",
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
    const off = offline || reason === "offline";
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: `${off ? FAILED.offline : (reason && FAILED[reason]) || "Your calendar hasn't come yet."} ${AGAIN}`, action: "retry" as const } : null;
    return (
      <Screen state={state} barTitle="Calendar" note={note} heading={() => (why === "opening" ? "Calendar" : why === "waiting" ? "Your calendar is on its way" : why === "none" || why === "stopped" ? "Your calendar isn't here right now" : "Your calendar isn't on this device")} testID="days">
        {() => (WHY[why] ? <Empty testID="why">{WHY[why]}</Empty> : null)}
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
              <DayList day={today} now={live} next={next} />
            </>
          ) : null}
          {tomorrow ? (
            <>
              <Section title="Tomorrow" testID="sec-tomorrow" />
              {tomorrow.list.length ? <DayList day={tomorrow} now={live} next={null} /> : <Empty>{live ? `${nothing(days, "tomorrow")}.` : "Nothing on it when this came."}</Empty>}
            </>
          ) : null}
        </>
      )}
    </Screen>
  );
}
