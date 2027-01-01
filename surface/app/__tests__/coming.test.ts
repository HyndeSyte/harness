import { dayHere, daySpan, over, plusDays, stamp, UNSHOWN, type Entry } from "../src/calendar";
import { lanes, onDay, type One } from "../src/life";
import { comingUp, yearly } from "../src/part";
import type { Job } from "../src/sums";

const now = new Date(2027, 0, 5, 9, 0);
const today = "2027-01-05";
// The same made-up weeks each time.
let seed = 20270105;
const roll = (n: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 2 ** 32) * n);
};
const pick = <T,>(from: readonly T[]) => from[roll(from.length)];
const TITLES = ["Game", "game", "Choir", "Art club", UNSHOWN];
const event = (k: string): Entry => {
  const day = plusDays(today, roll(20) - 3);
  const kind = roll(4);
  const at = new Date(`${day}T00:00`).getTime() + pick([7, 8, 9, 17, 23]) * 3_600_000;
  const allDay: Entry["allDay"] = kind === 0 ? [day, day] : kind === 1 ? [day, plusDays(day, 1 + roll(3))] : null;
  const from = allDay ? new Date(`${allDay[0]}T00:00`).getTime() : at;
  const to = allDay ? new Date(`${plusDays(allDay[1], 1)}T00:00`).getTime() : at + (1 + roll(30)) * 3_600_000;
  return { k, title: pick(TITLES), from, to, allDay, family: roll(8) > 0, work: false, his: false, leave: null, place: null, trip: false, ...(roll(2) ? { series: true } : {}) };
};
const thing = (k: string, all: readonly Entry[]): One => {
  const like = roll(2) ? all.find((e) => e.allDay && e.allDay[0] >= today) : undefined; // half of them are about a day of the calendar
  const day = like?.allDay![0] ?? plusDays(today, roll(16));
  return { k, a: "family", t: like?.title ?? pick(TITLES), when: "now", st: "open", who: pick(["dane", "cain", "wait"]), ...pick<object>([{ by: day }, { by: day, guess: true }, { back: day }, {}]), ...(roll(4) ? {} : { cut: "shut" }) } as One;
};

test("in any two weeks, every event is there with its day and time, or a row of the list says all it says", () => {
  let given = 0;
  for (let week = 0; week < 1500; week++) {
    const all = Array.from({ length: roll(12) }, (_, i) => event(`e${i}`)).sort((a, b) => a.from - b.from);
    const things = Array.from({ length: roll(5) }, (_, i) => thing(`t${i}`, all));
    const lane = lanes(things, [], today).find((l) => l.a === "family")!;
    const told = new Set(things.filter(() => !roll(3)));
    const list = comingUp({ lane, all, named: new Map(all.map((e) => [e.k, e.title])), told, today, now });
    for (const e of all) {
      const [a, z] = e.allDay ?? [dayHere(e.from), dayHere(e.from)];
      if (!e.family || over(e, now) || a >= plusDays(today, 14)) continue;
      const same = (t: string) => t.toLowerCase() === e.title.toLowerCase();
      const words = a < z ? [daySpan(a, z)] : e.allDay ? [onDay(a, today)] : e.from <= now.getTime() ? [stamp(e.to, { day: today })] : [onDay(a, today), stamp(e.from, { day: a })];
      const rows = list.filter((r) => r.e && same(r.name) && words.every((w) => r.under.toLowerCase().includes(w.toLowerCase())));
      const twins = all.filter((x) => x.family && x.title === UNSHOWN && e.title === UNSHOWN && x.from === e.from && x.to === e.to).length;
      const byList = e.allDay && a === z && things.some((t) => t.cut !== "shut" && same(t.t) && t.by === a && !t.guess && (told.has(t) || list.some((r) => r.t === t && r.day === a)));
      if (!rows.length && byList) given++;
      else if (rows.length < Math.max(1, twins)) throw new Error(`week ${week}: ${e.title}, ${words.join(" ")}, is not in ${JSON.stringify(list.map((r) => [r.name, r.under]))}`);
    }
    expect(list.every((r) => r.day >= today && r.day < plusDays(today, 14) && r.t?.cut !== "shut")).toBe(true);
    expect(new Set(list.map((r) => r.k)).size).toBe(list.length);
  }
  expect(given).toBeGreaterThan(20); // and the other half was tried too
});
test("a yearly job just gone by stays two weeks as due, then is next year's", () => {
  const job = { a: "home", t: "Clean gutters", how: "once a year", day: "12-31", shows: "all" } as Job;
  const at = (day: string) => yearly([job], day).map((d) => `${d.day} ${d.under}`);
  expect([at("2026-12-31"), at("2027-01-14"), at("2027-01-15")].flat()).toEqual(["2026-12-31 By today", "2026-12-31 Was due December 31", "2027-12-31 By December 31, 2027"]);
});
