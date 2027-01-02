// A big thing's steps: as one bar in a list, and one under the other on its own sheet. Filled is done, yellow is his move,
// dotted is someone else's, and an outline is still to come, or no one's now. Whose move it is comes from the thing, so no two places differ;
// home has settled it by then (whoOf in surface/shared/life.ts). The step that is on may be someone else's while his own next step is another (stepTurn).
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { saysSame, type Step } from "../../../shared/life";
import { day, type Look, useLook } from "../look";
import { bigOnes, movedLine, nextOwn, nextSay, type One, placeSay, SHORT, stepNote, stepSay, stepTurn, type Turn as Whose, turnLine, turnOf } from "../life";
import { Arrow } from "./Arrow";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { Say } from "./Say";

// Home's gold in the dark is too near the yellow of his move, which stands right beside it here and nowhere else.
const tone = (t: One, look: Look) => (t.a === "home" ? day.area.home : look.area[t.a]);
// The yellow alone is too pale on white, so it has the outline of a control there.
const his = (look: Look) => ({ backgroundColor: look.sun, borderColor: look.dark ? look.sun : look.edge });
const paint = (t: One, s: Step, look: Look, today: string) => {
  const color = tone(t, look), turn = stepTurn(t, today);
  if (s.s === "done") return { backgroundColor: color, borderColor: color };
  if (s.s === "later" || turn === "still") return { borderColor: look.edge };
  return turn === "his" ? his(look) : { borderColor: color, borderWidth: 2, borderStyle: turn === "waits" ? ("dotted" as const) : ("solid" as const) };
};

export function Turn({ t, today, turn = turnOf(t, today), mute }: { t: One; today: string; turn?: Whose; mute?: boolean }) {
  const look = useLook();
  return (
    <View style={[styles.pill, turn === "his" ? his(look) : { borderColor: look.edge, borderStyle: turn === "waits" ? "dotted" : "solid" }]} aria-hidden={mute} testID="turn">
      <Say as="small" color={turn === "his" ? look.onSun : look.ink}>
        {turnLine(t, today, turn)}
      </Say>
    </View>
  );
}

// as: one of them alone, in the place of a row that needs him, with that row's words and lines.
export function BigOnes({ things, today, two, onThing, as }: { things: readonly One[]; today: string; two?: boolean; onThing: (t: One) => void; as?: { id: string; name: string; under: string; end: boolean } }) {
  const look = useLook();
  const big = as ? things : bigOnes(things, today);
  if (!big.length) return null;
  const half = two ? Math.ceil(big.length / 2) : big.length;
  const one = (t: One, i: number) => {
    const next = nextSay(t, today), of = stepTurn(t, today);
    // His own part, when nothing else here says it.
    const mine = t.mine && !t.choice && !saysSame(t.mine, next?.replace("Next: ", "")) ? (t.mine === SHORT ? SHORT : `Your part: ${t.mine}`) : null;
    // Where his move is another than the step that is on, each is said beside its own words, in sight and heard.
    const split = of !== turnOf(t, today), apart = split && nextOwn(t, today);
    const moved = turnOf(t, today) === "waits" ? movedLine(t, today) : null;
    return (
      <Press key={t.k} onPress={() => onThing(t)} label={[as?.name ?? t.t, as?.under, stepSay(t, today), split ? turnLine(t, today) : null, mine, next, moved].filter(Boolean).join(". ")} style={[styles.one, { borderColor: look.line, borderTopWidth: i ? 1 : 0, borderBottomWidth: as && !as.end ? 1 : 0 }]} testID={as?.id ?? `big-${t.k}`}>
        <View style={styles.says}>
        <View style={styles.name}>
          <Say as="ask" style={styles.title}>
            {as?.name ?? t.t}
          </Say>
          {apart ? null : <Turn t={t} today={today} />}
        </View>
        <View style={styles.where}>
          {t.steps ? (
            <View style={styles.bar} testID="bar">
              {t.steps.map((s, n) => (
                <View key={n} style={[styles.part, paint(t, s, look, today)]} testID={`part-${s.s}`} />
              ))}
            </View>
          ) : null}
          <Say as="small" color={look.mute} style={styles.shrink} testID="place">
            {split ? `${placeSay(t)}. ${turnLine(t, today, of)}` : placeSay(t)}
          </Say>
        </View>
        {as?.under ? (
          <Say as="quiet" color={look.mute}>
            {as.under}
          </Say>
        ) : null}
        {mine ? (
          <Say as="quiet" color={look.mute}>
            {mine}
          </Say>
        ) : null}
        {next ? (
          <View style={styles.name}>
            <Say as="quiet" color={look.mute} style={styles.title}>
              {next}
            </Say>
            {apart ? <Turn t={t} today={today} /> : null}
          </View>
        ) : null}
        {moved ? (
          <Say as="quiet" color={look.mute}>
            {moved}
          </Say>
        ) : null}
        </View>
        <Arrow />
      </Press>
    );
  };
  if (as) return one(big[0], 0);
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

// His buttons (`children`) stand under the step that is on, and what ends the whole thing (`after`) under them all. They keep their own place while the steps move round them, so the
// focus and what they say of his last tap aren't lost.
export function Steps({ t, today, children, after }: { t: One; today: string; children?: ReactNode; after?: ReactNode }) {
  const look = useLook();
  const steps = t.steps!, turn = stepTurn(t, today);
  const on = steps.findIndex((s) => s.s === "now");
  const cut = on < 0 ? steps.length : on + 1;
  const row = (s: Step, i: number) => {
    const note = stepNote(s, !!t.end, today);
    const mark = paint(t, s, look, today);
    const last = i === steps.length - 1;
    return (
      <View key={i} style={styles.row} testID={`step-${i + 1}`}>
        <View style={styles.rail}>
          <View role="img" aria-label={stepSay(t, today, i)} style={[styles.ring, mark]}>
            {s.s === "done" ? <Icon name="tick" size={14} color={look.bg} /> : s.s === "now" && turn === "his" ? <Say as="small" color={look.onSun} aria-hidden style={styles.bang}>!</Say> : null}
          </View>
          {last ? null : <View style={[styles.join, { backgroundColor: look.edge }]} testID="join" />}
        </View>
        <View style={[styles.words, last || i === on ? null : styles.apart]}>
          <View style={styles.name}>
            <Say as={s.s === "now" && !t.end ? "strong" : "read"} color={s.s === "later" ? look.mute : look.ink} style={styles.title}>
              {s.t}
            </Say>
            {s.s === "now" && turn !== "still" ? <Turn t={t} today={today} turn={turn} mute /> : null}
          </View>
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
    <View style={styles.steps}>
      <Say as="small" color={look.mute} style={styles.place} testID="steps-place">
        {placeSay(t)}
      </Say>
      <View testID="steps">
        {steps.slice(0, cut).map(row)}
        <View key="acts" style={styles.row}>
          <View style={on < 0 ? null : styles.rail}>{on < 0 || on === steps.length - 1 ? null : <View style={[styles.join, { backgroundColor: look.edge }]} testID="join" />}</View>
          <View style={[styles.words, styles.acts]}>{children}</View>
        </View>
        {steps.slice(cut).map((s, i) => row(s, cut + i))}
      </View>
      {after}
    </View>
  );
}

const styles = StyleSheet.create({
  big: { paddingTop: 18 },
  cols: { flexDirection: "row", alignItems: "flex-start", gap: 56 },
  col: { flex: 1, minWidth: 0 },
  one: { flexDirection: "row", paddingVertical: 14 },
  says: { flex: 1, minWidth: 0, gap: 8 },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 6 },
  title: { flexGrow: 1, flexShrink: 1 }, // the label goes under a name it doesn't fit beside
  words: { flex: 1, minWidth: 0 },
  pill: { borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 1, maxWidth: "100%" },
  where: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6 },
  bar: { flexGrow: 1, flexShrink: 1, flexBasis: 120, flexDirection: "row", gap: 4 }, // words too long to stand beside it go under it
  shrink: { flexShrink: 1 },
  part: { flex: 1, height: 9, borderRadius: 5, borderWidth: 1.5 },
  steps: { marginTop: 18 },
  place: { marginBottom: 10 },
  row: { flexDirection: "row", gap: 12 },
  rail: { width: 24, alignItems: "center" },
  ring: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  bang: { fontWeight: "700" },
  join: { width: 2, flex: 1, minHeight: 10 },
  apart: { paddingBottom: 14 },
  acts: { paddingBottom: 16 },
});
