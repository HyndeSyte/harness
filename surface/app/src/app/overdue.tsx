import { Empty, ItemRow, List, Section } from "../components/Parts";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { elsewhereLine, overdueLine, overdueOf, overdueRows } from "../model";
import { useSheet } from "../sheet";

// Overdue: what Home's count is made of. The things with a promise past its date, the latest first, each opening
// its own sheet; a promise on something this update doesn't show is counted in one line, so the two agree.
export default function Overdue() {
  const state = useBoard();
  const { openItem } = useSheet();
  return (
    <Screen state={state} barTitle="Overdue" heading={() => "Overdue"} sub={() => "Promises past their date and not kept."} testID="overdue">
      {(board) => {
        const { rows, elsewhere } = overdueRows(board, state.now);
        const line = overdueLine(board, state.now);
        if (!overdueOf(board)?.count) return <Empty testID="overdue-none">{line}</Empty>;
        return (
          <>
            <Section title={line} testID="sec-overdue" />
            <List>
              {rows.map(({ item, note }) => (
                <ItemRow key={item.id} item={item} board={board} onOpen={openItem} note={note} />
              ))}
            </List>
            {elsewhere ? <Empty testID="overdue-elsewhere">{elsewhereLine(elsewhere, rows.length > 0)}</Empty> : null}
          </>
        );
      }}
    </Screen>
  );
}
