// The outage count behind GET /outages (surface/README.md, Outages): how many times the home system was
// down, from what an outside watching service (Healthchecks) recorded about two checks, and the Worker's
// clock. "app" goes quiet when the App, the Pi, the power or the internet is down, "parts" when the App
// runs but the assistant doesn't answer. Pure: worker.ts reads the service. When the count can't be
// trusted it is refused, never lower.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export interface CheckRule {
  name: string | null; // the check's exact name on the service (this file is public: a plain name)
  id: string | null; // the first 8 characters of its "unique_key": a check made again under the name has another
  periodS: number | null; // its period in seconds ("timeout" in the service's API)
  graceS: number | null; // its grace in seconds
}
export interface Rules {
  from: string;
  app: CheckRule;
  parts: CheckRule;
}
// What the live checks are set to, copied exactly once both have been pinged. While a value is null nothing is counted.
// COUNT_FROM: when counting starts, a UTC time like 2027-01-31T00:00:00Z; blank is off. Changing a check here
// or one of the three rules below needs a new time, so the line never mixes two rules (outages.test.ts).
export const COUNT_FROM = "";
export const RULES: Rules = {
  from: COUNT_FROM,
  app: { name: null, id: null, periodS: null, graceS: null },
  parts: { name: null, id: null, periodS: null, graceS: null },
};
export const WINDOW_DAYS = 30; // at most what the service surely stores (spansOf)
export const JOIN_MS = 10 * MIN; // down times less than this apart are one outage
export const SHORTEST_MS = 10 * MIN; // an outage counts when some stretch of it, unbroken, is this long
const SKEW_MS = MIN; // how far the service's clock may be ahead

export type Outages = { v: 1; state: "off" | "unknown" } | { v: 1; state: "counted"; days: number; count: number; open: boolean };
// Whether a value is one of the three answers, and nothing more.
export function isOutages(v: unknown): v is Outages {
  if (!isObject(v) || v.v !== 1) return false;
  const whole = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
  if (v.state !== "counted") return (v.state === "off" || v.state === "unknown") && Object.keys(v).length === 2;
  return Object.keys(v).length === 5 && whole(v.days) && Number(v.days) <= WINDOW_DAYS && whole(v.count) && typeof v.open === "boolean" && !(v.open && v.count === 0);
}

// Why it can't count, the one word the Worker logs.
export type Why = "setup" | "read" | "shape" | "key" | "names" | "settings" | "paused" | "new" | "history" | "status";
export class Refused extends Error {
  constructor(readonly why: Why) {
    super(why);
  }
}
export function refuse(why: Why): never {
  throw new Refused(why);
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|\+00:00)$/;
const timeOf = (v: unknown): number => (typeof v === "string" && UTC.test(v) ? Date.parse(v) : NaN);

// When counting starts. Refused while a value is missing.
export function startOf({ from, app, parts }: Rules, now: number): number {
  const whole = [app, parts].every((c) => c.name && /^[0-9a-f]{8}$/.test(c.id ?? "") && [c.periodS, c.graceS].every((n) => Number.isSafeInteger(n) && Number(n) > 0));
  const start = timeOf(from.trim());
  return whole && app.name !== parts.name && start <= now ? start : refuse("setup");
}

export interface Check {
  key: string; // the service's read-only id for it
  down: boolean;
  deadline: number; // when it goes down without another ping
}
// One of the two checks out of the service's list, exactly as expected.
export function pickCheck({ name, id, periodS, graceS }: CheckRule, answer: unknown): Check {
  if (!isObject(answer) || !Array.isArray(answer.checks)) refuse("shape");
  const checks = (answer.checks as unknown[]).map((c) => (isObject(c) ? c : refuse("shape")));
  // Only a key that can write is shown these.
  if (checks.some((c) => "ping_url" in c || "update_url" in c)) refuse("key");
  const found = checks.filter((c) => c.name === name);
  if (found.length !== 1) refuse("names");
  const c = found[0];
  // manual_resume: once paused, it would ignore pings, and the pause would read as an outage.
  if ("schedule" in c || c.timeout !== periodS || c.grace !== graceS || c.manual_resume !== false) refuse("settings");
  if (c.status === "paused") refuse("paused");
  if (c.status === "new" || c.last_ping === null) refuse("new");
  const pinged = timeOf(c.last_ping);
  const states: unknown[] = ["up", "grace", "down"];
  // "grace" is a ping a little late: still up.
  if (!states.includes(c.status) || !Number.isFinite(pinged)) refuse("shape");
  if (typeof c.unique_key !== "string" || !/^[0-9a-f]{40}$/.test(c.unique_key)) refuse("shape");
  // Made again: its past is gone.
  if (!c.unique_key.startsWith(String(id))) refuse("history");
  return { key: c.unique_key, down: c.status === "down", deadline: pinged + (Number(periodS) + Number(graceS)) * 1000 };
}

type Span = { start: number; end: number; open: boolean };
// One check's down times since counting began, from its stored changes in any order.
//
// How far back the answer goes, by the service's API page: asked with no time filter it is every stored
// change, and the current month and the two full months before it are stored. That always covers the window
// (outages.test.ts), and pickCheck has proven it is the check COUNT_FROM was set for, so a change that isn't
// listed did not happen. The page shows a bare list, the service's source {"flips": [...]}: both are read, and
// anything beside the list (a next page, say) is refused.
//
// The source stores a pause as going down, and nothing in the answer tells the two apart. The next ping ends a
// pause and home pings every 5 minutes, so one that lasts 10 minutes is a time nothing was heard from home.
function spansOf(check: Check, answer: unknown, from: number, since: number, now: number): Span[] {
  const list = isObject(answer) && Object.keys(answer).length === 1 ? answer.flips : answer;
  if (!Array.isArray(list)) refuse("shape");
  const changes = (list as unknown[]).map((c) => {
    if (!isObject(c) || (c.up !== 0 && c.up !== 1)) refuse("shape");
    const t = timeOf(c.timestamp);
    return t <= now + SKEW_MS ? { t, up: c.up === 1 } : refuse("shape");
  });
  changes.sort((a, b) => a.t - b.t || Number(b.up) - Number(a.up));
  const before = changes.filter((c) => c.t <= from).at(-1);
  const after = changes.filter((c) => c.t > from);
  const spans: Span[] = [];
  // Down already when counting began, or down since before the oldest change still stored: no known start.
  let start: number | null = (before ? before.up : !after[0]?.up) ? null : -Infinity;
  for (let i = 0; i < after.length; i++) {
    // Two in one second are listed to the second only: the one that is a change came first.
    if (after[i].up === (start === null) && after[i + 1]?.t === after[i].t) [after[i], after[i + 1]] = [after[i + 1], after[i]];
    const { t, up } = after[i];
    // Twice the same way: a change between them is missing (or a paused check was reset).
    if (up === (start === null)) refuse("history");
    if (start === null) start = t;
    else {
      if (start === -Infinity && t > since) refuse("history");
      spans.push({ start, end: t, open: false });
      start = null;
    }
  }
  if (!check.down) return start === null ? spans : refuse("status");
  if (start === null) {
    // Down with no stored change yet: down since the ping it missed.
    start = check.deadline;
    if (start < (changes.at(-1)?.t ?? -Infinity) || start > now + SKEW_MS) refuse("status");
  }
  return start > from ? [...spans, { start, end: now, open: true }] : refuse("history");
}

// The count, from each check and the service's answer with its changes.
export function countOutages(from: number, checks: [Check, unknown][], now: number): Outages {
  const since = Math.max(from, now - WINDOW_DAYS * DAY);
  // "run" is the unbroken stretch being read, "long" whether the outage has had one of SHORTEST_MS: two short
  // pauses near each other are one outage, but never one that counts.
  const outages: (Span & { run: number; long: boolean })[] = [];
  for (const s of checks.flatMap(([c, changes]) => spansOf(c, changes, from, since, now)).sort((a, b) => a.start - b.start)) {
    const last = outages.at(-1);
    if (last && s.start - last.end < JOIN_MS) {
      if (s.start > last.end) last.run = s.start;
      last.end = Math.max(last.end, s.end);
      last.long ||= last.end - last.run >= SHORTEST_MS;
      last.open ||= s.open;
    } else outages.push({ ...s, run: s.start, long: s.end - s.start >= SHORTEST_MS });
  }
  // An outage that began before the 30 days and reached into them counts, whole: home was down in them. One
  // that began before counting did is refused, since it began under other rules: above when one check shows
  // it, here when the other check's down time carried it on.
  const counted = outages.filter((s) => s.long && s.end > since);
  if (counted.some((s) => s.start === -Infinity)) refuse("history");
  return { v: 1, state: "counted", days: Math.floor((now - since) / DAY), count: counted.length, open: counted.some((s) => s.open) };
}
