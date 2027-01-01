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
  return { k, a: "family", t: like?.title ?? pick(TITLES), when: "now", st: "open", who: pick(["me", "cain", "wait"]), ...pick<object>([{ by: day }, { by: day, guess: true }, { back: day }, {}]), ...(roll(4) ? {} : { cut: "shut" }) } as One;
};

test("in any order, every event has its own row, is a later day of its series' row, or is all said by one row of the list", () => {
  const met = { given: 0, later: 0, like: 0 };
  for (let week = 0; week < 1500; week++) {
    const all = Array.from({ length: roll(14) }, (_, i) => event(`e${i}`));
    // Some come again a week later, and some are of one name and on at one time.
    for (const e of [...all]) if (e.series && !roll(3)) all.push({ ...e, k: `${e.k}w`, from: e.from + 7 * 86_400_000, to: e.to + 7 * 86_400_000, allDay: e.allDay && [plusDays(e.allDay[0], 7), plusDays(e.allDay[1], 7)] });
    for (const e of [...all]) if (!roll(4)) all.push({ ...e, k: `${e.k}b`, from: e.allDay ? e.from : e.from - roll(3) * 1_800_000 });
    const things = Array.from({ length: roll(5) }, (_, i) => thing(`t${i}`, all));
    const lane = lanes(things, [], today).find((l) => l.a === "family")!;
    const told = new Set(things.filter(() => !roll(3)));
    const of = (events: Entry[]) => comingUp({ lane, all: events, named: new Map(all.map((e) => [e.k, e.title])), told, today, now });
    for (let i = all.length - 1; i > 0; i--) {
      const j = roll(i + 1);
      [all[i], all[j]] = [all[j], all[i]];
    }
    const list = of(all);
    expect(of([...all].sort((a, b) => a.from - b.from)).map((r) => [r.k, r.under])).toEqual(list.map((r) => [r.k, r.under]));
    const fail = (e: Entry) => new Error(`week ${week}: ${e.title}, ${new Date(e.from)}, is not in ${JSON.stringify(list.map((r) => [r.k, r.name, r.under]))}`);
    const used = new Set<string>();
    const use = (k: string) => !used.has(k) && !!used.add(k); // it stands for one event alone
    const shown = all.filter((e) => e.family && !over(e, now) && (e.allDay?.[0] ?? dayHere(e.from)) < plusDays(today, 14));
    expect(list.filter((r) => r.e && !shown.some((e) => e.k === r.e))).toEqual([]);
    for (const e of shown) {
      const [a, z] = e.allDay ?? [dayHere(e.from), dayHere(e.to - 1)];
      const same = (t: string) => t.toLowerCase() === e.title.toLowerCase();
      const words = e.allDay && a < z ? [daySpan(a, z)] : e.allDay ? [onDay(a, today)] : e.from <= now.getTime() ? [stamp(e.to, { day: today })] : [onDay(a, today), stamp(e.from, { day: a }), ...(a < z ? [`, to ${onDay(z, today)}`] : [])];
      const own = list.filter((r) => r.e === e.k);
      if (own.length) {
        if (own.length > 1 || !same(own[0].name) || !words.every((w) => own[0].under.toLowerCase().includes(w.toLowerCase()))) throw fail(e);
        if (list.some((r) => r !== own[0] && r.name === own[0].name && r.under === own[0].under)) met.like++;
        continue;
      }
      const start = e.allDay ? "" : stamp(e.from, { day: a });
      if (e.series && a === z && list.some((r) => r.e && same(r.name) && r.day === plusDays(a, -7) && r.under.includes(start) && r.under.endsWith(`, and ${onDay(a, today)}`) && use(r.k))) met.later++;
      else if (e.allDay && a === z && things.some((t) => t.cut !== "shut" && same(t.t) && t.by === a && !t.guess && (told.has(t) || list.some((r) => r.t === t && r.day === a)) && use(t.k))) met.given++;
      else throw fail(e);
    }
    expect(list.every((r) => r.day >= today && r.day < plusDays(today, 14) && r.t?.cut !== "shut")).toBe(true);
    expect(new Set(list.map((r) => r.k)).size).toBe(list.length);
  }
  expect(Math.min(...Object.values(met))).toBeGreaterThan(20); // each of them was tried
});
test("a yearly job just gone by stays two weeks as due, then is next year's", () => {
  const job = { a: "home", t: "Clean gutters", how: "once a year", day: "12-31", shows: "all" } as Job;
  const at = (day: string) => yearly([job], day).map((d) => `${d.day} ${d.under}`);
  expect([at("2026-12-31"), at("2027-01-14"), at("2027-01-15")].flat()).toEqual(["2026-12-31 By today", "2026-12-31 Was due December 31", "2027-12-31 By December 31, 2027"]);
});

test("a choice's day says whose move it is, as on every other page", () => {
  const said = (over: Partial<One>) => {
    const t = { k: "a", a: "farm", t: "Fix the gate", when: "now", st: "open", who: "me", choice: { q: "Which?", safe: "2027-01-08", opts: [{ t: "Red" }, { t: "Blue" }] }, ...over } as One;
    const lane = lanes([t], [], today).find((l) => l.a === "farm")!;
    return comingUp({ lane, all: [], named: new Map(), told: new Set(), today, now }).map((r) => r.under);
  };
  expect([said({}), said({ who: "cain" }), said({ who: "cain", by: "2027-01-08" })]).toEqual([["Decide by Friday"], ["Cain is to ask you by Friday"], ["By Friday"]]);
});
