// His day as one slim band: morning to night, work as haze, each thing at its time, and now. A tap opens the day.
import { useContext, useId } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import type { Day } from "../calendar";
import { usePageWidth } from "../frame";
import { day as light } from "../look";
import { PILL, STRIP, stripOf } from "../today";
import { Press } from "./Press";
import { Say } from "./Say";
import { FontScale } from "./Text";

// The light of a day, only as a ground: no sunrise is claimed.
const SKY = [
  ["0", "#e8915c"],
  ["0.12", "#5a9cc9"],
  ["0.6", "#3f86ba"],
  ["0.8", "#c9694a"],
  ["1", "#1b2f5b"],
] as const;

export function DayStrip({ day, now, onPress }: { day: Day; now: Date; onPress: () => void }) {
  const width = usePageWidth();
  const scale = Math.min(useContext(FontScale), 1.4);
  // Its own name for its colours: the menu opens a second Today over the first, and a name both had would mean the hidden one's.
  const sky = `day-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const s = stripOf(day, now, width, scale);
  if (!s) return null;
  const top = (STRIP - PILL) / 2;
  return (
    <Press onPress={onPress} label={s.spoken} hint="Opens the day" testID="strip" style={{ height: STRIP, width }}>
      <View style={StyleSheet.absoluteFill}>
        <Svg width={width} height={STRIP}>
          <Defs>
            <LinearGradient id={sky} x1="0" y1="0" x2="1" y2="0">
              {SKY.map(([at, c]) => (
                <Stop key={at} offset={at} stopColor={c} />
              ))}
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width={width} height={STRIP} fill={`url(#${sky})`} />
        </Svg>
      </View>
      {s.works.map((w) => (
        <View key={w.x} style={[styles.haze, { left: w.x, width: w.w, top }]} testID="strip-work">
          {w.w > 70 * scale ? (
            <Say as="small" color={light.ink} numberOfLines={1}>
              Work
            </Say>
          ) : null}
        </View>
      ))}
      {s.now === null ? null : <View style={[styles.now, { left: s.now - 1.5, backgroundColor: light.sun }]} testID="strip-now" />}
      {s.marks.map((m) =>
        m.label ? (
          <View key={m.k} style={[styles.pill, { left: m.x, width: m.w, top, backgroundColor: m.past ? "#d3dee9" : "#ffffff" }]} testID={`strip-${m.k}`}>
            <Say as="small" color={light.ink} numberOfLines={1} style={{ fontWeight: "600" }}>
              {m.label}
            </Say>
          </View>
        ) : (
          <View key={m.k} style={[styles.dot, { left: m.x }]} testID={`strip-${m.k}`} />
        ),
      )}
    </Press>
  );
}

const styles = StyleSheet.create({
  haze: { position: "absolute", height: PILL, borderRadius: PILL / 2, backgroundColor: "rgba(255,255,255,0.62)", alignItems: "flex-end", justifyContent: "center", paddingRight: 12 },
  pill: { position: "absolute", height: PILL, borderRadius: PILL / 2, alignItems: "center", justifyContent: "center" },
  dot: { position: "absolute", top: STRIP - 9, width: 6, height: 6, borderRadius: 3, backgroundColor: "#ffffff" },
  now: { position: "absolute", top: 0, bottom: 0, width: 3 },
});
