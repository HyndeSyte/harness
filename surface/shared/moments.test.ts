// The reminders contract (moments.ts), run over the made-up vectors both builders share (__tests__/moments-vectors.json):
// the house's tests run the same file, so the link and the Worker can't come to disagree about a list.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Moments, MOMENTS_BYTES_MAX, MOMENTS_MAX, momentsBytes, momentsProblem, minuteOf, shownProblem, stale } from "./moments";

const V = JSON.parse(readFileSync(join(import.meta.dir, "__tests__", "moments-vectors.json"), "utf8")) as {
  good: Moments[]; bad: { says: string; list: unknown }[]; signed: { list: Moments; key_id: string; starts_with: string };
  stale: { made: string; now: string; stale: boolean }[]; shown: { good: unknown[]; bad: { says: string; word: unknown }[] };
};

test("each good list passes; each bad one is named by its field and place", () => {
  for (const [i, l] of V.good.entries()) expect([i, momentsProblem(l)]).toEqual([i, null]);
  expect(V.bad.length).toBeGreaterThan(15);
  for (const [i, b] of V.bad.entries()) expect([i, momentsProblem(b.list)?.startsWith(b.says)]).toEqual([i, true]);
});
test("a list holds minutes and nothing else: any other field is refused, never kept", () => {
  for (const more of ["title", "k", "tz", "place", "kind"]) expect(momentsProblem({ ...V.good[0], [more]: "x" })).toStartWith("not exactly");
  expect(momentsProblem({ ...V.good[0], moments: [[V.good[0].moments[0][0], V.good[0].moments[0][1], "Dentist"]] })).toStartWith("moments[0]: not a pair");
});
test("the signed bytes start with the list's own words, so no other signature of the same key covers them", () => {
  const text = new TextDecoder().decode(momentsBytes(V.signed.list, V.signed.key_id));
  expect(text).toStartWith(V.signed.starts_with);
  expect(text.startsWith("{") || text.startsWith("heycain-calendar-upload")).toBe(false);
});
test("the fullest list fits an upload", () => {
  const m = minuteOf(Date.parse("2027-01-05T14:00:00Z"));
  const full: Moments = { v: 1, made: "2027-01-05T14:00:00Z", state: "on", moments: Array.from({ length: MOMENTS_MAX }, (_, i) => [m + i * 20, m + i * 20 + 40320]) };
  expect(momentsProblem(full)).toBeNull();
  expect(JSON.stringify({ list: full, key_id: "0123456789abcdef", sig: "x".repeat(88) }).length).toBeLessThan(MOMENTS_BYTES_MAX);
});
test("a list made over 7 days ago, or ahead of the clock, fires nothing", () => {
  for (const s of V.stale) expect([s.now, stale({ made: s.made }, Date.parse(s.now))]).toEqual([s.now, s.stale]);
});
test("a device's word that it showed one: its id, the minute, and whether it was late", () => {
  for (const w of V.shown.good) expect(shownProblem(w)).toBeNull();
  for (const b of V.shown.bad) expect(shownProblem(b.word)).toStartWith(b.says);
});
