// The reminders contract (moments.ts), run over the made-up vectors both builders share (__tests__/moments-vectors.json):
// the house's tests run the same file, so the link and the Worker can't come to disagree about a list.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Parcel, parcelBytes } from "./calendar";
import { canonical } from "./canonical";
import { acceptable, dueNow, type Held, type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_MAX, momentsBytes, momentsProblem, minuteOf, shownProblem, stale } from "./moments";

const V = JSON.parse(readFileSync(join(import.meta.dir, "__tests__", "moments-vectors.json"), "utf8")) as {
  good: Moments[]; bad: { says: string; list: unknown }[]; signed: { list: Moments; key_id: string; starts_with: string };
  take: { says: string; list: Moments; now: string; held: Held | null; status: number | null }[];
  due: { says: string; moments: Moment[]; now: string; fired: Moment[]; due: Moment[] }[];
  stale: { made: string; now: string; stale: boolean }[]; shown: { fired: Moment[]; good: unknown[]; bad: { says: string; word: unknown }[] };
};
const made = "2001-01-05T14:00:00Z", MADE = Date.parse(made), m = minuteOf(MADE);

test("each good list passes; each bad one is named by its field and place, and is never acceptable", () => {
  for (const [i, l] of V.good.entries()) expect([i, momentsProblem(l)]).toEqual([i, null]);
  expect(V.bad.length).toBeGreaterThan(20);
  for (const [i, b] of V.bad.entries()) {
    expect([i, momentsProblem(b.list)?.startsWith(b.says)]).toEqual([i, true]);
    expect([i, acceptable(b.list, MADE, { made: "2001-01-05T13:00:00Z", state: "on", fired: [] })?.status]).toEqual([i, 400]);
  }
});
test("a list is taken once and in order: nothing old, held back or replayed, and no order unless reminders are on", () => {
  for (const t of V.take) expect([t.says, acceptable(t.list, Date.parse(t.now), t.held)?.status ?? null]).toEqual([t.says, t.status]);
});
test("a minute fires once, on time or a little late, and never once its event has begun", () => {
  for (const d of V.due) expect([d.says, dueNow(d.moments, Date.parse(d.now), d.fired)]).toEqual([d.says, d.due]);
});
test("a list holds minutes and nothing else: any other field is refused, never kept", () => {
  for (const more of ["title", "k", "tz", "place", "kind"]) expect(momentsProblem({ ...V.good[0], [more]: "x" })).toStartWith("not exactly");
  expect(momentsProblem({ ...V.good[0], moments: [[...V.good[0].moments[0], "Dentist"]] })).toStartWith("moments[0]: not a pair");
});
test("no signature of the same key passes for another kind: the snapshot's, the calendar's, a list's", () => {
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  const list = text(momentsBytes(V.signed.list, V.signed.key_id));
  expect(list).toStartWith(V.signed.starts_with);
  const starts = [V.signed.starts_with, text(parcelBytes({} as Parcel, V.signed.key_id)).split("\n")[0], canonical({ key_id: V.signed.key_id })[0]];
  for (const [i, a] of starts.entries()) for (const [j, b] of starts.entries()) if (i !== j) expect([a, b, a.startsWith(b)]).toEqual([a, b, false]);
});
test("the fullest list fits an upload; one pair more is refused", () => {
  const full = (n: number): Moments => ({ v: 1, made, state: "on", moments: Array.from({ length: n }, (_, i): Moment => [m + i * 20, m + 7 * 24 * 60]) });
  expect(momentsProblem(full(MOMENTS_MAX))).toBeNull();
  expect(JSON.stringify({ list: full(MOMENTS_MAX), key_id: V.signed.key_id, sig: "x".repeat(88) }).length).toBeLessThan(MOMENTS_BYTES_MAX);
  expect(momentsProblem(full(MOMENTS_MAX + 1))).toBe("moments: not at most 400");
});
test("a list made over 7 days ago, or ahead of the clock, fires nothing", () => {
  for (const s of V.stale) expect([s.now, stale({ made: s.made }, Date.parse(s.now))]).toEqual([s.now, s.stale]);
});
test("a device's word that it showed one: a minute that fired, whether it was late, and no device", () => {
  for (const w of V.shown.good) expect(shownProblem(w, V.shown.fired)).toBeNull();
  for (const b of V.shown.bad) expect(shownProblem(b.word, V.shown.fired)).toStartWith(b.says);
});
