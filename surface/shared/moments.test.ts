// The reminders contract (moments.ts), run over the made-up vectors both builders share (__tests__/moments-vectors.json):
// the house's tests run the same file, so the link and the Worker can't come to disagree about a list.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Parcel, parcelBytes } from "./calendar";
import { canonical } from "./canonical";
import { acceptable, dueNow, type Held, minuteOf, type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_MAX, momentsBytes, momentsOf, momentsProblem, shownProblem, taken, toKeep } from "./moments";

const text = readFileSync(join(import.meta.dir, "__tests__", "moments-vectors.json"), "utf8");
// "Jan 5 14:05" in the file is that minute of 2001, in UTC, as minutes since 1970.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const V = JSON.parse(text, (_, v) => {
  const t = typeof v === "string" && /^([A-Z][a-z]{2}) (\d+) (\d\d):(\d\d)$/.exec(v);
  return t ? minuteOf(Date.UTC(2001, MONTHS.indexOf(t[1]), +t[2], +t[3], +t[4])) : v;
}) as {
  year: number; good: { says: string; list: Moments }[]; bad: { says: string; list: unknown }[];
  take: { says: string; list: Partial<Moments>; held: Omit<Held, "fired"> | null; status: number | null }[];
  due: { says: string; moments: Moment[]; now: number; fired: Moment[]; due: Moment[] }[];
  made: { says: string; now: number; due: Moment[]; moments: Moment[] }[]; fired: { says: string; now: number; fired: Moment[]; keeps: Moment[] }[];
  keep: { says: string; hold: boolean; now: number; moments: Moment[]; keeps: Moment[] }[];
  signed: { list: Moments; key_id: string; starts_with: string }; shown: { fired: Moment[]; good: unknown[]; bad: { says: string; word: unknown }[] };
};
const MIN = 60_000, NOW = Date.UTC(V.year, 0, 5, 14), m = minuteOf(NOW);
const as = (list: Partial<Moments>): Moments => ({ v: 1, n: 1, state: "on", moments: [], ...list });

test("the file is read: every kind has its vectors, and the outside check can show them (no long run of digits, no dashed date)", () => {
  expect([V.good, V.bad, V.take, V.due, V.made, V.fired, V.keep].map((l) => l.length)).toEqual([6, 19, 17, 6, 5, 1, 2]);
  expect(V.good[0].list.moments[0]).toEqual([m + 5, m + 35]);
  expect(text).not.toMatch(/\d{5}|\d{4}-\d/);
});
test("each good list passes; each bad one is named by its field and place, and is never acceptable", () => {
  for (const g of V.good) expect([g.says, momentsProblem(g.list), acceptable(g.list, NOW, null)]).toEqual([g.says, null, null]);
  for (const [i, b] of V.bad.entries()) {
    expect([i, momentsProblem(b.list)?.startsWith(b.says)]).toEqual([i, true]);
    expect([i, acceptable(b.list, NOW, null)?.status]).toEqual([i, 400]);
  }
});
test("which list is newer is its number's to say, never a clock's; off wins a tie; a refusal says the number to go past", () => {
  for (const t of V.take) {
    const no = acceptable(as(t.list), NOW, t.held && { ...t.held, fired: [] });
    expect([t.says, no?.status ?? null, no?.n]).toEqual([t.says, t.status, t.status === 409 ? t.held?.n : undefined]);
    // With no reminder in it, it is the same answer by any clock.
    if (!t.list.moments) for (const ms of [0, NOW - 9e9, NOW + 9e11]) expect([t.says, acceptable(as(t.list), ms, t.held && { ...t.held, fired: [] })?.status ?? null]).toEqual([t.says, t.status]);
  }
});
test("a pair fires once, on time or a little late, and never once its event has begun", () => {
  for (const d of V.due) expect([d.says, dueNow(d.moments, d.now * MIN + 3000, d.fired)]).toEqual([d.says, d.due]);
});
test("a list as the link makes it: whole, in order, the late window along, and always one that passes", () => {
  for (const x of V.made) {
    const moments = momentsOf(x.due.map(([at, start]) => ({ at, start })), x.now * MIN);
    expect([x.says, moments]).toEqual([x.says, x.moments]);
    expect([x.says, acceptable(as({ moments }), x.now * MIN, null)]).toEqual([x.says, null]);
  }
});
test("what is kept: the number and the state after off too, the fired pairs for two days, and no more of a list than the site holds", () => {
  for (const f of V.fired) expect([f.says, taken(as({ n: 9, state: "off" }), f.now * MIN, { n: 8, state: "on", fired: f.fired })]).toEqual([f.says, { n: 9, state: "off", fired: f.keeps }]);
  expect(taken(as({}), NOW, null)).toEqual({ n: 1, state: "on", fired: [] });
  for (const k of V.keep) expect([k.says, toKeep(k.moments, k.now * MIN, k.hold)]).toEqual([k.says, k.keeps]);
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
  const full = (n: number): Moments => as({ n: Number.MAX_SAFE_INTEGER, moments: Array.from({ length: n }, (_, i): Moment => [m + i * 20, m + i * 20 + 24 * 60]) });
  expect(momentsProblem(full(MOMENTS_MAX))).toBeNull();
  expect(JSON.stringify({ list: full(MOMENTS_MAX), key_id: V.signed.key_id, sig: "x".repeat(88) }).length).toBeLessThan(MOMENTS_BYTES_MAX);
  expect(momentsProblem(full(MOMENTS_MAX + 1))).toBe("moments: not at most 400");
  expect(momentsOf(full(MOMENTS_MAX + 1).moments.map(([at, start]) => ({ at, start })), NOW).length).toBe(MOMENTS_MAX);
});
test("a device's word that it showed one: a minute that fired, whether it was late, and no device", () => {
  for (const w of V.shown.good) expect(shownProblem(w, V.shown.fired)).toBeNull();
  for (const b of V.shown.bad) expect(shownProblem(b.word, V.shown.fired)).toStartWith(b.says);
});

// The smallest link and site that keep to the contract, each with its own clock, for the faults the second review found.
function halves(hold: boolean, ahead = 0) {
  const w = { now: NOW, held: null as Held | null, list: [] as Moment[], went: [] as [number, Moment][] };
  let n = 0;
  const ring = () => { if (w.held?.state === "off" || !w.held) return; for (const p of dueNow(w.list, w.now, w.held.fired)) { w.held.fired.push(p); w.went.push([minuteOf(w.now), p]); } };
  const put = (list: Moments) => { const no = acceptable(list, w.now, w.held); if (!no) { w.held = taken(list, w.now, w.held); w.list = toKeep(list.moments, w.now, hold); } return no; };
  const send = (state: Moments["state"], due: Moment[]) => {
    for (;;) {
      const no = put({ v: 1, n: ++n, state, moments: state === "off" ? [] : momentsOf(due.map(([at, start]) => ({ at, start })), w.now + ahead) });
      if (no?.status !== 409) return no;
      n = no.n!;                                                            // past theirs, at once
    }
  };
  return { w, put, send, ring, lost: () => { n = 0; }, try: () => ++n };
}
const A: Moment = [m + 1, m + 31];
test("1: a link ahead of the site or behind it: a reminder goes in its own minute by the site's clock, once, also one set for the start itself", () => {
  for (const hold of [true, false]) for (const ahead of [90, 19 * 60, -90]) for (const p of [A, [m + 1, m + 1] as Moment]) {
    const { w, send, ring } = halves(hold, ahead * 1000);
    for (; w.now < NOW + 25 * MIN; w.now += 10_000) { if ((w.now - NOW) % MIN === 0) send("on", [p]); ring(); }
    expect([hold, ahead, w.went]).toEqual([hold, ahead, [[p[0], p]]]);
  }
});
test("2: on, off and an old on again in one second: nothing goes; a link that lost its number is taken at its second try", () => {
  const { w, put, send, ring, lost, try: tries } = halves(true);
  send("on", [A]); send("off", []);
  expect(put(as({ n: 1, moments: [A] }))).toEqual({ status: 409, error: "n: not after the last one taken", n: 2 });
  const late = as({ n: tries(), moments: [A] });                             // sent, and never answered: the next is past it
  expect(send("off", [])).toBeNull();
  expect(put(late)?.status).toBe(409);
  lost(); expect(send("off", [])).toBeNull();
  w.now += 2 * MIN; ring();
  expect([w.went, w.held?.state]).toEqual([[], "off"]);
});
test("3: a list replaced after a reminder's minute and before the alarm rang brings it still, and only once", () => {
  const { w, send, ring } = halves(true);
  send("on", [A]); w.now += 2 * MIN; send("on", [A]); send("on", [A]); ring(); send("on", [A]); ring();
  expect(w.went).toEqual([[m + 2, A]]);
});
test("4: a list from a clock gone wrong holds up none after it, off least of all; one far ahead changes nothing", () => {
  const { w, send, ring } = halves(true, 0), wrong = halves(true, 30 * 24 * 60 * MIN);
  send("on", [A]); send("off", []); w.now += 2 * MIN; ring();
  expect(w.went).toEqual([]);
  expect(wrong.send("on", [[m + 30 * 24 * 60 + 5, m + 30 * 24 * 60 + 35]])).toEqual({ status: 400, error: "moments: more than 8 days ahead" });
  expect(wrong.w.held).toBeNull();
});
