import { useRouter } from "expo-router";
import { useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { CalendarName, DaysAhead } from "../../../shared/calendar";
import { CLOCK_WRONG, TOO_OLD, UNSHOWN, WHY, awayLine, calendarNotice, dayHere, entries, failed, late, longDay, missing, times, todayAt, workLine } from "../calendar";
import { useCalendar } from "../calendar-live";
import { LockedRows } from "../components/Lock";
import { Note, OldList } from "../components/NoList";
import { Head, OpenRow, Page, useContent } from "../components/Page";
import { Strip, WeekPlaces } from "../components/Plan";
import { Press } from "../components/Press";
import { Say } from "../components/Say";
import { reloadPage } from "../components/Screen";
import { useNow } from "../data";
import { useGoThing } from "../go";
import { dangerLine, firstFew, holder, hurtsIn, isAside, onDay, turnLine, type One } from "../life";
import { useHealthNames, useLocked, useThings, type Things } from "../life-now";
import { useLock } from "../lock";
import { isHeld, isShut } from "../sums";
import { useLook } from "../look";
import { LENGTHS, busyOf, comesBack, doubtOf, guesses, isFirm, lastDays, mayLine, misfits, noDayBack, placeLines, placesHead, planned, span, weekPlaces, weeksAhead, weeksHold, weeksSaid, type LastDay } from "../plan";
import { useSheet } from "../sheet";
import { NO_NAME } from "../sums";
import { word, words } from "../time";

const Cap = (s: string) => s.replace(/^./, (c) => c.toUpperCase());
const cap = (n: number) => Cap(word(n));

// The calendar as this page names it: as his calendar does, but never what his list has under Health, wherever in a title it
// stands. Without his list nothing says which titles are Health's, so none is shown: each is only which calendar it
// is on. Its hours, and so every count and place on the page, stay; a tap opens the event, whole.
const NAMELESS: Record<CalendarName, string> = { me: "Something of yours", family: "Something on Family", drive: "A drive", school: "A school run" };
const PRIVATE = NO_NAME.health;
// Words side by side: no case, accents, marks or spacing, with an edge at both ends.
const plain = (s: string) => ` ${s.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
// A number may be in one and not in the other, so each is held as written and without its numbers, a date's too.
const bereft = (s: string) => s.replace(/\p{N}+(?:st|nd|rd|th)?/gu, " ");
const forms = (s: string) => [s, bereft(s)].map(plain).filter((w) => w.trim());
export function told(days: DaysAhead, things: ReturnType<typeof useHealthNames>): DaysAhead {
  if (!things) return { ...days, events: days.events.map((e) => (e.t === UNSHOWN ? e : { ...e, t: NAMELESS[e.c] })) };
  const names = things.filter((t) => t.a === "health").flatMap((t) => [t.t, t.choice?.q ?? ""]).flatMap(forms);
  const found = new Set(days.events.filter((e) => forms(e.t).some((w) => names.some((n) => w.includes(n)))).map((e) => e.k));
  // A drive or a school run to one of them is one too.
  return { ...days, events: days.events.map((e) => (found.has(e.k) || found.has(e.o ?? "") ? { ...e, t: PRIVATE } : e)) };
}

// Plan: where a stretch of hours could go this week, how full each week ahead is and why, the last days that don't move, what
// comes back when, and what doesn't fit. It shows and never holds a place or moves a thing. The pictures and the nearest days
// are there at first, and each longer list is one row that says what is under it.
export default function Plan() {
  const calendar = useCalendar();
  const mine = useThings();
  const names = useHealthNames();
  const now = useNow();
  const { days, state, reason, offline, busy } = calendar;
  const router = useRouter();
  if (days) return <Whole days={told(days, names)} own={new Map(days.events.map((e) => [e.k, e.t]))} now={now} mine={mine} note={calendarNotice(days, reason, offline, now)} busy={busy} refresh={calendar.refresh} />;
  const note = reason === "signin" ? { text: "Your sign-in ran out.", name: "Sign in again", go: reloadPage } : state === "none" ? { text: failed(calendar), name: "Try again", go: () => void calendar.refresh() } : null;
  return (
    <Page finding={state === "opening" ? "Plan" : state === "old" ? TOO_OLD : state === "clock" ? CLOCK_WRONG : "Your calendar isn't here"} sub={WHY[state] ?? null} testID="plan">
      {note ? <Note text={note.text} name={note.name} busy={busy} onPress={note.go} /> : null}
      <Dates mine={mine} now={now} />
      {state === "opening" ? null : <OpenRow name="Calendar" under="Why it isn't here, and how to add this device" last onPress={() => router.push("/days")} testID="days" />}
    </Page>
  );
}

// own: each event's own title, only to tell one from another, never to show.
function Whole({ days, own, now, mine, note, busy, refresh }: { days: DaysAhead; own: ReadonlyMap<string, string>; now: Date; mine: Things; note: ReturnType<typeof calendarNotice>; busy: boolean; refresh: () => Promise<void> }) {
  const look = useLook();
  const router = useRouter();
  const { openEvent } = useSheet();
  const { width, two } = useContent();
  const [need, setNeed] = useState<number>(3);
  const [shown, setShown] = useState<string | null>(null);
  const [open, flip] = useFolds();
  const live = late(days, now) ? null : now;
  const all = entries(days);
  const held = busyOf(days, all);
  // Of what stands every week, what has hours takes them, and the rest is said. Health's are never in it, locked or
  // open: a place one touches only says that something may be in the way.
  const shut = useLock() !== "open";
  const locked = useLocked();
  const jobs = useThings(true).live.body; // whole only while the lock is open, for their hours
  const duties = (jobs?.duties ?? []).filter((d) => d.a !== "health").map((d) => (d.shows === "all" ? d : { ...d, t: NO_NAME[d.a] }));
  const week = weekPlaces(days, all, held, need, live, now, duties, jobs?.tz, locked);
  const doubt = doubtOf(jobs, days, shut, now, locked);
  const firm = isFirm(doubt);
  const head = placesHead(week, need, doubt);
  const { sure, may } = placeLines(week);
  const day = week.find((d) => d.day.day === shown);
  const weeks = weeksAhead(days, all, held, planned(mine.things ?? []), now);
  const wide = two ? (width - GAP) / 2 : width;
  const quiet = (text: string, id?: string, key: string | number = text) => (
    <Say key={key} as="quiet" color={look.mute} style={styles.gap} testID={id}>
      {text}
    </Say>
  );
  const places = (
    <View>
      <Head>{`Where could ${need === 1 ? "an hour" : need === 3 ? "three hours" : "five hours"} go?`}</Head>
      <View role="radiogroup" aria-label="How long" style={styles.lengths}>
        {LENGTHS.map((n) => (
          <Press key={n} onPress={() => setNeed(n)} role="radio" selected={need === n} label={n === 1 ? "1 hour" : `${n} hours`} testID={`need-${n}`} containerStyle={{ borderRadius: 12 }} style={[styles.length, { backgroundColor: need === n ? look.act : look.soft }]}>
            <Say as="strong" color={need === n ? look.onAct : look.ink}>
              {n === 1 ? "1 hour" : `${n} hours`}
            </Say>
          </Press>
        ))}
      </View>
      <WeekPlaces week={week} loose={!firm} width={wide} shown={shown} onDay={(d) => setShown(shown === d ? null : d)} />
      {quiet("Health's regular jobs are never listed here. They are on its own page.", "unlisted")}
      {day ? (
        <View testID="day" style={[styles.card, { backgroundColor: look.soft }]}>
          <Say as="strong" role="heading" aria-level={3}>
            {longDay(day.day.day)}
          </Say>
          {day.day.list.filter((e) => !e.work).map((e) => (
            <OpenRow key={e.k} name={e.title} line={times(e, day.day).filter(Boolean).join(" ")} onPress={() => openEvent(e)} testID={`on-${e.k}`} />
          ))}
          {day.busy.map((b, i) => (b.job ? quiet(`${b.job}, ${span(b)}`, undefined, i) : null))}
          {[day.day.blocked, workLine(day.day)].map((l) => (l ? quiet(l) : null))}
          {day.slots.map((s) => quiet(`${span(s)}: ${s.why ? `might work. ${s.why}` : firm ? "sure" : "looks free"}`))}
          {day.slots.length ? null : quiet("No place that long is left.")}
        </View>
      ) : null}
      {sure.length || may.length ? (
        <Fold id="times" name="Exact times" open={open} flip={flip}>
          {sure.length ? (
            <View testID="sure" style={styles.why}>
              <Say as="strong">{firm ? "Sure" : "Looks free"}</Say>
              {sure.map((l) => (
                <Say key={l}>{l}</Say>
              ))}
              {quiet("Nothing is on your calendar, Family or work then.", "clear")}
            </View>
          ) : null}
          {may.length ? (
            <View testID="may">
              <Say as="strong">Might work</Say>
              {may.map((m, i) => (
                <View key={mayLine(m) + m.why} style={may[i + 1]?.why === m.why ? null : styles.why}>
                  <Say>{mayLine(m)}</Say>
                  {may[i + 1]?.why === m.why ? null : (
                    <Say as="quiet" color={look.mute}>
                      {m.why}
                    </Say>
                  )}
                </View>
              ))}
            </View>
          ) : null}
        </Fold>
      ) : null}
    </View>
  );
  const ahead = (
    <View>
      {weeks.length ? (
        <View testID="weeks">
          <Head>The weeks ahead</Head>
          <Strip weeks={weeks} width={wide} />
          <Fold id="said" name="Week by week" under={weeksHold(weeks) ?? undefined} open={open} flip={flip}>
            {weeksSaid(weeks).map((w, i) => (
              <View key={w.name} testID={`week-${i}`} style={[styles.week, { borderColor: look.line }]}>
                <Say as="strong">{w.name}</Say>
                <Say>{w.line}</Say>
                {w.why.map((l) => (
                  <Say key={l} as="quiet" color={look.mute}>
                    {l}
                  </Say>
                ))}
              </View>
            ))}
            <OpenRow name="Every day as a list" last onPress={() => router.push("/days")} testID="days" />
          </Fold>
        </View>
      ) : null}
      <Dates mine={mine} now={now} held={held} own={own} />
    </View>
  );
  return (
    <Page finding={head.finding} sub={head.sub} testID="plan">
      {note ? <Note text={note.text} name={note.action === "signin" ? "Sign in again" : note.action ? "Try again" : null} busy={busy} onPress={note.action === "signin" ? reloadPage : () => void refresh()} /> : null}
      {[...missing(days, live), awayLine(days, now)].map((l) => (l ? quiet(l, "missing") : null))}
      {two ? (
        <View style={styles.split}>
          <View style={{ width: wide }}>{places}</View>
          <View style={{ width: wide }}>{ahead}</View>
        </View>
      ) : (
        <>
          {places}
          {ahead}
        </>
      )}
    </Page>
  );
}

const TWICE_MS = 300;
// What is long is one row that says what is under it, and opens where it stands.
function useFolds(): [readonly string[], (id: string) => void] {
  const [open, setOpen] = useState<readonly string[]>([]);
  const last = useRef<Record<string, number>>({});
  return [
    open,
    (id) => {
      // A second press this soon is the same one twice: it would shut what the first opened.
      const at = Date.now();
      if (Math.abs(at - (last.current[id] ?? 0)) < TWICE_MS) return;
      last.current[id] = at;
      setOpen((was) => (was.includes(id) ? was.filter((x) => x !== id) : [...was, id]));
    },
  ];
}
function Fold({ id, name, under, open, flip, children }: { id: string; name: string; under?: string; open: readonly string[]; flip: (id: string) => void; children: ReactNode }) {
  const on = open.includes(id);
  return (
    <View>
      <OpenRow name={name} under={under} line={on ? "Hide" : "Show"} label={[name, under].filter(Boolean).join(", ")} expanded={on} onPress={() => flip(id)} testID={`fold-${id}`} />
      {on ? (
        <View style={styles.inner} testID={id}>
          {children}
        </View>
      ) : null}
    </View>
  );
}

const [FEW, NEXT] = [3, 5]; // last days shown at first, and how many of those that come back are here once opened
// The days his list gives. None of Health's is here, nor whether it has any: its one row leads to its own page, behind the lock.
function Dates({ mine, now, held = [], own }: { mine: Things; now: Date; held?: ReturnType<typeof busyOf>; own?: ReadonlyMap<string, string> }) {
  const look = useLook();
  const router = useRouter();
  const goThing = useGoThing();
  const { openEvent } = useSheet();
  const [open, flip] = useFolds();
  const { live, things } = mine;
  const today = todayAt(live.body ?? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now);
  const list = planned(things ?? []);
  const lasts = lastDays(list, today);
  const some = firstFew(lasts, FEW, (l) => dangerLine(l.t));
  const later = lasts.filter((l) => !some.includes(l));
  const around = guesses(list, today);
  const more = lasts.length - some.length;
  const all = comesBack(list, today);
  const backs = all.slice(0, NEXT);
  const still = noDayBack(list, today);
  const [nBack, nStill] = words(all.length, still);
  const odd = misfits(list, held, today, now, dayHere, own);
  const row = (key: string, t: One, line: string, under?: string | null) => <OpenRow key={key} name={t.t} line={line} under={[dangerLine(t), under].filter(Boolean).join(". ")} onPress={() => goThing(t)} testID={key} />;
  // One that is locked is its name and its day. That it is locked is said once, under them all, with the button.
  const who = (t: One) => (t.cut === "shut" ? null : turnLine(t, today));
  const lastRow = (l: LastDay, i: number) =>
    row(`last-${i}`, l.t, onDay(l.day, today), l.choose ? `${holder(l.t) === "cain" ? "Cain is to ask you by then" : "To decide by then"}${l.end ? `, and done by ${onDay(l.end, today)}` : ""}` : who(l.t));
  const seen: One[] = [...odd.list.flatMap((m) => m.t ?? []), ...some.map((l) => l.t), ...(open.includes("later") ? later.map((l) => l.t) : []), ...(open.includes("around") ? around : []), ...(open.includes("backs") ? backs : [])];
  const unknown = odd.unknown ? (
    <Say as="quiet" color={look.mute} style={styles.gap} testID="unknown">
      {odd.unknown === 1 ? "One of yours is due in the next seven days with no hours given, so whether it fits isn't known." : `${cap(odd.unknown)} of yours are due in the next seven days with no hours given, so whether they fit isn't known.`}
    </Say>
  ) : null;
  return (
    <View testID="dates">
      {odd.list.length ? (
        <View testID="odd">
          <Head>What doesn't fit</Head>
          {odd.list.map((m, i) => (m.t ? row(`odd-${i}`, m.t, "", m.line) : <OpenRow key={i} name={m.name} under={m.line} onPress={() => openEvent(m.e!)} testID={`odd-${i}`} />))}
          {unknown}
        </View>
      ) : null}
      {live.body && things ? (
        <>
          <Head>Last days that don't move</Head>
          <OldList live={live} body={live.body} now={now} />
          {some.map(lastRow)}
          {lasts.length ? null : <Say color={look.mute}>None here.</Say>}
          {more ? (
            <Fold id="later" name={`${cap(more)} more`} under={[hurtsIn(later.map((l) => l.t)), `Next is ${onDay(later[0].day, today)}`].filter(Boolean).join(". ")} open={open} flip={flip}>
              {later.map((l, i) => lastRow(l, i + some.length))}
            </Fold>
          ) : null}
          {around.length ? (
            <Fold id="around" name={`${cap(around.length)} guessed ${around.length === 1 ? "day" : "days"}`} under={[hurtsIn(around), `${around.length === 1 ? "Around" : "The first is around"} ${onDay(around[0].by!, today)}`].filter(Boolean).join(". ")} open={open} flip={flip}>
              {around.map((t, i) => row(`guess-${i}`, t, `Around ${onDay(t.by!, today)}`, who(t)))}
            </Fold>
          ) : null}
          {odd.list.length ? null : unknown}
          <OpenRow name="Health and fitness" line="On its own page" onPress={() => router.push("/part/health")} testID="health" />
          {all.length ? (
            <Fold id="backs" name={`${Cap(nBack)} set aside, ${all.length === 1 ? "back" : "first back"} ${onDay(all[0].back!, today)}`} under={hurtsIn(all) ?? undefined} open={open} flip={flip}>
              {backs.map((t, i) => row(`back-${i}`, t, onDay(t.back!, today), null))}
              {all.length > backs.length ? <OpenRow name={`${cap(all.length - backs.length)} more`} last onPress={() => router.push("/aside/all")} testID="back-more" /> : null}
            </Fold>
          ) : null}
          {still ? <OpenRow name={`${Cap(nStill)} set aside with no date`} under={hurtsIn(list.filter((t) => isAside(t, today) && !t.back))} last onPress={() => router.push("/aside/all")} testID="aside" /> : null}
          {all.length || still ? null : <Say color={look.mute}>Nothing here is set aside.</Say>}
          <LockedRows n={new Set(seen.filter(isShut).map((t) => t.k)).size} acts={new Set(seen.filter(isHeld).map((t) => t.k)).size} />
        </>
      ) : live.state === "opening" ? null : (
        <Say as="quiet" color={look.mute} style={styles.gap} testID="no-list">
          Your open things aren't here, so no last day or thing to come back is shown.
        </Say>
      )}
    </View>
  );
}

const GAP = 56;
const styles = StyleSheet.create({
  split: { flexDirection: "row", alignItems: "flex-start", gap: GAP },
  gap: { marginTop: 14 },
  lengths: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  length: { minHeight: 46, paddingHorizontal: 16, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  card: { borderRadius: 14, padding: 14, marginTop: 14 },
  why: { marginBottom: 10 },
  week: { borderBottomWidth: 1, paddingVertical: 11 },
  inner: { paddingLeft: 14 },
});
