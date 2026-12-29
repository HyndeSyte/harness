import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo, { useNetInfo } from "@react-native-community/netinfo";
import { dehydrate, focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { config } from "../src/config";
import { BOARD_KEY, LoadError, makePersister, makeQueryClient, persistOptions, useBoard, useNow, wireDevice } from "../src/data";
import { makeFixture } from "../src/dev/fixture";
import { toBoard } from "../src/snapshot";

describe("the saved cache keeps the last good board", () => {
  const save = (c: QueryClient) => dehydrate(c, persistOptions.dehydrateOptions).queries.map((q) => q.queryKey);

  test("a board is saved", async () => {
    const c = new QueryClient();
    c.setQueryData(BOARD_KEY, toBoard(makeFixture()));
    expect(save(c)).toEqual([BOARD_KEY]);
  });

  test("a refresh that fails keeps the board saved, with its data", async () => {
    const c = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    c.setQueryData(BOARD_KEY, toBoard(makeFixture()));
    await c.fetchQuery({ queryKey: BOARD_KEY, queryFn: () => Promise.reject(new LoadError("unreadable")) }).catch(() => {});
    expect(c.getQueryState(BOARD_KEY)?.status).toBe("error");
    const saved = dehydrate(c, persistOptions.dehydrateOptions).queries;
    expect(saved.map((q) => q.queryKey)).toEqual([BOARD_KEY]);
    expect(saved[0].state.data).toBeDefined();
  });

  test("a first load that fails saves nothing over what was there", async () => {
    const c = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await c.fetchQuery({ queryKey: BOARD_KEY, queryFn: () => Promise.reject(new LoadError("offline")) }).catch(() => {});
    expect(save(c)).toEqual([]);
  });
});

test("a read that took too long is not tried again on its own, so its wait is never tripled; a lost network is", () => {
  const retry = makeQueryClient().getDefaultOptions().queries!.retry as (n: number, e: unknown) => boolean;
  expect([retry(0, new LoadError("slow")), retry(0, new LoadError("offline"))]).toEqual([false, true]);
});

test("once this device's clock is set back, a read made ahead of it is asked again, and the cache is saved again at once", async () => {
  const real = Date.now;
  const from = real();
  const at = (days: number) => void (Date.now = () => real() + days * 86_400_000);
  const saved = async () => JSON.parse((await AsyncStorage.getItem("cain-app-cache"))!).buster;
  const save = (p: ReturnType<typeof makePersister>, buster: string) => void p.persistClient({ timestamp: from, buster, clientState: { mutations: [], queries: [] } });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    const { refetchOnMount } = makeQueryClient().getDefaultOptions().queries! as Record<string, (q: unknown) => unknown>;
    const read = { state: { dataUpdatedAt: from + 4 * 86_400_000 } };
    expect(refetchOnMount(read)).toBe("always");
    at(5);
    expect(refetchOnMount(read)).toBe(true);
    const p = makePersister();
    save(p, "first");
    await wait(50);
    save(p, "held");
    at(0);
    save(p, "last");
    await wait(500);
    expect(await saved()).toBe("last");
  } finally {
    Date.now = real;
    await AsyncStorage.clear();
  }
});

const cacheOf = (...keys: string[]) => ({ timestamp: Date.now(), buster: "b", clientState: { mutations: [], queries: keys.map((k) => ({ queryKey: [k], queryHash: k, state: { data: k } })) } }) as never;
const disk = () => AsyncStorage.getItem("cain-app-cache");
const saving = () => new Promise((r) => setTimeout(r, 400));

test("a cache dropped for good stays dropped: a save still waiting doesn't bring it back, and reading it back writes nothing", async () => {
  const p = makePersister();
  p.persistClient(cacheOf("board"));
  await p.removeClient();
  await saving();
  expect(await disk()).toBeNull();
  // One with a copy past its time in it, read back and then dropped (too old, or of an older version).
  const spent = { parcel: { n: 1, at: "2020-01-05T09:00:00Z" }, stopped: false };
  await AsyncStorage.setItem("cain-app-cache", JSON.stringify({ timestamp: 0, buster: "b", clientState: { mutations: [], queries: [{ queryKey: ["calendar", "x"], state: { data: spent } }] } }));
  const got = (await p.restoreClient()) as { clientState: { queries: { state: { data: { parcel: unknown } } }[] } };
  expect(got.clientState.queries[0].state.data.parcel).toBeNull();
  await p.removeClient();
  await saving();
  expect(await disk()).toBeNull();
});

test("a save there is no room for is tried once more without his calendar, never over a later save or a removal", async () => {
  const p = makePersister();
  const full = () => jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("QuotaExceededError"));
  await AsyncStorage.setItem("cain-app-cache", "days dropped since");
  full(); // for one try: the double's own store takes the rest
  p.persistClient(cacheOf("board", "calendar"));
  await saving();
  expect(JSON.parse((await disk())!).clientState.queries.map((q: { queryKey: string[] }) => q.queryKey[0])).toEqual(["board"]);
  let fail = (_: Error) => {};
  jest.spyOn(AsyncStorage, "setItem").mockImplementationOnce(() => new Promise((_, no) => void (fail = no)));
  p.persistClient(cacheOf("board", "calendar"));
  await saving();
  await p.removeClient();
  fail(new Error("QuotaExceededError"));
  await saving();
  expect(await disk()).toBeNull();
});

// A device he has taken off his list hears it from the next answer, so coming back to the page always asks for one.
test("coming back to the page asks the site, however lately it answered", async () => {
  const read = (globalThis.fetch = jest.fn(() => new Promise<Response>(() => {})));
  const c = makeQueryClient();
  c.setQueryData(BOARD_KEY, toBoard(makeFixture()));
  const { unmount } = renderHook(() => useBoard(), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: c }, children) });
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(read).toHaveBeenCalledTimes(1);
  unmount();
  c.clear();
  focusManager.setFocused(undefined);
});

// An iPhone's Home Screen app can go on saying there is no signal after it is back.
test("no signal by the phone's word alone gives way to a read that gets through, and is asked about at once", async () => {
  wireDevice();
  const tell = (NetInfo.addEventListener as jest.Mock).mock.calls[0][0] as (s: { isConnected: boolean }) => void;
  const before = (useNetInfo as jest.Mock).getMockImplementation();
  const phone = (isConnected: boolean) => {
    tell({ isConnected });
    (useNetInfo as jest.Mock).mockReturnValue({ isConnected });
  };
  const read = (globalThis.fetch = jest.fn(() => new Promise<Response>(() => {})));
  jest.useFakeTimers({ now: new Date("2026-12-03T14:00:00Z") });
  const board = toBoard(makeFixture(new Date()));
  const c = makeQueryClient();
  c.setQueryData(BOARD_KEY, board);
  try {
    const { result, rerender, unmount } = renderHook(() => useBoard(), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: c }, children) });
    expect([result.current.condition, read.mock.calls.length]).toEqual(["ready", 0]);
    jest.advanceTimersByTime(1000);
    phone(false);
    rerender();
    expect([result.current.condition, read.mock.calls.length]).toEqual(["offline", 1]);
    jest.advanceTimersByTime(1000);
    act(() => {
      c.setQueryData(BOARD_KEY, { ...board });
      jest.advanceTimersByTime(1);
    });
    expect(result.current.condition).toBe("ready");
    // Back, then lost again: that read says nothing about now.
    phone(true);
    rerender();
    jest.advanceTimersByTime(1000);
    phone(false);
    rerender();
    expect(result.current.condition).toBe("offline");
    unmount();
  } finally {
    c.clear();
    tell({ isConnected: true });
    (useNetInfo as jest.Mock).mockImplementation(before);
    jest.useRealTimers();
  }
});

test("when a view last came from the site: a refresh that fails doesn't move it, though the board stays", async () => {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  c.setQueryData(BOARD_KEY, toBoard(makeFixture()), { updatedAt: 1000 });
  globalThis.fetch = jest.fn(async () => Promise.reject(new TypeError("offline")));
  const { result } = renderHook(() => useBoard(), { wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: c }, children) });
  const from = Date.now();
  await act(() => result.current.refresh());
  expect([result.current.condition, !!result.current.board, result.current.loadedAt]).toEqual(["offline", true, 1000]);
  config.fixture = true;
  await act(() => result.current.refresh());
  config.fixture = false;
  expect(result.current.condition).toBe("ready");
  expect(result.current.loadedAt).toBeGreaterThanOrEqual(from);
});

describe("the clock catches up when the app comes back", () => {
  afterEach(() => jest.useRealTimers());
  const back = [
    ["the page is shown again", () => document.dispatchEvent(new Event("visibilitychange"))],
    ["the window is focused", () => window.dispatchEvent(new Event("focus"))],
  ] as const;
  test.each(back)("%s: today's date at once, not a minute later", (_name, fire) => {
    jest.useFakeTimers({ now: new Date("2026-12-03T22:00:00Z") });
    const { result } = renderHook(() => useNow());
    expect(result.current.toISOString()).toBe("2026-12-03T22:00:00.000Z");
    jest.setSystemTime(new Date("2026-12-04T07:30:20Z"));
    act(() => fire());
    expect(result.current.toISOString()).toBe("2026-12-04T07:30:20.000Z");
  });
});
