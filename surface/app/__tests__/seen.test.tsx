import { act, cleanup, render, screen } from "@testing-library/react";
import { useMemo } from "react";
import type { ActOn } from "../../shared/act";
import { type Life, LIFE_V, type Thing } from "../../shared/life";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { ACT_KEY, type ActDeps, ActKeep, type Kept, SHOWN_KEY, UNSEEN_MAX } from "../src/act-keep";
import { FAILED, named as nameOf, NOT_BACK } from "../src/act-say";
import { type Acts, ActsContext, useActsLive } from "../src/acts";
import Taps from "../src/app/taps";
import { TapBar } from "../src/components/Acts";
import { LIFE_OFF, LifeContext } from "../src/life-live";
import { lockNow, shut, unlock } from "../src/lock";
import type { AnswerResult } from "../src/snapshot";

let mockPath = "/load";
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), usePathname: () => mockPath }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

// What must hold in any order of things, over the real keep, page and bar, with a second tab on the same store:
// - a no goes only once he saw it or as beyond the newest UNSEEN_MAX nobody saw, and it counts as seen only while its own line, by
//   its own name, stands in view. Until then the page or the bar says it or counts it, and nothing of a held-back one while shut;
// - a press that did nothing says so, but for a second one of what is on its way, and "not taken back" is said only of one that waits.
const turn = jest.requireActual<typeof import("timers")>("timers").setImmediate, MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, T0 = Date.UTC(2026, 9, 1, 12);
const g = globalThis as { mockAway?: (e: Element) => boolean; mockOver?: (e: Element) => boolean };
let busy = 0; // what the browser is at: its lock and its sealing
const counted = <T,>(p: Promise<T>): Promise<T> => (busy++, p.finally(() => busy--));
const idle = async () => { for (let n = 0; n < 6; n = busy ? 0 : n + 1) await new Promise<void>((f) => void turn(f)); };
let queue: Promise<unknown> = Promise.resolve();
const request = <T,>(_: string, run: () => Promise<T>): Promise<T> => {
  const mine = counted(queue.then(run));
  queue = mine.catch(() => undefined);
  return mine;
};
Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });

const ROWS = 2; // so many of the list fit in the window
const row = (e: Element) => e.closest('[role="group"]');
const at = (e: Element) => Number(row(e)?.getAttribute("data-testid")?.slice(4) ?? NaN);

async function run(seed: number, steps: number, many = 0) {
  let x = seed * 7919 * 104729;
  const rnd = (n: number) => ((x = (x * 48271) % 2147483647), Math.floor((x / 2147483647) * n)), of = <T,>(all: readonly T[]) => all[rnd(all.length)];
  let named = 0, net = true, full = false, from = 0, over = false, away = false;
  const fresh = (t: Omit<Thing, "t">): Thing => ({ ...t, t: `Job ${++named}.` }) as Thing;
  const shows = ["all", "all", undefined, "all"], lists = (): Life => ({ v: LIFE_V, more: 0, made: new Date(Date.now() - 1000).toISOString().replace(/\.\d+Z$/, "Z"), tz: "UTC", acts: true, duties: [], things: ["a", "b", "c", "d"].map((k, i) => fresh({ k: k.repeat(22), a: k === "d" ? "health" : "farm", who: "me", when: "week", shows: shows[i] } as Thing)) });
  let life = lists(), answers: AnswerResult[] = [], live: Acts, nonces: string[] = [];
  const device = { id: "d".repeat(16), key: (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey, box: await makeBoxPair() };
  const inbox = await rawOf((await makeBoxPair()).publicKey);
  const post: ActDeps["post"] = async (e) => (net ? (e.kind === "message" && nonces.push(e.message.nonce), { ok: true }) : { ok: false, failure: "offline" });
  const two = new ActKeep({ ls: localStorage, sender: device, inbox: () => inbox, post, list: () => life, now: () => Date.now(), locks: { request } });
  const write = Storage.prototype.setItem;
  const spies = [
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (full && (k.startsWith(ACT_KEY) || k.startsWith(SHOWN_KEY))) throw new Error("full");
      write.call(this, k, v);
    }),
    jest.spyOn(document, "visibilityState", "get").mockImplementation(() => (away ? "hidden" : "visible")),
  ];
  g.mockAway = (e) => at(e) < from || at(e) >= from + ROWS;
  g.mockOver = (e) => over && !row(e);

  // What he knows, by this test's own count.
  const seen = new Set<string>(), back = new Set<string>(), was = new Map<string, Kept>(), log: string[] = [];
  const text = (id: string) => screen.queryByTestId(id)?.textContent ?? "", rows = () => screen.queryAllByRole("group");
  // What failed, said alone or over the last tap's own line.
  const failed = () => Object.values(FAILED).some((w) => text("tap-bar-line").endsWith(w)), ofLast = () => text(failed() ? "tap-bar-kept" : "tap-bar-line");
  const open = () => lockNow() === "open", hid = (r: Kept) => !open() && (r.thing.a === "health" || r.thing.shows !== "all");
  let drawnOpen = false; // as the page was last drawn: a lock that shuts as time goes on here is drawn after it
  const isOf = (r: Kept) => (s: string) => s.startsWith(r.thing.t) || ((open() || drawnOpen) && s.startsWith(nameOf(r)));
  const says = (r: Kept) => [...rows().filter((e, i) => i >= from && i < from + ROWS).map((e) => e.textContent!), over ? "" : ofLast()].some((s) => isOf(r)(s) && /Not (un)?done/.test(s));
  const fail = (why: string): never => { throw new Error(`seed ${seed}, step ${log.length}: ${why}\n${log.slice(-12).join("\n")}\nbar: ${text("tap-bar")}`); };
  const drew = (id: string) => {
    const r = live.all.find((x) => x.id === id);
    if (!r || away || document.getElementById("cover") || !says(r)) fail(`${r?.thing.t} was not in view`);
    seen.add(id);
    live.drew(id);
  };
  function Site({ body, got }: { body: Life; got: AnswerResult[] }) {
    const list = useMemo(() => ({ ...LIFE_OFF, state: "open" as const, body, refresh: async () => undefined }), [body]);
    const board = useMemo(() => new Date().toISOString(), [got]);
    live = useActsLive({ sender: device, ls: localStorage, inbox, answers: got, board, post, refetch: quiet, life: list });
    const told = useMemo(() => ({ ...live, drew }), [live]);
    return <LifeContext.Provider value={list}><ActsContext.Provider value={told}>{mockPath === "/taps" ? <Taps /> : null}<TapBar /></ActsContext.Provider></LifeContext.Provider>;
  }
  const site = () => <Site body={life} got={answers} />;
  const page = render(site());
  const go = (f: () => unknown) => act(async () => { drawnOpen = open(); await f(); drawnOpen = false; page.rerender(site()); await idle(); }); // the browser tells of a line that another one moved, too
  const check = () => {
    const now = new Map(live.all.map((r) => [r.id, r])), unseen = live.all.filter((r) => r.state === "refused" && !seen.has(r.id));
    for (const r of now.values()) if (r.shown !== undefined && !seen.has(r.id)) fail(`${r.thing.t} counts as seen`);
    const left = [...new Map([...was, ...now]).values()].filter((r) => !seen.has(r.id) && r.state !== "applied" && !back.has(r.id));
    for (const r of left) if (!now.has(r.id) && left.filter((o) => o.n > r.n).length < UNSEEN_MAX) fail(`${r.thing.t} went unseen, as ${r.state}`);
    pushed += left.filter((r) => !now.has(r.id)).length;
    now.forEach((r, id) => was.set(id, r));
    for (const id of was.keys()) if (!now.has(id)) was.delete(id);
    const owed = unseen.filter((r) => !hid(r)), line = text("tap-bar-line"), more = Number(/(\d+)\+? more to see/.exec(text("tap-bar"))?.[1] ?? 0);
    const told = mockPath === "/taps" ? rows().map((e) => e.textContent!) : [];
    const rest = owed.filter((r) => !told.some(isOf(r))), one = rest.length && ofLast() ? 1 : 0;
    if (rest.length > more + one) fail(`${rest.map((r) => r.thing.t)} neither said nor counted`);
    const all = document.body.textContent!;
    for (const r of now.values()) if (hid(r) && r.thing.shows !== "all" && all.includes(r.thing.t)) fail(`${r.thing.t} is named while shut`);
    if (ofLast() && Object.values(FAILED).includes(line)) fail("what failed reads as the last tap's");
    if (line.endsWith(NOT_BACK) && !live.all.some((r) => r.state === "waiting")) fail("said to go still, and nothing waits");
  };
  let held: readonly Kept[] = []; // as it stood before he pressed
  const pressed = (got: unknown[], same: (r: Kept) => boolean) => {
    log.push(`  -> ${got}`);
    if (got.some((x) => x === "kept" || x === true) || live.all.some((r) => same(r) && (r.state === "waiting" || !held.some((h) => h.id === r.id && h.state !== "waiting")))) return;
    if (!failed()) fail("a press did nothing and nobody said so");
    said++;
  };
  const tap = async (twice: boolean) => {
    const on: ActOn = { act: of(["done", "gone"] as const) }, { k } = of(life.things);
    held = live.all;
    log.push(`  ${on.act} ${k[0]}`);
    let got: unknown[] = [];
    await go(async () => void (got = await Promise.all((twice ? [1, 2] : [1]).map(() => live.tap(on, k)))));
    pressed(got, (r) => r.thing.k === k && r.on.act === on.act);
  };
  let pushed = 0, said = 0;
  const kept: Kept[] = []; // as a button drawn earlier still has them
  const words = async (state: "applied" | "refused") => {
    const open = nonces.filter((n) => !answers.some((a) => a.nonce === n));
    if (open.length) await go(() => void (answers = [...answers, { nonce: of(open), state, why: state === "refused" ? "It changed since you saw it" : null } as AnswerResult]));
  };
  const turned = (bad: boolean) => !bad && !rnd(3); // what is wrong is so for less time than it isn't
  const moves: Record<string, () => Promise<unknown>> = {
    tap: () => tap(false),
    "tap twice": () => tap(true),
    no: () => words("refused"),
    "no again": () => words("refused"),
    yes: () => words("applied"),
    list: () => go(() => void (life = lists())),
    darker: () => (shows[1] = shows[1] ? undefined : "all", go(() => void (life = lists()))),
    undo: async () => {
      const r = of([...kept, ...live.all]);
      if (!r) return;
      kept.push(r);
      held = live.all;
      let got: unknown[] = [];
      await go(async () => void (got = await Promise.all((rnd(3) ? [1] : [1, 2]).map(() => live.undo(r)))));
      if (got.includes(true)) back.add(r.id);
      pressed(got, (o) => o.on.act === "undo" && o.on.undoes === r.done);
    },
    "other tab taps": () => go(() => two.tap({ act: "done" }, of(life.things))),
    "other tab sees": () => go(async () => {
      await two.look();
      const r = of(two.list().filter((o) => o.state === "refused"));
      if (r) seen.add(r.id), await two.drew(r.id);
    }),
    "told by the store": () => go(() => void window.dispatchEvent(new Event("storage"))),
    open: () => go(() => unlock(async () => true)),
    shut: () => go(shut),
    page: () => go(() => void ((mockPath = mockPath === "/taps" ? "/load" : "/taps"), (from = 0))),
    scroll: () => go(() => void (from = rnd(6))),
    over: () => go(() => void (over = turned(over))),
    away: () => go(() => void ((away = turned(away)), document.dispatchEvent(new Event("visibilitychange")))),
    net: () => go(() => void (net = !turned(!net))),
    store: () => go(() => void (full = turned(full))),
    later: () => go(() => void jest.setSystemTime(Date.now() + of([5 * MIN, HOUR, DAY + MIN]))),
    earlier: () => go(() => void jest.setSystemTime(Date.now() - of([MIN, HOUR, 2 * DAY]))),
  };
  const names = Object.keys(moves);
  await go(() => unlock(async () => true));
  away = true;
  for (let i = 0; i < many; i++) {
    await go(() => two.tap({ act: "done" }, life.things[i % 2]));
    await go(() => void window.dispatchEvent(new Event("storage")));
    life = lists();
    await words("refused");
    check();
  }
  away = false;
  for (let i = 0; i < steps; i++) {
    const name = of(names);
    log.push(name);
    await moves[name]();
    if (/tap|undo/.test(name)) await go(() => void (life = lists())); // so that no two have one name
    check();
    for (const ms of [[], [300], [600], [3000, 3000]][rnd(4)]) await go(() => void jest.advanceTimersByTime(ms));
    check();
    const owed = live!.all.find((r) => r.state === "refused" && !seen.has(r.id) && ofLast().startsWith(r.thing.t));
    if (owed && !over && !away) {
      await go(() => void jest.advanceTimersByTime(600));
      if (!seen.has(owed.id)) fail(`${owed.thing.t} stood in view and doesn't count`);
      check();
    }
  }
  page.unmount();
  spies.forEach((s) => s.mockRestore());
  return [seen.size, said, pushed];
}
const quiet = () => undefined;

const subtle = ["generateKey", "importKey", "deriveKey", "deriveBits", "exportKey", "encrypt", "decrypt", "sign", "digest"] as const;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"], now: T0 });
  for (const f of subtle) {
    const was = (crypto.subtle[f] as (...a: unknown[]) => Promise<unknown>).bind(crypto.subtle);
    jest.spyOn(crypto.subtle, f).mockImplementation(((...a: unknown[]) => counted(was(...a))) as never);
  }
  localStorage.clear();
  mockPath = "/load";
});
afterEach(() => (cleanup(), act(shut), jest.useRealTimers(), jest.restoreAllMocks(), (g.mockAway = g.mockOver = undefined)));

for (const seed of [1, 2, 3, 4, 5, 6]) test(`any order, ${seed}`, async () => void expect(Math.min(...(await run(seed, 120)).slice(0, 2))).toBeGreaterThan(0), 240_000);
test("any order, with more that nobody saw than are kept", async () => void expect((await run(7, 80, UNSEEN_MAX + 3))[2]).toBeGreaterThan(0), 240_000);
