// This device's copy of his calendar: the sealed parcel fetched from /calendar, kept sealed in the app's own cache (as
// his talk is, src/data.ts), and opened in memory only, with this device's box key. src/answering.tsx runs it beside
// talking, with the same keys and board; the screens read it with useCalendar. The page itself is at /days: on the
// site's own host the Worker answers /calendar.
import { useNetInfo } from "@react-native-community/netinfo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { DEVICE_HEADER, openCalendar, parcelProblem, replaces, type DaysAhead, type Parcel } from "../../shared/calendar";
import type { Phase } from "./answering";
import { config } from "./config";
import { BOARD_KEY, LoadError, useNow } from "./data";
import type { StoredDevice } from "./device";
import { loadJson, type Reason } from "./snapshot";

export const CALENDAR_KEY = ["calendar"] as const;
export const CALENDAR_PATH = "/calendar";
export const SOON_MS = 30_000;

// off: this browser can't hold the keys. add: not a device he added (removed: not any more). nokey: it has no box key.
// opening: the keys or the parcel are still being read. waiting: on its way, since home hasn't sealed one for this
// device yet. none: it couldn't be fetched. open: days.
export interface Calendar {
  state: "off" | "add" | "removed" | "nokey" | "opening" | "none" | "waiting" | "open";
  days: DaysAhead | null;
  reason: Reason | null;
  offline: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
}
export const CALENDAR_OFF: Calendar = { state: "off", days: null, reason: null, offline: false, busy: false, refresh: async () => {} };
export const CalendarContext = createContext<Calendar>(CALENDAR_OFF);

export function useCalendar(): Calendar {
  const live = useContext(CalendarContext);
  const now = useNow();
  return useMemo(() => {
    if (!config.fixture) return live;
    // Dev only, as fetchBoard's: made-up days.
    const { makeDays } = require("./dev/fixture") as typeof import("./dev/fixture");
    return { ...CALENDAR_OFF, state: "open", days: makeDays(now) };
  }, [live, now]);
}

type Opened = Awaited<ReturnType<typeof openCalendar>>;
type Got = { ok: true; parcel: Parcel } | { ok: false; reason: Reason };
export async function fetchParcel(device: string, held: Parcel | undefined, opens: (p: Parcel) => Promise<Opened>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Parcel> {
  const got = await loadJson<Got>(
    CALENDAR_PATH,
    (raw) => (parcelProblem(raw) ? { ok: false, reason: "unreadable" } : { ok: true, parcel: raw as Parcel }),
    fetchImpl,
    { [DEVICE_HEADER]: device },
    { 404: "none", 410: "notdevice" },
  );
  if (!got.ok) throw new LoadError(got.reason);
  // Never an older one over a newer (the same one again is the usual answer), nor one that doesn't open over a good one.
  if (held && !replaces(got.parcel, held)) return held;
  if (typeof (await opens(got.parcel)) === "string") throw new LoadError("unverified");
  return got.parcel;
}

export function useCalendarLive({ device, phase, removed, inbox }: { device: StoredDevice | null; phase: Phase; removed: boolean; inbox: string | undefined }): Calendar {
  const client = useQueryClient();
  const offline = useNetInfo().isConnected === false;
  const box = device?.box?.privateKey;
  const id = device?.id;
  const ready = phase === "ready" && !!box && !!id && !!inbox;
  const q = useQuery({
    queryKey: CALENDAR_KEY,
    queryFn: () => fetchParcel(id!, client.getQueryData<Parcel>(CALENDAR_KEY), (p) => openCalendar(box!, inbox!, id!, p)),
    enabled: ready,
    // Just added, or home hasn't sent one yet: it asks again by itself, so there is nothing to tap.
    refetchInterval: ({ state: { error: e } }) => (e instanceof LoadError && (e.reason === "notdevice" || e.reason === "none") ? SOON_MS : 5 * 60_000),
  });
  const parcel = q.data;
  const [opened, setOpened] = useState<{ box: CryptoKey; got: Opened } | null>(null);
  useEffect(() => {
    if (!ready || !parcel) return setOpened(null);
    let live = true;
    void openCalendar(box, inbox, id, parcel).then((got) => live && setOpened({ box, got }));
    return () => {
      live = false;
    };
  }, [ready, parcel, box, id, inbox]);
  const reason = q.error instanceof LoadError ? q.error.reason : q.error ? "unreadable" : null;
  // The Worker says this isn't one of the devices: removed, or its box key hasn't reached home yet. The signed list
  // says which, so it is read again now.
  useEffect(() => {
    if (reason === "notdevice") void client.refetchQueries({ queryKey: BOARD_KEY });
  }, [reason, client]);
  // Not an added device, or not any more: the sealed copy goes too, here and in the app's cache.
  useEffect(() => {
    if (phase === "none" && parcel) client.removeQueries({ queryKey: CALENDAR_KEY });
  }, [phase, parcel, client]);
  const [busy, setBusy] = useState(false);
  const refetch = q.refetch;
  const refresh = useCallback(async () => {
    if (!ready) return;
    setBusy(true);
    try {
      await refetch();
    } finally {
      setBusy(false);
    }
  }, [refetch, ready]);
  const got = ready && opened?.box === box ? opened.got : null;
  const days = got && typeof got === "object" ? got : null;
  const state: Calendar["state"] =
    phase === "off" ? "off"
    : phase === "loading" ? "opening"
    : phase !== "ready" ? (removed ? "removed" : "add")
    : !box ? "nokey"
    : days ? "open"
    : reason === "notdevice" || reason === "none" ? "waiting"
    : ready && !q.error && !got ? "opening"
    : "none";
  return useMemo(() => ({ state, days, reason, offline, busy, refresh }), [state, days, reason, offline, busy, refresh]);
}
