import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TOLD_KEY } from "../act-keep";
import { useActs } from "../acts";
import { useLook } from "../look";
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
  const { trouble, all, full } = useActs();
  const look = useLook();
  const insets = useSafeAreaInsets();
  const [told, setTold] = useState(toldOf);
  const unread = trouble.unread.filter((n) => !told.includes(n)).length;
  // A tap that couldn't be written at all is said beside its thing.
  const unsaved = trouble.unsaved && !full && all.some((r) => r.state === "waiting");
  if (!unsaved && !unread) return null;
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
          ? "This device can't save right now, so your last tap is held up. It tries again each minute."
          : `${unread === 1 ? "One tap" : `${unread} taps`} saved on this device can't be read, so what came of ${unread === 1 ? "it" : "them"} isn't known. Your list shows how things stand.`}
      </Say>
      {unsaved ? null : <Button name="OK" label="Close this note" onPress={close} testID="tap-trouble-ok" />}
    </View>
  );
}

const styles = StyleSheet.create({ box: { flexDirection: "row", alignItems: "center", gap: 12, borderTopWidth: 1, paddingTop: 12, paddingHorizontal: 18 } });
