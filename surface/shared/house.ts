// The house on the site: each room's temperature and humidity, each heating and cooling unit, the plugs that measure, and
// what has gone silent. The fourth sealed page (sealed.ts), at /readings on the Worker, made at home for his added devices.
//
// What always holds:
// - The site's host sees no word and no number: every parcel is one size (HOUSE_BYTES_MAX). It sees when one comes.
// - Five kinds and no more: a door, a lock, motion, who is home, a camera and a light have no kind here. What is checked
//   here is the kind's label and that the number fits it, not which device the number came from.
// - A gap is null. Nothing here fills one, and a reading that is silent shows no number as if it were now.
// - Each reading ages by its own `at`: one dead sensor in a live house is silent (STALE_MS), whatever else still speaks.
// - A problem names a field and its place, never a name or a number of his, so it can be logged.
import { isPlainObject } from "./canonical";
import { isText, read, tidy } from "./plain";
import { bodyBytes, dayAt, dayNumber, isDay, isMoment, open, seal, type Road, type Sealed } from "./sealed";

export const HOUSE_V = 1;
export const PURPOSE_HOUSE = "heycain-house";
export const READS_MAX = 50; // with full histories and the longest names and numbers, this many still fit (house.test.ts)
export const HOUSE_BYTES_MAX = 192 * 1024;
export const HOUSE_PARCEL_MAX = 288 * 1024;
export const QUARTER_MS = 15 * 60_000;
export const QUARTERS_SENT = 192; // two days; the App keeps eight
export const DAYS_SENT = 35; // five weeks; the App keeps 400 days
export const QUIET_MS = 30 * 60_000; // with nothing at all from the house for this long, no reading stands as now
const HOUR_MS = 60 * 60_000;

export const HOUSE_KINDS = ["temp", "humid", "power", "energy", "unit"] as const;
export type HouseKind = (typeof HOUSE_KINDS)[number];
// How long after its own last word a reading still stands as now. `at` is when the device last reported, which moves when
// the number stays the same, so this only has to outlast the slowest report: a battery sensor in a still room speaks about
// once an hour, some only when the number changes, and a night can pass between two changes. A plug with nothing running
// and a unit that is off can say nothing for most of a day.
export const STALE_MS: Readonly<Record<HouseKind, number>> = {
  temp: 12 * HOUR_MS, humid: 12 * HOUR_MS, power: 24 * HOUR_MS, energy: 24 * HOUR_MS, unit: 24 * HOUR_MS,
};
export const isStale = (kind: HouseKind, at: string, now: number): boolean => now - Date.parse(at) >= STALE_MS[kind];
// The numbers each kind can hold. temp: degrees as Home Assistant shows them. humid: percent. power: watts, below zero when
// it gives. energy: kilowatt hours on the meter so far, never what was used today. unit: the temperature it is set to.
export const HOUSE_RANGE: Readonly<Record<HouseKind, readonly [number, number]>> = {
  temp: [-100, 250], humid: [0, 100], power: [-100_000, 1_000_000], energy: [0, 9_999_999], unit: [-100, 250],
};
// What a unit can say it is doing or set to, in Home Assistant's own words.
export const UNIT_STATES = ["off", "heat", "cool", "heat_cool", "auto", "dry", "fan_only", "idle", "heating", "cooling", "drying", "fan", "preheating", "defrosting"] as const;

export type DaySpan = [low: number, high: number, mean: number];
export interface HouseRead {
  k: string; // its key, from the private list
  name: string; // the name he sees
  room?: string;
  kind: HouseKind;
  low?: number; // his usual range, only where he has one
  high?: number;
  val: number | null; // now. Null: silent, or a unit with no set temperature
  state?: (typeof UNIT_STATES)[number]; // units only, and only when it is a word known here
  at: string | null; // the last time it said anything real; null: never
  silent?: true; // it says nothing now: "silent since `at`"
  qs: (number | null)[]; // one for each quarter hour from the house's q0 on
  days: (DaySpan | null)[]; // one for each day from the house's d0 on; the last can be today so far
}
export interface House {
  v: typeof HOUSE_V;
  made: string;
  tz: string;
  deg?: "F" | "C"; // left out when the list doesn't say which
  heard: string | null; // when Home Assistant last sent anything; null: never
  q0: string; // when the first quarter hour starts
  d0: string; // the first day
  reads: HouseRead[]; // in the list's order
}

export const isHouseKey = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9][a-z0-9_]{0,39}$/.test(v);
export const isHouseKind = (v: unknown): v is HouseKind => HOUSE_KINDS.some((k) => k === v);
export const isUnitState = (v: unknown): v is (typeof UNIT_STATES)[number] => UNIT_STATES.some((s) => s === v);
export const isHouseName = (v: unknown): v is string => isText(v, 40) && !/[^\s@]@[^\s@]/.test(read(v));
export const fitsKind = (kind: HouseKind, v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= HOUSE_RANGE[kind][0] && v <= HOUSE_RANGE[kind][1];
export const tenth = (v: number) => Math.round(v * 10) / 10 + 0; // the + 0 turns -0 into 0

// Whether a reading is silent at `now`, and since when (null: it never spoke). A page left open, or a parcel nobody
// replaced, goes silent by itself: it never shows old numbers as if they were now. A device whose clock is behind counts
// from when the parcel was made.
export function silentAt(h: House, r: HouseRead, now: number): { since: string | null } | null {
  const n = Math.max(now, Date.parse(h.made));
  return r.silent || r.at === null || isStale(r.kind, r.at, n) || h.heard === null || n - Date.parse(h.heard) >= QUIET_MS ? { since: r.at } : null;
}

const READ_FIELDS = ["k", "name", "room", "kind", "low", "high", "val", "state", "at", "silent", "qs", "days"] as const;
const FIELDS = ["v", "made", "tz", "deg", "heard", "q0", "d0", "reads"] as const;

function readProblem(r: unknown, kinds: { quarters: number; days: number }, made: number): string | null {
  if (!isPlainObject(r)) return "not a reading";
  if (!isHouseKey(r.k)) return "k: not a key";
  if (!isHouseName(r.name)) return "name: not one plain line of at most 40 characters with no link or address";
  if (r.room !== undefined && !isHouseName(r.room)) return "room: not one plain line of at most 40 characters with no link or address";
  const kind = r.kind;
  if (!isHouseKind(kind)) return "kind: not one of the five";
  for (const f of ["low", "high"] as const) if (r[f] !== undefined && !fitsKind(kind, r[f])) return `${f}: not a number of its kind`;
  if (typeof r.low === "number" && typeof r.high === "number" && r.low > r.high) return "low: over high";
  if (r.val !== null && !fitsKind(kind, r.val)) return "val: not a number of its kind";
  if (r.state !== undefined && (kind !== "unit" || !isUnitState(r.state))) return "state: not one it knows";
  if (r.at !== null && !isMoment(r.at)) return "at: not a moment";
  if (r.silent !== undefined && r.silent !== true) return "silent: not true or left out";
  if (r.silent ? r.val !== null || r.state !== undefined : r.at === null) return "silent: doesn't go with the rest";
  if (typeof r.at === "string" && Date.parse(r.at) > made) return "at: later than made";
  if (typeof r.at === "string" && !r.silent && isStale(kind, r.at, made)) return "at: too old to stand as now";
  if (r.val === null && !r.silent && kind !== "unit") return "val: nothing, and not silent";
  if (!Array.isArray(r.qs) || r.qs.length !== kinds.quarters) return "qs: not as many as the rest";
  if (r.qs.some((q) => q !== null && !fitsKind(kind, q))) return "qs: not a number of its kind";
  if (!Array.isArray(r.days) || r.days.length !== kinds.days) return "days: not as many as the rest";
  const day = (d: unknown) => d === null || (Array.isArray(d) && d.length === 3 && d.every((n) => fitsKind(kind, n)) && d[0] <= d[2] && d[2] <= d[1]);
  return r.days.every(day) ? null : "days: not low, high and mean";
}
// What is wrong with a house, or null: a field and its place, never what is in it. A field it doesn't know is no fault.
export function houseProblem(d: unknown): string | null {
  if (!isPlainObject(d)) return "not a house";
  if (d.v !== HOUSE_V) return "v: not version 1";
  if (!isMoment(d.made)) return "made: not a moment";
  const day = dayAt(d.tz);
  if (!day) return "tz: not a time zone";
  if (d.deg !== undefined && d.deg !== "F" && d.deg !== "C") return "deg: not F or C";
  const made = Date.parse(d.made);
  if (d.heard !== null && !isMoment(d.heard)) return "heard: not a moment";
  if (d.heard !== null && Date.parse(d.heard) > made) return "heard: later than made";
  if (!isMoment(d.q0) || Date.parse(d.q0) % QUARTER_MS) return "q0: not the start of a quarter hour";
  if (!isDay(d.d0)) return "d0: not a day";
  if (!Array.isArray(d.reads) || d.reads.length > READS_MAX) return `reads: not at most ${READS_MAX}`;
  const first: unknown = d.reads[0];
  const long = (f: "qs" | "days") => { const v = isPlainObject(first) ? first[f] : null; return Array.isArray(v) ? v.length : 0; };
  const [quarters, days] = [long("qs"), long("days")];
  if (quarters > QUARTERS_SENT || Date.parse(d.q0) + Math.max(quarters - 1, 0) * QUARTER_MS > made) return "qs: more than there can be";
  if (days > DAYS_SENT || dayNumber(d.d0) + Math.max(days - 1, 0) > dayNumber(day(d.made))) return "days: more than there can be";
  const keys = new Set<unknown>();
  for (const [i, r] of d.reads.entries()) {
    const p = readProblem(r, { quarters, days }, made) ?? (keys.has(r.k) ? "k: a key twice" : null);
    if (p) return `reads[${i}]: ${p}`;
    keys.add(r.k);
  }
  return bodyBytes(known(d)).length > HOUSE_BYTES_MAX ? `reads: over ${HOUSE_BYTES_MAX} bytes as sealed` : null;
}

const pick = (o: unknown, fields: readonly string[]): unknown => (isPlainObject(o) ? Object.fromEntries(fields.filter((f) => Object.hasOwn(o, f)).map((f) => [f, o[f]])) : o);
function known(d: object): object {
  const o = pick(d, FIELDS);
  return isPlainObject(o) && Array.isArray(o.reads) ? { ...o, reads: o.reads.map((r) => pick(r, READ_FIELDS)) } : d;
}
// Only the fields named above, at both levels: what is sealed. Call it on a house houseProblem passed.
export const onlyKnownHouse = (d: House): House => known(d) as House;

// The private list, `state/house.json` in the record: which readings he sees, by what name, in which room.
export interface HouseItem { k: string; name: string; room?: string; kind: HouseKind; low?: number; high?: number }
export interface HouseList { tz: string; deg?: "F" | "C"; read: HouseItem[] }
export const HOUSE_LIST_V = 1;
// One bad line never costs the rest: it is left out, and `left` says which and why by place and field, for the log. A kind
// that isn't one of the five is left out here, so a line that says door never gets to the site.
export function houseList(d: unknown): { list: HouseList; left: string[] } | null {
  if (!isPlainObject(d) || d.v !== HOUSE_LIST_V || typeof d.tz !== "string" || !dayAt(d.tz) || !Array.isArray(d.read)) return null;
  const left: string[] = [];
  const items = new Map<string, HouseItem>();
  for (const [i, raw] of d.read.entries()) {
    const no = (why: string) => { left.push(`read[${i}]: ${why}`); };
    if (!isPlainObject(raw)) { no("not a reading"); continue; }
    const { k, kind, low, high } = raw;
    const [name, room] = [raw.name, raw.room].map((s) => (typeof s === "string" ? tidy(s) : s ?? ""));
    if (!isHouseKey(k)) no("k: not a key");
    else if (!isHouseKind(kind)) no("kind: not one of the five");
    else if (!isHouseName(name)) no("name: not a short plain line");
    else if (room !== "" && !isHouseName(room)) no("room: not a short plain line");
    else if ([low, high].some((n) => n !== undefined && n !== null && !fitsKind(kind, n)) || (typeof low === "number" && typeof high === "number" && low > high)) no("low, high: not a range of its kind");
    else if (items.has(k)) no("k: a key twice");
    else if (items.size >= READS_MAX) no("more than fit");
    else items.set(k, { k, name, ...(room === "" ? {} : { room }), kind, ...(typeof low === "number" ? { low: tenth(low) } : {}), ...(typeof high === "number" ? { high: tenth(high) } : {}) });
  }
  if (d.deg !== undefined && d.deg !== null && d.deg !== "F" && d.deg !== "C") left.push("deg: not F or C");
  const deg = d.deg === "F" || d.deg === "C" ? { deg: d.deg } as const : {};
  return { list: { tz: d.tz, ...deg, read: [...items.values()] }, left };
}

export const HOUSE: Road<House, typeof PURPOSE_HOUSE> = {
  purpose: PURPOSE_HOUSE,
  info: "heycain-house v1",
  signedAs: "heycain-house-upload v1\n",
  path: "/readings", // not /house: a page of the app is there
  name: "readings of his home",
  over: "the readings of his home are over",
  bodyMax: HOUSE_BYTES_MAX,
  padStep: HOUSE_BYTES_MAX,
  parcelMax: HOUSE_PARCEL_MAX,
  problem: houseProblem,
  known: onlyKnownHouse,
  made: (d) => d.made,
};
export type HouseParcel = Sealed<typeof PURPOSE_HOUSE>;
export const sealHouse = (inboxPriv: CryptoKey, house: House, boxes: Record<string, string>, n = Date.now()) => seal(HOUSE, inboxPriv, house, boxes, n);
export const openHouse = (boxPriv: CryptoKey, inbox: string, device: string, p: HouseParcel) => open(HOUSE, boxPriv, inbox, device, p);
