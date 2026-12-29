// The frame every screen shares: the phone column, a large title that scrolls up under a blurred sticky
// bar (the bar's own title fades in as it goes), pull to refresh, the one calm notice line, the first-load
// skeleton, and room at the bottom for the talk bar.
import { BlurView } from "expo-blur";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Platform, RefreshControl, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  interpolate,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePageWidth } from "../frame";
import type { BoardState } from "../data";
import { notice } from "../model";
import { signInAddress } from "../offline";
import type { Board } from "../snapshot";
import { bordered, columnFor, gutterFor, useTheme } from "../theme";
import { updatedLabel } from "../time";
import { BackLink } from "./Back";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { T } from "./Text";

export const BAR = 52;
const UPDATING = "Updating…";
const PULL = 64;

// Opens the whole page again, so Cloudflare Access can sign him in again.
export function reloadPage() {
  const loc = (globalThis as { location?: { href: string; replace(to: string): void } }).location;
  if (loc && typeof loc.replace === "function") loc.replace(signInAddress(loc.href));
}

export function Screen({
  state,
  home,
  wide: broad = home,
  barTitle,
  heading,
  sub,
  note: own,
  emptyHeading = "Nothing to show yet.",
  children,
  testID,
}: {
  state: BoardState;
  // Home's bar: the wordmark and when it was updated. Every other screen: Back, and its own title.
  home?: boolean;
  // The wide column on a desktop, as Home has.
  wide?: boolean;
  barTitle?: string;
  heading: (board: Board) => string;
  sub?: (board: Board) => string;
  // The state of a page's own data, said in place of the board's. null: nothing is wrong with it. Left out: the board's.
  note?: ReturnType<typeof notice>;
  emptyHeading?: string;
  children: (board: Board) => ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const width = usePageWidth();
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.value = e.contentOffset.y;
  });
  const barH = insets.top + BAR;
  const { board, condition, reason, now, refresh, refreshing } = state;
  const note = own || (own === null && board) ? own : notice(condition, reason, board?.madeAt ?? null, now);
  const pull = useWebPull(scrollY, refresh);
  const wide = bordered(width, broad);

  return (
    <View style={[styles.page, { backgroundColor: theme.bg }]} testID={testID}>
      <View testID="column" style={[styles.column, { maxWidth: columnFor(width, broad), backgroundColor: theme.app }, wide ? { borderLeftWidth: 1, borderRightWidth: 1, borderColor: theme.line } : null]}>
        <Animated.ScrollView
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={{ paddingTop: barH, paddingBottom: 110 + insets.bottom, paddingLeft: Math.max(gutterFor(width), insets.left), paddingRight: Math.max(gutterFor(width), insets.right) }}
          refreshControl={
            Platform.OS === "web" ? undefined : <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.muted} progressViewOffset={barH} />
          }
          {...pull.handlers}
        >
          {Platform.OS === "web" && (pull.distance > 0 || refreshing) ? (
            <View style={[styles.pull, { height: refreshing ? 44 : Math.min(pull.distance, PULL + 20) }]} accessibilityLiveRegion="polite">
              {refreshing ? <ActivityIndicator color={theme.muted} /> : <T variant="footnote" color={theme.muted}>{pull.distance > PULL ? "Release to update" : "Pull to update"}</T>}
            </View>
          ) : null}
          {condition === "loading" && !board ? (
            <Skeleton />
          ) : (
            <View>
              <T variant="largeTitle" role="heading" aria-level={1} accessibilityRole="header" style={styles.heading} testID="heading">
                {board ? heading(board) : emptyHeading}
              </T>
              {board && sub ? (
                <T variant="subhead" color={theme.muted} testID="sub">
                  {sub(board)}
                </T>
              ) : null}
              {note ? <Notice text={note.text} action={note.action} onRetry={refresh} busy={refreshing} /> : null}
              {board ? children(board) : null}
            </View>
          )}
        </Animated.ScrollView>
        <Bar home={home} title={barTitle} scrollY={scrollY} height={barH} board={board} now={now} fresh={condition === "ready"} refresh={refresh} busy={refreshing} />
      </View>
    </View>
  );
}

function Bar({
  home,
  title,
  scrollY,
  height,
  board,
  now,
  fresh,
  refresh,
  busy,
}: {
  home?: boolean;
  title?: string;
  scrollY: { value: number };
  height: number;
  board: Board | null;
  now: Date;
  fresh: boolean;
  refresh: () => Promise<void>;
  busy: boolean;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const width = usePageWidth();
  const router = useRouter();
  const edge = useAnimatedStyle(() => ({ opacity: interpolate(scrollY.value, [20, 44], [0, 1], "clamp") }));
  const mid = useAnimatedStyle(() => ({ opacity: interpolate(scrollY.value, [24, 52], [0, 1], "clamp") }));
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  const fill: ViewStyle =
    Platform.OS === "web"
      ? ({ backgroundColor: theme.barFill, backdropFilter: "saturate(1.6) blur(18px)", WebkitBackdropFilter: "saturate(1.6) blur(18px)" } as ViewStyle)
      : {};
  const updated = board ? updatedLabel(board.madeAt, now) : null;
  return (
    <View style={[styles.bar, { height }]} testID="bar">
      {Platform.OS === "web" ? (
        <View style={[StyleSheet.absoluteFill, fill]} />
      ) : (
        <>
          <BlurView tint={theme.dark ? "systemChromeMaterialDark" : "systemChromeMaterialLight"} intensity={80} style={StyleSheet.absoluteFill} />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.barFill, opacity: 0.5 }]} />
        </>
      )}
      <Animated.View style={[styles.edge, { backgroundColor: theme.line }, edge]} />
      <View style={[styles.barRow, { marginTop: insets.top, paddingLeft: Math.max(gutterFor(width), insets.left), paddingRight: Math.max(gutterFor(width), insets.right) }]}>
        {home ? (
          <>
            <BackLink old />
            <T variant="wordmark" accessibilityLabel="Cain">
              Cain
            </T>
            {updated ? (
              // When it was updated is also the way to update it: one tap, on any device (a desktop has no pull).
              // Its mark is a filled green dot when the read is good and a grey ring when it isn't, so the two
              // differ by shape. While it updates the line says so beside the age of what is on screen, never in its
              // place, and at full strength, so a tap shows it was taken.
              <Press onPress={() => void refresh()} label={busy ? `${updated}. ${UPDATING}` : `${updated}. Update now`} testID="refresh" disabled={busy} dim={false} style={styles.fresh} containerStyle={{ flexShrink: 1 }}>
                <View style={[styles.freshDot, fresh ? { backgroundColor: theme.ok } : { borderWidth: 2, borderColor: theme.muted }]} testID={fresh ? "fresh-dot" : "stale-ring"} />
                <T variant="footnote" color={theme.muted} testID="updated">
                  {busy ? `${updated} · ${UPDATING}` : updated}
                </T>
              </Press>
            ) : null}
          </>
        ) : (
          <>
            <Press onPress={back} label="Back to Home" testID="back" style={styles.back} containerStyle={{ borderRadius: 10 }}>
              <Icon name="back" size={22} color={theme.ink} />
              <T variant="body">Home</T>
            </Press>
            {title ? (
              <Animated.View style={[styles.mid, mid]} pointerEvents="none" aria-hidden>
                <T variant="bodyStrong" numberOfLines={1} testID="bar-title">
                  {title}
                </T>
              </Animated.View>
            ) : null}
            <View style={{ width: 60 }} />
          </>
        )}
      </View>
    </View>
  );
}

function Notice({ text, action, onRetry, busy }: { text: string; action: "retry" | "signin" | null; onRetry: () => void; busy: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.notice, { backgroundColor: theme.soft }]} testID="notice">
      <T variant="subhead" color={theme.ink} role="status" aria-live="polite" accessibilityLiveRegion="polite" style={{ flex: 1 }} testID="notice-text">
        {text}
      </T>
      {action ? (
        <Press
          onPress={action === "signin" ? reloadPage : onRetry}
          label={action === "signin" ? "Sign in again" : "Retry"}
          testID={action === "signin" ? "sign-in" : "retry"}
          disabled={busy}
          style={[styles.noticeBtn, { backgroundColor: theme.card, borderColor: theme.edge }]}
        >
          <T variant="subheadStrong">{action === "signin" ? "Sign in again" : "Retry"}</T>
        </Press>
      ) : null}
    </View>
  );
}

function Skeleton() {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const o = useSharedValue(1);
  useEffect(() => {
    if (!reduced) o.value = withRepeat(withTiming(0.55, { duration: 700 }), -1, true);
  }, [reduced, o]);
  const pulse = useAnimatedStyle(() => ({ opacity: o.value }));
  const bars: ViewStyle[] = [{ width: "40%" }, { width: "85%", height: 38 }, { height: 120 }, { height: 60 }, { height: 60 }];
  return (
    <Animated.View style={[styles.skel, pulse]} accessibilityLabel="Loading" accessibilityRole="progressbar" testID="skeleton">
      {bars.map((b, i) => (
        <View key={i} style={[{ height: 18, borderRadius: 8, backgroundColor: theme.soft2 }, b]} />
      ))}
    </Animated.View>
  );
}

type TouchLike = { nativeEvent: { touches?: readonly { pageY: number }[]; pageY?: number } };

// Web has no native pull to refresh: a pull down from the top of the list, past PULL points, refreshes.
function useWebPull(scrollY: { value: number }, refresh: () => Promise<void>) {
  const [distance, setDistance] = useState(0);
  const start = useRef<number | null>(null);
  if (Platform.OS !== "web") return { distance: 0, handlers: {} };
  const handlers = {
    onTouchStart: (e: TouchLike) => {
      start.current = scrollY.value <= 0 ? (e.nativeEvent.touches?.[0]?.pageY ?? e.nativeEvent.pageY ?? null) : null;
    },
    onTouchMove: (e: TouchLike) => {
      if (start.current === null) return;
      const y = e.nativeEvent.touches?.[0]?.pageY ?? e.nativeEvent.pageY ?? start.current;
      setDistance(Math.max(0, (y - start.current) * 0.5));
    },
    onTouchEnd: () => {
      if (distance > PULL) refresh();
      start.current = null;
      setDistance(0);
    },
  };
  return { distance, handlers };
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center" },
  column: { flex: 1, width: "100%" },
  heading: { marginTop: 10, marginBottom: 6 },
  bar: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 5, overflow: "hidden" },
  edge: { position: "absolute", left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth || 1 },
  barRow: { height: BAR, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  fresh: { flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 10 },
  freshDot: { width: 10, height: 10, borderRadius: 5 },
  back: { flexDirection: "row", alignItems: "center", gap: 2, paddingRight: 8 },
  mid: { position: "absolute", left: 80, right: 80, alignItems: "center", justifyContent: "center", top: 0, bottom: 0 },
  notice: { flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 12, paddingVertical: 10, paddingLeft: 14, paddingRight: 10, marginTop: 14, flexWrap: "wrap" },
  noticeBtn: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  skel: { gap: 12, paddingTop: 18 },
  pull: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
