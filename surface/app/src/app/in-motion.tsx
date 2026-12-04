import { Empty, ItemRow, List, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { hiddenLine, inMotion, unwrittenLine } from "../model";
import { useSheet } from "../sheet";

// In motion: everything that doesn't need him, each saying who has it and what it waits on.
export default function InMotion() {
  const state = useBoard();
  const { openItem } = useSheet();
  return (
    <Screen state={state} barTitle="In motion" heading={() => "Moving for you"} sub={() => "Each one says who has it and what it waits on."} testID="in-motion">
      {(board) => {
        const items = inMotion(board);
        const more = unwrittenLine(board);
        const left = hiddenLine(board);
        return (
          <>
            <Section title="On the list" testID="sec-list" />
            {items.length ? (
              <List>
                {items.map((i) => (
                  <ItemRow key={i.id} item={i} onOpen={openItem} />
                ))}
              </List>
            ) : (
              <Empty testID="empty-list">Nothing is moving right now.</Empty>
            )}
            {more ? <Empty testID="unwritten">{more}</Empty> : null}
            {left ? <Empty testID="hidden">{left}</Empty> : null}
          </>
        );
      }}
    </Screen>
  );
}
