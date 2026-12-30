// What he can do to a thing: the one place its buttons come from. The rows and the sheet draw what this gives and nothing
// else, so a button is on the screen only when it can be sent, and only on a thing that is there whole. That is asked
// again as he taps: a button drawn while the lock was open does nothing once it is shut.
import type { One } from "./life";
import { isLocked, lockNow } from "./lock";
import { isBlind } from "./sums";
import { useTaps } from "./taps";

export interface Act {
  name: string;
  label?: string; // said aloud, when the name alone doesn't say which thing
  onPress: () => void;
}
export function useActs(): (t: One) => readonly Act[] {
  const taps = useTaps();
  return (t) =>
    isBlind(t)
      ? []
      : taps(t).map((a) => ({
          ...a,
          onPress: () => {
            if (lockNow() === "open" || (t.shows === "all" && !isLocked(t.a))) a.onPress();
          },
        }));
}
