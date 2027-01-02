import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { todayAt } from "../../calendar";
import { Dot, Row } from "../../components/Lane";
import { LockedPage, LockedSums } from "../../components/Lock";
import { NoList, OldList } from "../../components/NoList";
import { Arrow } from "../../components/Arrow";
import { Head, OpenRow, Page, useContent } from "../../components/Page";
import { Press } from "../../components/Press";
import { Say } from "../../components/Say";
import { useNow } from "../../data";
import { useGoThing } from "../../go";
import { lanes, type One } from "../../life";
import { useThings } from "../../life-now";
import { isLocked, useLock } from "../../lock";
import { useLook } from "../../look";
import { asideOf, isPart } from "../../part";

// What is set aside, in one part or in all of them: what has a day near or before it comes back, then what comes back, then what has no day.
export default function AsidePage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const look = useLook();
  const router = useRouter();
  const now = useNow();
  const { live, things } = useThings(true);
  const goThing = useGoThing();
  const { two } = useContent();
  const [shown, setShown] = useState<string | null>(null);
  const lock = useLock();
  if (isLocked(id) && lock !== "open") return <LockedPage testID="aside-page" />;
  if (!live.body || !things) return <NoList live={live} name="Set aside" testID="aside-page" />;
  const today = todayAt(live.body, now);
  const every = lanes(things, live.body.duties, today);
  const lane = isPart(id, every);
  if (!lane && id !== "all") return <Page finding="There is no part by that name" testID="aside-page">{null}</Page>;
  const { finding, sub, early, back, still } = asideOf(every, lane?.a ?? null, today);
  const rows = (list: readonly One[]) => list.map((t, i) => <Row key={t.k} t={t} today={today} onThing={goThing} moveSaid={!t.back} gone dot={!lane} last={i === list.length - 1} />);
  // Health isn't named beside the others: its own page leads to its own.
  const chips = lane?.a === "health" ? [] : [{ id: "all", name: "All" }, ...every.filter((l) => l.a !== "health" && l.aside.length).map((l) => ({ id: l.a as string, name: `${l.name} ${l.aside.length}` }))];
  return (
    <Page finding={finding} sub={sub} testID="aside-page">
      <OldList live={live} body={live.body} now={now} />
      {chips.length > 1 ? (
        <View style={styles.chips} testID="chips">
          {chips.map((c) => {
            const on = c.id === (lane?.a ?? "all");
            return (
              <Press key={c.id} onPress={() => router.replace(`/aside/${c.id}`)} selected={on} label={c.name} testID={`chip-${c.id}`} containerStyle={styles.round} style={[styles.chip, { backgroundColor: on ? look.act : look.soft }]}>
                <Say as="quiet" color={on ? look.onAct : look.ink}>
                  {c.name}
                </Say>
              </Press>
            );
          })}
        </View>
      ) : null}
      {early.length ? (
        <View testID="early">
          <Head>Look at these first</Head>
          {rows(early)}
        </View>
      ) : null}
      <View style={two && back.length && still.length ? styles.split : null}>
        {back.length ? (
          <View style={two && still.length ? styles.col : null} testID="coming">
            <Head>Coming back</Head>
            {rows(back)}
          </View>
        ) : null}
        {still.length ? (
          <View style={two && back.length ? styles.col : null} testID="still">
            <Head>No date yet</Head>
            {lane
              ? rows(still)
              : every.map((l) => {
                  const list = still.filter((t) => t.a === l.a);
                  return list.length ? (
                    <View key={l.a}>
                      <Press onPress={() => setShown(shown === l.a ? null : l.a)} expanded={shown === l.a} label={`${l.name}: ${list.length}`} testID={`still-${l.a}`} style={styles.fold}>
                        <Dot a={l.a} />
                        <Say as="strong" style={{ flex: 1 }}>{`${l.name}: ${list.length}`}</Say>
                        <Say as="quiet" color={look.mute}>
                          {shown === l.a ? "Hide" : "Show"}
                        </Say>
                        <Arrow open={shown === l.a} gap={10} />
                      </Press>
                      {shown === l.a ? <View style={styles.inner}>{rows(list)}</View> : null}
                    </View>
                  ) : null;
                })}
          </View>
        ) : null}
      </View>
      <LockedSums of={[...early, ...back, ...still]} />
      {lane ? <OpenRow name={`All of ${lane.name}`} last onPress={() => router.push(`/part/${lane.a}`)} testID="whole" /> : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 18 },
  round: { borderRadius: 22 },
  chip: { minHeight: 44, borderRadius: 22, paddingHorizontal: 15, justifyContent: "center" },
  split: { flexDirection: "row", alignItems: "flex-start", gap: 56 },
  col: { flex: 1 },
  fold: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52 },
  inner: { paddingLeft: 22 },
});
