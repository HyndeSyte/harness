// Where the screens read his open things, with what home has just done at his tap laid over a list that is still older.
// A tap home has said nothing of changes nothing here.
import { useMemo } from "react";
import type { Life } from "../../shared/life";
import { toldNone, overlaid } from "./act-keep";
import { useActs } from "./acts";
import { todayAt } from "./calendar";
import { config } from "./config";
import { useNow } from "./data";
import type { One } from "./life";
import { LIFE_OFF, useLife } from "./life-live";
import { useLock } from "./lock";
import type { Live } from "./sealed-live";
import { hidden, hiddenDuty } from "./sums";

// Dev only: made-up things, by the minute clock, and what the made-up App did to them (src/dev/acts.tsx).
export function useSample(): Live<Life> {
  const now = useNow();
  const { sampleLife } = require("./dev/fixture") as typeof import("./dev/fixture");
  const { useSampleDone } = require("./dev/acts") as typeof import("./dev/acts");
  const done = useSampleDone();
  return useMemo(() => ({ ...LIFE_OFF, state: "open", body: done(sampleLife(now)) }), [now, done, sampleLife]);
}
const useList: () => Live<Life> = config.fixture ? useSample : useLife;

type Shown = Omit<Life, "things"> & { things: One[] };
export interface Things {
  live: Live<Life>;
  things: One[] | null; // null: this device has no list, whatever the reason
}
// sums: this page may show amounts, and does while the lock is open. Everywhere else they are taken out first (src/sums.ts).
export function useThings(sums = false): Things {
  const list = useList();
  const clear = useLock() === "open" && sums;
  const { all } = useActs();
  const now = useNow();
  const today = list.body && todayAt(list.body, now);
  // Laid over and compared on the things as they came: with an amount taken out one is no longer what home knows.
  const body = useMemo((): Shown | null => {
    if (!list.body || !today) return null;
    const things: readonly One[] = overlaid(list.body.things, all, list.body.made, today).map((t) => (toldNone(t, all) ? { ...t, told: true as const } : t));
    return clear ? { ...list.body, things: [...things] } : { ...list.body, things: things.map(hidden), duties: list.body.duties.map(hiddenDuty) };
  }, [list.body, clear, all, today]);
  return useMemo(() => ({ live: { ...list, body }, things: body && body.things }), [list, body]);
}
