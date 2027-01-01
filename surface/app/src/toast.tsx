import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import Animated, { FadeInDown, FadeOut, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T } from "./components/Text";
import { COLUMN, useTheme } from "./theme";

const Ctx = createContext<(message: string) => void>(() => {});
export const useToast = () => useContext(Ctx);

// One short message above the talk bar for a moment, read out by screen readers.
export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((m: string) => {
    setMessage(m);
    if (Platform.OS !== "web") AccessibilityInfo.announceForAccessibility(m);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), 2600);
  }, []);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <Toast message={message} />
    </Ctx.Provider>
  );
}

function Toast({ message }: { message: string | null }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  return (
    <View pointerEvents="none" style={[styles.wrap, { bottom: 84 + insets.bottom }]} role="status" aria-live="polite" accessibilityLiveRegion="polite">
      {message ? (
        <Animated.View nativeID="toast" entering={reduced ? undefined : FadeInDown.duration(180)} exiting={reduced ? undefined : FadeOut.duration(160)} style={[styles.toast, { backgroundColor: theme.ink }]}>
          <T variant="subheadStrong" color={theme.app} testID="toast">
            {message}
          </T>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 30 },
  toast: { borderRadius: 12, paddingVertical: 11, paddingHorizontal: 16, maxWidth: COLUMN - 32 },
});
