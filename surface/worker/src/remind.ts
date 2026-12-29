// Reminders on his phone, the Worker's part (shared/moments.ts; surface/README.md, Reminders). The link hands over
// minutes in pairs, when to alert and when the event starts, and nothing else of his calendar. At a pair's minute
// each device with alerts on gets the same empty push a question brings; the phone finds the words itself. Quiet
// hours don't apply: he chose that minute.
//
// By one setting (REMIND_HOLD) a list is kept and goes on while home is down, or, as it ships, asked what is due and not
// kept. Either way the store keeps what the contract's Held has, so a list that comes late, again, or for a store that was
// emptied is refused, and no pair fires twice. The sending is the store's alarm's.
//
// Fired is written down before a push goes, so it means neither that one went (GET /alerts has `unsent`) nor that a
// phone showed it. Which no phone has confirmed is kept apart, below, and home reads that (GET /alerts/shown).
import { fromBase64, isPlainObject, type KeyEntry } from "../../shared/canonical";
import { type Answer, closed, closes, fire, type Held, mayPush, minuteOf, type Moment, type Moments, momentsBytes, newStore, START_MAX_MIN, take } from "../../shared/moments";
import { type AlertDeps, devicesOf, noteSends, type PushKey, type Token, tokenFor } from "./alerts";
import type { DOState, DOStorage } from "./worker";

export const REMIND = "remind:state";
const SEND_MS = 10_000;
const MIN = 60_000;
const UNSENT_MS = 2 * 24 * 60 * MIN;

const V = 1;
interface Kept {
  v: typeof V;
  held: Held;
  list: Moment[]; // the last list's, when it is kept
  due: Moment[]; // written down as fired by an upload, for the alarm it sets to send
  out: Unsent | null; // the run whose pushes are out: written before they go, so one still here was cut off
  unsent: Unsent | null;
  tokens: Record<string, Token>;
  open: Row[]; // what no phone has confirmed, and how many ended so
  ended: number;
  words: Moment[]; // what a phone said it showed before its row was made
}
// The last run with a reminder no push service took: how many, when, and how many of those because their event had
// begun. No later success takes it away; it goes after two days.
export interface Unsent { n: number; at: string; late: number }
// A store with nothing in it, or with what another version kept, gets its id now, and the caller writes it down before
// anyone is told.
const keptOf = async (s: DOStorage): Promise<Kept> => {
  const k = (await s.get(REMIND)) as Kept | undefined;
  return { open: [], ended: 0, words: [], ...(k?.v === V ? k : { v: V, held: newStore(crypto.randomUUID()), list: [], due: [], out: null, unsent: null, tokens: {} }) };
};
export async function unsentOf(s: DOStorage, now: number): Promise<Unsent | null> {
  const { out, unsent } = await keptOf(s), age = (u: Unsent) => now - Date.parse(u.at);
  const last = out && age(out) > MIN ? out : unsent;
  return last && age(last) < UNSENT_MS ? last : null;
}
const same = (p: Moment, q: Moment) => p[0] === q[0] && p[1] === q[1];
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
    const at = now(), before = settled(await keptOf(storage), minuteOf(at));
    const t = take(sent, at, hold, before.held);
    const k: Kept = { ...before, held: t.held };
    if (t.keep) {
      const { moments } = sent as Moments, m = minuteOf(at);
      // One that comes with its event begun was never to go: only one held since before is missed (sendReminders).
      k.list = t.keep.filter((p) => !closed(p, m) || before.list.some((q) => same(p, q)));
      // One that was to be sent and whose event has begun stays, for the alarm to say that it wasn't.
      k.due = [...k.due.filter((p) => (closed(p, m) && before.held.state === "on") || moments.some((q) => same(p, q))), ...t.due];
      const on = t.held.state === "on";
      // His list has no pair whose event has begun: such a row stays, and one the alarm never came for gets its own here.
      k.open = before.open.map((r) => ({ ...r, gone: !on || (closed(r.p, m) ? !!r.gone : !moments.some((q) => same(q, r.p))) }));
      if (on) k.open.push(...rowsOf(before, t.due, at), ...rowsOf(before, overdue(before, m).filter((p) => closed(p, m) && !k.list.some((q) => same(q, p)))));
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

// The alarm's part: one push to a device however many pairs are due together, and none of it a second time.
//
// The pushes start inside the lock, right after what they go by was read; only their answers are waited for outside it.
// One stands for every pair, held as long as any is of use: the phone looks up by its own clock which are (moments.ts,
// dueNow), so one that comes late names no event that has begun.
export async function sendReminders(state: DOState, key: PushKey | null, site: string, deps: AlertDeps): Promise<void> {
  const { storage } = state;
  const job = await state.blockConcurrencyWhile(async () => {
    const now = deps.now(), m = minuteOf(now), k = settled(await keptOf(storage), m);
    const { due, held } = fire(k.list, now, k.held);
    const on = held.state === "on";
    // One the alarm came too late for: it never fired, and its event has begun.
    const missed = on ? k.list.filter((p) => closed(p, m) && !held.fired.some((q) => same(p, q))) : [];
    if (!due.length && !k.due.length && !missed.length) return null; // it rang for a question
    if (due.length && held.state === "dry") deps.log(dryLine(due.length));
    const all = on ? [...k.due, ...due, ...missed] : [];
    const open = () => all.filter((p) => mayPush(held, p, minuteOf(deps.now())));
    const to = key && open().length ? Object.keys(await devicesOf(storage, key.pub)) : [];
    if (key && to.length) {
      const origins = new Set(to.map((d) => new URL(d).origin));
      k.tokens = Object.fromEntries(Object.entries(k.tokens).filter(([origin]) => origins.has(origin)));
      for (const origin of origins) {
        const token = k.tokens[origin];
        if (token?.pub !== key.pub || token.until <= now) k.tokens[origin] = await tokenFor(origin, key, site, now);
      }
    }
    const out = all.length ? { n: all.length, at: new Date(now).toISOString(), late: all.length - open().length } : null;
    const rows = on ? [...k.open, ...rowsOf(k, due, now), ...rowsOf(k, missed)] : k.open;
    await storage.put(REMIND, { ...k, open: rows, held, list: k.list.filter((p) => p[0] > m), due: [], out, unsent: k.out ?? k.unsent } satisfies Kept);
    if (!out) return null;
    const t = deps.now(), pairs = all.filter((p) => mayPush(held, p, minuteOf(t))), left = Math.max(...pairs.map(closes)) * MIN - t;
    const push = async (url: string): Promise<number> => {
      const headers = { authorization: `vapid t=${k.tokens[new URL(url).origin].jwt}, k=${key!.pub}`, ttl: String(Math.ceil(left / 1000)), urgency: "high", topic: "reminder" };
      try {
        const res = await deps.fetch(url, { method: "POST", headers, redirect: "manual", signal: AbortSignal.timeout(SEND_MS) });
        void res.body?.cancel().catch(() => {});
        return res.status;
      } catch {
        return 0;
      }
    };
    const sends = pairs.length ? to : [];
    return { out, pairs: pairs.length, to: sends, status: Promise.all(sends.map(push)) };
  });
  if (!job) return;
  const { out, pairs, to } = job, late = out.n - pairs;
  const status = await job.status;
  const took = (n: number) => n >= 200 && n < 300, gone = (n: number) => n === 404 || n === 410;
  const stopped = status.filter(gone).length, failed = status.filter((n) => !took(n) && !gone(n));
  if (late) deps.log(`reminders: ${late} not sent, the event had begun`);
  if (pairs && !to.length) deps.log(`reminders: ${pairs} not sent, ${key ? "no device has alerts on" : "alerts have no key"}`);
  if (stopped) deps.log(`reminders: stopped on ${stopped}, its push service says`);
  if (failed.length) deps.log(`reminders: not sent to ${failed.length}: ${[...new Set(failed)].join(", ")}`);
  const n = status.some(took) ? late : out.n;
  const note = async () => {
    // Not over what a store emptied meanwhile holds.
    const k = await keptOf(storage);
    if (k.out?.at === out.at) await storage.put(REMIND, { ...k, out: null, unsent: n ? { ...out, n, late } : k.unsent } satisfies Kept);
    if (key && to.length) await noteSends(storage, key.pub, to, status, new Date(deps.now()).toISOString());
  };
  // Once more when it fails: a run that isn't noted counts as cut off, though its pushes went.
  await state.blockConcurrencyWhile(() => note().catch(note).catch(() => deps.log("reminders: what was sent could not be written down")));
}

// --- what no phone has confirmed --------------------------------------------------------------------------------------
// One row a pair, made in the write that says it fired, so before its push, and never anew. It stays until its event
// starts, or STAY_MIN from its push if that is later: home waits 4 minutes before it tells him. A row ends confirmed by a
// phone (`seen`), left out by a newer list (`gone`, while the lists lack it), or not confirmed, and counted in `ended`.
export const STAY_MIN = 8;
interface Row { p: Moment; from: number; seen?: boolean; gone?: boolean }
const over = ({ p, from }: Row, m: number) => m >= Math.max(closes(p), minuteOf(from) + STAY_MIN);
// A pair fires once (Held), so no row is made twice. One a phone has spoken for already is made confirmed.
const rowsOf = ({ words }: Kept, pairs: readonly Moment[], from?: number): Row[] => pairs.map((p) => ({ p, from: from ?? p[0] * MIN, ...(words.some((q) => same(p, q)) ? { seen: true } : null) }));
// Kept, its minute has come, and it hasn't fired: the alarm is late.
const overdue = ({ held, list }: Kept, m: number) => (held.state === "on" ? list.filter((p) => p[0] <= m && !held.fired.some((q) => same(q, p))) : []);

// What is kept, with each row that is over taken out and counted, once: also a pair the alarm never came for, which goes
// from the list to what the alarm says it couldn't send. The read and every write that changes rows begin with this one, so a write stores what a read before it
// said, and `ended` never goes down in one store. Rows have no limit of their own: a list has, and none outlives a day.
function settled(k: Kept, m: number): Kept {
  const late = rowsOf(k, overdue(k, m)).filter((r) => over(r, m)), done = [...k.open.filter((r) => over(r, m)), ...late].filter((r) => !r.seen && !r.gone);
  const words = k.words.filter((p) => !over({ p, from: p[0] * MIN }, m)); // after `late` has gone by them
  return { ...k, words, open: k.open.filter((r) => !over(r, m)), list: k.list.filter((p) => !late.some((r) => same(r.p, p))), due: [...k.due, ...late.map((r) => r.p)], ended: k.ended + done.length };
}

// For home (GET /alerts/shown): also those the alarm is late for.
export async function unconfirmed(storage: DOStorage, now: number): Promise<{ open: { at: number; end: number; from: number }[]; ended: number }> {
  const m = minuteOf(now), k = settled(await keptOf(storage), m), { ended } = k;
  const rows = [...k.open, ...rowsOf(k, overdue(k, m))].filter((r) => !r.seen && !r.gone);
  return { open: rows.map(({ p, from }) => ({ at: p[0], end: closes(p), from: minuteOf(from) })), ended };
}

// A device's word that it showed these pairs, as its own copy of his calendar has them: so an event that moved isn't
// confirmed by its old time, nor one of two in a minute by the other. Only an iPhone's counts, by the name kept here with
// its address.
//
// One with no row yet is kept as said, by its exact pair, until a row for it would be over: a phone shows what is due by
// its own copy, whatever the site was told. Its list may still be on the way, reminders be off or dry here, or the alarm
// late. "early": there is no room to keep one that hasn't gone. The rest are noted, and the phone says it again.
const WORD_MAX = 40;
const WORDS_MAX = 80;
const AHEAD_MIN = 24 * 60; // a phone shows none before its minute: one this far ahead is a wrong clock's
const isPair = (p: unknown): p is Moment => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isSafeInteger(n) && n > 0) && p[0] <= p[1];
export async function noteShown(state: DOState, pub: string | undefined, word: unknown, deps: { now: () => number }): Promise<{ result: "noted" | "early" } | { result: "refused"; error: string }> {
  const refused = (error: string) => ({ result: "refused", error }) as const;
  if (!isPlainObject(word) || Object.keys(word).sort().join() !== "pairs,url" || typeof word.url !== "string") return refused("not exactly a shown word's fields");
  const { url, pairs } = word;
  if (!Array.isArray(pairs) || !pairs.length || pairs.length > WORD_MAX || !pairs.every(isPair)) return refused(`pairs: not 1 to ${WORD_MAX} pairs of minutes`);
  if (pairs.some(([at, start]) => at > minuteOf(deps.now()) + AHEAD_MIN || start > at + START_MAX_MIN)) return refused("pairs: over a day ahead");
  return state.blockConcurrencyWhile(async () => {
    const { storage } = state, name = (await devicesOf(storage, pub))[url];
    if (!name) return refused("url: alerts aren't on for this device");
    if (!/ on iPhone$/.test(name)) return { result: "noted" };
    const m = minuteOf(deps.now()), k = settled(await keptOf(storage), m), { open } = k;
    const names = (r: Row) => !r.seen && pairs.some((p) => same(p, r.p));
    const words = [...k.words];
    for (const p of pairs) if (!over({ p, from: p[0] * MIN }, m) && ![...open.map((r) => r.p), ...words].some((q) => same(p, q))) words.push(p);
    const early = words.length > WORDS_MAX;
    if (open.some(names) || words.length > k.words.length) await storage.put(REMIND, { ...k, open: open.map((r) => (names(r) ? { ...r, seen: true } : r)), words: words.slice(0, WORDS_MAX) } satisfies Kept);
    return { result: early ? "early" : "noted" };
  });
}
