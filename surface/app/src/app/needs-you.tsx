import { StyleSheet, View } from "react-native";
import { Empty, NeedCard, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { needsYou, things } from "../model";
import { useSheet } from "../sheet";

const waitingLine = (n: number) => (n ? `${things(n).charAt(0).toUpperCase()}${things(n).slice(1)} waiting on you.` : "Nothing is waiting on you.");

// Every thing that needs him, when Home has more than it shows.
export default function NeedsYou() {
  const state = useBoard();
  const { openItem, openTalk } = useSheet();
  return (
    <Screen state={state} barTitle="Needs you" heading={() => "Needs you"} sub={(b) => waitingLine(needsYou(b).length)} testID="needs-you">
      {(board) => {
        const asks = needsYou(board);
        return (
          <>
            <Section title="Waiting on you" need={asks.length > 0} testID="sec-all-needs" />
            {asks.length ? (
              <View style={styles.cards}>
                {asks.map((i) => (
                  <NeedCard key={i.id} item={i} ask={board.asks?.[i.id]} now={state.now} onOpen={openItem} onTalk={openTalk} />
                ))}
              </View>
            ) : (
              <Empty testID="empty-needs">Nothing needs you right now.</Empty>
            )}
          </>
        );
      }}
    </Screen>
  );
}

const styles = StyleSheet.create({ cards: { gap: 10 } });
