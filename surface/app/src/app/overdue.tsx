import { Empty, ItemRow, List, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { elsewhereLine, overdueLine, overdueItems, overdueOf } from "../model";
import { useSheet } from "../sheet";

// What Home's count is made of; a promise on something this update doesn't show is counted in one line.
export default function Overdue() {
  const state = useBoard();
  const { openItem } = useSheet();
  return (
    <Screen state={state} barTitle="Overdue" heading={() => "Overdue"} sub={() => "Promises past their date and not kept."} testID="overdue">
      {(board) => {
        const { items, elsewhere } = overdueItems(board);
        const line = overdueLine(board, state.now);
        if (!overdueOf(board)?.count) return <Empty testID="overdue-none">{line}</Empty>;
        return (
          <>
            <Section title={line} testID="sec-overdue" />
            <List>
              {items.map((i) => (
                <ItemRow key={i.id} item={i} board={board} onOpen={openItem} late />
              ))}
            </List>
            {elsewhere ? <Empty testID="overdue-elsewhere">{elsewhereLine(elsewhere, items.length > 0)}</Empty> : null}
          </>
        );
      }}
    </Screen>
  );
}
