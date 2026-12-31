// Where a tap on a thing leads: one with a question open goes to its decision page, any other to its own sheet. One that is
// here short (src/sums.ts) opens its sheet too, which has the rest once the lock is open, and the same tap asks for that.
import { useRouter } from "expo-router";
import { useDoor } from "./components/Lock";
import type { One } from "./life";
import { useSheet } from "./sheet";
import { isBlind } from "./sums";

export function useGoThing(): (t: One) => void {
  const router = useRouter();
  const { openThing } = useSheet();
  const { start } = useDoor();
  return (t) => {
    if (!isBlind(t)) return t.choice && !t.end ? router.push(`/decide/${t.k}`) : openThing(t);
    openThing(t);
    start();
  };
}
