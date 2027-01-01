// Where the screens read his open things, with what home has just done at his tap laid over a list that is still older.
// A tap home has said nothing of changes nothing here.
import { useMemo } from "react";
import type { Life, Thing } from "../../shared/life";
import { toldNone, overlaid } from "./act-keep";
import { useActs } from "./acts";
import { todayAt } from "./calendar";
import { config } from "./config";
import { useNow } from "./data";
import type { One } from "./life";
import { LIFE_OFF, useLife } from "./life-live";
import { useLock } from "./lock";
import { lockedOf, type Locked } from "./plan";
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

type Shown = Omit<Life, "things"> & { things: One[]; moneyShut?: true }; // moneyShut: home sent his money, and it is behind the lock
export interface Things {
  live: Live<Shown>;
  things: One[] | null; // null: this device has no list, whatever the reason
}
// all: this page may show the whole of every thing, and does while the lock is open. Anywhere else a thing not marked "all"
// is short (src/sums.ts), whatever was laid over it.
export function useThings(all = false): Things {
  const list = useList();
  const lock = useLock();
  const clear = lock === "open" && all;
  const cut = lock === "open" ? "open" : "shut";
  const { all: taps } = useActs();
  const now = useNow();
  const today = list.body && todayAt(list.body, now);
  // Laid over and compared on the things as they came: a short one is no longer what home knows.
  const body = useMemo((): Shown | null => {
    if (!list.body || !today) return null;
    const things: readonly One[] = overlaid(list.body.things, taps, list.body).map((t) => (toldNone(t, taps, today) ? { ...t, told: true as const } : t));
    const { money, moneyOff, ...rest } = list.body, body: Omit<Shown, "things"> = lock === "open" || !(money || moneyOff) ? list.body : { ...rest, moneyShut: true };
    return clear ? { ...body, things: [...things] } : { ...body, things: things.map((t) => hidden(t, cut, today)), duties: list.body.duties.map((d) => hiddenDuty(d, cut)) };
  }, [list.body, lock, clear, cut, taps, today]);
  return useMemo(() => ({ live: { ...list, body }, things: body && body.things }), [list, body]);
}
// What Plan asks of the jobs it doesn't show, the locked ones and Health's always, answered from the list of now. What it gets of
// a locked one in the list has no day and no hours. null: there is no list.
export function useLocked(): Locked | null {
  const { body } = useList();
  const open = useLock() === "open";
  return useMemo(() => body && lockedOf(body.duties, body.tz, open), [body, open]);
}
// What his list has under Health, its regular jobs too, as it was written, only to find it in his calendar's titles and leave those out
// (src/app/plan.tsx). Never to show or say. null: no list here, so nothing says which titles are Health's.
export function useHealthNames(): readonly (Pick<Thing, "a" | "t"> & Partial<Pick<Thing, "choice">>)[] | null {
  const { body } = useList();
  return useMemo(() => body && [...body.things, ...body.duties].filter((t) => t.a === "health"), [body]);
}
