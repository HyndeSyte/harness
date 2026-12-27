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
import { fromBase64, isPlainObject, type KeyEntry } from "../../shared/canonical";
import { type Answer, closes, fire, type Held, mayPush, minuteOf, type Moment, type Moments, momentsBytes, newStore, take } from "../../shared/moments";
import { type AlertDeps, devicesOf, goneDevices, type PushKey, type Token, tokenFor } from "./alerts";
import type { DOState, DOStorage } from "./worker";

export const REMIND = "remind:state";
// How long after a failed send each next try comes, in minutes, while the event hasn't begun.
export const RETRY_MIN = [1, 5] as const;
const SEND_MS = 10_000;
const MIN = 60_000;

interface Owed {
  pairs: Moment[];
  left: string[] | null; // while sending and after a failed send, the devices still owed; null is every device
  tries: number;
  at: number; // when the next try comes
}
interface Kept {
  held: Held;
  list: Moment[]; // the last list's, when it is kept
  owed: Owed | null;
  tokens: Record<string, Token>;
}
// A store with nothing in it gets its id now, and the caller writes it down before anyone is told.
const keptOf = async (s: DOStorage): Promise<Kept> => ((await s.get(REMIND)) as Kept | undefined) ?? { held: newStore(crypto.randomUUID()), list: [], owed: null, tokens: {} };
export const dryLine = (n: number) => `reminders: dry run, ${n} would be sent`;
// What has just been written down as fired is owed to every device.
const owe = (k: Kept, due: Moment[], now: number): Owed | null => (due.length && k.held.state === "on" ? { pairs: [...(k.owed?.pairs ?? []), ...due], left: null, tries: 0, at: now } : k.owed);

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
// that is due is owed at once. A push still owed for a pair it leaves out isn't tried again; off or dry ends them all.
// `counted`: how many a dry run would have sent.
export async function takeList(state: DOState, sent: unknown, hold: boolean, now: () => number): Promise<{ status: number; answer: Answer; counted: number }> {
  const { storage } = state;
  return state.blockConcurrencyWhile(async () => {
    const before = await keptOf(storage), at = now();
    const t = take(sent, at, hold, before.held);
    const k: Kept = { ...before, held: t.held };
    if (t.keep) {
      const list = sent as Moments;
      const pairs = list.state === "on" ? (k.owed?.pairs ?? []).filter((p) => list.moments.some((q) => q[0] === p[0] && q[1] === p[1])) : [];
      k.list = t.keep;
      k.owed = k.owed && pairs.length ? { ...k.owed, pairs } : null;
      k.owed = owe(k, t.due, at);
    }
    await storage.put(REMIND, k);
    return { status: t.status, answer: t.answer, counted: k.held.state === "dry" ? t.due.length : 0 };
  });
}

// When reminders next want the alarm, or null: a try that is owed, a pair already due, or the next pair's minute.
export async function remindAt(storage: DOStorage, now: number): Promise<number | null> {
  const k = await keptOf(storage);
  const next = k.list.find((p) => p[0] > minuteOf(now));
  const due = fire(k.list, now, k.held).due.length > 0;
  const at = [k.owed?.at, due ? now : undefined, next && next[0] * MIN].filter((n) => typeof n === "number");
  return at.length ? Math.min(...at) : null;
}

// The alarm's part. One push to a device however many pairs are due together. Each device is crossed off as its push
// is taken, so a run cut off knows whom it owes. The log has counts, and nothing else of what was sent.
export async function sendReminders(state: DOState, key: PushKey | null, site: string, deps: AlertDeps): Promise<void> {
  const { storage } = state;
  const now = deps.now();
  const job = await state.blockConcurrencyWhile(async () => {
    const k = await keptOf(storage);
    const before = JSON.stringify(k);
    const all = Object.keys(await devicesOf(storage, key?.pub));
    const { due, held } = fire(k.list, now, k.held);
    k.held = held;
    k.owed = owe(k, due, now);
    if (due.length && held.state === "dry") deps.log(dryLine(due.length));
    const owed = k.owed;
    if (owed) owed.pairs = owed.pairs.filter((p) => mayPush(k.held, p, minuteOf(now)));
    if (owed && !owed.pairs.length) k.owed = null;
    const wait = !k.owed || k.owed.at > now;
    const to = k.owed?.left ? all.filter((d) => k.owed?.left?.includes(d)) : all;
    if (!wait && (!key || !to.length)) k.owed = null;
    if (k.owed && !wait) k.owed.left = to;
    const pairs = wait || !k.owed ? [] : k.owed.pairs;
    if (!pairs.length || !key || !to.length) {
      // Only a change is written: an alarm that rang for a question writes nothing here.
      if (JSON.stringify(k) !== before) await storage.put(REMIND, k);
      return null;
    }
    const used = all.map((d) => new URL(d).origin);
    k.tokens = Object.fromEntries(Object.entries(k.tokens).filter(([origin]) => used.includes(origin)));
    for (const origin of new Set(to.map((d) => new URL(d).origin))) {
      const held = k.tokens[origin];
      if (held?.pub !== key.pub || held.until <= now) k.tokens[origin] = await tokenFor(origin, key, site, now);
    }
    await storage.put(REMIND, k);
    return { to, pairs, tokens: k.tokens, pub: key.pub };
  });
  if (!job) return;
  const keep = (change: () => Promise<void>) => state.blockConcurrencyWhile(() => change().catch(() => deps.log("reminders: what was sent could not be written down")));
  const ttl = String(Math.max(60, Math.floor((Math.max(...job.pairs.map(closes)) * MIN - now) / 1000)));
  const took = (n: number) => n >= 200 && n < 300;
  const status = await Promise.all(
    job.to.map(async (url) => {
      const headers = { authorization: `vapid t=${job.tokens[new URL(url).origin].jwt}, k=${job.pub}`, ttl, urgency: "high", topic: "reminder" };
      try {
        const res = await deps.fetch(url, { method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(SEND_MS) });
        void res.body?.cancel().catch(() => {});
        if (took(res.status))
          await keep(async () => {
            const k = await keptOf(storage);
            if (k.owed?.left) await storage.put(REMIND, { ...k, owed: { ...k.owed, left: k.owed.left.filter((d) => d !== url) } });
          });
        return res.status;
      } catch {
        return 0;
      }
    }),
  );
  const which = (f: (n: number) => boolean) => job.to.filter((_, i) => f(status[i]));
  const gone = which((n) => n === 404 || n === 410);
  const failed = which((n) => n !== 404 && n !== 410 && !took(n));
  if (gone.length) deps.log(`reminders: stopped on ${gone.length}, its push service says`);
  if (failed.length) deps.log(`reminders: ${failed.length} not sent: ${[...new Set(status.filter((n) => !took(n) && n !== 404 && n !== 410))].join(", ")}`);
  await keep(async () => {
    if (gone.length) await goneDevices(storage, job.pub, gone, new Date(deps.now()).toISOString());
    const k = await keptOf(storage);
    // Null: a pair that came due meanwhile goes to every device, at once.
    if (!k.owed?.left) return;
    const at = deps.now() + (RETRY_MIN[k.owed.tries] ?? 0) * MIN;
    const again = failed.length > 0 && k.owed.tries < RETRY_MIN.length && k.owed.pairs.some((p) => mayPush(k.held, p, minuteOf(at)));
    await storage.put(REMIND, { ...k, owed: again ? { ...k.owed, left: failed, tries: k.owed.tries + 1, at } : null });
  });
}
