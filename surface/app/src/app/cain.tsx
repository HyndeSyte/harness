import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View, type HostInstance } from "react-native";
import { Alerts } from "../components/Alerts";
import { AsksPage } from "../components/Asks";
import { Head, LineRow, OpenRow } from "../components/Page";
import { Say } from "../components/Say";
import { HELD, isHeld, told, useLock } from "../lock";
import { useLook } from "../look";
import { CARDS_ON_HOME, THEME_LABEL, agoOf, fixesTotal, idleFor, motionAsOf, movedLine, overdueKnown, overdueLine, overdueOldest, roadmapLine, themeCount, waitKnown, workingOn } from "../model";
import { AWAY, homeRow } from "../owed";
import { useOwed } from "../owed-live";
import { useSheet } from "../sheet";
import type { Board, Item } from "../snapshot";

// Cain's corner: his questions, what Cain is working on, what waits and for what, then one row each to the rest. Short on
// purpose: a name and a few words a row, never cut short. Where a thing stands is on its own sheet.
export default function Cain() {
  return <AsksPage first={CARDS_ON_HOME} beside={(b, now) => <Work board={b} now={now} />} testID="home" />;
}

const WORKING = 5;
const WAITING = 3;

function Work({ board, now }: { board: Board; now: Date }) {
  const look = useLook();
  const router = useRouter();
  const [themes, setThemes] = useState(false);
  const mail = useOwed();
  const { working, waiting, unknown } = workingOn(board);
  const at = motionAsOf(board, now); // an old board: the headings say when it was true, and no row gives a time that would read as now
  const late = overdueLine(board, now);
  const oldest = overdueOldest(board, now);
  const fixes = fixesTotal(board);
  // The mail he owes: only on a device that holds the list or once did.
  const owes = mail.body ? homeRow(mail.body, now, mail.seen) : mail.lost ? AWAY : null;
  const quiet = (words: string, testID: string) => (
    <Say as="quiet" color={look.mute} style={{ paddingVertical: 10 }} testID={testID}>
      {words}
    </Say>
  );
  return (
    <>
      <Head testID="sec-working" small={at}>
        Working on
      </Head>
      <Lines items={working} most={WORKING} what="being worked on" row={(i) => ({ words: null, time: at ? null : agoOf(board, i) })} board={board} now={now} />
      {working.length ? null : quiet(unknown.length ? "Can't tell what is being worked on." : "Nothing is being worked on.", "empty-working")}
      {waiting.length ? (
        <>
          <Head testID="sec-waiting" small={at}>
            Waiting
          </Head>
          <Lines items={waiting} most={WAITING} what="waiting" row={(i, waits) => ({ words: waitKnown(board, i) ? waits : null, time: at ? null : idleFor(board, i) })} board={board} now={now} />
        </>
      ) : null}
      {unknown.length ? <OpenRow name={`${unknown.length} can't be checked`} under="No step the board can date." last onPress={() => router.push("/in-motion")} testID="more-unknown" /> : null}
      <View style={{ height: 26 }} />
      <OpenRow name="Roadmap" under={roadmapLine(board, now)} label={`Roadmap. ${roadmapLine(board, now)}`} onPress={() => router.push("/roadmap")} testID="roadmap-row" />
      {!overdueKnown(board) ? null : oldest ? <OpenRow name={late} under={oldest} label={`${late}. ${oldest}`} onPress={() => router.push("/overdue")} testID="overdue-row" /> : quiet(late, "overdue-none")}
      {fixes ? <OpenRow name="Cain's own fixes" line={`${fixes} open${at ? ` ${at}` : ""}`} expanded={themes} onPress={() => setThemes(!themes)} testID="fixes-row" /> : null}
      {fixes && themes ? <Fixes board={board} /> : null}
      {!owes ? null : owes.link ? <OpenRow name={owes.title} under={owes.line} label={[owes.title, owes.line].filter(Boolean).join(". ")} onPress={() => router.push("/owed")} testID="mail-row" /> : quiet(owes.title, "mail-row")}
      <Alerts />
    </>
  );
}

// His own fixes by what they are about, under their row. None opens: they are his to do.
function Fixes({ board }: { board: Board }) {
  const look = useLook();
  return (
    <View style={{ paddingLeft: 14 }} testID="fixes">
      {board.themes
        .filter((t) => t.count > 0)
        .map((t) => {
          const l = THEME_LABEL[t.theme];
          return (
            <View key={t.theme} accessible accessibilityLabel={`${l.title}: ${themeCount(t)}. ${l.about}`} style={{ paddingVertical: 10, borderBottomWidth: 1, borderColor: look.line }} testID={`theme-${t.theme}`}>
              <Say as="strong">{l.title}</Say>
              <Say as="quiet" color={look.mute}>{`${themeCount(t)}. ${l.about}`}</Say>
            </View>
          );
        })}
      {board.themes.some((t) => t.paused > 0) ? (
        <Say as="quiet" color={look.mute} style={{ paddingVertical: 10 }} testID="fixes-foot">
          Paused means a check found a problem, and Cain is making the fix smaller before trying again.
        </Say>
      ) : null}
    </View>
  );
}

// A few rows of one kind, and all of them where they are when he asks. While the lock is shut one it holds is only counted
// until then, comes last, and its row is what the lock tells of it and no more, its time neither.
function Lines({ items, most, what, row, board, now }: { items: Item[]; most: number; what: string; row: (i: Item, waits: string | null) => { words: string | null; time: string | null }; board: Board; now: Date }) {
  const { openItem } = useSheet();
  const open = useLock() === "open";
  const [all, setAll] = useState(false);
  // The rows that open stand before the button that opened them, so the keyboard goes to the first.
  const first = useRef<HostInstance>(null);
  useEffect(() => void (all && first.current?.focus()), [all]);
  const named = items.filter((i) => open || !isHeld(i));
  const shown = all ? [...named, ...items.filter((i) => !named.includes(i))] : named.slice(0, most);
  const few = Math.min(named.length, most);
  const left = items.length - few;
  return (
    <>
      {shown.map((i, n) => {
        const { title, waits, held } = told(i, open);
        const { words, time } = held ? { words: HELD, time: null } : row(i, waits);
        const label = held ? [title, HELD] : [title, words && `Waiting on: ${words}`, movedLine(board, i, now)];
        return <LineRow key={i.id} name={title} words={words} time={time} label={label.filter(Boolean).join(". ")} pressRef={n === few ? first : undefined} onPress={() => openItem(i, board)} testID={`row-${i.id}`} />;
      })}
      {left ? <OpenRow name={all ? "Show fewer" : `${left} ${named.length ? "more " : ""}${what}`} label={all ? `Show fewer ${what}` : undefined} expanded={all} last onPress={() => setAll(!all)} testID={`more-${what.split(" ")[0]}`} /> : null}
    </>
  );
}
