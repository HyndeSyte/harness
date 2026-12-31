import { useLocalSearchParams } from "expo-router";
import { StyleSheet, View } from "react-native";
import { LockedPage } from "../../components/Lock";
import { Card, Empty, IdeaRow, ItemRow, List, Section } from "../../components/Parts";
import { Screen } from "../../components/Screen";
import { T } from "../../components/Text";
import { useBoard } from "../../data";
import { isLocked, useLock } from "../../lock";
import { areaName, areaSub, dockSub, fixesTotal, inArea, isArea, laterNotes, THEME_LABEL, themeCount, themeCountSpoken } from "../../model";
import type { Area, Board } from "../../snapshot";
import { useSheet } from "../../sheet";
import { useTheme } from "../../theme";

// One area's page, at /area/<id>, one of the nine fixed ids. Dry dock has its own shape: what he asked
// for about Cain, then Cain's own fixes counted by theme.
export default function AreaScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const state = useBoard();
  const { openItem } = useSheet();
  const lock = useLock();
  if (isLocked(id) && lock !== "open") return <LockedPage testID={`area-${id}`} />;
  if (!isArea(id)) {
    return (
      <Screen state={state} barTitle="Areas" heading={() => "There is no area by that name."} testID="no-area">
        {() => null}
      </Screen>
    );
  }
  const name = areaName(id);
  if (id === "dock") {
    return (
      <Screen state={state} barTitle={name} heading={() => name} sub={dockSub} testID="area-dock">
        {(board) => <DryDock board={board} onOpen={openItem} />}
      </Screen>
    );
  }
  return (
    <Screen state={state} barTitle={name} heading={() => name} sub={(b) => areaSub(b, id)} testID={`area-${id}`}>
      {(board) => {
        const items = inArea(board, id);
        return (
          <>
            <Section title="On the list" testID="sec-list" />
            {items.length ? (
              <List>
                {items.map((i) => (
                  <ItemRow key={i.id} item={i} board={board} onOpen={openItem} late />
                ))}
              </List>
            ) : (
              <Empty testID="empty-list">{`Nothing in ${name} is open.`}</Empty>
            )}
            <Saved board={board} area={id} />
          </>
        );
      }}
    </Screen>
  );
}

// The area's ideas put off, none started; no section when it has none. A list that can't be read says so.
function Saved({ board, area }: { board: Board; area: Area }) {
  const ideas = board.later?.list.filter((r) => r.area === area);
  if (ideas && !ideas.length) return null;
  return (
    <>
      <Section title="Saved for later" testID="sec-saved" />
      {ideas ? (
        <List>
          {ideas.map((r, i) => (
            <IdeaRow key={i} row={r} />
          ))}
        </List>
      ) : (
        <Empty testID="saved-note">{laterNotes(board)[0]}</Empty>
      )}
    </>
  );
}

function DryDock({ board, onOpen }: { board: Board; onOpen: (i: Board["items"][number], b: Board) => void }) {
  const theme = useTheme();
  const asked = inArea(board, "dock");
  const themes = board.themes.filter((t) => t.count > 0);
  const total = fixesTotal(board);
  return (
    <>
      <Section title="You asked for" testID="sec-asked" />
      {asked.length ? (
        <List>
          {asked.map((i) => (
            <ItemRow key={i.id} item={i} board={board} onOpen={onOpen} late />
          ))}
        </List>
      ) : (
        <Empty testID="empty-asked">Nothing you asked for is open.</Empty>
      )}
      <Section title="Cain's own fixes" right={total ? String(total) : undefined} testID="sec-fixes" />
      {themes.length ? (
        <Card style={{ gap: 0, paddingVertical: 4 }}>
          {themes.map((t, i) => {
            const l = THEME_LABEL[t.theme];
            return (
              <View
                key={t.theme}
                style={[styles.theme, i ? { borderTopWidth: 1, borderTopColor: theme.line } : null]}
                accessible
                accessibilityLabel={`${l.title}: ${themeCountSpoken(t)}. ${l.about}`}
                testID={`theme-${t.theme}`}
              >
                <View style={styles.themeTop}>
                  <T variant="bodyStrong" style={{ flex: 1 }}>
                    {l.title}
                  </T>
                  <T variant="footnote" color={theme.muted} style={{ fontVariant: ["tabular-nums"] }} testID={`theme-${t.theme}-n`}>
                    {themeCount(t)}
                  </T>
                </View>
                <T variant="subhead" color={theme.muted}>
                  {l.about}
                </T>
              </View>
            );
          })}
        </Card>
      ) : (
        <Empty testID="empty-fixes">No fixes open right now.</Empty>
      )}
      <T variant="footnote" color={theme.muted} style={{ marginTop: 28 }} testID="dock-foot">
        Paused means a check found problems, and Cain is making the fix smaller before trying again.
      </T>
      <Saved board={board} area="dock" />
    </>
  );
}

const styles = StyleSheet.create({
  theme: { paddingVertical: 12, gap: 3 },
  themeTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 10 },
});
