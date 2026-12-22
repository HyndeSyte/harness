// The outage count behind GET /outages (surface/README.md, Outages): how many times the home system was
// down, from what an outside watching service (Healthchecks) recorded about two checks, and the Worker's
// clock. "app" goes quiet when the App, the Pi, the power or the internet is down, "parts" when the App
// runs but the assistant doesn't answer. Pure: worker.ts reads the service. When the count can't be
// trusted it is refused, never lower.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export interface CheckRule {
  name: string | null; // the check's exact name on the service (this file is public: a plain name)
  periodS: number | null; // its period in seconds ("timeout" in the service's API)
  graceS: number | null; // its grace in seconds
}
export interface Rules {
  from: string;
  app: CheckRule;
  parts: CheckRule;
}
// What the live checks are set to, copied exactly. While a value is null nothing is counted.
// COUNT_FROM: when counting starts, a UTC time like 2027-01-31T00:00:00Z; blank is off. Changing a check here
// or one of the three rules below needs a new time, so the line never mixes two rules (outages.test.ts).
export const COUNT_FROM = "";
export const RULES: Rules = {
  from: COUNT_FROM,
  app: { name: null, periodS: null, graceS: null },
  parts: { name: null, periodS: null, graceS: null },
};
export const WINDOW_DAYS = 30;
export const JOIN_MS = 10 * MIN; // down times less than this apart are one outage
export const SHORTEST_MS = 10 * MIN; // a shorter outage is not counted
const SKEW_MS = MIN; // how far the service's clock may be ahead

export type Outages = { v: 1; state: "off" | "unknown" } | { v: 1; state: "counted"; days: number; count: number; open: boolean };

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
  const whole = [app, parts].every((c) => c.name && [c.periodS, c.graceS].every((n) => Number.isSafeInteger(n) && Number(n) > 0));
  const start = timeOf(from.trim());
  return whole && app.name !== parts.name && start <= now ? start : refuse("setup");
}

export interface Check {
  key: string; // the service's read-only id for it
  down: boolean;
  deadline: number; // when it goes down without another ping
}
// One of the two checks out of the service's list, exactly as expected.
export function pickCheck({ name, periodS, graceS }: CheckRule, answer: unknown): Check {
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
  // "grace" is a ping a little late: still up.
  if (!["up", "grace", "down"].includes(String(c.status)) || !Number.isFinite(pinged)) refuse("shape");
  if (typeof c.unique_key !== "string" || !/^[0-9a-f]{40}$/.test(c.unique_key)) refuse("shape");
  return { key: c.unique_key, down: c.status === "down", deadline: pinged + (Number(periodS) + Number(graceS)) * 1000 };
}

type Span = { start: number; end: number; open: boolean };
// One check's down times, from its stored changes in any order. The service's API page shows them as a bare
// list, its source code as {"flips": [...]}: both are read. A pause is stored as going down.
function spansOf(check: Check, answer: unknown, since: number, now: number): Span[] {
  const list = isObject(answer) ? answer.flips : answer;
  if (!Array.isArray(list)) refuse("shape");
  const at = new Map<number, Set<unknown>>();
  for (const c of list as unknown[]) {
    if (!isObject(c) || (c.up !== 0 && c.up !== 1)) refuse("shape");
    const t = timeOf(c.timestamp);
    if (!(t <= now + SKEW_MS)) refuse("shape");
    at.set(t, (at.get(t) ?? new Set()).add(c.up));
  }
  const changes = [...at].sort((a, b) => a[0] - b[0]);
  // A history that begins inside the window by coming up: the check was made again, and its past is gone.
  if (changes.length && changes[0][0] > since && changes[0][1].has(1)) refuse("history");
  const spans: Span[] = [];
  let start: number | null = null;
  let lastUp = -Infinity;
  for (const [t, ups] of changes) {
    if (ups.has(1)) lastUp = t;
    if (ups.size === 2) continue; // there and back in one second: as it was before
    if (ups.has(0)) start ??= t;
    else if (start !== null) {
      spans.push({ start, end: t, open: false });
      start = null;
    }
  }
  if (!check.down) return start === null ? spans : refuse("status");
  if (start === null) {
    // Down with no stored change yet: down since the ping it missed.
    start = check.deadline;
    if (start < lastUp || start > now + SKEW_MS) refuse("status");
  }
  return [...spans, { start, end: now, open: true }];
}

// The count, from each check and the service's answer with its changes.
export function countOutages(from: number, checks: [Check, unknown][], now: number): Outages {
  const since = Math.max(from, now - WINDOW_DAYS * DAY);
  const outages: Span[] = [];
  for (const s of checks.flatMap(([c, changes]) => spansOf(c, changes, since, now)).sort((a, b) => a.start - b.start)) {
    const last = outages.at(-1);
    if (last && s.start - last.end < JOIN_MS) {
      last.end = Math.max(last.end, s.end);
      last.open ||= s.open;
    } else outages.push(s);
  }
  const counted = outages.filter((s) => s.end - s.start >= SHORTEST_MS && s.end > since);
  return { v: 1, state: "counted", days: Math.floor((now - since) / DAY), count: counted.length, open: counted.some((s) => s.open) };
}
