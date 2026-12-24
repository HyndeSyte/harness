import { useRouter } from "expo-router";
import { useContext } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { AlertNotes, Alerts, useSaw } from "../components/Alerts";
import { AnswerBlock } from "../components/Answer";
import { Listen, Read } from "../components/Listen";
import { Empty, ItemRow, LinkRow, List, NeedCard, Section, Tile, WaitCard } from "../components/Parts";
import { Screen } from "../components/Screen";
import { FontScale } from "../components/Text";
import { useBoard } from "../data";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AREA_LIST, CARDS_ON_HOME, SPLIT_GAP, askId, homeLayout, liveAsks, motionSummary, needCount, needsYou, nextFromCain, overdueKnown, overdueLine, overdueOldest, roadmapLine, stateLine } from "../model";
import { useSheet } from "../sheet";
import { placeOf, useReading } from "../speech";
import { contentWidth } from "../theme";
import { longDate } from "../time";

// Home reads top to bottom as three things: what needs him (the one tinted card), what Cain is doing
// (Next from Cain, then In motion) and his life (the nine areas). Always in that order, each section
// present even when empty. Whether alerts are on for this device comes last.
export default function Home() {
  const state = useBoard();
  const router = useRouter();
  const { openItem, openTalk } = useSheet();
  const { width } = useWindowDimensions();
  // On a desktop, two columns: what needs him and what Cain is doing down the left, his life on the right, so
  // neither column is left empty under one card. With more cards than a phone shows, the left is long enough
  // without what Cain is doing, which then goes under the tiles (they keep their place).
  // Sized from the width Screen gives its content (less its hairlines and the safe-area insets).
  const { twoUp, main, side: sideW, tileW } = homeLayout(width, contentWidth(width, true, useSafeAreaInsets()), useContext(FontScale));
  const cardsShown = twoUp ? CARDS_ON_DESKTOP : CARDS_ON_HOME;
  useSaw(state.board ? liveAsks(state.board).slice(0, cardsShown).map(askId) : []);
  const reading = useReading();
  return (
    <Screen state={state} home heading={(b) => stateLine(b, state.now)} sub={() => longDate(state.now)} testID="home">
      {(board) => {
        // Live asks first (what waits on his tap in Discord), then the things to do; one count for both.
        const live = liveAsks(board);
        const asks = needsYou(board);
        const total = needCount(board);
        const liveShown = live.slice(0, cardsShown);
        const asksShown = asks.slice(0, cardsShown - liveShown.length);
        const shown = [...liveShown.map(askId), ...asksShown.map((i) => i.id)];
        const next = nextFromCain(board);
        const motion = motionSummary(board, state.now);
        const lateLine = overdueLine(board, state.now);
        const oldest = overdueOldest(board, state.now);
        const plan = roadmapLine(board, state.now);
        const cainAside = twoUp && total > CARDS_ON_HOME;
        const needs = (
          <>
            <Section title="Needs you" need={total > 0} testID="sec-needs" />
            <AnswerBlock rows={live} results={board.answers} now={state.now} gapBelow />
            {total ? (
              <View style={styles.cards}>
                {liveShown.map((w) => (
                  <Read key={w.link} on={reading === askId(w)}>
                    <WaitCard wait={w} now={state.now} results={board.answers} />
                  </Read>
                ))}
                {asksShown.map((i) => (
                  <Read key={i.id} on={reading === i.id}>
                    <NeedCard item={i} ask={board.asks?.[i.id]} now={state.now} onOpen={(it) => openItem(it, board)} onTalk={openTalk} />
                  </Read>
                ))}
                {total > cardsShown ? (
                  <Read on={reading !== null && placeOf(reading, board, state.now, shown) === "all"}>
                    <LinkRow
                      title={`Show all ${total}`}
                      line={`${total - cardsShown} more need you.`}
                      label={`Show all ${total} that need you`}
                      onPress={() => router.push("/needs-you")}
                      testID="show-all"
                    />
                  </Read>
                ) : null}
              </View>
            ) : (
              <Empty testID="empty-needs">Nothing needs you right now.</Empty>
            )}
          </>
        );
        const cain = (
          <>
            <Section title="Next from Cain" testID="sec-next" />
            {next.length ? (
              <List>
                {next.map((i) => (
                  <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
                ))}
              </List>
            ) : (
              <Empty testID="empty-next">Nothing new from Cain yet.</Empty>
            )}

            <Section title="In motion" testID="sec-motion" />
            {motion.line ? (
              <LinkRow title={motion.title} line={motion.line} label={`In motion: ${motion.title}. ${motion.line}`} onPress={() => router.push("/in-motion")} testID="motion-row" />
            ) : (
              <Empty testID="empty-motion">Nothing is moving right now.</Empty>
            )}
            <View style={{ marginTop: 8, gap: 8 }}>
              <LinkRow title="Roadmap" line={plan} label={`Roadmap. ${plan}`} onPress={() => router.push("/roadmap")} testID="roadmap-row" />
              {!overdueKnown(board) ? null : oldest ? (
                <LinkRow title={lateLine} line={oldest} label={`${lateLine}. ${oldest}`} onPress={() => router.push("/overdue")} testID="overdue-row" />
              ) : (
                <Empty testID="overdue-none">{lateLine}</Empty>
              )}
            </View>
          </>
        );
        const life = (
          <>
            <Section title="Your life" testID="sec-areas" />
            <View style={styles.grid} testID="tiles">
              {AREA_LIST.map((a) => (
                <Tile key={a.id} board={board} area={a.id} width={tileW} onOpen={(id) => router.push(`/area/${id}`)} />
              ))}
            </View>
          </>
        );
        const page = twoUp ? (
          <View style={styles.split} testID="split">
            <View style={{ width: main }} testID="split-main">
              {needs}
              {cainAside ? null : cain}
            </View>
            <View style={{ width: sideW }} testID="split-side">
              {life}
              {cainAside ? cain : null}
              <Alerts />
            </View>
          </View>
        ) : (
          <>
            {needs}
            {cain}
            {life}
            <Alerts />
          </>
        );
        return (
          <>
            <AlertNotes />
            <Listen board={board} now={state.now} shown={shown} />
            {page}
          </>
        );
      }}
    </Screen>
  );
}

// On a desktop Home shows this many Needs you cards before Show all, and this gap between its columns.
const CARDS_ON_DESKTOP = 8;

const styles = StyleSheet.create({
  split: { flexDirection: "row", alignItems: "flex-start", gap: SPLIT_GAP },
  cards: { gap: 12 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
