// Where the screens read his open things, his unsent answers already laid over them.
import { useMemo } from "react";
import type { Life } from "../../shared/life";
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
export interface Things {
  live: Live<Life>;
  things: One[] | null; // null: this device has no list, whatever the reason
}
// sums: this page may show amounts, and does while the lock is open. Everywhere else they are taken out first (src/sums.ts).
export function useThings(sums = false): Things {
  const list = useList();
  const clear = useLock() === "open" && sums;
  const live = useMemo(() => (list.body && !clear ? { ...list, body: { ...list.body, things: list.body.things.map(hidden), duties: list.body.duties.map(hiddenDuty) } } : list), [list, clear]);
  const now = useNow();
  const today = live.body && todayAt(live.body, now);
  const things = useMemo(() => (live.body && today ? laid(live.body, NONE, today) : null), [live.body, today]);
  return { live, things };
}
