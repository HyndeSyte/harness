// The two pictures of the Plan page, drawn by hand to the width they get: the seven days with the places in them, and the
// weeks ahead as one strip. Every colour has its word in the key, and a place that isn't sure is hatched, never only paler.
// The drawings are hidden from readers: each day's own button and the lines under the pictures say the same.
import { Platform, StyleSheet, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { monthShort, weekday } from "../calendar";
import { useLook } from "../look";
import { CLEAR, CLOSE, DAWN, span, type PlanDay, type WeekAhead } from "../plan";
import { Arrow, ARROW } from "./Arrow";
import { Press } from "./Press";
import { Say } from "./Say";

const quiet = Platform.OS === "web" ? { "aria-hidden": true } : { accessibilityElementsHidden: true };
const NAME = 44;
const TALL = 34;

// Slanting lines in a box, each cut where the box ends.
export function hatch(x: number, y: number, w: number, h: number, step = 7): string {
  const out: string[] = [];
  for (let at = step / 2; at < w + h; at += step) {
    const [a, b] = [Math.max(0, at - h), Math.min(at, w)];
    out.push(`M${x + a} ${y + at - a}L${x + b} ${y + at - b}`);
  }
  return out.join("");
}

const hours = (n: number) => (n === 1 ? "1 hour" : `${n} hours`);
// loose: something that may be in the way isn't known, so a place only looks clear.
export function WeekPlaces({ week, loose, width, shown, onDay }: { week: readonly PlanDay[]; loose: boolean; width: number; shown: string | null; onDay: (day: string) => void }) {
  const look = useLook();
  const w = width - NAME - ARROW;
  return (
    <View testID="week">
      <View {...quiet} style={styles.hours}>
        {([[6, "6 AM"], [12, "noon"], [18, "6 PM"]] as const).map(([h, name]) => (
          <Say key={h} as="small" color={look.mute} style={{ position: "absolute", left: NAME + ((h - DAWN) / (CLOSE - DAWN)) * w }}>
            {name}
          </Say>
        ))}
      </View>
      {week.map(({ day, busy, slots, view }) => {
        const [a, z] = view;
        const x = (ms: number) => ((Math.min(Math.max(ms, a), z) - a) / (z - a)) * w;
        const box = (from: number, to: number) => ({ x: x(from), y: 3, width: Math.max(0, x(to) - x(from) - 1), height: TALL - 6 });
        const said = slots.length ? slots.map((s) => `${span(s)}${s.why ? " might work" : ""}`).join(", ") : "no place that long";
        const on = shown === day.day;
        return (
          <Press key={day.day} onPress={() => onDay(day.day)} expanded={on} label={`${weekday(day.day)}: ${said}`} testID={`day-${day.day}`} style={[styles.day, { borderColor: look.line, backgroundColor: on ? look.soft : look.bg }]}>
            <Say as={on ? "strong" : "quiet"} style={{ width: NAME, paddingLeft: 4 }}>
              {weekday(day.day, "short")}
            </Say>
            <View {...quiet} style={{ width: w, height: TALL }}>
              <Svg width={w} height={TALL}>
                {[...busy.filter((b) => b.work), ...busy.filter((b) => !b.work)].map((b, i) => (
                  <Rect key={i} {...box(b.from, b.to)} rx={3} fill={b.work ? look.area.work : look.area.family} />
                ))}
                {slots.map((s) => {
                  const b = box(s.from, s.to);
                  return s.why ? (
                    <Path key={s.from} d={`${hatch(b.x, b.y, b.width, b.height)}M${b.x} ${b.y}h${b.width}v${b.height}h${-b.width}Z`} fill="none" stroke={look.dark ? look.sun : look.area.home} strokeWidth={1.2} />
                  ) : (
                    <Rect key={s.from} {...b} rx={3} fill={look.sun} stroke={look.dark ? look.sun : look.area.home} strokeWidth={1.2} />
                  );
                })}
              </Svg>
              {slots.map((s) =>
                s.why ? null : (
                  <Say key={s.from} as="small" color={look.onSun} style={[styles.size, { left: x(s.from) + 8 }]}>
                    {hours(Math.floor((s.to - s.from) / 1_800_000) / 2)}
                  </Say>
                ),
              )}
            </View>
            <Arrow open={on} />
          </Press>
        );
      })}
      <View style={styles.key} testID="key">
        <Keyed name={loose ? `looks ${CLEAR}` : CLEAR} fill={look.sun} edge={look.dark ? look.sun : look.area.home} />
        <Keyed name="might work" edge={look.dark ? look.sun : look.area.home} slant />
        <Keyed name="yours" fill={look.area.family} />
        <Keyed name="work calendar" fill={look.area.work} />
      </View>
    </View>
  );
}

function Keyed({ name, fill = "none", edge = "none", slant, turned }: { name: string; fill?: string; edge?: string; slant?: boolean; turned?: "last" | "back" }) {
  const look = useLook();
  return (
    <View style={styles.keyed}>
      <View {...quiet}>
        <Svg width={16} height={16}>
          {turned ? <Path d={mark(turned, 8, 8)} fill={turned === "last" ? look.ink : "none"} stroke={look.ink} strokeWidth={1.5} /> : <Rect x={1} y={1} width={14} height={14} rx={3} fill={fill} stroke={edge} strokeWidth={1.2} />}
          {slant ? <Path d={hatch(1, 1, 14, 14, 5)} stroke={edge} strokeWidth={1.2} /> : null}
        </Svg>
      </View>
      <Say as="quiet" color={look.mute}>
        {name}
      </Say>
    </View>
  );
}

// A last day is a solid diamond, a day something comes back is an open ring.
const mark = (kind: "last" | "back", x: number, y: number) => (kind === "last" ? `M${x} ${y - 5}l5 5l-5 5l-5 -5Z` : `M${x - 4} ${y}a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z`);
const HIGH = 66;
const TOP = 32; // room for the two marks over a day

export function Strip({ weeks, width }: { weeks: readonly WeekAhead[]; width: number }) {
  const look = useLook();
  const all = weeks.flatMap((w) => w.each);
  const most = Math.max(6, ...all.map((d) => d.own + d.work));
  const gap = 8;
  const each = (width - gap * (weeks.length - 1)) / all.length;
  const x = (i: number) => i * each + Math.floor(i / 7) * gap;
  const tall = (h: number) => (h / most) * HIGH;
  const foot = TOP + HIGH;
  return (
    <View testID="strip">
      <View {...quiet}>
        <Svg width={width} height={foot + 1}>
          {all.map((d, i) => (
            <Rect key={`w${d.day}`} x={x(i) + 0.75} y={foot - tall(d.work)} width={Math.max(1, each - 1.5)} height={tall(d.work)} fill={look.area.work} />
          ))}
          {all.map((d, i) => (
            <Rect key={d.day} x={x(i) + 0.75} y={foot - tall(d.work + d.own)} width={Math.max(1, each - 1.5)} height={tall(d.own)} fill={look.area.family} />
          ))}
          {weeks.map((w, i) => (
            <Rect key={w.from} x={x(i * 7)} y={foot} width={each * 7} height={1} fill={look.edge} />
          ))}
          {all.map((d, i) => (d.last ? <Path key={`l${d.day}`} d={mark("last", x(i) + each / 2, 7)} fill={look.ink} stroke={look.ink} strokeWidth={1} /> : null))}
          {all.map((d, i) => (d.back ? <Path key={`b${d.day}`} d={mark("back", x(i) + each / 2, 21)} fill="none" stroke={look.ink} strokeWidth={1.5} /> : null))}
        </Svg>
        <View style={{ height: 22 }}>
          {weeks.map((w, i) => (
            <Say key={w.from} as="small" color={look.mute} style={[styles.under, { left: x(i * 7) }]}>
              {`${width > 300 && (i === 0 || w.from.slice(5, 7) !== weeks[i - 1].from.slice(5, 7)) ? `${monthShort(w.from)} ` : ""}${Number(w.from.slice(8))}`}
            </Say>
          ))}
        </View>
      </View>
      <View style={styles.key}>
        <Keyed name="yours" fill={look.area.family} />
        <Keyed name="work calendar" fill={look.area.work} />
        <Keyed name="due" turned="last" />
        <Keyed name="comes back" turned="back" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hours: { height: 20, marginTop: 16 },
  day: { flexDirection: "row", alignItems: "center", minHeight: 44, borderBottomWidth: 1 },
  size: { position: "absolute", top: 8 },
  under: { position: "absolute", top: 4 },
  key: { flexDirection: "row", flexWrap: "wrap", columnGap: 8, rowGap: 6, marginTop: 12 },
  keyed: { flexDirection: "row", alignItems: "center", gap: 4 },
});
