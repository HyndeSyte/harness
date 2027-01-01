import { ACT_SAID } from "../../shared/act";
import type { Life, Thing } from "../../shared/life";
import { agreed, enc, makeBoxPair, rawOf, sealWith } from "../../shared/talk";
import { ACT_KEY, ActKeep, type ActDeps, atCap, canUndo, changed, forgetActs, GONE_KEY, NO_WORD, NOT_SENT, overlaid, type Sent, SENDS_MAX, SHOWN_KEY, UNSEEN_MAX, toldNone } from "../src/act-keep";
import { isFresh, tapLine } from "../src/act-say";
import type { AnswerResult } from "../src/snapshot";

// What a page keeps of his taps, sends and says of them, with home's words made up here. Against Cain's own code see
// cain/tests/site-page-acts.
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, T0 = Date.UTC(2026, 9, 1, 12);
const BOARD = new Date(T0 + 5 * MIN + 400).toISOString(); // when home made the board its word is on, by its own clock
const thing = (k = "a".repeat(22)): Thing => ({ k, t: "Fix the gate", a: "farm", who: "me", when: "week" }) as Thing;
const OFF: Sent = { ok: false, failure: "offline" };

function store() {
  const m = new Map<string, string>();
  const s = {
    m, room: true, bad: "", // bad: a name nothing can be written under
    getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null,
    setItem: (k: string, v: string) => { if (!s.room || (s.bad && k.includes(s.bad))) throw new Error("QuotaExceededError"); m.set(k, v); },
    get length() { return m.size; },
  };
  return s;
}
const device = async (c: string) => ({ id: c.repeat(16), key: (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey, box: await makeBoxPair() });
async function world(ls = store(), sender?: ActDeps["sender"]) {
  const inbox = await rawOf((await makeBoxPair()).publicKey), me = sender ?? (await device("d"));
  const w = { now: T0, posts: [] as string[], net: (async () => ({ ok: true })) as () => Promise<Sent>, locks: true };
  // One lock for every page of this world, as the browser's is.
  let turn: Promise<unknown> = Promise.resolve();
  const request = <T,>(_: string, run: () => Promise<T>): Promise<T> => {
    const mine = turn.then(run);
    turn = mine.catch(() => undefined);
    return mine;
  };
  const list = { made: "2026-10-01T11:00:00Z", tz: "UTC", things: [thing()] } as Pick<Life, "made" | "tz" | "things">;
  const open = () => new ActKeep({
    ls, sender: me, inbox: () => inbox, list: () => list, now: () => w.now, locks: w.locks ? { request } : undefined,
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
  return { w, ls, me, list, open, tapped, settled, request };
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
      await p.heard([word(t.w.posts[0], "applied")], BOARD);
      expect(canUndo(p.list()[0], p.list(), t.w.now)).toBe("undo");
    });
});

test("where no lock holds off the other tabs nothing is called back: one of them may be sending it", async () => {
  const t = await world();
  t.w.locks = false;
  t.w.net = async () => OFF;
  const p = await t.tapped();
  expect([await p.back(p.list()[0].id), p.list().length]).toEqual([false, 1]);
});

describe("a no stays until he could see it", () => {
  const ends: [string, (t: Awaited<ReturnType<typeof world>>, p: ActKeep) => Promise<unknown>][] = [
    ["refused", (t, p) => p.heard([word(t.w.posts[0], "refused", ACT_SAID.changed)], BOARD)],
    ["given up", (t, p) => ((t.w.now += 7 * DAY), p.work())],
  ];
  for (const [name, end] of ends)
    test(`${name} in a tab he isn't looking at: still there days later, and its time counts from the first page he sees it on`, async () => {
      const t = await world(), p = await t.tapped(), { id } = p.list()[0];
      await p.drew(id); // while it waits, no drawing of it counts
      await end(t, p);
      t.w.now += 40 * DAY;
      const two = t.open();
      for (const x of [p, two]) {
        await x.look();
        expect(x.list().map((r) => [r.state, isFresh(r, t.w.now)])).toEqual([["refused", true]]);
      }
      // Seen on one tab, it is seen on both, and a later drawing doesn't start the time again.
      await two.drew(id);
      t.w.now += 9 * MIN;
      await p.drew(id);
      await p.look();
      expect(isFresh(p.list()[0], t.w.now)).toBe(true);
      t.w.now += MIN;
      expect(isFresh(p.list()[0], t.w.now)).toBe(false);
      t.w.now += DAY - 10 * MIN;
      await p.look();
      expect(p.list()).toHaveLength(1);
      t.w.now += MIN;
      await p.look();
      expect([p.list(), t.ls.m.size]).toEqual([[], 0]);
    });
  test("one he didn't see stays, though a later tap on the same thing was seen or went through", async () => {
    for (const how of ["seen", "applied"]) {
      const t = await world(), p = await t.tapped();
      await p.heard([word(t.w.posts[0], "refused", ACT_SAID.changed)], BOARD);
      const first = p.list()[0].id;
      await t.tapped(p);
      if (how === "seen") {
        await p.heard([word(t.w.posts[1], "refused", ACT_SAID.changed)], BOARD);
        expect(p.list()).toHaveLength(2);
        await p.drew(p.list()[0].id);
      } else {
        expect(p.list()).toHaveLength(2);
        await p.heard([word(t.w.posts[1], "applied")], BOARD);
      }
      await p.look();
      expect(p.list().map((r) => r.id === first)).toEqual([false, true]);
    }
  });
  test("so many that nobody saw: the oldest go, and a new tap is still kept", async () => {
    const t = await world(), p = t.open();
    t.w.net = async () => OFF;
    for (let i = 0; i < UNSEEN_MAX + 3; i++) await p.tap({ act: "done" }, thing(`${i}`.padStart(22, "k")));
    t.w.now += 7 * DAY;
    await p.work();
    await p.look();
    expect([p.list().length, p.list().at(-1)!.n]).toEqual([UNSEEN_MAX, 4]);
    expect(await p.tap({ act: "done" }, thing())).toBe("kept");
    expect([p.list().length, [...t.ls.m.keys()].filter((k) => k.startsWith(ACT_KEY)).length]).toEqual([UNSEEN_MAX + 1, UNSEEN_MAX + 1]);
  }, 30_000);
  test("that it was drawn is written by itself: how the tap ended is never written over, and a removed device leaves none of it", async () => {
    const t = await world(), p = await t.tapped(), { id } = p.list()[0];
    t.w.locks = false;
    await p.heard([word(t.w.posts[0], "refused", ACT_SAID.changed)], BOARD);
    const two = t.open();
    await two.look();
    // The other tab has heard since that it went through: this one's copy is old, and it draws it.
    await two.heard([word(t.w.posts[0], "applied")], BOARD);
    const name = [...t.ls.m.keys()].find((k) => k.startsWith(ACT_KEY))!, was = t.ls.m.get(name);
    const sets = jest.spyOn(t.ls, "setItem");
    await p.drew(id);
    expect([sets.mock.calls.map(([k]) => k.startsWith(SHOWN_KEY)), t.ls.m.get(name) === was, p.list()[0].state]).toEqual([[true], true, "applied"]);
    await forgetActs(t.ls, t.me.id);
    expect([...t.ls.m.keys()]).toEqual([GONE_KEY + t.me.id]);
  });
  test("drawn while the clock was ahead, or on a device that saves no more: its ten minutes still run, and only once", async () => {
    const t = await world(), p = await t.tapped(), { id } = p.list()[0];
    await p.heard([word(t.w.posts[0], "refused", ACT_SAID.changed)], BOARD);
    t.w.now += 5 * DAY;
    await p.drew(id);
    t.w.now -= 3 * DAY;
    for (const room of [true, false]) {
      t.ls.room = room;
      if (!room) t.ls.m.delete(`${SHOWN_KEY}${t.me.id}:${id}`), (t.w.now -= DAY);
      await p.look();
      expect(isFresh(p.list()[0], t.w.now)).toBe(true);
      await p.drew(id);
      expect(p.list()[0].shown).toBe(t.w.now);
      t.w.now += 10 * MIN;
      expect(isFresh(p.list()[0], t.w.now)).toBe(false);
    }
  });
  test("a mark from a clock that was ahead counts for less than what this tab saw, and a record from before marks keeps its own time", async () => {
    const t = await world(), p = await t.tapped(), { id } = p.list()[0], mark = `${SHOWN_KEY}${t.me.id}:${id}`;
    await p.heard([word(t.w.posts[0], "refused", ACT_SAID.changed)], BOARD);
    await p.drew(id);
    for (const at of [t.w.now + DAY, "x"]) {
      t.ls.m.set(mark, String(at));
      await p.look();
      expect(p.list()[0].shown).toBe(t.w.now);
    }
    // As the site wrote it before: the time inside.
    const name = ACT_KEY + `${t.me.id}:${id}`, { box } = t.me, key = await agreed(box.privateKey, await rawOf(box.publicKey), enc.encode("heycain-act-kept"), "heycain-act-kept");
    t.ls.m.set(name, JSON.stringify({ w: t.w.now, ...(await sealWith(key, enc.encode(JSON.stringify({ ...p.list()[0], shown: t.w.now - HOUR })), enc.encode(name))) }));
    for (const at of [t.w.now + DAY, null]) {
      if (at) t.ls.m.set(mark, String(at));
      else t.ls.m.delete(mark);
      const two = t.open();
      for (const _ of [1, 2]) await two.look(), expect(two.list()[0].shown).toBe(t.w.now - HOUR);
    }
  });
  test("one that goes by its time as another tab writes it again stays as that tab wrote it", async () => {
    const t = await world(), p = await t.tapped(), { id } = p.list()[0], name = ACT_KEY + `${t.me.id}:${id}`;
    await p.heard([word(t.w.posts[0], "refused", ACT_SAID.changed)], BOARD);
    await p.drew(id);
    const was = t.ls.m.get(name)!;
    await p.heard([word(t.w.posts[0], "applied")], BOARD);
    const then = t.ls.m.get(name)!;
    t.ls.m.set(name, was);
    t.w.locks = false;
    t.w.now += DAY + MIN;
    const open = crypto.subtle.decrypt.bind(crypto.subtle), two = t.open();
    const spy = jest.spyOn(crypto.subtle, "decrypt").mockImplementationOnce(async (...a) => {
      const got = await open(...a);
      t.ls.m.set(name, then);
      return got;
    });
    await two.look();
    await two.look();
    spy.mockRestore();
    expect(two.list().map((r) => r.state)).toEqual(["applied"]);
  });
  test("home's late word that it went through lays nothing over his list: something else may have been done since", async () => {
    const t = await world(), p = await t.tapped();
    t.w.now += 7 * DAY;
    await p.work();
    await p.heard([word(t.w.posts[0], "applied")], BOARD);
    expect([p.list()[0].state, overlaid(t.list.things, p.list(), t.list)]).toEqual(["applied", t.list.things]);
  });
});

test("an undo asked for by a page that is behind isn't sent once something later was done", async () => {
  const t = await world(), p = await t.tapped(), one = p.list()[0];
  await p.heard([word(t.w.posts[0], "applied")], BOARD);
  const done = p.list()[0].done!, behind = t.open();
  await behind.look();
  const now = overlaid(t.list.things, p.list(), t.list)[0];
  expect(await p.tap({ act: "back" }, now)).toBe("kept");
  await t.settled(p, 2);
  await p.heard([word(t.w.posts[1], "applied")], BOARD);
  expect(await behind.undo(one.id)).toBe("waits");
  expect(await behind.tap({ act: "undo", undoes: "f".repeat(done.length) }, now)).toBe("waits"); // nor of one that isn't here
  expect(t.w.posts).toHaveLength(2);
});

describe("one name for life", () => {
  test("a copy sent after ten minutes has a new time and the same nonce, and at the most that can be followed no more go", async () => {
    const t = await world();
    t.w.net = async () => ({ ok: false, failure: "unconfirmed" });
    const p = await t.tapped(), first = p.list()[0].act.t;
    for (let i = 2; i <= SENDS_MAX; i++) {
      // The clock is set back each time, so each goes at once.
      t.w.now -= 11 * MIN;
      await p.work();
      await t.settled(p, i);
    }
    const r = p.list()[0], sent = t.w.now;
    expect(r.act.t).toEqual({ ...first, at: new Date(sent).toISOString() });
    for (const later of [11 * MIN, DAY]) {
      t.w.now = sent + later;
      await p.work(true);
      await p.look();
    }
    expect([new Set(t.w.posts).size, p.list()[0].sends.map((s) => s.m), atCap(p.list()[0])]).toEqual([SENDS_MAX, t.w.posts, true]);
    expect(tapLine(p.list()[0], p.list(), t.w.now, "2026-10-02")).toBe("No word from Cain after many tries. It is kept here.");
    expect(p.due()).toBe(r.at + 7 * DAY);
    // Home's word for the oldest of them is still his.
    await p.heard([word(t.w.posts[0], "applied")], BOARD);
    expect(p.list()[0].state).toBe("applied");
  }, 20_000);
  test("at the most, one home never judged makes room for another", async () => {
    const t = await world();
    t.w.net = async () => ({ ok: false, failure: "unconfirmed" });
    const p = await t.tapped();
    for (let i = 2; i <= SENDS_MAX; i++) {
      t.w.now -= 11 * MIN;
      await p.work();
      await t.settled(p, i);
    }
    await p.heard([word(t.w.posts[0], "expired", "too late")], BOARD);
    t.w.now -= 11 * MIN;
    await p.work();
    await t.settled(p, SENDS_MAX + 1);
    expect(p.list()[0].sends.map((s) => s.m)).toEqual(t.w.posts.slice(1));
  }, 20_000);
  test("each look at the page sends again what never left, and not one that may have gone", async () => {
    for (const [failure, most] of [["offline", 6], ["unconfirmed", 1], ["fault", 1]] as [string, number][]) {
      const t = await world();
      t.w.net = async () => ({ ok: false, failure }) as Sent;
      const p = await t.tapped();
      for (let i = 2; i <= 6; i++) {
        await p.work(true);
        await t.settled(p, Math.min(i, most));
      }
      expect([failure, t.w.posts.length]).toEqual([failure, most]);
      t.w.now = p.due()!;
      await p.work();
      await t.settled(p, most + 1);
      expect(t.w.posts).toHaveLength(most + 1);
    }
  });
  test("a lock another tab held for long: what is sent then is signed at the time it goes", async () => {
    const t = await world();
    t.w.net = async () => OFF;
    const p = await t.tapped();
    let free = () => {};
    const held = new Promise<void>((f) => (free = f));
    void t.request("", () => held);
    t.w.net = async () => ({ ok: true });
    t.w.now += MIN;
    const work = p.work();
    t.w.now += 11 * MIN;
    free();
    await work;
    const at = new Date(t.w.now).toISOString();
    expect(p.list()[0].sends).toMatchObject([{ at: t.w.now, t: at }]);
  });
  test("a post that went through takes off what another tab's said of the connection", async () => {
    const t = await world(), p = t.open(), two = t.open();
    let end = (_: Sent) => {};
    t.w.net = () => new Promise((f) => (end = f));
    expect(await p.tap({ act: "done" }, thing())).toBe("kept");
    while (!t.w.posts.length) await new Promise((f) => setTimeout(f, 5));
    t.w.net = async () => OFF;
    t.w.now += MIN;
    await two.look();
    await two.work();
    expect(two.list()[0].failed).toBe("offline");
    end({ ok: true });
    for (let i = 0; i < 100 && p.list()[0].next < t.w.now + 50 * MIN; i++) await new Promise((f) => setTimeout(f, 5));
    expect(tapLine(p.list()[0], p.list(), t.w.now, "2026-10-01")).toBe("Sending");
  });
  test("left alone with no word, the copies it may make last the week it is kept", async () => {
    const t = await world(), p = await t.tapped();
    for (let i = 2; p.due()! < T0 + 7 * DAY; i++) {
      t.w.now = p.due()!;
      await p.work();
      await t.settled(p, i);
    }
    expect(t.w.now).toBeGreaterThan(T0 + 3 * DAY);
    expect(p.list()[0].sends.map((s) => s.m)).toEqual(t.w.posts);
  }, 20_000);

  // Two copies, the second signed at a new time; home says no to the second and nothing of the first.
  for (const [why, says] of [[ACT_SAID.changed, ACT_SAID.changed], [ACT_SAID.not, NO_WORD], ["this device's clock is more than 10 minutes off", NO_WORD]])
    test(`"${why}" on a later copy, with no word on the first: he is told "${says}"`, async () => {
      const t = await world(), p = await t.tapped();
      t.w.now += HOUR;
      await p.work();
      await t.settled(p, 2);
      await p.heard([word(t.w.posts[1], "refused", why)], BOARD);
      expect(p.list()[0]).toMatchObject({ state: "refused", why: says });
      expect(await p.heard([word(t.w.posts[0], "applied")], BOARD)).toBe(true);
      expect(p.list()[0]).toMatchObject({ state: "applied", done: p.list()[0].act.t.nonce });
    });
  test("too late is no answer: the same tap goes again, and three times is told", async () => {
    const t = await world(), p = await t.tapped();
    for (let i = 0; i < 3; i++) {
      expect(p.list()[0].state).toBe("waiting");
      await p.heard([word(t.w.posts[i], "expired", "too late")], BOARD);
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
    await p.heard([word(t.w.posts[0], "applied")], BOARD);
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
    await forgetActs(ls, old.me.id);
    expect([...ls.m.keys()].filter((k) => k.startsWith(ACT_KEY))).toEqual([all[1][0]]);
    // The tab that still has the removed key writes nothing and sends nothing.
    old.w.now += HOUR;
    await p.work(true);
    expect([await p.tap({ act: "gone" }, thing()), p.trouble().unsaved, old.w.posts.length]).toEqual(["waits", [], 1]);
    expect([...ls.m.keys()].filter((k) => k.startsWith(ACT_KEY))).toHaveLength(1);
  });
  test("removed between the writing down and the post: nothing goes", async () => {
    const t = await world(), p = t.open();
    let gone = false;
    p.hear(() => { if (!gone && p.list()[0]?.sends.length) { gone = true; void forgetActs(t.ls, t.me.id); } });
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
    expect([t.w.posts.length, p.trouble().unsaved, p.due()]).toEqual([1, [p.list()[0].id], t.w.now + MIN]);
    expect(await t.open().tap({ act: "gone" }, thing("b".repeat(22)))).toBe("full");
    t.ls.room = true;
    t.w.now += MIN;
    await p.work();
    await t.settled(p, 2);
    expect(p.trouble().unsaved).toEqual([]);
  });
  test("a store that fails just after the writing down: not saved is said of none that is there, and a saved one is kept", async () => {
    for (const [fails, said, left] of [[1, "full", 0], [2, "kept", 1]] as const) {
      const t = await world(), p = t.open(), { setItem, getItem } = t.ls;
      t.w.net = async () => OFF;
      let n = -1;
      t.ls.setItem = (k, v) => (setItem(k, v), void (n = n < 0 ? 0 : n));
      t.ls.getItem = (k) => {
        if (k.startsWith(ACT_KEY) && n >= 0 && ++n === fails) throw new Error("UnknownError");
        return getItem(k);
      };
      expect([await p.tap({ act: "done" }, thing()), t.ls.m.size, p.list().length, p.trouble().unsaved]).toEqual([said, left, left, []]);
      if (left) await t.settled(p, 1);
      expect(t.w.posts).toHaveLength(left);
    }
  });
  test("one tap that can't be written stops no other, and another's good write doesn't clear it", async () => {
    const t = await world(), b = thing("b".repeat(22));
    t.w.net = async () => OFF;
    const p = await t.tapped(), one = p.list()[0].id;
    expect(await p.tap({ act: "gone" }, b)).toBe("kept");
    await t.settled(p, 2);
    t.ls.bad = one;
    t.w.net = async () => ({ ok: true });
    t.w.now += 11 * MIN;
    await p.work();
    await t.settled(p, 3);
    const [two, was] = p.list();
    expect([two.sends.length, was.sends.length, p.trouble().unsaved]).toEqual([1, 0, [one]]);
    await p.heard([word(t.w.posts[2], "applied")], BOARD);
    expect([p.list()[0].state, p.trouble().unsaved]).toEqual(["applied", [one]]);
    // Given up in its own time too, with the other there.
    t.w.now = T0 + 8 * DAY;
    expect(await p.tap({ act: "done" }, thing("c".repeat(22)))).toBe("kept");
    await p.work();
    await t.settled(p, 4);
    expect(p.list().map((r) => r.state)).toEqual(["waiting", "applied", "waiting"]);
    t.ls.bad = "";
    t.w.now += MIN;
    await p.work();
    expect([p.list()[2].state, p.trouble().unsaved]).toEqual(["refused", []]);
  });
  test("one that can't be signed or sealed stops no other", async () => {
    const t = await world(), b = thing("b".repeat(22));
    t.w.net = async () => OFF;
    const p = await t.tapped();
    await p.tap({ act: "gone" }, b);
    await t.settled(p, 2);
    t.w.net = async () => ({ ok: true });
    t.w.now += 11 * MIN; // each is signed anew
    const sign = jest.spyOn(crypto.subtle, "sign").mockRejectedValueOnce(new Error("no key"));
    await p.work();
    await t.settled(p, 3);
    sign.mockRestore();
    expect(p.list().map((r) => r.sends.length).sort()).toEqual([0, 1]);
  });
  test("a device removed: the mark is there before the first of its taps goes, and all of it is under the lock", async () => {
    const t = await world(), order: string[] = [];
    await t.tapped();
    const { removeItem, setItem } = t.ls;
    const ls = Object.assign(t.ls, {
      setItem: (k: string, v: string) => (order.push(k.startsWith(GONE_KEY) ? "mark" : "write"), setItem(k, v)),
      removeItem: (k: string) => (order.push("gone"), removeItem(k)),
    });
    await forgetActs(ls, t.me.id, { request: async (_, run) => { order.push("lock"); const got = await run(); order.push("open"); return got; } });
    expect(order).toEqual(["mark", "lock", "gone", "open"]);
    // With no room for the mark, it is made once they are gone.
    const f = await world();
    await f.tapped();
    f.ls.room = false;
    const { removeItem: rm } = f.ls;
    f.ls.removeItem = (k) => ((f.ls.room = true), rm(k));
    await forgetActs(f.ls, f.me.id);
    expect([...f.ls.m.keys()]).toEqual([GONE_KEY + f.me.id]);
  });
});

describe("what home did, on a list that is still older", () => {
  const ends = (t: Awaited<ReturnType<typeof world>>, p: ActKeep, made: string) => overlaid(t.list.things, p.list(), { ...t.list, made })[0].end;
  // By his own clock the tap may be hours from home's: it has no say in this.
  for (const off of [0, -3 * HOUR, 3 * HOUR])
    test(`a newer list that home made before its word may be without the change: it stays laid over (his clock ${off / HOUR} hours off)`, async () => {
      const t = await world();
      t.w.now += off;
      const p = await t.tapped();
      await p.heard([word(t.w.posts[0], "applied")], BOARD);
      // The one he tapped on, one made before the tap, one after it but before home did it, and one in the word's own second.
      for (const made of [t.list.made, "2026-10-01T11:59:00Z", "2026-10-01T12:04:00Z", "2026-10-01T12:05:00Z"]) expect([made, ends(t, p, made)]).toEqual([made, "done"]);
      // The first one after the word has what home did, and is drawn as it came.
      expect(ends(t, p, "2026-10-01T12:05:01Z")).toBeUndefined();
    });
  test("home's word before any list, and a home clock set back: still over the list he has, and not the next", async () => {
    for (const held of ["", "2026-10-01T12:30:00Z"]) {
      const t = await world(), p = await t.tapped();
      t.list.made = held;
      await p.heard([word(t.w.posts[0], "applied")], BOARD);
      expect([ends(t, p, held || "2026-10-01T11:00:00Z"), ends(t, p, "2026-10-01T12:30:01Z")]).toEqual(["done", undefined]);
    }
  });
  test("the day is the one home did it on, however late it is heard of or drawn", async () => {
    const t = await world(), p = await t.tapped();
    t.w.now = T0 + 2 * DAY;
    await p.heard([word(t.w.posts[0], "applied")], BOARD);
    expect(overlaid(t.list.things, p.list(), t.list)[0]).toMatchObject({ end: "done", ended: "2026-10-01" });
  });
});

test("a mark stays over a step he did and over a tap that changes no word, and comes off with other words", () => {
  const marked = (over: object = {}) => ({ ...thing(), who: "me", next: "Call", shows: "all", ...over }) as Thing;
  const choice = { q: "Which?", opts: [{ t: "Small" }, { t: "Big" }] };
  const to = (t: Thing, on: Parameters<typeof changed>[1]) => changed(t, on, "2026-10-01").shows;
  expect(to(marked(), { act: "step" })).toBe("all");
  expect(to(marked({ choice }), { act: "pick", pick: "0" })).toBeUndefined();
  expect([to(marked(), { act: "done" }), to(marked(), { act: "later", day: "2026-10-03" }), to(marked({ choice }), { act: "pick", pick: "none" })]).toEqual(["all", "all", "all"]);
  // Cain takes it: nobody it waited on is named any more, and where nobody was, no word of it changed.
  expect([to(marked({ can: "Call" }), { act: "take" }), to(marked({ who: "wait", whom: "The shop", can: "Call" }), { act: "take" })]).toEqual(["all", undefined]);
});

test("none of these holds until Cain changes it, he undoes it, or a last day is two days off", async () => {
  const ask = { ...thing(), choice: { q: "Which?", opts: [{ t: "Small" }, { t: "Big" }], safe: "2026-10-09" } } as Thing;
  const t = await world(), p = t.open();
  expect(await p.tap({ act: "pick", pick: "none" }, ask)).toBe("kept");
  await t.settled(p, 1);
  expect(toldNone(ask, p.list(), "2026-10-01")).toBe(false); // home hasn't said so yet
  await p.heard([word(t.w.posts[0], "applied")], BOARD);
  const on = (over: object, day = "2026-10-01") => toldNone({ ...ask, ...over } as Thing, p.list(), day);
  expect([on({}), on({}, "2026-10-06"), on({}, "2026-10-07"), on({ next: "Ask again" })]).toEqual([true, true, false, false]);
  await p.undo(p.list()[0].id, ask);
  await t.settled(p, 2);
  await p.heard([word(t.w.posts[1], "applied")], BOARD);
  expect(on({})).toBe(false);
});
