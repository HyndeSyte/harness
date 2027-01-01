import { clearDevice, loadDevice, nextStore, saveDevice, type StoredDevice } from "../src/device";
import { carry, found, planOf, readSlots, type Slots } from "../src/slots";
import { fakeIdb } from "./fixtures/idb";

// Thousands of random orders of all that can happen to the two kept keys, in two tabs over one browser's real store, with
// home, its card and his list acted out. The same orders each run.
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
  const real = nextStore(idb);
  let fails = 0;
  const may = <A extends unknown[], T>(f: (...a: A) => Promise<T>) => async (...a: A) => (rnd() < fails ? Promise.reject(new Error("disk")) : f(...a));
  const store = { load: may(() => loadDevice(idb)), next: { load: may(real.load), add: may(real.add), drop: may(real.drop), take: may(real.take) } };

  let now = 0;
  let made = 0;
  const iso = (t = now) => new Date(Date.UTC(2026, 0, 1) + t * MIN).toISOString();
  const [born, list, told] = [{} as Record<string, number>, new Set<string>(), new Set<string>()];
  const answers: { nonce: string; state: "refused" | "expired" | "applied"; why: null }[] = [];
  const boards: Board[] = [];
  const marks = { seen: null as string | null, sent: null as string | null };
  let [line, card] = [null, null] as ({ id: string; until: number } | null)[];
  const say = (id: string, state: "refused" | "expired" | "applied") => void answers.push({ nonce: `n${id}`, state, why: null });
  // Home takes what the site holds, if it gets to it, closes a card past its time, and makes a board.
  const home = () => {
    if (card && now >= card.until) card = (say(card.id, "expired"), null);
    if (line && rnd() < 0.7) {
      const { id } = line;
      if (answers.some((a) => a.nonce === `n${id}`) || card?.id === id) line = null;
      else if (now - born[id] > 10) line = (say(id, "expired"), null);
      else if (card) line = (say(id, "refused"), null);
      else [card, line] = [{ id, until: now + 30 }, null];
    }
    boards.push({ madeAt: iso(), devices: rnd() < 0.1 ? [] : [...list].filter(() => rnd() < 0.8).map((id) => ({ id, label: "x" })), enrolling: card && rnd() < 0.7 ? { id: card.id, code: "" } : null, answers: rnd() < 0.3 ? [] : [...answers] });
  };
  const post = (id: string) => {
    if (rnd() < 0.4) return false;
    const ok = !line;
    line ??= { id, until: 0 };
    return ok && rnd() < 0.8;
  };
  const went = async (id: string) => {
    marks.sent = id;
    for (const k of ["this", "next"] as const) if (at(k)?.id === id) data.set(k, { ...at(k), enroll: undefined });
  };

  const planFor = (t: Tab) => planOf(t.s, t.board, marks.seen, marks.sent);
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
      const id = String(++made).padStart(16, "0");
      born[id] = now;
      const d = { ...KEY, id, made: iso(), nonce: `n${id}`, enroll: {} } as StoredDevice;
      const before = t.s.device ?? null;
      const kept = await (before ? store.next.add(d, before.id) : saveDevice(idb, d, null)).catch(() => null);
      if (!kept) return;
      if (kept.id === id && post(id)) await went(id);
      const d2 = (await real.load()) ?? kept;
      Object.assign(t, { s: before ? { ...t.s, next: d2 } : { device: d2, next: null }, truth: [d2.id] });
    },
    async (t) => {
      const d = planFor(t).phase === "waiting" && !t.s.next ? t.s.device : t.s.next;
      if (!d?.enroll || marks.sent === d.id) return;
      const s = await readSlots(store);
      if ([s.device?.id, s.next?.id].includes(d.id) ? post(d.id) : void (await read(t))) await went(d.id);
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
  const [board, add, again, , , , time] = acts;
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
    // The key that works stays, or gives way to one that is on his list, or goes by Start over.
    if (works && before.id !== after?.id && !told.has(before.id)) expect(list).toContain(after?.id);
    for (const t of tabs) {
      const { phase, use } = planFor(t);
      const on = (id?: string) => !!id && !!t.board?.devices?.some((d) => d.id === id);
      if (phase === "ready") expect(on(use?.id)).toBe(true);
      if (phase === "none") expect(t.truth.filter((id) => on(id) && [at("this")?.id, at("next")?.id].includes(id))).toEqual([]); // set-up is offered with no listed key kept
    }
  }
  return answers.filter((a) => a.state === "applied").length;
}

test("a place that couldn't be read is never taken as empty; the one in use stays in use", () => {
  const [d, no, not] = [{ id: "a" } as StoredDevice, null, undefined];
  expect(found({ device: no, next: no }, { device: not, next: no })).toEqual({ device: not, next: no });
  expect(found({ device: d, next: no }, { device: not, next: not })).toEqual({ device: d, next: not });
});

let KEY: object;
test("random orders: the key that works is never lost, home opens none that is gone here, no set-up while a listed one is kept", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  KEY = { pair, credential: "c", code: "000 000" };
  let added = 0;
  for (let seed = 1; seed <= 3000; seed++) added += await walk(seed, 80).catch((e) => Promise.reject(Object.assign(e, { message: `order ${seed}: ${e.message}` })));
  expect(added).toBeGreaterThan(1000); // they get somewhere
}, 120_000);
