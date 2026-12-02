import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { config } from "../config";
import { useTheme } from "../theme";
import { useSnapshot } from "../useSnapshot";
import { Surface } from "./Surface";

// An area's screen, or Everything else's: the same signed snapshot, its control going back to wherever
// the owner came from (Home or the Roadmap), or to Home when there is nothing to go back to (a cold
// load: a link or a reload). Whether there is is asked again at the tap.
export function AreaPage({ name, view = "area" }: { name?: string | null; view?: "area" | "everything-else" }) {
  const theme = useTheme();
  const router = useRouter();
  const { loaded, now, retry, refresh } = useSnapshot();
  const home = () => router.replace("/");
  const back = () => (router.canGoBack() ? router.back() : home());
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }}>
      <Surface
        loaded={loaded}
        now={now}
        talkUrl={config.talkUrl}
        onRetry={retry}
        onRefresh={refresh}
        view={view}
        area={name}
        navLabel={router.canGoBack() ? "Back" : "Home"}
        onNavigate={back}
        onOpenArea={(href) => router.push(href)}
        onHome={home}
      />
    </SafeAreaView>
  );
}
