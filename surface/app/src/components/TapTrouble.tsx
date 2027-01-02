import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TOLD_KEY } from "../act-keep";
import { useActs } from "../acts";
import { useLock } from "../lock";
import { useLook } from "../look";
import { inSight } from "./Acts";
import { Button } from "./Page";
import { Say } from "./Say";

const store = () => (typeof localStorage === "undefined" ? null : localStorage);
// By name, not how many: another that breaks after he closed one is said too. A name has its device in it, and nothing of the tap.
const toldOf = (): readonly unknown[] => {
  try {
    const got: unknown = JSON.parse(store()?.getItem(TOLD_KEY) ?? "[]");
    return Array.isArray(got) ? got : [];
  } catch {
    return [];
  }
};

// What went wrong with his taps on this device that no thing on the list can say. Nothing is drawn when nothing did.
export function TapTrouble() {
  const acts = useActs();
  const { trouble, fail } = acts;
  const open = useLock() === "open";
  const look = useLook();
  const insets = useSafeAreaInsets();
  const [told, setTold] = useState(toldOf);
  const unread = trouble.unread.filter((n) => !told.includes(n)).length;
  // A tap that couldn't be written at all is said beside its thing. One held back by the lock isn't said while it is shut.
  const unsaved = inSight(acts, open ? "open" : "shut").some((r) => r.state === "waiting" && trouble.unsaved.includes(r.id) && !fail?.some((f) => f.thing.k === r.thing.k));
  // Whose the unread ones are isn't known, so they are said only while it is open.
  if (!unsaved && !(unread && open)) return null;
  const close = () => {
    setTold(trouble.unread);
    try {
      store()?.setItem(TOLD_KEY, JSON.stringify(trouble.unread));
    } catch {
      // Closed until the page is opened again.
    }
  };
  return (
    <View style={[styles.box, { backgroundColor: look.bg, borderColor: look.line, paddingBottom: 84 + insets.bottom }]} testID="tap-trouble">
      <Say as="quiet" role="alert" style={{ flex: 1 }}>
        {unsaved
          ? "This device can't save right now, so a tap of yours is held up. It tries again each minute."
          : `${unread === 1 ? "One tap" : `${unread} taps`} saved on this device can't be read, so what came of ${unread === 1 ? "it" : "them"} isn't known. Your list shows how things stand.`}
      </Say>
      {unsaved ? null : <Button name="OK" label="Close this note" onPress={close} testID="tap-trouble-ok" />}
    </View>
  );
}

const styles = StyleSheet.create({ box: { flexDirection: "row", alignItems: "center", gap: 12, borderTopWidth: 1, paddingTop: 12, paddingHorizontal: 18 } });
