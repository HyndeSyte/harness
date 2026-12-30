// Whether a question of Cain's may be read here. It comes with no mark of its own, so it borrows one: it is a thing of his
// list only when its words are exactly that thing's question and its answers exactly the options, in their order, and it is
// seen only when that thing is marked "all" (`shows` in surface/shared/life.ts). Any other is only that there is one,
// whatever it is about, until the lock opens. Nothing goes by its part of life or by words that are nearly the same, and
// with no list it stays shut.
import { useThings } from "./life-now";
import type { One } from "./life";
import { isLocked, lockNow, useLock } from "./lock";
import type { Row } from "./snapshot";
import { word } from "./time";

export const PLAIN_ASK = "Cain has a question";
export const asksLine = (n: number) => (n === 1 ? PLAIN_ASK : `Cain has ${word(n)} questions`);

// The answers a row offers, none when it can only be answered in Discord. label: the one he gave, of a row that has left.
type Asked = Pick<Row, "text" | "offer"> | { text: string; label: string };
export function askThing(q: Asked, things: readonly One[] | null): One | null {
  const t = things?.find((x) => x.choice?.q === q.text && x.shows === "all" && !isLocked(x.a));
  if (!t) return null;
  const opts = t.choice!.opts.map((o) => o.t);
  if ("label" in q) return opts.includes(q.label) ? t : null;
  const said = q.offer?.choices.map((c) => c.label) ?? opts;
  return said.length === opts.length && said.every((s, i) => s === opts[i]) ? t : null;
}
export interface Asks {
  thing: (q: Asked) => One | null;
  shut: (q: Asked) => boolean; // nothing of it may be seen or tapped
  now: (q: Asked) => boolean; // the same, asked as he taps
}
// all: this page shows every question while the lock is open. Today doesn't: what it says can be read aloud.
export function useAsks(all = true): Asks {
  const { things } = useThings();
  const open = useLock() === "open" && all;
  const thing = (q: Asked) => askThing(q, things);
  return { thing, shut: (q) => !open && !thing(q), now: (q) => !(all && lockNow() === "open") && !thing(q) };
}
