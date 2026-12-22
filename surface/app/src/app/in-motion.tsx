import { Empty, ItemRow, List, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { hiddenLine, inMotion, motionEmpty, motionTitles, notMoving, unchecked, unwrittenLine } from "../model";
import { useSheet } from "../sheet";

// In motion: what doesn't need him, split by proof. Moving now is what had a recorded step in the three
// days before the snapshot was made; Not moving is the rest, each row saying when it last moved, measured
// against the same made_at as its section (model.ts), so nothing idle reads as moving. With an old
// snapshot the section titles say when they were true ("Moving as of Monday").
export default function InMotion() {
  const state = useBoard();
  const { openItem } = useSheet();
  return (
    <Screen state={state} barTitle="In motion" heading={() => "What doesn't need you"} sub={() => "Moving means a recorded step in the three days before this update."} testID="in-motion">
      {(board) => {
        const items = inMotion(board);
        const still = notMoving(board);
        const unknown = unchecked(board);
        const titles = motionTitles(board, state.now);
        const more = unwrittenLine(board);
        const left = hiddenLine(board);
        return (
          <>
            <Section title={titles.moving} testID="sec-list" />
            {items.length ? (
              <List>
                {items.map((i) => (
                  <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
                ))}
              </List>
            ) : (
              <Empty testID="empty-list">{motionEmpty(board)}</Empty>
            )}
            {still.length ? (
              <>
                <Section title={titles.still} testID="sec-still" />
                <List>
                  {still.map((i) => (
                    <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
                  ))}
                </List>
              </>
            ) : null}
            {unknown.length ? (
              <>
                <Section title="Can't be checked" testID="sec-unknown" />
                <List>
                  {unknown.map((i) => (
                    <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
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
