// The way back. From the Home Screen the site has no browser bar, so every page below the four places opens with a link
// to the page he came from. Opened cold there is none, so it leads to the page above, and the phone's own back does too.
import { useNavigation, usePathname, useRoute, useRouter } from "expo-router";
import { useLayoutEffect, useState } from "react";
import { StyleSheet } from "react-native";
import { nameOf, parentOf } from "../frame";
import { useLook } from "../look";
import { useTheme } from "../theme";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { Say } from "./Say";

let seeded: readonly string[] = []; // the pages that have one of these behind them
// Before the router starts: a page opened cold gets the pages above it as the entries behind it. The router writes an id into
// every entry it has had, so one that carries any state (a reload) is left as it is.
export function seedBack() {
  if (typeof window === "undefined" || !window.history || window.history.state) return;
  const { pathname, search, hash } = window.location;
  const ups: string[] = [];
  for (let up = parentOf(pathname); up; up = parentOf(up)) ups.unshift(up);
  if (!ups.length) return;
  window.history.replaceState(null, "", ups[0]);
  for (const up of ups.slice(1)) window.history.pushState(null, "", up);
  window.history.pushState(null, "", pathname + search + hash);
  seeded = [...ups.slice(1), pathname];
}

type Route = { name: string; params?: object };
// The address of a page in the router's stack: its file's name with its parts filled in.
export function pathOf(r: Route): string {
  const params = new Map(Object.entries(r.params ?? {}));
  return `/${r.name === "index" ? "" : r.name.replace(/\[(\w+)\]/g, (_, p: string) => String(params.get(p) ?? ""))}`;
}

// Where it leads and what it says are as they were when the page opened: another page over it doesn't change them.
// old: in the bar of a page still in the site's first look.
export function BackLink({ old }: { old?: boolean }) {
  const now = usePathname();
  const [path] = useState(now);
  const up = parentOf(path);
  return up ? <Way path={path} up={up} old={old} /> : null;
}

function Way({ path, up, old }: { path: string; up: string; old?: boolean }) {
  const look = useLook();
  const theme = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  const { key } = useRoute();
  const [name, setName] = useState(nameOf(up));
  // Read once the page is in the stack: while it is first drawn the stack is still the one before it.
  useLayoutEffect(() => {
    const routes = nav.getState()?.routes ?? [];
    const before = routes[routes.findIndex((r) => r.key === key) - 1];
    if (before) setName(nameOf(pathOf(before)));
  }, [nav, key]);
  const go = () => (router.canGoBack() ? router.back() : seeded.includes(path) ? window.history.back() : router.replace(up));
  const ink = old ? theme.ink : look.onSky;
  return (
    <Press onPress={go} label={name === "Back" ? name : `Back to ${name}`} testID="back" style={styles.back} containerStyle={old ? styles.bar : styles.head}>
      <Icon name="back" size={20} color={ink} />
      <Say as="strong" color={ink}>
        {name}
      </Say>
    </Press>
  );
}

const styles = StyleSheet.create({
  bar: { borderRadius: 10, marginLeft: -6 },
  head: { alignSelf: "flex-start", borderRadius: 10, marginLeft: -6, marginTop: -14, marginBottom: 4 },
  back: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 44, paddingRight: 10 },
});
