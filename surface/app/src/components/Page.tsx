// A page in the new look: the sky band with the one finding in it and Cain's mark, a picture under it when the page has
// one, then the rest on the plain ground.
import { useContext, type ReactNode, type Ref } from "react";
import { ScrollView, StyleSheet, View, type HostInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PAGE, Rail, usePageWidth } from "../frame";
import { useLook } from "../look";
import { Arrow } from "./Arrow";
import { BackLink } from "./Back";
import { CornerMark } from "./Frame";
import { Press } from "./Press";
import { Say } from "./Say";

// Side by side from here: what needs him on the left, the rest on the right.
export const TWO_AT = 860;

export function Page({ finding, sub, act, picture, children, testID }: { finding: string; sub?: string | null; act?: ReactNode; picture?: ReactNode; children: ReactNode; testID?: string }) {
  const look = useLook();
  const insets = useSafeAreaInsets();
  const wide = useContext(Rail) > 0;
  const side = { paddingLeft: Math.max(wide ? 32 : 18, insets.left), paddingRight: Math.max(wide ? 32 : 18, insets.right) };
  return (
    <View style={{ flex: 1, backgroundColor: look.bg }} testID={testID}>
      <ScrollView contentContainerStyle={{ paddingBottom: 96 + insets.bottom }}>
        <View style={{ backgroundColor: look.sky, paddingTop: insets.top }}>
          <View style={[styles.wrap, side, styles.head]}>
            <View style={{ flex: 1 }}>
              <BackLink />
              <Say as={wide ? "findingWide" : "finding"} color={look.onSky} role="heading" aria-level={1} testID="finding">
                {finding}
              </Say>
              {sub ? (
                <Say as="quiet" color={look.muteSky} style={{ marginTop: 8 }} testID="finding-sub">
                  {sub}
                </Say>
              ) : null}
              {act}
            </View>
            {wide ? null : (
              <View style={{ alignSelf: "flex-start" }}>
                <CornerMark sky />
              </View>
            )}
          </View>
        </View>
        {picture}
        <View style={[styles.wrap, side]}>{children}</View>
      </ScrollView>
    </View>
  );
}

// small: when it was true, in small type beside it and part of its name.
export function Head({ children, small, testID }: { children: ReactNode; small?: string | null; testID?: string }) {
  const look = useLook();
  return (
    <Say as="head" role="heading" aria-level={2} style={{ marginTop: 26, marginBottom: 8 }} testID={testID}>
      {children}
      {small ? (
        <Say as="small" color={look.mute}>
          {` ${small}`}
        </Say>
      ) : null}
    </Say>
  );
}

// A short row: a name, a few words after it, or under it when both don't fit, and a time at the end. Long words wrap and are
// never cut, and the time stays on one line.
export function LineRow({ name, words, time, label, onPress, pressRef, testID }: { name: string; words?: string | null; time?: string | null; label: string; onPress: () => void; pressRef?: Ref<HostInstance>; testID?: string }) {
  const look = useLook();
  return (
    <Press onPress={onPress} pressRef={pressRef} label={label} testID={testID} style={[styles.row, styles.line, { borderColor: look.line }]}>
      <View style={styles.words}>
        <Say as="strong" style={styles.wraps}>
          {name}
        </Say>
        {words ? (
          <Say as="quiet" color={look.mute} style={styles.wraps}>
            {words}
          </Say>
        ) : null}
      </View>
      {time ? (
        <Say as="small" color={look.mute} style={{ flexShrink: 0 }}>
          {time}
        </Say>
      ) : null}
      <Arrow gap={14} />
    </Press>
  );
}

// A row that opens something: its name, one quiet line on the right or under it, and the arrow.
// fold: it opens in its place, and whether it is open, where that isn't said to a reader (expanded) as the row goes once tapped.
export function OpenRow({ name, line, under, mark, onPress, label, last, expanded, fold = expanded, testID }: { name: string; line?: string | null; under?: string | null; mark?: ReactNode; onPress: () => void; label?: string; last?: boolean; expanded?: boolean; fold?: boolean; testID?: string }) {
  const look = useLook();
  return (
    <Press onPress={onPress} label={label ?? [name, line, under].filter(Boolean).join(", ")} expanded={expanded} testID={testID} style={[styles.row, { borderColor: look.line, borderBottomWidth: last ? 0 : 1 }]}>
      {mark}
      <View style={{ flexGrow: 1, flexShrink: 1 }}>
        <Say as="strong">{name}</Say>
        {under ? (
          <Say as="quiet" color={look.mute}>
            {under}
          </Say>
        ) : null}
      </View>
      {line ? (
        <Say as="quiet" color={look.mute} style={{ flexShrink: 1, textAlign: "right" }}>
          {line}
        </Say>
      ) : null}
      <Arrow open={fold} gap={14} />
    </Press>
  );
}

// A button. go: the one Cain would press. sun: the one in the band. sky: a quiet one there. quiet: an outline, for one set apart from the rest.
export function Button({ name, onPress, kind = "soft", label, testID, disabled, expanded }: { name: string; onPress: () => void; kind?: "soft" | "go" | "sun" | "sky" | "quiet"; label?: string; testID?: string; disabled?: boolean; expanded?: boolean }) {
  const look = useLook();
  const [fill, ink] = kind === "go" ? [look.act, look.onAct] : kind === "sun" ? [look.sun, look.onSun] : kind === "sky" ? ["rgba(255,255,255,0.12)", look.onSky] : kind === "quiet" ? ["transparent", look.mute] : [look.soft, look.ink];
  return (
    <Press onPress={onPress} label={label ?? name} testID={testID} disabled={disabled} expanded={expanded} containerStyle={{ borderRadius: 12, maxWidth: "100%" }} style={[styles.button, { backgroundColor: fill, borderWidth: kind === "quiet" ? 1 : 0, borderColor: look.edge }]}>
      <Say as="strong" color={ink}>
        {name}
      </Say>
    </Press>
  );
}

// How wide the page's own content is, for a picture that has to be drawn to size.
export function useContent(): { width: number; two: boolean } {
  const insets = useSafeAreaInsets();
  const page = usePageWidth();
  const g = useContext(Rail) > 0 ? 32 : 18;
  return { width: Math.min(page, PAGE) - Math.max(g, insets.left) - Math.max(g, insets.right), two: page >= TWO_AT };
}

const styles = StyleSheet.create({
  wrap: { width: "100%", maxWidth: PAGE, alignSelf: "center" },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 14, paddingTop: 26, paddingBottom: 22 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingVertical: 10 },
  line: { minHeight: 46, borderBottomWidth: 1, alignItems: "baseline" },
  words: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 10 },
  wraps: { flexShrink: 1, minWidth: 0, maxWidth: "100%" },
  button: { minHeight: 46, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
