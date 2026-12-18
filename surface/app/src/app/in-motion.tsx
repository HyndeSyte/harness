import { Empty, ItemRow, List, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { hiddenLine, inMotion, movedLine, notMoving, unwrittenLine } from "../model";
import { useSheet } from "../sheet";

// In motion: what doesn't need him, split by proof. Moving now is what had a recorded step in the last
// three days; Not moving is the rest, each row saying when it last moved, so nothing idle reads as moving.
export default function InMotion() {
  const state = useBoard();
  const { openItem } = useSheet();
  return (
    <Screen state={state} barTitle="In motion" heading={() => "Moving for you"} sub={() => "Moving now means a recorded step in the last three days."} testID="in-motion">
      {(board) => {
        const items = inMotion(board);
        const still = notMoving(board);
        const more = unwrittenLine(board);
        const left = hiddenLine(board);
        return (
          <>
            <Section title="Moving now" testID="sec-list" />
            {items.length ? (
              <List>
                {items.map((i) => (
                  <ItemRow key={i.id} item={i} onOpen={openItem} moved={movedLine(i, state.now)} />
                ))}
              </List>
            ) : (
              <Empty testID="empty-list">Nothing has moved in the last three days.</Empty>
            )}
            {still.length ? (
              <>
                <Section title="Not moving" testID="sec-still" />
                <List>
                  {still.map((i) => (
                    <ItemRow key={i.id} item={i} onOpen={openItem} moved={movedLine(i, state.now)} still />
                  ))}
                </List>
              </>
            ) : null}
            {more ? <Empty testID="unwritten">{more}</Empty> : null}
            {left ? <Empty testID="hidden">{left}</Empty> : null}
          </>
        );
      }}
    </Screen>
  );
}
