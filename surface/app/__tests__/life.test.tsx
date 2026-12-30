import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { momentOf } from "../../shared/calendar";
import { type Life, sealLife } from "../../shared/life";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { makeQueryClient } from "../src/data";
import type { StoredDevice } from "../src/device";
import { LIFE_OFF, LifeContext, useLife, useLifeLive } from "../src/life-live";
import type { Live, LiveArgs } from "../src/sealed-live";
import { countCrypto, settle } from "./fixtures/settle";

// His open things on this device: what useLife gives a screen. How the copy is kept and dropped is sealed-keep.test.tsx's,
// for every sealed page. Made-up things.
jest.setTimeout(60_000);
const ID = "a".repeat(16);
const real = globalThis.fetch;
beforeAll(countCrypto);
beforeEach(() => AsyncStorage.clear());
afterEach(() => {
  cleanup();
  globalThis.fetch = real;
});

test("a screen gets his things opened, asked for at /life with the device's name; a device left out gets none; with no provider it is off", async () => {
  const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
  const at = Date.now();
  const life: Life = { v: 1, made: momentOf(at), tz: "UTC", things: [{ k: "made-up-key-0000000001", t: "Fix the zebra barn roof", a: "farm", who: "me", when: "week", cost: "about $1,900" }], duties: [], more: 2 };
  const own = await sealLife(pi.privateKey, life, { [ID]: await rawOf(box.publicKey) }, at);
  const others = await sealLife(pi.privateKey, life, { ["b".repeat(16)]: await rawOf(box.publicKey) }, at);
  const device: StoredDevice = { id: ID, pair: box, box, credential: "Y3JlZC0x", code: "123 456", made: momentOf(at) };
  const m = new Map<string, string>();
  const ls = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as Storage;
  const inbox = await rawOf(pi.publicKey);
  let seen: Live<Life> = LIFE_OFF;
  const Screen = () => ((seen = useLife()), null);
  const args: LiveArgs = { device, phase: "ready", removed: false, ls, board: true, inbox, now: new Date(at) };
  const Page = () => (
    <LifeContext.Provider value={useLifeLive(args)}>
      <Screen />
    </LifeContext.Provider>
  );
  const show = async (answer: unknown) => {
    cleanup();
    m.clear();
    const client = makeQueryClient();
    const asked: [string, string | null][] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      asked.push([url, new Headers(init?.headers).get("x-surface-device")]);
      return { ok: true, status: 200, type: "basic", redirected: false, json: async () => answer, headers: new Headers() };
    }) as never;
    render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
    await settle(client);
    await waitFor(() => expect(["opening", "waiting"]).not.toContain(seen.state), { timeout: 10_000 }).catch(() => {});
    await act(async () => client.unmount());
    return asked[0];
  };
  expect(await show(own)).toEqual(["/life", ID]);
  expect([seen.state, seen.body]).toEqual(["open", life]);
  await show(others);
  expect(seen.state).not.toBe("open");
  expect(seen.body).toBeNull();
  cleanup();
  render(<Screen />);
  expect(seen).toEqual(LIFE_OFF);
});
