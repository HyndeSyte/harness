import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Surface } from "../components/Surface";
import { config } from "../config";
import { useTheme } from "../theme";
import { useSnapshot } from "../useSnapshot";

// The Roadmap: In motion, Next and Later (folded by area), from the same signed snapshot.
export default function Roadmap() {
  const theme = useTheme();
  const router = useRouter();
  const { loaded, now, retry, refresh } = useSnapshot();
  const home = () => (router.canGoBack() ? router.back() : router.replace("/"));
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }}>
      <Surface loaded={loaded} now={now} talkUrl={config.talkUrl} onRetry={retry} onRefresh={refresh} view="roadmap" onNavigate={home} />
    </SafeAreaView>
  );
}
