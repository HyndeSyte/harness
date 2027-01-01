// Dev and tests only: seven invented sample items and theme counts as a version 4 snapshot,
// unsigned. Dates are days before made_at, so the dev app always reads the same. Every word here is made up: sample data describes no real person.
// The production web build never contains this file: Metro resolves it to an empty module there
// (metro.config.js), and the dist check fails if FIXTURE_MARK reaches dist (scripts/check-dist.mjs).
import { momentOf, type CalendarName, type DayEvent, type DaysAhead } from "../../../shared/calendar";
import { DAYS_SENT, QUARTERS_SENT, QUARTER_MS, type DaySpan, type House, type HouseRead } from "../../../shared/house";
import type { Life, Thing } from "../../../shared/life";
import type { Item, SignedV4 } from "../../../shared/v4";
import type { Ask } from "../snapshot";
import { makeMoney } from "./money";

export const FIXTURE_MARK = "surface-dev-fixture-v4";

// The sample Needs you card: its question and one-tap reply (version 4 has no field for these).
export const FIXTURE_ASKS: Record<string, Ask> = {
  F1: { question: "Should Cain book a tune-up slot this week?", reply: "Yes, book one", replyText: "Yes, book me a tune-up slot this week." },
};

const DAY = 86_400_000;

export function makeFixture(madeAt: Date = new Date("2026-12-03T14:02:00.000Z"), over: Partial<SignedV4> = {}): SignedV4 & { sig: string; mark: string } {
  const at = (days: number) => new Date(madeAt.getTime() - days * DAY).toISOString();
  // A day the item was asked for: midnight UTC of that day.
  const day = (days: number) => {
    const d = new Date(madeAt.getTime() - days * DAY);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  };
  const item = (i: Omit<Item, "fresh"> & { fresh?: boolean }): Item => ({ fresh: true, ...i });
  const items: Item[] = [
    item({
      id: "F1", area: "outdoors", title: "Bike tune-up", move: "you", asked: day(18), since: at(18), last_moved: at(3),
      status: "The tune-up never happened. Cain asked whether to book a slot this week; the shop gets busy next month.",
      waits: "Your yes or no on Cain booking a tune-up slot.", done: "You ride on a planned day with the bike ready.",
    }),
    item({
      id: "F6", area: "dock", title: "Charts in the weekly summary", move: "cain", asked: day(3), since: at(3), last_moved: at(0.1),
      status: "Adding a chart still fails. Cain is finding why.", waits: "Cain finding the cause", done: "A summary with a chart arrives.",
    }),
    item({
      id: "F2", area: "vehicles", title: "Roof rack for the car", move: "cain", asked: day(17), since: at(17), last_moved: at(2),
      status: "Cain is answering your question: what fits if it doesn't need to carry skis.", waits: "Cain's answer",
      done: "A rack bought on your go, or you drop it.",
    }),
    item({
      id: "F4", area: "else", title: "Renew library card", move: "queued", asked: null, since: at(18), last_moved: at(18),
      status: "Find the card number, then fill in the renewal form. Cain readies both, then asks you once.",
      waits: "Other Cain work first", done: "The form is sent and the new card is in hand.",
    }),
    item({
      id: "F5", area: "else", title: "Sort the recipe folder", move: "queued", asked: null, since: at(18), last_moved: at(18),
      status: "The folder list is written. A second look at it comes next.", waits: "The second look",
      done: "The list is checked and the recipes are sorted.",
    }),
    item({
      id: "F7", area: "dock", title: "Cain keeps a reading list", move: "queued", asked: day(18), since: at(18), last_moved: at(18),
      status: "Planned. Waiting behind other Cain work.", waits: "Other Cain work first",
      done: "A list of yours stays current, without you tending it.",
    }),
    item({
      id: "F3", area: "home", title: "Pick a paint colour for the hall", move: "parked", asked: day(18), since: at(18), last_moved: at(18),
      status: "A shortlist is ready: three colours, about $60 for sample pots.", waits: "You, whenever you want it",
      done: "You pick one, hire a painter, or drop the idea.",
    }),
  ];
  return {
    version: 4,
    app: "harness-surface",
    purpose: "in-motion-snapshot",
    key_id: "0000000000000000",
    made_at: madeAt.toISOString(),
    revision: null,
    items,
    themes: [
      { theme: "installs", count: 18, paused: 3 },
      { theme: "checks", count: 10, paused: 0 },
      { theme: "calendars", count: 6, paused: 2 },
      { theme: "discord", count: 2, paused: 0 },
      { theme: "app", count: 2, paused: 0 },
      { theme: "other", count: 0, paused: 0 },
    ],
    excluded_rows: 0,
    skipped_rows: 0,
    unwritten_rows: 0,
    ...over,
    sig: "",
    mark: FIXTURE_MARK,
  };
}

// Made-up days ahead: a full day today, a busy one in the week, an empty one, one across midnight. Work isn't in it.
export function makeDays(now: Date): DaysAhead {
  const on = (day: number, h = 0, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m);
  const name = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const events: DayEvent[] = [];
  const add = (day: number, from: number, to: number, t: string, c: CalendarName = "me", over: Partial<DayEvent> = {}) =>
    events.push({ k: `e${events.length}`, t, s: momentOf(on(day, Math.floor(from), (from % 1) * 60).getTime()), e: momentOf(on(day, Math.floor(to), (to % 1) * 60).getTime()), c, ...over });
  const drive = (day: number, from: number, to: number) => add(day, from, to, "Drive", "drive", { o: `e${events.length - 1}` });
  events.push({ k: "all", t: "Library books due", s: name(on(0)), e: name(on(1)), c: "family" });
  add(0, 7, 7.5, "Feed the hens", "me", { r: true });
  add(0, 8, 8.5, "School drop-off", "family", { p: "Maple School" });
  add(0, 10.5, 11.25, "Dentist", "me", { p: "Mill House Dental, 12 Mill Lane, Appleford", g: true });
  drive(0, 10 + 5 / 60, 10.5);
  add(0, 12, 13, "Lunch with Robin", "me", { p: "The Corner Table" });
  add(0, 13, 14, "Piano lesson", "family");
  add(0, 15.25, 15.75, "Pickup", "family", { p: "Maple School" });
  add(0, 17, 18, "Swimming", "family", { p: "Appleford Pool, 3 Weir Road, Appleford" });
  drive(0, 16.5, 17);
  add(0, 19.5, 21, "Choir rehearsal", "me", { r: true });
  add(1, 8, 9, "PT", "me", { p: "Room 4" });
  add(1, 18, 19, "Parents' evening", "family", { p: "Maple School" });
  for (const [h, t] of [[8, "Farrier"], [9.5, "Vet for the ponies"], [11, "Call with the builder"], [13, "Hay delivery"], [15.25, "Pickup"], [16, "Football practice"], [17.5, "Swimming"], [19, "Dinner at Grandma's"], [20, "Water the plants"], [21, "Pack for the trip"]] as const) add(3, h, h + 0.75, t, h > 13 && h < 20 ? "family" : "me");
  add(5, 22, 26, "Night train to the coast", "me", { p: "Appleford Station" });
  add(6, 9, 10, "Bike tune-up", "me");
  const at = momentOf(now.getTime() - 4 * 60_000);
  return { v: 1, made: at, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, from: name(on(0)), to: name(on(41)), read: { me: at, family: at, work: null }, events: events.sort((a, b) => (`${a.s}\n${a.k}` < `${b.s}\n${b.k}` ? -1 : 1)), work: [] };
}

// What the pages show here: the same days with work's busy times read, Monday to Friday. A calendar put on the page by whoever
// drives it (`surfaceDays` on the window) is shown instead.
export function sampleDays(now: Date): DaysAhead {
  const put = (globalThis as { surfaceDays?: DaysAhead }).surfaceDays;
  if (put) return put;
  const days = makeDays(now);
  const at = (day: number, h: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h);
  const work = Array.from({ length: 42 }, (_, n) => n)
    .filter((n) => ![0, 6].includes(at(n, 12).getDay()))
    .flatMap((n) => [[9, 11.5], [13, 15]].map(([a, z]): [string, string] => [momentOf(at(n, a).getTime()), momentOf(at(n, 0).getTime() + z * 3_600_000)]));
  return { ...days, read: { ...days.read, work: days.made }, work };
}

// Made-up things: farm is the crowded one, money and health have one each, one is late, one is put away, two have ended.
// A list put on the page by whoever drives it (`surfaceLife` on the window) is shown instead, so a real one can be looked at
// here without being served or written anywhere.
export const sampleLife = (now: Date): Life => (globalThis as { surfaceLife?: Life }).surfaceLife ?? makeLife(now);
// The lock's stand-in: it says yes, or no, or ("none") that this device has no passkey, by `surfaceLock` on the window.
export function sampleProve(): (() => Promise<boolean>) | null {
  const how = () => (globalThis as { surfaceLock?: "no" | "none" }).surfaceLock;
  return how() === "none" ? null : async () => how() !== "no";
}
export function makeLife(now: Date): Life {
  const on = (n: number) => new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + n)).toISOString().slice(0, 10);
  const things: Thing[] = [];
  const add = (a: Thing["a"], who: Thing["who"], when: Thing["when"], t: string, over: Partial<Thing> = {}) => things.push({ k: `thing${String(things.length).padStart(17, "0")}`, t, a, who, when, shows: over.cost || over.choice ? "name" : "all", ...over });
  add("farm", "me", "now", "Fence by the gate", { by: on(2), mine: "Pick the day", about: "Two posts have gone over. The ponies are in the other field until it is mended.", next: "Fix the two posts", time: "about two hours", from: "your message", on: on(-6), ends: "Both posts stand and the wire is tight" });
  add("farm", "me", "week", "Winter hay", {
    by: on(6),
    choice: { q: "Which hay for the winter?", opts: [{ t: "Same as last year", cost: "about $400", good: "The ponies know it", day: true }, { t: "Bigger bales", cost: "about $340", time: "a morning to stack", bad: "Hard to move alone" }], pick: 0, why: "It needs no new kit.", safe: on(4), none: "The barn runs short about the end of the month.", lacks: ["Whether the lane is dry enough for a truck"] },
    can: "I will ask both sellers for a day. I will not pay.",
  });
  add("home", "cain", "month", "Where the shed goes", {
    next: "Measure the slope", moved: on(-1),
    choice: { q: "Where should the new shed stand?", opts: [{ t: "By the lane", cost: "about $1,200", good: "Easy to unload" }, { t: "Behind the house", cost: "$1,500 to $2,100", crowds: "The vegetable bed", bad: "The mower can't get past" }, { t: "No shed this year", cost: "$0", bad: "The tools stay in the hall" }], none: "The tools stay in the hall.", lacks: ["How steep the ground is", "Whether the county wants a permit"] },
  });
  add("farm", "me", "month", "Barn door rollers", { time: "an hour" });
  add("farm", "me", "none", "Old trailer", { mine: "Say if it stays", about: "It hasn't been out since spring." });
  add("farm", "wait", "week", "Farrier's new day", { whom: "Sam the farrier", moved: on(-3), steps: [{ t: "Ask for a new day", s: "done", on: on(-3) }, { t: "He names the day", s: "now", who: "wait" }, { t: "Shoes on all three", s: "later" }] });
  add("farm", "cain", "month", "Compare feed prices", { moved: on(-1), next: "Ask the second store",
    steps: [{ t: "Ask the first store", s: "done", on: on(-1) }, { t: "Ask the second store", s: "now", who: "cain" }, { t: "Choose one", s: "later" }, { t: "Order for the month", s: "later" }] });
  add("family", "me", "week", "Recital tickets", { by: on(3), mine: "Choose the seats", next: "Choose the seats",
    steps: [{ t: "Ask who is coming", s: "done", on: on(-6) }, { t: "Find the day it opens", s: "done", on: on(-2), note: "It opens at noon" }, { t: "Choose the seats", s: "now", who: "me", note: "Six of them" }, { t: "Pay", s: "later" }, { t: "Send them round", s: "later" }] });
  add("family", "wait", "month", "Summer camp form", { whom: "the camp office", by: on(20) });
  add("family", "cain", "week", "Library card renewal", { moved: on(-2) });
  add("work", "me", "later", "Course sign-up", { by: on(40), guess: true });
  add("money", "me", "now", "Sample bill", { by: on(5), cost: "$64", shows: undefined });
  add("money", "cain", "month", "Sort last year's receipts", { moved: on(-3) });
  add("home", "me", "week", "Hall paint", { by: on(-4), mine: "Pick a colour" });
  add("home", "wait", "month", "Gutter quote", { whom: "the gutter company" });
  add("home", "cain", "later", "Filter sizes for the year", { moved: on(-1) });
  add("health", "me", "month", "Book a check-up", {});
  add("self", "me", "parked", "Learn to sharpen a saw", { about: "You saved this for a quiet month." });
  add("farm", "me", "parked", "Seed order", { by: on(26) });
  add("health", "me", "parked", "New glasses");
  add("self", "me", "later", "Kayak rack", { back: on(30) });
  add("cain", "cain", "week", "Quicker calendar reading", { moved: on(0) });
  add("cain", "cain", "month", "Fewer repeated questions", { moved: on(-2) });
  add("home", "me", "none", "Porch light", { end: "done", ended: on(-1) });
  add("farm", "me", "none", "Second water trough", { end: "gone", ended: on(-3) });
  return {
    v: 1,
    made: momentOf(now.getTime() - 4 * 60_000),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    things,
    duties: [{ a: "farm", t: "Morning and evening chores", how: "twice a day", sure: true, shows: "all" }, { a: "family", t: "School runs", how: "school days", sure: true, shows: "all" }, { a: "family", t: "Swimming", how: "Tuesdays", shows: "all" }, { a: "work", t: "Work", how: "weekdays", sure: true, shows: "all" }],
    more: 0,
    money: makeMoney(on),
    moves: { whole: on(0), next: "B", did: [{ d: on(-1), n: "A", m: 41 }, { d: on(-3), n: "aerobic", m: 30 }, { d: on(-5), n: "MVS", m: 14 }, { d: on(-6), n: "other", m: 20 }, { d: on(-8), n: "C", m: 38 }, { d: on(-40), n: "old", m: 30 }] },
  };
}

// A made-up house, or one put on the page as `surfaceHouse` on the window. One reading is silent, one is out of its range,
// one has a gap.
export const sampleHouse = (now: Date): House => (globalThis as { surfaceHouse?: House }).surfaceHouse ?? makeHouse(now);
export function makeHouse(now: Date): House {
  const made = now.getTime() - 4 * 60_000;
  const q0 = (Math.floor(made / QUARTER_MS) - QUARTERS_SENT + 1) * QUARTER_MS;
  const day = (n: number) => new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + n)).toISOString().slice(0, 10);
  const tenth = (v: number) => Math.round(v * 10) / 10;
  // A day's swing round `mid`, warmest in the afternoon, a little different each day.
  const wave = (ms: number, mid: number, swing: number) => tenth(mid + swing * Math.sin(((new Date(ms).getHours() - 9) / 12) * Math.PI) + (swing / 4) * Math.sin(ms / 7e6));
  const air = (k: string, kind: Exclude<HouseRead["kind"], "unit">, name: string, mid: number, swing: number, over: Partial<HouseRead> = {}): HouseRead => {
    const qs = Array.from({ length: QUARTERS_SENT }, (_, i) => wave(q0 + i * QUARTER_MS, mid, swing));
    const days = Array.from({ length: DAYS_SENT }, (_, i): DaySpan => {
      const m = mid + Math.sin(i * 1.7) * swing;
      return [tenth(m - swing), tenth(m + swing), tenth(m)];
    });
    return { k, name, kind, val: qs[qs.length - 1], at: momentOf(made), qs, days, ...over };
  };
  const unit = (k: string, name: string, room: string, state: HouseRead["state"], val: number | null): HouseRead => ({ ...air(k, "temp", name, 68, 0), kind: "unit", room, state, val });
  const silent = (r: HouseRead, quarters: number): HouseRead => {
    const from = QUARTERS_SENT - quarters;
    return { ...r, val: null, silent: true, at: momentOf(q0 + from * QUARTER_MS), qs: r.qs.map((q, i) => (i < from ? q : null)) };
  };
  const gap = (r: HouseRead, from: number, to: number): HouseRead => ({ ...r, qs: r.qs.map((q, i) => (i >= from && i < to ? null : q)), days: r.days.map((d, i) => (i === DAYS_SENT - 4 ? null : d)) });
  const pump = air("r14", "power", "Water pump", 40, 0);
  const watts = pump.qs.map((_, i) => (i % 13 < 3 ? 610 : 2.4));
  const meter = Array.from({ length: DAYS_SENT }, (_, i): DaySpan => [tenth(200 + i * 1.8), tenth(201.6 + i * 1.8), tenth(200.8 + i * 1.8)]);
  return {
    v: 1, made: momentOf(made), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, deg: "F", heard: momentOf(made), q0: momentOf(q0), d0: day(1 - DAYS_SENT),
    reads: [
      { ...air("r1", "temp", "Front room", 68, 2), room: "Front room" },
      { ...air("r2", "humid", "Front room", 44, 4), room: "Front room" },
      unit("r3", "Front room unit", "Front room", "heating", 70),
      gap({ ...air("r4", "temp", "Study", 66, 3), room: "Study" }, QUARTERS_SENT - 50, QUARTERS_SENT - 32),
      { ...air("r5", "humid", "Study", 41, 3), room: "Study" },
      unit("r6", "Study unit", "Study", "idle", 66),
      silent({ ...air("r7", "temp", "Attic", 58, 4), room: "Attic" }, 30),
      silent({ ...air("r8", "humid", "Attic", 52, 3), room: "Attic" }, 30),
      { ...air("r9", "temp", "Seed shelf", 74, 1), room: "Cellar" },
      { ...air("r10", "humid", "Seed shelf", 66, 2, { low: 45, high: 60 }), room: "Cellar" },
      { ...air("r11", "humid", "Cellar floor", 49, 2), room: "Cellar" },
      { ...air("r12", "temp", "Outside", 38, 8), room: "Outside" },
      unit("r13", "Guest unit", "Guest room", "off", 60),
      { ...pump, room: "Pump house", qs: watts, val: 2.4, days: pump.days.map((): DaySpan => [2.4, 612, 76]) },
      { ...air("r15", "energy", "Water pump", 260, 0), room: "Pump house", val: meter[DAYS_SENT - 1][1], qs: pump.qs.map((_, i) => 250 + i / 50), days: meter },
    ],
  };
}
