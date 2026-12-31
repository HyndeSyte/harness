// A big thing's steps: as one bar in a list, and one under the other on its own sheet. Filled is done, yellow is his move,
// dotted is someone else's, and an outline is still to come. Whose move it is comes from the thing, so no two places differ.
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { Step } from "../../../shared/life";
import { type Look, useLook } from "../look";
import { bigOnes, movedLine, nowStep, type One, stepNote, stepSay, turnLine, turnOf } from "../life";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { Say } from "./Say";

// The yellow alone is too pale on white, so it has the outline of a control there.
const paint = (t: One, s: Step, look: Look) => {
  if (s.s === "done") return { backgroundColor: look.area[t.a], borderColor: look.area[t.a] };
  if (s.s === "later") return { borderColor: look.edge };
  const turn = turnOf(t);
  return turn === "his" ? { backgroundColor: look.sun, borderColor: look.dark ? look.sun : look.edge } : { borderColor: look.area[t.a], borderWidth: 2, borderStyle: turn === "waits" ? ("dotted" as const) : ("solid" as const) };
};

function Turn({ t }: { t: One }) {
  const look = useLook();
  const turn = turnOf(t);
  return (
    <View style={[styles.pill, turn === "his" ? { backgroundColor: look.sun, borderColor: look.sun } : turn === "waits" ? { borderColor: look.edge, borderStyle: "dotted" } : { backgroundColor: look.soft, borderColor: look.soft }]}>
      <Say as="small" color={turn === "his" ? look.onSun : look.ink}>
        {turnLine(t)}
      </Say>
    </View>
  );
}

export function BigOnes({ things, today, two, onThing }: { things: readonly One[]; today: string; two?: boolean; onThing: (t: One) => void }) {
  const look = useLook();
  const big = bigOnes(things, today);
  if (!big.length) return null;
  const half = two ? Math.ceil(big.length / 2) : big.length;
  const one = (t: One, i: number) => {
    const now = nowStep(t);
    const next = now ? `Next: ${now.t}` : "Every step is done";
    const moved = turnOf(t) === "waits" ? movedLine(t, today) : null;
    return (
      <Press key={t.k} onPress={() => onThing(t)} label={[t.t, stepSay(t), now && next, moved].filter(Boolean).join(". ")} style={[styles.one, i ? { borderTopWidth: 1, borderColor: look.line } : null]} testID={`big-${t.k}`}>
        <View style={styles.name}>
          <Say as="ask" style={styles.title}>
            {t.t}
          </Say>
          {now ? <Turn t={t} /> : null}
        </View>
        <View style={styles.bar} testID="bar">
          {t.steps!.map((s, n) => (
            <View key={n} style={[styles.part, paint(t, s, look)]} testID={`part-${s.s}`} />
          ))}
        </View>
        <Say as="quiet" color={look.mute}>
          {next}
        </Say>
        {moved ? (
          <Say as="quiet" color={look.mute}>
            {moved}
          </Say>
        ) : null}
      </Press>
    );
  };
  return (
    <View style={styles.big} testID="big">
      <Say as="head" role="heading" aria-level={2}>
        Big projects
      </Say>
      <View style={styles.cols}>
        {[big.slice(0, half), big.slice(half)].map((some, c) => some.length ? <View key={c} style={styles.col}>{some.map(one)}</View> : null)}
      </View>
    </View>
  );
}

// His buttons (`children`) stand under the step that is on. They keep their own place while the steps move round them, so the
// focus and what they say of his last tap aren't lost.
export function Steps({ t, today, children }: { t: One; today: string; children?: ReactNode }) {
  const look = useLook();
  const steps = t.steps!;
  const on = steps.findIndex((s) => s.s === "now");
  const cut = on < 0 ? steps.length : on + 1;
  const row = (s: Step, i: number) => {
    const note = stepNote(s, today);
    const mark = paint(t, s, look);
    const last = i === steps.length - 1;
    return (
      <View key={i} style={styles.row} testID={`step-${i + 1}`}>
        <View style={styles.rail}>
          <View role="img" aria-label={stepSay(t, i)} style={[styles.ring, mark]}>
            {s.s === "done" ? <Icon name="tick" size={14} color={look.bg} /> : s.s === "now" && turnOf(t) === "his" ? <Say as="small" color={look.onSun} aria-hidden style={styles.bang}>!</Say> : null}
          </View>
          {last ? null : <View style={[styles.join, { backgroundColor: look.line }]} />}
        </View>
        <View style={[styles.words, last || i === on ? null : styles.apart]}>
          <Say as={s.s === "now" ? "strong" : "read"} color={s.s === "later" ? look.mute : look.ink}>
            {s.t}
          </Say>
          {note ? (
            <Say as="quiet" color={look.mute}>
              {note}
            </Say>
          ) : null}
        </View>
      </View>
    );
  };
  return (
    <View style={styles.steps} testID="steps">
      {steps.slice(0, cut).map(row)}
      <View key="acts" style={styles.row}>
        <View style={on < 0 ? null : styles.rail}>{on < 0 || on === steps.length - 1 ? null : <View style={[styles.join, { backgroundColor: look.line }]} />}</View>
        <View style={[styles.words, styles.acts]}>{children}</View>
      </View>
      {steps.slice(cut).map((s, i) => row(s, cut + i))}
    </View>
  );
}

const styles = StyleSheet.create({
  big: { paddingTop: 18 },
  cols: { flexDirection: "row", alignItems: "flex-start", gap: 56 },
  col: { flex: 1, minWidth: 0 },
  one: { paddingVertical: 14, gap: 8 },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 6 },
  title: { flexGrow: 1, flexShrink: 1 }, // the label goes under a name it doesn't fit beside
  words: { flex: 1, minWidth: 0 },
  pill: { borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 1, maxWidth: "100%" },
  bar: { flexDirection: "row", gap: 4 },
  part: { flex: 1, height: 9, borderRadius: 5, borderWidth: 1.5 },
  steps: { marginTop: 18 },
  row: { flexDirection: "row", gap: 12 },
  rail: { width: 24, alignItems: "center" },
  ring: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  bang: { fontWeight: "700" },
  join: { width: 2, flex: 1, minHeight: 10 },
  apart: { paddingBottom: 14 },
  acts: { paddingBottom: 16 },
});
