import { StyleSheet, View } from "react-native";
import { useSaw } from "../components/Alerts";
import { AnswerBlock } from "../components/Answer";
import { LockedAsks } from "../components/Lock";
import { Empty, MoreCard, NeedCard, Section, WaitCard } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { useLock } from "../lock";
import { askId, liveAsks, moreAsks, needCount, needsYou, things } from "../model";
import { useSheet } from "../sheet";

const waitingLine = (n: number) => (n ? `${things(n).charAt(0).toUpperCase()}${things(n).slice(1)} waiting on you.` : "Nothing is waiting on you.");

// Every thing that needs him, when Home has more than it shows.
export default function NeedsYou() {
  const state = useBoard();
  const { openItem, openTalk } = useSheet();
  const open = useLock() === "open";
  useSaw(state.board && open ? liveAsks(state.board).map(askId) : []);
  return (
    <Screen state={state} barTitle="Needs you" heading={() => "Needs you"} sub={(b) => waitingLine(needCount(b))} testID="needs-you">
      {(board) => {
        // Live asks first (each opens its message in Discord, or is answered here: set-up, Clear these and
        // the lines of answers whose rows have left come before them), then the things to do from his list.
        const live = liveAsks(board);
        const asks = needsYou(board);
        const more = moreAsks(board);
        // What can't be read yet is one card with the way to open it.
        const plain = open ? live : [];
        const todo = open ? asks : [];
        const all = needCount(board);
        return (
          <>
            <Section title="Waiting on you" need={all > 0} testID="sec-all-needs" />
            <View style={styles.cards}>
              <AnswerBlock rows={live} results={board.answers} now={state.now} clear locked={!open && all > 0} />
              {all ? (
                <>
                  {open ? null : <LockedAsks rows={live} older={asks.length} more={more} dm={board.dmLink} />}
                  {plain.map((w) => (
                    <WaitCard key={w.link} wait={w} now={state.now} results={board.answers} />
                  ))}
                  {open && more && board.dmLink ? <MoreCard count={more} link={board.dmLink} /> : null}
                  {todo.map((i) => (
                    <NeedCard key={i.id} item={i} ask={board.asks?.[i.id]} now={state.now} onOpen={(it) => openItem(it, board)} onTalk={openTalk} />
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
