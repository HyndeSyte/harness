import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useAloud } from "../aloud";
import { useAnswering } from "../answering";
import { asksLine, inDiscord } from "../asks";
import { cap, directions, homeRow, longDay, over, stale, times, todayAt, whole } from "../calendar";
import { useCalendar } from "../calendar-live";
import { ActRow, TapsRow } from "../components/Acts";
import { AlertNotes, useSaw } from "../components/Alerts";
import { AnswerBlock, settable } from "../components/Answer";
import { LockedRows, useDoor } from "../components/Lock";
import { MoveRow, rowShown } from "../components/Moves";
import { NeedRow } from "../components/Need";
import { Button, Head, OpenRow, Page, useContent } from "../components/Page";
import { Say } from "../components/Say";
import { reloadPage } from "../components/Screen";
import { DayStrip } from "../components/Strip";
import { useBoard } from "../data";
import { useGoThing } from "../go";
import { FIRST, counted, goodFor, moreLine, needs, restful, dueLine, needLine, type Need, type Waiting } from "../life";
import { useThings } from "../life-now";
import { useLock } from "../lock";
import { useLook } from "../look";
import { askId, liveAsks, moreAsks, needsYou, shareLine } from "../model";
import { word } from "../time";
import { useOwed } from "../owed-live";
import { useSheet } from "../sheet";
import { needsHead, skyOf, spoken, troubleOf, uncheckedLine } from "../today";

const LOCKED = "locked"; // no question's id: those are all digits or an item's own
// Today: when to leave and for what, his day as a strip, and what needs him. Each part stands without the others: with no
// calendar it opens on what needs him, and with no list it still says when to leave. What it says can be read aloud, so what
// is locked stays so here, lock open or not.
export default function Today() {
  const look = useLook();
  const router = useRouter();
  const state = useBoard();
  const calendar = useCalendar();
  const answering = useAnswering();
  const owed = useOwed();
  const { live, things } = useThings();
  const { openEvent } = useSheet();
  const unlocked = useLock() === "open";
  const { start } = useDoor();
  const goThing = useGoThing();
  const { two } = useContent();
  const aloud = useAloud();
  const [all, setAll] = useState(false);
  const { board, now } = state;
  const days = calendar.days;
  const today = todayAt(days ?? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now);

  // What waits on him, from everywhere it can. His own list, when this device has it, is what the older list was.
  const rows = board ? liveAsks(board) : [];
  const plain = unlocked ? rows : [];
  const more = board ? moreAsks(board) : 0; // these are only in Discord
  const old = board && !things ? needsYou(board) : []; // these can't be read here, open or not
  const older = old.length;
  const todo = old.filter((i) => !board?.asks?.[i.id]).length; // no question of Cain's
  const locked = (unlocked ? 0 : rows.length + more) + older;
  const asks: Waiting[] = plain.map((r) => ({ id: askId(r), title: r.text }));
  // Those that can't be read here are one line, which leads to where they can.
  const afar = !unlocked && more > 0 && more === locked; // all of them are only in Discord, so opening the lock shows none. Open, those have their own row
  if (locked) asks.push({ id: LOCKED, title: asksLine(locked), line: afar ? inDiscord(more, locked) : null, bare: true, many: locked });
  // Mail he may have answered since is not said to need him.
  const mail = owed.body && !stale(owed.body, now) ? owed.body : null;
  const listed = needs({ things: things ?? [], asks, mail, today });
  const count = counted(listed) + (unlocked ? more : 0);
  // With a thing to do among those it says where they open, and how many only when the heading above has more.
  const where = `${locked < count ? `${cap(word(locked))} to open` : `Open ${locked > 1 ? "them" : "it"}`} on Needs you`;
  const list = todo ? listed.map((n) => (n.ref === LOCKED ? { ...n, title: where } : n)) : listed;
  // What could hold something for him and wasn't looked at, or is more than a day old. A part this site doesn't have is none, and
  // so is his mail while no list of it ever came and nothing went wrong: that isn't turned on.
  const missed = [
    (!board || (state.condition !== "ready" && state.condition !== "stale") || stale({ made: board.madeAt }, now)) && "Cain's questions",
    live && live.state !== "off" && (!live.body || stale(live.body, now)) && "your list",
    owed.state !== "off" && !owed.never && !mail && "your mail",
  ].filter((m): m is string => !!m);
  const unchecked = uncheckedLine(missed);
  const known = !!board || !!things;
  const shown = all ? list : list.slice(0, FIRST);
  const seen = new Set(shown.map((n) => n.ref));
  useSaw(plain.map(askId).filter((id) => seen.has(id)));

  const none = days ? null : homeRow(calendar, now, answering.phase, settable(answering));
  const why = none && [none.title === "Your calendar" ? null : `${none.title}.`, none.line].filter(Boolean).join(" ");
  const sky = skyOf(days, list, known, now, why, !unchecked, count);
  const note = troubleOf({ condition: state.condition, reason: state.reason, made: board?.madeAt ?? null }, days && { days, reason: calendar.reason, offline: calendar.offline }, now);
  const again = () => void Promise.all([state.refresh(), calendar.refresh()]).catch(() => undefined);
  const waiting = state.condition === "loading" && !board;

  const isShut = (n: Need) => n.from === "private" || n.ref === LOCKED || (n.from === "thing" && !!things?.find((x) => x.k === n.ref)?.cut);
  const open = (n: Need): (() => void) | undefined => {
    if (n.from === "mail") return () => router.push("/owed");
    if (n.from === "private") return () => router.push(`/part/${n.ref}`);
    if (n.ref === LOCKED)
      return () => {
        router.push("/needs-you");
        if (!afar) start();
      };
    const t = n.from === "thing" ? things?.find((x) => x.k === n.ref) : undefined;
    return t && (() => goThing(t));
  };
  const rest = list.slice(FIRST);
  const good = sky.empty && things ? goodFor(things, list, today) : [];
  const left = sky.day ? sky.day.list.filter((e) => !over(e, now) && !whole(e, sky.day!)) : [];

  const asking = (
    <View testID="needs">
      {sky.asks || waiting ? null : <Head testID="needs-head">{needsHead(count, known, !unchecked)}</Head>}
      {known && unchecked && !waiting ? (
        <Say as="quiet" color={look.mute} testID="unchecked">
          {unchecked}
        </Say>
      ) : null}
      {board ? <AnswerBlock rows={rows} results={board.answers} now={now} gapBelow locked={!!locked} /> : null}
      {shown.map((n, i) => (
        <NeedRow key={n.id} need={n} row={n.from === "ask" ? plain.find((r) => askId(r) === n.ref) : undefined} results={board?.answers} now={now} open={open(n)} thing={n.from === "thing" ? things?.find((t) => t.k === n.ref) : undefined} today={today} last={i === shown.length - 1 && !rest.length} />
      ))}
      {rest.length ? <OpenRow name={all ? "Show fewer" : moreLine(rest.map((n) => (unlocked || !isShut(n) ? n : { ...n, due: null })), today)!} last onPress={() => setAll(!all)} testID="more" /> : null}
      {/* What is only in Discord or on the older list can't be read here, open or not: a row of nothing else is none that opens. */}
      {unlocked ? null : <LockedRows n={shown.filter((n) => isShut(n) && (n.ref !== LOCKED || rows.length)).length} />}
      {unlocked && more && board?.dmLink ? <OpenRow name={shareLine(more, count)} last onPress={() => void Linking.openURL(board.dmLink!).catch(() => undefined)} testID="more-discord" /> : null}
      {waiting ? (
        <Say color={look.mute} style={styles.gap} testID="waiting">
          Getting what needs you…
        </Say>
      ) : null}
    </View>
  );
  const free = sky.empty ? (
    <View testID="free">
      {good.length ? (
        <>
          <Head>Good for today</Head>
          {good.map((t, i) => (
            <ActRow key={t.k} t={t} today={today} last={i === good.length - 1}>
              {(end, step) => <OpenRow name={t.t} under={step ? needLine(t, today, true) : dueLine(t, today)} last={end} onPress={() => goThing(t)} testID={`good-${t.k}`} />}
            </ActRow>
          ))}
        </>
      ) : null}
      {things && !unchecked && restful(list, today) ? (
        <Say color={look.mute} style={styles.gap} testID="rest">
          {good.length ? "Or nothing. Nothing is late if you rest." : "Nothing is late if you rest."}
        </Say>
      ) : null}
    </View>
  ) : null;
  // Beside what needs him where there is room; on the phone the strip opens the same day.
  const day =
    two && sky.day && left.length ? (
      <View testID="rest-of-day">
        <Head>The rest of today</Head>
        {left.map((e, i) => (
          <OpenRow key={e.k} name={e.title} line={times(e, sky.day!).filter(Boolean).join(" ")} last={i === left.length - 1} onPress={() => (e.work ? router.push("/days") : openEvent(e))} testID={`left-${e.k}`} />
        ))}
      </View>
    ) : null;
  const gaps = sky.gaps.length ? (
    <Say as="quiet" color={look.mute} style={styles.gap} testID="gaps">
      {sky.gaps.join(" ")}
    </Say>
  ) : null;
  // Never among what needs him, never counted and never read aloud. Where there is room it is on top of the second column, so it
  // stays put however long that list is. On the phone the only place that never moves is above the list, which it would push down.
  // Whose day his workouts are on is the list's own to say, as on their page, with a calendar here or none.
  const moveDay = live?.body ? todayAt(live.body, now) : today;
  const move = <MoveRow moves={live?.body?.moves} days={days} today={moveDay} now={now} onPress={() => router.push("/part/health")} />;
  const words = () => spoken(sky, list, FIRST, known, note?.text ?? null, known ? unchecked : null, count, unlocked ? more : 0);
  const side = day || free || rowShown(live?.body?.moves, moveDay);

  return (
    <Page
      testID="today"
      finding={waiting && !sky.day ? longDay(today) : sky.finding}
      sub={waiting && !sky.day ? why : sky.sub}
      act={
        <View style={styles.acts}>
          {sky.place ? <Button name="Directions" kind="sun" label={`Directions to ${sky.place}`} onPress={() => void Linking.openURL(directions(sky.place!)).catch(() => undefined)} testID="directions" /> : null}
          {aloud && !waiting ? <Button name={aloud.on ? "Stop" : "Read out"} kind="sky" label={aloud.on ? "Stop reading" : "Read this page out"} onPress={() => aloud.toggle(words())} testID="read-out" /> : null}
        </View>
      }
      picture={sky.day ? <DayStrip day={sky.day} now={now} onPress={() => router.push("/days")} /> : null}
    >
      {note ? (
        <View style={[styles.note, { backgroundColor: look.soft }]} testID="note">
          <Say as="quiet" role="status" aria-live="polite" accessibilityLiveRegion="polite" style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200 }} testID="note-text">
            {note.text}
          </Say>
          {note.action ? <Button name={note.action === "signin" ? "Sign in again" : "Try again"} disabled={state.refreshing || calendar.busy} onPress={note.action === "signin" ? reloadPage : again} testID={note.action === "signin" ? "sign-in" : "retry"} /> : null}
        </View>
      ) : null}
      <AlertNotes />
      {two && side ? (
        <View style={styles.split}>
          <View style={{ flex: 3 }}>
            {asking}
          </View>
          <View style={{ flex: 2 }}>
            {move}
            {free}
            {day}
            {gaps}
          </View>
        </View>
      ) : (
        <>
          {asking}
          {move}
          {free}
          {gaps}
        </>
      )}
      <TapsRow />
    </Page>
  );
}

const styles = StyleSheet.create({
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 16 },
  note: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, marginTop: 16, padding: 14, borderRadius: 14 },
  split: { flexDirection: "row", alignItems: "flex-start", gap: 56 },
  gap: { marginTop: 16 },
});
