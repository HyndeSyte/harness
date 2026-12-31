// The house and its sealed parcel (house.ts): the shape, the five kinds, what a gap and a silence are, what the site's
// host could learn, and the private list. Made-up rooms and numbers only.
import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fromBase64 } from "./canonical";
import { isHouseKey,
  DAYS_SENT, fitsKind, type House, HOUSE, HOUSE_BYTES_MAX, HOUSE_KINDS, HOUSE_PARCEL_MAX, houseList, houseProblem, type HouseRead, onlyKnownHouse, openHouse,
  QUARTER_MS, QUARTERS_SENT, QUIET_MS, READS_MAX, sealHouse, silentAt, STALE_MS, tenth,
} from "./house";
import { bodyBytes } from "./sealed";
import { KEYS_MAX, makeBoxPair, rawOf } from "./talk";

const DEV = "0123456789abcdef", MADE = "2027-01-07T14:05:00Z", T = Date.parse(MADE);
const at = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const read = (over: Partial<HouseRead> = {}): HouseRead => ({ k: "zebra_temp", name: "Zebra room", room: "Barn", kind: "temp", low: 60, high: 75, val: 68.5, at: MADE, qs: [68, null, 68.5], days: [null, [61, 72.5, 67]], ...over });
const unit = (over: Partial<HouseRead> = {}) => read({ k: "zebra_unit", name: "Barn heat", kind: "unit", val: 68, state: "heating", ...over });
const house = (over: Partial<House> = {}): House => ({ v: 1, made: MADE, tz: "America/New_York", deg: "F", heard: MADE, q0: "2027-01-07T13:30:00Z", d0: "2027-01-06", reads: [read(), unit()], ...over });
type Loose = Record<string, unknown>;
const loose = (over: Loose, r: Loose = {}): unknown => { const h = house(); return { ...h, reads: h.reads.map((x, i) => (i ? x : { ...x, ...r })), ...over }; };

describe("the shape", () => {
  test("a reading's key is a plain short word, and never a name JavaScript keeps for itself", () => {
    for (const k of ["den_t", "2f_h", "a", "z".repeat(40)]) expect(isHouseKey(k)).toBe(true);
    for (const k of ["", "__proto__", "_a", "Den", "den t", "den-t", "sensor.den", "z".repeat(41), 4, null]) expect(isHouseKey(k)).toBe(false);
  });
  test("a whole house, a silent reading, one that never spoke, a unit with no set temperature and an empty house are right", () => {
    const quiet = read({ k: "old", val: null, silent: true, at: "2027-01-05T02:00:00Z" }), never = read({ k: "new", val: null, silent: true, at: null });
    for (const h of [house(), house({ reads: [quiet, never, unit({ val: null, state: "off" }), unit({ k: "plain", state: undefined })] }), house({ reads: [], heard: null }), loose({ zebra: 1 })]) expect(houseProblem(h)).toBeNull();
  });
  const WRONG: [string, Loose, Loose?][] = [
    ["v:", { v: 2 }], ["made:", { made: "today" }], ["tz:", { tz: "Zebra/Barn" }], ["deg:", { deg: "K" }], ["heard:", { heard: "now" }], ["heard:", { heard: undefined }],
    ["heard: later", { heard: "2027-01-07T14:05:01Z" }], ["reads[0]: at: later", {}, { at: "2027-01-07T14:05:01Z" }], ["reads[0]: at: too old", {}, { at: "2027-01-07T02:05:00Z" }],
    ["qs:", { q0: "2027-01-07T14:15:00Z", reads: [{ ...read(), qs: [] }] }], ["days:", { d0: "2027-01-08", reads: [{ ...read(), days: [] }] }], ["qs:", { q0: "2027-01-07T14:15:00Z", reads: [] }],
    ["q0:", { q0: "2027-01-07T13:31:00Z" }], ["q0:", { q0: "2027-01-07" }], ["d0:", { d0: "2027-02-30" }], ["reads:", { reads: {} }], ["reads:", { reads: Array(READS_MAX + 1).fill(read()) }],
    ["qs:", { q0: "2027-01-07T13:45:00Z" }], ["days:", { d0: "2027-01-07" }], ["reads[1]: k:", { reads: [read(), read()] }], ["reads[0]: not", { reads: ["zebra"] }],
    ["reads[0]: k:", {}, { k: "Zebra room" }], ["reads[0]: name:", {}, { name: "" }], ["reads[0]: name:", {}, { name: "z".repeat(41) }], ["reads[0]: name:", {}, { name: "zebra.example/x" }],
    ["reads[0]: name:", {}, { name: "zebra@farm.example" }], ["reads[0]: room:", {}, { room: "a\nb" }], ["reads[0]: low:", {}, { low: "60" }], ["reads[0]: low:", {}, { low: 80 }], ["reads[0]: high:", {}, { high: 900 }],
    ["reads[0]: val:", {}, { val: "68" }], ["reads[0]: val:", {}, { val: Number.NaN }], ["reads[0]: val:", {}, { val: 900 }], ["reads[0]: val:", {}, { val: null }], ["reads[0]: val:", {}, { val: undefined }],
    ["reads[0]: state:", {}, { state: "heating" }], ["reads[1]: state:", { reads: [read(), { ...unit(), state: "unlocked" }] }], ["reads[0]: at:", {}, { at: "noon" }],
    ["reads[0]: silent:", {}, { silent: false }], ["reads[0]: silent:", {}, { silent: true }], ["reads[0]: silent:", {}, { at: null }], ["reads[1]: silent:", { reads: [read(), { ...unit(), val: null, silent: true }] }],
    ["reads[1]: qs:", { reads: [read(), unit({ qs: [1] })] }], ["reads[0]: qs:", {}, { qs: [68, undefined, 68] }], ["reads[0]: qs:", {}, { qs: [68, "gap", 68] }],
    ["reads[1]: days:", { reads: [read(), unit({ days: [] })] }], ["reads[0]: days:", {}, { days: [null, [72, 61, 67]] }], ["reads[0]: days:", {}, { days: [null, [61, 72, 80]] }], ["reads[0]: days:", {}, { days: [null, [61, 72]] }],
  ];
  test("each thing that can be wrong is named by its field, with no word of his", () => {
    for (const [field, over, r] of WRONG) {
      const p = String(houseProblem(loose(over, r)));
      expect([field, over, r, p.startsWith(field)]).toEqual([field, over, r, true]);
      expect(/zebra|unlocked|68|72/i.test(p)).toBe(false);
    }
  });
  test("five kinds: no device takes a door, a lock, motion, who is home, a camera or a light", () => {
    expect([...HOUSE_KINDS].sort()).toEqual(["energy", "humid", "power", "temp", "unit"]);
    for (const kind of ["door", "lock", "motion", "presence", "camera", "person", "light", "cover", "alarm", "binary_sensor", "toString", ""]) expect(houseProblem(loose({}, { kind }))).toBe("reads[0]: kind: not one of the five");
  });
  test("a number is one its kind can be", () => {
    expect([fitsKind("humid", 0), fitsKind("humid", 101), fitsKind("humid", -1), fitsKind("temp", -40), fitsKind("energy", -1), fitsKind("power", -300), fitsKind("temp", Infinity), fitsKind("temp", "7")]).toEqual([true, false, false, true, false, true, false, false]);
    expect([tenth(68.449), Object.is(tenth(-0.01), 0)]).toEqual([68.4, true]);
  });
  test("a silent reading is silent since its last real word; with nothing heard for half an hour every one is, on a page left open too", () => {
    const h = house(), r = h.reads[0];
    expect([silentAt(h, r, T), silentAt(h, r, T + QUIET_MS - 1), silentAt(h, r, T + QUIET_MS)]).toEqual([null, null, { since: MADE }]);
    expect(silentAt(h, read({ val: null, silent: true, at: null }), T)).toEqual({ since: null });
    expect(silentAt(house({ heard: null }), r, T)).toEqual({ since: MADE });
  });
  test("one dead sensor in a live house is silent by its own age, each kind by its own; a device's slow clock hides nothing", () => {
    for (const kind of HOUSE_KINDS) {
      const r = read({ kind, val: 50, at: at(T - STALE_MS[kind] + 60_000) }), h = house({ reads: [r] });
      expect(houseProblem(house({ reads: [{ ...r, low: undefined, high: undefined, qs: [], days: [] }] }))).toBeNull();
      expect([silentAt(h, r, T), silentAt(h, r, T + 59_999), silentAt(h, r, T + 60_000)]).toEqual([null, null, { since: r.at }]);
      expect(silentAt(h, read({ kind, at: at(T - STALE_MS[kind]) }), T - 9e9)).toEqual({ since: at(T - STALE_MS[kind]) });
      expect(STALE_MS[kind]).toBeGreaterThan(8 * 3_600_000); // a night with no change isn't a dead sensor
    }
  });
});

describe("the parcel", () => {
  test("only an added device opens it; only the named fields go; every house is one size, the fullest one too", async () => {
    const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
    const boxes = { [DEV]: await rawOf(box.publicKey) }, inbox = await rawOf(pi.publicKey);
    const extra = { ...house(), note: "zebra secret", reads: [{ ...read(), entity: "sensor.zebra" }] };
    const p = await sealHouse(pi.privateKey, extra, boxes, T);
    expect(await openHouse(box.privateKey, inbox, DEV, p)).toEqual({ ...house(), reads: [read()] });
    expect(await openHouse((await makeBoxPair()).privateKey, inbox, DEV, p)).toBe("unreadable");
    expect(/zebra|sensor|68|New_York/i.test(JSON.stringify({ ...p, id: "", ct: "", iv: "", keys: "" }))).toBe(false);
    const wide = (i: number) => read({ k: `z${i}_`.padEnd(40, "0"), name: "\u5BBF".repeat(40), room: "\u5BBF".repeat(40), kind: "energy", low: 1_234_567.8, high: 9_876_543.2, val: 9_876_543.2, qs: Array(QUARTERS_SENT).fill(9_876_543.2), days: Array(DAYS_SENT).fill([9_876_543.2, 9_876_543.2, 9_876_543.2]) });
    const full = house({ q0: at(T - 5 * 60_000 - (QUARTERS_SENT - 1) * QUARTER_MS), d0: "2026-12-04", reads: Array.from({ length: READS_MAX }, (_, i) => wide(i)) });
    expect(houseProblem(full)).toBeNull();
    expect(bodyBytes(onlyKnownHouse(full)).length).toBeLessThan(HOUSE_BYTES_MAX);
    const many = Object.fromEntries(Array.from({ length: KEYS_MAX }, (_, i) => [i.toString(16).padStart(16, "0"), boxes[DEV]]));
    const big = await sealHouse(pi.privateKey, full, many, T);
    expect(JSON.stringify(big).length + 400).toBeLessThan(HOUSE_PARCEL_MAX);
    expect(fromBase64(big.ct).length).toBe(fromBase64(p.ct).length);
    expect(fromBase64((await sealHouse(pi.privateKey, house({ reads: [] }), boxes, T)).ct).length).toBe(fromBase64(p.ct).length);
    await expect(sealHouse(pi.privateKey, house({ deg: "K" as "F" }), boxes, T)).rejects.toThrow("deg");
  });
  test("no page of the app is at the parcel's path, where the Worker answers", () => {
    const pages = readdirSync(`${import.meta.dir}/../app/src/app`).map((f) => `/${f.replace(/\.tsx$/, "")}`);
    expect(pages).toContain("/roadmap");
    expect(pages).not.toContain(HOUSE.path);
  });
});

describe("the private list", () => {
  const item = { k: "zebra_temp", name: " Zebra  room ", room: "Barn", kind: "temp", low: 60, high: 75.04 };
  test("a good line is kept, an empty field is one left out, and a bad line costs only itself", () => {
    const bad = [["zebra", "not a"], [{ ...item, k: "Bad key" }, "k:"], [{ ...item, k: "d", kind: "door" }, "kind:"], [{ ...item, k: "d", kind: "lock" }, "kind:"], [{ ...item, k: "d", kind: undefined }, "kind:"], [{ ...item, k: "d", name: 7 }, "name:"],
      [{ ...item, k: "d", room: "zebra.example/x" }, "room:"], [{ ...item, k: "d", low: 80 }, "low, high:"], [{ ...item, k: "d", high: "75" }, "low, high:"], [item, "k: a key twice"]] as const;
    const got = houseList({ v: 1, tz: "America/New_York", deg: "F", read: [item, ...bad.map(([b]) => b), { k: "plug", name: "Pump", kind: "power", room: null, low: null }] });
    expect(got?.list).toEqual({ tz: "America/New_York", deg: "F", read: [{ k: "zebra_temp", name: "Zebra room", room: "Barn", kind: "temp", low: 60, high: 75 }, { k: "plug", name: "Pump", kind: "power" }] });
    expect(got?.left.length).toBe(bad.length);
    bad.forEach(([, why], i) => expect(got?.left[i]).toStartWith(`read[${i + 1}]: ${why}`));
    expect(/zebra|door|barn/i.test(String(got?.left))).toBe(false);
  });
  test("more than fit are left out; a list that isn't one is null", () => {
    const got = houseList({ v: 1, tz: "UTC", read: Array.from({ length: READS_MAX + 2 }, (_, i) => ({ ...item, k: `z${i}` })) });
    expect([got?.list.read.length, got?.left.length, got?.list.deg]).toEqual([READS_MAX, 2, undefined]);
    expect(["K", 7, null, "C"].map((deg) => houseList({ v: 1, tz: "UTC", deg, read: [] })?.left)).toEqual([["deg: not F or C"], ["deg: not F or C"], [], []]);
    for (const d of [null, [], "zebra", { v: 2, tz: "UTC", read: [] }, { v: 1, read: [] }, { v: 1, tz: "Zebra", read: [] }, { v: 1, tz: "UTC", read: {} }]) expect(houseList(d)).toBeNull();
  });
});
