// Alerts (surface/README.md, Alerts): one web push to each device he turned on when a question starts waiting on
// his tap. The push is empty: the service worker (app/public/sw.js) shows its own fixed words, so nothing of the
// question reaches a push service, and all that is kept of a device is the address its browser gave.
//
// An upload only notes what is new and sets the store object's alarm, so it never waits on a push service. The
// alarm sends (sendAlerts), after looking again at what still waits: an answered question brings nothing.
import type { DOState, DOStorage } from "./worker";

export const DEVICES = "alerts:devices";
export const STATE = "alerts:state";
export const DEVICES_MAX = 10;
const SEEN_MAX = 500;
// How long after a failed send each next try comes, in minutes; then that alert is given up.
export const TRIES_MIN = [1, 5, 30, 120] as const;
const SEND_MS = 10_000;
// A phone that is off gets the alert when it is back, for a day.
const TTL_S = 24 * 60 * 60;

// The house rule for what can wait (Cain's link/core.ts quietHours): nothing from 10 PM to 7 AM, home's time.
const HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
const quiet = (ms: number) => {
  const h = Number(HOUR.format(ms));
  return h >= 22 || h < 7;
};
const QUARTER = 15 * 60_000;
export function sendAt(ms: number): number {
  if (!quiet(ms)) return ms;
  let t = Math.ceil(ms / QUARTER) * QUARTER;
  while (quiet(t)) t += QUARTER;
  return t;
}

// The push services a browser may name: the Worker posts nowhere else, whatever a request says.
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+(push\.apple\.com|notify\.windows\.com))$/;
export function isPushAddress(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 1024) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && HOSTS.test(u.hostname);
  } catch {
    return false;
  }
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
interface Token { pub: string; until: number; jwt: string }
const TOKEN_MS = 12 * 60 * 60_000;
// `sub` is the site's plain https origin, no slash or space around it: Apple refuses one that isn't a URL or mailto:.
async function tokenFor(origin: string, key: PushKey, site: string, now: number): Promise<Token> {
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
  tokens: Record<string, Token>;
  bad: Record<string, Failed>; // by device: how its last send failed, until one goes through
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
const devicesOf = async (s: DOStorage) => ((await s.get(DEVICES)) as string[] | undefined) ?? [];
const stateOf = async (s: DOStorage) => (await s.get(STATE)) as State | undefined;

// After an upload is stored, inside the object's lock. A question is new once: the same upload again, new words, or
// a row that drops out and comes back are not. The first time, what was already waiting is not new either.
export async function noteQuestions(storage: DOStorage, before: Snap | null, next: Snap, now: number): Promise<void> {
  const s = (await stateOf(storage)) ?? { floor: "0", seen: questionsOf(before ?? next), due: [], left: null, tries: 0, sent: [], tokens: {}, bad: {} };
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
export async function setDevice(state: DOState, url: string, on: boolean | undefined): Promise<boolean | "full"> {
  return state.blockConcurrencyWhile(async () => {
    const all = await devicesOf(state.storage);
    if (on === undefined || on === all.includes(url)) return all.includes(url);
    if (on && all.length >= DEVICES_MAX) return "full";
    await state.storage.put(DEVICES, on ? [...all, url] : all.filter((d) => d !== url));
    // Turned off or on afresh: what failed before says nothing any more.
    const s = await stateOf(state.storage);
    if (s?.bad?.[url]) {
      delete s.bad[url];
      await state.storage.put(STATE, s);
    }
    return on;
  });
}
// What the last alert was about, and how sending last failed: to this device, or with none named to any device on.
export async function lastAlert(storage: DOStorage, url?: string): Promise<{ last: string[]; failed: Failed | null }> {
  const s = await stateOf(storage);
  const bad = (await devicesOf(storage)).filter((d) => !url || d === url).flatMap((d) => s?.bad?.[d] ?? []);
  return { last: s?.sent ?? [], failed: bad.sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null };
}

// --- sending -------------------------------------------------------------------------------------------

export interface AlertDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  log: (line: string) => void;
}

// The alarm. `waiting` reads, inside the lock, the questions still open. Cloudflare runs an alarm again when it
// throws or is cut off, so each device is crossed off as soon as its push is taken, and once a push may have gone
// out a write that fails is only logged (inside the lock: a throw there restarts the object, and the alarm).
export async function sendAlerts(state: DOState, key: PushKey | null, site: string, waiting: () => Promise<string[]>, deps: AlertDeps): Promise<void> {
  const { storage } = state;
  const now = deps.now();
  const job = await state.blockConcurrencyWhile(async () => {
    const s = await stateOf(storage);
    if (!s?.due.length) return null;
    if (quiet(now)) return void (await storage.setAlarm?.(sendAt(now)));
    const open = await waiting();
    const all = await devicesOf(storage);
    const to = s.left ? all.filter((d) => s.left!.includes(d)) : all;
    s.due = s.due.filter((id) => open.includes(id));
    if (!key || !to.length) s.due = [];
    if (!s.due.length || !key) return void (await storage.put(STATE, { ...s, left: null, tries: 0 }));
    for (const origin of new Set(to.map((d) => new URL(d).origin))) {
      const held = s.tokens[origin];
      if (held?.pub !== key.pub || held.until <= now) s.tokens[origin] = await tokenFor(origin, key, site, now);
    }
    // Before the send, so a quick tap already finds it, and a run cut off knows whom it still owes.
    s.sent = s.due;
    s.left = to;
    await storage.put(STATE, s);
    return { s, to, pub: key.pub };
  });
  if (!job) return;
  const keep = (change: () => Promise<void>) =>
    state.blockConcurrencyWhile(() => change().catch(() => deps.log("alerts: what was sent could not be written down")));
  const taken = (n: number) => n >= 200 && n < 300;
  const status = await Promise.all(
    job.to.map(async (url) => {
      const headers = { authorization: `vapid t=${job.s.tokens[new URL(url).origin].jwt}, k=${job.pub}`, ttl: String(TTL_S), urgency: "high", topic: "question" };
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
  if (failed.length) deps.log(`alerts: ${failed.length} not sent: ${[...new Set(status.filter((n) => n < 200 || n > 299))].join(", ")}`);
  await keep(async () => {
    const on = (await devicesOf(storage)).filter((d) => !gone.includes(d));
    if (gone.length) await storage.put(DEVICES, on);
    const s = (await stateOf(storage))!;
    const at = new Date(deps.now()).toISOString();
    job.to.forEach((d, i) => (taken(status[i]) ? delete s.bad[d] : (s.bad[d] = { status: status[i], at })));
    s.bad = Object.fromEntries(Object.entries(s.bad).filter(([d]) => on.includes(d)));
    const later = s.due.filter((id) => !job.s.due.includes(id));
    // A question that came meanwhile has set its own alarm, for every device.
    if (later.length) s.due = later;
    else if (failed.length && s.tries < TRIES_MIN.length) {
      s.left = failed;
      await storage.setAlarm?.(deps.now() + TRIES_MIN[s.tries++] * 60_000);
    } else Object.assign(s, { due: [], left: null, tries: 0 });
    await storage.put(STATE, s);
  });
}
