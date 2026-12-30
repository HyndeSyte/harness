// Where the screens read his open things, his unsent answers already laid over them.
import { useMemo } from "react";
import type { Life } from "../../shared/life";
import { todayAt } from "./calendar";
import { config } from "./config";
import { useNow } from "./data";
import { laid, type One, type Said } from "./life";
import { LIFE_OFF, useLife } from "./life-live";
import type { Live } from "./sealed-live";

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
export function useThings(): Things {
  const live = useList();
  const now = useNow();
  const today = live.body && todayAt(live.body, now);
  const things = useMemo(() => (live.body && today ? laid(live.body, NONE, today) : null), [live.body, today]);
  return { live, things };
}
