import AsyncStorage from "@react-native-async-storage/async-storage";
import type { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { momentOf } from "../../shared/calendar";
import { MAIL, sealMail } from "../../shared/mail";
import type { Names } from "../../shared/sealed";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { CALENDAR_KEY } from "../src/calendar-live";
import { BOARD_KEY, makePersister, makeQueryClient, persistOptions } from "../src/data";
import type { StoredDevice } from "../src/device";
import { isSealed, PAGES, type SealedKey } from "../src/sealed-keep";
import { useSealedLive, type Live, type LiveArgs } from "../src/sealed-live";
import { countCrypto, settle } from "./fixtures/settle";

// What a device keeps of a sealed page is held to the same rules whichever page it is. calendar.test.tsx has them for his
// calendar; here they are for the mail list, through the same fetch and the app's own storage. A made-up list.
jest.setTimeout(60_000);
// The Worker's own list. Not an import: the Worker's code is checked with its own types, not the app's.
const { ROADS } = jest.requireActual<{ ROADS: Readonly<Record<string, Names>> }>("../../worker/src/calendar");
const MAIL_KEY: SealedKey<typeof MAIL.purpose> = [PAGES[MAIL.purpose]];
const HOUR = 3_600_000;
const [ID, OTHER] = ["0123456789abcdef", "feedfeedfeedfeed"];
const today = Date.now();
const clock = Date.now;
const real = globalThis.fetch;
let ahead = 0;
beforeAll(countCrypto);
beforeEach(async () => {
  ahead = 0;
  Date.now = () => clock() + ahead;
  await AsyncStorage.clear();
});
afterEach(() => {
  cleanup();
  Date.now = clock;
  globalThis.fetch = real;
});

test("every sealed page the Worker takes is one the app keeps by the rules, each under a name of its own", () => {
  expect(Object.keys(PAGES).sort()).toEqual(Object.values(ROADS).map((r) => r.purpose).sort());
  expect(new Set(Object.values(PAGES)).size).toBe(Object.keys(PAGES).length);
  for (const name of Object.values(PAGES)) expect(isSealed([name, ID])).toBe(true);
  expect([isSealed(BOARD_KEY), isSealed(CALENDAR_KEY)]).toEqual([false, true]);
  // One page under another's name doesn't compile.
  // @ts-expect-error
  const wrong: SealedKey<typeof MAIL.purpose> = CALENDAR_KEY;
  expect(wrong).not.toEqual(MAIL_KEY);
});

const disk = async () => (await AsyncStorage.getItem("cain-app-cache")) ?? "";
async function world() {
  const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
  const inbox = await rawOf(pi.publicKey);
  const boxes = { [ID]: await rawOf(box.publicKey) };
  const sealed = (hours: number) => {
    const at = today + hours * HOUR;
    return sealMail(pi.privateKey, { v: 1, made: momentOf(at), tz: "UTC", read: null, stop: null, items: [], more: 0 }, boxes, at);
  };
  const device: StoredDevice = { id: ID, pair: box, box, credential: "Y3JlZC0x", code: "123 456", made: momentOf(today) };
  const m = new Map<string, string>();
  const ls = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as Storage;
  // The app opened `hours` on, on what its storage held, then closed. mail: false, on a screen that fetches no mail list.
  // before: what else is in its cache as it opens.
  const open = async (hours: number, answer: unknown, { mail = true, before, ...over }: Partial<LiveArgs> & { mail?: boolean; before?: (c: QueryClient) => void } = {}) => {
    cleanup();
    ahead = hours * HOUR;
    let live: Live<unknown> | null = null;
    const args: LiveArgs = { device, phase: "ready", removed: false, ls, board: true, inbox, now: new Date(Date.now()), ...over };
    const Mail = () => ((live = useSealedLive(MAIL, MAIL_KEY, args)), null);
    const client = makeQueryClient();
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
    globalThis.fetch = jest.fn(async (url: string) => {
      if (url !== MAIL.path || !answer) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, type: "basic", redirected: false, json: async () => answer, headers: new Headers() };
    }) as never;
    render(<PersistQueryClientProvider client={client} persistOptions={{ ...persistOptions, persister: makePersister() }}>{mail ? <Mail /> : null}</PersistQueryClientProvider>);
    await settle(client);
    if (mail) await waitFor(() => expect(live!.state).not.toBe("opening"), { timeout: 10_000 });
    // Then something else changes, and past the moment the app waits before it saves.
    act(() => {
      before?.(client);
      client.setQueryData(BOARD_KEY, { made: "up" } as never);
    });
    await settle(client);
    await act(async () => void (await new Promise((r) => setTimeout(r, 500))));
    client.unmount();
    return [(live as Live<unknown> | null)?.state ?? null, (await disk()).includes(MAIL.purpose)];
  };
  return { sealed, open, ls };
}

test("the mail list's copy: there at 2 days 23 hours, gone from the page and from storage at 3 days 1, and only a new one brings it back", async () => {
  const w = await world();
  const first = await w.sealed(0);
  expect(await w.open(0, first)).toEqual(["open", true]);
  expect(await w.open(71, null)).toEqual(["open", true]);
  expect(await w.open(73, null)).toEqual(["old", false]);
  expect(await w.open(74, first)).toEqual(["old", false]);
  expect(w.ls.getItem(`cain-mail-floor:${ID}`)).toBe(String(first.n));
  expect(await w.open(75, await w.sealed(75))).toEqual(["open", true]);
});

test("it goes as the app's cache is read back, on a screen that fetches no mail list, and what else was saved stays", async () => {
  const w = await world();
  expect(await w.open(0, await w.sealed(0))).toEqual(["open", true]);
  expect(await w.open(71, null, { mail: false })).toEqual([null, true]);
  expect(await w.open(73, null, { mail: false })).toEqual([null, false]);
  expect(await disk()).toContain('"queryKey":["board"]');
});

test("a save there is no room for is tried once more without the mail list", async () => {
  const w = await world();
  // Room for the board, never for a sealed copy. Put back by hand: this storage is a stand-in already, so a spy on it
  // would replace what it falls back on.
  const put = AsyncStorage.setItem;
  const tried: boolean[] = [];
  AsyncStorage.setItem = async (k: string, v: string) => {
    tried.push(v.includes(MAIL.purpose));
    if (tried[tried.length - 1]) throw new Error("QuotaExceededError");
    return put(k, v);
  };
  try {
    expect(await w.open(0, await w.sealed(0))).toEqual(["open", false]);
  } finally {
    AsyncStorage.setItem = put;
  }
  expect(tried.slice(-2)).toEqual([true, false]);
  expect(await disk()).toContain('"queryKey":["board"]');
});

test("a removed device's copy goes from its storage, and so does one an earlier set-up left", async () => {
  const w = await world();
  const parcel = await w.sealed(0);
  expect(await w.open(0, parcel)).toEqual(["open", true]);
  expect(await w.open(1, null, { phase: "none", removed: true })).toEqual(["removed", false]);
  // Another set-up's, put there under its own id: gone once this device is the one on home's list.
  expect(await w.open(1, parcel, { before: (c) => c.setQueryData([...MAIL_KEY, OTHER], { parcel, stopped: false }) })).toEqual(["open", true]);
  expect(await disk()).toContain(OTHER);
  expect(await w.open(1, null)).toEqual(["open", true]);
  expect(await disk()).not.toContain(OTHER);
});

test("with no board to go by it says so, and a copy made ahead of this device's clock is a wrong clock, not an old copy", async () => {
  const w = await world();
  expect(await w.open(0, null, { phase: "waiting", board: false })).toEqual(["noboard", false]);
  expect(await w.open(-2, await w.sealed(0))).toEqual(["clock", false]);
});
