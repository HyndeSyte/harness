import { houseProblem, type House, type HouseRead } from "../../shared/house";
import { makeHouse } from "../src/dev/fixture";
import { drawn, gaps, houseHead, isUnmeasured, nearest, offOf, outOf, plugs, quiet, roomAt, roomHead, rooms, series, silentLine, spoken, tiles, unitLine, usedLine, values } from "../src/house";

const now = new Date(2027, 0, 5, 14, 7);
const house = makeHouse(now);
const read = (k: string, h = house) => h.reads.find((r) => r.k === k)!;
const plain = (s: string | null) => s?.replaceAll("\u00a0", " ") ?? null;
const withRead = (k: string, over: Partial<HouseRead>, h: House = house): House => ({ ...h, reads: h.reads.map((r) => (r.k === k ? { ...r, ...over } : r)) });
const only = (...ks: string[]): House => ({ ...house, reads: house.reads.filter((r) => ks.includes(r.k)) });
const later = (min: number) => new Date(now.getTime() + min * 60_000);

test("the made-up house is one the site would take", () => expect(houseProblem(house)).toBeNull());

test("readings make rooms, a tile for each thermometer with the room's units, and the plugs", () => {
  expect(rooms(house).map((r) => r.name)).toEqual(["Front room", "Study", "Attic", "Cellar", "Outside", "Guest room", "Pump house"]);
  expect(tiles(rooms(house)).map((t) => [t.spot.name, t.units.length])).toEqual([["Front room", 1], ["Study", 1], ["Attic", 0], ["Seed shelf", 0], ["Cellar floor", 0], ["Outside", 0], ["Guest unit", 1]]);
  expect(plugs(rooms(house)).map((p) => [p.spot.name, !!p.spot.power, !!p.spot.energy])).toEqual([["Water pump", true, true]]);
  expect(roomAt(house, "4")!.name).toBe("Cellar");
  expect([roomAt(house, "0"), roomAt(house, "99"), roomAt(house, undefined), roomAt(house, "Cellar")]).toEqual([null, null, null, null]);
  // Two thermometers by one name in one room stay two.
  const two = { ...house, reads: [read("r1"), { ...read("r1"), k: "r1b" }] };
  expect(tiles(rooms(two)).length).toBe(2);
});

test("a silent reading is named with since when and shows no number", () => {
  expect(plain(silentLine(house, read("r7"), now))).toBe("Silent since 6:45 AM");
  expect(silentLine(house, read("r1"), now)).toBeNull();
  expect(silentLine(house, { ...read("r7"), at: null }, now)).toBe("Nothing has come from it yet");
  // The copy is old: the thing isn't called silent.
  expect(plain(silentLine(house, read("r1"), later(40)))).toBe("Last heard 2:03 PM");
  expect(plain(unitLine(house, read("r3"), later(40)))).toBe("Last heard 2:03 PM");
});

test("a unit says what it is doing and what it is set to", () => {
  const at = (state: HouseRead["state"], val: number | null) => unitLine(house, { ...read("r3"), state, val }, now);
  expect([at("heating", 70), at("idle", 66), at("off", 60), at("heat", null), at("heat", 71), at("auto", 68), at(undefined, 68)]).toEqual([
    "Heating to 70\u00b0", "Resting, set at 66\u00b0", "Off", "Set to heat", "Set to heat at 71\u00b0", "Set to run by itself, set at 68\u00b0", "On, doing something this page has no word for, set at 68\u00b0",
  ]);
});

test("the finding: what is off and since when, or that all report, or that nothing here is from now", () => {
  expect(offOf(house, now).map((o) => [o.name, plain(o.line)])).toEqual([
    ["Attic", "Silent since 6:45 AM"],
    ["Seed shelf", expect.stringMatching(/^6\d%, too damp since .*\. Usually 45% to 60%$/)],
  ]);
  expect(houseHead(house, now)).toEqual({ finding: "Two things at home are off", sub: "Of three units, one is heating." });
  const one = houseHead(only("r1", "r2", "r7", "r8"), now);
  expect([plain(one.finding), one.sub]).toEqual(["Attic: silent since 6:45 AM", "Every other reading is coming in."]);
  // One half of a pair names the half.
  expect(plain(houseHead(only("r1", "r7", "r8"), now).finding)).toBe("Attic: silent since 6:45 AM");
  const half = { ...house, reads: [{ ...read("r4"), qs: read("r1").qs }, { ...read("r8"), name: "Study", room: "Study" }] };
  expect(plain(houseHead(half, now).finding)).toBe("Study: humidity silent since 6:45 AM");
  expect(plain(offOf(half, now)[0].line)).toBe("Humidity: silent since 6:45 AM");
  // With no range anywhere it never says all is well.
  expect(houseHead(only("r1", "r2", "r3"), now)).toEqual({ finding: "Every reading is coming in", sub: "The unit is heating." });
  // One range among several isn't every room's.
  expect(houseHead(withRead("r10", { high: 80 }, only("r1", "r10")), now).finding).toBe("Every reading is coming in");
  expect(houseHead(withRead("r1", { high: 80 }, only("r1")), now).finding).toBe("Every room is in its usual range");
  expect(houseHead(only("r6"), now).sub).toBe("The unit isn't heating or cooling.");
  expect(houseHead(only(), now).finding).toBe("No readings are set up yet");
});

test("an old copy says when it is from; a house home called silent says that; neither judges anything", () => {
  const t = later(45);
  expect(plain(houseHead(house, t).finding)).toBe("These readings are from 2:03 PM");
  expect(offOf(house, t)).toEqual([]);
  const said: House = { ...house, made: later(40).toISOString().replace(/\.\d+Z/, "Z") };
  expect(quiet(said, t)!.home).toBe(true);
  expect(plain(houseHead(said, t).finding)).toBe("The house has been silent since 2:03 PM");
  expect(houseHead({ ...house, heard: null }, now).finding).toBe("The house has sent nothing yet");
  expect(plain(roomHead(house, rooms(house)[0], t).finding)).toBe("Front room, as it was 2:03 PM");
  expect(quiet(house, now)).toBeNull();
});

test("out of its range: since when goes back only as far as the line does", () => {
  const n = read("r10").qs.length;
  const damp = (qs: (number | null)[]) => plain(offOf(withRead("r10", { val: 66, qs }, only("r10")), now)[0].line);
  expect(damp(Array.from({ length: n }, (_, i) => (i < n - 8 ? 50 : 66)))).toBe("66%, too damp since 12:15 PM. Usually 45% to 60%");
  expect(damp(Array.from({ length: n }, (_, i) => (i < n - 8 ? null : 66)))).toBe("66%, too damp since 12:15 PM or before. Usually 45% to 60%");
  expect(damp(Array.from({ length: n }, () => null))).toBe("66%, too damp. Usually 45% to 60%");
});

test("a plug that never measured anything says so and no more; one that has, by its watts or its meter, still says its watts", () => {
  const zero = (over: Partial<HouseRead> = {}, meter: Partial<HouseRead> = {}): House => ({
    ...house,
    reads: house.reads.map((r) => (r.kind === "power" ? { ...r, val: 0, qs: r.qs.map(() => 0), days: r.days.map(() => [0, 0, 0]), ...over } : r.kind === "energy" ? { ...r, val: 0, qs: r.qs.map(() => 0), days: r.days.map(() => [0, 0, 0]), ...meter } : r)),
  });
  const said = (h: House) => plain(roomHead(h, rooms(h)[6], now).finding);
  expect(said(zero())).toBe("Water pump: no power measured in the last week");
  const [p, e] = ["power", "energy"].map((k) => house.reads.find((r) => r.kind === k)!);
  const short = { days: p.days.map((_, i): [number, number, number] | null => (i > p.days.length - 7 ? [0, 0, 0] : null)) };
  expect(said(zero(short))).toBe("Water pump: no power measured yet");
  expect(said(zero({}, { val: null, qs: e.qs.map(() => null), days: e.days.map(() => null) }))).toBe("Water pump: no power measured in the last week");
  for (const h of [
    zero({ qs: p.qs.map((_, i) => (i === 3 ? 5 : 0)) }),
    zero({ days: p.days.map((_, i) => [0, i === 2 ? 900 : 0, 0]) }),
    zero({}, { val: 41, qs: e.qs.map(() => 41), days: e.days.map(() => [41, 41, 41]) }), // idle all this while, but it can measure
    zero(short, { val: 41 }),
    zero({}, { qs: e.qs.map((_, i) => (i < 9 ? 41 : 0)) }),
    zero({}, { days: e.days.map((_, i) => [40 + i / 100, 40 + i / 100, 40]) }),
  ])
    expect(said(h)).toBe("Water pump is using 0 watts");
  expect(said(zero({ val: 3 }))).toBe("Water pump is using 3 watts");
  const quiet = zero({ val: null, silent: true });
  expect(said(quiet)).toMatch(/^Water pump: power silent since/);
  expect([zero(), quiet].map((h) => isUnmeasured(rooms(h)[6].spots.find((s) => s.power)!))).toEqual([true, false]);
});

test("a room's own finding", () => {
  const head = (n: number, h = house) => { const x = roomHead(h, rooms(h)[n - 1], now); return [plain(x.finding), plain(x.sub)]; };
  expect(head(1)).toEqual([expect.stringMatching(/^Front room is \d\d\u00b0$/), expect.stringMatching(/^Humidity \d\d%\. Front room unit: heating to 70\u00b0\.$/)]);
  expect(head(3)).toEqual(["Attic: silent since 6:45 AM", null]);
  expect(head(6)).toEqual(["Guest unit: off", null]);
  expect(head(7)).toEqual(["Water pump is using 2.4 watts", null]);
  expect(head(1, only("r11"))[0]).toBe("Cellar floor is at 49% humidity".replace("49", String(Math.round(read("r11").val!))));
});

test("a day's line keeps its gap, in the drawing and in words", () => {
  const s = series(house, read("r4"), "day", now);
  expect(s.points.length).toBe(96);
  expect(gaps(s).length).toBe(1);
  expect(plain(spoken(s))).toMatch(/^Between \d\d\u00b0 and \d\d\u00b0 over the last day\. Nothing came from 1:45 AM to 6:15 AM\.$/);
  const d = drawn(s, 300, 120);
  expect(d.runs.length).toBe(2);
  expect(d.dots).toEqual([]);
  // A value with nothing on either side is a dot, never joined.
  const alone = drawn({ ...s, points: s.points.map((p, i) => (i === 40 || i > 80 ? p : { ...p, v: null, low: null, high: null })) }, 300, 120);
  expect([alone.runs.length, alone.dots.length]).toEqual([1, 1]);
  expect(values(s).length).toBe(24);
  expect(values(s).filter((v) => v.value === "Nothing came").length).toBe(4);
});

test("a copy that is old ends in a gap up to now, and one a quarter hour behind doesn't", () => {
  expect(plain(spoken(series(house, read("r1"), "day", later(180))))).toMatch(/Nothing since 2:03 PM\.$/);
  expect(gaps(series(house, read("r1"), "day", later(20)))).toEqual([]);
  expect(spoken(series(house, read("r1"), "day", later(3 * 1440)))).toBe("Nothing came in the last day.");
  expect(drawn(series(house, read("r1"), "day", later(3 * 1440)), 300, 120).runs).toEqual([]);
});

test("a week is a mean for each day with its spread, and a day nothing came is a gap", () => {
  const s = series(house, read("r4"), "week", now);
  expect(s.points.map((p) => p.name)).toEqual(["Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Monday", "Today so far"]);
  expect(spoken(s)).toMatch(/over the last week\. Nothing came on Saturday\.$/);
  const d = drawn(s, 300, 120);
  expect([d.runs.length, d.band.length, d.dots.length]).toEqual([2, 2, 6]);
  expect(values(s)[0].name).toBe("Today so far");
  expect(values(s)[3]).toEqual({ name: "Saturday", value: "Nothing came" });
});

test("a meter is told as use in a day, never as its total, and one that started over says nothing", () => {
  expect(plain(usedLine(house, read("r15"), now))).toBe("Used 1.8 kWh today so far and 1.8 kWh yesterday.");
  const days = read("r15").days;
  const over = withRead("r15", { days: [...days.slice(0, -1), [0, 262, 100]] });
  expect(plain(usedLine(over, read("r15", over), now))).toBe("Used 1.8 kWh yesterday.");
  expect(plain(spoken(series(house, read("r15"), "week", now)))).toBe("12.6 kWh in the last week.");
  // A silent or old meter has no today and no yesterday, and its week leaves out the day it stopped on.
  const mute = withRead("r15", { silent: true, val: null });
  for (const [h, t] of [[mute, now], [house, later(180)]] as const) {
    expect(usedLine(h, read("r15", h), t)).toBe("What it used today isn't known.");
    expect(plain(spoken(series(h, read("r15", h), "week", t)))).toBe("At least 10.8 kWh in the last week. Part of it isn't known.");
  }
});

test("a touch finds the nearest value and never leaves the line", () => {
  const s = series(house, read("r1"), "day", now);
  expect([nearest(s, -50, 300), nearest(s, 5, 300), nearest(s, 150, 300), nearest(s, 900, 300)]).toEqual([0, 0, 48, 95]);
});

test("a meter's day is what went through it, not its totals", () => {
  const day = (qs: HouseRead["qs"]) => {
    const h = withRead("r15", { qs });
    return series(h, read("r15", h), "day", now);
  };
  const { qs } = read("r15");
  const whole = day(qs);
  expect([plain(spoken(whole)), plain(values(whole)[5].value)]).toEqual(["1.9 kWh in the last day.", "0.1 kWh"]);
  const n = qs.length;
  const gone = day(qs.map((q, i) => (i === n - 9 ? null : q)));
  expect(gone.points.flatMap((p, i) => (p.v === null ? [i - gone.points.length] : []))).toEqual([-9, -8]);
  expect(plain(spoken(gone))).toBe("At least 1.9 kWh in the last day. Part of it isn't known.");
  // Started over: that quarter isn't known, and what came after it is.
  const over = day(qs.map((q, i) => (i < n - 9 ? q : (i - n + 9) / 50)));
  expect(over.points.filter((p) => p.v === null).length).toBe(1);
  expect(plain(spoken(over))).toMatch(/^At least 1\.9 kWh/);
  expect(spoken(day(qs.map(() => null)))).toBe("What it used in the last day isn't known.");
});

test("only a unit that says so isn't working: a mode is a setting, and a silent one is unknown", () => {
  const said = (...units: Partial<HouseRead>[]) => houseHead({ ...house, reads: [read("r1"), ...units.map((u, i) => ({ ...read("r6"), k: `u${i}`, ...u }))] }, now).sub;
  const mute: Partial<HouseRead> = { silent: true, val: null };
  expect(said({ state: "heat" })).toBe("The unit is set to heat.");
  expect(said({ state: undefined })).toBe("What the unit is doing isn't known.");
  expect(said({}, { state: "off" })).toBe("No unit is heating or cooling.");
  expect(said({}, { state: "cool" })).toBe("Of two units, one is set to cool.");
  expect(said({}, mute)).toMatch(/Of two units, one is unknown\.$/);
  expect(said(mute, mute)).toBe("What the units are doing isn't known.");
});

test("a reading is judged by the number shown, so the page never says too dry beside a number in the range", () => {
  const humid = (val: number) => outOf({ ...read("r1"), kind: "humid", low: 35, high: 60, val });
  expect([34.4, 34.5, 34.9, 35, 60.4, 60.5].map(humid)).toEqual(["too dry", null, null, null, null, "too damp"]);
  const power = (val: number) => outOf({ ...read("r1"), kind: "power", low: 2.5, high: 20, val });
  expect([2.44, 2.46, 9.9, 20.4, 20.6].map(power)).toEqual(["using less than usual", null, null, null, "using more than usual"]);
});
