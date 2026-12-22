import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Icon } from "../components/Icon";
import { Empty, ItemRow, List, Section, sentences, styles as parts, surface } from "../components/Parts";
import { Press } from "../components/Press";
import { Screen } from "../components/Screen";
import { T } from "../components/Text";
import { useBoard } from "../data";
import { ageLine, fixesLine, hiddenLine, laterByArea, laterNotes, motionAsOf, motionEmpty, needsLine, putOffAge, roadmap, roadmapLine, unwrittenLine } from "../model";
import { useSheet } from "../sheet";
import type { Item, LaterRow } from "../snapshot";
import { SPACE, useTheme } from "../theme";

// How many Next rows stand open; the rest fold under them, so Later is never a long scroll away.
const NEXT_SHOWN = 8;

// The Roadmap, one tap from Home: everything in motion, then what comes next in the open list's order with what
// each waits on, then what is for later, folded by area. Every item that isn't his move is in exactly one of the
// three (model.ts, roadmap), and what is counted but not listed is said in a line, so nothing goes missing quietly.
export default function Roadmap() {
  const state = useBoard();
  const { openItem } = useSheet();
  return (
    <Screen state={state} barTitle="Roadmap" heading={() => "Roadmap"} sub={(b) => roadmapLine(b, state.now)} testID="roadmap">
      {(board) => {
        const { moving, next } = roadmap(board);
        const at = motionAsOf(board, state.now);
        const row = (i: Item) => <PlanRow key={i.id} item={i} now={state.now} onOpen={() => openItem(i, board)} />;
        const needs = needsLine(board);
        const uncounted = [unwrittenLine(board), hiddenLine(board), fixesLine(board)].filter((l): l is string => !!l);
        return (
          <>
            {needs ? <Empty testID="needs-line">{needs}</Empty> : null}
            <Section title={at ? `In motion ${at}` : "In motion"} testID="sec-moving" />
            {moving.length ? (
              <List>
                {moving.map((i) => (
                  <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
                ))}
              </List>
            ) : (
              <Empty testID="empty-moving">{motionEmpty(board)}</Empty>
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
                    <IdeaRow key={i} row={r} now={state.now} />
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

// One thing not moving yet, kept short to scan: what it is, what it waits on, how old it is. One tap opens its sheet.
function PlanRow({ item, now, onOpen }: { item: Item; now: Date; onOpen: () => void }) {
  const theme = useTheme();
  const waits = `Waiting on: ${item.waits ?? "Nothing right now"}`;
  const age = ageLine(item, now);
  return (
    <Press onPress={onOpen} label={sentences(item.title, waits, age)} hint="Opens where it stands" testID={`row-${item.id}`} style={[parts.row, surface(theme, false)]}>
      <View style={parts.rowText}>
        <T variant="bodyStrong">{item.title}</T>
        <T variant="subhead" color={theme.muted}>
          {waits}
        </T>
        {age ? (
          <T variant="footnote" color={theme.muted} testID={`age-${item.id}`}>
            {age}
          </T>
        ) : null}
      </View>
    </Press>
  );
}

// An idea put off, with no work started: what it is and how old. There is no more to open, so it is no button.
function IdeaRow({ row, now }: { row: LaterRow; now: Date }) {
  const theme = useTheme();
  const age = putOffAge(row, now);
  return (
    <View style={[parts.row, surface(theme, false)]} testID="idea">
      <View style={parts.rowText}>
        <T variant="bodyStrong">{row.title}</T>
        {age ? (
          <T variant="footnote" color={theme.muted}>
            {age}
          </T>
        ) : null}
      </View>
    </View>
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
