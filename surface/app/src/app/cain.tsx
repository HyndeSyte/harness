import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View, type HostInstance } from "react-native";
import { cap, todayAt } from "../calendar";
import { Alerts } from "../components/Alerts";
import { AsksPage } from "../components/Asks";
import { Head, LineRow, OpenRow } from "../components/Page";
import { Say } from "../components/Say";
import { useGoThing } from "../go";
import { byTime, dangerLine, firstFew, isOpen, lanes, thingLine, type One } from "../life";
import { useThings } from "../life-now";
import { HELD, isHeld, told, useLock } from "../lock";
import { useLook } from "../look";
import { CARDS_ON_HOME, agoOf, idleFor, motionAsOf, movedLine, overdueKnown, overdueLine, overdueOldest, roadmapLine, waitKnown, workingOn } from "../model";
import { AWAY, homeRow } from "../owed";
import { useOwed } from "../owed-live";
import { useSheet } from "../sheet";
import { saysSame } from "../../../shared/life";
import type { Board, Item } from "../snapshot";
import { word } from "../time";

// Cain's corner: his questions, what Cain is working on, what waits and for what, then one row each to the rest. Short on
// purpose: a name and a few words a row, never cut short. Where a thing stands is on its own sheet.
export default function Cain() {
  return <AsksPage first={CARDS_ON_HOME} beside={(b, now) => <Work board={b} now={now} />} testID="home" />;
}

const WORKING = 5;
const WAITING = 3;

function Work({ board, now }: { board: Board | null; now: Date }) {
  const look = useLook();
  const router = useRouter();
  const { live, things } = useThings();
  const mail = useOwed();
  const late = board && overdueKnown(board) ? overdueLine(board, now) : null;
  const oldest = board && overdueOldest(board, now);
  // The mail he owes: only on a device that holds the list or once did.
  const owes = mail.body ? homeRow(mail.body, now, mail.seen) : mail.lost ? AWAY : null;
  const quiet = (words: string, testID: string) => (
    <Say as="quiet" color={look.mute} style={{ paddingVertical: 10 }} testID={testID}>
      {words}
    </Say>
  );
  return (
    <>
      {things ? <FromList things={things} today={live.body ? todayAt(live.body, now) : ""} board={board} now={now} /> : board ? <FromBoard board={board} now={now} /> : null}
      <View style={{ height: 26 }} />
      {board ? <OpenRow name="Roadmap" under={roadmapLine(board, now)} label={`Roadmap. ${roadmapLine(board, now)}`} onPress={() => router.push("/roadmap")} testID="roadmap-row" /> : null}
      {!late ? null : oldest ? <OpenRow name={late} under={oldest} label={`${late}. ${oldest}`} onPress={() => router.push("/overdue")} testID="overdue-row" /> : quiet(late, "overdue-none")}
      {!owes ? null : owes.link ? <OpenRow name={owes.title} under={owes.line} label={[owes.title, owes.line].filter(Boolean).join(". ")} onPress={() => router.push("/owed")} testID="mail-row" /> : quiet(owes.title, "mail-row")}
      <Alerts />
    </>
  );
}

// The same from Cain's board, where his own list isn't on this device.
function FromBoard({ board, now }: { board: Board; now: Date }) {
  const look = useLook();
  const { working, waiting, unknown } = workingOn(board);
  const at = motionAsOf(board, now); // an old board: the headings say when it was true, and no row gives a time that would read as now
  return (
    <>
      <Head testID="sec-working" small={at}>
        Working on
      </Head>
      <Lines items={working} most={WORKING} what="being worked on" row={(i) => ({ words: null, time: at ? null : agoOf(board, i) })} board={board} now={now} />
      {working.length ? null : (
        <Say as="quiet" color={look.mute} style={{ paddingVertical: 10 }} testID="empty-working">
          {unknown.length ? "Can't tell what is being worked on." : "Nothing is being worked on."}
        </Say>
      )}
      {waiting.length ? (
        <>
          <Head testID="sec-waiting" small={at}>
            Waiting
          </Head>
          <Lines items={waiting} most={WAITING} what="waiting" row={(i, waits) => ({ words: waitKnown(board, i) ? waits : null, time: at ? null : idleFor(board, i) })} board={board} now={now} />
        </>
      ) : null}
      <Unknown n={unknown.length} />
    </>
  );
}
const Unknown = ({ n }: { n: number }) => {
  const router = useRouter();
  return n ? <OpenRow name={`${n} can't be checked`} under="No step the board can date." last onPress={() => router.push("/in-motion")} testID="more-unknown" /> : null;
};

// What his own list says Cain has, and what waits on someone: each by its next step, and each opens as the thing it is. Never
// one of Health's, which only that page shows. What the board says Cain is on and no thing shown here stands for comes under them.
function FromList({ things, today, board, now }: { things: readonly One[]; today: string; board: Board | null; now: Date }) {
  const look = useLook();
  const router = useRouter();
  const goThing = useGoThing();
  const every = lanes(things, [], today);
  const rows = every.filter((l) => l.a !== "health");
  const on = board ? workingOn(board) : { working: [], waiting: [], unknown: [] };
  // By its name too, where the list names no row: one thing never stands here twice with two answers.
  // A row being worked on is told by Cain's own thing; one that isn't, by any thing still open.
  const here = new Set(every.flatMap((l) => [...l.cain, ...l.waits]));
  const loose = (items: Item[], by: (t: One) => boolean) => items.filter((i) => !things.some((t) => (t.row === i.id || saysSame(t.t, i.title)) && (t.a === "health" || by(t))));
  const working = loose(on.working, (t) => here.has(t));
  const unknown = loose(on.unknown, isOpen).length;
  const at = board && motionAsOf(board, now);
  const some = (name: string, all: One[], items: Item[], most: number, id: string, none: string | null) => {
    const few = firstFew(byTime(all, today).flatMap((g) => g.things), most, dangerLine), more = all.length - few.length;
    return all.length || items.length || none ? (
      <View testID={`list-${id}`}>
        <Head>{name}</Head>
        {all.length || items.length ? null : (
          <Say as="quiet" color={look.mute} style={{ paddingVertical: 10 }}>
            {none}
          </Say>
        )}
        {few.map((t) => (
          <OpenRow key={t.k} name={t.t} under={thingLine(t, today)} onPress={() => goThing(t)} testID={`list-${t.k}`} />
        ))}
        {more ? <OpenRow name={`${cap(word(more))} more`} last onPress={() => router.push("/load")} testID={`list-${id}-more`} /> : null}
        {board ? (
          <Lines items={items} most={Math.max(0, most - few.length)} what={none ? "being worked on" : "waiting"} row={(i, waits) => ({ words: !none && waitKnown(board, i) ? waits : null, time: at ?? (none ? agoOf(board, i) : idleFor(board, i)) })} board={board} now={now} />
        ) : null}
      </View>
    ) : null;
  };
  // Said whether Health has any or not, and it never says which.
  return (
    <>
      {some("Cain is moving", rows.flatMap((l) => l.cain), working, WORKING, "cain", unknown ? "Can't tell just now." : "Nothing outside Health just now.")}
      {some("Waiting on someone", rows.flatMap((l) => l.waits), loose(on.waiting, isOpen), WAITING, "waits", null)}
      <Unknown n={unknown} />
    </>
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
