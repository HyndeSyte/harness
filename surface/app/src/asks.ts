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

// A question, and what it hangs on.
//   a key: a row of the board, by that item. The board says which part of his life it is, when it knows.
//   null: a row of the board that hangs on no item. The board is here and says nothing about it.
//   undefined, or left out: no row at all. He answered it here and the row has left, so nothing but his own list can say
//   what it was about. Not known is not "not health": it stays shut until his list names it, or the lock opens.
export type Asked = { text: string; item?: string | null };

// What his list has under the same words, health first. The words are held side by side without their numbers, a date's too, since
// the list may come with its amounts out and a day may have moved.
const words = (s: string) => bare(s, true)?.toLowerCase().replace(/\p{N}+(?:st|nd|rd|th)?/gu, " ").replace(/[^\p{L}\p{M}]+/gu, " ").trim() || null;
export function sameWords(text: string, things: readonly One[] | null): One[] {
  const w = words(text);
  const same = w ? (things ?? []).filter((t) => words(t.t) === w || (t.choice && words(t.choice.q) === w)) : [];
  return same.sort((a, b) => Number(b.a === "health") - Number(a.a === "health"));
}
// His own list says it best; without the thing there, the board's own row does.
export function askArea({ text, item }: Asked, board: Board | null, things: readonly One[] | null): AreaId | undefined {
  return sameWords(text, things)[0]?.a ?? PART[board?.items.find((i) => i.id === item)?.area ?? "else"];
}

// What stands in for one of them while it is shut, or null when it is open. One whose part of life neither the board nor
// his list gives is shut too until the list is read: it may be about his health.
export type Shut = (a: Asked) => string | null;
export function useShut(board: Board | null): Shut {
  const { things, live } = useThings();
  const open = useLock() === "open";
  // On a site with no list there is none to wait for, so a row of the board stays. One whose row has left is never let by.
  const unread = ({ item }: Asked) => item === undefined || (live.state !== "off" && !things);
  return (a) => {
    if (open) return null;
    const area = askArea(a, board, things);
    return isLocked(area) ? PRIVATE_ASK : !area && unread(a) ? PLAIN_ASK : null;
  };
}
