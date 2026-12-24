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
// This device's copy of his calendar: the sealed parcel fetched from /calendar, kept sealed in the app's own cache (as
// his talk is, src/data.ts), and opened in memory only, with this device's box key. src/answering.tsx runs it beside
// talking, with the same keys and board; the screens read it with useCalendar. The page itself is at /days: on the
// site's own host the Worker answers /calendar.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { DEVICE_HEADER, openCalendar, parcelProblem, replaces, type DaysAhead, type Parcel } from "../../shared/calendar";
import type { Phase } from "./answering";
import { CALENDAR_KEY, clockWrong, dropSpent, goneWhy, spent, type Kept } from "./calendar-keep";
import { config } from "./config";
import { BOARD_KEY, LoadError, useNoSignal, useNow } from "./data";
import type { StoredDevice } from "./device";
import { loadJson, type Reason } from "./snapshot";

export const CALENDAR_PATH = "/calendar";
export const SOON_MS = 30_000;
const JOIN_MS = 3 * 60_000; // how long a device counts as just added
// off: this browser can't hold the keys. add: not a device he added (removed: not any more). nokey: it has no box key.
// nohome: the board names no key of home's. noboard: there is no board to go by.
// opening: the keys or the parcel are still being read. waiting: on its way, since home hasn't sealed one for this
// device yet. old: the copy here was over three days old, so it is gone. clock: this device's clock is wrong, so a copy
// just made looks too old or not made yet. joining: just added, and home hasn't sealed one for it yet. stopped: the Worker says it isn't one of the devices. none: it couldn't be fetched
// or opened. open: days.
// fault: the site answered with an error, or something failed that has no name of its own.
export type Trouble = Reason | "fault";
export interface Calendar {
  state: "off" | "add" | "removed" | "nokey" | "nohome" | "noboard" | "opening" | "none" | "waiting" | "old" | "clock" | "joining" | "stopped" | "open";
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

export type Kept = Held<typeof CALENDAR.purpose>;
export const fetchParcel = (device: string, floor: Floor, kept: Kept | undefined, opens: (p: Parcel) => ReturnType<typeof openCalendar>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept> =>
  fetchSealed(CALENDAR, device, floor, kept, opens, fetchImpl);

export function useCalendarLive(args: LiveArgs): Calendar {
  const { body, ...rest } = useSealedLive(CALENDAR, CALENDAR_KEY, args);
  return useMemo(() => ({ ...rest, days: body }), [body, rest.state, rest.reason, rest.offline, rest.busy, rest.refresh]);
type Opened = Awaited<ReturnType<typeof openCalendar>>;
// The lowest number a parcel may have, kept apart from the copy so a wipe leaves it: once a parcel opened here, no older
// one is taken again, not even by an empty device; once this device was told it isn't one, not that same one either.
export interface Floor {
  get: () => number;
  raise: (n: number) => void;
}
export async function fetchParcel(device: string, floor: Floor, kept: Kept | undefined, opens: (p: Parcel) => Promise<Opened>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept> {
  const held = kept?.parcel ?? null;
  const same = (stopped: boolean): Kept => ({ parcel: held, stopped, gone: kept?.gone });
  // Only what came can be unreadable: an error page isn't an update.
  let fine = false;
  let site = NaN; // the site's own time (Date), only from an answer nothing on the way may keep
  const ask: typeof fetchImpl = async (url, init) => {
    const res: { headers?: Headers } & Awaited<ReturnType<NonNullable<typeof fetchImpl>>> = await (fetchImpl ?? fetch)(url, init);
    fine = !!res.ok;
    site = /\bno-store\b/i.test(res.headers?.get("cache-control") ?? "") ? Date.parse(res.headers?.get("date") ?? "") : NaN;
    return res;
  };
  type Got = { ok: true; kept: Kept } | { ok: false; reason: Reason };
  const got = await loadJson<Got>(
    CALENDAR_PATH,
    (raw) => (parcelProblem(raw) ? { ok: false, reason: "unreadable" } : { ok: true, kept: { parcel: raw as Parcel, stopped: false } }),
    ask,
    { [DEVICE_HEADER]: device },
    { 404: { ok: true, kept: same(!!kept?.stopped) }, 410: { ok: true, kept: same(true) } },
  );
  if (!got.ok) throw got.reason === "unreadable" && !fine ? new Error("the site answered with an error") : new LoadError(got.reason);
  const notFor = (): Kept => {
    if (held) floor.raise(held.n + 1);
    return { parcel: null, stopped: true };
  };
  if (got.kept.stopped) return notFor();
  const next = got.kept.parcel;
  if (!next || next === held) return got.kept;
  // Never an older one over a newer (the same one again is the usual answer), nor one that doesn't open over a good one.
  if (next.n < floor.get() || !replaces(next, held)) return same(!!kept?.stopped);
  // Past its time by this clock: never opened or kept, and what is held is no newer. If the site's clock says
  // another time, it is this one that is wrong, and the page says that.
  if (spent(next.at)) return { parcel: null, stopped: false, gone: { at: next.at, clock: clockWrong(site) } };
  const came = await opens(next);
  // Sealed for his other devices only: not a broken one, and the same as the Worker saying so.
  if (came === "not-for-this-device") return notFor();
  if (came === "unreadable") throw new LoadError("unverified");
  floor.raise(next.n);
  return got.kept;
}

export function useCalendarLive({ device, phase, removed, floor, board, inbox, now }: { device: StoredDevice | null; phase: Phase; removed: boolean; floor: Floor; board: boolean; inbox: string | undefined; now: Date }): Calendar {
  const client = useQueryClient();
  const box = device?.box?.privateKey;
  const id = device?.id;
  const key = [...CALENDAR_KEY, id ?? ""];
  const ready = phase === "ready" && !!box && !!id && !!inbox;
  // Just added: this page saw home's list take it. Timed by the page, since this device's clock may be wrong.
  const added = useRef({ waiting: false, at: -Infinity });
  if (phase === "waiting" && board) added.current.waiting = true;
  else if (phase === "ready" && added.current.waiting) added.current = { waiting: false, at: performance.now() };
  const joining = () => performance.now() - added.current.at < JOIN_MS;
  const q = useQuery({
    queryKey: key,
    queryFn: () => fetchParcel(id!, floor, client.getQueryData<Kept>(key), (p) => openCalendar(box!, inbox!, id!, p)),
    enabled: ready,
    // On its way: it asks again by itself, so there is nothing to tap. Every few seconds only while just added.
    refetchInterval: ({ state: { data } }) => (data?.parcel && !data.stopped ? 5 * 60_000 : joining() ? 5_000 : SOON_MS),
  });
  const offline = useNoSignal(q.dataUpdatedAt);
  const kept = q.data && dropSpent(q.data);
  const stopped = !!kept?.stopped;
  // One held from before that is under the lowest number stays hidden: this device was told it isn't one while it held it.
  const under = !!kept?.parcel && kept.parcel.n < floor.get();
  const parcel = stopped || under ? null : kept?.parcel;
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
      const left = had && dropSpent(had);
      if (left !== had) x.setState({ data: left });
    }
  }, [client, q.data, now]);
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
  // A kept one that can't be shown is no fresh answer, however lately it came, so the site is asked at once, once
  // each time that comes about. One is under the lowest number when the app was closed before its cache took the last one, or
  // when another tab took a newer one.
  const useless = ready && (under || !!kept?.gone || typeof got === "string");
  const asked = useRef(false);
  useEffect(() => {
    if (!useless) asked.current = false;
    if (!useless || asked.current) return;
    asked.current = true;
    void refetch({ cancelRefetch: false });
  }, [useless, refetch]);
  const state: Calendar["state"] =
    phase === "off" ? "off"
    : phase === "loading" ? "opening"
    : phase === "waiting" && !board ? "noboard"
    : phase !== "ready" ? (removed ? "removed" : "add")
    : !box ? "nokey"
    : !inbox ? "nohome"
    : days ? "open"
    : stopped ? (!kept.parcel && !floor.get() && joining() ? "joining" : "stopped")
    : kept && goneWhy(kept) ? goneWhy(kept)!
    : under || kept?.gone ? (q.isFetching ? "opening" : "none")
    : kept && !parcel ? "waiting"
    : !q.error && !got ? "opening"
    : "none";
  // A fault kept from an earlier visit is no Error any more, and says nothing of this one.
  const reason = q.error instanceof LoadError ? q.error.reason : q.error instanceof Error ? "fault" : typeof got === "string" ? "unverified" : null;
  return useMemo(() => ({ state, days, reason, offline, busy, refresh }), [state, days, reason, offline, busy, refresh]);
}
