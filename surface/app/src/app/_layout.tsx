import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Stack } from "expo-router";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AnsweringProvider } from "../answering";
import { config } from "../config";
import { AlertTaps } from "../components/Alerts";
import { seedBack } from "../components/Back";
import { Frame } from "../components/Frame";
import { LockWatch } from "../components/Lock";
import { Press } from "../components/Press";
import { TalkBar } from "../components/TalkBar";
import { TapTrouble } from "../components/TapTrouble";
import { FontScale, T } from "../components/Text";
import { Clock, makeQueryClient, persistOptions, useNow, wireDevice } from "../data";
import { useFontScale } from "../fontScale";
import { keepOffline } from "../offline";
import { SheetProvider } from "../sheet";
import { SERIF, SERIF_ITALIC, useTheme } from "../theme";
import { ToastProvider } from "../toast";

// Dev only: a made-up App takes his taps on the sample list (src/dev/acts.tsx).
const Taps: ({ children }: { children: ReactNode }) => ReactNode = config.fixture ? (require("../dev/acts") as typeof import("../dev/acts")).SampleActs : ({ children }) => children;

wireDevice();
seedBack();
if (!__DEV__) keepOffline();

// A fault that stops the app is said as that, never as opening.
export function ErrorBoundary() {
  const theme = useTheme();
  return (
    <View id="app" role="alert" style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: theme.bg }}>
      <T>The page stopped working.</T>
      <Press label="Open again" onPress={() => window.location.reload()} style={{ minHeight: 44, justifyContent: "center" }}>
        <T variant="bodyStrong">Open again</T>
      </Press>
    </View>
  );
}

// The app: the data cache (persisted, so it opens on the last good snapshot), answering from the site
// (this device's keys and the answers it sent: src/answering.tsx), the type scale, the toast,
// the one bottom sheet, the screens in a native stack (swipe back on iOS), and the talk bar over all of
// them, so it never moves between screens. One clock (Clock) holds every "now" under it: the board's
// (useBoard), the titles', every row's and the sheet's. The sheet sits inside the data cache, since it reads
// the board.
export default function Layout() {
  const theme = useTheme();
  const scale = useFontScale();
  const now = useNow();
  const [client] = useState(makeQueryClient);
  // The serif ships in the app's own assets (assets/fonts, OFL), never from node_modules: Pages deploys
  // skip node_modules paths, so a font exported from there would 404.
  const [fontsLoaded, fontError] = useFonts({
    [SERIF]: require("../../assets/fonts/InstrumentSerif_400Regular.ttf"),
    [SERIF_ITALIC]: require("../../assets/fonts/InstrumentSerif_400Regular_Italic.ttf"),
  });
  return (
    <Clock.Provider value={now}>
      <GestureHandlerRootView id={fontsLoaded || fontError ? "app" : undefined} style={{ flex: 1, backgroundColor: theme.bg }}>
        <SafeAreaProvider>
          <PersistQueryClientProvider client={client} persistOptions={persistOptions}>
            <AnsweringProvider>
             <Taps>
              <FontScale.Provider value={scale}>
                <ToastProvider>
                  <BottomSheetModalProvider>
                    <SheetProvider>
                      <LockWatch />
                      <StatusBar style={theme.dark ? "light" : "dark"} />
                      {fontsLoaded || fontError ? (
                        <Frame>
                          <Stack
                            screenOptions={{
                              headerShown: false,
                              gestureEnabled: true,
                              fullScreenGestureEnabled: true,
                              contentStyle: { backgroundColor: theme.bg },
                            }}
                          />
                          <TapTrouble />
                          <TalkBar />
                          <AlertTaps />
                        </Frame>
                      ) : null /* the page's own first line stays (public/index.html) */}
                    </SheetProvider>
                  </BottomSheetModalProvider>
                </ToastProvider>
              </FontScale.Provider>
             </Taps>
            </AnsweringProvider>
          </PersistQueryClientProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Clock.Provider>
  );
}
