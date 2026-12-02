import { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { areaHref, areaName, areaOf, areaTiles, areaView, everythingElse, groupKey, UNASSIGNED, type AreaView, type Group } from "../areas";
import { laterByArea, NEXT_ON_HOME, type Loaded, type Thread } from "../snapshot";
import { useTheme } from "../theme";
import { isStale, snapshotAge, staleBanner, stateLine } from "../time";
import { AreaTiles } from "./Areas";
import { Row } from "./Row";

// The skeleton every screen shares: the state line with the one control that moves between Home and
// the Roadmap (top right, the same place on every screen size), Needs you, the screen's own lists,
// and the talk bar. Needs you is empty for now and draws nothing.
//
// Home: Needs you, Next (the first few of the Roadmap's Next), In motion, then Your life (a tile per
// area, Everything else last).
// Roadmap: In motion, Next (all of it, the record's order), Later (grouped by area, each area folded
// until tapped).
// An area: Needs you, then that area's In motion, Next (the record's order) and Later (folded). Its
// control goes back to wherever the owner came from. Everything else: the same, grouped by area.
export type Screen = "home" | "roadmap" | "area" | "everything-else";
// Reloads the whole page, so Cloudflare Access can sign the owner in again.
function reloadPage() {
  const loc = (globalThis as { location?: { reload(): void } }).location;
  if (loc && typeof loc.reload === "function") loc.reload();
}

export function Surface({
  loaded,
  now,
  talkUrl,
  needsYou = [],
  view = "home",
  onNavigate,
  onReload = reloadPage,
  onRetry,
  onRefresh,
  area,
  navLabel,
  onOpenArea,
  onHome,
}: {
  loaded: Loaded | null;
  now: Date;
  talkUrl: string;
  needsYou?: Thread[];
  // Which screen this is.
  view?: Screen;
  // The control's tap: to the Roadmap from Home, back to Home from the Roadmap, back from an area.
  onNavigate?: () => void;
  // An area screen: the name decoded from the address (null when it was no name), matched exactly
  // against the snapshot's areas, never drawn as given.
  area?: unknown;
  // An area screen's control: "Back" when there is somewhere to go back to, else "Home".
  navLabel?: string;
  // Home's tiles and Everything else's group names: open that address (an area's page or Everything else).
  onOpenArea?: (href: string) => void;
  // An unknown area's way Home.
  onHome?: () => void;
  onReload?: () => void;
  // Fetches the snapshot again, for the offline line's Retry.
  onRetry?: () => void;
  // Fetches the snapshot again without clearing the screen, for the stale banner's Check again.
  onRefresh?: () => void;
}) {
  const theme = useTheme();
  if (!loaded) return <View style={[styles.fill, { backgroundColor: theme.bg }]} />;
  if (!loaded.ok && loaded.reason === "signin") {
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: theme.bg }]}>
        <Pressable accessibilityRole="button" onPress={onReload} testID="sign-in" style={[styles.signIn, { borderColor: theme.rule }]}>
          <Text style={[styles.notice, { color: theme.text }]}>Sign in again</Text>
        </Pressable>
      </View>
    );
  }
  if (!loaded.ok && loaded.reason === "offline") {
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: theme.bg }]}>
        <View style={styles.line}>
          <Text style={[styles.notice, { color: theme.muted }]} testID="notice">
            Offline.
          </Text>
          <Pressable accessibilityRole="button" onPress={onRetry} testID="retry" style={[styles.retry, { borderColor: theme.rule }]}>
            <Text style={[styles.notice, { color: theme.text }]}>Retry</Text>
          </Pressable>
        </View>
      </View>
    );
  }
  if (!loaded.ok) {
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: theme.bg }]}>
        {loaded.snapshotAt && isStale(loaded.snapshotAt, now) ? (
          <StaleBanner madeAt={loaded.snapshotAt} now={now} onRefresh={onRefresh} />
        ) : null}
        <Text style={[styles.notice, { color: theme.muted }]} testID="notice">
          {loaded.reason === "unverified"
            ? "This snapshot could not be verified, so nothing is shown."
            : loaded.reason === "unsupported"
              ? "This snapshot is in a format this app doesn't know, so nothing is shown."
            : loaded.reason === "notallowed"
              ? "This account is not allowed to read the snapshot."
              : "No snapshot could be read."}
        </Text>
      </View>
    );
  }
  const { snapshot } = loaded;
  const place = view === "area" ? areaView(snapshot, area, needsYou) : view === "everything-else" ? everythingElse(snapshot, needsYou) : null;
  if (view === "area" && !place) {
    // An unknown or empty area: one plain line and the way Home, never a blank screen.
    return (
      <View style={[styles.fill, styles.center, { backgroundColor: theme.bg }]}>
        {isStale(snapshot.made_at, now) ? <StaleBanner madeAt={snapshot.made_at} now={now} onRefresh={onRefresh} /> : null}
        <View style={styles.line}>
          <Text style={[styles.notice, { color: theme.muted }]} testID="notice">
            There is no area by that name.
          </Text>
          <Pressable accessibilityRole="link" onPress={onHome} testID="go-home" style={[styles.nav, { borderColor: theme.rule }]}>
            <Text style={[styles.notice, { color: theme.text }]}>Home</Text>
          </Pressable>
        </View>
      </View>
    );
  }
  const rows = (list: Thread[]) => list.map((t, i) => <Row key={`${t.id}-${i}`} thread={t} now={now} theme={theme} />);
  // On Everything else, each list is grouped by its own area, each named area's heading a link to its
  // own page; No area has no page, so its name is plain text.
  const grouped = (list: Thread[], p: AreaView) =>
    p.groups.length < 2
      ? rows(list)
      : p.groups.map((g) => {
          const mine = list.filter((t) => areaOf(t) === g);
          if (!mine.length) return null;
          return (
            <View key={groupKey(g)} testID={`group-${testSuffix(g)}`}>
              {g === UNASSIGNED ? (
                <Text style={[styles.group, { color: theme.muted }]}>{areaName(g)}</Text>
              ) : (
                <Pressable accessibilityRole="link" onPress={() => onOpenArea?.(areaHref(g))} testID="group-link" style={styles.groupLink}>
                  <Text style={[styles.group, { color: theme.muted }]}>{areaName(g)}</Text>
                </Pressable>
              )}
              {rows(mine)}
            </View>
          );
        });
  const motion = place ? place.inMotion : snapshot.threads;
  const inMotion = (
    <Section title="In motion" color={theme.text} testID="in-motion">
      {motion.length ? (place ? grouped(motion, place) : rows(motion)) : <Text style={[styles.quiet, { color: theme.muted }]}>Nothing open.</Text>}
      {!place && snapshot.hidden > 0 ? (
        <Text style={[styles.quiet, { color: theme.muted }]} testID="not-shown">
          {snapshot.hidden === 1 ? "1 item not shown" : `${snapshot.hidden} items not shown`}
        </Text>
      ) : null}
    </Section>
  );
  const next = place ? place.next : view === "home" ? snapshot.next.slice(0, NEXT_ON_HOME) : snapshot.next;
  const nextSection = next.length ? (
    <Section title="Next" color={theme.text} testID="next">
      {place ? grouped(next, place) : rows(next)}
    </Section>
  ) : null;
  const later = place ? place.later : snapshot.later;
  // On an area's page and Everything else, Later is folded by the view's own groups (No area by its
  // own identity); the Roadmap folds by the record's area strings.
  const laterGroups = place
    ? place.groups
        .map((g) => ({ key: groupKey(g), id: testSuffix(g), name: areaName(g), threads: later.filter((t) => areaOf(t) === g) }))
        .filter((g) => g.threads.length)
    : laterByArea(later).map((g) => ({ key: g.area, id: g.area, name: areaName(areaOf({ area: g.area })), threads: g.threads }));
  const laterSection = later.length ? (
    <Section title="Later" color={theme.text} testID="later">
      {laterGroups.map((g) => (
        <AreaGroup key={g.key} id={g.id} name={g.name} count={g.threads.length}>
          {rows(g.threads)}
        </AreaGroup>
      ))}
    </Section>
  ) : null;
  const shownNeeds = place ? needsYou.filter((t) => place.groups.includes(areaOf(t))) : needsYou;
  const control =
    view === "home"
      ? { testID: "to-roadmap", label: "Roadmap" }
      : view === "roadmap"
        ? { testID: "to-home", label: "Home" }
        : { testID: "to-back", label: navLabel ?? "Back" };
  const title = view === "roadmap" ? "Roadmap" : place ? place.name : null;
  return (
    <View style={[styles.fill, { backgroundColor: theme.bg }]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.column}>
          {isStale(snapshot.made_at, now) ? <StaleBanner madeAt={snapshot.made_at} now={now} onRefresh={onRefresh} /> : null}
          <View style={styles.head}>
            <View style={styles.fill}>
              <Text style={[styles.stateLine, { color: theme.muted }]} testID="state-line">
                {stateLine(snapshot.made_at, now)}
              </Text>
              <Text style={[styles.age, { color: theme.muted }]} testID="snapshot-age">
                {snapshotAge(snapshot.made_at, now)}
              </Text>
            </View>
            <Pressable accessibilityRole="link" onPress={onNavigate} testID={control.testID} style={[styles.nav, { borderColor: theme.rule }]}>
              <Text style={[styles.notice, { color: theme.text }]}>{control.label}</Text>
            </Pressable>
          </View>
          {title ? (
            <Text style={[styles.heading, styles.title, { color: theme.text }]} accessibilityRole="header" testID={view === "roadmap" ? "roadmap" : "area-title"}>
              {title}
            </Text>
          ) : null}
          {shownNeeds.length ? (
            <Section title="Needs you" color={theme.accent} testID="needs-you">
              {shownNeeds.map((t) => (
                <Row key={t.id} thread={t} now={now} theme={theme} />
              ))}
            </Section>
          ) : null}
          {view === "home" ? (
            <>
              {nextSection}
              {inMotion}
              <Section title="Your life" color={theme.text} testID="your-life">
                <AreaTiles tiles={areaTiles(snapshot, needsYou)} onOpen={onOpenArea} />
              </Section>
            </>
          ) : (
            <>
              {inMotion}
              {nextSection}
              {laterSection}
            </>
          )}
        </View>
      </ScrollView>
      <View style={[styles.bar, { backgroundColor: theme.bar, borderTopColor: theme.rule }]}>
        <View style={styles.column}>
          <Pressable
            accessibilityRole="link"
            onPress={() => Linking.openURL(talkUrl)}
            style={[styles.talk, { borderColor: theme.rule, backgroundColor: theme.bg }]}
            testID="talk"
          >
            <Text style={[styles.talkText, { color: theme.text }]}>Talk to Cain</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// Never stale without saying so (pull request 109's follow-up, item 2): one banner, above everything,
// once the newest snapshot is older than STALE_BANNER_AFTER, with a way to fetch again.
function StaleBanner({ madeAt, now, onRefresh }: { madeAt: string; now: Date; onRefresh?: () => void }) {
  const theme = useTheme();
  return (
    <View accessibilityRole="alert" testID="stale-banner" style={[styles.banner, { borderColor: theme.warn }]}>
      <Text style={[styles.bannerText, { color: theme.text }]}>{staleBanner(madeAt, now)}</Text>
      {onRefresh ? (
        <Pressable accessibilityRole="button" onPress={onRefresh} testID="check-again" style={[styles.retry, { borderColor: theme.rule }]}>
          <Text style={[styles.notice, { color: theme.text }]}>Check again</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// A group's test id suffix: an area's exact name, or the empty string for No area (no real area is
// blank, so none can share it).
function testSuffix(g: Group): string {
  return g === UNASSIGNED ? "" : g;
}

// One area of Later, folded until tapped: its name and how many items, then the items.
function AreaGroup({ id, name, count, children }: { id: string; name: string; count: number; children: React.ReactNode }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View testID={`area-${id}`}>
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        testID={`fold-${id}`}
        style={[styles.fold, { borderBottomColor: theme.rule }]}
      >
        <Text style={[styles.foldText, { color: theme.text }]}>{name}</Text>
        <Text style={[styles.quiet, { color: theme.muted }]}>
          {count} {open ? "· Hide" : "· Show"}
        </Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

function Section({ title, color, testID, children }: { title: string; color: string; testID: string; children: React.ReactNode }) {
  return (
    <View style={styles.section} testID={testID}>
      <Text style={[styles.heading, { color }]} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center", padding: 24 },
  notice: { fontSize: 15 },
  signIn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 18 },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  retry: { borderWidth: 1, borderRadius: 10, paddingVertical: 6, paddingHorizontal: 14 },
  scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24 },
  // Phone first; on a wide screen the same list sits in a readable column.
  column: { width: "100%", maxWidth: 640, alignSelf: "center" },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  nav: { borderWidth: 1, borderRadius: 10, paddingVertical: 6, paddingHorizontal: 14 },
  title: { marginTop: 8 },
  fold: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  foldText: { fontSize: 16, fontWeight: "500" },
  group: { fontSize: 13, fontWeight: "500", paddingTop: 10 },
  // A group's name on Everything else is a link: at least 44 points tall.
  groupLink: { minHeight: 44, justifyContent: "flex-end" },
  stateLine: { fontSize: 13 },
  age: { fontSize: 13, marginBottom: 8 },
  banner: { borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 12, gap: 8, alignSelf: "stretch", maxWidth: 640 },
  bannerText: { fontSize: 15, fontWeight: "500" },
  section: { marginTop: 16 },
  heading: { fontSize: 13, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase", marginBottom: 2 },
  quiet: { fontSize: 14, paddingVertical: 12 },
  bar: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 10 },
  talk: { borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: "center" },
  talkText: { fontSize: 16, fontWeight: "500" },
});
