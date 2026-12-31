// What a page of the list says when this device has none, and the one line of trouble a page may carry.
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { AGAIN, CLOCK_WRONG, FAILED, calendarNotice } from "../calendar";
import { useLook } from "../look";
import { LIST } from "../no-list";
import type { Live } from "../sealed-live";
import { Button, Page } from "./Page";
import { Say } from "./Say";
import { reloadPage } from "./Screen";

export function Note({ text, name, busy, onPress }: { text: string; name: string | null; busy?: boolean; onPress: () => void }) {
  const look = useLook();
  return (
    <View style={[styles.note, { backgroundColor: look.soft }]} testID="note">
      <Say as="quiet" role="status" style={styles.words}>
        {text}
      </Say>
      {name ? <Button name={name} disabled={busy} onPress={onPress} testID="note-act" /> : null}
    </View>
  );
}
// name: what the page is called while its list opens. words: what the list is, when it isn't his open things.
type Without = { live: Live<unknown>; words?: typeof LIST; name: string };
export function NoList({ testID, children, ...a }: Without & { testID: string; children?: ReactNode }) {
  const { finding, sub, note } = without(a);
  return (
    <Page finding={finding} sub={sub} testID={testID}>
      {note}
      {children}
    </Page>
  );
}
// The same under what a page shows without the list.
export function NoListBlock(a: Without) {
  const look = useLook();
  const { finding, sub, note } = without(a);
  return (
    <View testID="no-list">
      <Say as="strong">{finding}</Say>
      {sub ? (
        <Say as="quiet" color={look.mute}>
          {sub}
        </Say>
      ) : null}
      {note}
    </View>
  );
}
// The same where the rest of a page stands without the list: why there is none, and while it is only on its way, no more than
// its one line of trouble.
export const NoListNote = (a: Without) => (a.live.state === "opening" || a.live.state === "none" ? without(a).note : <NoListBlock {...a} />);
function without({ live, name, words = LIST }: Without) {
  const { state, reason, offline } = live;
  const missed = reason && reason !== "signin" ? words.missed[reason] : null;
  const why = state === "none" ? `${offline ? FAILED.offline : (missed ?? words.late)} ${AGAIN}` : null;
  return {
    finding: state === "opening" ? name : state === "clock" ? CLOCK_WRONG : words.none,
    sub: state === "off" || state === "none" ? null : words.why[state],
    note: reason === "signin" ? <Note text="Your sign-in ran out." name="Sign in again" onPress={reloadPage} /> : why ? <Note text={why} name="Try again" busy={live.busy} onPress={() => void live.refresh()} /> : null,
  };
}
// A list on the device that is old, or whose newer one couldn't be had.
export function OldList({ live, body, now, words = LIST }: { live: Live<unknown>; body: { made: string }; now: Date; words?: typeof LIST }) {
  const note = calendarNotice(body, live.reason, live.offline, now, words.missed);
  if (!note) return null;
  const signin = note.action === "signin";
  return <Note text={note.text} name={signin ? "Sign in again" : note.action ? "Try again" : null} busy={live.busy} onPress={signin ? reloadPage : () => void live.refresh()} />;
}

const styles = StyleSheet.create({
  note: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, marginTop: 16, padding: 14, borderRadius: 14 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
});
