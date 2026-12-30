// This device's copy of his calendar: the sealed page at /calendar (src/sealed-live.ts holds the fetch, the sealed copy
// and the opening). The screens read it with useCalendar. The page itself is at /days: on the site's own host the Worker
// answers /calendar.
import { createContext, useContext, useMemo } from "react";
import { CALENDAR, openCalendar, type DaysAhead, type Parcel } from "../../shared/calendar";
import { config } from "./config";
import { useNow } from "./data";
import type { Kept as Held } from "./sealed-keep";
import { fetchSealed, useSealedLive, type Copy, type Floor, type Live, type LiveArgs } from "./sealed-live";
import type { loadJson } from "./snapshot";

export { SOON_MS, type Floor, type Trouble } from "./sealed-live";
// Kept under this and the device's id, so one device's copy is never held against another's.
export const CALENDAR_KEY = ["calendar"] as const;
export const CALENDAR_PATH = CALENDAR.path;

export interface Calendar extends Omit<Live<DaysAhead>, "body"> {
  days: DaysAhead | null;
}
export const CALENDAR_OFF: Calendar = { state: "off", days: null, reason: null, offline: false, busy: false, refresh: async () => {} };
export const CalendarContext = createContext<Calendar>(CALENDAR_OFF);

// Dev only, as fetchBoard's: made-up days, by the minute clock.
function useSample(): Calendar {
  const now = useNow();
  return useMemo(() => {
    const { sampleDays } = require("./dev/fixture") as typeof import("./dev/fixture");
    return { ...CALENDAR_OFF, state: "open", days: sampleDays(now) };
  }, [now]);
}
export const useCalendar: () => Calendar = config.fixture ? useSample : () => useContext(CalendarContext);

export type Kept = Held<typeof CALENDAR.purpose>;
export const fetchParcel = (device: string, floor: Floor, kept: Kept | undefined, opens: (p: Parcel) => ReturnType<typeof openCalendar>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept> =>
  fetchSealed(CALENDAR, device, floor, kept, opens, fetchImpl);

export function useCalendarLive(args: LiveArgs & { copy?: Copy<typeof CALENDAR.purpose> }): Calendar {
  const { body, ...rest } = useSealedLive(CALENDAR, CALENDAR_KEY, args);
  return useMemo(() => ({ ...rest, days: body }), [body, rest.state, rest.reason, rest.offline, rest.busy, rest.refresh]);
}
