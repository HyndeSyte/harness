import { InstrumentSerif_400Regular, InstrumentSerif_400Regular_Italic, useFonts } from "@expo-google-fonts/instrument-serif";
import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useState } from "react";
import { View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { TalkBar } from "../components/TalkBar";
import { FontScale } from "../components/Text";
import { makeQueryClient, persistOptions, useNow, wireDevice } from "../data";
import { useFontScale } from "../fontScale";
import { SheetProvider } from "../sheet";
import { useTheme } from "../theme";
import { ToastProvider } from "../toast";

wireDevice();

// The app: the data cache (persisted, so it opens on the last good snapshot), the type scale, the toast,
// the one bottom sheet, the screens in a native stack (swipe back on iOS), and the talk bar over all of
// them, so it never moves between screens.
export default function Layout() {
  const theme = useTheme();
  const scale = useFontScale();
  const now = useNow();
  const [client] = useState(makeQueryClient);
  const [fontsLoaded, fontError] = useFonts({ InstrumentSerif_400Regular, InstrumentSerif_400Regular_Italic });
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.bg }}>
      <SafeAreaProvider>
        <PersistQueryClientProvider client={client} persistOptions={persistOptions}>
          <FontScale.Provider value={scale}>
            <ToastProvider>
              <BottomSheetModalProvider>
                <SheetProvider now={now}>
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
                    <View style={{ flex: 1, backgroundColor: theme.bg }} />
                  )}
                </SheetProvider>
              </BottomSheetModalProvider>
            </ToastProvider>
          </FontScale.Provider>
        </PersistQueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
