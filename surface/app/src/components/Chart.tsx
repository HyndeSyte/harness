// A line over a day or a week, drawn by hand: a gap is left open, a touch says the value there, and every value is in a
// list under it for whoever can't touch the line. The drawing itself is hidden from readers: the sentence says it.
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";
import { drawn, nearest, noValue, say, spoken, values, type Series } from "../house";
import { thin, useLook } from "../look";
import { OpenRow } from "./Page";
import { Say } from "./Say";

const HEIGHT = 132;
const SIDE = 74; // the two ends of the scale stand beside the line, never over it
const quiet = Platform.OS === "web" ? { "aria-hidden": true } : { accessibilityElementsHidden: true };

// now: what it says at this moment, or that it is silent, in the corner until a touch asks for another time.
export function Chart({ s, name, now, width, testID }: { s: Series; name: string; now: string | null; width: number; testID: string }) {
  const look = useLook();
  const [at, setAt] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const w = width - SIDE;
  const d = drawn(s, w, HEIGHT);
  const color = look.area.home;
  const p = at === null ? null : s.points[at];
  const none = s.points.every((x) => x.v === null);
  const touch = (e: { nativeEvent: { locationX: number } }) => setAt(nearest(s, e.nativeEvent.locationX, w));
  return (
    <View style={styles.chart} testID={testID}>
      <View style={styles.top}>
        <Say as="strong" role="heading" aria-level={3}>
          {name}
        </Say>
        {p || now ? (
          <Say as="quiet" color={look.mute} testID={`${testID}-at`}>
            {!p ? now : `${p.name}: ${p.v === null ? noValue(s).toLowerCase() : p.low !== p.high ? `${say(s.kind, p.low!)} to ${say(s.kind, p.high!)}` : say(s.kind, p.v)}`}
          </Say>
        ) : null}
      </View>
      {none ? null : (
        <View {...quiet} testID={`${testID}-line`}>
          <View onStartShouldSetResponder={() => true} onResponderGrant={touch} onResponderMove={touch} style={{ height: HEIGHT, width: w }} testID={`${testID}-touch`}>
            <View style={styles.through}>
              <Svg width={w} height={HEIGHT}>
                <Line x1={0} x2={w} y1={d.y(d.top)} y2={d.y(d.top)} stroke={look.line} strokeWidth={1} />
                <Line x1={0} x2={w} y1={d.y(d.bottom)} y2={d.y(d.bottom)} stroke={look.line} strokeWidth={1} />
                {d.band.map((b) => (
                  <Path key={b} d={b} fill={thin(color, look.bg, 0.22)} />
                ))}
                {d.runs.map((r) => (
                  <Path key={r} d={r} fill="none" stroke={color} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" />
                ))}
                {d.dots.map(([x, y]) => (
                  <Circle key={x} cx={x} cy={y} r={3.6} fill={color} />
                ))}
                {at === null ? null : <Line x1={d.x(at)} x2={d.x(at)} y1={0} y2={HEIGHT} stroke={look.edge} strokeWidth={1.5} />}
                {at === null || p?.v == null ? null : <Circle cx={d.x(at)} cy={d.y(p.v)} r={5.5} fill={look.ink} />}
              </Svg>
              <Say as="small" color={look.mute} style={[styles.scale, { left: w + 8, top: -4 }]}>
                {say(s.kind, d.top)}
              </Say>
              <Say as="small" color={look.mute} style={[styles.scale, { left: w + 8, bottom: -4 }]}>
                {say(s.kind, d.bottom)}
              </Say>
            </View>
          </View>
          <View style={[styles.ends, { width: w }]}>
            {s.ends.map((e, i) => (
              <Say key={i} as="small" color={look.mute}>
                {e}
              </Say>
            ))}
          </View>
        </View>
      )}
      <Say as="quiet" style={{ marginTop: 6 }} testID={`${testID}-said`}>
        {spoken(s)}
      </Say>
      {none ? null : (
        <OpenRow name={s.range === "day" ? "Hour by hour" : "Day by day"} line={open ? "Hide" : "Show"} label={`${name}, ${s.range === "day" ? "hour by hour" : "day by day"}`} expanded={open} last onPress={() => setOpen(!open)} testID={`${testID}-all`} />
      )}
      {open && !none ? (
        <View role="list" testID={`${testID}-values`}>
          {values(s).map((v) => (
            <View key={v.name} role="listitem" style={[styles.value, { borderColor: look.line }]}>
              <Say as="quiet" color={look.mute}>
                {v.name}
              </Say>
              <Say as="quiet">{v.value}</Say>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

// The last day of one reading as a line with no words, for a tile that says the rest.
export function Trace({ s, width }: { s: Series; width: number }) {
  const look = useLook();
  const d = drawn(s, width, 34);
  return (
    <View {...quiet} style={{ height: 34, marginTop: 6 }}>
      <Svg width={width} height={34}>
        {d.runs.map((r) => (
          <Path key={r} d={r} fill="none" stroke={look.area.home} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {d.dots.map(([x, y]) => (
          <Circle key={x} cx={x} cy={y} r={2.4} fill={look.area.home} />
        ))}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  chart: { marginTop: 18 },
  top: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 12, marginBottom: 6, minHeight: 23 },
  through: { pointerEvents: "none" },
  scale: { position: "absolute" },
  ends: { flexDirection: "row", justifyContent: "space-between", marginTop: 4 },
  value: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 7, borderBottomWidth: 1 },
});
