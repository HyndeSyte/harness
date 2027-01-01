// Where a tap on a thing leads: one with a question open goes to its decision page, any other to its own sheet. One that is
// here short (src/sums.ts) opens its sheet too, which has the rest once the lock is open, and the same tap asks for that.
import { useRouter } from "expo-router";
import { useDoor } from "./components/Lock";
import type { Need, One } from "./life";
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

/** Where a row of what needs him leads: the thing's own page, his mail, or the part of his life it is in. Not a question's. */
export function useGoNeed(things: readonly One[] | null): (n: Need) => (() => void) | undefined {
  const router = useRouter();
  const goThing = useGoThing();
  return (n) => {
    if (n.from === "mail") return () => router.push("/owed");
    if (n.from === "private") return () => router.push(`/part/${n.ref}`);
    const t = n.from === "thing" ? things?.find((x) => x.k === n.ref) : undefined;
    return t && (() => goThing(t));
  };
}
