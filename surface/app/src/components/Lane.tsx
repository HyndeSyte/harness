// A part of his life as one row: its name and nearest last day, what stands every week as a thin strip, and a block for each
// open thing. Solid is his, outlined is Cain's, dotted waits on someone. Tapped, it lists them: his by time, then who he
// waits on, then Cain's folded into one line. While health is locked its row is its name and a lock, with nothing counted.
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { asideLine, byTime, dangerLine, dutiesHead, dutiesLine, firstFew, hasBack, hurtsIn, inLine, laneFolds, laneSpoken, nearLine, thingLine, type Lane, type One } from "../life";
import { thin, useLook, type AreaId } from "../look";
import { isLocked, useLock } from "../lock";
import type { Mark } from "../part";
import type { Job } from "../sums";
import { ActRow } from "./Acts";
import { Arrow } from "./Arrow";
import { Icon } from "./Icon";
import { OpenRow } from "./Page";
import { Press } from "./Press";
import { Say } from "./Say";

export function Dot({ a }: { a: AreaId }) {
  return <View style={[styles.dot, { backgroundColor: useLook().area[a] }]} />;
}
export function Block({ mark, color }: { mark: Mark; color: string }) {
  return <View style={[styles.block, { borderColor: color }, mark === "his" ? { backgroundColor: color } : mark === "waits" ? { borderStyle: "dotted" } : null]} testID={`block-${mark}`} />;
}
export function Key() {
  const look = useLook();
  return (
    <View style={styles.key} testID="key">
      <Say as="quiet" color={look.mute} style={{ width: "100%" }}>
        Each box is one thing:
      </Say>
      {([["his", "yours"], ["cain", "Cain's"], ["waits", "waiting"]] as const).map(([mark, name]) => (
        <View key={mark} style={styles.keyed}>
          <Block mark={mark} color={look.mute} />
          <Say as="quiet" color={look.mute}>
            {name}
          </Say>
        </View>
      ))}
    </View>
  );
}

export const PEEK = 2; // how many a crowded row shows by itself
type RowOf = { lane: Lane; today: string; onThing: (t: One) => void; onPart: () => void };
export function LaneRow(row: RowOf) {
  const lock = useLock();
  return isLocked(row.lane.a) && lock !== "open" ? <ShutRow a={row.lane.a} name={row.lane.name} onPart={row.onPart} /> : <FullRow {...row} />;
}
// Given only the name, so nothing of what it stands for can be drawn or said. Its page has the button that opens it.
function ShutRow({ a, name, onPart }: { a: AreaId; name: string; onPart: () => void }) {
  const look = useLook();
  return (
    <View style={[styles.lane, { borderColor: look.line }]} testID={`lane-${a}`}>
      <Press onPress={onPart} role="link" label={`${name}, locked`} testID={`lane-${a}-open`} style={styles.head}>
        <View style={[styles.top, { alignItems: "center" }]}>
          <Dot a={a} />
          <Say as="strong">{name}</Say>
          <View style={styles.shut}>
            <Icon name="lock" size={20} color={look.mute} />
          </View>
          <Arrow gap={10} />
        </View>
      </Press>
    </View>
  );
}
function FullRow({ lane, today, onThing, onPart }: RowOf) {
  const look = useLook();
  const [open, setOpen] = useState<boolean | null>(null); // null: he hasn't touched it
  const color = look.area[lane.a];
  const near = nearLine(lane, today)?.replace(/ /g, "\u00a0"); // the day is never split over two lines
  const note = lane.a === "work" ? "Busy hours only" : null;
  const blocks: Mark[] = [...lane.his.map(() => "his" as const), ...lane.cain.map(() => "cain" as const), ...lane.waits.map(() => "waits" as const)];
  const strip = dutiesLine(lane);
  const peek = firstFew(lane.his, PEEK, dangerLine);
  const more = lane.his.length - peek.length;
  const head = (
    <>
      <View style={styles.top}>
        <Dot a={lane.a} />
        <Say as="strong">{lane.name}</Say>
        <Say as="quiet" color={look.mute} style={styles.near}>
          {near ? `${lane.near!.t}, ${inLine(near)}` : blocks.length ? "" : lane.aside.length ? `${lane.aside.length} set aside` : "Nothing open"}
        </Say>
        <Arrow open={!!open} gap={10} />
      </View>
      {strip ? (
        <View style={[styles.strip, { backgroundColor: thin(color, look.bg) }]}>
          <Say as="small">{strip}</Say>
        </View>
      ) : null}
      {blocks.length ? (
        <View style={styles.blocks}>
          {blocks.map((m, i) => (
            <Block key={i} mark={m} color={color} />
          ))}
        </View>
      ) : null}
      {note ? (
        <Say as="small" color={look.mute}>
          {note}
        </Say>
      ) : null}
    </>
  );
  return (
    <View style={[styles.lane, { borderColor: look.line }]} testID={`lane-${lane.a}`}>
      <Press onPress={() => setOpen(!open)} label={laneSpoken(lane, today)} expanded={!!open} testID={`lane-${lane.a}-open`} style={styles.head}>
        {head}
      </Press>
      {open ? (
        <View>
          <Whole lane={lane} today={today} onThing={onThing} />
          <OpenRow name={`All of ${lane.name}`} last onPress={onPart} testID={`part-${lane.a}`} />
        </View>
      ) : lane.crowded && open === null ? (
        <View testID={`peek-${lane.a}`}>
          {peek.map((t) => (
            <Row key={t.k} t={t} today={today} onThing={onThing} />
          ))}
          {more ? <OpenRow name={`${more} more of yours`} label={`${more} more of yours in ${lane.name}`} last fold={false} onPress={() => setOpen(true)} testID={`more-${lane.a}`} /> : null}
        </View>
      ) : null}
    </View>
  );
}

export function Row({ t, today, onThing, last = false, moveSaid, dot = false, gone }: { t: One; today: string; moveSaid?: boolean; dot?: boolean; onThing: (t: One) => void; last?: boolean; gone?: boolean }) {
  return (
    <ActRow t={t} today={today} last={last} gone={gone}>
      {(end, step) => <OpenRow name={t.t} under={gone ? asideLine(t, today, moveSaid) : step ? thingLine({ ...t, mine: undefined }, today) : thingLine(t, today, moveSaid)} mark={dot ? <Dot a={t.a} /> : null} last={end} onPress={() => onThing(t)} testID={`thing-${t.k}`} />}
    </ActRow>
  );
}
function Group({ name, children }: { name: string; children: ReactNode }) {
  return (
    <View style={{ marginTop: 8 }}>
      <Say as="small" color={useLook().mute} role="heading" aria-level={3}>
        {name}
      </Say>
      {children}
    </View>
  );
}
// What stands every week. That none is confirmed is said once, by what holds this.
// A locked one says no more than its name.
export function Jobs({ duties }: { duties: readonly Job[] }) {
  const look = useLook();
  const noneSure = !duties.some((d) => d.sure);
  return duties.map((d, i) => {
    const under = [d.how, d.sure || noneSure || d.cut === "shut" ? null : "Not confirmed yet"].filter(Boolean).join(". ");
    return (
      <View key={i} style={styles.duty}>
        <Say>{d.t}</Say>
        {under ? (
          <Say as="quiet" color={look.mute}>
            {under}
          </Say>
        ) : null}
      </View>
    );
  });
}
function Whole({ lane, today, onThing }: { lane: Lane; today: string; onThing: (t: One) => void }) {
  const [shown, setShown] = useState<string | null>(null);
  const rows = (things: readonly One[], moveSaid = false) => things.map((t, i) => <Row key={t.k} t={t} today={today} onThing={onThing} moveSaid={moveSaid} last={i === things.length - 1} />);
  return (
    <View testID={`all-${lane.a}`}>
      {byTime(lane.his, today).map((g) => (
        <Group key={g.id} name={g.name}>
          {rows(g.things)}
        </Group>
      ))}
      {lane.waits.length ? <Group name="Waiting on someone">{rows(lane.waits)}</Group> : null}
      {lane.duties.length ? <Group name={dutiesHead(lane.duties)}><Jobs duties={lane.duties} /></Group> : null}
      {laneFolds(lane).map((f) => (
        <View key={f.id}>
          <OpenRow name={f.name} under={hurtsIn(f.things)} line={shown === f.id ? "Hide" : "Show"} label={[f.name, hurtsIn(f.things)].filter(Boolean).join(", ")} expanded={shown === f.id} last onPress={() => setShown(shown === f.id ? null : f.id)} testID={`fold-${lane.a}-${f.id}`} />
          {shown === f.id ? (
            <View style={styles.inner}>
              {rows(f.id === "aside" ? f.things.filter((t) => hasBack(t, today)) : f.things)}
              {f.id === "aside" && f.things.some((t) => !hasBack(t, today)) ? (
                <Group name="No date yet">
                  {rows(f.things.filter((t) => !hasBack(t, today)), true)}
                </Group>
              ) : null}
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  lane: { borderTopWidth: 1, paddingBottom: 8 },
  head: { paddingTop: 14, paddingBottom: 8, gap: 9 },
  top: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  near: { flexGrow: 1, flexShrink: 1, textAlign: "right" },
  shut: { flexGrow: 1, alignItems: "flex-end" },
  dot: { width: 12, height: 12, borderRadius: 6 },
  strip: { borderRadius: 6, paddingHorizontal: 10, paddingVertical: 3 },
  blocks: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  block: { width: 28, height: 24, borderRadius: 7, borderWidth: 2.5 },
  key: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6, marginTop: 20, marginBottom: 16 },
  keyed: { flexDirection: "row", alignItems: "center", gap: 7 },
  duty: { paddingVertical: 7 },
  inner: { paddingLeft: 14 },
});
