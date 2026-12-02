import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Surface } from "../components/Surface";
import { config } from "../config";
import { useTheme } from "../theme";
import { useSnapshot } from "../useSnapshot";

// Home: Needs you, Next and In motion, drawn from the signed snapshot, one tap from the Roadmap,
// and a tile per area, each one tap from its own page.
export default function Home() {
  const theme = useTheme();
  const router = useRouter();
  const { loaded, now, retry, refresh } = useSnapshot();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.bg }}>
      <Surface
        loaded={loaded}
        now={now}
        talkUrl={config.talkUrl}
        onRetry={retry}
        onRefresh={refresh}
        view="home"
        onNavigate={() => router.push("/roadmap")}
        onOpenArea={(name) => router.push({ pathname: "/area/[name]", params: { name } })}
      />
    </SafeAreaView>
  );
}
