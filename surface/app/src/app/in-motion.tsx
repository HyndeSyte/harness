import { Fragment } from "react";
import { Empty, ItemRow, List, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { hiddenLine, inMotion, motionEmpty, motionTitles, notMoving, unchecked, unwrittenLine, workingOn } from "../model";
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
        // Cain's own that can't be checked are the ones his page counts; one that waits or is parked is told apart.
        const { unknown } = workingOn(board);
        const rest = unchecked(board).filter((i) => !unknown.includes(i));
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
            {([["Can't be checked", unknown, "sec-unknown"], ["Waiting or parked, last step unknown", rest, "sec-unknown-rest"]] as const).map(([title, some, id]) =>
              some.length ? (
                <Fragment key={id}>
                  <Section title={title} testID={id} />
                  <List>
                    {some.map((i) => (
                      <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
                    ))}
                  </List>
                </Fragment>
              ) : null,
            )}
            {more ? <Empty testID="unwritten">{more}</Empty> : null}
            {left ? <Empty testID="hidden">{left}</Empty> : null}
          </>
        );
      }}
    </Screen>
  );
}
