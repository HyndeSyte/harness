import { dehydrate, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { config } from "../src/config";
import { BOARD_KEY, LoadError, makeQueryClient, persistOptions, useBoard, useNow } from "../src/data";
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
