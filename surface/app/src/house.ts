// The house on the site, as words and as lines to draw. Plain functions over the readings (surface/shared/house.ts).
//
// What always holds:
// - A silent reading shows no number: only that it is silent, and since when.
// - A gap stays a gap. No number is made up for a time nothing came.
// - Too warm, damp or more than usual is said only against a range the reading carries. With none, nothing is judged.
import { QUARTER_MS, QUIET_MS, silentAt, type House, type HouseRead } from "../../shared/house";
import { dayNumber } from "../../shared/sealed";
import { plusDays, todayAt } from "./calendar";
import { clock, madeWhen, oneTime, word } from "./time";

const Cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const list = (all: readonly string[]) => (all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`);

// --- rooms ------------------------------------------------------------------------------------------------------

// The name last tapped on the house's page, here in memory only: a room's page opens at it, or at its top when its place holds another by then.
export const tapped: { name?: string } = {};
// What stands at one place in a room under one name: a thermometer, a unit, or a plug.
export interface Spot {
  name: string;
  temp?: HouseRead;
  humid?: HouseRead;
  unit?: HouseRead;
  power?: HouseRead;
  energy?: HouseRead;
}
// n: its place in the list, which is its page's address. The address goes to the site's host, so it holds no name.
export interface Room {
  n: number;
  name: string;
  spots: Spot[];
}
export function rooms(h: House): Room[] {
  const all = new Map<string, Room>();
  for (const r of h.reads) {
    const name = r.room ?? r.name;
    const room = all.get(name) ?? { n: all.size + 1, name, spots: [] };
    all.set(name, room);
    const spot = room.spots.find((s) => s.name === r.name && !s[r.kind]);
    if (spot) spot[r.kind] = r;
    else room.spots.push({ name: r.name, [r.kind]: r });
  }
  return [...all.values()];
}
export const roomAt = (h: House, n: string | undefined) => rooms(h).find((r) => String(r.n) === n) ?? null;
export const isAir = (s: Spot) => !!(s.temp || s.humid);
export const isPlug = (s: Spot) => !!(s.power || s.energy);
const readsOf = (s: Spot) => [s.temp, s.humid, s.unit, s.power, s.energy].filter((r) => r !== undefined);

// One tile at a glance: each thermometer, with the room's units under its first one; a room with only a unit has one too.
export interface Tile {
  room: Room;
  spot: Spot;
  units: Spot[];
}
export const tiles = (all: readonly Room[]): Tile[] =>
  all.flatMap((room) => {
    const units = room.spots.filter((s) => s.unit);
    const air = room.spots.filter(isAir);
    return air.length ? air.map((spot, i) => ({ room, spot, units: i ? [] : units })) : units.map((spot) => ({ room, spot, units: [spot] }));
  });
// A plug that has measured nothing in all that is here, watts or meter: what is on it takes less than it can measure, or
// nothing is on it. Its "0 watts" would read as off, and that isn't known. A meter above nothing has measured before, so
// that plug's 0 watts is one.
export function isUnmeasured({ power, energy }: Spot): boolean {
  if (!power) return false;
  const all = [power, energy].flatMap((r) => (r ? [r.val, ...r.qs, ...r.days.flatMap((d) => d ?? [])] : []));
  return power.val === 0 && all.every((v) => !v);
}
export const unmeasuredLine = ({ power }: Spot) => `No power measured ${power!.days.filter((d) => d !== null).length < WEEK ? "yet" : "in the last week"}`;
export const UNMEASURED = "Whether it is on or off doesn't come here yet.";
export const plugs = (all: readonly Room[]) => all.flatMap((room) => room.spots.filter(isPlug).map((spot) => ({ room, spot })));

// --- numbers and words --------------------------------------------------------------------------------------------

export type Shown = "temp" | "humid" | "power" | "energy";
const round = (v: number, tenths: boolean) => (tenths ? Math.round(v * 10) / 10 : Math.round(v)) + 0;
const count = (v: number, tenths: boolean) => round(v, tenths).toLocaleString("en-US");
export const say = (kind: Shown, v: number): string =>
  kind === "temp" ? `${count(v, false)}\u00b0` : kind === "humid" ? `${count(v, false)}%` : kind === "energy" ? `${count(v, true)}\u00a0kWh` : `${count(v, Math.abs(v) < 10)}\u00a0${count(v, Math.abs(v) < 10) === "1" ? "watt" : "watts"}`;
const span = (kind: Shown, low: number, high: number) => (say(kind, low) === say(kind, high) ? `at ${say(kind, low)}` : `between ${say(kind, low)} and ${say(kind, high)}`);
const when = (iso: string, now: Date) => oneTime(madeWhen(iso, now).replace(/^(at|on) /, ""));
const at = (ms: number) => oneTime(clock(new Date(ms).toISOString()));

// What the reading says about being silent, or null while it speaks. Readings that are only old aren't called silent: it
// can be this device that is behind.
export function silentLine(h: House, r: HouseRead, now: Date): string | null {
  const s = silentAt(h, r, now.getTime());
  if (!s) return null;
  if (!s.since) return "Nothing has come from it yet";
  return `${r.silent ? "Silent since" : "Last heard"} ${when(s.since, now)}`;
}

const DOING: Record<NonNullable<HouseRead["state"]>, string> = {
  off: "Off", idle: "Resting", heating: "Heating", cooling: "Cooling", drying: "Drying the air", fan: "Fan running", preheating: "Warming up", defrosting: "Defrosting",
  heat: "Set to heat", cool: "Set to cool", heat_cool: "Set to heat or cool", auto: "Set to run by itself", dry: "Set to dry the air", fan_only: "Set to fan only",
};
// What a unit is doing, and the temperature it is set to when it has one and is on.
export function unitLine(h: House, r: HouseRead, now: Date): string {
  const silent = silentLine(h, r, now);
  if (silent) return silent;
  const doing = r.state ? DOING[r.state] : "On, doing something this page has no word for";
  if (r.val === null || r.state === "off") return doing;
  if (r.state === "heat" || r.state === "cool") return `${doing} at ${say("temp", r.val)}`;
  return r.state === "heating" || r.state === "cooling" ? `${doing} to ${say("temp", r.val)}` : `${doing}, set at ${say("temp", r.val)}`;
}

// --- what is off ---------------------------------------------------------------------------------------------------

const OUT = { temp: ["too cold", "too warm"], humid: ["too dry", "too damp"], power: ["using less than usual", "using more than usual"] } as const;
const isJudged = (k: HouseRead["kind"]): k is keyof typeof OUT => k === "temp" || k === "humid" || k === "power";
// Judged as the page shows it, reading and range both: 34.9% reads "35%", and "35%, too dry, usually 35% to 60%" is no finding.
export function outOf(r: HouseRead, v = r.val): string | null {
  if (v === null || !isJudged(r.kind)) return null;
  const { kind, low, high } = r, seen = (n: number) => round(n, kind === "power" && Math.abs(n) < 10);
  return low !== undefined && seen(v) < seen(low) ? OUT[kind][0] : high !== undefined && seen(v) > seen(high) ? OUT[kind][1] : null;
}
export const usual = (r: HouseRead): string | null => {
  if (!isJudged(r.kind) || (r.low === undefined && r.high === undefined)) return null;
  return r.low === undefined ? `Usually up to ${say(r.kind, r.high!)}` : r.high === undefined ? `Usually ${say(r.kind, r.low)} or more` : `Usually ${say(r.kind, r.low)} to ${say(r.kind, r.high)}`;
};
// Since when it has been out, the same way, by quarter hours with no gap between. early: at least since then.
function outSince(h: House, r: HouseRead): { ms: number; early: boolean } | null {
  let i = r.qs.length - 1;
  while (i >= 0 && r.qs[i] === null && i > r.qs.length - 3) i--; // the newest quarter may not be in yet
  const last = i;
  while (i >= 0 && r.qs[i] !== null && outOf(r, r.qs[i]) === outOf(r)) i--;
  return i === last ? null : { ms: Date.parse(h.q0) + (i + 1) * QUARTER_MS, early: i < 0 || r.qs[i] === null };
}

export interface Off {
  room: Room;
  spot: Spot;
  name: string; // the thing, as its page and the finding name it
  line: string; // what is off, and since when
  short: string; // the same as the rest of a sentence that starts with the name
}
const KIND = { temp: "temperature", humid: "humidity", unit: "unit", power: "power", energy: "meter" } as const;
// Everything off, in the list's order: silent ones by their thing (all of it, or the one part), and those out of range.
export function offOf(h: House, now: Date, all = rooms(h)): Off[] {
  if (quiet(h, now)) return []; // then nothing is known to be right or wrong now
  return all.flatMap((room) =>
    room.spots.flatMap((spot) => {
      const reads = readsOf(spot);
      const gone = reads.filter((r) => silentAt(h, r, now.getTime()));
      const whole = gone.length === reads.length;
      const since = gone.map((r) => r.at).filter((a) => a !== null).sort();
      const silent: Off[] = gone.length
        ? [{
            room, spot, name: spot.name,
            line: `${whole ? "" : `${Cap(list(gone.map((r) => KIND[r.kind])))}: `}${since.length ? `${whole ? "S" : "s"}ilent since ${when(since[since.length - 1], now)}` : `${whole ? "N" : "n"}othing has come yet`}`,
            short: `${whole ? "" : `${list(gone.map((r) => KIND[r.kind]))} `}${since.length ? `silent since ${when(since[since.length - 1], now)}` : "with nothing heard yet"}`,
          }]
        : [];
      const out = reads.flatMap((r): Off[] => {
        const o = !gone.includes(r) && outOf(r);
        if (!o || r.val === null || !isJudged(r.kind)) return [];
        const s = outSince(h, r);
        const from = s ? ` since ${when(new Date(s.ms).toISOString(), now)}${s.early ? " or before" : ""}` : "";
        return [{ room, spot, name: spot.name, line: `${say(r.kind, r.val)}, ${o}${from}. ${usual(r)}`, short: `${o}${from}` }];
      });
      return [...silent, ...out];
    }),
  );
}

// Nothing here stands as now. home: the house itself went silent, and home said so. Else this copy is only old.
export function quiet(h: House, now: Date): { heard: string | null; home: boolean } | null {
  if (h.heard === null) return { heard: null, home: true };
  if (now.getTime() - Date.parse(h.heard) < QUIET_MS) return null;
  return { heard: h.heard, home: Date.parse(h.made) - Date.parse(h.heard) >= QUIET_MS };
}
// The one finding of the page, and the line under it.
export function houseHead(h: House, now: Date): { finding: string; sub: string | null } {
  if (!h.reads.length) return { finding: "No readings are set up yet", sub: null };
  const q = quiet(h, now);
  if (q) {
    if (!q.heard) return { finding: "The house has sent nothing yet", sub: null };
    const t = when(q.heard, now);
    return { finding: q.home ? `The house has been silent since ${t}` : `These readings are from ${t}`, sub: "Nothing below is from now." };
  }
  const all = rooms(h);
  const off = offOf(h, now, all);
  const doing = unitsLine(h, now);
  // Only what comes here is spoken for, and "usual" only when every room's readings have a range to be held against.
  const held = h.reads.filter((r) => r.kind === "temp" || r.kind === "humid");
  if (!off.length) return { finding: held.length && held.every(usual) ? "Every room is in its usual range" : "Every reading is coming in", sub: doing };
  if (off.length === 1) return { finding: `${off[0].name}: ${off[0].short}`, sub: ["Every other reading is coming in.", doing].filter(Boolean).join(" ") };
  return { finding: `${Cap(word(off.length))} things at home are off`, sub: doing };
}
const WORKING = ["heating", "preheating", "cooling", "drying", "fan", "defrosting"] as const;
const MODES = ["heat", "cool", "heat_cool", "auto", "dry", "fan_only"] as const;
// A unit counts as not working only when it says so itself. A mode is what it is set to, and told as that.
function unitsLine(h: House, now: Date): string | null {
  const units = h.reads.filter((r) => r.kind === "unit").map((r) => (silentAt(h, r, now.getTime()) ? undefined : r.state));
  if (!units.length) return null;
  const one = units.length === 1;
  const parts = new Map<string, number>();
  for (const s of [...WORKING, ...MODES, undefined]) {
    const n = units.filter((u) => u === s).length;
    if (n) parts.set(!s ? "unknown" : s === "preheating" ? "warming up" : s === "fan" ? "running the fan" : s === "drying" ? "drying the air" : DOING[s].toLowerCase(), n);
  }
  if (parts.get("unknown") === units.length) return `What the ${one ? "unit is" : "units are"} doing isn't known.`;
  if (!parts.size) return one ? "The unit isn't heating or cooling." : "No unit is heating or cooling.";
  return one ? `The unit is ${[...parts.keys()][0]}.` : `Of ${word(units.length)} units, ${list([...parts].map(([doing, n]) => `${word(n)} ${n === 1 ? "is" : "are"} ${doing}`))}.`;
}

export function roomHead(h: House, room: Room, now: Date): { finding: string; sub: string | null } {
  const q = quiet(h, now);
  if (q) return { finding: q.heard ? `${room.name}, as it was ${when(q.heard, now)}` : `${room.name}: nothing has come yet`, sub: q.heard ? "Nothing here is from now." : null };
  const off = offOf(h, now, [room]);
  const air = room.spots.filter(isAir);
  const rest = room.spots.filter((s) => s.unit).map((s) => `${s.name}: ${unitLine(h, s.unit!, now).replace(/^./, (c) => c.toLowerCase())}.`);
  const airOf = (s: Spot) => [s.temp, s.humid].flatMap((r) => (r && r.val !== null && (r.kind === "temp" || r.kind === "humid") ? [say(r.kind, r.val)] : []));
  if (off.length) return { finding: off.length === 1 ? `${off[0].name}: ${off[0].short}` : `${room.name}: ${word(off.length)} things are off`, sub: rest.join(" ") || null };
  if (air.length === 1) {
    const [first, humid] = airOf(air[0]);
    const { temp } = air[0];
    return { finding: `${air[0].name} is ${temp ? first : `at ${first} humidity`}`, sub: [humid ? `Humidity ${humid}.` : null, ...rest].filter(Boolean).join(" ") || null };
  }
  if (air.length) return { finding: room.name, sub: [...air.map((s) => `${s.name} ${airOf(s).join(", ")}.`), ...rest].join(" ") };
  const plug = room.spots.find((s) => s.power);
  if (plug && !rest.length && isUnmeasured(plug)) return { finding: `${plug.name}: ${unmeasuredLine(plug).replace(/^./, (c) => c.toLowerCase())}`, sub: UNMEASURED };
  if (plug && !rest.length) return { finding: `${plug.name} is using ${say("power", plug.power!.val!)}`, sub: null };
  return rest.length === 1 && !plug ? { finding: rest[0].slice(0, -1), sub: null } : { finding: room.name, sub: rest.join(" ") || null };
}

// --- lines ----------------------------------------------------------------------------------------------------------

export type Range = "day" | "week" | "month";
export interface Point {
  v: number | null; // null: nothing came
  low: number | null;
  high: number | null;
  name: string; // when it is, in full
}
export interface Series {
  kind: Shown;
  range: Range;
  points: Point[];
  heard?: string; // when it last spoke, to the minute: what a line that stops early says
  ends: string[]; // the words under the line, evenly spaced from the first point to the last
}
const DAY_POINTS = 96;
const WEEK = 7;
const DAYS = { week: WEEK, month: 31 } as const;
const monthDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
// Whether some day before the last week has a reading. A month is offered only then.
export const hasMonth = (h: House, all: readonly HouseRead[], now: Date) => {
  const first = dayNumber(todayAt(h, now)) - dayNumber(h.d0) - DAYS.week + 1;
  return all.some((r) => r.days.some((d, i) => d !== null && i < first && i > first + DAYS.week - 1 - DAYS.month));
};
const weekday = (day: string, long: boolean) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: long ? "long" : "short", timeZone: "UTC" });

// The last day by quarter hours, or the last week or month by days, up to now: a copy that is old ends in a gap.
export function series(h: House, r: HouseRead, range: Range, now: Date): Series {
  const kind: Shown = r.kind === "unit" ? "temp" : r.kind;
  if (range === "day") {
    const start = (Math.floor(now.getTime() / QUARTER_MS) - DAY_POINTS + 1) * QUARTER_MS;
    const from = Math.round((start - Date.parse(h.q0)) / QUARTER_MS);
    const points = Array.from({ length: DAY_POINTS }, (_, i): Point => {
      const all = r.qs[from + i] ?? null;
      const v = kind === "energy" ? through(r.qs[from + i - 1], all) : all;
      return { v, low: v, high: v, name: at(start + i * QUARTER_MS) };
    });
    return { kind, range, points, ...(r.at ? { heard: at(Date.parse(r.at)) } : {}), ends: [...[0, 1, 2].map((i) => at(start + i * 8 * 4 * QUARTER_MS).replace(/:\d\d/, "")), "Now"] };
  }
  const today = todayAt(h, now);
  const days = Array.from({ length: DAYS[range] }, (_, i) => plusDays(today, i - DAYS[range] + 1));
  const last = kind === "energy" && r.at && isOld(h, r, now) ? todayAt(h, new Date(r.at)) : null; // a day it fell silent on isn't whole
  const points = days.map((day): Point => {
    const i = dayNumber(day) - dayNumber(h.d0);
    const d = r.days[i] ?? null;
    const name = day === today ? "Today so far" : range === "week" ? weekday(day, true) : monthDay(day);
    if (kind === "energy") {
      const used = last && day >= last ? null : usedOn(r, i);
      return { v: used, low: used, high: used, name };
    }
    return d ? { v: d[2], low: d[0], high: d[1], name } : { v: null, low: null, high: null, name };
  });
  return { kind, range, points, ends: range === "week" ? days.map((d) => weekday(d, false)) : [0, 10, 20, 30].map((i) => (i === 30 ? "Today" : monthDay(days[i]).replace(/^(\w{3})\w*/, "$1"))) };
}
const isOld = (h: House, r: HouseRead, now: Date) => !!quiet(h, now) || !!silentAt(h, r, now.getTime());
// What went through a meter between two totals. Not known when one is missing, or it started over.
const through = (before: number | null | undefined, after: number | null) => (before == null || after === null || after < before ? null : after - before);
// What went through a meter on one day: from where it stood at the end of the day before, or at the day's start when that
// isn't known. A meter that started over says nothing for that day.
function usedOn(r: HouseRead, i: number): number | null {
  const d = r.days[i];
  if (!d) return null;
  const before = r.days[i - 1]?.[1] ?? d[0];
  return d[0] < before ? null : through(before, d[1]);
}
export function usedLine(h: House, r: HouseRead, now: Date): string {
  const i = dayNumber(todayAt(h, now)) - dayNumber(h.d0);
  const [today, yesterday] = isOld(h, r, now) ? [null, null] : [usedOn(r, i), usedOn(r, i - 1)];
  const parts = [today === null ? null : `${say("energy", today)} today so far`, yesterday === null ? null : `${say("energy", yesterday)} yesterday`].filter((p) => p !== null);
  return parts.length ? `Used ${list(parts)}.` : "What it used today isn't known.";
}

export interface Gap { from: number; to: number } // the first and last point with nothing
// Where nothing came. The newest two quarter hours may still be on their way, so they are no gap by themselves.
export function gaps(s: Series): Gap[] {
  const out: Gap[] = [];
  s.points.forEach((p, i) => {
    if (p.v !== null) return;
    const last = out[out.length - 1];
    if (last && last.to === i - 1) last.to = i;
    else out.push({ from: i, to: i });
  });
  const end = s.points.length - 1;
  return out.filter((g) => !(s.range === "day" && g.to === end && g.from > end - 2) && !(s.range !== "day" && g.from === end));
}
const sum = (all: readonly Point[]) => all.reduce((n, p) => n + (p.v ?? 0), 0);
export const noValue = (s: Series) => (s.kind === "energy" ? "Not known" : "Nothing came");
// The line in one plain sentence: shown under it, and what a screen reader has in its place.
export function spoken(s: Series): string {
  const had = s.points.filter((p) => p.v !== null);
  const time = s.range === "day" ? "the last day" : `the last ${s.range}`;
  if (s.kind === "energy") {
    if (!had.length) return `What it used in ${time} isn't known.`;
    const all = s.range !== "day" ? had.length === s.points.length : !gaps(s).length;
    return `${all ? "" : "At least "}${say("energy", sum(had))} in ${time}.${all ? "" : " Part of it isn't known."}`;
  }
  if (!had.length) return `Nothing came in ${time}.`;
  const lows = had.map((p) => p.low!), highs = had.map((p) => p.high!);
  const [low, high] = [Math.min(...lows), Math.max(...highs)];
  const first = `${Cap(span(s.kind, low, high))} over ${time}.`;
  const all = gaps(s);
  if (!all.length) return first;
  const end = s.points.length - 1;
  const name = (i: number) => s.points[i].name;
  if (all.length > 1) return `${first} ${Cap(word(all.length))} gaps, where nothing came.`;
  const [g] = all;
  if (s.range !== "day") return `${first} Nothing ${g.from === 0 ? `before ${name(g.to + 1).replace("Today so far", "today")}` : g.to === end ? `since ${name(g.from - 1)}` : g.from === g.to ? `came on ${name(g.from)}` : `came from ${name(g.from)} to ${name(g.to)}`}.`;
  return `${first} Nothing ${g.from === 0 ? `before ${name(g.to + 1)}` : g.to === end ? `since ${s.heard ?? name(g.from)}` : `came from ${name(g.from)} to ${name(g.to + 1)}`}.`;
}
// Every value as words, for the list under a line: each hour of the day, or each day of the week or month.
export function values(s: Series): { name: string; value: string }[] {
  const said = (low: number | null, high: number | null) => (low === null || high === null ? noValue(s) : say(s.kind, low) === say(s.kind, high) ? say(s.kind, low) : `${say(s.kind, low)} to ${say(s.kind, high)}`);
  if (s.range !== "day") return s.points.map((p) => ({ name: p.name, value: said(p.low, p.high) })).reverse();
  return Array.from({ length: s.points.length / 4 }, (_, i) => {
    const four = s.points.slice(i * 4, i * 4 + 4);
    const vs = four.flatMap((p) => (p.v === null ? [] : [p.v]));
    const name = `From ${four[0].name}`;
    if (s.kind === "energy" && vs.length) return { name, value: `${vs.length < 4 ? "At least " : ""}${say("energy", sum(four))}` };
    return { name, value: vs.length ? said(Math.min(...vs), Math.max(...vs)) : said(null, null) };
  }).reverse();
}

// The drawing, in a box w by h: one path for each run with no gap, a dot for a value alone, and the spread of each day.
const LEAST: Record<Shown, number> = { temp: 6, humid: 12, power: 10, energy: 0.5 };
export function drawn(s: Series, w: number, h: number): { runs: string[]; dots: [number, number][]; band: string[]; top: number; bottom: number; x: (i: number) => number; y: (v: number) => number } {
  const had = s.points.flatMap((p) => (p.low === null || p.high === null ? [] : [p.low, p.high]));
  let [low, high] = had.length ? [Math.min(...had), Math.max(...had)] : [0, 0];
  if (s.kind === "power" || s.kind === "energy") low = Math.min(0, low);
  const more = LEAST[s.kind] - (high - low);
  if (more > 0) [low, high] = s.kind === "power" || s.kind === "energy" ? [low, high + more] : [low - more / 2, high + more / 2];
  const pad = 5;
  const n = (v: number) => Math.round(v * 10) / 10;
  const x = (i: number) => n(pad + (i / (s.points.length - 1)) * (w - 2 * pad));
  const y = (v: number) => n(pad + ((high - v) / (high - low)) * (h - 2 * pad));
  const runs: number[][] = [];
  s.points.forEach((p, i) => p.v !== null && (i && s.points[i - 1].v !== null ? runs[runs.length - 1].push(i) : runs.push([i])));
  const line = (pts: [number, number][]) => `M${pts.map((p) => p.join(" ")).join("L")}`;
  const long = runs.filter((r) => r.length > 1);
  return {
    runs: long.map((r) => line(r.map((i) => [x(i), y(s.points[i].v!)]))),
    dots: (s.range === "week" ? runs.flat() : runs.filter((r) => r.length === 1).flat()).map((i) => [x(i), y(s.points[i].v!)]),
    band: s.range !== "day" && s.kind !== "energy" ? long.map((r) => `${line([...r.map((i): [number, number] => [x(i), y(s.points[i].high!)]), ...[...r].reverse().map((i): [number, number] => [x(i), y(s.points[i].low!)])])}Z`) : [],
    top: high, bottom: low, x, y,
  };
}
export const nearest = (s: Series, px: number, w: number) => Math.max(0, Math.min(s.points.length - 1, Math.round(((px - 5) / (w - 10)) * (s.points.length - 1))));
