// Where a thing's buttons come from: what can really be sent from here. None can be yet. Screens never ask this; they ask
// useActs (src/acts.ts), which holds back what is locked.
import type { Act } from "./acts";
import type { One } from "./life";

const NONE: readonly Act[] = [];
export function useTaps(): (t: One) => readonly Act[] {
  return () => NONE;
}
