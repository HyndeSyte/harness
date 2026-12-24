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

// Kept under this and the device's id, so one device's copy is never held against another's.
export const CALENDAR_KEY = ["calendar"] as const;
export const CALENDAR_PATH = "/calendar";
export const SOON_MS = 30_000;
// How long a copy may be up with nothing newer, whatever the reason: a lost phone must not show his days for good. By
// this device's clock against when home made it (`at`, sealed in with the days), so neither opening the app nor its cache
// being saved again adds a day. One from more than an hour ahead of this clock is no fresher than an old one.
const KEEP_MS = 3 * 24 * 3_600_000;
const spent = (p: Parcel, now: Date) => {
  const age = now.getTime() - Date.parse(p.at);
  return !(age <= KEEP_MS && age >= -3_600_000);
};

// off: this browser can't hold the keys. add: not a device he added (removed: not any more). nokey: it has no box key.
// nohome: the board names no key of home's. noboard: there is no board to go by.
// opening: the keys or the parcel are still being read. waiting: on its way, since home hasn't sealed one for this
// device yet. old: the copy here was over three days old, so it is gone. stopped: the Worker says it isn't one of the devices. none: it couldn't be fetched
// or opened. open: days.
// fault: the site answered with an error, or something failed that has no name of its own.
export type Trouble = Reason | "fault";
export interface Calendar {
  state: "off" | "add" | "removed" | "nokey" | "nohome" | "noboard" | "opening" | "none" | "waiting" | "old" | "stopped" | "open";
  days: DaysAhead | null;
  reason: Trouble | null;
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
  old?: boolean; // the last one here was too old to keep, and none has come since
}
// The lowest number a parcel may have, kept apart from the copy so a wipe leaves it: once a parcel opened here, no older
// one is taken again, not even by an empty device; once this device was told it isn't one, not that same one either.
export interface Floor {
  get: () => number;
  raise: (n: number) => void;
}
export async function fetchParcel(device: string, floor: Floor, kept: Kept | undefined, opens: (p: Parcel) => Promise<Opened>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept> {
  const held = kept?.parcel ?? null;
  const same = (stopped: boolean): Kept => ({ parcel: held, stopped, old: kept?.old });
  // Only what came can be unreadable: an error page isn't an update.
  let came = false;
  const get: NonNullable<Parameters<typeof loadJson>[2]> = async (u, init) => {
    const res = await (fetchImpl ?? fetch)(u, init);
    came = !!res.ok;
    return res;
  };
  type Got = { ok: true; kept: Kept } | { ok: false; reason: Reason };
  const got = await loadJson<Got>(
    CALENDAR_PATH,
    (raw) => (parcelProblem(raw) ? { ok: false, reason: "unreadable" } : { ok: true, kept: { parcel: raw as Parcel, stopped: false } }),
    get,
    { [DEVICE_HEADER]: device },
    { 404: { ok: true, kept: same(!!kept?.stopped) }, 410: { ok: true, kept: same(true) } },
  );
  if (!got.ok) throw got.reason === "unreadable" && !came ? new Error("the site answered with an error") : new LoadError(got.reason);
  if (got.kept.stopped && held) floor.raise(held.n + 1);
  const next = got.kept.parcel;
  if (!next || next === held) return got.kept;
  // Never an older one over a newer (the same one again is the usual answer), nor one that doesn't open over a good one.
  if (next.n < floor.get() || !replaces(next, held)) return same(!!kept?.stopped);
  if (typeof (await opens(next)) === "string") throw new LoadError("unverified");
  floor.raise(next.n);
  return got.kept;
}

export function useCalendarLive({ device, phase, removed, floor, board, inbox, now }: { device: StoredDevice | null; phase: Phase; removed: boolean; floor: Floor; board: boolean; inbox: string | undefined; now: Date }): Calendar {
  const client = useQueryClient();
  const offline = useNetInfo().isConnected === false;
  const box = device?.box?.privateKey;
  const id = device?.id;
  const key = [...CALENDAR_KEY, id ?? ""];
  const ready = phase === "ready" && !!box && !!id && !!inbox;
  const q = useQuery({
    queryKey: key,
    queryFn: () => fetchParcel(id!, floor, client.getQueryData<Kept>(key), (p) => openCalendar(box!, inbox!, id!, p)),
    enabled: ready,
    // On its way: it asks again by itself, so there is nothing to tap.
    refetchInterval: ({ state: { data } }) => (data && (data.stopped || !data.parcel) ? SOON_MS : 5 * 60_000),
  });
  const kept = q.data;
  const stopped = !!kept?.stopped;
  // One held from before that is under the lowest number stays hidden: this device was told it isn't one while it held it.
  const under = !!kept?.parcel && kept.parcel.n < floor.get();
  const old = !!kept && (kept.parcel ? spent(kept.parcel, now) : !!kept.old);
  const parcel = stopped || under || old ? null : kept?.parcel;
  const [opened, setOpened] = useState<{ box: CryptoKey; got: Opened } | null>(null);
  useEffect(() => {
    if (!ready || !parcel) return setOpened(null);
    let live = true;
    void openCalendar(box, inbox, id, parcel)
      .catch(() => "unreadable" as const)
      .then((got) => live && setOpened({ box, got }));
    return () => {
      live = false;
    };
  }, [ready, parcel, box, id, inbox]);
  // Stopped: removed, or its box key hasn't reached home yet. The signed device list says which, so it is read again now.
  useEffect(() => {
    if (stopped) void client.refetchQueries({ queryKey: BOARD_KEY });
  }, [stopped, client]);
  // Not on his list of devices: the sealed copy goes too, here and in the app's cache. So does one an earlier set-up left.
  const unlisted = phase === "none" || phase === "waiting";
  useEffect(() => {
    if ((unlisted && kept) || phase === "ready") client.removeQueries({ queryKey: CALENDAR_KEY, predicate: (x) => unlisted || x.queryKey[1] !== id });
  }, [unlisted, kept, phase, id, client]);
  // Too old: every sealed copy past its time goes from here and the app's cache, whichever set-up left it and whatever
  // keeps a newer from coming. What went wrong stays on the query, and the lowest number stays apart.
  useEffect(() => {
    for (const x of client.getQueryCache().findAll({ queryKey: CALENDAR_KEY })) {
      const had = x.state.data as Kept | undefined;
      if (had?.parcel && spent(had.parcel, now)) x.setState({ data: { parcel: null, stopped: had.stopped, old: true } });
    }
  }, [client, kept, now]);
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
  // Another tab took a newer one: this one asks for it now, not at its next turn.
  useEffect(() => {
    if (ready && under) void refetch();
  }, [ready, under, refetch]);
  // The last one opened stays up while a newer one opens, and only for the keys it was opened with.
  const got = ready && parcel && opened?.box === box ? opened.got : null;
  const days = got && typeof got === "object" ? got : null;
  const state: Calendar["state"] =
    phase === "off" ? "off"
    : phase === "loading" ? "opening"
    : phase === "waiting" && !board ? "noboard"
    : phase !== "ready" ? (removed ? "removed" : "add")
    : !box ? "nokey"
    : !inbox ? "nohome"
    : days ? "open"
    : stopped ? "stopped"
    : old ? "old"
    : under ? (q.isFetching ? "opening" : "none")
    : kept && !parcel ? "waiting"
    : !q.error && !got ? "opening"
    : "none";
  // A fault kept from an earlier visit is no Error any more, and says nothing of this one.
  const reason = q.error instanceof LoadError ? q.error.reason : q.error instanceof Error ? "fault" : typeof got === "string" ? "unverified" : null;
  return useMemo(() => ({ state, days, reason, offline, busy, refresh }), [state, days, reason, offline, busy, refresh]);
}
