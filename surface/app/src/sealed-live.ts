// This device's copy of a sealed page (shared/sealed.ts): the parcel fetched from the page's address on the Worker, kept
// sealed in the app's own cache (as his talk is, src/data.ts), and opened in memory only, with this device's box key.
// His calendar (src/calendar-live.ts) and the mail he owes (src/owed-live.ts) are each one call of it, so a fix here is
// a fix to both. src/answering.tsx runs them beside talking, with the same keys and board.
import { useNetInfo } from "@react-native-community/netinfo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { DEVICE_HEADER, open, parcelProblem, replaces, type Names, type Road, type Sealed } from "../../shared/sealed";
import type { Phase } from "./answering";
import { BOARD_KEY, LoadError } from "./data";
import type { StoredDevice } from "./device";
import { loadJson, type Reason } from "./snapshot";

export const SOON_MS = 30_000;

// off: this browser can't hold the keys. add: not a device he added (removed: not any more). nokey: no box key,
// or the board names none of home's.
// opening: the keys or the parcel are still being read. waiting: on its way, since home hasn't sealed one for this
// device yet. stopped: the Worker says it isn't one of the devices. none: it couldn't be fetched
// or opened. open: the page's body.
export interface Live<B> {
  state: "off" | "add" | "removed" | "nokey" | "opening" | "none" | "waiting" | "stopped" | "open";
  body: B | null;
  reason: Reason | null;
  offline: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
}
export interface LiveArgs {
  device: StoredDevice | null;
  phase: Phase;
  removed: boolean;
  ls: Storage | null; // the browser's own store, where each page's floor is kept
  inbox: string | undefined;
}
type Opened<B> = B | "not-for-this-device" | "unreadable";
// What is kept, sealed: the newest parcel, or null when home hasn't sent one. stopped: the Worker said this isn't one
// of the devices, so nothing it holds is shown, with or without a signal, until a parcel comes for it again.
export interface Kept<P extends string = string> {
  parcel: Sealed<P> | null;
  stopped: boolean;
}
// The lowest number a parcel may have, kept apart from the copy so a wipe leaves it: once a parcel opened here, no older
// one is taken again, not even by an empty device; once this device was told it isn't one, not that same one either.
export interface Floor {
  get: () => number;
  raise: (n: number) => void;
}
// One floor for each page and device, so one page's parcel never holds back another's.
export function floorOf(ls: Storage | null, road: Pick<Names, "path">, device: string): Floor {
  const key = `cain-${road.path.slice(1)}-floor:${device}`;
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
// The device starts over: its floor on every page goes.
export function forgetFloors(ls: Storage | null, device: string): void {
  try {
    if (ls) for (const k of Array.from({ length: ls.length }, (_, i) => ls.key(i))) if (k?.startsWith("cain-") && k.endsWith(`-floor:${device}`)) ls.removeItem(k);
  } catch {}
}
export async function fetchSealed<P extends string>(road: Names<P>, device: string, floor: Floor, kept: Kept<P> | undefined, opens: (p: Sealed<P>) => Promise<unknown>, fetchImpl?: Parameters<typeof loadJson>[2]): Promise<Kept<P>> {
  const held = kept?.parcel ?? null;
  type Got = { ok: true; kept: Kept<P> } | { ok: false; reason: Reason };
  const got = await loadJson<Got>(
    road.path,
    (raw) => (parcelProblem(road, raw) ? { ok: false, reason: "unreadable" } : { ok: true, kept: { parcel: raw as Sealed<P>, stopped: false } }),
    fetchImpl,
    { [DEVICE_HEADER]: device },
    { 404: { ok: true, kept: { parcel: held, stopped: !!kept?.stopped } }, 410: { ok: true, kept: { parcel: held, stopped: true } } },
  );
  if (!got.ok) throw new LoadError(got.reason);
  if (got.kept.stopped && held) floor.raise(held.n + 1);
  const next = got.kept.parcel;
  if (!next || next === held) return got.kept;
  // Never an older one over a newer (the same one again is the usual answer), nor one that doesn't open over a good one.
  if (next.n < floor.get() || !replaces(next, held)) return { parcel: held, stopped: !!kept?.stopped };
  if (typeof (await opens(next)) === "string") throw new LoadError("unverified");
  floor.raise(next.n);
  return got.kept;
}

export function useSealedLive<B, P extends string>(road: Road<B, P>, name: readonly string[], { device, phase, removed, ls, inbox }: LiveArgs): Live<B> {
  const client = useQueryClient();
  const offline = useNetInfo().isConnected === false;
  const box = device?.box?.privateKey;
  const id = device?.id;
  const key = [...name, id ?? ""];
  const ready = phase === "ready" && !!box && !!id && !!inbox;
  const q = useQuery({
    queryKey: key,
    queryFn: () => fetchSealed(road, id!, floorOf(ls, road, id!), client.getQueryData<Kept<P>>(key), (p) => open(road, box!, inbox!, id!, p)),
    enabled: ready,
    // On its way: it asks again by itself, so there is nothing to tap.
    refetchInterval: ({ state: { data } }) => (data && (data.stopped || !data.parcel) ? SOON_MS : 5 * 60_000),
  });
  const kept = q.data;
  const stopped = !!kept?.stopped;
  const parcel = stopped ? null : kept?.parcel;
  const [opened, setOpened] = useState<{ box: CryptoKey; got: Opened<B> } | null>(null);
  useEffect(() => {
    if (!ready || !parcel) return setOpened(null);
    let live = true;
    void open(road, box, inbox, id, parcel)
      .catch(() => "unreadable" as const)
      .then((got) => live && setOpened({ box, got }));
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
  const state: Live<B>["state"] =
    phase === "off" ? "off"
    : phase === "loading" ? "opening"
    : phase !== "ready" ? (removed ? "removed" : "add")
    : !box || !inbox ? "nokey"
    : body ? "open"
    : stopped ? "stopped"
    : kept && !parcel ? "waiting"
    : !q.error && !got ? "opening"
    : "none";
  const reason = q.error instanceof LoadError ? q.error.reason : typeof got === "string" ? "unverified" : null;
  return useMemo(() => ({ state, body, reason, offline, busy, refresh }), [state, body, reason, offline, busy, refresh]);
}
