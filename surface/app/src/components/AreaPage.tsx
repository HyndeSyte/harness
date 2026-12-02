import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { config } from "../config";
import { useTheme } from "../theme";
import { useSnapshot } from "../useSnapshot";
import { Surface } from "./Surface";

// An area's screen: the same signed snapshot, its control going back to wherever the owner came from
// (Home or the Roadmap), or to Home when the page was opened directly.
export function AreaPage({ name }: { name: unknown }) {
  const theme = useTheme();
  const router = useRouter();
  const { loaded, now, retry, refresh } = useSnapshot();
  const canGoBack = router.canGoBack();
  const home = () => router.replace("/");
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }}>
      <Surface
        loaded={loaded}
        now={now}
        talkUrl={config.talkUrl}
        onRetry={retry}
        onRefresh={refresh}
        view="area"
        area={name}
        navLabel={canGoBack ? "Back" : "Home"}
        onNavigate={() => (canGoBack ? router.back() : home())}
        onHome={home}
      />
    </SafeAreaView>
  );
}
