import { Screen } from "../components/Screen";
import { useBoard } from "../data";

// An address with no page (an old or mistyped link). Home is where it is on every page, at the top; whether the update
// came makes no difference here, so nothing is said of it.
export default function NotFound() {
  const state = useBoard();
  const says = "There's no page at this address.";
  return (
    <Screen state={{ ...state, condition: "ready" }} toHome heading={() => says} emptyHeading={says} testID="not-found">
      {() => null}
    </Screen>
  );
}
