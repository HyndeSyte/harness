// Whether a question of Cain's may be read here. It comes with no mark of its own, so it borrows one: it is a thing of his
// list only when its words are exactly that thing's question and the answers it offers exactly the options, in their order,
// and it is seen only when that thing is marked "all" (`shows` in surface/shared/life.ts). Two things may ask in the same
// words, so it is none of them if one of those isn't marked "all" or is about his health, if two of them fit, or if the
// board's own item for it is in another part of his life. Any other is only that there is one, whatever it is about, until
// the lock opens. Nothing goes by words that are nearly the same, and with no list it stays shut.
import type { Thing } from "../../shared/life";
import { useWhole } from "./life-now";
import { isLocked, lockNow, useLock } from "./lock";
import type { Row } from "./snapshot";
import { word } from "./time";

export const PLAIN_ASK = "Cain has a question";
export const asksLine = (n: number) => (n === 1 ? PLAIN_ASK : `Cain has ${word(n)} questions`);

// A row, or an answer to one that has left, which keeps these three of it. With no offer nothing says it is the same one.
type Asked = Pick<Row, "text" | "offer" | "about">;
// The board's parts that go by another name on his list. "else" and "outdoors" have none there, so they fit nothing.
const PART: Partial<Record<string, Thing["a"]>> = { vehicles: "home", dock: "cain" };
export function askThing({ text, offer, about }: Asked, things: readonly Thing[] | null): Thing | null {
  const same = things?.filter((t) => t.choice?.q === text) ?? [];
  if (!offer || same.some((t) => t.shows !== "all" || isLocked(t.a))) return null;
  const said = offer.choices.map((c) => c.label);
  const fit = same.filter(({ choice }) => choice!.opts.length === said.length && choice!.opts.every((o, i) => o.t === said[i]));
  return fit.length === 1 && (!about || (PART[about] ?? about) === fit[0].a) ? fit[0] : null;
}
export interface Asks {
  thing: (q: Asked) => Thing | null; // its key and part are all a page takes from it
  shut: (q: Asked) => boolean; // nothing of it may be seen or tapped
  now: (q: Asked) => boolean; // the same, asked as he taps
}
// all: this page shows every question while the lock is open. Today doesn't: what it says can be read aloud.
export function useAsks(all = true): Asks {
  const things = useWhole();
  const open = useLock() === "open" && all;
  const thing = (q: Asked) => askThing(q, things);
  return { thing, shut: (q) => !open && !thing(q), now: (q) => !(all && lockNow() === "open") && !thing(q) };
}
