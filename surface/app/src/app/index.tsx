import { useRouter } from "expo-router";
import { useContext } from "react";
import { StyleSheet, View, useWindowDimensions } from "react-native";
import { Empty, ItemRow, LinkRow, List, NeedCard, Section, Tile } from "../components/Parts";
import { Screen } from "../components/Screen";
import { FontScale } from "../components/Text";
import { useBoard } from "../data";
import { AREA_LIST, CARDS_ON_HOME, tileColumns, motionSummary, needsYou, nextFromCain, stateLine } from "../model";
import { useSheet } from "../sheet";
import { WIDE_AT, columnFor, gutterFor } from "../theme";
import { longDate } from "../time";

// Home: the state line, Needs you, Next from Cain, In motion and the nine areas, always in that order,
// each section present even when empty.
export default function Home() {
  const state = useBoard();
  const router = useRouter();
  const { openItem, openTalk } = useSheet();
  const { width } = useWindowDimensions();
  // Dec 3: on a desktop, two columns, what needs him on the left and the rest on the right.
  const twoUp = width >= WIDE_AT;
  const inner = Math.min(width, columnFor(width, true)) - 2 * gutterFor(width);
  const sideW = twoUp ? Math.floor((inner - SPLIT_GAP) * 0.44) : inner;
  const cols = tileColumns(sideW, useContext(FontScale));
  const tileW = Math.floor((sideW - 8 * (cols - 1)) / cols);
  const cardsShown = twoUp ? CARDS_ON_DESKTOP : CARDS_ON_HOME;
  return (
    <Screen state={state} home heading={stateLine} sub={() => longDate(state.now)} testID="home">
      {(board) => {
        const asks = needsYou(board);
        const next = nextFromCain(board);
        const motion = motionSummary(board);
        const needs = (
          <>
            <Section title="Needs you" need={asks.length > 0} testID="sec-needs" />
            {asks.length ? (
              <View style={styles.cards}>
                {asks.slice(0, cardsShown).map((i) => (
                  <NeedCard key={i.id} item={i} ask={board.asks?.[i.id]} now={state.now} onOpen={openItem} onTalk={openTalk} />
                ))}
                {asks.length > cardsShown ? (
                  <LinkRow
                    title={`Show all ${asks.length}`}
                    line={`${asks.length - cardsShown} more need you.`}
                    label={`Show all ${asks.length} that need you`}
                    onPress={() => router.push("/needs-you")}
                    testID="show-all"
                  />
                ) : null}
              </View>
            ) : (
              <Empty testID="empty-needs">Nothing needs you right now.</Empty>
            )}
          </>
        );
        const rest = (
          <>
            <Section title="Next from Cain" testID="sec-next" />
            {next.length ? (
              <List>
                {next.map((i) => (
                  <ItemRow key={i.id} item={i} onOpen={openItem} />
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

            <Section title="Your life" testID="sec-areas" />
            <View style={styles.grid} testID="tiles">
              {AREA_LIST.map((a) => (
                <Tile key={a.id} board={board} area={a.id} width={tileW} onOpen={(id) => router.push(`/area/${id}`)} />
              ))}
            </View>
          </>
        );
        return twoUp ? (
          <View style={styles.split} testID="split">
            <View style={styles.main}>{needs}</View>
            <View style={{ width: sideW }}>{rest}</View>
          </View>
        ) : (
          <>
            {needs}
            {rest}
          </>
        );
      }}
    </Screen>
  );
}

// On a desktop Home shows this many Needs you cards before Show all, and this gap between its columns.
const CARDS_ON_DESKTOP = 8;
const SPLIT_GAP = 40;

const styles = StyleSheet.create({
  split: { flexDirection: "row", alignItems: "flex-start", gap: SPLIT_GAP },
  main: { flex: 1, minWidth: 0 },
  cards: { gap: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
