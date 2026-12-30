// Which part of his life a question of Cain's is about, and whether it is behind the lock: a health one shows nothing but
// that there is one until the lock is open, on every page that lists questions (src/lock.ts).
import { PLAIN_ASK, PRIVATE_ASK, type One } from "./life";
import { useThings } from "./life-now";
import { isLocked, useLock } from "./lock";
import type { AreaId } from "./look";
import type { Board, Item } from "./snapshot";
import { bare } from "./sums";

// The board's areas that are one of the nine parts of his life. Any other is not known here.
export const PART: Partial<Record<Item["area"], AreaId>> = { farm: "farm", family: "family", home: "home", vehicles: "home", money: "money", health: "health" };

// His own list says it best; without the thing there, the board's own row does.
type Asked = { text: string; item?: string | null };
export function askArea({ text, item }: Asked, board: Board | null, things: readonly One[] | null): AreaId | undefined {
  const words = bare(text);
  return (words ? things ?? [] : []).find((t) => bare(t.t) === words || (t.choice && bare(t.choice.q) === words))?.a ?? PART[board?.items.find((i) => i.id === item)?.area ?? "else"];
}

// What stands in for one of them while it is shut, or null when it is open. An item on the older list is asked about by its
// id. One whose part of life neither the board nor his list gives is shut too until the list is read: it may be about his health.
export type Shut = (a: Asked) => string | null;
export function useShut(board: Board | null): Shut {
  const { things, live } = useThings();
  const open = useLock() === "open";
  // Nor can one he answered whose row has left the board, which has no item: only his list can say that it isn't health.
  const unread = ({ item }: Asked) => live.state !== "off" && (!things || item === undefined);
  return (a) => {
    if (open) return null;
    const area = askArea(a, board, things);
    return isLocked(area) ? PRIVATE_ASK : !area && unread(a) ? PLAIN_ASK : null;
  };
}
