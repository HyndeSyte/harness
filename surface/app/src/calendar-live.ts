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
// What is kept, sealed: the newest parcel, or null when home hasn't sent one. stopped: the Worker said this isn't one
// of the devices, so nothing it holds is shown, with or without a signal, until a parcel comes for it again.
export interface Kept {
  parcel: Parcel | null;
  stopped: boolean;
}
export async function fetchParcel(device: string, kept: Kept | undefined, opens: (p: Parcel) => Promise<Opened>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept> {
  const held = kept?.parcel ?? null;
  type Got = { ok: true; kept: Kept } | { ok: false; reason: Reason };
  const got = await loadJson<Got>(
    CALENDAR_PATH,
    (raw) => (parcelProblem(raw) ? { ok: false, reason: "unreadable" } : { ok: true, kept: { parcel: raw as Parcel, stopped: false } }),
    fetchImpl,
    { [DEVICE_HEADER]: device },
    { 404: { ok: true, kept: { parcel: held, stopped: !!kept?.stopped } }, 410: { ok: true, kept: { parcel: held, stopped: true } } },
  );
  if (!got.ok) throw new LoadError(got.reason);
  const next = got.kept.parcel;
  if (!next || next === held) return got.kept;
  // Never an older one over a newer (the same one again is the usual answer), nor one that doesn't open over a good one.
  if (!replaces(next, held)) return kept!;
  if (typeof (await opens(next)) === "string") throw new LoadError("unverified");
  return got.kept;
}

export function useCalendarLive({ device, phase, removed, inbox }: { device: StoredDevice | null; phase: Phase; removed: boolean; inbox: string | undefined }): Calendar {
  const client = useQueryClient();
  const offline = useNetInfo().isConnected === false;
  const box = device?.box?.privateKey;
  const id = device?.id;
  const ready = phase === "ready" && !!box && !!id && !!inbox;
  const q = useQuery({
    queryKey: CALENDAR_KEY,
    queryFn: () => fetchParcel(id!, client.getQueryData<Kept>(CALENDAR_KEY), (p) => openCalendar(box!, inbox!, id!, p)),
    enabled: ready,
    // On its way: it asks again by itself, so there is nothing to tap.
    refetchInterval: ({ state: { data } }) => (data && (data.stopped || !data.parcel) ? SOON_MS : 5 * 60_000),
  });
  const kept = q.data;
  const stopped = !!kept?.stopped;
  const parcel = stopped ? null : kept?.parcel;
  const [opened, setOpened] = useState<{ box: CryptoKey; got: Opened } | null>(null);
  useEffect(() => {
    if (!ready || !parcel) return setOpened(null);
    let live = true;
    void openCalendar(box, inbox, id, parcel).then((got) => live && setOpened({ box, got }));
    return () => {
      live = false;
    };
  }, [ready, parcel, box, id, inbox]);
  // Stopped: removed, or its box key hasn't reached home yet. The signed device list says which, so it is read again now.
  useEffect(() => {
    if (stopped) void client.refetchQueries({ queryKey: BOARD_KEY });
  }, [stopped, client]);
  // Not on his list of devices: the sealed copy goes too, here and in the app's cache.
  const unlisted = phase === "none" || phase === "waiting";
  useEffect(() => {
    if (unlisted && kept) client.removeQueries({ queryKey: CALENDAR_KEY });
  }, [unlisted, kept, client]);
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
  // The last one opened stays up while a newer one opens, and only for the keys it was opened with.
  const got = ready && parcel && opened?.box === box ? opened.got : null;
  const days = got && typeof got === "object" ? got : null;
  const state: Calendar["state"] =
    phase === "off" ? "off"
    : phase === "loading" ? "opening"
    : phase !== "ready" ? (removed ? "removed" : "add")
    : !box ? "nokey"
    : days ? "open"
    : kept && !parcel ? "waiting"
    : ready && !q.error && !got ? "opening"
    : "none";
  const reason = q.error instanceof LoadError ? q.error.reason : q.error ? "unreadable" : null;
  return useMemo(() => ({ state, days, reason, offline, busy, refresh }), [state, days, reason, offline, busy, refresh]);
}
