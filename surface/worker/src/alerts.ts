// Alerts (surface/README.md, Alerts): one web push to each device he turned on when a question starts waiting on
// his tap. The push is empty: the service worker (app/public/sw.js) shows its own fixed words, so nothing of the
// question reaches a push service, and all that is kept of a device is the address its browser gave.
//
// An upload only notes what is new and sets the store object's alarm, so it never waits on a push service. The
// alarm sends (sendAlerts), after looking again at what still waits: an answered question brings nothing.
import { BROWSERS, SYSTEMS } from "../../shared/answer";
import type { DOState, DOStorage } from "./worker";

export const DEVICES = "alerts:devices";
export const STATE = "alerts:state";
export const DEVICES_MAX = 10;
const SEEN_MAX = 500;
// How long after a failed send each next try comes, in minutes; then that alert is given up.
export const TRIES_MIN = [1, 5, 30, 120] as const;
const SEND_MS = 10_000;

// The house rule for what can wait (Cain's link/core.ts quietHours): nothing from 10 PM to 7 AM, home's time.
const HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
const quiet = (ms: number) => {
  const h = Number(HOUR.format(ms));
  return h >= 22 || h < 7;
};
const QUARTER = 15 * 60_000;
const next = (ms: number, isQuiet: boolean) => {
  let t = Math.ceil(ms / QUARTER) * QUARTER;
  while (quiet(t) !== isQuiet) t += QUARTER;
  return t;
};
// Nor in the minute before 10 PM: a push sent then would be gone before a phone could take it.
export const sendAt = (ms: number) => (quiet(ms) || quiet(ms + 59_999) ? next(ms, false) : ms);
// How long, in seconds, a push service may hold a push sent now for a phone it can't reach: until 10 PM, so a phone
// that comes back in the night brings nothing. At least 60, since nothing goes out later than sendAt says.
export const lifeOf = (ms: number) => Math.floor((next(ms, true) - ms) / 1000);
// The 7 AM after that. A push service says only that it took a push, never that the phone got it, so a question he
// didn't open from its alert, and that is still open then, is told about once more.
export const againAt = (ms: number) => sendAt(next(ms, true));

// The push services a browser may name: the Worker posts nowhere else, whatever a request says.
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+(push\.apple\.com|notify\.windows\.com))$/;
// The address as it is kept and compared, one spelling for each, or null.
export function pushAddress(v: unknown): string | null {
  const u = typeof v === "string" && v.length <= 1024 ? URL.parse(v) : null;
  return u && u.protocol === "https:" && !u.port && !u.username && !u.password && HOSTS.test(u.hostname) ? u.href : null;
}

// --- the key ---------------------------------------------------------------------------------------

export interface PushKey {
  sign: CryptoKey;
  pub: string; // the public half, as a browser and a push service take it
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const un64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// The PUSH_KEY setting (worker/push-key.ts makes it), or null when it is missing or isn't one: alerts are then not
// set up, and nothing else changes.
export async function pushKey(setting: string | undefined): Promise<PushKey | null> {
  try {
    const jwk = JSON.parse(setting ?? "") as JsonWebKey;
    const sign = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    return { sign, pub: b64(new Uint8Array([4, ...un64(jwk.x!), ...un64(jwk.y!)])) };
  } catch {
    return null;
  }
}

// Who is sending, signed (RFC 8292). One is kept per push service and used for 12 hours: Apple asks for no more
// than one new one an hour.
export interface Token { pub: string; until: number; jwt: string }
const TOKEN_MS = 12 * 60 * 60_000;
// `sub` is the site's plain https origin, no slash or space around it: Apple refuses one that isn't a URL or mailto:.
export async function tokenFor(origin: string, key: PushKey, site: string, now: number): Promise<Token> {
  const part = (v: unknown) => b64(new TextEncoder().encode(JSON.stringify(v)));
  const until = now + TOKEN_MS;
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: origin, exp: Math.floor(until / 1000) + 3600, sub: new URL(site.trim()).origin })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.sign, new TextEncoder().encode(body));
  return { pub: key.pub, until, jwt: `${body}.${b64(new Uint8Array(sig))}` };
}

// --- what is kept ------------------------------------------------------------------------------------

// Questions are named by their Discord message ids, which grow with time.
interface State {
  floor: string; // at or below this, never new
  seen: string[];
  due: string[]; // to be told about
  left: string[] | null; // while sending and after a failed send, the devices still owed; null is every device
  tries: number;
  sent: string[]; // what the last alert was about: a tap on it opens these
  n?: number; // how many alerts for questions went out, tries again apart: a device tells a push for one from a reminder's by it
  again: Record<string, number>; // by question told about: when it is told again, 0 once it was or he opened it
  tokens: Record<string, Token>;
  bad: Record<string, Failed>; // by device: how its last send failed, until one goes through
  stopped?: Record<string, string>; // by a device's name: when its push service said the address is no more
  early?: true; // no snapshot has come yet: only how sending went (noteSends), and no question is known
}
// 0: the push service gave no answer.
export interface Failed { status: number; at: string }
type Snap = Record<string, unknown>;

// The ids of the questions a snapshot shows waiting on his tap (version 5 on).
export function questionsOf(snap: Snap | null | undefined): string[] {
  const rows: unknown[] = Array.isArray(snap?.waiting) ? snap.waiting : [];
  return rows.map((r) => /\/([1-9]\d{14,21})$/.exec(String((r as { link?: unknown } | null)?.link))?.[1]).filter((id): id is string => !!id);
}
const above = (a: string, b: string) => BigInt(a) > BigInt(b);
// By push address, the device's name. An address works only with the key it was made for: with another in place
// (`pub`) those before it are nobody's, and each device gives a new one the next time he opens the site there.
// `had`: how many were on when the key went and their addresses with it.
interface Devices { pub?: string; on: Record<string, string>; had?: number }
export const devicesOf = async (s: DOStorage, pub: string | undefined) => {
  const held = (await s.get(DEVICES)) as Devices | undefined;
  return held?.pub === pub ? (held?.on ?? {}) : {};
};
// A name is only ever two of the site's own fixed words, never anything typed.
const NAMES = BROWSERS.flatMap((b) => SYSTEMS.map((s) => `${b} on ${s}`));
export const deviceName = (v: unknown) => NAMES.find((n) => n === v) ?? "a browser on a device";
// How long the site goes on saying that a device's alerts stopped, when they are never turned on there again.
const STOPPED_MS = 30 * 24 * 60 * 60_000;
const stateOf = async (s: DOStorage) => (await s.get(STATE)) as State | undefined;

const blank = (seen: string[]): State => ({ floor: "0", seen, due: [], left: null, tries: 0, sent: [], again: {}, tokens: {}, bad: {} });
// After an upload is stored, inside the object's lock. A question is new once: the same upload again, new words, or
// a row that drops out and comes back are not. The first time, what was already waiting is not new either.
export async function noteQuestions(storage: DOStorage, before: Snap | null, next: Snap, now: number): Promise<void> {
  const held = await stateOf(storage), s = held && !held.early ? held : { ...blank(questionsOf(before ?? next)), bad: held?.bad ?? {}, stopped: held?.stopped };
  const ids = questionsOf(next);
  const fresh = ids.filter((id) => above(id, s.floor) && !s.seen.includes(id));
  s.seen = [...new Set([...s.seen, ...ids])].sort((a, b) => (above(a, b) ? -1 : 1));
  // Past the rows a snapshot carries, the older ones are only counted: one that comes into view later is not new.
  const oldest = Number(next.waiting_more) > 0 ? ids.reduce((a, b) => (above(a, b) ? b : a), ids[0] ?? "0") : "0";
  for (const at of [oldest, s.seen[SEEN_MAX] ?? "0"]) if (above(at, s.floor)) s.floor = at;
  s.seen = s.seen.slice(0, SEEN_MAX);
  if (fresh.length) Object.assign(s, { due: [...s.due, ...fresh], left: null, tries: 0 });
  await storage.put(STATE, s);
  if (fresh.length) await storage.setAlarm?.(sendAt(now));
}

// This device on, off, or only asked about: whether it is on now, or "full".
export async function setDevice(state: DOState, pub: string | undefined, url: string, on: boolean | undefined, name = deviceName(null)): Promise<boolean | "full"> {
  return state.blockConcurrencyWhile(async () => {
    const all = await devicesOf(state.storage, pub);
    if (on === undefined) return !!all[url];
    // The setting isn't a key just now: nothing can go on or off, and the list is kept for when it is one again.
    if (!pub) return false;
    if (on && !all[url] && Object.keys(all).length >= DEVICES_MAX) return "full";
    const was = url in all;
    if (on) all[url] = name;
    else delete all[url];
    if (on || was) await state.storage.put(DEVICES, { pub, on: all } satisfies Devices);
    // Turned off or on afresh: what failed or stopped before says nothing any more.
    const s = await stateOf(state.storage);
    if (s?.bad?.[url] || s?.stopped?.[name]) {
      delete s.bad[url];
      delete s.stopped?.[name];
      await state.storage.put(STATE, s);
    }
    return on;
  });
}
// He opened the last alert, or saw these questions on the site: they aren't told again. Once answered there, one still
// to be told about isn't told at all: his answer may leave the queue before a snapshot without the question comes.
export async function settle(state: DOState, ids: readonly string[] | null, answered = false): Promise<void> {
  const change = async () => {
    const s = await stateOf(state.storage);
    if (!s) return;
    for (const id of ids ?? s.sent) if (s.seen.includes(id)) s.again[id] = 0;
    if (answered) s.due = s.due.filter((id) => !ids?.includes(id));
    await state.storage.put(STATE, s);
  };
  // What he did stands, whatever becomes of this.
  await state.blockConcurrencyWhile(() => change().catch(() => {}));
}
// With no key alerts are off: no address and nothing about the questions is kept, only how many devices were on.
export async function forget(storage: DOStorage): Promise<void> {
  const had = Object.keys(((await storage.get(DEVICES)) as Devices | undefined)?.on ?? {}).length;
  if (had) await storage.put(DEVICES, { on: {}, had } satisfies Devices);
  await storage.delete(STATE);
}
// What the last alert was about, how many devices alerts are on for, how sending last failed (to this device, or with
// none named to any device on), and the names of the devices whose alerts stopped, each with when. `had`: with none on
// for this key, how many were on for the one before it, so a lost key is told from alerts nobody turned on yet.
export async function lastAlert(storage: DOStorage, pub: string | undefined, now: number, url?: string): Promise<{ last: string[]; asked: number; devices: number; had: number; failed: Failed | null; stopped: Record<string, string> }> {
  const s = await stateOf(storage);
  const on = Object.keys(await devicesOf(storage, pub));
  const held = (await storage.get(DEVICES)) as Devices | undefined;
  const had = held && (!pub || held.pub !== pub) ? held.had || Object.keys(held.on).length : 0;
  const bad = on.filter((d) => !url || d === url).flatMap((d) => s?.bad?.[d] ?? []);
  const stopped = Object.fromEntries(Object.entries(s?.stopped ?? {}).filter(([, at]) => now - Date.parse(at) < STOPPED_MS));
  return { last: s?.sent ?? [], asked: s?.n ?? 0, devices: on.length, had, failed: bad.sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null, stopped };
}

// How a push that wasn't a question's (./remind.ts) went for each device, noted the way sendAlerts notes its own: one
// that failed until the next goes through, and one whose address is no more off the list and named as stopped, also
// when no snapshot has come with the key yet.
export async function noteSends(storage: DOStorage, pub: string, to: readonly string[], status: readonly number[], at: string): Promise<void> {
  const on = await devicesOf(storage, pub);
  const gone = to.filter((_, i) => status[i] === 404 || status[i] === 410);
  const ended = gone.flatMap((d) => on[d] ?? []);
  for (const d of gone) delete on[d];
  if (gone.length) await storage.put(DEVICES, { pub, on } satisfies Devices);
  const s = (await stateOf(storage)) ?? { ...blank([]), early: true };
  for (const n of ended) if (!Object.values(on).includes(n)) s.stopped = { ...s.stopped, [n]: at };
  to.forEach((d, i) => (status[i] >= 200 && status[i] < 300 ? delete s.bad[d] : (s.bad[d] = { status: status[i], at })));
  s.bad = Object.fromEntries(Object.entries(s.bad).filter(([d]) => on[d]));
  await storage.put(STATE, s);
}

// --- sending -------------------------------------------------------------------------------------------

export interface AlertDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  log: (line: string) => void;
}

// Sets the alarm for the next question to tell again, if any.
async function wake(storage: DOStorage, s: State): Promise<void> {
  const at = Object.values(s.again).filter(Boolean);
  if (at.length) await storage.setAlarm?.(Math.min(...at));
}

// The alarm. `waiting` reads, inside the lock, the questions still open. Cloudflare runs an alarm again when it
// throws or is cut off, so each device is crossed off as soon as its push is taken, and once a push may have gone
// out a write that fails is only logged (inside the lock: a throw there restarts the object, and the alarm).
export async function sendAlerts(state: DOState, key: PushKey | null, site: string, waiting: () => Promise<string[]>, deps: AlertDeps): Promise<void> {
  const { storage } = state;
  const now = deps.now();
  const job = await state.blockConcurrencyWhile(async () => {
    const s = await stateOf(storage);
    if (!s) return null;
    const again = Object.keys(s.again).filter((id) => s.again[id] && s.again[id] <= now);
    if (!s.due.length && !again.length) return void (await wake(storage, s));
    if (sendAt(now) > now) return void (await storage.setAlarm?.(sendAt(now)));
    const open = await waiting();
    if (again.length) Object.assign(s, { due: [...new Set([...s.due, ...again])], left: null, tries: 0 });
    for (const id of again) s.again[id] = 0;
    s.again = Object.fromEntries(Object.entries(s.again).filter(([id]) => open.includes(id)));
    const all = Object.keys(await devicesOf(storage, key?.pub));
    const to = s.left ? all.filter((d) => s.left!.includes(d)) : all;
    s.due = s.due.filter((id) => open.includes(id));
    // Each run that sends is a try, counted before it does: one whose end can't be written down isn't run without end.
    if (key && s.due.length && s.tries > TRIES_MIN.length) {
      deps.log(`alerts: given up after ${s.tries} tries, ${to.length} not known to have it`);
      for (const d of to) s.bad[d] ??= { status: 0, at: new Date(now).toISOString() };
      s.due = [];
    }
    if (!key || !to.length) s.due = [];
    if (!s.due.length || !key) {
      await storage.put(STATE, { ...s, left: null, tries: 0 });
      return void (await wake(storage, s));
    }
    const used = all.map((d) => new URL(d).origin);
    s.tokens = Object.fromEntries(Object.entries(s.tokens).filter(([origin]) => used.includes(origin)));
    for (const origin of new Set(to.map((d) => new URL(d).origin))) {
      const held = s.tokens[origin];
      if (held?.pub !== key.pub || held.until <= now) s.tokens[origin] = await tokenFor(origin, key, site, now);
    }
    // Before the send, so a quick tap already finds it, and a run cut off knows whom it still owes.
    s.sent = s.due;
    if (!s.left) s.n = (s.n ?? 0) + 1;
    s.left = to;
    s.tries++;
    for (const id of s.due) s.again[id] ??= againAt(now);
    await storage.put(STATE, s);
    return { s, to, pub: key.pub };
  });
  if (!job) return;
  const keep = (change: () => Promise<void>) =>
    state.blockConcurrencyWhile(() => change().catch(() => deps.log("alerts: what was sent could not be written down")));
  const ttl = String(lifeOf(now));
  const taken = (n: number) => n >= 200 && n < 300;
  const status = await Promise.all(
    job.to.map(async (url) => {
      const headers = { authorization: `vapid t=${job.s.tokens[new URL(url).origin].jwt}, k=${job.pub}`, ttl, urgency: "high", topic: "question" };
      try {
        const res = await deps.fetch(url, { method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(SEND_MS) });
        void res.body?.cancel().catch(() => {});
        if (taken(res.status))
          await keep(async () => {
            const s = (await stateOf(storage))!;
            // Null: a question that came meanwhile goes to every device.
            if (s.left) await storage.put(STATE, { ...s, left: s.left.filter((d) => d !== url) });
          });
        return res.status;
      } catch {
        return 0;
      }
    }),
  );
  const which = (f: (n: number) => boolean) => job.to.filter((_, i) => f(status[i]));
  const gone = which((n) => n === 404 || n === 410);
  const failed = which((n) => n !== 404 && n !== 410 && !taken(n));
  // Counts and status numbers only: never an address.
  if (gone.length) deps.log(`alerts: stopped on ${gone.length}, its push service says`);
  if (failed.length) deps.log(`alerts: ${failed.length} not sent: ${[...new Set(status.filter((n) => n < 200 || n > 299))].join(", ")}`);
  await keep(async () => {
    const on = await devicesOf(storage, job.pub);
    const s = (await stateOf(storage))!;
    const at = new Date(deps.now()).toISOString();
    // One he turned off meanwhile didn't stop by itself, and one that is on at a newer address hasn't stopped.
    const ended = gone.flatMap((d) => on[d] ?? []);
    for (const d of gone) delete on[d];
    for (const n of ended) if (!Object.values(on).includes(n)) s.stopped = { ...s.stopped, [n]: at };
    if (gone.length) await storage.put(DEVICES, { pub: job.pub, on } satisfies Devices);
    job.to.forEach((d, i) => (taken(status[i]) ? delete s.bad[d] : (s.bad[d] = { status: status[i], at })));
    s.bad = Object.fromEntries(Object.entries(s.bad).filter(([d]) => on[d]));
    const later = s.due.filter((id) => !job.s.due.includes(id));
    // A question that came meanwhile has set its own alarm, for every device.
    if (later.length) s.due = later;
    else if (failed.length && s.tries <= TRIES_MIN.length) {
      s.left = failed;
      await storage.setAlarm?.(deps.now() + TRIES_MIN[s.tries - 1] * 60_000);
    } else {
      Object.assign(s, { due: [], left: null, tries: 0 });
      await wake(storage, s);
    }
    await storage.put(STATE, s);
  });
}
