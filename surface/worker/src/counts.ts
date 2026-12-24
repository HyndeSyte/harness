// Use counts (surface/README.md, Use counts): how many times each screen was opened, by kind of device and by day,
// so it can be seen whether the site is used. Known names only, so nothing else can ever be written here, and no
// time of day: the Worker adds the day itself, home's time.
import { APART, DEVICES, SCREENS, systemOf } from "../../shared/visit";
import type { DOState } from "./worker";

export const COUNTS = "counts";
export const KEEP_DAYS = 90;
export const WEEK_DAYS = 7;
export const DAY_MAX = 2000; // counts written in a day; any more that day are let go

export interface Visit {
  screen: string;
  device: string;
}
const known = (words: readonly unknown[], v: unknown) => words.includes(v);
export const isVisit = (v: unknown): v is Visit => {
  const o = v as Partial<Record<string, unknown>> | null;
  return !!o && typeof o === "object" && Object.keys(o).length === 2 && known([...SCREENS, ...Object.keys(APART)], o.screen) && known(DEVICES, o.device);
};

// A tapped alert comes from the service worker, which sends no device: it is told from the request's own browser line.
// (An iPad that calls itself a Mac there counts as a Mac.)
export const visitOf = (v: unknown, agent: string): Visit | null => {
  const tap = v && typeof v === "object" && Object.keys(v).length === 1 && (v as Visit).screen === "from-alert";
  return tap ? { screen: "from-alert", device: systemOf(agent) } : isVisit(v) ? v : null;
};

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const dayOf = (ms: number) => DAY.format(ms);
// The day n days before a day, by the calendar alone.
const before = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

type Days = Record<string, Record<string, number>>; // day, then "<screen> <device>"
// And each of APART's names that has any: by device, and in none of the others.
export interface Week extends Partial<Record<(typeof APART)[string], Record<string, number>>> {
  days: number;
  total: number;
  screens: Record<string, number>;
  devices: Record<string, number>;
}

// Adds a visit and drops the days past KEEP_DAYS, or with none only reads and writes nothing. Answers the last 7
// days' total, or null when the storage refused: caught inside, since an error that leaves the lock restarts the whole
// store, and the snapshot with it.
export async function countVisit(state: DOState, visit: Visit | null, now: number): Promise<Week | null> {
  return state.blockConcurrencyWhile(() => add(state, visit, now).catch(() => null));
}

async function add(state: DOState, visit: Visit | null, now: number): Promise<Week> {
  const today = dayOf(now);
  const held = ((await state.storage.get(COUNTS)) as Days | undefined) ?? {};
  const kept: Days = Object.fromEntries(Object.entries(held).filter(([d]) => d > before(today, KEEP_DAYS)));
  if (visit && Object.values(kept[today] ?? {}).reduce((a, n) => a + n, 0) < DAY_MAX) {
    const key = `${visit.screen} ${visit.device}`;
    const day = (kept[today] ??= {});
    day[key] = (day[key] ?? 0) + 1;
    await state.storage.put(COUNTS, kept);
  }
  const week: Week = { days: WEEK_DAYS, total: 0, screens: {}, devices: {} };
  for (const [d, seen] of Object.entries(kept)) {
    if (d <= before(today, WEEK_DAYS)) continue;
    for (const [key, n] of Object.entries(seen)) {
      const at = key.indexOf(" ");
      const screen = key.slice(0, at), device = key.slice(at + 1);
      const by = APART[screen] && (week[APART[screen]] ??= {});
      if (by) {
        by[device] = (by[device] ?? 0) + n;
        continue;
      }
      week.total += n;
      week.screens[screen] = (week.screens[screen] ?? 0) + n;
      week.devices[device] = (week.devices[device] ?? 0) + n;
    }
  }
  return week;
}
