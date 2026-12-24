// The snapshot as a query: fetched and verified (src/snapshot.ts), kept in a persisted cache so the app
// opens on the last good snapshot, refreshed on focus, on reconnect, every few minutes and by pull to
// refresh. A failed refresh keeps the last good snapshot on screen; the screens say what happened in
// one calm line with one Retry.
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo, { useNetInfo } from "@react-native-community/netinfo";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { focusManager, onlineManager, QueryClient, useQuery, type Query } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import { config } from "./config";
import { loadSnapshot, toBoard, type Board, type Reason } from "./snapshot";
import { isStale } from "./time";

export class LoadError extends Error {
  constructor(public reason: Reason) {
    super(reason);
    this.name = "LoadError";
  }
}

export const BOARD_KEY = ["board"] as const;
const DAY = 86_400_000;
// The cache's own version: bumped whenever Board's shape changes, so an old cache is dropped, never read.
export const CACHE_BUSTER = "board-v4-2";

export async function fetchBoard(): Promise<Board> {
  if (config.fixture) {
    // Dev only (src/config.ts): the sample items, unsigned.
    const { makeFixture, FIXTURE_ASKS } = require("./dev/fixture") as typeof import("./dev/fixture");
    return { ...toBoard(makeFixture(new Date())), asks: FIXTURE_ASKS };
  }
  const loaded = await loadSnapshot(config.snapshotUrl, config.publicKey);
  if (!loaded.ok) throw new LoadError(loaded.reason);
  return loaded.board;
}

// Only a network failure or an unreadable answer is worth trying again on its own; a sign-in, a refusal,
// an unknown format or a bad signature will not change by retrying, and one that took too long has had its
// whole wait already (snapshot.ts, LOAD_LIMIT): it says so with Retry, and the next refresh tries again.
const retryable = (e: unknown) => e instanceof LoadError && (e.reason === "offline" || e.reason === "unreadable");

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 7 * DAY,
        staleTime: 60_000,
        refetchInterval: 5 * 60_000,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        // Always run the fetch, so an offline device gets the offline line rather than a paused query.
        networkMode: "always",
        retry: (count, e) => retryable(e) && count < 2,
      },
    },
  });
}

export const persister = createAsyncStoragePersister({ storage: AsyncStorage, key: "cain-app-cache" });
// Only a query holding a board is saved: a refresh that fails leaves its error on the query, and saving
// that would overwrite the last good snapshot with nothing.
export const persistOptions = {
  persister,
  maxAge: 7 * DAY,
  buster: CACHE_BUSTER,
  dehydrateOptions: { shouldDehydrateQuery: (q: Query) => q.state.data !== undefined },
};

// Online and focus come from the device: NetInfo (navigator.onLine on web) and the app's state on native.
let wired = false;
export function wireDevice() {
  if (wired) return;
  wired = true;
  onlineManager.setEventListener((setOnline) => NetInfo.addEventListener((s) => setOnline(s.isConnected !== false)));
  if (Platform.OS !== "web") {
    focusManager.setEventListener((handleFocus) => {
      const sub = AppState.addEventListener("change", (s) => handleFocus(s === "active"));
      return () => sub.remove();
    });
  }
}

// The minute clock, for "Updated", the date and every "N days ago". It also ticks the moment the app
// comes back (the page shown again or focused on web, the app active on native), so a PWA reopened the
// next morning shows today at once, not after the next minute.
// One clock for the whole app (Dec 20): the root holds it (Clock, set in _layout.tsx) and every useNow
// under it, useBoard's included, reads that same value, so the bar, the titles, every row and the sheet
// word an old snapshot against one now. Outside a Clock, useNow keeps its own.
export const Clock = createContext<Date | null>(null);
export function useNow(): Date {
  const shared = useContext(Clock);
  const own = shared === null;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!own) return;
    const tick = () => setNow(new Date());
    const t = setInterval(tick, 60_000);
    if (Platform.OS === "web" && typeof window !== "undefined") {
      const onVisible = () => {
        if (document.visibilityState !== "hidden") tick();
      };
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("focus", tick);
      window.addEventListener("pageshow", tick);
      return () => {
        clearInterval(t);
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("focus", tick);
        window.removeEventListener("pageshow", tick);
      };
    }
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") tick();
    });
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [own]);
  return shared ?? now;
}

// What the screens need: the board (the last good one, even after a failed refresh), and one word for
// what to say about it.
//   loading: nothing yet, first load (the skeleton).
//   ready: a board, nothing to say.
//   stale / offline / problem: a board with one calm line and Retry (problem carries the reason).
//   failed: no board at all, and why.
export type Condition = "loading" | "ready" | "stale" | "offline" | "problem" | "failed";

export interface BoardState {
  board: Board | null;
  condition: Condition;
  reason: Reason | null;
  refreshing: boolean;
  // When this device last got a view from the site; a refresh that fails leaves it. Not known: none counts as fresh.
  loadedAt?: number;
  now: Date;
  refresh: () => Promise<void>;
}

export function useBoard(): BoardState {
  const q = useQuery({ queryKey: BOARD_KEY, queryFn: fetchBoard });
  const net = useNetInfo();
  const now = useNow();
  const [pulling, setPulling] = useState(false);
  const refetch = q.refetch;
  const refresh = useCallback(async () => {
    setPulling(true);
    try {
      await refetch();
    } finally {
      setPulling(false);
    }
  }, [refetch]);
  const board = q.data ?? null;
  const reason = q.error instanceof LoadError ? q.error.reason : q.error ? "unreadable" : null;
  return { board, condition: conditionOf(board, reason, q.isPending && !q.error, net.isConnected === false, now), reason, refreshing: pulling, loadedAt: q.dataUpdatedAt, now, refresh };
}

export function conditionOf(board: Board | null, reason: Reason | null, pending: boolean, deviceOffline: boolean, now: Date): Condition {
  if (!board) return pending ? "loading" : "failed";
  if (deviceOffline || reason === "offline") return "offline";
  if (reason) return "problem";
  if (isStale(board.madeAt, now)) return "stale";
  return "ready";
}
