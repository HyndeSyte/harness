import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Stack } from "expo-router";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AnsweringProvider } from "../answering";
import { TalkBar } from "../components/TalkBar";
import { FontScale, T } from "../components/Text";
import { Clock, makeQueryClient, persistOptions, useNow, wireDevice } from "../data";
import { useFontScale } from "../fontScale";
import { keepOffline } from "../offline";
import { SheetProvider } from "../sheet";
import { SERIF, SERIF_ITALIC, useTheme } from "../theme";
import { ToastProvider } from "../toast";

wireDevice();
if (!__DEV__) keepOffline();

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
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.bg }}>
        <SafeAreaProvider>
          <PersistQueryClientProvider client={client} persistOptions={persistOptions}>
            <AnsweringProvider>
              <FontScale.Provider value={scale}>
                <ToastProvider>
                  <BottomSheetModalProvider>
                    <SheetProvider>
                      <StatusBar style={theme.dark ? "light" : "dark"} />
                      {fontsLoaded || fontError ? (
                        <>
                          <Stack
                            screenOptions={{
                              headerShown: false,
                              gestureEnabled: true,
                              fullScreenGestureEnabled: true,
                              contentStyle: { backgroundColor: theme.bg },
                            }}
                          />
                          <TalkBar />
                        </>
                      ) : (
                        // The same line as the page's own (public/index.html), where that one stood.
                        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: theme.bg }}>
                          <T variant="body" color={theme.muted}>
                            Opening…
                          </T>
                        </View>
                      )}
                    </SheetProvider>
                  </BottomSheetModalProvider>
                </ToastProvider>
              </FontScale.Provider>
            </AnsweringProvider>
          </PersistQueryClientProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Clock.Provider>
  );
}
