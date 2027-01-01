import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { todayAt } from "../calendar";
import { TapsRow } from "../components/Acts";
import { Key, LaneRow } from "../components/Lane";
import { LockedRest } from "../components/Lock";
import { NoList, OldList } from "../components/NoList";
import { OpenRow, Page, useContent } from "../components/Page";
import { BigOnes } from "../components/Track";
import { useNow } from "../data";
import { useGoThing } from "../go";
import { bigShut, lanes, loadSub } from "../life";
import { useThings } from "../life-now";
import { useLook } from "../look";
import { useNeeds } from "../needs-live";

// Load: every part of his life at once, his own share first in each. It counts only what the record holds, and says so
// where that is less than all of it.
export default function Load() {
  const look = useLook();
  const router = useRouter();
  const now = useNow();
  const needed = useNeeds();
  const { live, things } = needed;
  const whole = useThings(true).things; // for the big projects alone
  const goThing = useGoThing();
  const { two } = useContent();
  const { body } = live;
  const older = <OpenRow name="The roadmap" under="Cain's own list of projects and what they wait on" last onPress={() => router.push("/roadmap")} testID="older" />;

  if (!body || !things || !whole)
    return (
      <NoList live={live} name="Load" testID="load">
        <TapsRow />
        {older}
      </NoList>
    );

  const today = todayAt(body, now);
  const rows = lanes(things, body.duties, today);
  const draw = (some: typeof rows) => some.map((l) => <LaneRow key={l.a} lane={l} today={today} onThing={goThing} onPart={() => router.push(`/part/${l.a}`)} />);
  // Said once, and where a big project is missing if one is.
  const locked = rows.some((l) => l.a !== "health" && [...l.his, ...l.waits, ...l.cain, ...l.aside, ...l.duties].some((t) => "cut" in t && t.cut === "shut")) ? <LockedRest name="Some of this is locked" /> : null;
  const above = bigShut(things, today);
  const half = Math.ceil(rows.length / 2);
  return (
    <Page finding={needed.finding} sub={[loadSub(rows, today, body.more), needed.unchecked].filter(Boolean).join(" ")} testID="load">
      <OldList live={live} body={body} now={now} />
      <BigOnes things={whole} today={today} two={two} onThing={goThing} locked={above ? locked : null} />
      <Key />
      {two ? (
        <View style={styles.split}>
          <View style={styles.col}>{draw(rows.slice(0, half))}</View>
          <View style={styles.col}>{draw(rows.slice(half))}</View>
        </View>
      ) : (
        draw(rows)
      )}
      {above ? null : locked}
      <View style={{ borderTopWidth: 1, borderColor: look.line, marginTop: 18 }}>
        {rows.some((l) => l.a !== "health" && l.aside.length) ? <OpenRow name="Everything set aside" onPress={() => router.push("/aside/all")} testID="aside-all" /> : null}
        <TapsRow />
        {older}
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  split: { flexDirection: "row", alignItems: "flex-start", gap: 56 },
  col: { flex: 1 },
});
