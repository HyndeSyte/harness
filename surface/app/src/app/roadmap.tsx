import { useRouter } from "expo-router";
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Icon } from "../components/Icon";
import { Empty, IdeaRow, LinkRow, List, NextRow, Section, styles as parts, surface } from "../components/Parts";
import { Press } from "../components/Press";
import { Screen } from "../components/Screen";
import { T } from "../components/Text";
import { useBoard } from "../data";
import { fixesLine, hiddenLine, laterByArea, laterNotes, motionAsOf, motionEmpty, needsLine, roadmap, roadmapLine, unwrittenLine } from "../model";
import { AREA_NAMES } from "../life";
import { useNeeds } from "../needs-live";
import { useSheet } from "../sheet";
import type { Item } from "../snapshot";
import { SPACE, useTheme } from "../theme";

// The rest fold under these, so Later is never a long scroll away.
const NEXT_SHOWN = 8;
const PARTS = Object.entries(AREA_NAMES);
const MOVED = "Cain's own projects with a step in the three days before this update.";

// One tap from Home: how many are in motion (their rows are on In motion's page), then Next, then Later by area.
export default function Roadmap() {
  const state = useBoard();
  const router = useRouter();
  const { openItem } = useSheet();
  const { count } = useNeeds(); // the one number every page says
  return (
    <Screen state={state} barTitle="Roadmap" heading={() => "Roadmap"} sub={(b) => roadmapLine(b, state.now)} testID="roadmap">
      {(board) => {
        const { moving, next } = roadmap(board);
        const at = motionAsOf(board, state.now);
        const row = (i: Item) => <NextRow key={i.id} item={i} onOpen={() => openItem(i, board)} />;
        const needs = needsLine(count);
        const uncounted = [unwrittenLine(board), hiddenLine(board), fixesLine(board)].filter((l): l is string => !!l);
        return (
          <>
            {needs ? <Empty testID="needs-line">{needs}</Empty> : null}
            <Section title={at ? `In motion ${at}` : "In motion"} testID="sec-moving" />
            {moving.length ? (
              <LinkRow title={`${moving.length} in motion`} line={MOVED} label={`${moving.length} in motion. ${MOVED}`} onPress={() => router.push("/in-motion")} testID="moving-row" />
            ) : (
              <LinkRow title={motionEmpty(board)} label={motionEmpty(board)} onPress={() => router.push("/in-motion")} testID="empty-moving" />
            )}
            <Section title="Next" right={next.length > 1 ? "Oldest first" : undefined} testID="sec-next" />
            {next.length ? (
              <List>
                {next.slice(0, NEXT_SHOWN).map(row)}
                {next.length > NEXT_SHOWN ? (
                  <Fold id="next" name="The rest" count={next.length - NEXT_SHOWN} what="more next">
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
                <Fold key={a.id} id={a.id} name={a.name} count={a.items.length + a.putOff.length} what="for later">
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
            <View style={styles.rest}>
              <Fold id="areas" name="By part of life" count={PARTS.length} what="pages">
                {PARTS.map(([id, name]) => (
                  <LinkRow key={id} title={name} label={name} onPress={() => router.push(`/part/${id}`)} testID={`area-row-${id}`} />
                ))}
              </Fold>
            </View>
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
function Fold({ id, name, count, what, children }: { id: string; name: string; count: number; what: string; children: ReactNode }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={parts.list}>
      <Press onPress={() => setOpen(!open)} expanded={open} label={`${name}, ${count} ${what}`} testID={`fold-${id}`} style={[parts.row, surface(theme, true)]}>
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
