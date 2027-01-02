import { useLocalSearchParams, useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useAnswering } from "../../answering";
import { cap, entries, todayAt } from "../../calendar";
import { useCalendar } from "../../calendar-live";
import { Soon } from "../../components/Coming";
import { Block, Dot, Jobs, Key, Row } from "../../components/Lane";
import { LockedBlock, LockedPage, LockedSums } from "../../components/Lock";
import { MoveButtons, MoveLog, moveSub } from "../../components/Moves";
import { MoneyMissing, MoneyTop } from "../../components/Money";
import { NoList, NoListBlock, NoListNote, OldList } from "../../components/NoList";
import { Head, OpenRow, Page, useContent } from "../../components/Page";
import { Say } from "../../components/Say";
import { useNow } from "../../data";
import { useGoThing } from "../../go";
import { AREA_NAMES, dangerLine, dutiesLine, firstFew, hurtsIn, lanes, thingLine, type Lane, type One } from "../../life";
import { useHealthNames, useThings } from "../../life-now";
import { isLocked, useLock } from "../../lock";
import { useLook } from "../../look";
import { topOf } from "../../money";
import { useNeeds } from "../../needs-live";
import { costLine, moneyOf, type Job, type Money } from "../../sums";
import { told as masked } from "../plan";
import { asideOf, PART_NOTE, columns, columnsSpoken, comingNote, comingUp, isPart, partHead } from "../../part";

// One part of his life: how much is his, when it is for, the next thing, and the rest a tap down. All eight have this one
// shape. Health and fitness has his workouts on top, open without the lock; what is medical is under them, and nothing of it
// is here until the lock is open (src/lock.ts).
export default function Part() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const now = useNow();
  const { live, things } = useThings(true);
  const { joined } = useNeeds();
  const lock = useLock();
  const unread = useAnswering().phase === "loading";
  const look = useLook();
  if (id === "health") {
    const day = todayAt(live.body ?? { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }, now);
    const moves = live.body?.moves;
    const lane = live.body && things ? isPart(id, lanes(things, live.body.duties, day)) : null;
    const medical = lane && partHead(lane, day, joined);
    return (
      <Page finding={AREA_NAMES.health} sub={moveSub(moves, day)} act={<MoveButtons band />} testID="part">
        {/* What is wrong with the list is wrong with his workouts too, locked or open. */}
        {live.body ? <OldList live={live} body={live.body} now={now} /> : lock !== "open" ? <NoListNote live={live} name="Opening" /> : null}
        <MoveLog moves={moves} gone={live.state !== "opening"} today={day} />
        {/* Nothing under this name can be said until this device's keys are read. */}
        {unread ? null : (
          <View testID="medical">
            <Head>Medical</Head>
            {lock !== "open" ? (
              <LockedBlock />
            ) : !lane || !live.body || !things ? (
              <NoListBlock live={live} name="Opening" />
            ) : (
              <>
                <Say as="quiet" color={look.mute} testID="medical-head">
                  {`${cap(medical!.finding.slice(lane.name.length + 2))}. ${medical!.sub}`}
                </Say>
                <Whole key={lane.a} lane={lane} money={null} short={[...things.filter((t) => t.a === lane.a), ...lane.duties]} today={day} />
              </>
            )}
          </View>
        )}
      </Page>
    );
  }
  if (isLocked(id) && lock !== "open") return <LockedPage testID="part" />;
  if (!live.body || !things) return <NoList live={live} name="Opening" testID="part" />;
  const today = todayAt(live.body, now);
  const lane = isPart(id, lanes(things, live.body.duties, today));
  if (!lane) return <Page finding="There is no part by that name" testID="part">{null}</Page>;
  const head = partHead(lane, today, joined), money = id === "money" && live.body.money;
  return (
    <Page finding={money ? topOf(money, today).title : head.finding} sub={money ? null : head.sub} testID="part">
      <OldList live={live} body={live.body} now={now} />
      {id === "money" ? <MoneyTop body={live.body} today={today} todo={`${cap(head.finding.slice(lane.name.length + 2))}. ${head.sub}`} /> : null}
      <Whole key={lane.a} lane={lane} money={lane.a === "money" ? moneyOf(things, today) : null} short={id === "money" && live.body.moneyShut ? [] : [...(lane.a === "money" ? things.filter((t) => t.a !== "health") : things.filter((t) => t.a === lane.a)), ...lane.duties]} today={today} />
      {id === "money" ? <MoneyMissing m={live.body.money} /> : null}
    </Page>
  );
}

export const FEW = 5; // how many of his show before the rest is a tap away
// short: what may be here without the rest of it. On the money page that is every part but health, since a cost can stand in any.
function Whole({ lane, money, short, today }: { lane: Lane; money: Money | null; short: readonly (One | Job)[]; today: string }) {
  const look = useLook();
  const router = useRouter();
  const goThing = useGoThing();
  const { two } = useContent();
  const calendar = useCalendar();
  const { days } = calendar;
  const names = useHealthNames();
  const now = useNow();
  const [all, setAll] = useState(false);
  const [shown, setShown] = useState<readonly string[]>(lane.his.length ? [] : ["cain", "jobs"]);
  // What stands under a name of its own on the money page isn't said again below.
  const told = new Set(money ? [...money.choose, ...money.dated, ...money.costs] : []);
  const [his, waits, cain] = [lane.his, lane.waits, lane.cain].map((l) => l.filter((t) => !told.has(t)));
  const [next, rest] = money ? [undefined, his] : [his[0], his.slice(1)];
  const some = all || rest.length <= FEW + 1 ? rest : firstFew(rest, FEW, dangerLine);
  // What the page shows by now, so that none of it is said again.
  const seen = new Set([...told, ...(next ? [next] : []), ...some, ...waits, ...(shown.includes("cain") ? cain : [])]);
  const rows = (list: readonly One[], more = false) => list.map((t, i) => <Row key={t.k} t={t} today={today} onThing={goThing} last={!more && i === list.length - 1} />);
  // With nothing of his to show, what Cain has and what stands every week are the page, so they start open.
  const fold = (id: string, name: string, inside: ReactNode, under?: string | null) => {
    const on = shown.includes(id);
    return (
      <View key={id}>
        <OpenRow name={name} under={under} line={on ? "Hide" : "Show"} label={[name, under].filter(Boolean).join(", ")} expanded={on} last onPress={() => setShown(on ? shown.filter((x) => x !== id) : [...shown, id])} testID={`fold-${id}`} />
        {on ? <View style={styles.inner}>{inside}</View> : null}
      </View>
    );
  };
  const note = PART_NOTE[lane.a];
  const open = lane.his.length + lane.cain.length + lane.waits.length;
  const kept: ReactNode[] = [
    lane.aside.length ? <OpenRow key="aside" name={`Set aside: ${lane.aside.length}`} under={[hurtsIn(lane.aside), asideOf([lane], lane.a, today).look].filter(Boolean).join(". ")} last onPress={() => router.push(`/aside/${lane.a}`)} testID="aside" /> : null,
    lane.ended.length ? fold("ended", `Done or let go: ${lane.ended.length}`, rows(lane.ended)) : null,
  ].filter(Boolean);
  const priced = (name: string, list: readonly One[], id: string, dot = false) =>
    list.length ? (
      <View testID={id}>
        <Head>{name}</Head>
        {list.map((t, i) => (
          <OpenRow key={t.k} name={t.t} under={[id === "costs" && t.a !== lane.a ? AREA_NAMES[t.a] : thingLine(t, today), costLine(t)].filter(Boolean).join(". ").replace(/\.\. /g, ". ")} mark={dot ? <Dot a={t.a} /> : null} last={i === list.length - 1} onPress={() => goThing(t)} testID={`${id}-${i}`} />
        ))}
      </View>
    ) : null;
  const picture = open >= (money ? 4 : 1) ? <When lane={lane} today={today} /> : null;
  const asks = (
    <View>
      {money ? priced("To decide", money.choose, "choose") : null}
      {money ? priced("Bills and other days", money.dated, "dated") : null}
      {next ? (
        <View testID="next">
          <Head>Next</Head>
          {rows([next])}
        </View>
      ) : null}
      {rest.length ? (
        <View testID="also">
          <Head>Also yours</Head>
          {rows(some, some.length < rest.length)}
          {some.length < rest.length ? <OpenRow name={`${rest.length - some.length} more of yours`} last fold={false} onPress={() => setAll(true)} testID="more" /> : null}
        </View>
      ) : null}
      {waits.length ? (
        <View testID="waits">
          <Head>Waiting on someone</Head>
          {rows(waits)}
        </View>
      ) : null}
      {cain.length ? <View style={styles.gap}>{fold("cain", !money ? `Cain is moving ${cain.length}` : cain.length < lane.cain.length ? "The rest of what Cain is moving" : "What Cain is moving", rows(cain), hurtsIn(cain))}</View> : null}
      {money ? priced("What else has a cost", money.costs, "costs", true) : null}
      {/* His money has a list of its own called Coming, further ahead: this one says it is beside it. */}
      <Soon name={money ? "Also in the next two weeks" : "The next two weeks"} note={lane.a === "family" ? comingNote(calendar, now) : null} list={comingUp({ lane, all: days ? entries(days) : [], named: new Map(days && masked(days, names).events.map((e) => [e.k, e.t])), told: seen, today, now })} testID={money ? "soon" : "coming"} />
      <LockedSums of={short} />
    </View>
  );
  const stands = (
    <View>
      {lane.duties.length ? <View style={styles.gap}>{fold("jobs", dutiesLine(lane)!, <Jobs duties={lane.duties} />, lane.duties.some((d) => d.sure) ? null : `${lane.duties.length === 1 ? "Not" : "None"} confirmed yet`)}</View> : null}
      {kept.length ? (
        <View testID="kept">
          <Head>Set aside or done</Head>
          {kept}
        </View>
      ) : null}
      {note ? (
        <Say as="quiet" color={look.mute} style={styles.gap} testID="part-note">
          {note}
        </Say>
      ) : null}
    </View>
  );
  if (!two)
    return (
      <View>
        {picture}
        {asks}
        {stands}
      </View>
    );
  // Nothing open: what stands every week and what is kept is all there is, so it takes the left alone.
  // Money without the picture: his choices lead, as on the phone.
  const swap = !!money && !picture;
  return (
    <View style={styles.split}>
      <View style={styles.col}>
        {picture}
        {swap ? asks : stands}
      </View>
      <View style={styles.col}>{swap ? stands : asks}</View>
    </View>
  );
}

function When({ lane, today }: { lane: Lane; today: string }) {
  const look = useLook();
  const cols = columns(lane, today);
  return (
    <View testID="when">
      <Key />
      <View role="img" aria-label={columnsSpoken(cols)} style={styles.when}>
        {cols.map((c) => (
          <View key={c.id} style={styles.time} testID={`when-${c.id}`}>
            <View style={[styles.stack, { borderColor: look.edge }]}>
              {c.marks.map((m, i) => (
                <Block key={i} mark={m} color={look.area[lane.a]} />
              ))}
            </View>
            <Say as="small" color={look.mute} style={styles.under}>
              {c.under}
            </Say>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  split: { flexDirection: "row", alignItems: "flex-start", gap: 56 },
  col: { flex: 1 },
  gap: { marginTop: 14 },
  inner: { paddingLeft: 14 },
  when: { flexDirection: "row", gap: 8, minHeight: 96 },
  time: { flex: 1, justifyContent: "flex-end" },
  // Blocks stand on the line, the first at the bottom.
  stack: { flexGrow: 1, flexDirection: "row", flexWrap: "wrap-reverse", alignContent: "flex-start", justifyContent: "center", gap: 4, borderBottomWidth: 1.5, paddingBottom: 6 },
  under: { textAlign: "center", marginTop: 5 },
});
