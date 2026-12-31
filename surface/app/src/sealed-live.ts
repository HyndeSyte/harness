// This device's copy of a sealed page (shared/sealed.ts): the parcel fetched from the page's address on the Worker, kept
// sealed in the app's own cache (as his talk is, src/data.ts), and opened in memory only, with this device's box key.
// His calendar (src/calendar-live.ts) and the mail he owes (src/owed-live.ts) are each one call of it, so a fix here is
// a fix to both.
// src/answering.tsx runs them beside talking, with the same keys and board.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Platform } from "react-native";
import { DEVICE_HEADER, open, parcelProblem, replaces, type Names, type Road, type Sealed } from "../../shared/sealed";
import type { Phase } from "./answering";
import { BOARD_KEY, LoadError, useNoSignal } from "./data";
import type { StoredDevice } from "./device";
import { clockWrong, dropSpent, goneWhy, spent, type Kept, type PAGES, type SealedKey } from "./sealed-keep";
import { loadJson, type Reason } from "./snapshot";

export const SOON_MS = 30_000;
const JOIN_MS = 3 * 60_000; // how long a device counts as just added
// off: this browser can't hold the keys. add: not a device he added (removed: not any more). nokey: it has no box key.
// nohome: the board names no key of home's. noboard: there is no board to go by.
// opening: the keys or the parcel are still being read. waiting: on its way, since home hasn't sealed one for this
// device yet. old: the copy here was over three days old, so it is gone. clock: this device's clock is wrong, so a copy
// just made looks too old or not made yet. joining: just added, and home hasn't sealed one for it yet. stopped: the Worker says it isn't one of the devices. none: it couldn't be fetched
// or opened. open: the page's body.
// fault: the site answered with an error, or something failed that has no name of its own.
export type Trouble = Reason | "fault";
export interface Live<B> {
  state: "off" | "add" | "removed" | "nokey" | "nohome" | "noboard" | "opening" | "none" | "waiting" | "old" | "clock" | "joining" | "stopped" | "open";
  body: B | null;
  reason: Trouble | null;
  failing?: boolean; // a try failed and no load has come since
  offline: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
}
export interface LiveArgs {
  device: StoredDevice | null;
  phase: Phase;
  removed: boolean;
  ls: Storage | null; // the browser's own store, where each page's floor is kept
  board: boolean; // whether there is one to go by
  inbox: string | undefined;
  now: Date;
}
// Where a page's parcel is kept a second time, for the service worker (his calendar only: src/device.ts keepCalendar).
export interface Copy<P extends string> {
  keep?: (c: { device: string; inbox: string; parcel: Sealed<P> }) => Promise<unknown>;
  drop?: (but?: string) => Promise<unknown>;
}
type Opened<B> = B | "not-for-this-device" | "unreadable";
// The lowest number a parcel may have, kept apart from the copy so a wipe leaves it: once a parcel opened here, no older
// one is taken again, not even by an empty device; once this device was told it isn't one, not that same one either.
export interface Floor {
  get: () => number;
  raise: (n: number) => void;
}
const floorKey = (road: Pick<Names, "path">, device: string) => `cain-${road.path.slice(1)}-floor:${device}`;
// One floor for each page and device, so one page's parcel never holds back another's.
export function floorOf(ls: Storage | null, road: Pick<Names, "path">, device: string): Floor {
  const key = floorKey(road, device);
  const get = () => {
    try {
      return Number(ls?.getItem(key)) || 0;
    } catch {
      return 0;
    }
  };
  const raise = (n: number) => {
    try {
      if (n > get()) ls?.setItem(key, String(n));
    } catch {}
  };
  return { get, raise };
}
// Whether no parcel of this page ever opened on this device. False when its store can't be read: then nothing says so.
export function neverOpened(ls: Storage | null, road: Pick<Names, "path">, device: string): boolean {
  try {
    return !!ls && ls.getItem(floorKey(road, device)) === null;
  } catch {
    return false;
  }
}
// The device starts over: its floor on every page goes.
export function forgetFloors(ls: Storage | null, device: string): void {
  try {
    if (ls) for (const k of Array.from({ length: ls.length }, (_, i) => ls.key(i))) if (k?.startsWith("cain-") && k.endsWith(`-floor:${device}`)) ls.removeItem(k);
  } catch {}
}
export async function fetchSealed<P extends string>(road: Names<P>, device: string, floor: Floor, kept: Kept<P> | undefined, opens: (p: Sealed<P>) => Promise<unknown>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept<P>> {
  const held = kept?.parcel ?? null;
  const same = (stopped: boolean): Kept<P> => ({ parcel: held, stopped, gone: kept?.gone });
  // Only what came can be unreadable: an error page isn't an update.
  let fine = false;
  let site = NaN; // the site's own time (Date), only from an answer nothing on the way may keep
  const ask: typeof fetchImpl = async (url, init) => {
    const res: { headers?: Headers } & Awaited<ReturnType<NonNullable<typeof fetchImpl>>> = await (fetchImpl ?? fetch)(url, init);
    fine = !!res.ok;
    site = /\bno-store\b/i.test(res.headers?.get("cache-control") ?? "") ? Date.parse(res.headers?.get("date") ?? "") : NaN;
    return res;
  };
  type Got = { ok: true; kept: Kept<P> } | { ok: false; reason: Reason };
  const got = await loadJson<Got>(
    road.path,
    (raw) => (parcelProblem(road, raw) ? { ok: false, reason: "unreadable" } : { ok: true, kept: { parcel: raw as Sealed<P>, stopped: false } }),
    ask,
    { [DEVICE_HEADER]: device },
    { 404: { ok: true, kept: same(!!kept?.stopped) }, 410: { ok: true, kept: same(true) } },
  );
  if (!got.ok) throw got.reason === "unreadable" && !fine ? new Error("the site answered with an error") : new LoadError(got.reason);
  const notFor = (): Kept<P> => {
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

export function useSealedLive<B, P extends keyof typeof PAGES>(road: Road<B, P>, name: SealedKey<P>, { device, phase, removed, ls, board, inbox, now, copy }: LiveArgs & { copy?: Copy<P> }): Live<B> {
  const client = useQueryClient();
  const box = device?.box?.privateKey;
  const id = device?.id;
  const key = [...name, id ?? ""];
  const ready = phase === "ready" && !!box && !!id && !!inbox;
  const floor = useMemo(() => floorOf(ls, road, id ?? ""), [ls, road, id]);
  // Another tab raised it: read again now, not at the next tick of the clock.
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const on = (e: StorageEvent) => (e.key === floorKey(road, id ?? "") ? look() : undefined);
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, [road, id]);
  // Just added: this page saw home's list take it. Timed by the page, since this device's clock may be wrong.
  const added = useRef({ waiting: false, at: -Infinity });
  if (phase === "waiting" && board) added.current.waiting = true;
  else if (phase === "ready" && added.current.waiting) added.current = { waiting: false, at: performance.now() };
  const joining = () => performance.now() - added.current.at < JOIN_MS;
  const q = useQuery({
    queryKey: key,
    queryFn: () => fetchSealed(road, id!, floor, client.getQueryData<Kept<P>>(key), (p) => open(road, box!, inbox!, id!, p)),
    enabled: ready,
    // On its way: it asks again by itself, so there is nothing to tap. Every few seconds only while just added.
    refetchInterval: ({ state: { data } }) => (data?.parcel && !data.stopped ? 5 * 60_000 : joining() ? 5_000 : SOON_MS),
  });
  const offline = useNoSignal(q.dataUpdatedAt);
  // Kept here, since the query forgets it as the next try starts. It goes when a load comes, or for another device.
  const failed = useRef<{ id?: string; at: number } | null>(null);
  if (q.failureCount > 0) failed.current = { id, at: q.dataUpdatedAt };
  else if (failed.current?.id !== id || failed.current?.at !== q.dataUpdatedAt) failed.current = null;
  const failing = !!failed.current;
  const kept = q.data && dropSpent(q.data);
  const stopped = !!kept?.stopped;
  // One held from before that is under the lowest number stays hidden: this device was told it isn't one while it held it.
  const under = !!kept?.parcel && kept.parcel.n < floor.get();
  const parcel = stopped || under ? null : kept?.parcel;
  const [opened, setOpened] = useState<{ box: CryptoKey; got: Opened<B>; parcel: Sealed<P> } | null>(null);
  useEffect(() => {
    if (!ready || !parcel) return setOpened(null);
    let live = true;
    void open(road, box, inbox, id, parcel)
      .catch(() => "unreadable" as const)
      .then((got) => live && setOpened({ box, got, parcel }));
    return () => {
      live = false;
    };
  }, [road, ready, parcel, box, id, inbox]);
  // Stopped: removed, or its box key hasn't reached home yet. The signed device list says which, so it is read again now.
  useEffect(() => {
    if (stopped) void client.refetchQueries({ queryKey: BOARD_KEY });
  }, [stopped, client]);
  // Not on his list of devices: the sealed copy goes too, here and in the app's cache. So does one an earlier set-up left.
  const unlisted = phase === "none" || phase === "waiting";
  useEffect(() => {
    if ((unlisted && kept) || phase === "ready") client.removeQueries({ queryKey: name, predicate: (x) => unlisted || x.queryKey[1] !== id });
  }, [unlisted, kept, phase, id, client, name]);
  // The service worker's copy follows this one: the parcel once it has opened with these keys, gone when this isn't one
  // of his devices or the Worker says so, never another device's, and emptied once it is past its time.
  const read = opened && ready && opened.box === box && opened.parcel === parcel && typeof opened.got === "object" ? opened.parcel : null;
  useEffect(() => {
    if (read && id && inbox) void copy?.keep?.({ device: id, inbox, parcel: read }).catch(() => {});
  }, [read, id, inbox, copy]);
  const gone = !!kept?.gone;
  useEffect(() => {
    if (unlisted || stopped || phase === "ready") void copy?.drop?.(unlisted || stopped ? undefined : id).catch(() => {});
  }, [unlisted, stopped, gone, phase, id, copy]);
  // Too old: every sealed copy past its time goes from here and the app's cache, whichever set-up left it and whatever
  // keeps a newer from coming. What went wrong stays on the query, and the lowest number stays apart.
  useEffect(() => {
    for (const x of client.getQueryCache().findAll({ queryKey: name })) {
      const had = x.state.data as Kept<P> | undefined;
      const left = had && dropSpent(had);
      if (left !== had) x.setState({ data: left });
    }
  }, [client, name, q.data, now]);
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
  const body = got && typeof got === "object" ? got : null;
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
  const state: Live<B>["state"] =
    phase === "off" ? "off"
    : phase === "loading" ? "opening"
    : phase === "waiting" && !board ? "noboard"
    : phase !== "ready" ? (removed ? "removed" : "add")
    : !box ? "nokey"
    : !inbox ? "nohome"
    : body ? "open"
    : stopped ? (!kept.parcel && !floor.get() && joining() ? "joining" : "stopped")
    : kept && goneWhy(kept) ? goneWhy(kept)!
    : under || kept?.gone ? (q.isFetching ? "opening" : "none")
    : kept && !parcel ? "waiting"
    : !q.error && !got ? "opening"
    : "none";
  // A fault kept from an earlier visit is no Error any more, and says nothing of this one.
  const reason = q.error instanceof LoadError ? q.error.reason : q.error instanceof Error ? "fault" : typeof got === "string" ? "unverified" : null;
  return useMemo(() => ({ state, body, reason, failing, offline, busy, refresh }), [state, body, reason, failing, offline, busy, refresh]);
}
