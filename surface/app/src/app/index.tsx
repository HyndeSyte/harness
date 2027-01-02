import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useAloud } from "../aloud";
import { useAnswering } from "../answering";
import { cap, directions, homeRow, longDay, opens, over, times, todayAt, whole, type Entry } from "../calendar";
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
import { BigOnes } from "../components/Track";
import { useGoNeed, useGoThing } from "../go";
import { firstNeeds, goodFor, moreLine, nearOnes, restful, needLine, type Need } from "../life";
import { noSum, sumless } from "../lock";
import { isHeld, isShut, risks } from "../sums";
import { useThings } from "../life-now";
import { useLook } from "../look";
import { askId, shareLine } from "../model";
import { LOCKED, useNeeds } from "../needs-live";
import { word } from "../time";
import { useSheet } from "../sheet";
import { aheadOf, needsHead, skyOf, spoken, tomorrowSay, troubleOf } from "../today";

// Today: when to leave and for what, his day as a strip, and what needs him. Each part stands without the others: with no
// calendar it opens on what needs him, and with no list it still says when to leave. What it says can be read aloud, so what
// is locked stays so here, lock open or not.
export default function Today() {
  const look = useLook();
  const router = useRouter();
  const { state, calendar, live, things, unlocked, today, rows, plain, more, old, todo, joined, locked, afar, listed, count, unchecked, known } = useNeeds();
  // What isn't the site's own words has its amounts taken out first, once.
  const clean = things && things.map(sumless);
  const answering = useAnswering();
  const { openEvent } = useSheet();
  const { start } = useDoor();
  const goThing = useGoThing();
  // Money has its one row here and no more.
  const big = nearOnes(useThings(true).things ?? [], today).filter((t) => t.a !== "money").map(sumless);
  const goNeed = useGoNeed(things);
  const { two } = useContent();
  const aloud = useAloud();
  const [all, setAll] = useState(false);
  const { board, now } = state;
  const days = calendar.days && { ...calendar.days, events: calendar.days.events.map((e) => ({ ...e, t: noSum(e.t, "Something on your calendar", true) })) };
  // With a thing to do among those it says where they open, and how many only when the heading above has more.
  const where = `${locked < count ? `${cap(word(locked))} to open` : `Open ${locked > 1 ? "them" : "it"}`} on Needs you`;
  const thingOf = (n: Need) => (n.from === "thing" ? clean?.find((t) => t.k === n.ref) : undefined);
  const list = listed.map((n) => {
    if (n.ref === LOCKED) return todo ? { ...n, title: where } : n;
    const t = thingOf(n), title = noSum(n.title, t?.t ?? "Something that needs you");
    // One with an amount, or an answer with one, is answered beside its own words, on Needs you.
    const ask = plain.find((r) => n.from === "ask" && askId(r) === n.ref);
    const elsewhere = [ask?.text, ...(ask?.offer?.choices ?? []).map((c) => c.label)].some((s) => noSum(s, "") !== s);
    return { ...n, elsewhere, title, line: t ? needLine(t, today) : n.line, aloud: n.aloud.replace(n.title, () => title) };
  });
  const few = firstNeeds(list);
  const shown = all ? list : few;
  const seen = new Set(shown.filter((n) => !n.elsewhere).map((n) => n.ref));
  useSaw(plain.map(askId).filter((id) => seen.has(id)));

  const none = days ? null : homeRow(calendar, now, answering.phase, settable(answering));
  const why = none && [none.title === "Your calendar" ? null : `${none.title}.`, none.line].filter(Boolean).join(" ");
  const sky = skyOf(days, list, known, now, why, !unchecked, count);
  const note = troubleOf({ condition: state.condition, reason: state.reason, made: board?.madeAt ?? null }, days && { days, reason: calendar.reason, offline: calendar.offline }, now);
  const again = () => void Promise.all([state.refresh(), calendar.refresh()]).catch(() => undefined);
  const waiting = state.condition === "loading" && !board;

  const shutHere = (n: Need) => n.from === "private" || n.ref === LOCKED || (!!thingOf(n) && isShut(thingOf(n)!));
  const open = (n: Need): (() => void) | undefined =>
    n.ref !== LOCKED && !n.elsewhere
      ? goNeed(n)
      : () => {
          router.push("/needs-you");
          if (!afar && !unlocked) start();
        };
  const rest = list.filter((n) => !few.includes(n));
  const risky = clean ? risks(clean, shown, today) : [];
  // What is on the page already, events and things: each part adds its own, and none draws one again.
  const on = new Set(sky.named);
  const told = new Set([...shown.flatMap((n) => [...(n.from === "thing" ? [n.ref] : []), ...(n.with ?? [])]), ...risky.flatMap((r) => r.t?.k ?? [])]);
  const fresh = <T extends { k: string }>(had: Set<string>, of: readonly T[], most = of.length) => {
    const mine = of.filter((t) => !had.has(t.k)).slice(0, Math.max(0, most));
    for (const t of mine) had.add(t.k);
    return mine;
  };
  const large = shown.flatMap((n) => big.find((t) => n.from === "thing" && t.k === n.ref) ?? []).slice(0, 3);
  const tracks = fresh(told, big, 3 - large.length);
  const good = fresh(told, sky.empty && clean ? goodFor(clean, list, today) : []);
  // Big ones drawn nowhere here, nor behind the line under the first few.
  const beyond = big.filter((t) => !told.has(t.k) && !list.some((n) => n.from === "thing" && n.ref === t.k)).length;
  const left = fresh(on, sky.day ? sky.day.list.filter((e) => (two || whole(e, sky.day!)) && !over(e, now)) : []);

  const asking = (
    <View testID="needs">
      {sky.asks || waiting ? null : <Head testID="needs-head">{needsHead(count, known, !unchecked)}</Head>}
      {known && unchecked && !waiting ? (
        <Say as="quiet" color={look.mute} testID="unchecked">
          {unchecked}
        </Say>
      ) : null}
      {/* The older list is read on Needs you, so a device set up here would open none of it. */}
      {board ? <AnswerBlock rows={rows} results={board.answers} now={now} gapBelow locked={locked > old.length} /> : null}
      {shown.map((n, i) => (
        <NeedRow key={n.id} need={n} row={n.from === "ask" && !n.elsewhere ? plain.find((r) => askId(r) === n.ref) : undefined} results={board?.answers} now={now} open={open(n)} thing={thingOf(n)} big={large.find((t) => n.from === "thing" && t.k === n.ref)} today={today} last={i === shown.length - 1 && !rest.length} />
      ))}
      {rest.length ? <OpenRow name={all ? "Show fewer" : moreLine(rest, today)!} last onPress={() => setAll(!all)} testID="more" /> : null}
      {risky.length ? <Head testID="risks">Someone could get hurt</Head> : null}
      {risky.map((r, i) => (
        <OpenRow key={r.t?.k ?? "health"} name={r.title} under={r.line} last={i === risky.length - 1} onPress={() => (r.t ? goThing(r.t) : router.push("/part/health"))} testID={`risk-${r.t?.k ?? "health"}`} />
      ))}
      {/* What is only in Discord or on the older list can't be read here, open or not: a row of nothing else is none that opens. */}
      {unlocked ? null : <LockedRows n={shown.filter((n) => shutHere(n) && (n.ref !== LOCKED || rows.length)).length + risky.filter((r) => r.shut).length} acts={[...shown.map(thingOf), ...risky.map((r) => r.t)].filter((t) => t && isHeld(t)).length} />}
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
              {(end, step) => <OpenRow name={t.t} under={needLine(t, today, step)} last={end} onPress={() => goThing(t)} testID={`good-${t.k}`} />}
            </ActRow>
          ))}
        </>
      ) : null}
      {things && !unchecked && !risky.length && restful(list, today) ? (
        <Say color={look.mute} style={styles.gap} testID="rest">
          {good.length ? "Or nothing. Nothing is late if you rest." : "Nothing is late if you rest."}
        </Say>
      ) : null}
    </View>
  ) : null;
  const openOn = (e: Entry) => (opens(e) ? openEvent(e) : router.push("/days"));
  // Beside what needs him where there is room; on the phone the strip opens the same day.
  const day =
    sky.day && left.length ? (
      <View testID="rest-of-day">
        <Head>{left.every((e) => whole(e, sky.day!)) ? "All day today" : "The rest of today"}</Head>
        {left.map((e, i) => (
          <OpenRow key={e.k} name={e.title} line={times(e, sky.day!).filter(Boolean).join(" ")} last={i === left.length - 1} onPress={() => openOn(e)} testID={`left-${e.k}`} />
        ))}
      </View>
    ) : null;
  const coming = days ? aheadOf(days, now, on) : [];
  const ahead = days ? (
    <View testID="ahead">
      {coming.length ? <Head>Coming up</Head> : null}
      {coming.map((d) => (
        <View key={d.day} testID={`ahead-${d.day}`}>
          <Say as="quiet" role="heading" aria-level={3} color={look.mute} style={styles.gap}>
            {d.name}
          </Say>
          {d.rows.map(({ e, when }) => (
            <OpenRow key={e.k} name={e.title} line={when} label={`${e.title}, ${d.name}, ${when}`} onPress={() => openOn(e)} testID={`ahead-${e.k}`} />
          ))}
        </View>
      ))}
      <OpenRow name="Calendar" last onPress={() => router.push("/days")} testID="calendar" />
    </View>
  ) : null;
  const projects = tracks.length || beyond ? (
    <View testID="projects">
      <BigOnes things={tracks} today={today} onThing={goThing} />
      <OpenRow name={beyond ? `${cap(word(beyond))} more big ${beyond > 1 ? "projects are" : "project is"} on Load` : "Load"} under="Every part of your life, and what is open in it" last onPress={() => router.push("/load")} testID="to-load" />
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
  if (sky.day && days) sky.aloud = [sky.aloud, tomorrowSay(days, now)].filter(Boolean).join(" ");
  const words = () => spoken(sky, list, few.length, known, note?.text ?? null, known ? unchecked : null, count, unlocked ? more : 0);
  const side = day || free || ahead || rowShown(live?.body?.moves, moveDay);

  return (
    <Page
      testID="today"
      finding={waiting && !sky.day ? longDay(today) : sky.finding}
      sub={waiting && !sky.day ? why : sky.sub}
      act={
        <View style={styles.acts}>
          {sky.place ? <Button name="Directions" kind="sun" label={`Directions to ${noSum(sky.place, "it", true)}`} onPress={() => void Linking.openURL(directions(sky.place!)).catch(() => undefined)} testID="directions" /> : null}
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
            {projects}
          </View>
          <View style={{ flex: 2 }}>
            {move}
            {day}
            {ahead}
            {free}
            {gaps}
          </View>
        </View>
      ) : (
        <>
          {asking}
          {move}
          {day}
          {ahead}
          {projects}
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
