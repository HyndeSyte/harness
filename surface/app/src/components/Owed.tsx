// The mail page's pieces: one matter's line, the fold, and what left by itself. Each matter is one control with one
// spoken line; "First" and every state is a word, never a look alone. Opening one shows how to find it in his mail app.
import { useState } from "react";
import { Linking, Platform, StyleSheet, View } from "react-native";
import type { Matter } from "../../../shared/mail";
import { OPEN_MAIL, byLine, findLine, leftLine, spoken, whoLine } from "../owed";
import { RADII, SPACE, TAP, TAP_MAIN, elevate, useTheme } from "../theme";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { T } from "./Text";

const unread = Platform.OS === "web" ? { "aria-hidden": true } : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const };

function Row({ m, today, first, open }: { m: Matter; today: string; first: boolean; open: typeof OPEN_MAIL }) {
  const theme = useTheme();
  const [shown, setShown] = useState(false);
  const by = byLine(m, today);
  return (
    <View role="listitem" style={first ? [styles.first, elevate(theme, 2)] : [styles.row, { borderColor: theme.line }]}>
      <Press onPress={() => setShown(!shown)} expanded={shown} label={spoken(m, today, first)} testID={`matter-${m.k}`} style={styles.what}>
        <View {...unread} style={styles.what}>
          {first ? (
            <T variant="footnote" color={theme.accent} style={{ fontWeight: "700" }}>
              First
            </T>
          ) : null}
          <T variant={first ? "lede" : "bodyStrong"}>{m.what}</T>
          {by ? <T variant="subheadStrong">{by}</T> : null}
          <T variant="subhead" color={theme.muted}>
            {whoLine(m, today)}
          </T>
        </View>
      </Press>
      {shown ? (
        <View style={styles.found}>
          <T variant="subhead" testID={`find-${m.k}`}>
            {findLine(m)}
          </T>
          {open ? (
            <Press onPress={() => void Linking.openURL(open(m))} label="Open the mail" testID={`open-${m.k}`} style={[styles.wide, { backgroundColor: theme.ink }]}>
              <T variant="subheadStrong" color={theme.app}>
                Open the mail
              </T>
            </Press>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function Matters({ list, today, first = false, open = OPEN_MAIL }: { list: Matter[]; today: string; first?: boolean; open?: typeof OPEN_MAIL }) {
  return (
    <View role="list">
      {list.map((m, i) => (
        <Row key={m.k} m={m} today={today} first={first && i === 0} open={open} />
      ))}
    </View>
  );
}

// The rest, behind one line that opens them. The page holds whether it is open: only then has he been shown them.
export function Fold({ list, today, open, onPress }: { list: Matter[]; today: string; open: boolean; onPress: () => void }) {
  const theme = useTheme();
  const says = `${list.length} more can wait`;
  return (
    <>
      <Press onPress={onPress} expanded={open} label={says} testID="fold" style={styles.fold}>
        <T variant="subhead" color={theme.muted}>
          {says}
        </T>
        <View style={{ transform: [{ rotate: open ? "-90deg" : "90deg" }] }}>
          <Icon name="chev" size={18} color={theme.muted} />
        </View>
      </Press>
      {open ? <Matters list={list} today={today} /> : null}
    </>
  );
}

// Home's row when nothing is new: one quiet line that still leads to the page.
export function QuietRow({ title, onPress }: { title: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Press onPress={onPress} role="link" label={title} testID="mail-row" style={styles.quiet}>
      <T variant="subhead" color={theme.muted} style={{ flex: 1 }}>
        {title}
      </T>
      <Icon name="chev" size={18} color={theme.muted} />
    </Press>
  );
}

export function Left({ list, today }: { list: Matter[]; today: string }) {
  const theme = useTheme();
  return (
    <View role="list">
      {list.map((m) => (
        <View key={m.k} role="listitem" style={styles.left}>
          <T variant="subhead" color={theme.muted} testID={`left-${m.k}`}>
            {leftLine(m, today)}
          </T>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 60, paddingVertical: SPACE.md, borderBottomWidth: 1 },
  first: { padding: SPACE.lg, marginVertical: SPACE.sm, borderWidth: 1, borderRadius: RADII.row },
  what: { gap: 3 },
  found: { marginTop: SPACE.sm, gap: SPACE.md },
  wide: { minHeight: TAP_MAIN, borderRadius: 14, paddingVertical: SPACE.md, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
  fold: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingRight: SPACE.sm },
  left: { paddingVertical: SPACE.sm },
  quiet: { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: SPACE.md },
});
