import { useRouter } from "expo-router";
import { useContext } from "react";
import { StyleSheet, View } from "react-native";
import { silentAt, type House as Readings, type HouseRead } from "../../../shared/house";
import { todayAt } from "../calendar";
import { Trace } from "../components/Chart";
import { Soon } from "../components/Coming";
import { Row } from "../components/Lane";
import { LockedRows } from "../components/Lock";
import { NoList, OldList } from "../components/NoList";
import { MoneyFirst } from "../components/Money";
import { Head, OpenRow, Page, useContent } from "../components/Page";
import { Press } from "../components/Press";
import { Say } from "../components/Say";
import { FontScale } from "../components/Text";
import { useNow } from "../data";
import { useGoThing } from "../go";
import { houseHead, isUnmeasured, offOf, outOf, plugs, rooms, say, series, silentLine, tiles, unitLine, unmeasuredLine, usual, tapped, type Room, type Shown, type Spot, type Tile } from "../house";
import { useHouse } from "../house-live";
import { dangerLine, firstFew, lanes } from "../life";
import { isShut } from "../sums";
import { useThings } from "../life-now";
import { useLook } from "../look";
import type { Job } from "../sums";
import { READINGS } from "../no-list";
import { yearly } from "../part";

// Money and home. The home side: the one finding, what is off, every room and plug at a glance, then what is open at home.
// It shows and never controls. Money comes first and has no number here: it opens its own part.
export default function House() {
  const live = useHouse();
  const now = useNow();
  if (!live.body)
    return (
      <NoList live={live} name="Money and home" words={READINGS} testID="house">
        <First />
        <Open />
      </NoList>
    );
  const head = houseHead(live.body, now);
  return (
    <Page finding={head.finding} sub={head.sub} testID="house">
      <OldList live={live} body={live.body} now={now} words={READINGS} />
      <First />
      {live.body.reads.length ? <Glance h={live.body} now={now} /> : null}
      <Open />
    </Page>
  );
}

const GAP = 10;
function Glance({ h, now }: { h: Readings; now: Date }) {
  const look = useLook();
  const router = useRouter();
  const { width } = useContent();
  const all = rooms(h);
  const off = offOf(h, now, all);
  const measured = plugs(all);
  const across = Math.max(2, Math.floor((width + GAP) / (210 + GAP)));
  const each = Math.floor((width - GAP * (across - 1)) / across);
  // A thing further down its room's page opens the page there. The address never has its name.
  const go = (room: Room, spot: Spot) => {
    const i = room.spots.indexOf(spot);
    tapped.name = spot.name;
    router.push(i > 0 ? `/room/${room.n}?spot=${i}` : `/room/${room.n}`);
  };
  return (
    <View>
      {off.length ? (
        <View testID="off">
          <Head>What is off</Head>
          {off.map((o, i) => (
            <OpenRow key={i} name={o.name} under={o.line} last={i === off.length - 1} onPress={() => go(o.room, o.spot)} testID={`off-${i}`} />
          ))}
        </View>
      ) : null}
      <Head>Rooms</Head>
      <View style={styles.tiles}>
        {tiles(all).map((t, i) => (
          <RoomTile key={i} t={t} h={h} now={now} width={each} onPress={() => go(t.room, t.spot)} />
        ))}
      </View>
      {measured.length ? (
        <View testID="plugs">
          <Head>Measured plugs</Head>
          {measured.map(({ room, spot }, i) => {
            const r = spot.power ?? spot.energy!;
            const silent = silentLine(h, r, now);
            return <OpenRow key={i} name={spot.name} under={room.name === spot.name ? null : room.name} line={silent ?? (isUnmeasured(spot) ? `${unmeasuredLine(spot)}, on or off not known` : spot.power ? say("power", r.val!) : "Its meter only")} last={i === measured.length - 1} onPress={() => go(room, spot)} testID={`plug-${i}`} />;
          })}
        </View>
      ) : null}
      <Say as="quiet" color={look.mute} style={styles.note} testID="blind">
        {`No reading comes here for a leak, smoke, a door, a circuit or the freezer.${h.reads.some(usual) ? "" : " No reading has a usual range set, so nothing is called too warm or too damp."}`}
      </Say>
    </View>
  );
}

function RoomTile({ t, h, now, width, onPress }: { t: Tile; h: Readings; now: Date; width: number; onPress: () => void }) {
  const look = useLook();
  const tall = 100 * useContext(FontScale) + 68; // a name, its number and two lines, then the line drawn under them: one with less is as tall
  const { temp, humid } = t.spot;
  const speaks = (r?: HouseRead) => (r && !silentAt(h, r, now.getTime()) ? r : null);
  const [warm, damp] = [speaks(temp), speaks(humid)];
  const number = (r: HouseRead | null, kind: Shown) => (r && r.val !== null ? say(kind, r.val) : null);
  const main = number(warm, "temp") ?? number(damp, "humid");
  const side = warm ? (damp ? `${number(damp, "humid")} humidity` : null) : damp ? "humidity" : null;
  const gone = [temp, humid].filter((r) => r !== undefined && !speaks(r));
  // Both halves silent is one fact, said once; one half alone is named.
  const silent = gone.length ? main ? `${gone[0] === temp ? "Temperature" : "Humidity"}: ${silentLine(h, gone[0]!, now)!.replace(/^./, (c) => c.toLowerCase())}` : silentLine(h, gone[0]!, now) : null;
  // "Off" or "Resting" alone could be the room, under its name and its temperature.
  const units = t.units.map((u) => {
    const line = unitLine(h, u.unit!, now);
    return t.units.length > 1 && u.name !== t.spot.name ? `${u.name}: ${line}` : (temp || humid) && /^(Off|Resting)\b/.test(line) ? `Unit ${line.replace(/^./, (c) => c.toLowerCase())}` : line;
  });
  const said = [side, ...[warm, damp].map((r) => r && outOf(r)).map((o) => o && o[0].toUpperCase() + o.slice(1)), silent, ...units].filter((l) => !!l);
  // The unit and the room last heard at one time is said once too.
  const lines = [...new Set(said)];
  const trace = temp ?? humid;
  const where = t.room.name === t.spot.name || !(temp || humid) ? null : t.room.name;
  return (
    <Press onPress={onPress} label={[t.spot.name, where, main, ...lines].filter(Boolean).join(", ")} testID={`tile-${t.spot.name}`} containerStyle={{ width, borderRadius: 16 }} style={[styles.tile, { minHeight: tall, backgroundColor: look.soft }]}>
      <Say as="strong">{t.spot.name}</Say>
      {where ? (
        <Say as="small" color={look.mute}>
          {where}
        </Say>
      ) : null}
      {main ? <Say as="finding">{main}</Say> : null}
      {lines.map((l, i) => (
        <Say key={i} as="quiet" color={look.mute}>
          {l}
        </Say>
      ))}
      {trace ? (
        <View style={styles.drawn}>
          <Trace s={series(h, trace, "day", now)} width={width - 28} />
        </View>
      ) : null}
    </Press>
  );
}

function First() {
  const now = useNow();
  const router = useRouter();
  const { live } = useThings();
  return <MoneyFirst body={live.body} today={live.body ? todayAt(live.body, now) : ""} onPress={() => router.push("/part/money")} />;
}

const FEW = 3;
// What is open at home, from his list, and the way to the two parts. It is here whether or not a reading ever came.
function Open() {
  const now = useNow();
  const router = useRouter();
  const goThing = useGoThing();
  const { live, things } = useThings();
  const today = live.body ? todayAt(live.body, now) : null;
  const home = live.body && things && today ? lanes(things, live.body.duties, today).find((l) => l.a === "home") : null;
  const some = firstFew(home?.his ?? [], FEW, dangerLine);
  const more = home ? home.his.length - some.length : 0;
  const jobs: readonly Job[] = home?.duties.filter((d) => d.day) ?? [];
  const upkeep = today ? yearly(jobs, today) : [];
  return (
    <View testID="open">
      <Head>{some.length ? "Open at home" : "More"}</Head>
      {live.body ? <OldList live={live} body={live.body} now={now} /> : null}
      {today ? some.map((t) => <Row key={t.k} t={t} today={today} onThing={goThing} />) : null}
      <OpenRow name="All of home" under={more ? `${more} more of yours, and what is set aside` : "What is open and what is set aside, cars and gear too"} last onPress={() => router.push("/part/home")} testID="has-home" />
      <LockedRows n={some.filter(isShut).length} />
      <Soon name="Once a year" list={upkeep} testID="upkeep" />
    </View>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  tile: { flexGrow: 1, borderRadius: 16, padding: 14 },
  drawn: { marginTop: "auto" },
  note: { marginTop: 18 },
});
