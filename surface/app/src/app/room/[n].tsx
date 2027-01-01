import { useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { StyleSheet, View } from "react-native";
import { silentAt, type House, type HouseRead } from "../../../../shared/house";
import { Chart } from "../../components/Chart";
import { NoList, OldList } from "../../components/NoList";
import { Head, Page, useContent } from "../../components/Page";
import { Press } from "../../components/Press";
import { Say } from "../../components/Say";
import { useNow } from "../../data";
import { UNMEASURED, hasMonth, isAir, isPlug, isUnmeasured, outOf, quiet, roomAt, roomHead, say, series, silentLine, tapped, unitLine, unmeasuredLine, usedLine, usual, type Range, type Room, type Shown, type Spot } from "../../house";
import { useHouse } from "../../house-live";
import { useLook } from "../../look";
import { READINGS } from "../../no-list";

// One room: what each thing in it says now, and its last day, week or month as a line. No controls.
export default function RoomPage() {
  const { n, spot } = useLocalSearchParams<{ n: string; spot?: string }>(); // spot: which thing in it was tapped, by its place: its name is never in the address
  const live = useHouse();
  const now = useNow();
  if (!live.body) return <NoList live={live} name="Opening" words={READINGS} testID="room" />;
  const room = roomAt(live.body, n);
  if (!room) return <Page finding="That room isn't on the list" testID="room">{null}</Page>;
  const head = roomHead(live.body, room, now);
  return (
    <Page finding={head.finding} sub={head.sub} testID="room">
      <OldList live={live} body={live.body} now={now} words={READINGS} />
      <Whole key={room.name} h={live.body} room={room} now={now} told={head.sub === UNMEASURED} at={spot && tapped.name !== undefined && room.spots[Number(spot)]?.name === tapped.name ? Number(spot) : -1} />
    </Page>
  );
}

const RANGES: { id: Range; name: string }[] = [
  { id: "day", name: "Last day" },
  { id: "week", name: "Last week" },
  { id: "month", name: "Last month" },
];
const NAMES: Record<Shown, string> = { temp: "Temperature", humid: "Humidity", power: "Power", energy: "Used each day" };

// told: the line at the top already says that the plug here measured nothing.
function Whole({ h, room, now, told, at }: { h: House; room: Room; now: Date; told: boolean; at: number }) {
  const look = useLook();
  const { width, two } = useContent();
  const [range, setRange] = useState<Range>("day");
  const each = two ? Math.floor((width - 56) / 2) : width;
  const ranges = hasMonth(h, room.spots.flatMap((s) => [s.temp, s.humid, s.power, s.energy].flatMap((r) => r ?? [])), now) ? RANGES : RANGES.slice(0, 2);
  const lined = room.spots.some((s) => isAir(s) || (isPlug(s) && !isUnmeasured(s)));
  const several = room.spots.filter((s) => isAir(s) || isPlug(s)).length > 1;
  // The line at the top says what the units do, unless nothing here is from now.
  const units = room.spots.filter((s) => s.unit);
  return (
    <View>
      {quiet(h, now)
        ? units.map((s, i) => (
            <Say key={i} style={styles.unit} testID="unit">
              {`${s.name}: ${unitLine(h, s.unit!, now)}`}
            </Say>
          ))
        : null}
      {lined || room.spots.some(isPlug) ? null : (
        <Say as="quiet" color={look.mute} style={styles.unit}>
          No temperature comes from this room.
        </Say>
      )}
      {lined ? (
        <View role="tablist" style={[styles.tabs, { backgroundColor: look.soft }]}>
          {ranges.map((r) => (
            <Press key={r.id} role="tab" selected={range === r.id} onPress={() => setRange(r.id)} label={r.name} testID={`range-${r.id}`} containerStyle={styles.tab} style={[styles.tabIn, range === r.id && { backgroundColor: look.act }]}>
              <Say as="strong" color={range === r.id ? look.onAct : look.ink}>
                {r.name}
              </Say>
            </Press>
          ))}
        </View>
      ) : null}
      {room.spots.map((s, i) => (isAir(s) || isPlug(s) ? <Lines key={i} h={h} s={s} range={range} now={now} width={each} named={several || s.name !== room.name} told={told} at={i === at} /> : null))}
    </View>
  );
}

function Lines({ h, s, range, now, width, named, told, at }: { at: boolean; h: House; s: Spot; range: Range; now: Date; width: number; named: boolean; told: boolean }) {
  const look = useLook();
  const top = useRef<ComponentRef<typeof View>>(null);
  // Opened from this thing's own tile, the page starts here. On the web a view is its element.
  useEffect(() => {
    const box: unknown = top.current;
    if (at && typeof HTMLElement !== "undefined" && box instanceof HTMLElement) box.scrollIntoView?.({ block: "start" });
  }, [at]);
  const blank = isUnmeasured(s); // its plug has no watts, meter or line to draw; what else is by its name does
  if (blank && told && !named) return null;
  const meter = s.energy && silentAt(h, s.energy, now.getTime()) ? `Meter: ${silentLine(h, s.energy, now)!.toLowerCase()}.` : null;
  const shown: [Shown, HouseRead | undefined][] = [["temp", s.temp], ["humid", s.humid], ["power", blank ? undefined : s.power], ["energy", !blank && range !== "day" ? s.energy : undefined]];
  return (
    <View ref={top} testID={`spot-${s.name}`}>
      {named ? <Head>{s.name}</Head> : null}
      {blank ? <Say style={{ marginTop: named ? 0 : 18 }} testID="blank">{[`${silentLine(h, s.power!, now) ?? unmeasuredLine(s)}.`, meter, UNMEASURED].filter(Boolean).join(" ")}</Say> : null}
      {s.energy && !blank ? (
        <Say style={{ marginTop: named ? 0 : 18 }} testID="used">
          {[meter, usedLine(h, s.energy, now)].filter(Boolean).join(" ")}
        </Say>
      ) : null}
      <View style={styles.lines}>
        {shown.map(([kind, r]) => {
          if (!r) return null;
          const out = outOf(r);
          const said = silentLine(h, r, now) ?? (kind === "energy" || r.val === null ? null : `Now ${say(kind, r.val)}${out ? `, ${out}` : ""}`);
          return (
            <View key={kind} style={{ width }}>
              <Chart s={series(h, r, range, now)} name={NAMES[kind]} now={said} width={width} testID={`chart-${r.k}`} />
              {usual(r) ? (
                <Say as="quiet" color={look.mute}>
                  {usual(r)}
                </Say>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", flexWrap: "wrap", maxWidth: "100%", alignSelf: "flex-start", borderRadius: 14, padding: 4, marginTop: 22 },
  tab: { borderRadius: 11 },
  tabIn: { paddingHorizontal: 14, alignItems: "center", justifyContent: "center", borderRadius: 11 },
  unit: { marginTop: 18 },
  lines: { flexDirection: "row", flexWrap: "wrap", columnGap: 56 },
});
