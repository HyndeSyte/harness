import type { Posted } from "../src/answers";
import { clearDevice, deviceStore, setUp, type StoredDevice } from "../src/device";
import { carry, found, planOf, readSlots, type Slots } from "../src/slots";
import { fakeIdb } from "./fixtures/idb";

// A thousand random orders of all that can happen to the two kept keys, in two tabs over one browser's real store, with
// home, its card and his list acted out: reads, saves and deletes that fail, and another tab that sends the new one first,
// or has said it will and does so later. The same orders each run.
const MIN = 60_000;
type Board = NonNullable<Parameters<typeof planOf>[1]>;
type Tab = { s: Slots; board?: Board; truth: string[] };

async function walk(seed: number, steps: number) {
  let r = seed;
  const rnd = () => ((r = (Math.imul(r, 1664525) + 12345) >>> 0), (r >>> 8) / 2 ** 24);
  const pick = <T,>(list: T[]) => list[Math.floor(rnd() * list.length)];
  const data = new Map<string, unknown>();
  const at = (k: "this" | "next") => data.get(k) as StoredDevice | undefined;
  const idb = fakeIdb(data);
  const real = deviceStore(idb);
  let fails = 0;
  const may = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...a: A) => (rnd() < fails ? Promise.reject(new Error("disk")) : f(...a));
  const store = { load: may(real.load), save: may(real.save), next: { load: may(real.next.load), add: may(real.next.add), drop: may(real.next.drop), take: may(real.next.take) } };

  let now = 0;
  let made = 0;
  const iso = (t = now) => new Date(Date.UTC(2026, 0, 1) + t * MIN).toISOString();
  const [born, list, told] = [{} as Record<string, number>, new Set<string>(), new Set<string>()];
  const answers: { nonce: string; state: "refused" | "expired" | "applied"; why: null }[] = [];
  const boards: Board[] = [];
  const marks = { seen: null as string | null, sent: null as string | null };
  let [line, card] = [null, null] as ({ id: string; until: number } | null)[];
  const say = (id: string, state: "refused" | "expired" | "applied") => void answers.push({ nonce: nonces[id], state, why: null });
  const nonces: Record<string, string> = {};
  // Home takes what the site holds, if it gets to it, closes a card past its time, and makes a board.
  const home = () => {
    if (card && now >= card.until) card = (say(card.id, "expired"), null);
    if (line && rnd() < 0.7) {
      const { id } = line;
      if (answers.some((a) => a.nonce === nonces[id]) || card?.id === id) line = null;
      else if (now - born[id] > 10) line = (say(id, "expired"), null);
      else if (card) line = (say(id, "refused"), null);
      else [card, line] = [{ id, until: now + 30 }, null];
    }
    boards.push({ madeAt: iso(), devices: rnd() < 0.1 ? [] : [...list].filter(() => rnd() < 0.8).map((id) => ({ id, label: "x" })), enrolling: card && rnd() < 0.7 ? { id: card.id, code: "" } : null, answers: rnd() < 0.3 ? [] : [...answers] });
  };
  // No word back: it may have got there. Refused, in the site's own words: it surely didn't.
  const sent = new Set<string>();
  const post = (id: string): Posted => {
    if (rnd() < 0.3) return { ok: false, failure: "busy" };
    if (rnd() < 0.4) return sent.add(id), { ok: false, failure: "unconfirmed" };
    if (line) return { ok: false, failure: "waiting" };
    line = { id, until: 0 };
    sent.add(id);
    return rnd() < 0.8 ? { ok: true } : { ok: false, failure: "unconfirmed" };
  };
  const given = new Set<string>();
  const ids: Record<string, string> = {};
  Object.defineProperty(globalThis, "PublicKeyCredential", { configurable: true, value: { signalUnknownCredential: async (o: { credentialId: string }) => void given.add(ids[o.credentialId]) } });
  const late: (() => Promise<unknown>)[] = []; // posts a tab has said it makes, still to go
  let [saved, twice] = [0, false];
  const went = (id: string) => (marks.sent = id);

  const planFor = (t: Tab) => planOf(t.s, t.board, marks.seen);
  const read = async (t: Tab) => {
    const was = t.s;
    const truth = [at("this")?.id, at("next")?.id].filter((x) => x !== undefined);
    const s = found(was, await readSlots(store), t.board);
    if (t.s === was) Object.assign(t, { s, truth });
  };
  const opened = async (t: Tab) => (Object.assign(t, { s: { device: undefined, next: undefined }, board: undefined }), read(t));
  const acts: ((t: Tab) => unknown)[] = [
    async (t) => {
      t.board = rnd() < 0.15 ? pick(boards) : boards.at(-1)!;
      const { todo, use, phase } = planFor(t);
      if (phase === "ready") marks.seen = use!.id;
      if (todo === "read") return read(t);
      const was = t.s;
      const s = todo && (await carry(store as never, was, todo).catch(() => null));
      if (s && t.s === was) Object.assign(t, { s, truth: [s.device?.id, s.next?.id] });
    },
    async (t) => {
      const { phase } = planFor(t);
      if (!(phase === "none" || (phase === "ready" && t.s.next === null))) return;
      const clock = now - pick([0, 0, 0, 60]); // some are slow
      const rawId = new Uint8Array([++made >> 8, made & 255]).buffer;
      let id = "";
      const before = t.s.device ?? null;
      const other = tabs.find((o) => o !== t)!;
      const meanwhile = async () => void (rnd() < 0.4 && (await read(other), await again(other)));
      const keep = (d: StoredDevice) => {
        twice ||= born[d.id] !== undefined;
        id = d.id;
        [born[id], nonces[id], ids[d.credential]] = [clock, d.nonce!, id];
        return (before ? store.next.add : store.save)({ ...d, home: t.board?.madeAt }, before?.id ?? null);
      };
      const kept = await setUp({ credentials: { create: async () => ({ rawId, response: { getPublicKey: () => SPKI } }) as never }, ua: "", touchPoints: 0, standalone: false, now: () => new Date(iso(clock)), keep, post: async () => (await meanwhile(), post(id)) }).catch(() => null);
      if (!kept) return;
      if (kept.id === id && !sent.has(id)) saved++;
      if (kept.id === id && !kept.enroll) went(id);
      const d2 = (await real.next.load()) ?? kept;
      Object.assign(t, { s: before ? { ...t.s, next: d2 } : { device: d2, next: null }, truth: [d2.id] });
    },
    async (t) => {
      const d = planFor(t).phase === "waiting" && !t.s.next ? t.s.device : t.s.next;
      if (!d?.enroll || marks.sent === d.id) return;
      const s = await readSlots(store);
      if (![s.device?.id, s.next?.id].includes(d.id)) return read(t);
      const go = async () => post(d.id).ok && went(d.id);
      if (rnd() < 0.3) late.push(go);
      else await go();
    },
    async (t) => {
      if (rnd() < 0.9) return;
      const { alone } = planFor(t);
      const part = alone && t.s.device ? alone.id : null;
      const ids = part ? [part] : at("this")?.id === t.s.device?.id ? [at("this")?.id, at("next")?.id] : [];
      await (part ? store.next.drop(part) : clearDevice(idb, t.s.device?.id ?? null)).then(() => (ids.forEach((id) => id && told.add(id)), (t.s = { device: part ? t.s.device : null, next: null }), read(t)), () => {});
    },
    read,
    opened,
    () => late.shift()?.(),
    () => void (now += pick([1, 5, 12, 12, 45])),
    () => void (fails = pick([0, 0, 0, 0.3, 1])),
    () => void (rnd() < 0.05 && list.delete(pick([...list].filter((id) => id !== at("next")?.id)))),
    () => {
      if (!card || now >= card.until) return;
      const yes = rnd() < 0.7;
      say(card.id, yes ? "applied" : "refused");
      if (yes) {
        list.add(card.id);
        if (!told.has(card.id)) expect([at("this")?.id, at("next")?.id]).toContain(card.id); // home opens none that is gone here
      }
      card = null;
    },
  ];
  const [board, add, again, , , , , time] = acts;
  const tap = acts.at(-1)!;
  acts.push(tap, tap, tap, home, home, home, home, board, board, board, board, add, add, add, add, again, again, time);
  const tabs = [{}, {}] as Tab[];
  home();
  for (const t of tabs) await opened(t);
  for (let i = 0; i < steps; i++) {
    const before = at("this");
    const works = !!before && list.has(before.id);
    await (rnd() < 0.2 ? Promise.all(tabs.map((t) => pick(acts)(t))) : pick(acts)(pick(tabs)));
    const after = at("this");
    // A passkey given up is no one's: not in use, waiting, sent, on a card or on his list.
    expect([after?.id, at("next")?.id, line?.id, card?.id, ...list, ...sent].filter((id) => id && given.has(id))).toEqual([]);
    // The key that works stays, or gives way to one that is on his list, or goes by Start over.
    if (works && before.id !== after?.id && !told.has(before.id)) expect(list).toContain(after?.id);
    for (const t of tabs) {
      const { phase, use } = planFor(t);
      const on = (id?: string) => !!id && !!t.board?.devices?.some((d) => d.id === id);
      if (phase === "ready") expect(on(use?.id)).toBe(true);
      if (phase === "none") expect(t.truth.filter((id) => on(id) && [at("this")?.id, at("next")?.id].includes(id))).toEqual([]); // set-up is offered with no listed key kept
    }
  }
  expect(twice).toBe(false); // each set-up is its own
  return [answers.filter((a) => a.state === "applied").length, given.size, saved];
}

test("a place that couldn't be read is never taken as empty; the one in use stays in use", () => {
  const [d, no, not] = [{ id: "a" } as StoredDevice, null, undefined];
  expect(found({ device: no, next: no }, { device: not, next: no })).toEqual({ device: not, next: no });
  expect(found({ device: d, next: no }, { device: not, next: not })).toEqual({ device: d, next: not });
});

let SPKI: ArrayBuffer;
test("random orders: the key that works is never lost, no passkey is given up that can still be used, home opens none that is gone here, no set-up while a listed one is kept", async () => {
  SPKI = await crypto.subtle.exportKey("spki", ((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair).publicKey);
  // A hundred pairs in turn, more than one order makes: making thousands is most of the time.
  const [make, made] = [crypto.subtle.generateKey.bind(crypto.subtle), {} as Record<string, unknown>];
  let n = 0;
  const spy = jest.spyOn(crypto.subtle, "generateKey").mockImplementation((async (a: { name: string }, ...rest: [boolean, KeyUsage[]]) => (made[`${a.name}${++n % 200}`] ??= await make(a as EcKeyGenParams, ...rest))) as never);
  const all = [0, 0, 0];
  for (let seed = 1; seed <= 1000; seed++) (await walk(seed, 80).catch((e) => Promise.reject(Object.assign(e, { message: `order ${seed}: ${e.message}` })))).forEach((n, i) => (all[i] += n));
  Reflect.deleteProperty(globalThis, "PublicKeyCredential");
  spy.mockRestore();
  for (const n of all) expect(n).toBeGreaterThan(200); // they get somewhere: added, given up, and refused but kept
}, 300_000);

test("his no to another key is kept on the key he has, and goes with it when a new one takes its place", async () => {
  const store = deviceStore(fakeIdb(new Map()));
  const key = (id: string) => ({ id, pair: { privateKey: {} }, credential: id, code: "123456", made: "2026-01-01T00:00:00.000Z" }) as StoredDevice;
  await store.save(key("a"), null);
  await store.stay("b"); // not the one here
  expect((await store.load())?.stay).toBeUndefined();
  await store.stay("a");
  expect(await store.load()).toMatchObject({ id: "a", code: "123456", stay: true });
  await store.next.add(key("b"), "a");
  await store.next.take("b");
  expect(await store.load()).toEqual(key("b"));
});
