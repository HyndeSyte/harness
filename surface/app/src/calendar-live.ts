// This device's copy of his calendar: the sealed page at /calendar (src/sealed-live.ts holds the fetch, the sealed copy
// and the opening). The screens read it with useCalendar. The page itself is at /days: on the site's own host the Worker
// answers /calendar.
import { createContext, useContext, useMemo } from "react";
import { CALENDAR, openCalendar, type DaysAhead, type Parcel } from "../../shared/calendar";
import type { loadJson } from "./snapshot";
import { fetchSealed, useSealedLive, type Floor, type Kept as Held, type Live, type LiveArgs } from "./sealed-live";

export { SOON_MS, type Floor } from "./sealed-live";
// Kept under this and the device's id, so one device's copy is never held against another's.
export const CALENDAR_KEY = ["calendar"] as const;
export const CALENDAR_PATH = CALENDAR.path;

export interface Calendar extends Omit<Live<DaysAhead>, "body"> {
  days: DaysAhead | null;
}
export const CALENDAR_OFF: Calendar = { state: "off", days: null, reason: null, offline: false, busy: false, refresh: async () => {} };
export const CalendarContext = createContext<Calendar>(CALENDAR_OFF);

export const useCalendar = (): Calendar => useContext(CalendarContext);

export type Kept = Held<typeof CALENDAR.purpose>;
export const fetchParcel = (device: string, floor: Floor, kept: Kept | undefined, opens: (p: Parcel) => ReturnType<typeof openCalendar>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept> =>
  fetchSealed(CALENDAR, device, floor, kept, opens, fetchImpl);

export function useCalendarLive(args: LiveArgs): Calendar {
  const { body, ...rest } = useSealedLive(CALENDAR, CALENDAR_KEY, args);
  return useMemo(() => ({ ...rest, days: body }), [body, rest.state, rest.reason, rest.offline, rest.busy, rest.refresh]);
}
