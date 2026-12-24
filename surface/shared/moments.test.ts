// The reminders contract (moments.ts), run over the made-up vectors both builders share (__tests__/moments-vectors.json):
// the house's tests run the same file, so the link and the Worker can't come to disagree about a list.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Parcel, parcelBytes } from "./calendar";
import { canonical } from "./canonical";
import { acceptable, AGAIN_MIN, begun, dueNow, type Held, makeList, minuteOf, type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_MAX, momentsBytes, momentsOf, momentsProblem, shownProblem, taken, toKeep } from "./moments";

const text = readFileSync(join(import.meta.dir, "__tests__", "moments-vectors.json"), "utf8");
// "Jan 5 14:05" in the file is that minute of 2001, in UTC, as minutes since 1970.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const V = JSON.parse(text, (_, v) => {
  const t = typeof v === "string" && /^([A-Z][a-z]{2}) (\d+) (\d\d):(\d\d)$/.exec(v);
  return t ? minuteOf(Date.UTC(2001, MONTHS.indexOf(t[1]), +t[2], +t[3], +t[4])) : v;
}) as {
  year: number; good: { says: string; list: Moments }[]; bad: { says: string; list: unknown }[];
  take: { says: string; key?: string; list: Partial<Moments>; held: { n: number; state: Moments["state"]; key?: string; past?: string[] } | null; status: number | null }[];
  due: { says: string; moments: Moment[]; now: number; fired: Moment[]; due: Moment[] }[];
  made: { says: string; now: number; due: Moment[]; moments: Moment[] }[]; fired: { says: string; now: number; fired: Moment[]; keeps: Moment[] }[];
  keep: { says: string; hold: boolean; now: number; moments: Moment[]; keeps: Moment[] }[];
  signed: { list: Moments; key_id: string; starts_with: string }; shown: { fired: Moment[]; good: unknown[]; bad: { says: string; word: unknown }[] };
};
const TOP = Number.MAX_SAFE_INTEGER, MIN = 60_000, NOW = Date.UTC(V.year, 0, 5, 14), m = minuteOf(NOW);
const K = "first", signed = (list: unknown, key_id = K) => ({ list, key_id });
const as = (list: Partial<Moments>): Moments => ({ v: 1, n: 1, state: "on", moments: [], ...list });

test("the file is read: every kind has its vectors, and the outside check can show them (no long run of digits, no dashed date)", () => {
  expect([V.good, V.bad, V.take, V.due, V.made, V.fired, V.keep].map((l) => l.length)).toEqual([6, 19, 23, 8, 5, 1, 2]);
  expect(V.good[0].list.moments[0]).toEqual([m + 5, m + 35]);
  expect(text).not.toMatch(/\d{5}|\d{4}-\d/);
});
test("each good list passes; each bad one is named by its field and place, and is never acceptable", () => {
  for (const g of V.good) expect([g.says, momentsProblem(g.list), acceptable(signed(g.list), NOW, null)]).toEqual([g.says, null, null]);
  for (const [i, b] of V.bad.entries()) {
    expect([i, momentsProblem(b.list)?.startsWith(b.says)]).toEqual([i, true]);
    expect([i, acceptable(signed(b.list), NOW, null)?.status]).toEqual([i, 400]);
  }
});
test("which list is newer is its number's to say, never a clock's; off wins a tie; a refusal says the number to go past", () => {
  for (const t of V.take) {
    const held = t.held && { key: K, past: [], ...t.held, fired: [] }, no = acceptable(signed(as(t.list), t.key), NOW, held);
    expect([t.says, no?.status ?? null, no?.n]).toEqual([t.says, t.status, t.status === 409 ? t.held?.n : undefined]);
    // With no reminder in it, it is the same answer by any clock.
    if (!t.list.moments) for (const ms of [0, NOW - 9e9, NOW + 9e11]) expect([t.says, acceptable(signed(as(t.list), t.key), ms, held)?.status ?? null]).toEqual([t.says, t.status]);
  }
});
test("a pair fires once, on time or a little late, and never once its event has begun", () => {
  for (const d of V.due) expect([d.says, dueNow(d.moments, d.now * MIN + 3000, d.fired)]).toEqual([d.says, d.due]);
});
test("a list as the link makes it: whole, in order, the late window along, and always one that passes", () => {
  for (const x of V.made) {
    const moments = momentsOf(x.due.map(([at, start]) => ({ at, start })), x.now * MIN);
    expect([x.says, moments]).toEqual([x.says, x.moments]);
    expect([x.says, acceptable(signed(as({ moments })), x.now * MIN, null)]).toEqual([x.says, null]);
  }
});
test("what is kept: the number and the state after off too, the fired pairs for two days, and no more of a list than the site holds", () => {
  for (const f of V.fired) expect([f.says, taken(signed(as({ n: 9, state: "off" }), "second"), f.now * MIN, { n: 8, state: "on", fired: f.fired, key: K, past: [] })]).toEqual([f.says, { n: 9, state: "off", fired: f.keeps, key: "second", past: [K] }]);
  expect(taken(signed(as({})), NOW, null)).toEqual({ n: 1, state: "on", fired: [], key: K, past: [] });
  expect(taken(signed(as({ n: 2 })), NOW, { n: 1, state: "on", fired: [], key: K, past: [] })).toEqual({ n: 2, state: "on", fired: [], key: K, past: [] });
  for (const k of V.keep) expect([k.says, toKeep(k.moments, k.now * MIN, k.hold)]).toEqual([k.says, k.keeps]);
});
test("the next number is past the last and never below the link's own clock; the very top is for off alone, and off always gets through", () => {
  expect([makeList("on", [], 0, NOW).n, makeList("on", [], NOW + 5, NOW).n, makeList("off", [], TOP - 1, NOW).n, makeList("off", [], TOP, NOW).n]).toEqual([NOW, NOW + 6, TOP, TOP]);
  const held: Held = { n: TOP - 1, state: "on", fired: [], key: K, past: [] };
  for (const state of ["on", "dry"] as const) expect(acceptable(signed(as({ n: TOP, state })), NOW, held)).toEqual({ status: 400, error: "n: the last number there is, kept for off" });
  for (const h of [held, { ...held, n: TOP }]) expect(acceptable(signed(as({ n: TOP, state: "off" })), NOW, h)).toBeNull();
  expect(acceptable(signed(as({})), NOW, { ...held, n: TOP })?.status).toBe(409);
  expect(acceptable(signed(as({}), "second"), NOW, { ...held, n: TOP })).toBeNull();          // and a new key starts clean
});
test("a list holds minutes and nothing else: any other field is refused, never kept", () => {
  for (const more of ["title", "k", "tz", "place", "kind"]) expect(momentsProblem({ ...V.good[0].list, [more]: "x" })).toStartWith("not exactly");
  expect(momentsProblem({ ...as({}), moments: [[m, m, "Dentist"]] })).toStartWith("moments[0]: not a pair");
});
test("no signature of the same key passes for another kind: the snapshot's, the calendar's, a list's", () => {
  const read = (b: Uint8Array) => new TextDecoder().decode(b);
  expect(read(momentsBytes(V.signed.list, V.signed.key_id))).toStartWith(V.signed.starts_with);
  const starts = [V.signed.starts_with, read(parcelBytes({} as Parcel, V.signed.key_id)).split("\n")[0], canonical({ key_id: V.signed.key_id })[0]];
  for (const [i, a] of starts.entries()) for (const [j, b] of starts.entries()) if (i !== j) expect([a, b, a.startsWith(b)]).toEqual([a, b, false]);
});
test("the fullest list fits an upload; a pair more is refused, and never made", () => {
  const full = (n: number): Moments => as({ n: TOP - 1, moments: Array.from({ length: n }, (_, i): Moment => [m + i * 20, m + i * 20 + 24 * 60]) });
  expect(momentsProblem(full(MOMENTS_MAX))).toBeNull();
  expect(JSON.stringify({ list: full(MOMENTS_MAX), key_id: V.signed.key_id, sig: "x".repeat(88) }).length).toBeLessThan(MOMENTS_BYTES_MAX);
  expect(momentsProblem(full(MOMENTS_MAX + 1))).toBe("moments: not at most 400");
  expect(momentsOf(full(MOMENTS_MAX + 1).moments.map(([at, start]) => ({ at, start })), NOW).length).toBe(MOMENTS_MAX);
});
test("a device's word that it showed one: a minute that fired, whether it was late, and no device", () => {
  for (const w of V.shown.good) expect(shownProblem(w, V.shown.fired)).toBeNull();
  for (const b of V.shown.bad) expect(shownProblem(b.word, V.shown.fired)).toStartWith(b.says);
});

// The smallest link and site that keep to the contract, each with its own clock, for the faults the reviews found.
function halves(hold: boolean, ahead = 0) {
  const w = { now: NOW, held: null as Held | null, list: [] as Moment[], went: [] as [number, Moment][] };
  const ring = () => { if (w.held?.state === "off" || !w.held) return; for (const p of dueNow(w.list, w.now, w.held.fired)) { w.held.fired.push(p); w.went.push([minuteOf(w.now), p]); } };
  const put = (list: Moments) => { const no = acceptable(signed(list), w.now, w.held); if (!no) { w.held = taken(signed(list), w.now, w.held); w.list = toKeep(list.moments, w.now, hold); } return no; };
  // What is true at home, and the number it wrote down last.
  const home = { state: "off" as Moments["state"], due: [] as Moment[], n: 0 };
  // One try: what is true and the number are read in one step, so no list says what was true before a newer number.
  const make = () => { const list = makeList(home.state, home.due.map(([at, start]) => ({ at, start })), home.n, w.now + ahead); home.n = list.n; return list; };
  // The answer to a try. Refused as old: that list is done with, and a new one is made of what is true by now.
  const answer = (no: ReturnType<typeof put>): ReturnType<typeof put> => { if (no?.status !== 409) return no; home.n = Math.max(home.n, no.n!); return answer(put(make())); };
  const send = (state: Moments["state"], due: Moment[]) => { Object.assign(home, { state, due }); return answer(put(make())); };
  return { w, home, put, make, answer, send, ring };
}
const A: Moment = [m + 1, m + 31], B: Moment = [m + 1, m + 1];
test("1: a link ahead of the site or behind it: a reminder goes in its own minute by the site's clock, once, also one set for the start itself", () => {
  for (const hold of [true, false]) for (const ahead of [90, 19 * 60, -90]) for (const p of [A, B]) {
    const { w, send, ring } = halves(hold, ahead * 1000);
    for (; w.now < NOW + 25 * MIN; w.now += 10_000) { if ((w.now - NOW) % MIN === 0) send("on", [p]); ring(); }
    expect([hold, ahead, w.went]).toEqual([hold, ahead, [[p[0], p]]]);
  }
});
test("2: on, off and the old on again in one second: nothing goes; a link that lost its number is taken all the same", () => {
  const { w, home, put, make, send, ring } = halves(true);
  Object.assign(home, { state: "on", due: [A] }); const on = make(); put(on);
  const late = make();                                                       // sent, and never answered: the next is past it
  expect(send("off", [])).toBeNull();
  for (const old of [on, late]) expect(put(old)).toEqual({ status: 409, error: "n: not after the last one taken", n: w.held!.n });
  home.n = 0; expect(send("off", [])).toBeNull();
  w.now += 2 * MIN; ring();
  expect([w.went, w.held?.state]).toEqual([[], "off"]);
});
test("3: a list replaced after a reminder's minute and before the alarm rang brings it still, and only once, also one set for the start", () => {
  const { w, send, ring } = halves(true), C: Moment = [m + 1, m + 6];
  send("on", [B, C, A]); w.now += 6 * MIN; send("on", [B, C, A]); send("on", [B, C, A]); ring(); send("on", [B, C, A]); ring();
  expect(w.went).toEqual([[m + 6, B], [m + 6, A]]);                           // C's event has begun
  for (const [after, comes] of [[7, 1], [8, 0]]) { const late = halves(true); late.send("on", [B]); late.w.now = (B[1] + after) * MIN; late.ring(); expect([after, late.w.went.length]).toEqual([after, comes]); }
});
test("4: a list from a clock gone wrong holds up none after it, off least of all; one far ahead changes nothing", () => {
  const { w, home, put, make, send, ring } = halves(true), wrong = halves(true, 30 * 24 * 60 * MIN);
  Object.assign(home, { state: "on", due: [A] }); put({ ...make(), n: NOW + 30 * 24 * 60 * MIN });
  expect(send("off", [])).toBeNull(); w.now += 2 * MIN; ring();
  expect([w.went, w.held?.state]).toEqual([[], "off"]);
  expect(wrong.send("on", [[m + 30 * 24 * 60 + 5, m + 30 * 24 * 60 + 35]])).toEqual({ status: 400, error: "moments: more than 8 days ahead" });
  expect(wrong.w.held).toBeNull();
});
test("5: a slow on, off taken meanwhile, and then the on is refused: it isn't sent again, and off stays", () => {
  const { w, home, put, make, answer, send, ring } = halves(true);
  Object.assign(home, { state: "on", due: [A] }); const slow = make();
  send("off", []);
  const no = put(slow); expect(no?.status).toBe(409); expect(answer(no)).toBeNull();
  w.now += 2 * MIN; ring();
  expect([w.went, w.held?.state]).toEqual([[], "off"]);
  // The other way round: a slow off, refused after he turned them on again, leaves them on.
  const old = make(); send("on", [[m + 5, m + 35]]); answer(put({ ...old, n: w.held!.n - 1 })); w.now += 3 * MIN; ring();
  expect([w.went.length, w.held?.state]).toEqual([1, "on"]);
});
test("6: the number brought back by a restored backup: off, then an older on that was held back, which isn't taken", () => {
  const { w, home, put, make, send, ring } = halves(true);
  send("on", [A]); const backup = home.n; make(); make(); const heldBack = make();
  home.n = backup; w.now += 1000; expect(send("off", [])).toBeNull();
  expect(put(heldBack)?.status).toBe(409);
  w.now += 2 * MIN; ring();
  expect([w.went, w.held?.state]).toEqual([[], "off"]);
});
test("7: the site's store emptied: an old signed on lives until the link next says what is true, an hour at most", () => {
  const { w, home, put, make, ring } = halves(true);
  Object.assign(home, { state: "on", due: [[m + 30, m + 60], [m + 90, m + 120]] }); const old = make();
  Object.assign(home, { state: "off", due: [] }); w.held = null; put(old);
  for (let i = 1; i <= 130; i++) { w.now += MIN; if (i % AGAIN_MIN === 0) put(make()); ring(); }
  expect([w.went.map(([t]) => t), w.held?.state]).toEqual([[m + 30], "off"]);
});
test("8: a new key takes over: the key before it, driven to the top, turns nothing on again, and can still turn them off", () => {
  let held: Held | null = null;
  const put = (key: string, list: Partial<Moments>) => { const x = signed(as(list), key), no = acceptable(x, NOW, held); if (!no) held = taken(x, NOW, held); return no?.status ?? null; };
  expect([put("old", { n: TOP - 2 }), put("new", { n: 5, state: "off" })]).toEqual([null, null]);
  for (const state of ["on", "dry"] as const) for (const n of [6, TOP - 1]) expect([state, n, put("old", { n, state })]).toEqual([state, n, 403]);
  expect(held).toEqual({ n: 5, state: "off", fired: [], key: "new", past: ["old"] });
  expect([put("new", { n: 6 }), put("old", { n: 7, state: "off" }), put("new", { n: 6 }), put("new", { n: 8 })]).toEqual([null, null, 409, null]);
  // A third key: both before it are past, and the second is no newcomer.
  expect([put("third", { n: 1 }), put("new", { n: 9 }), put("old", { n: 9 }), put("new", { n: 9, state: "off" })]).toEqual([null, 403, 403, null]);
  expect(held).toEqual({ n: 9, state: "off", fired: [], key: "third", past: ["old", "new"] });
});
test("9: a push that fails twice, tried again 1 and then 5 minutes later, each time only if its event hasn't begun", () => {
  const third = (p: Moment) => [p[0], p[0] + 1, p[0] + 6].map((at) => !begun(p, at));
  expect([third(A), third(B), third([m + 1, m + 6])]).toEqual([[true, true, true], [true, true, true], [true, true, false]]);
});
