// What he answers on his site ends once, whatever write fails on the way (link/site.ts, "The one rule"). A loop fails each
// write of the link's files in turn, once or for a while, for every kind of entry but his messages and box notes, with the clock moving past every limit
// meanwhile; then the disk works again. A fake Worker queue, fake keys and the link rig; no real token or key is read.
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Answer, bytesOf, deviceIdOf, type Enroll, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { makeBoxPair, messageBytes, rawOf, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { writeAll } from "../rootfs/opt/cain/link/auth";
import { revOf, SiteAnswers, SiteStore, Unread } from "../rootfs/opt/cain/link/site";
import { MIN, PR, rig, SHA1 } from "./link-rig";

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const nonce = () => randomBytes(16).toString("hex");
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const enospc = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

interface Dev { id: string; key: CryptoKey; b64: string; box: CryptoKeyPair; boxRaw: string }
async function device(): Promise<Dev> {
  const k = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]), raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const box = await makeBoxPair();
  return { id: await deviceIdOf(raw), key: k.privateKey, b64: toBase64(raw), box, boxRaw: await rawOf(box.publicKey) };
}

// `fails(n, file, what)`: whether the nth write, of that file, fails; `what` is what it would hold.
async function make() {
  const hold: { site: SiteAnswers } = { site: null as any };
  const r = rig({ extra: { siteEnroll: (id: string, yes: boolean) => hold.site.enrollAnswer(id, yes), siteSettled: (x: any) => hold.site.settled(x),
    talkSent: (n: any) => hold.site.captured(n), siteSaid: (id: string) => hold.site.saidOnSite(id), siteRetryMs: 1 } });
  const dir = mkdtempSync(join(tmpdir(), "cain-once-")), talkIn = join(dir, "site-talk", "in");
  made.push(dir);
  const store = new SiteStore(dir, () => {});
  const w = { entries: [] as any[], seq: 0, down: false };
  const h = { n: 0, fails: (_n: number, _file: string, _what?: any): boolean => false, logs: [] as string[], alarms: [] as string[],
    words: new Map<string, string[]>() };   // words: every end his site was ever told, by nonce
  const posts = () => (Object.values(r.posted) as any[]).filter((m) => String(m.content).startsWith("From your site"));
  const disk = (file: string, what: unknown, put: () => void) => {
    if (h.fails(h.n++, file, what)) throw enospc();
    put();
  };
  store.saveState = (s) => disk("state", s, () => writeFileSync(store.statePath, JSON.stringify(s)));
  store.saveDevices = (s) => disk("devices", s, () => writeFileSync(store.devicesPath, JSON.stringify(s)));
  store.saveSite = (s) => disk("site", s, () => {
    writeFileSync(store.sitePath, JSON.stringify(s));
    for (const a of s.answers) { const l = h.words.get(a.nonce) ?? []; if (!l.includes(a.state)) h.words.set(a.nonce, [...l, a.state]); }
  });
  store.talk.save = (s) => disk("talk", s, () => writeFileSync(store.talk.path, JSON.stringify(s)));
  const begin = () => (hold.site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e),
      siteWords: (id) => r.link.siteWords(id),
      siteTalk: (text, n) => r.link.siteTalk(text, n) },
    load: () => r.state(), store, now: () => r.t.now, log: (l) => { h.logs.push(l); }, talkIn,
    folder: (d) => { if (h.fails(h.n++, "drop")) throw enospc(); mkdirSync(d, { recursive: true }); },
    tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }),
    alarm: (c) => { h.alarms.push(c); }, clearAlarm: () => {}, relay: () => {},
    fetch: (async (url: any, init: any) => {
      const u = new URL(String(url));
      if (w.down) throw new Error("offline");
      if (u.pathname === "/answers") return Response.json(w.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), { headers: { "x-surface-reads": "3,4,5,6,7" } });
      const { through } = JSON.parse(init.body);
      w.entries = w.entries.filter((e) => e.seq > through);
      return Response.json({ ok: true });
    }) as any,
  }));
  begin();
  store.markLive(r.t.now); store.markTalkLive(r.t.now);
  await hold.site.talkRefresh();
  const inbox = store.site().talk!.inbox;
  const iso = (at: number) => new Date(at).toISOString();
  const t = {
    r, dir, store, w, h, posts, begin, get site() { return hold.site; },
    push: (body: unknown) => { w.seq = Math.max(w.seq + 1, r.t.now); w.entries.push({ seq: w.seq, received: iso(r.t.now), body }); return body as any; },
    pin: (d: Dev, over: Record<string, unknown> = {}) => writeFileSync(store.devicesPath, JSON.stringify([...store.devices(), { id: d.id, label: "Safari on iPhone",
      device_key: d.b64, passkey: { id: "cred", key: "spki" }, count: 0, added: r.t.now, last_used: r.t.now, ...over }])),
    ship: async () => ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message as string,
    ask: async () => ((await r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" })) as any).message as string,
    ans: (d: Dev, card: string, over: Partial<Answer> = {}) => ({ v: 1, purpose: "heycain-answer", card, rev: revOf(store.key()!, r.state().messages[card].digest), choice: 0, label: "Yes",
      at: iso(r.t.now), nonce: nonce(), device: d.id, ...over }) as Answer,
    plain: async (d: Dev, a: Answer) => ({ kind: "answer", answer: a, sig: await signWithDevice(d.key, bytesOf(a)) }),
    message: async (d: Dev, text: string, at = r.t.now) => {
      const m = await sealMessage(d.box, d.id, inbox, { about: null, text }, iso(at), nonce());
      return { kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) };
    },
    enroll: async (d: Dev) => {
      const e = { v: 1, purpose: "heycain-enroll", device_key: d.b64, passkey: { id: "Y3JlZA", key: "c3BraQ==", alg: -7 }, browser: "Safari", system: "iPhone", at: iso(r.t.now), nonce: nonce() } as Enroll;
      return { kind: "enroll", enroll: e, sig: await signWithDevice(d.key, bytesOf(e)) };
    },
    cards: () => r.calls.filter((c: any) => c.method === "POST" && String(c.body?.content).startsWith("Add Safari on iPhone")),
    word: (n: string) => store.site().answers.find((a) => a.nonce === n),
    // One poll, as the loop runs it (start).
    round: async (ms = 0) => { r.later(ms); await hold.site.tick().catch((e) => (hold.site as any).failed(String(e))); await hold.site.talkTick(); try { hold.site.refresh(); } catch { /* the next one writes it */ } },
  };
  return t;
}
type T = Awaited<ReturnType<typeof make>>;
// Each kind: what is sent, what he does between polls, and what must hold at the end.
// A restart right between an answer's press and the save of its end leaves it without a word, never with a wrong one: `cut`.
interface Kind { begin: (t: T) => Promise<{ each?: () => Promise<void>; holds: (cut?: boolean) => void }> }
const same = (t: T, n: string, card: string, cut?: boolean) => { if (!cut || t.h.words.has(n)) expect(one(t, n) === "applied").toBe(answered(t, card)); };
const one = (t: T, n: string) => { expect(t.h.words.get(n)?.length).toBe(1); return t.h.words.get(n)![0]; };
const answered = (t: T, card: string) => t.r.state().messages[card].outcome === "answered";
const KINDS: Record<string, Kind> = {
  "an answer": { begin: async (t) => {
    const d = await device(), card = await t.ask();
    t.pin(d);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    return { holds: (cut) => same(t, a.nonce, card, cut) };
  } },
  "two answers sent together": { begin: async (t) => {
    const d = await device(), cards = [await t.ask(), await t.ship()];
    t.pin(d);
    const answers = cards.map((c, i) => t.ans(d, c, i ? { label: "Ship" } : {})), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
    t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    return { holds: (cut) => answers.forEach((a, i) => same(t, a.nonce, cards[i], cut)) };
  } },
  "an answer from a device clock ahead": { begin: async (t) => {
    const d = await device(), card = await t.ask();
    t.pin(d);
    const a = t.ans(d, card, { at: new Date(t.r.t.now + 15 * MIN).toISOString() });
    t.push(await t.plain(d, a));
    return { holds: (cut) => same(t, a.nonce, card, cut) };
  } },
};
// The waits between polls while the disk is bad, and after it works again.
const SHORT = [0, 1000, 31_000], LONG = [0, 1000, 31_000, 6 * MIN, 6 * MIN, 20 * MIN, 20 * MIN, 20 * MIN], AFTER = [1000, 31_000, ...Array(4).fill(6 * MIN), 65 * MIN];
async function through(kind: Kind, fails: (n: number) => boolean, o: { waits?: number[]; restart?: boolean } = {}) {
  const t = await make();
  const k = await kind.begin(t);
  t.h.n = 0; t.h.fails = fails;
  for (const ms of o.waits ?? SHORT) { await t.round(ms); await k.each?.(); }
  t.h.fails = () => false;
  if (o.restart) t.begin();
  for (const ms of AFTER) { await t.round(ms); await k.each?.(); }
  return { t, k };
}
// The ship card's answer is refused, for it needs his passkey: one of the two goes in and one doesn't.
describe("each write failing in turn: one end each, his site and home agree, one card, nothing delivered after a refusal", () => {
  for (const [name, kind] of Object.entries(KINDS)) test(name, async () => {
    const clean = await through(kind, () => false);
    clean.k.holds();
    let wrote = 0;
    await through(kind, (n) => { wrote = n + 1; return false; });
    expect(wrote).toBeGreaterThan(1);
    const bad: string[] = [];
    for (let i = 0; i < wrote + 2; i++) for (const [how, fails, waits, restart] of [
      ["once", (n: number) => n === i, SHORT, false], ["once, with a restart after", (n: number) => n === i, [0], true], ["for a minute", (n: number) => n >= i, SHORT, false], ["for over an hour", (n: number) => n >= i, LONG, false]] as const) {
      const { t, k } = await through(kind, fails, { restart, waits: [...waits] });
      try {
        k.holds(restart);
        for (const [n, l] of t.h.words) if (l.length > 1) throw new Error(`${n} ended as ${l}`);
        expect([t.w.entries.length, t.store.state().stuck ?? {}]).toEqual([0, {}]);
      } catch (e) { bad.push(`write ${i} ${how}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 300)}`); }
    }
    expect(bad).toEqual([]);
  }, 300_000);
});

describe("what a failed write leaves", () => {
  // `fail` is asked at each write of `file`; the rest go well.
  const failing = (t: T, file: string, fail: () => boolean) => { t.h.fails = (_n, f) => f === file && fail(); };
  const refusedFirst = async (t: T) => { const d = await device(); t.pin(d); return t.push(await t.message(d, "Call the plumber.", t.r.t.now + 15 * MIN)); };

  test("a refusal whose save failed: once it is on his site it is final, though home's clock catches up", async () => {
    const t = await make(), m = await refusedFirst(t);
    let once = true;
    failing(t, "site", () => once && !(once = false));
    for (const ms of [0, 1000, 6 * MIN, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect([t.word(m.message.nonce), t.posts().length, t.w.entries.length]).toEqual([{ nonce: m.message.nonce, state: "refused", why: "Not applied" }, 0, 0] as any);
  });
  test("an hour behind a file that can't be read isn't an hour of failed writes", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d);
    const a = t.ans(d, card, { at: new Date(t.r.t.now + 65 * MIN).toISOString() }), real = (t.site as any).settle;
    let e: unknown = enospc();
    (t.site as any).settle = async () => { throw e; };
    t.push(await t.plain(d, a));
    await t.round();
    e = new Unread("site.json can't be read");
    await t.round(61 * MIN);
    e = enospc();
    await t.round(1000);
    expect(t.w.entries.length).toBe(1);
    (t.site as any).settle = real;
    await t.round(1000);
    expect([t.w.entries.length, t.word(a.nonce)?.state, answered(t, card)]).toEqual([0, "applied", true]);
  });
  for (const [what, set] of [
    ["files that can't be read at the start of a poll", (t, off) => { t.store.readable = off ? () => { throw new Unread("site.json can't be read"); } : SiteStore.prototype.readable; }],
    ["a queue that can't be fetched", (t, off) => { t.w.down = off; }],
  ] as [string, (t: T, off: boolean) => void][]) test(`an hour behind ${what} isn't an hour of failed writes either`, async () => {
    const t = await make(), d = await device(), card = await t.ask(), real = (t.site as any).settle;
    t.pin(d);
    const a = t.ans(d, card, { at: new Date(t.r.t.now + 65 * MIN).toISOString() });
    (t.site as any).settle = async () => { throw enospc(); };
    t.push(await t.plain(d, a));
    await t.round();
    set(t, true);
    await t.round(61 * MIN);
    set(t, false);
    await t.round(1000);
    expect(t.w.entries.length).toBe(1);
    (t.site as any).settle = real;
    await t.round(1000);
    expect([t.w.entries.length, t.word(a.nonce)?.state]).toEqual([0, "applied"]);
  });
  // Serious 2 of the second check.
  test("the specialist's word that comes while site-state.json can't be read is on his site once it reads, once", async () => {
    const t = await make(), read = t.store.state.bind(t.store), x = { nonce: nonce(), card: "1", label: "Yes", state: "applied" as const, why: null };
    t.store.state = () => { throw new Unread("site-state.json can't be read"); };
    await t.site.settled(x);
    await t.site.settled(x);
    await t.round();
    expect(t.word(x.nonce)).toBeUndefined();
    t.store.state = read;
    await t.round(1000);
    expect([t.store.site().answers.filter((a) => a.nonce === x.nonce), t.store.state().says?.length]).toEqual([[{ nonce: x.nonce, state: "applied", why: null }], 1]);
  });
  test("a word that says no, come twice while site-state.json can't be read: one quiet line under its card", async () => {
    const t = await make(), x = { nonce: nonce(), card: await t.ask(), label: "Yes", state: "refused" as const, why: "the calendar specialist said: no", open: true };
    t.store.state = () => { throw new Unread("site-state.json can't be read"); };
    await t.site.settled(x);
    await t.site.settled(x);
    expect((Object.values(t.r.posted) as any[]).filter((m) => String(m.content).includes("wasn't used")).length).toBe(1);
  });
  test("a disk that takes half of each write gets the rest after it, and one that takes nothing is an error", () => {
    let got = "";
    writeAll(1, "Caf\u00e9, half by half", (_fd, b) => { const n = Math.ceil(b.length / 2); got += Buffer.from(b.subarray(0, n)).toString("latin1"); return n; });
    expect(Buffer.from(got, "latin1").toString()).toBe("Caf\u00e9, half by half");
    expect(() => writeAll(1, "x", () => 0)).toThrow();
  });
  test("a word kept and then come again with it unread is said once", async () => {
    const t = await make(), read = t.store.state.bind(t.store), x = { nonce: nonce(), card: "1", label: "Yes", state: "applied" as const, why: null };
    failing(t, "site", () => true);
    await t.site.settled(x);
    t.store.state = () => { throw new Unread("site-state.json can't be read"); };
    await t.site.settled(x);
    t.store.state = read;
    t.h.fails = () => false;
    await t.round(1000);
    expect(t.store.site().answers.filter((a) => a.nonce === x.nonce).length).toBe(1);
  });
  test("an entry settled whose place in the queue can't be kept: the poll has failed, and after 10 minutes he hears", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d);
    const a = t.ans(d, card), save = t.store.saveState;
    t.push(await t.plain(d, a));
    t.store.saveState = (s) => { if (s.cursor > 0) throw enospc(); save(s); };
    for (const ms of [0, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect([t.site.health().ok, t.h.alarms, t.word(a.nonce)?.state]).toEqual([false, ["for 10 minutes now"], "applied"]);
    t.store.saveState = save;
    await t.round(1000);
    expect([t.site.health().ok, t.w.entries.length]).toEqual([true, 0]);
  });
});
