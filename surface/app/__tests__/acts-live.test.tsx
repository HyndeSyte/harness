import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useMemo, useState, type ReactNode } from "react";
import { actShown } from "../../shared/act";
import { asItCame, type Life, openLife, sealLife } from "../../shared/life";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { ACT_KEY, type ActDeps, ActKeep, canUndo, forgetActs, type Kept, type Tapped } from "../src/act-keep";
import { FAILED, NO_UNDO, NOT_BACK, NOT_TAKEN } from "../src/act-say";
import { type Acts, ACTS_OFF, ActsContext, useActs, useActsLive } from "../src/acts";
import { TapBar } from "../src/components/Acts";
import { Button } from "../src/components/Page";
import { TapTrouble } from "../src/components/TapTrouble";
import { Clock } from "../src/data";
import { LIFE_OFF, LifeContext } from "../src/life-live";
import { type Things, useHealthNames, useThings } from "../src/life-now";
import { shut, unlock } from "../src/lock";
import type { AnswerResult } from "../src/snapshot";

jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn() }), usePathname: () => "/load" }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

// How a tap joins the pages: useActsLive beside the list, and useThings, which every page reads. Home's word is made up
// here; against Cain's own code see cain/tests/site-page-acts.
const K = "a".repeat(22);
// The lock every browser he uses has, and this one hasn't: without it nothing is called back.
Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (_name: string, run: () => Promise<unknown>) => run() } });
const list = (over: Partial<Life> = {}): Life => ({ made: new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/, "Z"), tz: "UTC", things: [{ k: K, t: "Fix the gate", a: "farm", who: "me", when: "week", shows: "all" }], duties: [], acts: true, ...over }) as Life;
let acts: Acts, seen: Things, nonces: string[], answer: (a: AnswerResult) => void, asked = 0, drawn: number[], away = false, bar = false;
function Spy() {
  acts = useActs();
  drawn.push(acts.all.length);
  seen = useThings(true);
  return <>{seen.things?.map((t) => <Button key={t.k} name={t.t} onPress={() => void acts.tap(t.choice ? { act: "pick", pick: "1" } : { act: "done" }, t.k)} testID={`go-${t.k[0]}`} />)}{bar ? <TapBar /> : null}</>;
}
function Page({ life: body, sender, inbox, children }: { life: Life; sender: ActDeps["sender"]; inbox?: string; children: ReactNode }) {
  const life = useMemo(() => ({ ...LIFE_OFF, state: "open" as const, body, refresh: async () => void asked++ }), [body]);
  const [answers, setAnswers] = useState<readonly AnswerResult[]>([]);
  answer = (a) => setAnswers((all) => [...all, a]);
  const [post] = useState(() => async (e: Parameters<ActDeps["post"]>[0]) => {
    if (away) return { ok: false as const, failure: "offline" as const };
    if (e.kind === "message") nonces.push(e.message.nonce);
    return { ok: true as const };
  });
  const [refetch] = useState(() => () => undefined);
  const board = useMemo(() => new Date().toISOString(), [answers]);
  const live = useActsLive({ sender, ls: localStorage, inbox, answers, board, post, refetch, life });
  return <LifeContext.Provider value={life}><ActsContext.Provider value={live}>{children}</ActsContext.Provider></LifeContext.Provider>;
}
const device = async (id = "d") => ({ id: id.repeat(16), key: (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey, box: await makeBoxPair() });
async function open(life = list(), own?: ActDeps["sender"]) {
  const sender = own ?? (await device()), inbox = await rawOf((await makeBoxPair()).publicKey);
  const page = (by: ActDeps["sender"], clock: Date | null = null, over: { life?: Life; inbox?: string } = {}) => <Clock.Provider value={clock}><Page life={life} sender={by} inbox={inbox} {...over}><Spy /></Page></Clock.Provider>;
  const { rerender } = render(page(sender));
  return { sender, again: (by = sender, clock: Date | null = null, over = {}) => act(async () => rerender(page(by, clock, over))) };
}
const tapped = async () => {
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await acts.tap({ act: "done" }, K)));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
};
const word = (state: "applied" | "refused", why: string | null = null) => act(async () => answer({ nonce: nonces.at(-1)!, state, why } as AnswerResult));
beforeEach(() => ((nonces = []), (away = false), (bar = false), (drawn = []), localStorage.clear()));
afterEach(() => (jest.restoreAllMocks(), cleanup(), act(shut)));

// A refusal he hasn't seen is kept (act-keep.ts) until the page says he has (useSeen): neither does anything without the other.
test("turned down while the page is hidden: a day and more later it is there when he looks, and ten minutes after that it goes", async () => {
  bar = true;
  const t = await open();
  await tapped();
  const look = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"), says = () => screen.getByTestId("tap-bar-line").textContent;
  await word("refused", "It changed since you saw it");
  await waitFor(() => expect(acts.all[0].state).toBe("refused"));
  const from = Date.now() + 26 * 3_600_000, clock = jest.spyOn(Date, "now");
  const at = async (min: number) => (clock.mockReturnValue(from + min * 60_000), await t.again(t.sender, new Date(from + min * 60_000)));
  for (const min of [0, 11]) {
    await at(min);
    expect(acts.all.map((r) => r.shown)).toEqual([undefined]);
  }
  look.mockReturnValue("visible");
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(acts.all[0].shown).toBe(from + 11 * 60_000));
  expect(says()).toBe("Fix the gate: Not done. It changed, or you didn't have all of it here. Look again, or tell Cain.");
  await at(20);
  expect(says()).toMatch(/Not done/);
  await at(22);
  expect(says()).toBe("");
}, 20_000);
test("a button pressed after the lock shut says it wasn't taken, names nothing, and that goes in a minute", async () => {
  bar = true;
  const t = await open(list({ things: [thing("b")] } as Partial<Life>));
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await unlock(async () => true)));
  const button = screen.getByTestId("go-b"), says = () => screen.getByTestId("tap-bar-line").textContent;
  act(shut);
  await act(async () => (fireEvent.click(button), await new Promise((f) => setTimeout(f, 50))));
  expect([says(), acts.all, nonces, /fence/.test(document.body.textContent!)]).toEqual([NOT_TAKEN, [], [], false]);
  const from = Date.now();
  jest.spyOn(Date, "now").mockReturnValue(from + 61_000);
  await t.again(t.sender, new Date(from + 61_000));
  expect(says()).toBe("");
}, 20_000);
test("turned down on a thing that was held back and is whole since: nothing of the old words while the lock is shut", async () => {
  bar = true;
  const t = await open(list({ things: [thing("a", { t: "Zebrawood" })] } as Partial<Life>)), says = () => screen.getByTestId("tap-bar-line").textContent;
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await unlock(async () => true)));
  await tapped();
  await word("refused", "It changed since you saw it");
  await waitFor(() => expect(says()).toMatch(/Not done/));
  await t.again(t.sender, null, { life: list({ things: [thing("a", { shows: "all" })] } as Partial<Life>) });
  act(shut);
  expect([says(), /zebra/i.test(document.body.innerHTML)]).toEqual(["", false]);
}, 20_000);
test("the list changes only at home's word, and an undo puts it back, of one that left the list too", async () => {
  const life = list(), t = await open(life);
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void expect(await acts.tap({ act: "done" }, K)).toBe("kept"));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  expect([acts.all[0].state, acts.held(K), seen.things![0].end]).toEqual(["waiting", true, undefined]);
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBe("done"));
  bar = true;
  await t.again(t.sender, null, { life: { ...life, things: [] } });
  await act(async () => void fireEvent.click(screen.getByTestId("tap-bar-undo")));
  await waitFor(() => expect(nonces).toHaveLength(2), { timeout: 5000 });
  await t.again(t.sender, null, { life });
  expect(seen.things![0].end).toBe("done");
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBeUndefined());
}, 20_000);
test("the inbox or the word that taps are taken lost for a moment: what home did still shows, and nothing can be pressed", async () => {
  const life = list(), t = await open(life);
  await tapped();
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBe("done"));
  for (const over of [{ inbox: undefined }, { life: { ...life, acts: undefined } }]) {
    await t.again(t.sender, null, over);
    expect([acts.on, acts.all[0].state, seen.things![0].end]).toEqual([false, "applied", "done"]);
    await act(async () => void expect(await acts.tap({ act: "back" }, K)).toBe("waits"));
    await act(async () => void expect(await acts.undo(acts.all[0])).toBe(false));
    expect([acts.all.length, nonces.length]).toEqual([1, 1]);
    await t.again();
    expect([acts.on, seen.things![0].end]).toEqual([true, "done"]);
  }
}, 20_000);
test("a list home made after the one he tapped on and before it did that: what he did stays, and the list is asked for until it has it", async () => {
  const life = list(), t = await open(life);
  await tapped();
  await new Promise((f) => setTimeout(f, 20)); // newer than the tap itself
  const next = { ...life, made: new Date().toISOString() };
  await new Promise((f) => setTimeout(f, 20));
  const set = jest.spyOn(globalThis, "setInterval"), cleared = jest.spyOn(globalThis, "clearInterval");
  const asking = () => set.mock.calls.flatMap(([run, ms], i) => (ms === 15_000 && !cleared.mock.calls.some(([id]) => id === set.mock.results[i].value) ? [run as () => void] : []));
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBe("done"));
  await t.again(t.sender, null, { life: next });
  expect([seen.things![0].end, acts.held(K), asking().length]).toEqual(["done", true, 1]);
  const was = asked;
  asking()[0]();
  expect(asked).toBe(was + 1);
  // One that has it, though home made it just before the board with the word.
  await t.again(t.sender, null, { life: { ...next, things: [{ ...life.things[0], end: "done", ended: acts.today }] } as Life });
  expect([seen.things![0].end, acts.held(K), asking().length]).toEqual(["done", false, 0]);
}, 20_000);
test("a pick is of the option that was drawn, not of what a list that came in that moment has in its place", async () => {
  const two = [{ t: "Small" }, { t: "Big" }], of = (opts: object[]) => list({ things: [{ ...list().things[0], choice: { q: "Which plan?", opts } }] } as Partial<Life>);
  const t = await open(of(two));
  await waitFor(() => expect(acts.on).toBe(true));
  const { tap } = acts;
  await t.again(t.sender, null, { life: of([...two].reverse()) });
  await act(async () => void expect(await tap({ act: "pick", pick: "1" }, K)).toBe("kept"));
  expect(acts.all.map((r) => r.thing.choice?.opts[1].t)).toEqual(["Big"]);
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 }); // its post is over before the next test
}, 20_000);
test("a refusal changes nothing on the list and keeps home's reason", async () => {
  await open();
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await acts.tap({ act: "done" }, K)));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  await word("refused", "It changed since you saw it");
  await waitFor(() => expect(acts.all[0].state).toBe("refused"));
  expect([acts.all[0].why, seen.things![0].end, acts.held(K)]).toEqual(["It changed since you saw it", undefined, false]);
}, 20_000);
test("with a list that doesn't say taps are taken, they are off and the list is as it came", async () => {
  await open(list({ acts: undefined }));
  await waitFor(() => expect(seen.things).toHaveLength(1));
  await act(async () => {});
  expect([acts.on, acts.all, nonces]).toEqual([false, [], []]);
});
test("the day is the clock's, on a page left open overnight with nothing tapped", async () => {
  const t = await open();
  await t.again(t.sender, new Date("2026-10-01T23:59:00Z"));
  expect(acts.today).toBe("2026-10-01");
  await t.again(t.sender, new Date("2026-10-02T00:00:00Z"));
  expect(acts.today).toBe("2026-10-02");
});
test("another device's taps aren't drawn, not even once", async () => {
  const t = await open();
  await tapped();
  await word("applied");
  await waitFor(() => expect(seen.things![0].end).toBe("done"));
  drawn = [];
  await t.again(await device("e"));
  expect([Math.max(...drawn), seen.things![0].end]).toEqual([0, undefined]);
}, 20_000);
test("once the device is removed here nothing of it is saved or sent", async () => {
  await open();
  await tapped();
  await act(async () => forgetActs(localStorage, "d".repeat(16)));
  await word("applied");
  await act(async () => void expect(await acts.tap({ act: "gone" }, K)).toBe("waits"));
  await act(async () => void window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(acts.all).toEqual([]));
  expect([nonces.length, Object.keys(localStorage).filter((k) => k.startsWith(ACT_KEY))]).toEqual([1, []]);
}, 20_000);
test("a tap with no connection goes at once when the page is looked at again, where nothing said he was back online", async () => {
  away = true;
  await open();
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await acts.tap({ act: "done" }, K)));
  await waitFor(() => expect(acts.all[0]?.failed).toBe("offline"), { timeout: 5000 });
  away = false;
  const seen = jest.spyOn(document, "visibilityState", "get");
  const turn = async (to: DocumentVisibilityState) => {
    seen.mockReturnValue(to);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => new Promise((f) => setTimeout(f, 500)));
    return nonces.length;
  };
  expect([await turn("hidden"), await turn("visible"), await turn("visible")]).toEqual([0, 1, 1]);
}, 20_000);
test("a tap kept here isn't sent to an App that takes none, and goes once one does", async () => {
  const t = await open();
  await tapped();
  await act(async () => new Promise((f) => setTimeout(f, 200))); // the post is over and written
  cleanup();
  const at = Date.now() + 2 * 3_600_000, later = jest.spyOn(Date, "now").mockImplementation(() => at);
  await open(list({ acts: undefined }), t.sender);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await act(async () => new Promise((f) => setTimeout(f, 500)));
  expect(nonces).toHaveLength(1);
  cleanup();
  await open(list(), t.sender);
  await act(async () => new Promise((f) => setTimeout(f, 500)));
  later.mockRestore();
  expect(nonces).toHaveLength(2);
}, 20_000);
test("that a tap wasn't kept is said for ten minutes, as a refusal is", async () => {
  const t = await open();
  await waitFor(() => expect(acts.on).toBe(true));
  const broken = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  await act(async () => void expect(await acts.tap({ act: "done" }, K)).toBe("full"));
  broken.mockRestore();
  const from = Date.now(), said = [];
  for (const min of [0, 9, 11]) {
    jest.spyOn(Date, "now").mockReturnValue(from + min * 60_000);
    await t.again(t.sender, new Date(from + min * 60_000));
    said.push(acts.fail?.[0].kind);
  }
  expect(said).toEqual(["tap", "tap", undefined]);
}, 20_000);
test("a store that throws: the tap isn't kept, he is told so, and nothing is left unhandled", async () => {
  const lost: unknown[] = [], on = (e: unknown) => void lost.push(e);
  process.on("unhandledRejection", on);
  await open();
  await tapped();
  const broken = jest.spyOn(Storage.prototype, "key").mockImplementation(() => { throw new Error("no store"); });
  localStorage.setItem(`${ACT_KEY}x`, "1");
  await word("applied");
  await act(async () => void expect(await acts.tap({ act: "done" }, K)).toBe("full"));
  await act(async () => new Promise((f) => setTimeout(f, 50)));
  broken.mockRestore();
  process.off("unhandledRejection", on);
  expect([acts.fail?.[0].kind, acts.fail?.[0].thing.k, lost, nonces.length]).toEqual(["tap", K, [], 1]);
}, 20_000);
test("what can't be read is said, and closes; what can't be saved is said while a tap waits on it", async () => {
  await act(async () => void (await unlock(async () => true)));
  const say = (over: Partial<Acts>) => <ActsContext.Provider value={{ ...ACTS_OFF, ...over }}><TapTrouble /></ActsContext.Provider>;
  const { rerender } = render(say({}));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  const [a, b, c] = ["d:1", "d:2", "e:1"].map((n) => ACT_KEY + n);
  rerender(say({ trouble: { unread: [a], unsaved: [] } }));
  expect(screen.getByTestId("tap-trouble").textContent).toContain("One tap saved on this device can't be read, so what came of it isn't known.");
  await act(async () => void fireEvent.click(screen.getByTestId("tap-trouble-ok")));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  // As many as he closed, or fewer that are new: each new one is said, on this device or the next. The closed one isn't, after a reload too.
  for (const unread of [[b], [c], [a, b]]) {
    rerender(say({ trouble: { unread, unsaved: [] } }));
    expect(screen.getByTestId("tap-trouble").textContent).toContain("One tap");
  }
  rerender(say({ trouble: { unread: [a, b, c], unsaved: [] } }));
  expect(screen.getByTestId("tap-trouble").textContent).toContain("2 taps");
  cleanup();
  const { rerender: anew } = render(say({ trouble: { unread: [a], unsaved: [] } }));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  anew(say({ trouble: { unread: [a], unsaved: ["x"] } }));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  // Said of the tap it is of, and of none other.
  const all = [{ id: "x", state: "waiting", thing: thing("a") } as Acts["all"][number]];
  anew(say({ trouble: { unread: [], unsaved: ["y"] }, all }));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  // What failed on its own thing is said there. On another, it hides nothing.
  const failed = (c: string) => [{ kind: "undo" as const, thing: thing(c) }];
  anew(say({ trouble: { unread: [], unsaved: ["x"] }, all, fail: failed("a") }));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  for (const fail of [failed("b"), null]) {
    anew(say({ trouble: { unread: [], unsaved: ["x"] }, all, fail }));
    expect(screen.getByTestId("tap-trouble").textContent).toContain("can't save right now");
  }
  // While the lock is shut: nothing of one that is held back, and nothing where it isn't known whose it is.
  await act(shut);
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
  anew(say({ trouble: { unread: [], unsaved: ["x"] }, all, shut: () => false }));
  expect(screen.getByTestId("tap-trouble").textContent).toContain("can't save right now");
  anew(say({ trouble: { unread: [b, "new"], unsaved: [] }, all, shut: () => false }));
  expect(screen.queryByTestId("tap-trouble")).toBeNull();
});
test("a first read that fails is tried again on the minute, until one works", async () => {
  const t = await open();
  await tapped();
  await act(async () => new Promise((f) => setTimeout(f, 200))); // the post is over and written
  cleanup();
  const store = jest.spyOn(Storage.prototype, "key").mockImplementationOnce(() => { throw new Error("no store"); });
  const key = jest.spyOn(crypto.subtle, "deriveBits").mockImplementationOnce(async () => { throw new Error("no key"); });
  const again = await open(list(), t.sender);
  await act(async () => new Promise((f) => setTimeout(f, 200)));
  const got = [acts.all.length];
  for (const at of ["09:01", "09:02"]) {
    await again.again(t.sender, new Date(`2026-10-01T${at}:00Z`));
    await act(async () => new Promise((f) => setTimeout(f, 200)));
    got.push(acts.all.length);
  }
  // First the store, then the key it is sealed with.
  expect([got, acts.trouble.unread]).toEqual([[0, 0, 1], []]);
  const reads = store.mock.calls.length;
  await again.again(t.sender, new Date("2026-10-01T09:03:00Z"));
  expect(store.mock.calls.length).toBe(reads);
  store.mockRestore();
  key.mockRestore();
}, 20_000);
test("a first read that failed is tried again when he comes back to the page", async () => {
  const t = await open();
  await tapped();
  await act(async () => new Promise((f) => setTimeout(f, 200)));
  cleanup();
  const store = jest.spyOn(Storage.prototype, "key").mockImplementationOnce(() => { throw new Error("no store"); });
  await open(list(), t.sender);
  await act(async () => new Promise((f) => setTimeout(f, 200)));
  expect(acts.all).toEqual([]);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(acts.all.map((r) => r.state)).toEqual(["waiting"]));
  store.mockRestore();
}, 20_000);
test("what a press says that did nothing isn't cleared by an earlier press that took longer, a failed Undo included", async () => {
  const [a, b] = [K, "b".repeat(22)];
  await open(list({ things: [thing("a", { shows: "all" }), thing("b", { shows: "all" })] } as Partial<Life>));
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await acts.tap({ act: "done" }, b)));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  await word("applied");
  await waitFor(() => expect(acts.all[0].state).toBe("applied"));
  const was = acts.all[0];
  // The first press waits for the store; the next one is over before it.
  const slow = async (first: () => Promise<unknown>, next: () => Promise<unknown>) => {
    let free = () => undefined as void;
    const held = new Promise<void>((f) => (free = f));
    jest.spyOn(navigator.locks, "request").mockImplementationOnce((async (_name: string, run: () => Promise<unknown>) => (await held, run())) as never);
    let one: Promise<unknown>, two: unknown;
    await act(async () => ((one = first()), (two = await next())));
    const said = acts.fail?.[0].kind;
    await act(async () => (free(), void expect(await one).toBe("kept")));
    return [two, said, acts.fail?.[0].kind];
  };
  expect(await slow(() => acts.tap({ act: "done" }, a), () => acts.tap({ act: "done" }, "z".repeat(22)))).toEqual(["waits", "missed", "missed"]);
  await waitFor(() => expect(nonces).toHaveLength(2), { timeout: 5000 }); // that one has gone, so it can't be taken back
  expect(await slow(() => acts.undo(was), () => acts.undo(acts.all.find((r) => r.thing.k === a)!))).toEqual([false, "back", "back"]);
  await waitFor(() => expect(nonces).toHaveLength(3), { timeout: 5000 }); // its post is over before the next test
}, 20_000);
test("what a press says that did nothing stays when a press on another thing is kept, and goes when one on its own is", async () => {
  const [a, b] = [K, "b".repeat(22)];
  await open(list({ things: [thing("a", { shows: "all" }), thing("b", { shows: "all" })] } as Partial<Life>));
  await waitFor(() => expect(acts.on).toBe(true));
  const write = Storage.prototype.setItem;
  const full = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
    if (k.startsWith(ACT_KEY)) throw new Error("full");
    write.call(this, k, v);
  });
  await act(async () => void expect(await acts.tap({ act: "done" }, a)).toBe("full"));
  full.mockRestore();
  const said = async (k: string) => (await act(async () => void expect(await acts.tap({ act: "done" }, k)).toBe("kept")), acts.fail?.map((f) => [f.kind, f.thing.k]));
  expect([await said(b), await said(a)]).toEqual([[["tap", a]], undefined]);
  await waitFor(() => expect(nonces).toHaveLength(2), { timeout: 5000 }); // their posts are over before the next test
}, 20_000);
test("what wasn't saved is said though a later press on the same thing was only not taken, and not once a later one went well", async () => {
  await open();
  await waitFor(() => expect(acts.on).toBe(true));
  const free: ((how: Tapped) => void)[] = [];
  jest.spyOn(ActKeep.prototype, "tap").mockImplementation(() => new Promise((f) => void free.push(f)));
  // Each press ends as said, the newest first.
  const run = async (...got: Tapped[]) => {
    free.length = 0;
    for (const _ of got) await act(async () => void acts.tap({ act: "done" }, K));
    for (let i = got.length; i--; ) await act(async () => free[i](got[i]));
    return acts.fail?.map((f) => f.kind);
  };
  expect([await run("full", "waits"), await run("kept", "waits"), await run("full", "kept", "waits"), await run("full", "full", "waits"), await run("full", "waits", "kept")]).toEqual([["tap"], ["missed"], ["missed"], ["tap"], undefined]);
}, 20_000);
// The walk: two and three presses on up to three things, a tap or an Undo each, that end well, fail or are blocked, at once or late, in every order.
test("whatever failed is said, once and by its thing, or counted past the two newest, until he presses that thing again and that has ended", async () => {
  bar = true;
  const names = ["Gate", "Shed", "Pond"], things = names.map((t, i) => thing("abc"[i], { t, shows: "all" })), at = Date.now();
  const all = things.map((t, i) => ({ id: `r${i}`, n: 9 - i, at, heard: at, state: "applied", done: `d${i}`, on: { act: "done" }, thing: t, sends: [] }) as never as Kept);
  let end: Promise<Tapped>, walks = 0;
  jest.spyOn(ActKeep.prototype, "read" as never).mockImplementation((async () => [...all]) as never);
  for (const how of ["tap", "undo"] as const) jest.spyOn(ActKeep.prototype, how).mockImplementation(() => end);
  await open(list({ things } as Partial<Life>));
  await waitFor(() => expect([acts.on, acts.all.length]).toEqual([true, 3]));
  const orders = (of: number[]): number[][] => (of.length ? of.flatMap((x) => orders(of.filter((y) => y !== x)).map((o) => [x, ...o])) : [[]]);
  const ends = [["kept", false], ["kept", true], ["full", false], ["full", true], ["waits", false]] as const, wrong: unknown[] = [];
  for (const on of [[0, 0], [0, 1], [1, 0], [0, 0, 1], [0, 1, 0], [0, 1, 2]])
    for (let i = 0; i < 4 * 5 ** on.length; i++) {
      const of = Math.floor(i / 4), go = on.map((k, n) => ({ k, n, how: (i >> n % 2) % 2 ? "undo" : "tap", way: Math.floor(of / 5 ** n) % 5 })).map((p) => ({ ...p, got: ends[p.way][0], late: ends[p.way][1] }));
      // Of three, which are an Undo goes by turns, and one that is well at once is left to the pairs. A second Undo of one still being undone is the same press.
      if (on.length > 2 && (i % 4 !== of % 4 || go.some((p) => !p.way))) continue;
      if (go.some((a) => a.late && a.how === "undo" && go.some((b) => b.n > a.n && b.k === a.k && b.how === "undo"))) continue;
      for (const order of orders(go.filter((p) => p.late).map((p) => p.n))) {
        const over: typeof go = [], free: (() => void)[] = [];
        const step = async (run: () => unknown) => {
          await act(async () => void run());
          const hides = (q: (typeof go)[0], p: (typeof go)[0]) => q.k === p.k && (late(p, q) || (q.n > p.n && !late(q, p))); // what wasn't saved, heard of after a newer press that was only not taken, stands in its place
          const late = (a: (typeof go)[0], b: (typeof go)[0]) => a.n > b.n && a.got === "waits" && b.got === "full" && over.indexOf(b) > over.indexOf(a);
          const said = over.filter((p) => p.got !== "kept" && !over.some((q) => q !== p && hides(q, p))).sort((a, b) => b.n - a.n), rest = said.splice(2).length; // the two newest in words
          const own = said.sort((a, b) => +!a.k - +!b.k).find((p) => !p.k); // the last tap's thing is the last
          const want = said.map((p) => `${said.length === 1 && own ? "" : `${names[p.k]}: `}${p.got === "waits" ? NOT_TAKEN : FAILED[p.how as "tap"]}`);
          const got = [...document.querySelectorAll('[data-testid^="tap-bar-"][role="status"]')].map((e) => e.textContent!), last = own ? "Gate: " : got.pop();
          if (got.join() !== want.join() || !last?.startsWith("Gate: ") || !!screen.queryByTestId("tap-bar-undo") !== (!own || (own.how === "undo" && own.got === "full")) || (screen.queryByTestId("tap-bar-all")?.textContent === "1 more to see") !== !!rest) wrong.push({ go, order, over: over.length, want, got });
        };
        for (const p of go)
          await step(() => {
            end = p.late ? new Promise((f) => (free[p.n] = () => f(p.got))) : Promise.resolve(p.got);
            void (p.how === "tap" ? acts.tap({ act: "done" }, things[p.k].k) : acts.undo(all[p.k]));
            if (!p.late) over.push(p);
          });
        for (const n of order) await step(() => (free[n](), over.push(go[n])));
        end = Promise.resolve("kept");
        await act(async () => things.forEach((t) => void acts.tap({ act: "done" }, t.k)));
        walks++;
      }
    }
  expect([walks > 500, wrong.length, wrong[0]]).toEqual([true, 0, undefined]);
}, 120_000);
test("a take-back that failed isn't said as one that may have gone, and is over once its tap is", async () => {
  const t = await open();
  await waitFor(() => expect(acts.on).toBe(true));
  // Held here: written down, and the page closed before it left.
  const write = Storage.prototype.setItem;
  let n = 0;
  const held = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
    if (k.startsWith(ACT_KEY) && ++n > 1) throw new Error("full");
    write.call(this, k, v);
  });
  await act(async () => void expect(await acts.tap({ act: "done" }, K)).toBe("kept"));
  await waitFor(() => expect(acts.trouble.unsaved).toEqual([acts.all[0].id]));
  const broken = jest.spyOn(Storage.prototype, "key").mockImplementation(() => { throw new Error("no store"); });
  await act(async () => void expect(await acts.undo(acts.all[0])).toBe("stays"));
  expect([acts.fail?.[0].kind, acts.all[0].state]).toEqual(["back", "waiting"]);
  broken.mockRestore();
  // Taken back in another tab.
  localStorage.clear();
  await act(async () => void window.dispatchEvent(new Event("storage")));
  await waitFor(() => expect(acts.all).toEqual([]));
  expect([acts.fail, nonces]).toEqual([null, []]);
  held.mockRestore();
  // An undo of one home has: a tap of its own, so nothing was sent. Said for ten minutes, though it could still be undone.
  await tapped();
  await word("applied");
  await waitFor(() => expect(acts.all[0].state).toBe("applied"));
  const full = jest.spyOn(Storage.prototype, "key").mockImplementation(() => { throw new Error("no store"); });
  await act(async () => void expect(await acts.undo(acts.all[0])).toBe("unsaved"));
  full.mockRestore();
  expect([acts.fail?.[0].kind, FAILED[acts.fail![0].kind], acts.all[0].state, nonces.length]).toEqual(["undo", "This device couldn't save the undo, so nothing changed.", "applied", 1]);
  const from = Date.now(), said = [];
  for (const min of [9, 11]) {
    jest.spyOn(Date, "now").mockReturnValue(from + min * 60_000);
    await t.again(t.sender, new Date(from + min * 60_000));
    said.push(acts.fail?.[0].kind, canUndo(acts.all[0], acts.all, acts.now));
  }
  expect(said).toEqual(["undo", "undo", undefined, "undo"]);
}, 20_000);

test("an Undo of one that waits that did nothing says so, with the lock shut too, and what is true of it by then", async () => {
  bar = true;
  const t = await open(list({ things: [thing("b")] } as Partial<Life>)), says = () => screen.getByTestId("tap-bar-line").textContent;
  await waitFor(() => expect(acts.on).toBe(true));
  await act(async () => void (await unlock(async () => true)));
  const undo = (r = acts.all[0]) => act(async () => void (await acts.undo(r)));
  away = true;
  await act(async () => void (await acts.tap({ act: "done" }, "b".repeat(22))));
  await waitFor(() => expect(acts.all[0].failed).toBe("offline"));
  const was = acts.all[0];
  act(shut);
  await undo();
  expect([says(), acts.all[0].state]).toEqual([NOT_BACK, "waiting"]);
  // Pressed as it went.
  away = false;
  await act(async () => void (await unlock(async () => true)));
  await act(async () => void window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(nonces).toHaveLength(1));
  await undo(was);
  expect(says()).toBe(NOT_BACK);
  await act(async () => void (await acts.tap({ act: "gone" }, "b".repeat(22)))); // another press than the one on its way
  expect(says()).toBe(NOT_TAKEN);
  await word("refused", "It changed since you saw it");
  await waitFor(() => expect(acts.all[0].state).toBe("refused"));
  await undo(was);
  expect([says(), acts.fail?.[0].kind]).toEqual([NOT_TAKEN, "missed"]);
  await t.again();
  // Twice by one finger, on one written down and never sent: the first says how it went.
  const write = Storage.prototype.setItem;
  let wrote = 0;
  jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
    if (k.startsWith(ACT_KEY) && ++wrote > 1) throw new Error("full");
    write.call(this, k, v);
  });
  await act(async () => void (await acts.tap({ act: "done" }, "b".repeat(22))));
  await act(async () => void (await Promise.all([acts.undo(acts.all[0]), acts.undo(acts.all[0])])));
  expect([acts.fail, acts.all.map((r) => r.state)]).toEqual([null, ["refused"]]);
}, 20_000);

// The buttons here are of a page that never asks whether a thing is whole, as a new one might forget to.
const press = (k: string) => act(async () => (fireEvent.click(screen.getByTestId(`go-${k}`)), await new Promise((f) => setTimeout(f, 150))));
const thing = (k: string, over: object = {}) => ({ k: k.repeat(22), t: "Mend the fence", a: "home", who: "me", when: "week", ...over });
const choice = { q: "Which plan?", opts: [{ t: "Small" }, { t: "Big" }] };
test("a tap goes only on a thing that may be seen whole, whatever page pressed it, and on each once it is open", async () => {
  const things = [thing("b"), thing("c", { shows: "name" }), thing("d", { choice }), thing("e", { a: "health", shows: "all" }), thing("f", { shows: "all" }), thing("g", { choice, shows: "all" })];
  const { again } = await open(list({ things } as Partial<Life>));
  await waitFor(() => expect(acts.on).toBe(true));
  for (const k of ["b", "c", "d", "e"]) await press(k);
  for (const k of ["b", "c", "d", "e"]) expect([k, await acts.tap({ act: "done" }, k.repeat(22))]).toEqual([k, "locked"]);
  expect([acts.all, nonces]).toEqual([[], []]);
  for (const k of ["f", "g"]) await press(k);
  await waitFor(() => expect(nonces).toHaveLength(2), { timeout: 5000 });
  await act(async () => void (await unlock(async () => true)));
  for (const k of ["b", "e"]) await press(k);
  await waitFor(() => expect(nonces).toHaveLength(4), { timeout: 5000 });
  // One held from while it was open does nothing once it is shut: the lock is asked as he taps, not as it is drawn.
  const { tap, undo } = acts;
  act(shut);
  await act(async () => void expect([await tap({ act: "done" }, "c".repeat(22)), await tap({ act: "done" }, "f".repeat(22))]).toEqual(["locked", "waits"]));
  // Taking one back is a tap too.
  for (const r of acts.all.filter((r) => "be".includes(r.thing.k[0]))) await act(async () => void expect([false, "locked"]).toContain(await undo(r)));
  expect([acts.all.length, nonces.length]).toEqual([4, 4]);
  // Held back since the tap, by its mark alone: only what was whole while shut is said to be. Never one on health.
  expect(acts.all.map(acts.went)).toEqual([false, false, false, false]);
  await again(undefined, null, { life: list({ things: things.map((t) => ({ ...t, shows: undefined })) } as Partial<Life>) });
  expect(acts.all.filter(acts.went).map((r) => r.thing.k[0]).sort()).toEqual(["f", "g"]);
}, 30_000);
test("locked, a tap on one with a place is signed over the thing as it came, not as it is drawn", async () => {
  const raw = list({ v: 1, more: 0, things: [thing("f", { shows: "all", next: "Call them", where: ["in the shed"], steps: [{ t: "Call them", s: "done" }, { t: "Pay them", s: "now", who: "me" }, { t: "Use it", s: "later" }] })] } as Partial<Life>);
  const home = await makeBoxPair(), own = await device(), inbox = await rawOf(home.publicKey);
  const got = (await openLife(own.box.privateKey, inbox, own.id, await sealLife(home.privateKey, raw, { [own.id]: await rawOf(own.box.publicKey) }))) as Life;
  await open(got, own);
  await waitFor(() => expect(acts.on).toBe(true));
  const drawn = seen.things![0];
  expect([drawn.where, drawn.placed, drawn.next]).toEqual([undefined, true, "Pay them"]);
  await press("f");
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  const shown = acts.all[0].act.t.shown;
  expect(shown).toBe(await actShown(asItCame(got.things[0])));
  expect(shown).not.toBe(await actShown(drawn as never));
}, 30_000);

test("one that waits here is taken back only where its thing may be seen whole", async () => {
  await open(list({ things: [thing("b"), thing("f", { shows: "all" })] } as Partial<Life>));
  await waitFor(() => expect(acts.on).toBe(true));
  // Written down, and never sent.
  const write = Storage.prototype.setItem;
  const seen: Record<string, number> = {};
  const held = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
    if (k.startsWith(ACT_KEY) && (seen[k] = (seen[k] ?? 0) + 1) > 1) throw new Error("full");
    write.call(this, k, v);
  });
  await act(async () => void (await unlock(async () => true)));
  for (const k of ["b", "f"]) await act(async () => void expect(await acts.tap({ act: "done" }, k.repeat(22))).toBe("kept"));
  const of = (k: string) => acts.all.find((r) => r.thing.k[0] === k)!;
  act(shut);
  await act(async () => void expect([await acts.undo(of("b")), await acts.undo(of("f"))]).toEqual(["locked", true]));
  expect(acts.all.map((r) => r.thing.k[0])).toEqual(["b"]);
  await act(async () => void (await unlock(async () => true)));
  await act(async () => void expect(await acts.undo(of("b"))).toBe(true));
  expect([acts.all, nonces]).toEqual([[], []]);
  held.mockRestore();
}, 20_000);
test("a pick home has taken is other words, so its mark is off here as it is there, and only once open is it taken back", async () => {
  const t = await open(list({ things: [thing("a", { choice, shows: "all" })] } as Partial<Life>));
  await waitFor(() => expect(acts.on).toBe(true));
  expect(seen.things![0].choice).toEqual(choice);
  await act(async () => void (await acts.tap({ act: "pick", pick: "0" }, K)));
  await waitFor(() => expect(nonces).toHaveLength(1), { timeout: 5000 });
  await word("applied");
  await waitFor(() => expect(acts.all[0].state).toBe("applied"));
  expect(seen.things![0]).toMatchObject({ cut: "shut", t: expect.not.stringContaining("fence") });
  // Out of the list as well: the undo would be refused here, so there is none, and the bar says so.
  bar = true;
  await t.again(t.sender, null, { life: list({ things: [] }) });
  expect([screen.queryByTestId("tap-bar-undo"), screen.getByTestId("tap-bar-no-undo").textContent]).toEqual([null, NO_UNDO]);
  await act(async () => void expect(await acts.undo(acts.all[0])).toBe("locked"));
  // Open, home takes it though the list hasn't it, so it is offered, and the press goes. By then that the last wasn't taken is over.
  const later = Date.now() + 61_000;
  jest.spyOn(Date, "now").mockReturnValue(later);
  await t.again(t.sender, new Date(later), { life: list({ things: [] }) });
  await act(async () => void (await unlock(async () => true)));
  expect(screen.queryByTestId("tap-bar-no-undo")).toBeNull();
  await act(async () => void fireEvent.click(screen.getByTestId("tap-bar-undo")));
  await waitFor(() => expect(nonces).toHaveLength(2), { timeout: 5000 });
}, 20_000);
test("nothing but acts.tsx makes or sends a tap, so there is no way round it", () => {
  const src = join(__dirname, "../src");
  const by = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && /new ActKeep\b|\bActKeep\(/.test(readFileSync(join(src, f), "utf8")));
  expect(by).toEqual(["acts.tsx"]);
});
test("what may not be named from Health is its things and its regular jobs, and with no list nothing says which", () => {
  let names: ReturnType<typeof useHealthNames> = [];
  const Names = () => ((names = useHealthNames()), null);
  const body = { ...list(), duties: [{ a: "health", t: "Made-up exercises", how: "daily" }, { a: "farm", t: "Chores", how: "daily" }] } as Life;
  body.things = [...body.things, { ...body.things[0], k: "b".repeat(22), a: "health", t: "Made-up check" }];
  const shown = (life: Life | null) => (render(<LifeContext.Provider value={{ ...LIFE_OFF, state: "open", body: life }}><Names /></LifeContext.Provider>), names?.map((t) => t.t) ?? null);
  expect([shown(body), shown(null)]).toEqual([["Made-up check", "Made-up exercises"], null]);
});
