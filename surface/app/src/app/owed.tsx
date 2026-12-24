import { usePathname } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { AGAIN, CLOCK_WRONG, FAILED, calendarNotice, todayAt } from "../calendar";
import { Fold, Left, Matters } from "../components/Owed";
import { Empty, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { FOOT, doubtful, heading, mark, readLines, sorted, sub } from "../owed";
import { useOwed, type Owed } from "../owed-live";

// Why there is no list on this device, in one line each. Its own title says the rest.
const WHY: Record<Owed["state"], string | null> = {
  off: "This browser can't open it. It shows on devices you've added.",
  open: null,
  add: "It shows on devices you've added.",
  removed: "This device was removed, so the list was cleared from it.",
  nokey: "This device couldn't finish setting up for it. It tries again each time the site opens.",
  nohome: "Home hasn't sent what this device needs to open the list. It's checked again by itself.",
  noboard: "It shows here once the site has loaded.",
  opening: "Opening the list…",
  none: "It shows here as soon as it comes.",
  waiting: "Nothing has been sent for this device yet. It shows here by itself once it is.",
  joining: "This device was just added. The list shows here by itself once home sends it.",
  clock: "This device's date or time is wrong, so the list can't show here. Set both to automatic in its settings (on an iPhone: General, Date & Time, Set Automatically), and it shows here by itself.",
  old: "The copy on this device was over 3 days old, so it was removed. The list comes back with the next update.",
  stopped: "This device can't get the list right now. It's being checked whether it's still one of your devices.",
};
const MISSED = { ...FAILED, fault: "Something went wrong getting the list." };
const TITLE: Partial<Record<Owed["state"], string>> = { opening: "Mail", waiting: "No list of your mail yet", joining: "No list of your mail yet", old: "The list of your mail here is too old to show", clock: CLOCK_WRONG };
const HERE: Owed["state"][] = ["none", "stopped", "nohome", "noboard"]; // on this device, and not to be shown now

// The mail he owes someone: who waits, the last day, one line each. It only shows: nothing here sends a reply or
// changes a mail. On the site's own host the Worker answers /mail, so the page is at /owed.
export default function OwedMail() {
  const board = useBoard();
  const owed = useOwed();
  const { body: list, reason, offline, busy } = owed;
  const { now } = board;
  const refresh = async () => void (await Promise.all([board.refresh(), owed.refresh()]));
  const state = { ...board, refresh, refreshing: board.refreshing || busy };
  const [open, setOpen] = useState(false);
  // Whether the app itself is in front, followed as it changes: a page drawn behind another tab or app isn't seen.
  const [active, setActive] = useState(() => AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActive(s === "active"));
    setActive(AppState.currentState === "active");
    return () => sub.remove();
  }, []);
  // Home's row steps back once he has seen this list: this page is the one in front, and the list is not in doubt.
  const front = usePathname() === "/owed" && active;
  const { see, seen } = owed;
  const shown = list && front && !doubtful(list, now) ? mark(list, now, !open, seen) : null;
  useEffect(() => {
    if (shown !== null) see(shown);
  }, [shown, see]);

  if (!list) {
    const { state: why } = owed;
    const off = offline || reason === "offline";
    const note = reason === "signin" ? { text: "Your sign-in ran out.", action: "signin" as const } : why === "none" ? { text: `${off ? FAILED.offline : (reason && MISSED[reason]) || "The list hasn't come yet."} ${AGAIN}`, action: "retry" as const } : null;
    return (
      <Screen state={state} barTitle="Mail" note={note} heading={() => TITLE[why] ?? `The list of your mail isn't ${HERE.includes(why) ? "here right now" : "on this device"}`} testID="owed">
        {() => (WHY[why] ? <Empty testID="why">{WHY[why]}</Empty> : null)}
      </Screen>
    );
  }

  const today = todayAt(list, now);
  const { first, wait, unsure, left } = sorted(list);
  return (
    <Screen state={state} barTitle="Mail" note={calendarNotice(list, reason, offline, now, MISSED)} heading={() => heading(list, now)} sub={() => sub(list, now)} testID="owed">
      {() => (
        <>
          {readLines(list, now).map((l) => (
            <Empty key={l} testID="reading">
              {l}
            </Empty>
          ))}
          {/* An old or unfinished reading names nothing as first. */}
          <Matters list={first} today={today} first={!doubtful(list, now)} />
          {wait.length ? <Fold list={wait} today={today} open={open} onPress={() => setOpen(!open)} /> : null}
          {unsure.length ? (
            <>
              <Section title="Might need you" testID="sec-unsure" />
              <Matters list={unsure} today={today} />
            </>
          ) : null}
          {left.length ? (
            <>
              <Section title="Left by themselves" testID="sec-left" />
              <Left list={left} today={today} />
            </>
          ) : null}
          <Empty testID="foot">{FOOT}</Empty>
        </>
      )}
    </Screen>
  );
}
