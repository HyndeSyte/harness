// The reminders contract (moments.ts): each fault its reviews and cold reads found, by name, through the smallest house
// and site that keep to it. Made-up minutes only. "Review 1", 2 and 3 are the three of the change this one replaces, and
// "cold read 1" and 2 the two between them.
import { describe, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { type Parcel, parcelBytes } from "./calendar";
import { canonical } from "./canonical";
import { isUnconfirmed } from "./moments";
import { AGAIN_MIN, type Answer, closes, dueNow, fire, hears, type Heard, type Held, isAnswer, type Known, LinkStep, makeList, mayPush, minuteOf, numberFor, type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_MAX, momentsBytes, momentsOf, momentsProblem, newStore, onAnswer, onSend, onStart, remindOf, siteNow, skewed, type State, STATES, stuck, switchSays, take, toWrite, waiting } from "./moments";

const MIN = 60_000, NOW = Date.UTC(2001, 0, 5, 14), m = minuteOf(NOW), TOP = Number.MAX_SAFE_INTEGER;
const list = (more: Partial<Moments> = {}): Moments => ({ v: 1, store: "store1", n: 1, state: "on", moments: [], ...more });
const held = (more: Partial<Held> = {}): Held => ({ ...newStore("store1"), ...more });

// The site: one store, its alarm, and what it pushed. `late`: the alarm doesn't ring. `down`: nothing comes in or out.
// `refuses`: how many pushes the push service refuses; each is tried again 1 and 6 minutes on.
function site(holds: boolean) {
  const s = { now: NOW, stores: 1, held: newStore("store1"), kept: [] as Moment[], went: [] as [minute: number, ...Moment][], counted: 0, answers: [] as number[], late: false, down: false, refuses: 0, again: [] as { at: number; tries: number; p: Moment }[] };
  const push = (p: Moment, tries: number) => {
    if (!mayPush(s.held, p, minuteOf(s.now))) return;
    if (s.refuses > 0) { s.refuses--; if (tries < 2) s.again.push({ at: s.now + [1, 5][tries] * MIN, tries: tries + 1, p }); } else s.went.push([minuteOf(s.now), ...p]);
  };
  const go = (due: Moment[]) => { if (s.held.state === "on") for (const p of due) push(p, 0); else s.counted += due.length; };
  return Object.assign(s, {
    put(l: unknown): Answer {
      const t = take(l, s.now, holds, s.held);
      s.held = t.held; s.kept = t.keep ?? s.kept; s.answers.push(t.status); go(t.due);
      return t.answer;
    },
    ring() { if (s.late || s.down) return; for (const x of s.again.splice(0)) if (x.at <= s.now) push(x.p, x.tries); else s.again.push(x); const f = fire(s.kept, s.now, s.held); s.held = f.held; go(f.due); },
    empty() { s.held = newStore(`store${++s.stores}`); s.kept = []; s.again = []; },
  });
}
// The house: its switch and its reminders, by a clock `off` from the site's, and a steady one that starts anywhere.
// `gate`: nothing of the house's comes in, or what answers isn't the site; the site's own alarm still rings.
// `disk` is all a restart finds; `full`: it takes no write; `deaf`: how many reads of it fail. `dies`: the house stops at that point of its next list. `flight`
// is each list that ever left, since any may land late, or again; `given`, the answers that came after the house had given
// up on their list; `then` runs after each answer, before the next list.
const POINTS = ["before the write", "between write and send", "after the send, taken", "after the send, on its way", "after the answer, before its write", "after the answer's write"] as const;
class Dead extends Error {}
function house(holds: boolean, off = 0) {
  const s = site(holds), h = { state: "on" as State, due: [] as Moment[], off, sent: 0, fresh: true, holds: false, health: [] as string[], lost: false, gate: false, disk: { word: null as string | null }, full: false, deaf: 0, dies: "" as "" | (typeof POINTS)[number], flight: [] as Moments[], then: null as null | (() => void), given: [] as [Moments, Answer][], unheard: [] as string[], get step() { return step; }, set step(x: LinkStep) { step = x; },
    get known() { return step.known; }, set known(k: Known) { step.known = k; }, get heard() { return step.heard; }, set heard(x: Heard | null) { step.heard = x; } };
  const steady = () => s.now - NOW + 4321.5;
  const begin = (state: State) => new LinkStep({ read: () => { if (h.deaf > 0) { h.deaf--; throw new Error("no read"); } return h.disk.word; }, write: (word) => { if (h.full) throw new Error("no write"); h.disk.word = word; } }, state, steady());
  let step = begin("on");
  const make = () => makeList(h.state, h.due.map(([at, end]) => ({ at, end })), h.heard, steady(), h.step.last, h.step.tries);
  const point = (p: (typeof POINTS)[number]) => { if (h.dies !== p) return; h.dies = ""; throw new Dead(); };
  // One try and what its answer asks for. `lost`: the site takes it, and the answer never comes.
  const hear = (tries = 1): boolean => {
    if (tries > 5) throw new Error("it goes round");
    h.step.turn(h.state, steady()); point("before the write"); const l = h.step.next(h.due.map(([at, end]) => ({ at, end })), steady());
    if (!l) return (h.holds = false);
    point("between write and send");
    h.flight.push(l); point("after the send, on its way");
    if (s.down || h.gate) return (h.holds = false);
    const a = s.put(l); point("after the send, taken");
    if (h.lost) { h.given.push([l, a]); return (h.holds = false); }
    return got(l, a, tries);
  };
  // An answer, whenever it comes: one to a list given up on, with another sent since, is dropped whole.
  const got = (l: Moments, a: Answer, tries = 1): boolean => {
    if (l === h.step.last) point("after the answer, before its write");
    if (!h.step.answered(l, a, steady())) return false;
    point("after the answer's write"); h.then?.(); h.holds = a.holds;
    if (skewed(a, s.now + h.off) && !h.health.includes("clock")) h.health.push("clock");
    if (!a.error) return true;
    if (stuck(a) && h.state !== "off") { h.health.push("the highest number"); return false; }
    return hear(tries + 1);
  };
  const send = (state: State = h.state, due: Moment[] = h.due) => { Object.assign(h, { state, due }); h.sent = s.now; h.fresh = !hear(); return s.answers.at(-1); };
  const turn = () => {
    h.step.turn(h.state, steady());
    const now = h.heard ? siteNow(h.heard, steady()) : 0;
    const waits = !!h.heard && h.state === "on" && waiting(h.due.map(([at, end]) => ({ at, end })), h.heard, h.holds, now);
    if (h.fresh || s.now - h.sent >= AGAIN_MIN * MIN || (waits && s.now - h.sent >= MIN) || (waits && minuteOf(s.now) > minuteOf(h.sent))) send();
    if (h.step.unheard(steady()) !== (h.unheard.length % 2 === 1)) h.unheard.push(`${minuteOf(s.now) - m}: ${switchSays(h.state, h.known)}`);
  };
  // To minute `to`, in steps of ten seconds: the site's alarm, then the house.
  const run = (to: number, each?: () => void) => { for (; s.now < to * MIN; s.now += 10_000) { each?.(); s.ring(); turn(); } };
  // The link again, as after a change of the switch: all it knows is what the disk has.
  const restart = (state: State) => { Object.assign(h, { holds: false, sent: 0, state, fresh: true, dies: "", given: [], step: begin(state) }); };
  return { s, h, make, hear, got, send, turn, run, restart };
}
const A: Moment = [m + 5, m + 35], B: Moment = [m + 5, m + 5];

describe("a list by itself", () => {
  test("review 1: a list holds minutes in pairs and nothing else, each start at or after its alert and at most a day on", () => {
    for (const moments of [[], [A], [B, A], [[m + 5, m + 5 + 1440]]] as Moment[][]) expect(momentsProblem(list({ moments }))).toBeNull();
    expect(momentsProblem(list({ state: "off", store: "" }))).toBeNull();
    const bad: [string, unknown][] = [["not exactly", null], ["not exactly", []], ["v:", { ...list(), v: 2 }], ["store:", { ...list(), store: 5 }], ["store:", list({ store: "x".repeat(65) })],
      ...[0, -1, 1.5, "1", TOP + 1].map((n): [string, unknown] => ["n:", { ...list(), n }]), ["state:", { ...list(), state: "now" }], ["moments: not empty", list({ state: "off", moments: [A] })],
      ["moments: not at most", { ...list(), moments: {} }], ...[["Dentist", m], [m], [m, m, "Dentist"], [0, m], [m + 0.5, m + 1]].map((p): [string, unknown] => ["moments[0]: not a pair", { ...list(), moments: [p] }]),
      ["moments[1]: not after", list({ moments: [A, A] })], ["moments[1]: not after", list({ moments: [A, B] })], ["moments[0]: its start", list({ moments: [[m + 5, m + 4]] })], ["moments[0]: its start", list({ moments: [[m, m + 1441]] })],
      ...["title", "k", "tz", "made", "key"].map((x): [string, unknown] => ["not exactly", { ...list(), [x]: "x" }])];
    for (const [i, [says, l]] of bad.entries()) {
      expect([i, momentsProblem(l)?.startsWith(says)]).toEqual([i, true]);
      const before = held({ n: 3, state: "on" }), t = take(l, NOW, true, before);
      expect([i, t.status, t.held, t.keep, t.due, t.answer.n]).toEqual([i, 400, before, null, [], 3]);
    }
  });
  test("review 1: the fullest list fits an upload, and the link makes none that is fuller", () => {
    const due = Array.from({ length: MOMENTS_MAX + 1 }, (_, i) => ({ at: m + i * 20, end: m + i * 20 + 9999 })), full = list({ store: "x".repeat(64), n: TOP, moments: momentsOf(due, NOW) });
    expect([full.moments.length, full.moments[0], momentsProblem(full)]).toEqual([MOMENTS_MAX, [m, m + 1440], null]);
    expect(JSON.stringify({ list: full, key_id: "k".repeat(64), sig: "x".repeat(88) }).length).toBeLessThan(MOMENTS_BYTES_MAX);
  });
  test("review 1: a signature is for one list and one key id, and passes for no other kind of upload", () => {
    const pair = generateKeyPairSync("ed25519"), pub = createPublicKey(pair.privateKey), sig = sign(null, momentsBytes(list({ moments: [A] }), "k1"), pair.privateKey);
    const good = (l: Moments, k: string) => verify(null, momentsBytes(l, k), pub, sig);
    expect(good(list({ moments: [A] }), "k1")).toBe(true);
    for (const more of [{ store: "store2" }, { n: 2 }, { state: "dry" as const }, { moments: [B] }]) expect(good(list({ moments: [A], ...more }), "k1")).toBe(false);
    expect(good(list({ moments: [A] }), "k2")).toBe(false);
    const read = (b: Uint8Array) => new TextDecoder().decode(b).split("\n")[0], starts = [read(momentsBytes(list(), "k")), read(parcelBytes({} as Parcel, "k")), canonical({ key_id: "k" })[0]];
    for (const [i, a] of starts.entries()) for (const [j, b] of starts.entries()) if (i !== j) expect(a.startsWith(b)).toBe(false);
  });
});

describe("which list counts", () => {
  test("review 1, cold read 1: on, off, and every on from before it again: at once, slow, and years later", () => {
    const { s, h, make, send } = house(true);
    send("on", [A]); const taken = make(); s.put(taken); const slow = make();
    expect(send("off")).toBe(200);
    for (const at of [NOW, NOW + 4 * MIN, NOW - 9e9, NOW + 9e10]) for (const old of [taken, slow]) { s.now = at; expect(s.put(old).error).toStartWith("n:"); }
    s.now = NOW; const run = house(true); Object.assign(run.s, { held: s.held }); Object.assign(run.h, { state: "off", heard: h.heard, fresh: false }); run.run(m + 30);
    expect([s.held.state, run.s.went]).toEqual(["off", []]);
  });
  test("cold read 1: a refused list is not sent again: what goes instead is what is true by then", () => {
    const { s, h, send, run } = house(true); send("on", [A]); s.empty();
    const { put } = s; s.put = (l) => { s.put = put; h.state = "off"; return put.call(s, l); };   // turned off while an on is out
    expect([send("on"), h.flight.slice(-2).map((l) => [l.store, l.state])]).toEqual([200, [["store1", "on"], ["store2", "off"]]]);
    expect([s.answers.slice(-2), s.held.state, h.state]).toEqual([[409, 200], "off", "off"]);
    run(m + 30); expect(s.went).toEqual([]);
  });
  test("an answer is told from what a gate or an older site says", () => {
    const { s, make } = house(true), a = s.put(make());
    expect([isAnswer(a), isAnswer(JSON.parse(JSON.stringify({ ...a, n: 5, error: "x" })))]).toEqual([true, true]);
    for (const no of [null, "x", { error: "x" }, { ...a, now: "x" }, { ...a, n: -1 }, { ...a, store: 1 }, { ...a, holds: 1 }, { ...a, fired: null }, { ...a, state: undefined }, { ...a, state: "now" }]) expect(isAnswer(no)).toBe(false);
  });
  test("review 2: on and off in one second, or in one millisecond, count in that order; off wins a tie", () => {
    const { s, send } = house(true);
    for (const state of ["on", "off", "on", "dry", "off"] as const) { expect(send(state, state === "on" ? [A] : [])).toBe(200); expect(s.held.state).toBe(state); }
    for (const state of STATES) for (const n of [6, 7, 8]) {
      expect([state, n, take(list({ n, state }), NOW, true, held({ n: 7, state: "on" })).status]).toEqual([state, n, n > 7 || (n === 7 && state === "off") ? 200 : 409]);
    }
  });
  test("review 2: no clock holds up a list: it is taken whatever the site's clock says, off most of all", () => {
    for (const now of [0, NOW, NOW + 9e12]) for (const state of STATES) expect(take(list({ n: 8, state }), now, true, held({ n: 7 })).status).toBe(200);
  });
  test("review 3: an emptied store takes no list from before, whatever its number; the house is told, and goes on", () => {
    const { s, h, make, send, run } = house(true);
    send("on", [A]); const on = make(), high = { ...on, n: TOP };
    send("off"); s.empty();
    for (const old of [on, high]) expect(s.put(old)).toMatchObject({ error: "store: not this one", store: "store2", n: 0 });
    run(m + 30); expect([s.went, s.held.state]).toEqual([[], "off"]);
    // And on: emptied with a reminder to come, it hears of it with the hourly list.
    const late: Moment = [m + 100, m + 130]; send("on", [late]); s.empty(); run(m + 140);
    expect([s.went, h.heard!.store]).toEqual([[[m + 100, ...late]], "store3"]);
  });
  test("review 3: no key is remembered: `take` sees none, and a list from any key the site knows counts by its number", () => {
    expect(Object.keys(newStore("x")).sort()).toEqual(["counted", "fired", "n", "state", "store"]);
  });
  test("cold read 1, review 3: at the highest number only off gets through, the house says so once, and an emptied store mends it", () => {
    const { s, h, send, run } = house(true);
    send("on", [A]); s.put(list({ n: TOP, moments: [A] }));
    expect(send("off")).toBe(200); expect(send("off")).toBe(200);
    expect([send("on"), h.health, s.held.state]).toEqual([409, ["the highest number"], "off"]);
    s.empty(); expect(send("on")).toBe(200);
    run(m + 10); expect(s.went).toEqual([[m + 5, ...A]]);
  });
  test("cold read 1: a house put back from a backup knows nothing and needs nothing: what it signed since can't pass its off", () => {
    const { s, h, make, send } = house(true);
    send("on", [A]); s.now += 1000; const since = [make(), make(), make()]; s.now += 1000;
    h.heard = null;
    expect(send("off")).toBe(200);
    expect(s.answers.slice(-2)).toEqual([409, 200]);
    for (const old of since) expect(s.put(old).error).toBe("n: not after the last one taken");
  });
  test("review 2: two made in one millisecond have two numbers, and a site's clock set back gives none twice", () => {
    const { s, h, send, make } = house(true); send("on", [A]); const n = h.heard!.n;
    expect([make().n, make().n]).toEqual([n + 1, n + 2]);
    s.now -= 3 * MIN; expect([send("off"), s.held.n]).toEqual([200, n + 3]);
  });
  test("a house that has heard nothing yet only asks: no store, no minute, and always refused", () => {
    const { h, s, make } = house(true); h.due = [A];
    expect(make()).toEqual({ v: 1, store: "", n: 1, state: "on", moments: [] });
    expect(s.put(make())).toEqual({ store: "store1", n: 0, state: "off", now: NOW, holds: true, fired: [], error: "store: not this one" });
  });
});

describe("the site's clock is the only one", () => {
  for (const holds of [true, false]) for (const off of [-60, -25, -1.5, 0, 1.5, 25, 60]) {
    test(`reviews 2 and 3: the house's clock ${off} minutes off, a site that ${holds ? "holds" : "doesn't hold"} the list: each in its minute, once, and told past 2 minutes`, () => {
      const { s, h, send, run } = house(holds, off * MIN), all: Moment[] = [B, A, [m + 25, m + 40], [m + 61, m + 61], [m + 90, m + 200]];
      send("on", all);
      // Its calendar changes now and then, and halfway its clock is set right.
      run(m + 220, () => { if (minuteOf(s.now) === m + 24 || minuteOf(s.now) === m + 62) h.fresh = true; if (s.now === NOW + 60 * MIN) h.off = 0; });
      expect(s.went).toEqual(all.map((p) => [p[0], ...p]));
      expect(h.health).toEqual(Math.abs(off) > 2 ? ["clock"] : []);
    });
  }
  test("a day back or ahead on the house's clock in the middle changes nothing", () => {
    for (const holds of [true, false]) for (const jump of [-1440, 1440]) {
      const { s, h, send, run } = house(holds); send("on", [A]); run(m + 3); h.off = jump * MIN; run(m + 40);
      expect([holds, jump, s.went]).toEqual([holds, jump, [[m + 5, ...A]]]);
    }
  });
});

describe("a pair goes once, in its window", () => {
  test("review 1, 479: by its minute, until its event has begun, however long that is; one set for the start, 7 minutes after it", () => {
    for (const [p, last] of [[[m, m + 60], 59], [[m, m + 10], 9], [[m, m], 7], [[m, m + 1], 0], [[m, m + 1440], 1439]] as [Moment, number][]) {
      for (const k of [...Array.from({ length: 65 }, (_, i) => i - 2), 1438, 1439, 1440, 1441]) expect([p[1] - m, k, dueNow([p], NOW + k * MIN + 30_000, []).length]).toEqual([p[1] - m, k, k >= 0 && k <= last ? 1 : 0]);
      expect(closes(p)).toBe(p[0] === p[1] ? m + 8 : p[1]);
    }
  });
  test("reviews 1 and 2: a list replaced again and again in the minute, before the alarm rings and after it: once", () => {
    for (const holds of [true, false]) {
      const { s, send, run } = house(holds); send("on", [B, A]);
      run(m + 9, () => { if (minuteOf(s.now) >= m + 4) send(); });
      expect([holds, s.went]).toEqual([holds, [[m + 5, ...B], [m + 5, ...A]]]);
    }
  });
  test("review 2: a list that replaces another after a reminder's minute, its alarm late, brings it all the same", () => {
    const { s, h, send, run } = house(true); send("on", [B, [m + 5, m + 8], A]); s.late = h.gate = true;
    run(m + 11); expect(s.went).toEqual([]);
    h.gate = false; send(); send(); s.late = false; run(m + 30);
    expect(s.went).toEqual([[m + 11, ...B], [m + 11, ...A]]);                 // the third's event has begun
  });
  test("cold reads 1 and 2: one set for the start itself, with the alarm late: 7 minutes is still in time, 8 is not", () => {
    for (const [late, comes] of [[7, 1], [8, 0]]) {
      const { s, h, send, run } = house(true); send("on", [B]); s.late = h.gate = true; run(m + 5 + late); s.late = false; s.ring();
      expect([late, s.went.length]).toEqual([late, comes]);
    }
  });
  test("reviews 2 and 3: a second event in a minute that fired, with a start of its own, still goes; two alike are one pair", () => {
    const { s, send, run } = house(true), C: Moment = [m + 5, m + 50];
    send("on", [A]); run(m + 6); send("on", [A, A, C]); run(m + 10);
    expect(s.went).toEqual([[m + 5, ...A], [m + 6, ...C]]);
  });
  test("review 1: an event moved close goes if there is time, one cancelled or moved away does not", () => {
    for (const holds of [true, false]) {
      const { s, send, run } = house(holds), D: Moment = [m - 10, m + 9];
      send("on", [A, [m + 6, m + 40]]); run(m + 2); send("on", [D, [m + 6, m + 40]]); run(m + 4); send("on", [D]); run(m + 40);
      expect([holds, s.went]).toEqual([holds, [[m + 2, ...D]]]);
    }
  });
  test("review 3: counted in a dry run is not fired: on again inside the window, it goes, once, and the dry run counted it once", () => {
    for (const holds of [true, false]) {
      const { s, h, send, run } = house(holds); send("dry", [A]); run(m + 7, () => { if (minuteOf(s.now) === m + 6) send(); });
      expect([holds, s.went, s.counted]).toEqual([holds, [], 1]);
      send("on"); run(m + 9); send("dry"); send("on"); run(m + 40);
      expect([holds, s.went, s.counted, h.health]).toEqual([holds, [[m + 7, ...A]], 1, []]);
    }
  });
  test("a store writes down a pair before it goes, for two days: a day past its start, a device can still say it was shown", () => {
    const f = fire([A], A[0] * MIN, held({ state: "on" }));
    expect([f.due, f.held.fired]).toEqual([[A], [A]]);
    for (const [days, keeps] of [[2, 1], [2.01, 0]]) expect(take(list({ n: 9, state: "off" }), (A[0] + days * 1440) * MIN, true, f.held).held.fired.length).toBe(keeps);
  });
});

describe("a switch the site hasn't heard of", () => {
  test("review 4: off while the site can't be reached: it goes on, so home says so after 2 minutes, never says Off, and ends it once the site is off", () => {
    for (const again of [false, true]) {
      const { s, h, send, run, restart } = house(true), late: Moment = [m + 60, m + 90];
      send("on", [A, late]); run(m + 1); expect([h.unheard, switchSays(h.state, h.known)]).toEqual([[], "On"]);
      h.gate = true; if (again) restart("off"); else send("off");
      expect(switchSays(h.state, h.known)).toBe("Not off yet on your phone");
      run(m + 2); expect(h.unheard).toEqual([]);
      run(m + 30); expect([s.went, h.unheard]).toEqual([[[m + 5, ...A]], ["3: Not off yet on your phone"]]);
      h.gate = false; run(m + 100);
      expect([s.went.length, s.held.state, switchSays(h.state, h.known)]).toEqual([1, "off", "Off"]);
      expect([h.unheard.length, h.unheard[1]?.endsWith(": Off")]).toEqual([2, true]);
    }
  });
  test("review 4: an on whose answer was lost may have been taken: an off after it isn't off until the site says so", () => {
    const { s, h, send, run, restart } = house(true); send("off"); h.lost = true; send("on", [A]); h.lost = false; h.gate = true;
    restart("off"); run(m + 4); expect([s.held.state, h.disk.word, h.unheard]).toEqual(["on", "?", ["2: Not off yet on your phone"]]);
  });
  test("review 4: off already said: a site that can't be reached is no news; on and dry unheard are, in their own words", () => {
    const { h, run, send, restart } = house(true); send("off"); h.gate = true; restart("off"); run(m + 90); expect([h.unheard, switchSays("off", h.known)]).toEqual([[], "Off as far as home knows"]);
    // On and off again before the site was ever reached: only asked, so no list was there to be taken.
    restart("on"); run(m + 91); restart("off"); run(m + 98); expect(h.unheard).toEqual([]);
    send("on", [A]); run(m + 110); expect(h.unheard).toEqual(["100: Not changed yet on your phone"]);
    const sure = (word: Known["word"]) => ({ word, sure: true });
    expect([switchSays("dry", sure("on")), switchSays("dry", sure("dry")), switchSays("on", sure("off"))]).toEqual(["Not changed yet on your phone", "Dry run", "Not changed yet on your phone"]);
  });
  test("review 4: every answer says the site's own state, a refusal too", () => {
    const h = held({ n: 5, state: "on" });
    for (const [l, status, state] of [[list({ n: 6, state: "dry" }), 200, "dry"], [list({ n: 4, state: "off" }), 409, "on"], [list({ store: "x", state: "off" }), 409, "on"], [null, 400, "on"]] as const) {
      const t = take(l, NOW, true, h); expect([t.status, t.answer.state]).toEqual([status, state]);
    }
  });
});

// What must hold at every moment: while the word is "off", the store sends nothing, and no list on its way can turn it on.
function never(x: ReturnType<typeof house>, where: unknown) {
  const { s, h } = x, lands = h.flight.some((l) => l.state !== "off" && take(l, s.now, true, s.held).status === 200);
  if (h.known.word === "off" && (s.held.state !== "off" || lands)) throw new Error(`called off too soon: ${JSON.stringify(where)}`);
  if (switchSays(h.state, h.known) === "Off" && !h.known.sure) throw new Error(`Off on an old word: ${JSON.stringify(where)}`);
}
describe("the kept word, over a restart that finds only the disk", () => {
  test("review 5: the house dies at any point of any list of a change, and what it had sent lands at any time after, or never: not once is it Off too soon, and it ends as he set it", () => {
    let cases = 0, buzzing = 0;
    for (const path of [["on", "off"], ["off", "on"], ["off", "on", "off"], ["on", "off", "on"], ["dry", "on", "off"]] as State[][]) for (const dies of POINTS) for (const which of [1, 2])
      for (const lands of [-1, 0, 1, 2, 3, 99]) for (const gate of [0, 5]) for (const holds of [true, false]) {
        const x = house(holds), { s, h, turn, run, restart } = x, where = { path, dies, which, lands, gate, holds }; h.due = [A, [m + 30, m + 60]];
        const step = () => { try { turn(); } catch (e) { if (!(e instanceof Dead)) throw e; restart(h.state); } never(x, where); };
        const land = () => { for (const l of [...h.flight]) { s.put(l); never(x, where); } };
        restart(path[0]); step(); step(); never(x, where);
        for (const state of path.slice(1)) {
          // The change itself is a restart; its first list asks, its second is the one that counts.
          restart(state); h.dies = which === 1 ? dies : "";
          if (which === 2) { const { put } = s; let n = 0; s.put = (l) => { const a = put.call(s, l); if (++n === 1) h.dies = dies; return a; }; step(); s.put = put; } else step();
          if (state !== path.at(-1)) { land(); continue; }
          if (s.held.state === "on" && state === "off") buzzing++;
        }
        h.gate = gate > 0; if (lands < 0) h.then = land;
        for (let k = 0; k < 40; k++) { if (k === lands) land(); if (k === gate * 6) h.gate = false; s.now += 10_000; s.ring(); step(); }
        run(m + 20); never(x, where); cases++;
        expect([where, s.held.state, switchSays(h.state, h.known)]).toEqual([where, path.at(-1)!, path.at(-1) === "off" ? "Off" : "On"]);
      }
    expect([cases, buzzing > 0]).toEqual([1440, true]);
  });
  test("review 5: any mix of changes, deaths, late lists, lost answers, a site out of reach and a disk that takes no write: the same", () => {
    let seed = 7; let dropped = 0; const pick = (n: number) => (seed = (seed * 48271) % (2 ** 31 - 1)) % n;
    for (let round = 0; round < 60; round++) {
      const x = house(round % 2 === 0), { s, h, got, turn, restart } = x, done: string[] = []; const alive = (f: () => unknown) => { try { f(); } catch (e) { if (!(e instanceof Dead)) throw e; restart(h.state); } };
      h.due = Array.from({ length: 40 }, (_, i): Moment => [m + i * 7, m + i * 7 + 30]);
      for (let k = 0; k < 250; k++) {
        const what = pick(13); done.push(`${what}`);
        if (what < 3) restart(STATES[pick(3)]); else if (what === 3) h.dies = POINTS[pick(6)]; else if (what === 4) h.gate = !h.gate; else if (what === 5) h.lost = !h.lost;
        else if (what === 6) h.full = !h.full; else if (what === 7 && h.flight.length) s.put(h.flight[pick(h.flight.length)]); else if (what === 9) h.then = h.then ? null : () => { for (const l of h.flight.slice(-9)) { s.put(l); never(x, done.slice(-12)); } }; else if (what === 8) restart(h.state);
        else if (what === 10 && h.given.length) { const [l, a] = h.given[pick(h.given.length)]; if (l !== h.step.last) dropped++; alive(() => got(l, a)); }
        else if (what === 12) h.state = STATES[pick(3)];                    // in the same run, which the App never does
        never(x, done.slice(-12));
        s.now += 1 + pick(40_000); s.ring(); alive(turn);
        never(x, done.slice(-12));
      }
      Object.assign(h, { gate: false, lost: false, full: false, dies: "", then: null }); restart("off"); turn(); expect([s.held.state, switchSays("off", h.known), h.disk.word]).toEqual(["off", "Off", "off"]);
    }
    expect(dropped).toBeGreaterThan(50);
  });
  test("review 5: a slow on from before the restart lands between the new run's question and its off: the answer to a question never makes it Off", () => {
    const { s, h, make, send, restart } = house(true); send("off"); h.state = "on"; h.due = [A]; const slow = make(); h.known = onSend(h.known, slow); h.disk.word = h.known.word;
    restart("off"); const ask = make(), a = s.put(ask); h.known = onAnswer(h.known, ask, a);
    expect([a.state, switchSays("off", h.known)]).toEqual(["off", "Not off yet on your phone"]);
    s.put(slow); expect(s.held.state).toBe("on"); send(); expect([s.held.state, switchSays("off", h.known), s.put(slow).error]).toEqual(["off", "Off", "n: not after the last one taken"]);
  });
  test("review 5: the word that can't be written: no list goes that could turn reminders on or dry; an off goes, and the word there isn't off", () => {
    for (const [state, there] of [["on", null], ["on", "off"], ["dry", "off"]] as const) { const { s, h, send, restart } = house(true); h.disk.word = there; restart(state); h.full = true; send(state, [A]); expect([s.held.state, h.known.word, h.disk.word, h.flight.filter((l) => l.store)]).toEqual(["off", there ?? "-", there, []]); }
    const { s, h, send, restart } = house(true); send("on", [A]); h.full = true; send("off"); expect([s.held.state, h.disk.word, switchSays("off", h.known)]).toEqual(["off", "on", "Off"]);
    restart("off"); expect(switchSays("off", h.known)).toBe("Not off yet on your phone");
  });
  test("review 5: a word that is damaged, or isn't there, is not known: never off", () => {
    for (const [word, is] of [["off", "off"], ["on", "on"], ["dry", "dry"], ["?", "?"], ["-", "-"], ["", "-"], ["OFF", "-"], ["on\n", "-"], ["x", "-"], [null, "-"]] as const) expect(onStart(word)).toEqual({ word: is, sure: false });
    // A new house, or one put back without its word, over a site that is on and out of reach: nothing here says on, so it is Cain's, and ends with the site's word.
    const { s, h, run, restart } = house(true); s.held = held({ n: 5, state: "on" }); h.gate = true; restart("off"); run(m + 5);
    expect([switchSays("off", h.known), hears("off", h.known), h.disk.word]).toEqual(["Your site hasn't said off yet", "cain", null]); h.gate = false; run(m + 80); expect([s.held.state, h.unheard.length, switchSays("off", h.known)]).toEqual(["off", 2, "Off"]);
  });
  test("he is told that off isn't off yet only when something here says on: the site did, or this house sent one. Never on: a day with no answer is Cain's to know", () => {
    for (const [state, word, who] of [["off", "on", "him"], ["off", "?", "him"], ["off", "dry", "cain"], ["off", "-", "cain"], ["on", "-", "cain"], ["on", "off", "cain"], ["dry", "?", "cain"], ["dry", "on", "cain"]] as const) expect([state, word, hears(state, { word, sure: false })]).toEqual([state, word, who]);
    for (const [word, state, is] of [["-", "on", "?"], ["off", "on", "?"], ["dry", "on", "?"], ["on", "off", "?"], ["on", "dry", "?"], ["?", "off", "?"], ["?", "dry", "?"], ["-", "off", "-"], ["-", "dry", "-"], ["off", "dry", "-"], ["dry", "off", "-"], ["on", "on", "on"], ["off", "off", "off"]] as const)
      expect([word, state, onSend({ word, sure: false }, list({ state })).word]).toEqual([word, state, is]);
    for (const word of ["-", "off", "?"] as const) expect(onSend({ word, sure: false }, list({ store: "", state: "on" })).word).toBe(word);   // a list that only asks
    const { h, run, restart } = house(true); h.gate = true; restart("off"); run(m + 24 * 60); expect([hears("off", h.known), h.disk.word]).toEqual(["cain", null]);
    restart("off"); run(m + 24 * 60 + 5); expect([hears("off", h.known), h.disk.word]).toEqual(["cain", null]);
  });
  test("479: a word file that was read and is damaged, cut off or empty is no record that reminders were on: Cain is told, not he, and it is never off", () => {
    for (const word of ["", "o", "off\n", "zebra", "\0\0"]) { const { h, run, restart } = house(true); h.disk.word = word; h.gate = true; restart("off"); run(m + 5); expect([word, h.known.word, hears("off", h.known), h.disk.word]).toEqual([word, "-", "cain", "-"]); expect(switchSays("off", h.known)).toBe("Your site hasn't said off yet"); }
    const one = new LinkStep({ read: () => "", write: () => {} }, "off", 0); expect([one.known, hears("off", one.known)]).toEqual([{ word: "-", sure: false }, "cain"]);
  });
  // Turned off with the site out of reach, over each thing the disk can do. `deaf`: how many reads fail; `later`: when they stop.
  test("485: a word file that couldn't be read may say on: he is told, and nothing is written over it until it has been read; then it counts for what it says", () => {
    const never = Infinity, W = ["on", "?", "off", "dry", "zebra", ""] as const, L = { on: ["him", "on"], "?": ["him", "?"], off: [null, "off"], dry: ["cain", "dry"], zebra: ["cain", "-"], "": ["cain", "-"] } as const, left = (w: (typeof W)[number]) => (L[w][1] === "-" ? "-" : w);
    for (const [word, deaf, later, who, known, disk] of [
      [null, 0, 0, "cain", "-", null], ["zebra", 0, 0, "cain", "-", "-"], ["", 0, 0, "cain", "-", "-"],            // missing, damaged, empty: read
      [null, 1, 0, "cain", "-", null], ...W.map((w) => [w, 1, 0, ...L[w], left(w)] as const),   // unreadable once
      ...[null, ...W].map((w) => [w, never, 0, "him", "?", w] as const),         // for ever
      [null, never, 1, "cain", "-", null], ...W.map((w) => [w, never, 1, ...L[w], left(w)] as const),   // readable a minute later
    ] as const) {
      const { h, s, run, restart } = house(true), at = { word, deaf, later }; s.held = held({ n: 5, state: "on" }); Object.assign(h, { gate: true, deaf }); h.disk.word = word; restart("off");
      run(m + 1); if (later) { expect([at, h.known.word, h.disk.word, h.step.kept]).toEqual([at, "?", word, false]); h.deaf = 0; }
      run(m + 5); expect([at, h.unheard.length ? hears("off", h.known) : null, h.known, h.disk.word, h.step.kept]).toEqual([at, who, { word: known, sure: false }, disk, deaf !== never || !!later]);
      // The site is back: off is taken, and written down once the file has been read.
      h.gate = false; h.fresh = true; run(m + 6); expect([at, s.held.state, switchSays("off", h.known), h.disk.word]).toEqual([at, "off", "Off", deaf === never && !later ? word : "off"]);
    }
  });
  test("485: with a word that can't be read no on and no dry goes, the site's answers still count, and what was heard meanwhile is held with what the file says", () => {
    for (const state of ["on", "dry"] as const) {
      const { h, s, run, restart } = house(true); h.deaf = Infinity; h.disk.word = "off"; restart(state); h.due = [A]; run(m + 3); expect([state, h.flight, h.disk.word, h.step.kept]).toEqual([state, [], "off", false]);
      h.deaf = 0; h.fresh = true; run(m + 4); expect([state, s.held.state, h.disk.word, h.step.kept]).toEqual([state, state, state, true]);
    }
    // Off was taken while the file said on: written at the next step after it can be read, with no list.
    const x = house(true); x.send("on", [A]); x.h.deaf = Infinity; x.restart("off"); x.turn(); expect([x.s.held.state, x.h.known, x.h.disk.word]).toEqual(["off", { word: "off", sure: true }, "on"]);
    const sent = x.h.flight.length; x.h.deaf = 0; x.turn(); expect([x.h.flight.length - sent, x.h.disk.word, x.h.step.kept]).toEqual([0, "off", true]);
    // The file says off, but the site was heard to be on: he would hear of it, as if the file had been read first.
    const y = house(true); y.s.held = held({ n: 5, state: "on" }); y.h.disk.word = "off"; y.h.deaf = Infinity; y.restart("off"); y.h.then = () => { y.h.gate = true; }; y.turn(); expect([y.h.heard?.state, y.s.held.state]).toEqual(["on", "on"]);
    y.h.deaf = 0; y.turn(); expect([y.h.known.word, hears("off", y.h.known), y.h.disk.word]).toEqual(["?", "him", "?"]);
  });
  test("485: the word is said as kept only when the disk is known to hold it: one that landed though its write failed is written again, however it reads", () => {
    const disk = { word: "off" as string, fails: false, lands: false, writes: 0 }, h = held({ n: 5 }), one = new LinkStep({ read: () => disk.word, write: (w) => { disk.writes++; if (disk.lands || !disk.fails) disk.word = w; if (disk.fails) throw new Error("no write"); } }, "on", 0);
    const ask = one.next([], 0)!; one.answered(ask, take(ask, NOW, true, h).answer, 0); expect([one.known.word, one.kept]).toEqual(["off", true]);
    // The on's word lands though its write says it failed: the list doesn't go, and the switch goes back.
    Object.assign(disk, { fails: true, lands: true }); expect([one.next([], 1), one.known.word, disk.word, one.kept]).toEqual([null, "off", "?", false]);
    // "off" lands the same way: it reads as it should, and may still be lost with the power, so it isn't kept until a write went well.
    one.turn("off", 2); expect([disk.word, one.kept]).toEqual(["off", false]); one.turn("off", 3); expect([disk.word, one.kept]).toEqual(["off", false]);
    disk.lands = false; expect([one.next([], 3)?.state, one.kept]).toEqual(["off", false]);     // off goes all the same
    disk.fails = false; one.turn("off", 4); expect([disk.word, one.kept]).toEqual(["off", true]); const n = disk.writes; one.turn("off", 5); expect([one.next([], 5)?.state, disk.writes]).toEqual(["off", n]);
  });
  test("485: a file that can be read again while an off is on its way is read when its answer comes, and written then", () => {
    const disk = { word: "on" as string, deaf: true }, h = held({ n: 5, state: "on" }), one = new LinkStep({ read: () => { if (disk.deaf) throw new Error("no read"); return disk.word; }, write: (w) => { disk.word = w; } }, "off", 0);
    const ask = one.next([], 0)!; one.answered(ask, take(ask, NOW, true, h).answer, 0); const l = one.next([], 1)!, late = one.next([], 1)!; expect([disk.word, one.kept]).toEqual(["on", false]);
    disk.deaf = false; expect([one.answered(l, take(l, NOW, true, h).answer, 2), disk.word, one.kept]).toEqual([false, "on", false]);     // another went since: nothing of it counts
    expect([one.answered(late, take(late, NOW, true, h).answer, 2), disk.word, one.kept, one.known]).toEqual([true, "off", true, { word: "off", sure: true }]);
  });
  test("485: a list that couldn't go is no try: after any number of them the next has the number it would have had, and goes", () => {
    for (const fails of [1, 998, 5000]) for (const how of ["full", "deaf"]) {
      const h = held({ n: NOW + 9e6 }), disk = { word: "off" as string, bad: how === "deaf" }, no = () => { if (disk.bad) throw new Error(how); };
      const one = new LinkStep({ read: () => { if (how === "deaf") no(); return disk.word; }, write: (w) => { no(); disk.word = w; } }, "on", 0); one.heard = { ...take(null, NOW, true, h).answer, read: 0 };
      disk.bad = true; for (let i = 0; i < fails; i++) expect(one.next([], i)).toBeNull(); expect([how, one.tries]).toEqual([how, 0]);
      disk.bad = false; const l = one.next([], fails)!; expect([how, fails, l.store, l.n, one.tries, one.kept]).toEqual([how, fails, "store1", NOW + 9e6 + 1000, 1, true]); expect(take(l, NOW, true, h).status).toBe(200);
    }
  });
  test("479: the days say reminders are on whenever the site may send one: also before its answer, and after a restart", () => {
    for (const [word, sure, is] of [["on", true, true], ["on", false, true], ["?", false, true], ["off", true, false], ["off", false, false], ["dry", true, false], ["-", false, false]] as const) expect([word, sure, remindOf({ word, sure })]).toEqual([word, sure, is]);
  });
  test("479: a list whose word can't be kept was never made: not its number, nor its place as the last, nor a try; and it is said as not kept", () => {
    const h = house(true); h.send("off"); const one = h.h.step, n = one.heard!.n, last = one.last, tries = one.tries; h.h.full = true; one.turn("on", 0);
    for (let i = 1; i <= 3; i++) expect([one.next([], 1), one.heard!.n, one.last, one.tries, one.kept]).toEqual([null, n, last, tries, false]);
    h.h.full = false; expect([one.next([], 1)!.n > n, one.kept]).toEqual([true, true]);
    // The answer's word can't be written: known here, and said as not kept.
    const o = house(true); o.send("on"); const two = new LinkStep({ read: () => "?", write: () => { throw new Error("no write"); } }, "off", 0);
    const ask = two.next([], 0)!; two.answered(ask, o.s.put(ask), 0); const off = two.next([], 0)!; expect([two.answered(off, o.s.put(off), 0), two.says(), two.kept]).toEqual([true, "Off", false]);
  });
  test("review 5: what each answer makes of the word", () => {
    const say = (state: State, more: Partial<Answer> = {}): Answer => ({ store: "store1", n: 9, state, now: NOW, holds: true, fired: [], ...more }), no = { error: "n: not after the last one taken" };
    for (const [word, l, a, is, sure] of [["?", list({ state: "off" }), say("off"), "off", true], ["?", list({ state: "off" }), say("off", no), "?", false], ["?", list({ state: "on" }), say("off", no), "?", false], ["?", list({ store: "", state: "off" }), say("off", no), "?", false],
      ["off", list({ store: "", state: "off" }), say("on", no), "?", false], ["off", list({ store: "", state: "off" }), say("off", no), "off", false], ["on", list({ store: "", state: "on" }), say("off", no), "?", false], ["?", list(), say("on"), "on", true],
      ["-", list({ store: "", state: "off" }), say("off", no), "-", false], ["-", list({ store: "", state: "off" }), say("on", no), "?", false], ["-", list({ store: "", state: "off" }), say("dry", no), "-", false], ["-", list({ state: "off" }), say("off"), "off", true],
      ["off", list({ store: "", state: "off" }), say("dry", no), "-", false], ["dry", list({ store: "", state: "off" }), say("off", no), "-", false]] as const)
      expect(onAnswer({ word, sure: false }, l, a)).toEqual({ word: is, sure });
  });
});

describe("cold read 3", () => {
  test("a push the service refused isn't tried again once the site is off, or dry, or the pair is closed", () => {
    for (const holds of [true, false]) for (const state of ["off", "dry", "on"] as const) {
      const { s, h, send, run } = house(holds); send("on", [A]); s.refuses = 2; run(m + 7); expect([s.went, s.refuses, s.again.length]).toEqual([[], 0, 1]);
      send(state); if (state === "off") expect([s.held.state, switchSays(h.state, h.known)]).toEqual(["off", "Off"]);
      run(m + 40); expect([holds, state, s.went]).toEqual([holds, state, state === "on" ? [[m + 11, ...A]] : []]);
    }
    const close: Moment = [m + 5, m + 8], { s, send, run } = house(true); send("on", [close]); s.refuses = 2; run(m + 40); expect([s.went, s.refuses]).toEqual([[], 0]);
    for (const state of STATES) for (const [k, may] of [[4, true], [5, true], [34, true], [35, false]] as const) expect(mayPush(held({ state }), A, m + k)).toBe(state === "on" && may);
  });
  // Two runs, the first's lists still on their way when the second's is taken. "Ahead": the store's number is past its clock.
  test("a restart outnumbers what the run before it still has on its way: of 24 orders, an off is never undone; an on is, in 6, and only while the store is ahead", () => {
    const undone: Record<string, number> = {}; let orders = 0;
    for (const ahead of [false, true]) for (const [first, second] of [["on", "off"], ["off", "on"]] as State[][]) for (const tries of [1, 2, 3]) for (const answered of [0, 1]) for (const restart of [3001, 10_000]) {
      let now = NOW, h = held({ n: ahead ? NOW + 9e6 : NOW - MIN, state: second });
      const begin = () => ({ heard: { ...take(list({ store: "" }), now, true, h).answer, read: now } as Heard, last: null as Moments | null });
      const next = (run: ReturnType<typeof begin>, state: State) => (run.last = makeList(state, [], run.heard, now, run.last, 0));
      const one = begin(), late: Moments[] = [];
      for (let i = 0; i < answered + tries; i++, now += 5) { const l = next(one, first); if (i < answered) h = take(l, now, true, h).held; else late.push(l); }
      now += restart; const two = begin(), t = take(next(two, second), now, true, h); h = t.held; expect(t.status).toBe(200);
      for (const l of late) h = take(l, now, true, h).held;
      const k = `${ahead ? "ahead" : "normal"}, ${second} undone`; undone[k] = (undone[k] ?? 0) + (h.state === second ? 0 : 1); if (ahead) orders++;
    }
    expect([orders, undone]).toEqual([24, { "normal, off undone": 0, "normal, on undone": 0, "ahead, off undone": 0, "ahead, on undone": 6 }]);
  });
  test("what those 6 cost: a late off lands at any time after the on: no reminder is dropped, none comes twice, and each comes in its own minute", () => {
    const all: Moment[] = [[m + 5, m + 35], [m + 12, m + 12], [m + 20, m + 21], [m + 31, m + 40]], lags = new Map<number, number>();
    for (const holds of [true, false]) for (let one = 0; one <= 240; one += 5) for (const two of [one, one + 6, one + 60, 999]) {
      const { s, h, send, run, restart } = house(holds); s.held = held({ n: NOW + 9e8, state: "on" }); h.disk = { word: "on" }; h.due = all;
      restart("off"); h.dies = ""; h.gate = true; const seen = h.flight.length; h.gate = false;
      // The first run: it asks, and two of its offs leave and don't land.
      h.heard = { ...s.put(list({ store: "" })), read: s.now - NOW + 4321.5 }; const make = () => (h.step.last = makeList("off", [], h.heard, 0, h.step.last, 0)); const late = [make(), make()]; expect(seen).toBe(0);
      s.now += 10_000; restart("on"); send("on", all); expect(s.held.state).toBe("on");
      let k = 0; run(m + 60, () => { if (k === one) s.put(late[0]); if (k === two) s.put(late[1]); k++; });
      expect([holds, one, two, s.went.map(([, ...p]) => p)]).toEqual([holds, one, two, all]);
      for (const [at, p] of s.went) lags.set(at - p, (lags.get(at - p) ?? 0) + 1);
    }
    expect([...lags]).toEqual([[0, 1568]]);
  });
  test("numberFor: past what was heard by more the less it lets go, or the clock; after a run's first, one more", () => {
    const h = (n: number) => ({ ...take(null, NOW, true, held({ n })).answer, read: 0 });
    expect(STATES.map((s) => numberFor(s, h(NOW + 9e6), 0, null, 0)! - NOW - 9e6)).toEqual([3000, 2000, 1000]);
    expect(STATES.map((s) => [numberFor(s, h(5), 0, null, 0), numberFor(s, h(NOW + 7), 0, list(), 0), numberFor(s, h(TOP - 9), 0, null, 0)])).toEqual(STATES.map(() => [NOW, NOW + 8, TOP]));
    expect(numberFor("off", h(NOW + 7), 0, list({ store: "" }), 0)).toBe(NOW + 3007);
  });
  test("a list for no store is refused by any store, and no store or answer has an empty id", () => {
    for (const state of STATES) expect(take(list({ store: "", n: 9, state }), NOW, true, { ...held(), store: "" })).toMatchObject({ status: 409, keep: null, due: [], answer: { error: "store: not this one" } });
    expect(() => newStore("")).toThrow();
    const { s, make } = house(true); expect(isAnswer({ ...s.put(make()), store: "" })).toBe(false);
  });
  test("the word is written when it isn't what the disk has, whatever the house remembers", () => {
    for (const [word, disk, is] of [["off", "off", null], ["?", "?", null], ["?", "off", "?"], ["off", null, "off"], ["on", "?", "on"], ["off", "off\n", "off"], ["-", null, null], ["-", "-", null], ["-", "x", "-"], ["-", "off", "-"], ["?", null, "?"]] as const) expect(toWrite({ word, sure: true }, disk)).toBe(is);
    // Another house's on is heard and can't be written: it is remembered as "?", which the disk doesn't have. The next on has to write it, or not go.
    const { s, h, send, turn, restart } = house(true); send("off"); s.put(list({ n: s.held.n + 9, state: "on" })); s.put = ((put) => (l: unknown) => { const a = put.call(s, l); return { ...a, error: a.error ?? "n: not after the last one taken" }; })(s.put); h.full = true;
    try { turn(); h.fresh = true; turn(); } catch { /* it goes round: each is refused */ }
    expect([h.known.word, h.disk.word]).toEqual(["?", "off"]); const sent = h.flight.length;
    h.full = false; h.gate = true; send("on", [A]); expect([h.flight.length - sent, h.disk.word]).toEqual([1, "?"]);
    restart("off"); expect(switchSays("off", h.known)).toBe("Not off yet on your phone");
  });
  test("an answer to a list given up on is dropped whole, once another has gone: not the word, nor what was heard", () => {
    const { s, h, got, send } = house(true); send("on", [A]); h.lost = true; send("off"); const [late] = h.given; h.lost = false; send("on");
    const before = [structuredClone(h.known), h.heard!.n, h.disk.word]; expect([late[1].state, late[1].error, s.held.state]).toEqual(["off", undefined, "on"]);
    expect(got(...late)).toBe(false); expect([h.known, h.heard!.n, h.disk.word]).toEqual([before[0], before[1], before[2]]);
  });
});

describe("the step's limits", () => {
  const due = [{ at: m + 5, end: m + 35 }], step = (state: State, t = 0, word: string | null = "off") => { const disk = { word, full: false }; return { disk, step: new LinkStep({ read: () => disk.word, write: (w) => { if (disk.full) throw new Error("no write"); disk.word = w; } }, state, t) }; };
  // Two runs at one site. The first is on and gets no answer for `tries` tries, `every` ms apart, by a steady clock that
  // runs `fast` times too fast; the second is off, and what the first sent lands after it.
  const late = (tries: number, every: number, fast: number, ahead: number) => {
    let h = held({ n: NOW + ahead }), now = NOW; const one = step("on").step, sent: Moments[] = [], t = () => (now - NOW) * fast;
    one.answered(one.next(due, 0)!, take(null, now, true, h).answer, 0);
    for (let i = 0; i < tries; i++, now += every) { const l = one.next(due, t()); if (l?.store) sent.push(l); }
    now += 3000 - every; const { step: two } = step("off", 0, "?"), ask = two.next([], 0)!; two.answered(ask, take(ask, now, true, h).answer, 0);
    const off = two.next([], 0)!; const taken = take(off, now, true, h); h = taken.held; expect([taken.status, two.answered(off, taken.answer, 0), two.says()]).toEqual([200, true, "Off"]);
    for (const l of sent) h = take(l, now, true, h).held;
    return { state: h.state, sent: sent.length, one };
  };
  test("however long an on gets no answer, it can't outlast the next run's off: 16 hours and more, a store far ahead, a clock that runs fast", () => {
    for (const ahead of [-MIN, 9e6, 9e8]) for (const fast of [1, 1.0005]) for (const [tries, every] of [[5, 15_000], [998, 15_000], [2500, 15_000], [2500, 1000], [4000, 15_000], [300, 5 * MIN], [4000, 5 * MIN]]) {
      const { state, one } = late(tries, every, fast, ahead); expect([ahead, fast, tries, every, state]).toEqual([ahead, fast, tries, every, "off"]); expect(one.known.word).toBe("?");
    }
  });
  test("at the limit an on or a dry only asks, and its word stays not known; an off goes at every try; an answer opens it again", () => {
    for (const [state, every, max] of [["on", 1000, 999], ["dry", 1000, 999], ["on", 5 * MIN, 18], ["off", 1000, Infinity], ["off", 5 * MIN, Infinity]] as const) {
      let h = held({ n: NOW + 9e6 }), now = NOW; const { step: one } = step(state), ask = one.next(due, 0)!; one.answered(ask, take(ask, now, true, h).answer, 0);
      const went = Array.from({ length: 1500 }, (_, i) => { now = NOW + i * every; return one.next(due, i * every)!.store !== ""; });
      expect([state, every, went.filter(Boolean).length, went.lastIndexOf(true)]).toEqual([state, every, Math.min(max, 1500), Math.min(max, 1500) - 1]); expect(one.known.word).toBe({ off: "off", dry: "-", on: "?" }[state]);
      const t = now - NOW, l = one.next(due, t)!; if (state === "off") continue;
      expect([l.store, l.moments]).toEqual(["", []]); expect(one.answered(l, take(l, now, true, h).answer, t)).toBe(true); expect(one.known.word).toBe(state === "on" ? "?" : "-");
      const next = one.next(due, t)!, taken = take(next, now, true, h); h = taken.held; expect([next.store, taken.status, h.state, one.answered(next, taken.answer, t), one.known]).toEqual(["store1", 200, state, true, { word: state, sure: true }]);
    }
  });
  test("restarts one after another, however fast: an off is never undone, and only those under 2 seconds apart leave the store ahead", () => {
    for (const [apart, ahead] of [[200, true], [1000, true], [2000, false], [3001, false], [10_000, false]] as const) {
      let h = held({ n: NOW }), now = NOW; const flight: Moments[] = [];
      for (let k = 0; k < 200; k++, now += apart) {
        const state = k % 2 ? "off" : "on", { step: one } = step(state, 0, "?"), ask = one.next(due, 0)!; one.answered(ask, take(ask, now, true, h).answer, 0);
        const l = one.next(due, 0)!, t = take(l, now, true, h); h = t.held; flight.push(l); if (state === "on") continue;
        expect([apart, k, t.status, one.answered(l, t.answer, 0), one.says()]).toEqual([apart, k, 200, true, "Off"]); for (const old of flight) h = take(old, now, true, h).held; expect([apart, k, h.state]).toEqual([apart, k, "off"]);
      }
      expect([apart, h.n > now + 3000]).toEqual([apart, ahead]);
    }
  });
  test("a late answer is told by its list's own number, not by what the list says; an answer for another store's, or an older one, touches nothing", () => {
    const h = held({ n: 5 }), { step: one, disk } = step("on"), a1 = one.next(due, 0)!, a2 = one.next(due, 10)!, said = take(a1, NOW, true, h).answer;
    // Two questions on their way are the same list: the late answer to the first isn't the second's, and opens no limit.
    expect(a1).toEqual(a2); expect([one.answered(a1, said, 9e6), one.heard, one.tries]).toEqual([false, null, 2]); expect(one.answered(a2, said, 20)).toBe(true);
    const first = one.next(due, 10)!, second = one.next(due, 20)!; const now = () => ({ known: one.known, heard: one.heard, tries: one.tries, word: disk.word }), before = structuredClone(now());
    for (const l of [first, a1, a2, { ...second }, { ...second, moments: second.moments.map(([at, start]): Moment => [at + 1, start]) }]) expect(one.answered(l, take(second, NOW, true, h).answer, 30)).toBe(false);
    expect(now()).toEqual(before); expect(Object.keys(second).sort()).toEqual(["moments", "n", "state", "store", "v"]);   // its own number never leaves
    expect(one.answered(second, take(second, NOW, true, h).answer, 30)).toBe(true); expect([one.says(), one.tries, disk.word]).toEqual(["On", 0, "on"]);
  });
  test("a try is made for the store last heard: after another store answers, none is for the one before", () => {
    const { step: one } = step("on"), a = take(null, NOW, true, held({ n: NOW + 9e6 })).answer, b = { ...a, store: "store2", n: 0 };
    one.answered(one.next(due, 0)!, a, 0); expect(one.next(due, 1)!.store).toBe("store1"); const l = one.next(due, 2)!; one.answered(l, { ...b, error: "store: not this one" }, 2);
    for (let i = 0; i < 5; i++) { const x = one.next(due, 3 + i)!; expect([x.store, x.n]).toEqual(["store2", NOW + 1 + i]); }
  });
  test("what isn't heard counts from the change or the start, not from each turn; an off goes with a disk that can't be written, an on doesn't", () => {
    const { step: one, disk } = step("on", 100); expect([one.turn("on", 5000), one.since]).toEqual([false, 100]); expect([one.turn("off", 7000), one.since, one.state]).toEqual([true, 7000, "off"]);
    expect([one.unheard(7000 + 2 * MIN)]).toEqual([false]); one.turn("on", 8000); expect([one.unheard(8000 + 2 * MIN - 1), one.unheard(8000 + 2 * MIN)]).toEqual([false, true]);
    const h = held({ n: 5 }); one.answered(one.next(due, 8000)!, take(null, NOW, true, h).answer, 8000); disk.full = true;
    expect([one.next(due, 8000), one.known.word, one.tries]).toEqual([null, "off", 0]); one.turn("off", 9000); expect(one.next(due, 9000)!.state).toBe("off");
  });
});

describe("no answer, and a site that holds nothing", () => {
  test("review 4: a site that holds the list is asked half a minute after each pair too: its alarm failed, or its store was emptied, and the pair still goes, once", () => {
    for (const how of ["fine", "late", "empty"]) {
      const { s, send, run } = house(true); send("on", [A]); run(m + 4); const sent = s.answers.length;
      if (how === "late") s.late = true; if (how === "empty") s.empty();
      run(m + 40); expect([how, s.went, s.answers.length - sent]).toEqual([how, [[m + 5, ...A]], how === "empty" ? 2 : 1]);
    }
  });
  test("a site that holds the list has half a minute for its own alarm before it is asked; one that doesn't is asked at once, and neither for one that fired", () => {
    const h = (fired: Moment[]): Heard => ({ ...take(null, NOW, true, held()).answer, fired, read: 0 }), due = [{ at: m, end: m + 1 }];
    for (const [holds, ms, asks] of [[true, 0, false], [true, 29_999, false], [true, 30_000, true], [true, 59_999, true], [false, 0, true], [false, -1, false]] as const) {
      expect([holds, ms, waiting(due, h([]), holds, NOW + ms)]).toEqual([holds, ms, asks]); expect(waiting(due, h([[m, m + 1]]), holds, NOW + ms)).toBe(false);
    }
  });
  test("review 3: a site that holds nothing gets the list each minute until it says the pair fired; it keeps none of it", () => {
    const { s, send, run } = house(false); send("on", [A, [m + 50, m + 90]]);
    expect(s.kept).toEqual([]); const first = s.answers.length;
    run(m + 49); expect([s.went, s.answers.length - first, s.kept]).toEqual([[[m + 5, ...A]], 1, []]);
    s.down = true; run(m + 58); s.down = false; run(m + 60);
    expect(s.went.slice(1)).toEqual([[m + 58, m + 50, m + 90]]);
  });
  test("review 3: and until its window closes, no longer", () => {
    const { s, h, send, run } = house(false); send("on", [A]); s.down = true; run(A[1]); s.down = false; h.fresh = false; const sent = s.answers.length;
    run(m + 40); expect([s.went, s.answers.length]).toEqual([[], sent]);
  });
  test("review 2, cold read 2: answers that are lost cost nothing: one is made after another, and what was taken goes once", () => {
    for (const holds of [true, false]) {
      const { s, h, send, run } = house(holds); send("on", [A]); h.lost = true; run(m + 7); h.lost = false; run(m + 40);
      expect([holds, s.went, s.answers.includes(400)]).toEqual([holds, [[m + 5, ...A]], false]);
      h.lost = true; send("off"); h.lost = false; run(m + 41); expect([s.held.state, h.heard!.n >= s.held.n]).toEqual(["off", true]);
    }
  });
  test("review 2: a site that was away brings what still has time", () => {
    for (const holds of [true, false]) {
      const { s, send, run } = house(holds); send("on", [[m + 4, m + 60], [m + 20, m + 24], A, [m + 20, m + 60]].sort((x, y) => x[0] - y[0] || x[1] - y[1]) as Moment[]);
      s.down = true; run(m + 25); s.down = false; run(m + 70);
      expect([holds, s.went]).toEqual([holds, [[m + 25, m + 4, m + 60], [m + 25, ...A], [m + 25, m + 20, m + 60]]]);
    }
  });
  test("479: a minute long past when it is first listed goes at once, once, and the site says it went for as long as it is of use", () => {
    for (const holds of [true, false]) {
      const { s, h, send, run } = house(holds), P: Moment = [m - 600, m + 120]; send("on", [P]); run(m + 119);
      expect([holds, s.went, h.heard!.fired]).toEqual([holds, [[m, ...P]], [P]]); expect(s.answers.length).toBeLessThan(6);
      s.now = (m + 120) * MIN; send(); expect(h.heard!.fired).toEqual([]);
    }
  });
});

test("the site's answer on what no phone has confirmed: every field right, or it is none", () => {
  const row = { at: m, end: m + 30, from: m + 1 }, good = { v: 1, now: NOW, open: [row, { ...row, end: m + 1, from: m }], ended: 0 };
  for (const d of [good, { ...good, open: [], ended: 3 }]) expect(isUnconfirmed(d)).toBe(true);
  for (const d of [null, [], {}, { ...good, v: 2 }, { ...good, now: "1" }, { ...good, now: 0 }, { ...good, ended: -1 }, { ...good, ended: undefined }, { ...good, open: null }, { ...good, open: [null] },
    ...[{ at: 0 }, { end: m }, { end: m + 0.5 }, { from: m - 1 }, { from: undefined }].map((x) => ({ ...good, open: [row, { ...row, ...x }] }))]) expect([d, isUnconfirmed(d)]).toEqual([d, false]);
});
