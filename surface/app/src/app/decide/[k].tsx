import { useLocalSearchParams } from "expo-router";
import { useContext } from "react";
import { StyleSheet, View } from "react-native";
import { useActs } from "../../acts";
import { todayAt } from "../../calendar";
import { Dot } from "../../components/Lane";
import { LockedPage, LockedSums } from "../../components/Lock";
import { NoList, OldList } from "../../components/NoList";
import { Button, Head, OpenRow, Page, useContent } from "../../components/Page";
import { Say } from "../../components/Say";
import { FontScale } from "../../components/Text";
import { useNow } from "../../data";
import { around, decideHead, grid, safeLine, whoseLine, type Row } from "../../decide";
import { AREA_NAMES, saidLine, type One } from "../../life";
import { useThings } from "../../life-now";
import { isLocked, useLock } from "../../lock";
import { thin, useLook } from "../../look";
import { useSheet } from "../../sheet";
import { isBlind } from "../../sums";

// One question of his: Cain's pick or plainly that there is none, the options side by side, and what isn't known.
export default function Decide() {
  const { k } = useLocalSearchParams<{ k: string }>();
  const look = useLook();
  const now = useNow();
  const { live, things } = useThings(true);
  const { openThing } = useSheet();
  const acts = useActs();
  const { two } = useContent();
  const lock = useLock();
  if (!live.body || !things) return <NoList live={live} name="Your choice" testID="decide" />;
  const t = things.find((x) => x.k === k);
  if (!t) return <Page finding="This isn't here now" sub="It isn't in the newest list on this device." testID="decide">{null}</Page>;
  if (isLocked(t.a) && lock !== "open") return <LockedPage testID="decide" />;
  const today = todayAt(live.body, now);
  const head = decideHead(t, today);
  const c = t.end ? undefined : t.choice;
  const whose = c ? [whoseLine(t), safeLine(t, today)].filter((l): l is string => !!l) : [];
  const can = acts(t);
  const said = saidLine(t, today);
  const facts = c ? around(t) : [];
  return (
    <Page finding={head.finding} sub={head.sub} testID="decide">
      <OldList live={live} body={live.body} now={now} />
      <View style={styles.part}>
        <Dot a={t.a} />
        <Say as="quiet" color={look.mute}>
          {`${AREA_NAMES[t.a]}. ${t.t}`}
        </Say>
      </View>
      {whose.length ? (
        <View style={styles.whose} testID="whose">
          {whose.map((l) => (
            <Say key={l} as="strong">
              {l}
            </Say>
          ))}
        </View>
      ) : null}
      {said ? <Say style={styles.whose}>{said}</Say> : null}
      <View style={two ? styles.split : null}>
        <LockedSums of={[t]} />
        {c ? (
          <View style={two ? styles.wide : null}>
            <Options t={t} />
            {can.length ? (
              <View style={styles.acts} testID="thing-acts">
                {can.map((a, i) => (
                  <Button key={a.name} name={a.name} label={a.label} kind={i === 0 ? "go" : "soft"} onPress={a.onPress} testID={`thing-act-${i}`} />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
        <View style={two ? styles.side : null}>
          {c?.why && c.pick !== undefined ? (
            <View testID="why">
              <Head>Why Cain picks it</Head>
              <Say>{c.why}</Say>
            </View>
          ) : null}
          {facts.map((g) => (
            <View key={g.testID} testID={g.testID}>
              <Head>{g.name}</Head>
              {g.lines.map((l) => (
                <Say key={l} style={styles.line}>
                  {l}
                </Say>
              ))}
            </View>
          ))}
          {isBlind(t) ? null : (
            <View style={[styles.more, { borderColor: look.line }]}>
              <OpenRow name="More about it" label={`More about ${t.t}`} last onPress={() => openThing(t)} testID="about" />
            </View>
          )}
        </View>
      </View>
    </Page>
  );
}

const GAP = 10;
const NARROW = 100; // under this a column can't hold a long word, so the options stand two by two and none is out of sight
function Options({ t }: { t: One }) {
  const look = useLook();
  const { width, two } = useContent();
  const c = t.choice!;
  const room = two ? Math.floor((width - 56) * 0.6) : width;
  const fit = (room - GAP * (c.opts.length - 1)) / c.opts.length;
  const per = fit >= NARROW * useContext(FontScale) ? c.opts.length : 2;
  const col = Math.floor((room - GAP * (per - 1)) / per);
  const places = c.opts.map((_, i) => i);
  const sets = places.filter((i) => i % per === 0).map((i) => places.slice(i, i + per));
  const picked = thin(look.act, look.bg, 0.12);
  const cell = (r: Row, i: number) => {
    const bar = r.bars?.[i];
    return (
      <View key={i} role="cell" style={[styles.cell, { width: col, backgroundColor: i === c.pick ? picked : look.bg }]} testID={`${r.id}-${i}`}>
        {bar ? (
          <View style={[styles.track, { backgroundColor: look.soft }]} testID={`bar-${r.id}-${i}`}>
            <View style={[styles.bar, { width: `${bar.high * 100}%`, backgroundColor: thin(look.area[t.a], look.bg, 0.45) }]} />
            <View style={[styles.bar, { width: `${bar.low * 100}%`, backgroundColor: look.area[t.a] }]} />
          </View>
        ) : null}
        <Say as="quiet" color={r.cells[i] ? look.ink : look.mute}>
          {r.cells[i] ?? (r.id === "cost" || r.id === "time" ? "Not known" : "Nothing noted")}
        </Say>
      </View>
    );
  };
  const rows = grid(c);
  const table = (set: number[]) => (
    <View key={set[0]} role="table" aria-label={c.q} style={styles.grid}>
      <View role="row" style={styles.row}>
        {set.map((i) => (
          <View key={i} role="columnheader" style={[styles.name, { width: col, borderColor: i === c.pick ? look.act : look.line, backgroundColor: i === c.pick ? look.act : look.bg }]} testID={`opt-${i}`}>
            <Say as="strong" color={i === c.pick ? look.onAct : look.ink}>
              {c.opts[i].t}
            </Say>
            {i === c.pick ? (
              <Say as="small" color={look.onAct}>
                Cain's pick
              </Say>
            ) : null}
          </View>
        ))}
      </View>
      {rows.map((r) => (
        <View key={r.id} role="rowgroup">
          <View role="row">
            <View role="rowheader" style={[styles.label, { borderColor: look.line }]}>
              <Say as="small" color={look.mute}>
                {r.name}
              </Say>
            </View>
          </View>
          <View role="row" style={styles.row}>
            {set.map((i) => cell(r, i))}
          </View>
        </View>
      ))}
    </View>
  );
  return <View testID="options">{sets.map(table)}</View>;
}

const styles = StyleSheet.create({
  part: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 18 },
  whose: { marginTop: 10 },
  split: { flexDirection: "row", gap: 56 },
  wide: { flexGrow: 0, flexShrink: 0, flexBasis: "auto" },
  side: { flex: 1 },
  grid: { marginTop: 18 },
  row: { flexDirection: "row", gap: GAP },
  name: { borderWidth: 1.5, borderRadius: 12, padding: 10, gap: 2 },
  label: { borderTopWidth: 1, marginTop: 10, paddingTop: 8, paddingBottom: 4 },
  cell: { paddingHorizontal: 10, paddingVertical: 8, gap: 7, borderRadius: 8 },
  track: { height: 8, borderRadius: 4, overflow: "hidden" },
  bar: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 4 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 18 },
  line: { marginBottom: 6 },
  more: { borderTopWidth: 1, marginTop: 22 },
});
