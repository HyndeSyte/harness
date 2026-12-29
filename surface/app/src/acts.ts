// What he can do to a thing: the one place its buttons come from. The rows and the sheet draw what this gives and nothing
// else, so a button is on the screen only when it can be sent. None can be yet.
import type { One } from "./life";

export interface Act {
  name: string;
  label?: string; // said aloud, when the name alone doesn't say which thing
  onPress: () => void;
}
const NONE: readonly Act[] = [];
export function useActs(): (t: One) => readonly Act[] {
  return () => NONE;
}
