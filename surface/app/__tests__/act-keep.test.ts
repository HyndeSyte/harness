import { ACT_SAID } from "../../shared/act";
import type { Life, Thing } from "../../shared/life";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { ACT_KEY, ActKeep, type ActDeps, canUndo, forgetActs, NO_WORD, NOT_SENT, type Sent } from "../src/act-keep";
import type { AnswerResult } from "../src/snapshot";

// What a page keeps of his taps, sends and says of them, with home's words made up here. Against Cain's own code see
// cain/tests/site-page-acts.
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, T0 = Date.UTC(2026, 9, 1, 12);
const thing = (k = "a".repeat(22)): Thing => ({ k, t: "Fix the gate", a: "farm", who: "me", when: "week" }) as Thing;
const OFF: Sent = { ok: false, failure: "offline" };

function store() {
  const m = new Map<string, string>();
  const s = {
    m, room: true,
    getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null,
    setItem: (k: string, v: string) => { if (!s.room) throw new Error("QuotaExceededError"); m.set(k, v); },
    get length() { return m.size; },
  };
  return s;
}
const device = async (c: string) => ({ id: c.repeat(16), key: (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey, box: await makeBoxPair() });
async function world(ls = store(), sender?: ActDeps["sender"]) {
  const inbox = await rawOf((await makeBoxPair()).publicKey), me = sender ?? (await device("d"));
  const w = { now: T0, posts: [] as string[], net: (async () => ({ ok: true })) as () => Promise<Sent> };
  const list = { made: "2026-10-01T11:00:00Z", tz: "UTC", things: [thing()] } as Pick<Life, "made" | "tz" | "things">;
  const open = () => new ActKeep({
    ls, sender: me, inbox: () => inbox, list: () => list, now: () => w.now,
    post: (e) => { if (e.kind === "message") w.posts.push(e.message.nonce); return w.net(); },
  });
  // Until the post is over: what a send writes last sets another time than the 45 seconds it is left alone.
  const settled = async (p: ActKeep, n: number) => {
    for (let i = 0; i < 400 && w.posts.length < n; i++) await new Promise((f) => setTimeout(f, 5));
    for (let i = 0; i < 400 && p.list()[0].next === w.now + 45_000; i++) await new Promise((f) => setTimeout(f, 5));
    await p.look();
  };
  const tapped = async (p = open(), on: Parameters<ActKeep["tap"]>[0] = { act: "done" }) => {
    const n = w.posts.length;
    expect(await p.tap(on, thing())).toBe("kept");
    await settled(p, n + 1);
    return p;
  };
  return { w, ls, me, open, tapped, settled };
}
const word = (nonce: string, state: "applied" | "refused" | "expired", why: string | null = null) => ({ nonce, state, why }) as AnswerResult;

describe("what may have gone isn't called back", () => {
  const cases: [string, () => Promise<Sent>, "back" | null][] = [
    ["offline before the call", async () => OFF, "back"],
    ["a sign-in answer", async () => ({ ok: false, failure: "signin" }), "back"],
    ["the site's own word that its queue is full", async () => ({ ok: false, failure: "full" }), "back"],
    ["no answer, or a fault at the site", async () => ({ ok: false, failure: "unconfirmed" }), null],
    ["a post that throws", async () => { throw new Error("cut"); }, null],
    ["a failure nobody has named yet", async () => ({ ok: false, failure: "fault" }), null],
  ];
  for (const [name, net, how] of cases)
    test(`${name}: ${how ? "it can be taken back" : "it waits, and home's word still counts"}`, async () => {
      const t = await world();
      t.w.net = net;
      const p = await t.tapped(), r = p.list()[0];
      expect(canUndo(r, p.list(), t.w.now)).toBe(how);
      expect(await p.back(r.id)).toBe(how === "back");
      expect(p.list()).toHaveLength(how ? 0 : 1);
      if (how) return;
      await p.heard([word(t.w.posts[0], "applied")]);
      expect(canUndo(p.list()[0], p.list(), t.w.now)).toBe("undo");
    });
});

describe("one name for life", () => {
  test("a copy sent after ten minutes has a new time and the same nonce, and what is listed has a bound", async () => {
    const t = await world();
    t.w.net = async () => ({ ok: false, failure: "unconfirmed" });
    const p = await t.tapped(), first = p.list()[0].act.t;
    for (let i = 2; i <= 23; i++) {
      t.w.now += 11 * MIN;
      await p.work();
      await t.settled(p, i);
    }
    const r = p.list()[0];
    expect(r.act.t).toEqual({ ...first, at: new Date(t.w.now).toISOString() });
    expect(new Set(t.w.posts).size).toBe(23);
    expect([r.sends.length, r.lost]).toEqual([20, true]);
  }, 20_000);

  // Two copies, the second signed at a new time; home says no to the second and nothing of the first.
  for (const [why, says] of [[ACT_SAID.changed, ACT_SAID.changed], [ACT_SAID.not, NO_WORD], ["this device's clock is more than 10 minutes off", NO_WORD]])
    test(`"${why}" on a later copy, with no word on the first: he is told "${says}"`, async () => {
      const t = await world(), p = await t.tapped();
      t.w.now += HOUR;
      await p.work();
      await t.settled(p, 2);
      await p.heard([word(t.w.posts[1], "refused", why)]);
      expect(p.list()[0]).toMatchObject({ state: "refused", why: says });
      expect(await p.heard([word(t.w.posts[0], "applied")])).toBe(true);
      expect(p.list()[0]).toMatchObject({ state: "applied", done: p.list()[0].act.t.nonce });
    });
  test("too late is no answer: the same tap goes again, and three times is told", async () => {
    const t = await world(), p = await t.tapped();
    for (let i = 0; i < 3; i++) {
      expect(p.list()[0].state).toBe("waiting");
      await p.heard([word(t.w.posts[i], "expired", "too late")]);
      if (i < 2) { await p.work(); await t.settled(p, i + 2); }
    }
    expect(p.list()[0]).toMatchObject({ state: "refused", why: "too late" });
  });
});

describe("the clock and the end", () => {
  test("a tap that never went is given up after a week, one that may have gone is said not to be known", async () => {
    for (const [net, why] of [[OFF, NOT_SENT], [{ ok: true }, NO_WORD]] as [Sent, string][]) {
      const t = await world();
      t.w.net = async () => net;
      const p = await t.tapped();
      t.w.now += 7 * DAY;
      expect(p.due()).toBeLessThanOrEqual(t.w.now);
      await p.work(true);
      expect(p.list()[0]).toMatchObject({ state: "refused", why });
      expect(p.due()).toBeNull();
      expect(t.w.posts).toHaveLength(1);
    }
  });
  test("a clock set back an hour strands nothing, and the last tap is still the last", async () => {
    const t = await world(), p = await t.tapped(), one = p.list()[0].id;
    await p.heard([word(t.w.posts[0], "applied")]);
    t.w.now -= HOUR;
    t.w.net = async () => ({ ok: false, failure: "unconfirmed" });
    expect(await p.undo(one)).toBe("kept");
    await t.settled(p, 2);
    expect(p.list().map((r) => r.on.act)).toEqual(["undo", "done"]);
    t.w.now -= HOUR;
    expect(p.due()).toBe(t.w.now);
    await p.work();
    await t.settled(p, 3);
    expect(p.due()).toBeGreaterThan(t.w.now);
    expect(p.list()[0].at).toBe(t.w.now);
  });
});

describe("what can't be read or written", () => {
  test("another device's taps are left alone, by a page that still has the old key too", async () => {
    const ls = store(), old = await world(ls, await device("a")), now = await world(ls, await device("b"));
    old.w.net = now.w.net = async () => OFF;
    const p = await old.tapped(), q = await now.tapped(), all = [...ls.m];
    for (const x of [p, q, old.open(), now.open()]) {
      await x.look();
      expect([x.list().length, x.trouble().unread]).toEqual([1, []]);
    }
    expect([...ls.m]).toEqual(all);
    forgetActs(ls, old.me.id);
    expect([...ls.m.keys()].filter((k) => k.startsWith(ACT_KEY))).toEqual([all[1][0]]);
    // The tab that still has the removed key writes nothing and sends nothing.
    old.w.now += HOUR;
    await p.work(true);
    expect([await p.tap({ act: "gone" }, thing()), p.trouble().unsaved, old.w.posts.length]).toEqual(["waits", false, 1]);
    expect([...ls.m.keys()].filter((k) => k.startsWith(ACT_KEY))).toHaveLength(1);
  });
  test("removed between the writing down and the post: nothing goes", async () => {
    const t = await world(), p = t.open();
    let gone = false;
    p.hear(() => { if (!gone && p.list()[0]?.sends.length) { gone = true; forgetActs(t.ls, t.me.id); } });
    expect(await p.tap({ act: "done" }, thing())).toBe("kept");
    for (let i = 0; i < 100 && !gone; i++) await new Promise((f) => setTimeout(f, 5));
    await new Promise((f) => setTimeout(f, 100));
    await p.look();
    expect([gone, t.w.posts.length, p.list().length]).toEqual([true, 0, 0]);
  });
  test("one of its own that it can't read stays and is named; any goes once no device could still want it", async () => {
    const ls = store(), t = await world(ls), other = await world(ls, await device("a"));
    t.w.net = other.w.net = async () => OFF;
    await other.tapped();
    const p = await t.tapped(), name = [...ls.m.keys()].find((k) => k.includes(t.me.id))!;
    ls.m.set(name, JSON.stringify({ ...JSON.parse(ls.m.get(name)!), ct: "AAAA" }));
    await p.look();
    expect([p.list().length, p.trouble().unread, ls.m.size]).toEqual([0, [name], 2]);
    t.w.now += 59 * DAY;
    await p.look();
    expect(ls.m.size).toBe(2);
    t.w.now += 2 * DAY;
    await p.look();
    expect([p.trouble().unread, ls.m.size]).toEqual([[], 0]);
  });
  test("a full store: nothing is sent, he is told, and it is tried again in a minute", async () => {
    const t = await world();
    t.w.net = async () => OFF;
    const p = await t.tapped();
    t.ls.room = false;
    t.w.now += MIN;
    await p.work();
    expect([t.w.posts.length, p.trouble().unsaved, p.due()]).toEqual([1, true, t.w.now + MIN]);
    expect(await t.open().tap({ act: "gone" }, thing("b".repeat(22)))).toBe("full");
    t.ls.room = true;
    t.w.now += MIN;
    await p.work();
    await t.settled(p, 2);
    expect(p.trouble().unsaved).toBe(false);
  });
});
