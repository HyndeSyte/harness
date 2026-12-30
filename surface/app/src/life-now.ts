// Where the screens read his open things, his unsent answers already laid over them.
import { useMemo } from "react";
import type { Life, Thing } from "../../shared/life";
import { todayAt } from "./calendar";
import { config } from "./config";
import { useNow } from "./data";
import { laid, type One, type Said } from "./life";
import { LIFE_OFF, useLife } from "./life-live";
import { useLock } from "./lock";
import type { Live } from "./sealed-live";
import { hidden, hiddenDuty } from "./sums";

// Dev only: made-up things, by the minute clock.
function useSample(): Live<Life> {
  const now = useNow();
  return useMemo(() => {
    const { sampleLife } = require("./dev/fixture") as typeof import("./dev/fixture");
    return { ...LIFE_OFF, state: "open", body: sampleLife(now) };
  }, [now]);
}
const useList: () => Live<Life> = config.fixture ? useSample : useLife;

// What he did here that home hasn't settled. None can be sent yet, so none is kept yet.
const NONE: readonly Said[] = [];
// The list as it came, for src/asks.ts to find a question in. Never drawn.
export const useWhole = () => useList().body?.things ?? null;
export interface Things {
  live: Live<Life>;
  things: One[] | null; // null: this device has no list, whatever the reason
}
// all: this page may show the whole of every thing, and does while the lock is open. Anywhere else a thing not marked "all"
// is short (src/sums.ts), before anything is said or laid over it.
export function useThings(all = false): Things {
  const list = useList();
  const lock = useLock();
  const clear = lock === "open" && all;
  const cut = lock === "open" ? "open" : "shut";
  const live = useMemo(() => (list.body && !clear ? { ...list, body: { ...list.body, things: list.body.things.map((t) => hidden(t, cut)), duties: list.body.duties.map((d) => hiddenDuty(d, cut)) } } : list), [list, clear, cut]);
  const now = useNow();
  const today = live.body && todayAt(live.body, now);
  const things = useMemo(() => (live.body && today ? laid(live.body, NONE, today) : null), [live.body, today]);
  return { live, things };
}
// What his list has under Health, as it was written, only to find it in his calendar's titles and leave those out
// (src/app/plan.tsx). Never to show or say. null: no list here, so nothing says which titles are Health's.
export function useHealthNames(): readonly Pick<Thing, "a" | "t" | "choice">[] | null {
  const { body } = useList();
  return useMemo(() => body?.things.filter((t) => t.a === "health") ?? null, [body]);
}
