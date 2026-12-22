// A light tap under the finger on presses. Web has no haptics: a no-op there, and never an error.
import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

export function tap(kind: "light" | "success" = "light") {
  if (Platform.OS === "web") return;
  const done = kind === "success" ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success) : Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  done.catch(() => {});
}
