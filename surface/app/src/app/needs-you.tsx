import { StyleSheet, View } from "react-native";
import { useSaw } from "../components/Alerts";
import { AnswerBlock } from "../components/Answer";
import { Empty, MoreCard, NeedCard, Section, WaitCard } from "../components/Parts";
import { PrivateAsk } from "../components/Lock";
import { useShut } from "../asks";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { askId, liveAsks, moreAsks, needCount, needsYou, things } from "../model";
import { useSheet } from "../sheet";

const waitingLine = (n: number) => (n ? `${things(n).charAt(0).toUpperCase()}${things(n).slice(1)} waiting on you.` : "Nothing is waiting on you.");

// Every thing that needs him, when Home has more than it shows.
export default function NeedsYou() {
  const state = useBoard();
  const shut = useShut(state.board);
  const { openItem, openTalk } = useSheet();
  useSaw(state.board ? liveAsks(state.board).filter((w) => !shut(w)).map(askId) : []);
  return (
    <Screen state={state} barTitle="Needs you" heading={() => "Needs you"} sub={(b) => waitingLine(needCount(b))} testID="needs-you">
      {(board) => {
        // Live asks first (each opens its message in Discord, or is answered here: set-up, Clear these and
        // the lines of answers whose rows have left come before them), then the things to do from his list.
        const live = liveAsks(board);
        const asks = needsYou(board);
        const more = moreAsks(board);
        return (
          <>
            <Section title="Waiting on you" need={live.length + more + asks.length > 0} testID="sec-all-needs" />
            <View style={styles.cards}>
              <AnswerBlock rows={live} results={board.answers} now={state.now} shut={shut} clear />
              {live.length + more + asks.length ? (
                <>
                  {live.map((w) => (
                    shut(w) ? <PrivateAsk key={w.link} name={shut(w)!} /> : <WaitCard key={w.link} wait={w} now={state.now} results={board.answers} />
                  ))}
                  {more && board.dmLink ? <MoreCard count={more} link={board.dmLink} /> : null}
                  {asks.map((i) => (
                    shut({ text: i.title, item: i.id }) ? <PrivateAsk key={i.id} name={shut({ text: i.title, item: i.id })!} /> : <NeedCard key={i.id} item={i} ask={board.asks?.[i.id]} now={state.now} onOpen={(it) => openItem(it, board)} onTalk={openTalk} />
                  ))}
                </>
              ) : (
                <Empty testID="empty-needs">Nothing needs you right now.</Empty>
              )}
            </View>
          </>
        );
      }}
    </Screen>
  );
}

const styles = StyleSheet.create({ cards: { gap: 10 } });
