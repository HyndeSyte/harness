import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useAloud } from "../aloud";
import { useAnswering } from "../answering";
import { PART, askArea, sameWords, useShut } from "../asks";
import { directions, homeRow, longDay, over, stale, times, todayAt, whole } from "../calendar";
import { useCalendar } from "../calendar-live";
import { ActRow, TapsRow } from "../components/Acts";
import { AlertNotes, useSaw } from "../components/Alerts";
import { AnswerBlock, settable } from "../components/Answer";
import { NeedRow, type Act } from "../components/Need";
import { Button, Head, OpenRow, Page, useContent } from "../components/Page";
import { Say } from "../components/Say";
import { reloadPage } from "../components/Screen";
import { DayStrip } from "../components/Strip";
import { useBoard } from "../data";
import { useGoThing } from "../go";
import { FIRST, goodFor, moreLine, needs, oneEach, restful, dueLine, type Need, type Waiting } from "../life";
import { useThings } from "../life-now";
import { useLook } from "../look";
import { askId, liveAsks, moreAsks, moreLine as moreInDiscord, needsYou, toDoLine } from "../model";
import type { Row } from "../snapshot";
import { hiddenEvents, hiddenMail, hide, ofMoney, titled } from "../sums";
import { useOwed } from "../owed-live";
import { useSheet } from "../sheet";
import { needsHead, skyOf, spoken, troubleOf, uncheckedLine } from "../today";

// Today: when to leave and for what, his day as a strip, and what needs him. Each part stands without the others: with no
// calendar it opens on what needs him, and with no list it still says when to leave.
export default function Today() {
  const look = useLook();
  const router = useRouter();
  const state = useBoard();
  const calendar = useCalendar();
  const answering = useAnswering();
  const owed = useOwed();
  const { live, things } = useThings();
  const { openItem, openTalk, openEvent } = useSheet();
  const goThing = useGoThing();
  const { two } = useContent();
  const aloud = useAloud();
  const behind = useShut(state.board);
  const [all, setAll] = useState(false);
  const { board, now } = state;
  // No amount of money is on this page or read out from it, whoever wrote the line: each source has its own taken out here,
  // before anything is made of it (src/sums.ts).
  const days = useMemo(() => calendar.days && { ...calendar.days, events: hiddenEvents(calendar.days.events) }, [calendar.days]);
  const today = todayAt(days ?? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now);

  // What waits on him, from everywhere it can. His own list, when this device has it, is what the older list was.
  const rows = board ? liveAsks(board) : [];
  const older = board && !things ? needsYou(board) : [];
  // A question is one with its answers, the item it hangs on and what his list has under the same words.
  const moneyIn = (text: string, id: string | null, row?: Row) => ofMoney(text, row, board?.items.find((i) => i.id === id), board?.asks?.[id ?? ""], sameWords(text, things));
  const said = [
    ...rows.map((r) => ({ id: askId(r), text: r.text, area: askArea(r, board, things), shut: behind(r), money: moneyIn(r.text, r.item, r), all: [r.text, ...(r.offer?.choices ?? []).map((c) => c.label)] })),
    ...older.map((i) => {
      const ask = board!.asks?.[i.id];
      const text = ask?.question ?? i.title;
      return { id: i.id, text, area: PART[i.area], shut: behind({ text: i.title, item: i.id }), money: moneyIn(text, i.id), all: [text, ask?.reply ?? "", ask?.replyText ?? ""] };
    }),
  ];
  const asks: Waiting[] = said.map((a) => ({ id: a.id, title: a.shut ?? titled(a.text, a.money), area: a.area }));
  // Mail he may have answered since is not said to need him.
  const mail = owed.body && !stale(owed.body, now) ? hiddenMail(owed.body) : null;
  const list = oneEach(needs({ things: things ?? [], asks, mail, today }), things ?? [], asks);
  // What could hold something for him and wasn't looked at, or is more than a day old. A part this site doesn't have is none.
  const missed = [
    (!board || (state.condition !== "ready" && state.condition !== "stale") || stale({ made: board.madeAt }, now)) && "Cain's questions",
    live && live.state !== "off" && (!live.body || stale(live.body, now)) && "your list",
    owed.state !== "off" && !mail && "your mail",
  ].filter((m): m is string => !!m);
  const unchecked = uncheckedLine(missed);
  const known = !!board || !!things;
  const shown = all ? list : list.slice(0, FIRST);
  const shut = new Set(said.filter((a) => a.shut || a.area === "health").map((a) => a.id));
  const summed = new Set(said.filter((a) => a.money && a.all.some((s) => hide(s, true) !== s)).map((a) => a.id));
  // Neither a question of health nor one with its amount out of sight is answered here: it opens where it is whole.
  const cut = (n: Need) => n.from === "ask" && (shut.has(n.ref) || summed.has(n.ref));
  const seen = new Set(shown.filter((n) => !cut(n)).map((n) => n.ref));
  useSaw(rows.map(askId).filter((id) => seen.has(id)));

  const none = days ? null : homeRow(calendar, now, answering.phase, settable(answering));
  const why = none && [none.title === "Your calendar" ? null : `${none.title}.`, none.line].filter(Boolean).join(" ");
  const sky = skyOf(days, list, known, now, why, !unchecked);
  const note = troubleOf({ condition: state.condition, reason: state.reason, made: board?.madeAt ?? null }, days && { days, reason: calendar.reason, offline: calendar.offline }, now);
  const again = () => void Promise.all([state.refresh(), calendar.refresh()]).catch(() => undefined);
  const waiting = state.condition === "loading" && !board;
  const more = board ? moreAsks(board) : 0;

  const open = (n: Need): (() => void) | undefined => {
    if (shut.has(n.ref) || (cut(n) && rows.some((r) => askId(r) === n.ref))) return () => router.push("/needs-you");
    if (n.from === "mail") return () => router.push("/owed");
    if (n.from === "private") return () => router.push(`/part/${n.ref}`);
    const t = n.from === "thing" ? things?.find((x) => x.k === n.ref) : undefined;
    return t && (() => goThing(t));
  };
  // A thing on the older list: his answer goes to Cain in words, ready to send, and the thing itself is one tap away.
  const actsOf = (n: Need): Act[] => {
    const item = n.from === "ask" && board && !shut.has(n.ref) ? older.find((i) => i.id === n.ref) : undefined;
    if (!item || !board) return [];
    const ask = board.asks?.[item.id];
    const name = titled(item.title, moneyIn(item.title, item.id));
    const more = { name: "See more", label: `See more: ${name}`, onPress: () => openItem(item, board) };
    if (cut(n)) return [more];
    return [
      { name: ask?.reply ?? "Answer Cain", label: ask ? undefined : `Answer Cain about ${name}`, onPress: () => openTalk(item, ask?.replyText) },
      more,
    ];
  };
  const withLine = (n: Need): Need => {
    const item = n.from === "ask" && !shut.has(n.ref) ? older.find((i) => i.id === n.ref) : undefined;
    return item ? { ...n, line: toDoLine(item, now) } : n;
  };
  const rest = list.slice(FIRST);
  const good = sky.empty && things ? goodFor(things, list, today) : [];
  const left = sky.day ? sky.day.list.filter((e) => !over(e, now) && !whole(e, sky.day!)) : [];

  const asking = (
    <View testID="needs">
      {sky.asks || waiting ? null : <Head testID="needs-head">{needsHead(list.length, known, !unchecked)}</Head>}
      {known && unchecked && !waiting ? (
        <Say as="quiet" color={look.mute} testID="unchecked">
          {unchecked}
        </Say>
      ) : null}
      {board ? <AnswerBlock rows={rows} results={board.answers} now={now} shut={behind} gapBelow /> : null}
      {shown.map((n, i) => (
        <NeedRow key={n.id} need={withLine(n)} row={n.from === "ask" && !cut(n) ? rows.find((r) => askId(r) === n.ref) : undefined} results={board?.answers} now={now} open={open(n)} acts={actsOf(n)} thing={n.from === "thing" ? things?.find((t) => t.k === n.ref) : undefined} today={today} last={i === shown.length - 1 && !rest.length} />
      ))}
      {rest.length ? <OpenRow name={all ? "Show fewer" : moreLine(rest, today)!} last onPress={() => setAll(!all)} testID="more" /> : null}
      {more && board?.dmLink ? <OpenRow name={moreInDiscord(more)} last onPress={() => void Linking.openURL(board.dmLink!).catch(() => undefined)} testID="more-discord" /> : null}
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
              {(end) => <OpenRow name={t.t} under={dueLine(t, today)} last={end} onPress={() => goThing(t)} testID={`good-${t.k}`} />}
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
  const words = () => spoken(sky, list, FIRST, known, note?.text ?? null, known ? unchecked : null);
  const side = day || free;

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
          <View style={{ flex: 3 }}>{asking}</View>
          <View style={{ flex: 2 }}>
            {free}
            {day}
            {gaps}
          </View>
        </View>
      ) : (
        <>
          {asking}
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
