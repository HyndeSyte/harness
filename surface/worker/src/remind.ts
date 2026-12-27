// Reminders on his phone, the Worker's part (shared/moments.ts; surface/README.md, Reminders). The link hands over
// minutes in pairs, when to alert and when the event starts, and nothing else of his calendar. At a pair's minute
// each device with alerts on gets the same empty push a question brings; the phone works out the words from its own
// sealed copy of the calendar. Quiet hours don't apply: he set the reminder for that minute himself.
//
// Two ways, by one setting (REMIND_HOLD). Off, as it ships: a list is asked what is due and not kept, and the link sends
// it again each minute while a reminder waits, so reminders come only while home is up. On: the list is kept, replaced
// by each upload, and reminders come from it while home is down too. Either way the store keeps what the contract's Held
// has (its own id, the last list's number, whether reminders are on, the pairs that fired), so a list that comes late,
// again, or for a store that was emptied is refused, and no pair fires twice. The sending is the store's alarm's.
//
// Fired is written down before a push goes, so it means neither that one went nor that a phone showed it. What no push
// service took is counted (`unsent`) and said by GET /alerts; what a phone showed is home's to ask.
import { fromBase64, isPlainObject, type KeyEntry } from "../../shared/canonical";
import { type Answer, closes, fire, type Held, mayPush, minuteOf, type Moment, type Moments, momentsBytes, newStore, take } from "../../shared/moments";
import { type AlertDeps, devicesOf, noteSends, type PushKey, type Token, tokenFor } from "./alerts";
import type { DOState, DOStorage } from "./worker";

export const REMIND = "remind:state";
// A send its service refused has one more try, this long after, in the same run. One with no answer has none: it may have been taken.
export const AGAIN_MS = 3_000;
const SEND_MS = 10_000;
const MIN = 60_000;

const V = 1;
interface Kept {
  v: typeof V;
  held: Held;
  list: Moment[]; // the last list's, when it is kept
  due: Moment[]; // written down as fired by an upload, for the alarm it sets to send
  unsent: Unsent | null;
  tokens: Record<string, Token>;
}
// How many no push service took since one last did, and when the last of them was. Set before a push goes, so a run that
// was cut off counts.
export interface Unsent { n: number; at: string }
// A store with nothing in it, or with what another version kept, gets its id now, and the caller writes it down before
// anyone is told.
const keptOf = async (s: DOStorage): Promise<Kept> => {
  const k = (await s.get(REMIND)) as Kept | undefined;
  return k?.v === V ? k : { v: V, held: newStore(crypto.randomUUID()), list: [], due: [], unsent: null, tokens: {} };
};
export const unsentOf = async (s: DOStorage) => (await keptOf(s)).unsent;
export const dryLine = (n: number) => `reminders: dry run, ${n} would be sent`;

// An upload's list, or its refusal: exactly a signed list, signed by an active key of the snapshot's own list under
// the list's own words. Whether the list is any good, and may be taken, is the store's to say (takeList).
export async function readMoments(v: unknown, keys: readonly KeyEntry[], refused: string): Promise<{ list: unknown } | { status: number; error: string }> {
  if (!isPlainObject(v) || Object.keys(v).sort().join() !== "key_id,list,sig" || typeof v.key_id !== "string" || typeof v.sig !== "string") return { status: 400, error: "not exactly a signed list's fields" };
  const { key_id, sig } = v;
  const list = v.list as Moments;
  const entry = keys.find((k) => k.id === key_id && !k.retired);
  let ok = false;
  try {
    const key = entry && (await crypto.subtle.importKey("raw", new Uint8Array(entry.raw), { name: "Ed25519" }, false, ["verify"]));
    ok = !!key && (await crypto.subtle.verify({ name: "Ed25519" }, key, new Uint8Array(fromBase64(sig)), new Uint8Array(momentsBytes(list, key_id))));
  } catch {
    // Not a signature: refused below.
  }
  if (!ok) return { status: 403, error: refused };
  return { list };
}

// A list, under the object's lock: refused, or taken in place of the last, by the contract's own question. What it brings
// that is due waits for the alarm, less what a list since leaves out.
// `counted`: how many a dry run would have sent.
export async function takeList(state: DOState, sent: unknown, hold: boolean, now: () => number): Promise<{ status: number; answer: Answer; counted: number }> {
  const { storage } = state;
  return state.blockConcurrencyWhile(async () => {
    const before = await keptOf(storage), at = now();
    const t = take(sent, at, hold, before.held);
    const k: Kept = { ...before, held: t.held };
    if (t.keep) {
      const { moments } = sent as Moments;
      k.list = t.keep;
      k.due = [...k.due.filter((p) => moments.some((q) => q[0] === p[0] && q[1] === p[1])), ...t.due];
    }
    await storage.put(REMIND, k);
    return { status: t.status, answer: t.answer, counted: k.held.state === "dry" ? t.due.length : 0 };
  });
}

// When reminders next want the alarm, or null: a pair already due, or the next pair's minute.
export async function remindAt(storage: DOStorage, now: number): Promise<number | null> {
  const k = await keptOf(storage);
  const next = k.list.find((p) => p[0] > minuteOf(now));
  const due = fire(k.list, now, k.held).due.length > 0;
  return k.due.length || due ? now : next ? next[0] * MIN : null;
}

// The alarm's part. One push to a device however many pairs are due together, and nothing of it left for a later run: a
// run cut off sends none again, and what it had is counted as unsent. The log has counts, and nothing else of what was sent.
export async function sendReminders(state: DOState, key: PushKey | null, site: string, deps: AlertDeps): Promise<void> {
  const { storage } = state;
  const now = deps.now();
  const job = await state.blockConcurrencyWhile(async () => {
    const k = await keptOf(storage);
    const { due, held } = fire(k.list, now, k.held);
    if (!due.length && !k.due.length) return null; // an alarm that rang for a question writes nothing here
    if (due.length && held.state === "dry") deps.log(dryLine(due.length));
    const all = held.state === "on" ? [...k.due, ...due] : [];
    const pairs = all.filter((p) => mayPush(held, p, minuteOf(now)));
    const to = key ? Object.keys(await devicesOf(storage, key.pub)) : [];
    if (key && pairs.length) {
      const origins = new Set(to.map((d) => new URL(d).origin));
      k.tokens = Object.fromEntries(Object.entries(k.tokens).filter(([origin]) => origins.has(origin)));
      for (const origin of origins) {
        const token = k.tokens[origin];
        if (token?.pub !== key.pub || token.until <= now) k.tokens[origin] = await tokenFor(origin, key, site, now);
      }
    }
    const unsent = all.length ? { n: (k.unsent?.n ?? 0) + all.length, at: new Date(now).toISOString() } : k.unsent;
    await storage.put(REMIND, { ...k, held, due: [], unsent });
    if (all.length > pairs.length) deps.log(`reminders: ${all.length - pairs.length} not sent, the event had begun`);
    if (pairs.length && !to.length) deps.log(`reminders: ${pairs.length} not sent, ${key ? "no device has alerts on" : "alerts have no key"}`);
    return key && pairs.length && to.length ? { store: held.store, to, pairs, tokens: k.tokens, pub: key.pub } : null;
  });
  if (!job) return;
  const took = (n: number) => n >= 200 && n < 300;
  const gone = (n: number) => n === 404 || n === 410;
  const push = async (url: string, pairs: Moment[]): Promise<number> => {
    // Held by its service until the event starts, and no longer.
    const ttl = String(Math.max(0, Math.floor((Math.max(...pairs.map(closes)) * MIN - deps.now()) / 1000)));
    const headers = { authorization: `vapid t=${job.tokens[new URL(url).origin].jwt}, k=${job.pub}`, ttl, urgency: "high", topic: "reminder" };
    try {
      const res = await deps.fetch(url, { method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(SEND_MS) });
      void res.body?.cancel().catch(() => {});
      return res.status;
    } catch {
      return 0;
    }
  };
  const status = await Promise.all(job.to.map((url) => push(url, job.pairs)));
  const refused = (n: number) => n > 0 && !took(n) && !gone(n);
  if (status.some(refused)) {
    await (deps.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))))(AGAIN_MS);
    // Asked anew: he may have turned reminders off, or alerts on that device, and the event may have begun.
    const { held } = await keptOf(storage);
    const on = await devicesOf(storage, job.pub);
    const pairs = held.store === job.store ? job.pairs.filter((p) => mayPush(held, p, minuteOf(deps.now()))) : [];
    const again = async (url: string, i: number) => {
      if (refused(status[i]) && url in on) status[i] = await push(url, pairs);
    };
    if (pairs.length) await Promise.all(job.to.map(again));
  }
  const stopped = status.filter(gone).length;
  const failed = status.filter((n) => !took(n) && !gone(n));
  if (stopped) deps.log(`reminders: stopped on ${stopped}, its push service says`);
  if (failed.length) deps.log(`reminders: not sent to ${failed.length}: ${[...new Set(failed)].join(", ")}`);
  await state.blockConcurrencyWhile(async () => {
    try {
      await noteSends(storage, job.pub, job.to, status, new Date(deps.now()).toISOString());
      const k = await keptOf(storage);
      if (k.held.store === job.store && status.some(took)) await storage.put(REMIND, { ...k, unsent: null });
    } catch {
      deps.log("reminders: what was sent could not be written down");
    }
  });
}
