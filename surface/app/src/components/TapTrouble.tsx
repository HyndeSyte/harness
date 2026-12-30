import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useActs } from "../acts";
import { useLook } from "../look";
import { Button } from "./Page";
import { Say } from "./Say";

const SEEN = "heycain-taps-unread"; // how many he was told of and closed
const store = () => (typeof localStorage === "undefined" ? null : localStorage);
const seenOf = () => {
  try {
    return Number(store()?.getItem(SEEN)) || 0;
  } catch {
    return 0;
  }
};

// What went wrong with his taps on this device that no thing on the list can say. Nothing is drawn when nothing did.
export function TapTrouble() {
  const { trouble, all, full } = useActs();
  const look = useLook();
  const insets = useSafeAreaInsets();
  const [seen, setSeen] = useState(seenOf);
  const { unread } = trouble;
  // A tap that couldn't be written at all is said beside its thing.
  const unsaved = trouble.unsaved && !full && all.some((r) => r.state === "waiting");
  if (!unsaved && unread <= seen) return null;
  const close = () => {
    setSeen(unread);
    try {
      store()?.setItem(SEEN, String(unread));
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
