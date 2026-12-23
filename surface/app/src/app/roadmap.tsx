import { useRouter } from "expo-router";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, type HostInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../components/Icon";
import { Empty, IdeaRow, LinkRow, List, PlanRow, Section, styles as parts, surface } from "../components/Parts";
import { Press } from "../components/Press";
import { BAR, Screen } from "../components/Screen";
import { T } from "../components/Text";
import { useBoard } from "../data";
import { ageLine, fixesLine, hiddenLine, laterByArea, laterNotes, motionAsOf, motionEmpty, needsLine, roadmap, roadmapLine, unwrittenLine } from "../model";
import { useSheet } from "../sheet";
import type { Item } from "../snapshot";
import { SPACE, useTheme } from "../theme";

// The rest fold under these, so Later is never a long scroll away.
const NEXT_SHOWN = 8;
const MOVED = "Moved in the three days before this update.";

// One tap from Home: how many are in motion (their rows are on In motion's page), then Next, then Later by area.
export default function Roadmap() {
  const state = useBoard();
  const router = useRouter();
  const { openItem } = useSheet();
  const one = useState(""); // the fold that is open: one at a time
  return (
    <Screen state={state} barTitle="Roadmap" heading={() => "Roadmap"} sub={(b) => roadmapLine(b, state.now)} testID="roadmap">
      {(board) => {
        const { moving, next } = roadmap(board);
        const at = motionAsOf(board, state.now);
        const row = (i: Item) => (
          <PlanRow key={i.id} title={i.title} waits={`Waiting on: ${i.waits ?? "Nothing right now"}`} age={ageLine(i, state.now)} onOpen={() => openItem(i, board)} testID={`row-${i.id}`} />
        );
        const needs = needsLine(board);
        const uncounted = [unwrittenLine(board), hiddenLine(board), fixesLine(board)].filter((l): l is string => !!l);
        return (
          <>
            {needs ? <Empty testID="needs-line">{needs}</Empty> : null}
            <Section title={at ? `In motion ${at}` : "In motion"} testID="sec-moving" />
            {moving.length ? (
              <LinkRow title={`${moving.length} in motion`} line={MOVED} label={`${moving.length} in motion. ${MOVED}`} onPress={() => router.push("/in-motion")} testID="moving-row" />
            ) : (
              <Empty testID="empty-moving">{motionEmpty(board)}</Empty>
            )}
            <Section title="Next" right={next.length > 1 ? "Oldest first" : undefined} testID="sec-next" />
            {next.length ? (
              <List>
                {next.slice(0, NEXT_SHOWN).map(row)}
                {next.length > NEXT_SHOWN ? (
                  <Fold one={one} id="next" name="The rest" count={next.length - NEXT_SHOWN} what="more next">
                    {next.slice(NEXT_SHOWN).map(row)}
                  </Fold>
                ) : null}
              </List>
            ) : (
              <Empty testID="empty-next">Nothing is waiting its turn.</Empty>
            )}
            <Section title="Later" testID="sec-later" />
            <List>
              {laterByArea(board).map((a) => (
                <Fold key={a.id} one={one} id={a.id} name={a.name} count={a.items.length + a.putOff.length} what="for later">
                  {a.items.map(row)}
                  {a.putOff.map((r, i) => (
                    <IdeaRow key={i} row={r} />
                  ))}
                </Fold>
              ))}
              {laterNotes(board).map((l) => (
                <Empty key={l} testID="later-note">
                  {l}
                </Empty>
              ))}
            </List>
            {uncounted.length ? (
              <View style={styles.rest} testID="not-listed">
                {uncounted.map((l) => (
                  <Empty key={l}>{l}</Empty>
                ))}
              </View>
            ) : null}
          </>
        );
      }}
    </Screen>
  );
}

// A part of a list, closed to its name and how many until tapped.
function Fold({ one: [now, setNow], id, name, count, what, children }: { one: [string, (id: string) => void]; id: string; name: string; count: number; what: string; children: ReactNode }) {
  const theme = useTheme();
  const open = now === id;
  const insets = useSafeAreaInsets();
  const ref = useRef<HostInstance>(null);
  // One above it may have closed as it opened, which would carry its name off the top. Clear of the bars, as Read is.
  useLayoutEffect(() => {
    const el: unknown = ref.current;
    if (!open || Platform.OS !== "web" || !(el instanceof HTMLElement)) return;
    el.style.scrollMarginTop = `${insets.top + BAR + SPACE.sm}px`;
    el.style.scrollMarginBottom = `${insets.bottom + 110}px`;
    el.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  return (
    <View style={parts.list}>
      <Press pressRef={ref} onPress={() => setNow(open ? "" : id)} expanded={open} label={`${name}, ${count} ${what}`} testID={`fold-${id}`} style={[parts.row, surface(theme, true)]}>
        <T variant="lede" style={{ flex: 1 }}>
          {name}
        </T>
        <T variant="subhead" color={theme.muted} style={{ fontVariant: ["tabular-nums"] }}>
          {count}
        </T>
        <View style={{ transform: [{ rotate: open ? "-90deg" : "90deg" }] }}>
          <Icon name="chev" size={20} color={theme.muted} />
        </View>
      </Press>
      {open ? <View style={[parts.list, styles.inside]}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  rest: { marginTop: SPACE.xl },
  inside: { paddingLeft: SPACE.md, paddingBottom: SPACE.sm },
});
