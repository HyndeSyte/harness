// What he sends from his site ends once, whatever write fails on the way (link/site.ts, "The one rule"). A loop fails each
// write of the link's files in turn, once or for a while, for every kind of entry, with the clock moving past every limit
// meanwhile; then the disk works again. An end is one of three: it went in, it did not, or it can't be told (UNSURE), which
// alone may be followed by one of the others. That it did not is said only where its press never began. A fake Worker queue, fake keys and the link rig; no real token or key is read.
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Answer, bytesOf, DEVICE_LAPSE_MS, deviceIdOf, type Enroll, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { boxBytes, makeBoxPair, messageBytes, rawOf, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { clearAlarm, NOTICE, raiseAlarm } from "../rootfs/opt/cain/capfiles";
import { appendSynced, writeAll } from "../rootfs/opt/cain/link/auth";
import { ENROLL_PREFIX, NOT_YET_TAP, sitePressed } from "../rootfs/opt/cain/link/core";
import { LOST_HELD, LOST_HIM, revOf, SITE_WHYS, SiteAnswers, SiteStore, TALK_TRIES_MAX, Unread, writeSecret } from "../rootfs/opt/cain/link/site";
import { DM, MIN, PR, rig, SHA1 } from "./link-rig";

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const RUNS = 192;
const nonce = () => randomBytes(16).toString("hex");
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); }, 120_000);
const UNSURE = "can't tell";
const enospc = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

interface Dev { id: string; key: CryptoKey; b64: string; box: CryptoKeyPair; boxRaw: string }
async function device(): Promise<Dev> {
  const k = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]), raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const box = await makeBoxPair();
  return { id: await deviceIdOf(raw), key: k.privateKey, b64: toBase64(raw), box, boxRaw: await rawOf(box.publicKey) };
}

// `fails(n, file, what)`: whether the nth write, of that file, fails; `what` is what it would hold.
async function make(press?: (b: any) => Promise<any>) {
  const hold: { site: SiteAnswers } = { site: null as any };
  // Home stopped: from there nothing of it is written, sent or said, the link's own file included, till the next start (begin).
  const gone = () => { if (h.cut !== null) throw new Error("home has stopped"); };
  const r = rig({ extra: { siteEnroll: (...a: [string, boolean, string | undefined, string]) => hold.site.enrollAnswer(...a), siteForget: (id: string) => hold.site.forgetAnswer(id), siteSettled: (x: any) => hold.site.settled(x),
    talkSent: (n: any) => hold.site.captured(n), siteSaid: (id: string) => hold.site.saidOnSite(id), siteRetryMs: 1, siteHoldMs: 1, ...(press ? { press } : {}) } });
  const dir = mkdtempSync(join(tmpdir(), "cain-once-")), talkIn = join(dir, "site-talk", "in");
  made.push(dir);
  const store = new SiteStore(dir, () => {});
  const w = { entries: [] as any[], seq: 0, down: false, noAck: false };
  // `stop`: the write home stops right after, `before`: or right before; `strong`: his answers carry his passkey; `cut`: all there was then, outside home and on its disk (all).
  const h = { n: 0, stop: -1, before: -1, strong: false, cut: null as string | null, fails: (_n: number, _file: string, _what?: any): boolean => false, logs: [] as string[], alarms: [] as string[], kinds: [] as string[], over: [] as string[], up: new Set<string>(), lost: false,
    say: null as null | { alarm: (c: string, kind: string) => void; clear: (kind: string) => void },
    done: [] as string[],                   // the files written
    words: new Map<string, string[]>() };   // words: every end his site was ever told, by nonce
  // The copies his DM has of what he sent.
  const posts = () => (Object.values(r.posted) as any[]).filter((m) => String(m.content).startsWith("From your site"));
  const all = () => JSON.stringify([readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, readFileSync(join(f.parentPath, f.name), "base64")]),
    r.state(), r.posted, w.entries, h.alarms, h.over]);
  const disk = (file: string, what: unknown, put: () => void) => {
    gone();
    const n = h.n++;
    const bad = h.fails(n, file, what);
    if (n === h.before) { h.cut = all(); gone(); }
    if (bad) throw enospc();
    put();
    h.done.push(file);
    if (n === h.stop) { h.cut = all(); gone(); }
  };
  r.spy.onCall = () => { if (h.cut !== null) r.calls.pop(); gone(); };   // what it would ask then never leaves
  // The link's own record, as it stands when it is read: a save that throws leaves what was there.
  const keep = (r.link as any).d.save;
  (r.link as any).d.save = (s: any) => disk("link", s, () => keep(s));
  const queue = (r.link as any).d.relay;             // Cain's queue
  (r.link as any).d.relay = (x: string) => disk("cain", x, () => queue(x));
  store.saveState = (s) => disk("state", s, () => writeFileSync(store.statePath, JSON.stringify(s)));
  store.saveDevices = (s) => disk("devices", s, () => writeFileSync(store.devicesPath, JSON.stringify(s)));
  store.saveSite = (s) => disk("site", s, () => {
    writeFileSync(store.sitePath, JSON.stringify(s));
    for (const a of s.answers) {
      const l = h.words.get(a.nonce) ?? [], word = a.why?.startsWith("Home can't tell") ? UNSURE : a.state;
      if (!l.includes(word)) h.words.set(a.nonce, [...l, word]);
    }
  });
  store.talk.save = (s) => disk("talk", s, () => writeFileSync(store.talk.path, JSON.stringify(s)));
  const begin = () => { if (h.cut !== null) expect(all()).toBe(h.cut); h.cut = null; h.stop = h.before = -1; return start(); };
  const start = () => {
    const site: any = hold.site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e),
      siteSent: (...a) => r.link.siteSent(...a), siteWords: (id) => r.link.siteWords(id),
      // Slow: it is given up on here, and gets there in a while (r.release).
      siteTalk: (text, n) => { const p = r.link.siteTalk(text, n); if (!r.gate.posts) return p; p.catch(() => {}); return Promise.reject(new Error("The operation timed out.")); } },
    load: () => r.state(), lost: () => h.lost, store, now: () => r.t.now, log: (l) => { h.logs.push(l); }, talkIn,
    folder: (d) => disk("drop", null, () => mkdirSync(d, { recursive: true })),
    tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }),
    alarm: (c, kind) => { gone(); h.alarms.push(c); h.kinds.push(kind ?? "site-answers"); h.up.add(kind ?? "site-answers"); h.say?.alarm(c, kind ?? "site-answers"); }, clearAlarm: (kind) => { gone(); h.over.push(kind ?? "site-answers"); h.up.delete(kind ?? "site-answers"); h.say?.clear(kind ?? "site-answers"); }, relay: () => {},
    fetch: (async (url: any, init: any) => {
      const u = new URL(String(url));
      gone();
      if (w.down) throw new Error("offline");
      if (u.pathname === "/answers") return Response.json(w.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), { headers: { "x-surface-reads": "3,4,5,6,7" } });
      if (w.noAck) throw new Error("offline");
      const { through } = JSON.parse(init.body);
      w.entries = w.entries.filter((e) => e.seq > through);
      return Response.json({ ok: true });
    }) as any,
    });
    const one = site.one.bind(site);
    site.one = (a: Answer, strong: boolean, ...rest: unknown[]) => one(a, strong || h.strong, ...rest);
    return hold.site;
  };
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
    calendar: async (text = "Move the dentist to 3 PM?") => r.link.show(await r.link.addCard({ text, kind: "card", ordinary: ["k:c:a1", "k:c:d1"],
      rows: [{ type: 1, components: [{ type: 2, style: 3, label: "Yes", custom_id: "k:c:a1" }, { type: 2, style: 4, label: "Decline", custom_id: "k:c:d1" }] }] }), { item: "none" }),
    ans: (d: Dev, card: string, over: Partial<Answer> = {}) => ({ v: 1, purpose: "heycain-answer", card, rev: revOf(store.key()!, r.state().messages[card].digest), choice: 0, label: "Yes",
      at: iso(r.t.now), nonce: nonce(), device: d.id, ...over }) as Answer,
    plain: async (d: Dev, a: Answer) => ({ kind: "answer", answer: a, sig: await signWithDevice(d.key, bytesOf(a)) }),
    message: async (d: Dev, text: string, at = r.t.now) => {
      const m = await sealMessage(d.box, d.id, inbox, { about: null, text }, iso(at), nonce());
      return { kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) };
    },
    boxNote: async (d: Dev) => { const b = { v: 1, purpose: "heycain-box", device: d.id, key: d.boxRaw, at: iso(r.t.now), nonce: nonce() } as any; return { kind: "box", box: b, sig: await signWithDevice(d.key, boxBytes(b)) }; },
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
// What Cain has of his answers on the link's own cards, and of a device he added, is what the record and the list have: each
// once, and any more of it says that it may be a repeat.
const hears = async (t: T, lost = false) => {
  for (let i = 0; i < 2; i++) await t.r.link.sweep();
  const has = (what: string, those: string[], is: boolean) => {
    if (is ? !those.length || those.slice(1).some((x) => !x.startsWith("(This may be a repeat.) ")) : those.length) throw new Error(`${what}: ${is ? "so" : "not so"}, and Cain has ${JSON.stringify(those).slice(0, 200)}`);
  };
  for (const [id, m] of Object.entries(t.r.state().messages) as any[]) if (m.kind === "ask" || m.kind === "ship")
    has("answered", t.r.relayed.filter((x: string) => x.includes(id) && /Dane (answered|tapped) "/.test(x)), m.outcome === "answered");
  const cards = Object.values(t.r.state().messages).filter((m: any) => m.enroll);
  if (cards.length && !lost) has("added", t.r.relayed.filter((x: string) => x.includes("Dane added")), cards.some((m: any) => m.label === "Add it") && t.store.devices().length > 0);
};
// What he does with the set-up's card, once it is up. Only ever once.
const tapOn = (t: T, id: string, which: 0 | 1) => t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), t.r.ids(id)[which]).catch((e: any) => { if (t.h.cut === null && e.code !== "ENOSPC") throw e; });   // main.ts logs it
const tapOnce = (t: T, which: 0 | 1) => { let done = false; return async () => {
  const id = t.r.state() && Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll && !m.outcome)?.[0];
  if (done || !id) return;
  done = true;
  await tapOn(t, id, which);
}; };

// Each kind: what is sent, what he does between polls, and what must hold at the end.
interface Kind { press?: () => (b: any) => Promise<any>; begin: (t: T) => Promise<{ each?: () => Promise<void>; holds: (lost?: boolean, hurt?: boolean) => void }> }
const agree = (t: T, n: string, went: boolean) => { const w = one(t, n); if (w !== UNSURE) expect(w === "applied").toBe(went); };
const same = (t: T, n: string, card: string) => agree(t, n, answered(t, card));
const one = (t: T, n: string) => { const l = t.h.words.get(n) ?? []; expect(l.filter((w, i) => i || w !== UNSURE || l.length === 1).length).toBe(1); return l.at(-1)!; };
// The calendar App, which keeps what it did; `later`: its first reply doesn't come, and its note tells at the next poll.
const calendar = (later: boolean, yes = true): Kind => {
  let did: any[] = [];
  return { press: () => { did = []; return async (b) => { did.push(b); if (later) throw new Error("timed out"); return { status: 200, body: { status: "ok", press: yes ? "ok" : "stale" } }; }; },
    begin: async (t) => {
      const d = await device(), card = await t.calendar(), his = did;
      t.pin(d);
      const a = t.ans(d, card);
      t.push(await t.plain(d, a));
      let told = !later;
      return { each: async () => { if (!told && his.length) { told = true; await t.r.link.followup(`site:${his[0].id}`, "", yes ? "ok" : "stale").catch(() => { told = false; }); } },
        holds: () => { expect(his.length <= 1).toBe(true); agree(t, a.nonce, yes && his.length === 1); } };
    } };
};
const answered = (t: T, card: string) => t.r.state().messages[card].outcome === "answered";
const KINDS: Record<string, Kind> = {
  "an answer": { begin: async (t) => {
    const d = await device(), card = await t.ask();
    t.pin(d);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    return { holds: () => same(t, a.nonce, card) };
  } },
  "two answers sent together": { begin: async (t) => {
    const d = await device(), cards = [await t.ask(), await t.ship()];
    t.pin(d);
    const answers = cards.map((c, i) => t.ans(d, c, i ? { label: "Ship" } : {})), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
    t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    // One that hadn't gone in when the list of devices was lost has no line: the alarm says it for all of them.
    return { holds: (lost) => answers.forEach((a, i) => { if (lost && !t.h.words.has(a.nonce)) expect([answered(t, cards[i]), t.h.kinds]).toEqual([false, ["site-devices"]]); else same(t, a.nonce, cards[i]); }) };
  } },
  "an answer from a device clock ahead": { begin: async (t) => {
    const d = await device(), card = await t.ask();
    t.pin(d);
    const a = t.ans(d, card, { at: new Date(t.r.t.now + 15 * MIN).toISOString() });
    t.push(await t.plain(d, a));
    return { holds: () => same(t, a.nonce, card) };
  } },
  "a calendar card's answer": calendar(false),
  "a calendar card's answer, not taken": calendar(false, false),
  "a calendar card's answer whose word comes later": calendar(true),
  "a message": { begin: async (t) => {
    const d = await device();
    t.pin(d);
    const m = t.push(await t.message(d, "Call the plumber."));
    return { holds: () => {
      const said = t.h.words.get(m.message.nonce) ?? [], kept = t.store.talk.read().entries.filter((e) => e.nonce === m.message.nonce).length;
      const drops = existsSync(join(t.dir, "site-talk", "in")) ? readdirSync(join(t.dir, "site-talk", "in")).length : 0;
      if (said[0] === UNSURE) expect([said.length, t.posts().length]).toEqual([1, 1]);
      else expect([said.length, t.posts().length, kept, drops]).toEqual(said.length ? [1, 0, 0, 0] : [0, 1, 1, 1]);
    } };
  } },
  "a message from a device clock ahead": { begin: async (t) => {
    const d = await device();
    t.pin(d);
    const m = t.push(await t.message(d, "Call the plumber.", t.r.t.now + 15 * MIN));
    return { holds: () => expect([(t.h.words.get(m.message.nonce) ?? []).filter((w) => w !== UNSURE).length, t.posts().length].sort()).toEqual([0, 1]) };
  } },
  "a message that won't open": { begin: async (t) => {
    const d = await device();
    t.pin(d);
    const b = await t.message(d, "Lost.");
    b.message.ct = toBase64(randomBytes(64));
    b.sig = await signWithDevice(d.key, messageBytes(b.message));
    t.push(b);
    return { holds: () => expect([one(t, b.message.nonce) !== "applied", t.posts().length]).toEqual([true, 0]) };
  } },
  "a box note": { begin: async (t) => {
    const d = await device();
    t.pin(d);
    t.push(await t.boxNote(d));
    // Past 10 minutes it is refused like any entry, and says so in the log alone; his site sends its key with each message too.
    return { holds: () => expect(t.store.devices()[0].box === d.boxRaw || t.h.logs.some((l) => l.includes("a box note was expired"))).toBe(true) };
  } },
  "an answer and a message from a lapsed device": { begin: async (t) => {
    const d = await device(), e = await device(), card = await t.ask(), over = { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1000 };
    t.pin(d, over); t.pin(e, over);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    const m = t.push(await t.message(e, "Old."));
    return { holds: () => expect([one(t, a.nonce), answered(t, card), one(t, m.message.nonce), t.posts().length, t.store.site().devices]).toEqual(["expired", false, "expired", 0, []]) };
  } },
};
// The list of his devices was lost and one is added again; the others, not added yet, send on.
KINDS["two answers and a message from devices of a lost list"] = { begin: async (t) => {
  const d = await device(), x = await device(), cards = [await t.ask(), await t.ship()];
  writeFileSync(`${t.store.devicesPath}.bad`, "{cut");
  t.pin(await device());
  const answers = cards.map((c) => t.ans(d, c)), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
  t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
  const m = t.push(await t.message(x, "Hello.")), seqs = t.w.entries.map((e) => e.seq), early: string[] = [], save = t.store.saveState;
  t.store.saveState = (s) => {
    save(s);
    if (s.cursor >= seqs[0] && !(t.h.kinds.includes("site-devices") && s.warned?.["site-devices"])) early.push(`let go at ${s.cursor}, and he wasn't warned`);
  };
  return { holds: (_lost, hurt) => {
    // Damaged after they had left the queue, the place in it is lost too, and nothing of them comes again.
    expect([early, hurt && t.store.state().cursor === 0 ? seqs[1] : t.store.state().cursor, [...answers, m.message].map((a) => t.h.words.get(a.nonce)), t.posts().length, cards.map((c) => answered(t, c))])
      .toEqual([[], seqs[1], [undefined, undefined, undefined], 0, [false, false]]);
    // It stands, whatever was cleared before it went up, and its day runs from the last of them.
    // Where that note of it was damaged too, the wider warning stands in its place: look in Discord, and send again what's missing.
    if (hurt && t.h.up.has("site-kept")) return;
    expect([t.h.up.has("site-devices"), t.store.state().warned?.["site-devices"]! >= t.r.t.now - AFTER.concat(LONG).reduce((a, b) => a + b)]).toEqual([true, true]);
  } };
} };
for (const [how, which] of [["added", 0], ["answered No", 1], ["never answered", null]] as const) KINDS[`a set-up ${how}`] = { begin: async (t) => {
  const d = await device(), e = t.push(await t.enroll(d));
  return { each: which === null ? undefined : tapOnce(t, which), holds: (lost, hurt) => {
    // Its word was lost with the file before it was said: nothing is said then, and the alarm tells him to look.
    const none = hurt && !t.h.words.has(e.enroll.nonce) && t.h.kinds.includes("site-kept");
    const word = none ? "" : one(t, e.enroll.nonce), on = t.store.devices().some((x) => x.id === d.id), lines = Object.values(t.r.state().messages).filter((m: any) => m.enroll).length;
    // One that was added and whose list was lost after: either word is true, and the alarm says to add it again.
    expect([t.cards().length <= 1, lines <= 1, lost || none ? on : word === "applied", t.store.state().enroll, t.store.site().pending, t.store.site().devices.length]).toEqual([true, true, on, undefined, null, (on ? 1 : 0) + (lost ? 1 : 0)]);
  } };
} };

// The waits between polls while the disk is bad, and after it works again.
const SHORT = [0, 1000, 31_000], LONG = [0, 1000, 31_000, 6 * MIN, 6 * MIN, 20 * MIN, 20 * MIN, 20 * MIN], AFTER = [1000, 31_000, ...Array(4).fill(6 * MIN), 65 * MIN];
async function through(kind: Kind, fails: (n: number, file: string) => boolean, o: { waits?: number[]; restart?: boolean; stop?: number; hurt?: number } = {}) {
  const t = await make(kind.press?.()), k = await kind.begin(t), waits = [...(o.waits ?? SHORT)];
  t.h.n = 0; t.h.fails = fails; t.h.stop = o.stop ?? -1;
  // The run ends at the write it stops after, wherever that is, and the next start goes on from just what there was then.
  if (o.stop !== undefined) waits.push(...AFTER);
  for (const ms of waits) { await t.round(ms); if (t.h.cut === null) await k.each?.(); if (t.h.cut !== null) break; }
  if (o.stop !== undefined && t.h.cut === null) throw new Error("it never came to that write");
  t.h.fails = () => false;
  if (o.restart) t.begin();
  // `hurt`: home's list of what was on its way is damaged by then, and it is this long before it looks again.
  if (o.hurt !== undefined) { writeFileSync(t.store.statePath, "{cut"); await t.round(o.hurt); await k.each?.(); }
  for (const ms of AFTER) { await t.round(ms); await k.each?.(); }
  return { t, k };
}
// The ship card's answer is refused, for it needs his passkey: one of the two goes in and one doesn't.
describe("each write failing in turn: one end each, his site and home agree, one card, nothing delivered after a refusal", () => {
  for (const [name, kind] of Object.entries(KINDS)) test(name, async () => {
    const clean = await through(kind, () => false);
    clean.k.holds();
    expect([...clean.t.h.words.values()].flat()).not.toContain(UNSURE);
    let wrote = 0;
    await through(kind, (n) => { wrote = n + 1; return false; });
    expect(wrote).toBeGreaterThan(1);
    const bad: string[] = [];
    for (let i = 0; i < wrote; i++) for (const [how, fails, waits, restart, stop, hurt] of [
      ["kept, and the app stopped right after it", () => false, SHORT, true, i],
      ["the same, and site-state.json damaged", () => false, SHORT, true, i, 1000], ["the same, looked at again after 11 minutes", () => false, SHORT, true, i, 11 * MIN],
      ["once", (n: number) => n === i, SHORT, false, undefined], ["once, with a restart after", (n: number) => n === i, [0], true, undefined], ["for a minute", (n: number) => n >= i, SHORT, false, undefined], ["for over an hour", (n: number) => n >= i, LONG, false, undefined]] as [string, (n: number) => boolean, number[], boolean, number?, number?][]) {
      try {
        const { t, k } = await through(kind, fails, { restart, waits: [...waits], stop, hurt });
        k.holds(false, hurt !== undefined);
        for (const [n, l] of t.h.words) if (l.length > 1 && (l.length > 2 || l[0] !== UNSURE)) throw new Error(`${n} ended as ${l}`);
        await hears(t);
        expect([t.w.entries.length, t.store.state().stuck ?? {}]).toEqual([0, {}]);
      } catch (e) { bad.push(`write ${i} ${how}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 300)}`); }
    }
    expect(bad).toEqual([]);
  }, 300_000);
});

// Every kind of card he can answer on his site, and every way a Ship of his can end. `arm` is what goes wrong meanwhile, over
// once home starts again or its first poll is done; `app` is what a specialist's App says of each press, or that it says it later.
interface Walk { card: "ask" | "ship" | "calendar"; label?: string; arm?: (t: T) => void; app?: "ok" | "stale" | "later ok" | "later stale" | "never" }
// He taps Stop just as Discord has answered this to home, once.
const stopAt = (is: (method: string, path: string) => boolean) => (t: T) => {
  let done = false;
  t.r.spy.onAnswer = async (method: string, path: string) => {
    if (done || !is(method, path)) return;
    done = true;
    Object.assign(t.r.stop, { stopped: true, at: t.r.t.now + 1 });
    void (t.r.link as any).cancelLandings().catch(() => {});   // its own edit of the card waits for this one
    await Bun.sleep(1);
  };
};
const WALK: Record<string, Walk> = {
  "a question, Yes": { card: "ask" }, "a question, Not now": { card: "ask", label: "Not now" },
  "a Ship": { card: "ship", label: "Ship" }, "a Ship card, Not now": { card: "ship", label: "Not now" },
  "a Ship whose card can't be edited": { card: "ship", label: "Ship", arm: (t) => t.r.failing.add("PATCH") },
  "a Ship whose line doesn't go": { card: "ship", label: "Ship", arm: (t) => t.r.failing.add("POST /channels") },
  "a Ship whose line doesn't go, nor the card back": { card: "ship", label: "Ship", arm: (t) => { t.r.failing.add("POST /channels"); t.r.spy.onAnswer = (m: string) => { if (m === "PATCH") t.r.failing.add("PATCH"); }; } },
  "a Ship, and Stop while its card is edited": { card: "ship", label: "Ship", arm: stopAt((m) => m === "PATCH") },
  "a Ship, and Stop while his line goes": { card: "ship", label: "Ship", arm: stopAt((m, p) => m === "POST" && p.startsWith("/channels")) },
  "a Ship that main won't take": { card: "ship", label: "Ship", arm: (t) => { t.r.github.answers.push({ ok: false, why: "a check is red", again: false }); } },
  "a specialist's card, taken": { card: "calendar", app: "ok" }, "a specialist's card, not taken": { card: "calendar", app: "stale" },
  "a specialist's card, taken, said later": { card: "calendar", app: "later ok" }, "a specialist's card, not taken, said later": { card: "calendar", app: "later stale" },
  "a specialist's card, never said": { card: "calendar", app: "never" },
};
// `at`: the save it stops at, right before it, right after it, or after it with home's list of what is on its way damaged.
async function walked(k: Walk, at = -1, how: "before" | "after" | "damaged" = "after") {
  const did: any[] = [], t = await make(async (b) => { did.push(b); if (!["ok", "stale"].includes(k.app!)) throw new Error("timed out"); return { status: 200, body: { status: "ok", press: k.app } }; });
  const d = await device(), card = await t[k.card](), choice = k.label === "Not now" ? 1 : 0, a = t.ans(d, card, { choice, label: k.label ?? "Yes" });
  t.h.strong = true; t.pin(d);
  t.push(await t.plain(d, a));
  k.arm?.(t);
  const round = async (ms: number) => { await t.round(ms); await t.r.link.whenLanded(); if (t.h.cut === null) await t.r.link.sweep().catch(() => {}); await t.r.link.whenLanded(); };
  t.h.n = 0; t.h[how === "before" ? "before" : "stop"] = at;
  for (const ms of [0, 1000]) if (t.h.cut === null) await round(ms);
  const saves = t.h.n;
  if (at >= 0 && t.h.cut === null) throw new Error("it never came to that save");
  t.r.failing.clear(); t.r.spy.onAnswer = null;
  if (t.h.cut !== null) t.begin();
  if (how === "damaged") writeFileSync(t.store.statePath, "{cut");
  for (const ms of [1000, 1000]) await round(ms);
  if (k.app?.startsWith("later") && did.length) await t.r.link.followup(`site:${did[0].id}`, "", k.app.slice(6) as any);
  for (const ms of [31_000, 6 * MIN, 65 * MIN]) await round(ms);
  return { t, did, saves, card, n: a.nonce };
}
// What happened, and with it what he reads on his site and in Discord, and what Cain was told. A Ship of his went in once he
// was told of it in Discord, whatever came of it then; the card and Cain have that.
const agreed = ({ t, did, card, n }: Awaited<ReturnType<typeof walked>>, k: Walk, hurt: boolean) => {
  const m = t.r.state().messages[card] as any, words = t.h.words.get(n) ?? [], word = words.at(-1), why = t.word(n)?.why, main = t.r.github.main.includes(SHA1);
  const shown = String(t.r.msg(card).content).split("\n").pop()!, open = t.r.ids(card).length > 0, cain = t.r.relayed.filter((x: string) => x.includes(card) && /from his site/.test(x));
  const went = k.card === "calendar" ? did.length > 0 && !k.app!.endsWith("stale") : k.label === "Ship" ? t.r.github.landings.length > 0 : m.outcome === "answered";
  // With its list damaged home may not know that there was one: then he is told to look.
  if (!words.length && hurt && t.h.kinds.includes("site-kept")) return;
  // A specialist's card that was pressed, without its App's word in the record: only the App knows.
  const unsure = k.card === "calendar" ? sitePressed(t.r.state()).some((p) => !p.said) : hurt && word === UNSURE;
  expect([words.filter((w) => w !== UNSURE).length, word, did.length <= 1]).toEqual([unsure ? 0 : 1, unsure ? UNSURE : went ? "applied" : "refused", true]);
  if (k.app === undefined) expect(words).not.toContain(hurt ? "" : UNSURE);
  if (k.card === "calendar") return;
  const not = m.outcome === "answered" && k.label === "Ship" && !main;
  expect([shown, open, cain.map((x: string, i: number) => (main ? x.includes("The link landed it") : not ? x.includes("The link didn't land it") : !x.includes("land")) && (!i || x.startsWith("(This may be a repeat.) ")))]).toEqual(
    m.outcome !== "answered" ? [expect.not.stringMatching(/^(Answered|Shipp|Not shipped|You )/), true, []]
      : [expect.stringMatching(main ? /^Shipped/ : not ? /^(Not shipped|You tapped Ship, but Stop came before it landed)/ : new RegExp(`^(Answered on your site|You answered): ${k.label ?? "Yes"}$`)), false, cain.length === 2 ? [true, true] : [true]]);
  if (word === "refused" && not) expect([why, shown]).toEqual([SITE_WHYS.no, expect.stringContaining(m.sitePress.said.why === "his Stop came first" ? "Stop came before" : m.sitePress.said.why)]);
};
describe("a stop before or after every save between his press and its last word, then the sweep: what happened, his site, the card and Cain agree", () => {
  for (const [name, k] of Object.entries(WALK)) test(name, async () => {
    const clean = await walked(k), bad: string[] = [];
    agreed(clean, k, false);
    expect(clean.saves).toBeGreaterThan(5);
    for (let i = 0; i < clean.saves; i++) for (const how of ["before", "after", "damaged"] as const) {
      try { const r = await walked(k, i, how); agreed(r, k, how === "damaged"); expect([r.t.w.entries.length, sitePressed(r.t.r.state()).filter((p) => !p.said && k.card !== "calendar").length]).toEqual([0, 0]); }
      catch (e) { bad.push(`${how} save ${i}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 400)}`); }
    }
    expect(bad).toEqual([]);
  }, 120_000);
});

describe("a press that has no word on his site yet", () => {
  // One question answered, its word not on his site's list any more; `state` is what home's own file then holds.
  const unsaid = async (state: (s: any, n: string) => unknown, others = 0, after = false) => {
    const t = await make(), d = await device(), card = await t.ask(), a = t.ans(d, card);
    t.pin(d); t.push(await t.plain(d, a));
    await t.round();
    expect(t.h.words.get(a.nonce)).toEqual(["applied"]);
    t.h.words.clear();
    const st = t.store.state() as any, list = Array.from({ length: others }, (_, i) => ({ nonce: nonce(), state: "applied", why: null, i }));
    delete st.says;                                                  // it was on the list, so nothing of it is kept
    for (const x of list) st.nonces[x.nonce] = t.r.t.now + (after ? -1000 : 1000) * (x.i + 1);
    t.store.saveSite({ ...t.store.site(), answers: list.map(({ i, ...x }) => x).sort((x, y) => st.nonces[y.nonce] - st.nonces[x.nonce]) as any });
    t.h.words.clear();
    writeFileSync(t.store.statePath, JSON.stringify(state(st, a.nonce)));
    t.begin();
    for (const ms of [1000, 1000, 3 * MIN]) await t.round(ms);
    return { words: t.h.words.get(a.nonce), warned: t.h.kinds.includes("site-kept"), t };
  };
  test("its nonce is spent, and home's list of what is on its way is missing, empty or not one: its word goes up, and a list that isn't one is warned of", async () => {
    for (const [what, state, warned] of [["missing", ({ pressing, ...s }: any) => s, false], ["empty", (s: any) => ({ ...s, pressing: {} }), false], ["null", (s: any) => ({ ...s, pressing: null }), true],
      ["a list", (s: any) => ({ ...s, pressing: [] }), true], ["a word", (s: any) => ({ ...s, pressing: "x" }), true], ["of words", (s: any, n: string) => ({ ...s, pressing: { [n]: "x" } }), true],
      ["of nothing", (s: any, n: string) => ({ ...s, pressing: { [n]: null } }), true]] as [string, (s: any, n: string) => unknown, boolean][]) {
      const r = await unsaid(state);
      expect([what, r.words, r.warned]).toEqual([what, ["applied"], warned]);
    }
  });
  test("one that left his site's list as the oldest of it isn't said again; one pressed after the oldest there is", async () => {
    expect((await unsaid((s) => s, 50)).words).toBeUndefined();
    expect((await unsaid((s) => s, 50, true)).words).toEqual(["applied"]);
    expect((await unsaid((s) => s, 49)).words).toEqual(["applied"]);
  });
  test("it went in, home stopped, and then the list of his devices was lost: the word is how it went, and the other answer sent with it, never pressed, ends apart", async () => {
    for (const forgot of [false, true]) {
      const t = await make(), d = await device(), cards = [await t.ask(), await t.ship()], answers = cards.map((c) => t.ans(d, c)), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
      t.pin(d); t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
      t.h.fails = (i, file, what) => { if (file === "link" && what.messages[cards[0]].outcome) t.h.stop = i; return false; };
      await t.round();
      expect([answered(t, cards[0]), t.h.cut !== null]).toEqual([true, true]);
      t.h.fails = () => false; t.begin();
      if (forgot) { const s = t.store.state(); delete s.pressing; writeFileSync(t.store.statePath, JSON.stringify(s)); }
      t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1000 }); writeFileSync(t.store.devicesPath, JSON.stringify(t.store.devices().slice(-1)));
      for (const ms of [1000, 1000, 3 * MIN]) await t.round(ms);
      expect([answers.map((a) => t.h.words.get(a.nonce)), cards.map((c) => answered(t, c)), t.store.state().pressing ?? {}, t.w.entries.length]).toEqual([[["applied"], ["expired"]], [true, false], {}, 0]);
    }
  });
  test("home stopped just before it: it did not go in; where the record of presses was lost meanwhile, or may be, that can't be told", async () => {
    for (const lost of [false, true]) {
      const t = await make(), d = await device(), card = await t.ask(), a = t.ans(d, card);
      t.pin(d); t.push(await t.plain(d, a));
      t.h.fails = (i, file, what) => { if (file === "link" && what.messages[card].outcome) t.h.before = i; return false; };
      await t.round();
      t.h.fails = () => false; t.h.lost = lost; t.begin();
      expect([sitePressed(t.r.state()), Object.keys(t.store.state().pressing ?? {})]).toEqual([[], [a.nonce]]);
      for (const ms of [1000, 3 * MIN]) await t.round(ms);
      expect([t.h.words.get(a.nonce), t.word(a.nonce)?.why]).toEqual(lost ? [[UNSURE], SITE_WHYS.unsure] : [["refused"], SITE_WHYS.no]);
    }
  });
});

// Whether it has begun to take effect: the link marked the card, Discord took the message, or the device is in the list.
const begun = (t: T) => t.posts().length > 0 || t.h.done.includes(Object.values(t.r.state().messages).some((m: any) => m.enroll) ? "devices" : "link");
describe("it began, and then something else goes wrong", () => {
  for (const [name, kind] of Object.entries(KINDS)) test(name, async () => {
    const bad: string[] = [];
    for (const [how, files, lost, restart, waits] of [
      ["every later save fails", null, false, false, SHORT], ["every later save fails for over an hour", null, false, false, LONG], ["every later save fails, then a stop", null, false, true, [0]],
      ["the list of devices is damaged before the retry", ["talk", "drop", "site", "devices"], true, false, [0]], ["the same, with a stop", ["talk", "drop", "site", "devices"], true, true, [0]],
      ["every later save fails and the list is damaged", null, true, false, [0]], ["the same, and a stop", null, true, true, [0]]] as [string, string[] | null, boolean, boolean, number[]][]) {
      const t = await make(kind.press?.()), k = await kind.begin(t), other = await device();
      t.h.done = [];
      t.h.fails = (_n, file) => begun(t) && (!files || files.includes(file));
      for (const ms of waits) { await t.round(ms); await k.each?.(); }
      t.h.fails = () => false;
      if (lost) { writeFileSync(t.store.devicesPath, "{cut"); t.store.devices(); t.pin(other); }
      if (restart) t.begin();
      for (const ms of AFTER) { await t.round(ms); await k.each?.(); }
      try {
        // One whose device is gone before it began only has to leave the queue.
        if (!lost || begun(t) && t.h.done.length) k.holds(lost);
        for (const [n, l] of t.h.words) if (l.length > 1 && (l.length > 2 || l[0] !== UNSURE)) throw new Error(`${n} ended as ${l}`);
        await hears(t, lost);
        expect([t.w.entries.length, t.store.state().stuck ?? {}]).toEqual([0, {}]);
      } catch (e) { bad.push(`${how}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 300)}`); }
    }
    expect(bad).toEqual([]);
  }, 120_000);
});

// A made-up run each time, from its number alone: one to three messages, some with the same words; each post is taken, taken
// with its reply lost, slow, or refused; his DM can't be read for a while; the app stops at a write, each in turn, or at
// any poll; the clock jumps past what Discord remembers; the device may be removed. Then all works again.
const WORDS = ["Call the plumber.", "Call the plumber.", "And the roofer?"];
async function walk(run: number, d: Dev) {
  let x = run + 1;
  const pick = <V>(...of: V[]): V => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return of[(x >>> 16) % of.length]; };
  const t = await make(), sent: { n: string; text: string; why?: string | null }[] = [], path = `/channels/${DM}/messages`;
  t.pin(d);
  let post = "ok", unread = false, removed = false;
  t.r.spy.onCall = (method, p) => {
    if (method === "GET" && p.startsWith(`${path}?`) && unread) throw new Error("discord 500: unavailable");
    if (method !== "POST" || p !== path) return;
    if (post === "no") throw new Error("discord 403: Missing Access");
    if (post === "down") throw new Error("discord 500: unavailable");
    if (post === "lost") t.r.lose.posts = 1;
  };
  const look = () => {
    for (const m of sent) {
      const w = t.word(m.n);
      if (w && m.why === undefined) m.why = w.why;
      if (w && (w.state === "applied" || w.why !== m.why)) throw new Error(`told "${w.why}" after "${m.why}"`);
    }
    for (const text of new Set(WORDS)) {
      const own = sent.filter((m) => m.text === text), there = t.posts().filter((p) => p.content === `From your site: ${text}`).length;
      const not = own.filter((m) => m.why !== undefined).length;
      if (there + not > own.length) throw new Error(`${there} in his DM and ${not} told not, of ${own.length}`);
    }
    for (const e of t.store.talk.read().entries) if (!t.r.posted[e.id] || sent.find((m) => m.n === e.nonce)!.why !== undefined) throw new Error("it went, and it didn't");
  };
  const round = async (ms: number) => {
    await t.round(ms);
    if (t.r.gate.posts) { t.r.later(5000); t.r.release(); await Bun.sleep(0); }
    look();
  };
  const stop = run % 16, count = 1 + run % 3, hard = run % 4 === 3, bad = hard ? 11 : pick(3, 6), blank = pick(true, false);   // hard: it never gets better for hours
  t.h.n = 0;
  for (let i = 0; i < bad; i++) {
    t.r.later(hard ? 20 * MIN : pick(0, 1000, 31_000, 31_000, 4 * MIN, 6 * MIN, 20 * MIN));
    if (sent.length < count) { const text = WORDS[sent.length]; sent.push({ n: t.push(await t.message(d, text)).message.nonce, text }); }
    post = hard ? pick("no", "down", i ? "no" : "lost") : pick("ok", "lost", "lost", "slow", "no", "down"); unread = hard ? blank : pick(true, false, false); t.r.gate.posts = post === "slow";
    const at = hard && i ? Infinity : i === bad - 1 && run % 2 ? t.h.n : i ? Infinity : stop, one = pick(true, false);
    t.h.fails = (n, f) => (one ? n === at : n >= at) || (at === Infinity && run % 5 === 0 && f === "state");
    await round(0);
    if (!removed && run % 7 === 0 && i === 1) { removed = true; writeFileSync(t.store.devicesPath, "[]"); }
    if (i === 0 || pick(true, false, false)) t.begin();
  }
  post = "ok"; unread = false; t.r.gate.posts = false; t.h.fails = () => false;
  for (const ms of [1000, 31_000, ...Array(8).fill(6 * MIN)]) await round(ms);
  const talk = t.store.talk.read().entries, drops = existsSync(join(t.dir, "site-talk", "in")) ? readdirSync(join(t.dir, "site-talk", "in")).length : 0;
  for (const m of sent) {
    const went = talk.filter((e) => e.nonce === m.n).length;
    // One from a device he removed before its post began is only dropped.
    if (went + (m.why === undefined ? 0 : 1) !== 1 && !(removed && !went && t.h.logs.some((l) => l.includes("device that isn't added")))) throw new Error(`no end, or two: ${went} in his talk, "${m.why}"`);
  }
  if (new Set(talk.map((e) => e.id)).size !== talk.length || drops !== talk.length || t.w.entries.length || Object.keys({ ...t.store.state().stuck, ...t.store.state().posting }).length)
    throw new Error(`left over: ${talk.length} in his talk, ${drops} for Cain, ${t.w.entries.length} in the queue`);
  return sent.map((m) => m.why ?? "went");
}
test("whatever fails or stops: a message is in his DM once and goes on, or he is told that it isn't", async () => {
  const d = await device(), bad: string[] = [], ends: Record<string, number> = {};
  for (let run = 0; run < RUNS; run++) {
    try { for (const e of await walk(run, d)) ends[e] = (ends[e] ?? 0) + 1; } catch (e) { bad.push(`run ${run}: ${String((e as Error).message).slice(0, 200)}`); }
  }
  expect([bad.length, bad.slice(0, 10)]).toEqual([0, []]);
  console.log(ends);
  for (const why of ["went", "Couldn't be delivered"]) expect(ends[why] ?? 0).toBeGreaterThan(RUNS / 50);   // every end is walked
}, 300_000);

// The same for a set-up, apart from the loop above: what his site and its card say is never against the list of his devices.
const BAD = [0, 1000, 31_000, 6 * MIN, 20 * MIN, 20 * MIN, 20 * MIN], GOOD = [1000, 31_000, ...Array(8).fill(6 * MIN)];
describe("a set-up, stopped or failed at each write in turn: what he is told is never against the list of his devices", () => {
  for (const [what, which] of [["he taps Add it", 0], ["he taps No", 1], ["he never taps", null]] as const) test(what, async () => {
    // `cut`: home stops right after that write. Nothing later is written or reaches Discord, and the next start has its files alone.
    const run = async (fails: (n: number, file: string) => boolean, stops: (round: number) => boolean, cut = -1, hurt = false, post?: "late" | "never") => {
      const t = await make(), d = await device(), e = t.push(await t.enroll(d));
      // `post`: Discord has the card up, and he taps it before home hears so; then home hears it late, or never.
      let early = !!post;
      t.r.spy.onAnswer = (method, path) => {
        const id = Object.values(t.r.posted as Record<string, any>).find((m) => String(m.content).startsWith("Add Safari"))?.id;
        if (!early || !id || method !== "POST" || path !== `/channels/${DM}/messages`) return;
        early = false;
        return (async () => { if (which !== null) await tapOn(t, id, which); if (post === "never") throw new Error("The operation timed out."); })();
      };
      const on = () => t.store.devices().some((x) => x.id === d.id), lines = () => (Object.values(t.r.posted) as any[]).filter((m) => String(m.content).startsWith("Add Safari")).length;   // those that reached him
      const look = () => {
        const w = t.word(e.enroll.nonce), ends = t.h.words.get(e.enroll.nonce)?.length ?? 0;
        if (w && (w.state === "applied") !== on()) throw new Error(`his site says ${w.state}, "${w.why}", and the device is ${on() ? "on" : "not on"} the list`);
        for (const m of Object.values(t.r.posted) as any[]) if (String(m.content).startsWith("Add Safari")) {
          const said = String(m.content);
          if (said.includes("Expired")) throw new Error("its card says it expired");
          if (said.includes("Added:") ? !on() : said.includes("Not added") && on()) throw new Error(`its card says "${said.slice(-80)}", and the device is ${on() ? "on" : "not on"} the list`);
        }
        if (!hurt && (ends > 1 || lines() > 1)) throw new Error(`${ends} ends, ${lines()} cards`);
      };
      const tap = async () => {
        const id = Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll && !m.outcome)?.[0];
        if (id && which !== null) await tapOn(t, id, which);
      };
      t.h.n = 0; t.h.fails = fails; t.h.stop = cut;
      let stopped = false;
      const halt = () => { if (t.h.cut !== null) { stopped = true; t.begin(); if (hurt) writeFileSync(t.store.statePath, "{cut"); } };
      let round = 0, wrote = 0;
      for (const ms of [...BAD, ...GOOD]) {
        if (round === BAD.length) { wrote = t.h.n; t.h.fails = () => false; }
        await t.round(ms);
        const now = t.h.cut !== null;
        halt(); look();
        if (now) { round++; continue; }
        if (stops(round)) t.begin();                  // before his tap, and after it
        await tap(); halt(); look();
        if (stops(round++)) t.begin();
      }
      if (cut >= 0 && !stopped) throw new Error("it never came to that write");
      const w = t.word(e.enroll.nonce);
      // Damaged once its entry has left the queue, only the list and the card say how it went: nothing waits then.
      if ((!w && !hurt) || t.store.state().enroll || t.store.site().pending || t.w.entries.length) throw new Error(`no end: ${JSON.stringify([w, t.store.state().enroll, t.store.site().pending, t.w.entries.length])}`);
      await hears(t);
      return { wrote, state: w?.state };
    };
    const clean = await run(() => false, () => false);
    for (const post of [undefined, "late", "never"] as const)
      expect((await run(() => false, () => false, -1, false, post)).state).toBe(which === 0 ? "applied" : which === 1 ? "refused" : "expired");
    const bad: string[] = [], first = (r: number) => r === 0, each = () => true, never = () => false;
    for (let i = 0; i < clean.wrote; i++) for (const [name, fails, stops, cut, hurt, post] of [
      ["is made, and it stops right there", never, never, i], ["is made, it stops right there, and site-state.json is damaged", never, never, i, true],
      ["fails", (n: number) => n === i, never], ["fails, and it stops", (n: number) => n === i, first], ["fails, and it stops at every poll", (n: number) => n === i, each],
      ["and all after fail", (n: number) => n >= i, never], ["and all after fail, and it stops", (n: number) => n >= i, first], ["and all after fail, and it stops at every poll", (n: number) => n >= i, each],
      ["and every later save of the state fails, and it stops", (n: number, f: string) => n === i || (n > i && f === "state"), first],
      ...(["late", "never"] as const).flatMap((post) => [[`is made, it stops right there, and the card's post is answered ${post}`, never, never, i, false, post],
        [`fails once, and the card's post is answered ${post}`, (n: number) => n === i, never, -1, false, post], [`and all after fail, and the card's post is answered ${post}`, (n: number) => n >= i, first, -1, false, post]])
    ] as [string, (n: number, f: string) => boolean, (r: number) => boolean, number?, boolean?, ("late" | "never")?][])
      try { await run(fails, stops, cut, hurt, post); } catch (e) { bad.push(`write ${i} ${name}: ${String((e as Error).message).slice(0, 220)}`); }
    expect(bad).toEqual([]);
  }, 300_000);
});

// One bad entry holds only what depends on it: later answers on the same card.
const WAITS = "something you sent from your site isn't confirmed after 10 minutes; it is tried again";
describe("a card that can't be read while home is well", () => {
  const bad = async () => {
    const taken: string[] = [], t = await make(async () => ({ status: 200, body: { status: "ok", press: "ok" } })), d = await device(), cards = [await t.ask(), await t.calendar("Paint the fence?"), await t.calendar("Mow the lawn?")], real = t.r.link.siteTap.bind(t.r.link), tries: string[] = [];
    let off = true;
    t.pin(d);
    t.r.link.siteTap = async (x: any) => {
      tries.push(x.card);
      const v = off && x.card === cards[0] ? { state: "refused" as const, why: null, retry: true } : await real(x);
      if (v.state === "applied") taken.push(x.card);
      return v;
    };
    return { t, d, cards, tries, well: () => { off = false; }, went: () => cards.map((c) => taken.includes(c)) };
  };
  test("its answer waits apart, through a restart and past 10 minutes; the rest goes on, and a later answer on that card comes after it", async () => {
    const { t, d, cards, well, went } = await bad(), [a, other] = [t.ans(d, cards[0]), t.ans(d, cards[1])], later = t.ans(d, cards[0], { choice: 1, label: "Not now" });
    for (const x of [a, later, other]) t.push(await t.plain(d, x));
    t.push(await t.message(d, "hello"));
    await t.round();
    expect([t.w.entries.length, went(), t.posts().length, t.word(a.nonce), t.word(later.nonce)]).toEqual([0, [false, true, false], 1, undefined, undefined]);
    t.begin();
    for (let i = 0; i < 8; i++) await t.round(5 * MIN);
    expect([t.h.alarms.filter((x) => x === WAITS), t.word(a.nonce), t.word(later.nonce)]).toEqual([[WAITS], undefined, undefined]);
    well();
    await t.round(MIN);
    expect([t.word(a.nonce)?.state, t.word(later.nonce)?.why, went(), t.store.state().stuck]).toEqual(["applied", SITE_WHYS.discord, [true, true, false], {}] as any);
  });
  test("what waits apart is tried again though the site's own inbox can't be emptied", async () => {
    const { t, d, cards, well, went } = await bad(), a = t.ans(d, cards[0]);
    t.w.noAck = true;
    t.push(await t.plain(d, a));
    await t.round();
    well();
    await t.round(MIN);
    expect([t.word(a.nonce)?.state, went()[0], t.w.entries.length]).toEqual(["applied", true, 1]);
  });
  test("of several sent together only what wasn't decided waits, and each goes in once", async () => {
    const { t, d, cards, tries, well, went } = await bad(), answers = [cards[1], cards[0], cards[2]].map((c) => t.ans(d, c)), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
    t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    for (const ms of [0, 20 * MIN]) await t.round(ms);
    expect([t.w.entries.length, went()]).toEqual([0, [false, true, false]]);
    well();
    await t.round(MIN);
    expect([went(), answers.map((a) => t.word(a.nonce)?.state), tries.filter((c) => c !== cards[0])]).toEqual([[true, true, true], ["applied", "applied", "applied"], [cards[1], cards[2]]] as any);
  });
  test("of several set apart, what is kept of each stays for as long as they wait, and no one else's does", async () => {
    const { t, d, cards } = await bad(), answers = [cards[1], cards[0]].map((c) => t.ans(d, c)), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
    t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    await t.round();
    const st = t.store.state(), now = t.r.t.now + 9 * 24 * 60 * MIN;
    st.nonces.other = t.r.t.now;
    expect(Object.keys(st.stuck ?? {}).length).toBe(1);
    (t.site as any).prune(st, now);
    expect(Object.keys(st.nonces)).toEqual([answers[0].nonce]);
  });
  test("its device removed while it waits: his site says it didn't go in, and only of what hadn't", async () => {
    const { t, d, cards, well, went } = await bad(), other = await device(), answers = [cards[1], cards[0]].map((c) => t.ans(d, c)), batch = { v: 1, purpose: "heycain-answers", device: d.id, answers } as any;
    t.pin(other);
    t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    await t.round();
    t.site.remove(d.id);
    well();
    await t.round(MIN);
    expect([answers.map((a) => t.word(a.nonce)), went(), t.store.state().stuck]).toEqual([[{ nonce: answers[0].nonce, state: "applied", why: null },
      { nonce: answers[1].nonce, state: "refused", why: SITE_WHYS.no }], [false, true, false], {}] as any);
  });
  test("while it waits, a copy of it and another entry with its nonces change nothing, and a later answer is judged when it is its turn", async () => {
    const { t, d, cards, well, went } = await bad(), a = t.ans(d, cards[0]), e = await t.plain(d, a), other = await device();
    t.push(e);
    await t.round();
    const was = JSON.stringify(t.store.state().stuck);
    t.push(e);
    t.push({ ...e, sig: (await t.plain(other, a)).sig });                                   // the same answer, signed by another
    t.push(await t.plain(d, { ...a, choice: 1, label: "Not now" }));                         // another choice under its nonce
    const batch = { v: 1, purpose: "heycain-answers", device: d.id, answers: [{ ...a, choice: 1, label: "Not now" }, t.ans(d, cards[1])] } as any;
    t.push({ kind: "batch", batch, sig: await signWithDevice(other.key, bytesOf(batch)) });  // its nonce in a batch nobody of his signed
    await t.round(1000);
    expect([t.word(a.nonce), t.w.entries.length, went(), JSON.stringify(t.store.state().stuck)]).toEqual([undefined, 0, [false, false, false], was]);
    well();
    await t.round(MIN);
    expect([t.word(a.nonce)?.state, went(), t.store.state().stuck]).toEqual(["applied", [true, false, false], {}] as any);
  });
  test("an entry whose signature was never good is never set apart, whatever goes wrong with it", async () => {
    for (const code of [undefined, "EIO"]) {
      const { t, d, cards } = await bad(), devices = t.store.devices, e = await t.plain(d, t.ans(d, cards[1]));
      t.push(e);
      t.store.devices = () => {                       // met while the entry is looked at, not by the poll around it
        if (!new Error().stack!.includes("settleAnswers")) return devices.call(t.store);
        throw Object.assign(new Error("odd"), code ? { code } : {});
      };
      await t.round();
      expect([code, t.store.state().stuck ?? {}, t.w.entries.length, t.site.health().ok]).toEqual([code, {}, code ? 1 : 0, !code]);
      t.store.devices = devices;
    }
  });
  test("answered in Discord meanwhile, it ends by that", async () => {
    const { t, d, cards, well } = await bad(), a = t.ans(d, cards[0], { choice: 1, label: "Not now" });
    t.push(await t.plain(d, a));
    await t.round();
    await t.r.tap(t.r.msg(cards[0]), t.r.ids(cards[0])[0]);
    well();
    await t.round(MIN);
    expect([t.word(a.nonce)?.why, t.store.state().stuck]).toEqual([SITE_WHYS.discord, {}] as any);
  });
});
describe("what a failed write leaves", () => {
  // `fail` is asked at each write of `file`; the rest go well.
  const failing = (t: T, file: string, fail: () => boolean) => { t.h.fails = (_n, f) => f === file && fail(); };
  const refusedFirst = async (t: T) => { const d = await device(); t.pin(d); return t.push(await t.message(d, "Call the plumber.", t.r.t.now + 15 * MIN)); };

  test("a copy whose line breaks or spaces Discord changed is still found, and not posted again", async () => {
    const t = await make(), since = t.r.t.now, text = "a \r\n\r\n b", posts = () => t.r.calls.filter((c: any) => c.method === "POST" && String(c.path).endsWith("/messages")).length;
    const his = await t.r.link.siteTalk(text, "n1");
    await t.r.link.siteReply(text, his.id, "n2");
    const n = posts();
    expect(n).toBeGreaterThan(1);
    for (const m of Object.values(t.r.posted) as any[]) m.content = "a\n\nb";
    await t.r.link.siteReply(text, his.id, "n2");
    expect([(await t.r.link.siteSent(text, "n1", since, () => false))?.id, posts()]).toEqual([his.id, n]);
  });
  test("a refusal whose save failed: once it is on his site it is final, though home's clock catches up", async () => {
    const t = await make(), m = await refusedFirst(t);
    let once = true;
    failing(t, "site", () => once && !(once = false));
    for (const ms of [0, 1000, 6 * MIN, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect([t.word(m.message.nonce), t.posts().length, t.w.entries.length]).toEqual([{ nonce: m.message.nonce, state: "refused", why: "Not applied" }, 0, 0] as any);
  });
  test("a set-up whose card went up and whose line in the link's record couldn't be saved: one card, which works", async () => {
    const t = await make(), d = await device(), save = (t.r.link as any).d.save;
    t.push(await t.enroll(d));
    let left = 3;
    (t.r.link as any).d.save = (s: any) => { if (Object.values(s.messages).some((m: any) => m.enroll) && left-- > 0) throw enospc(); save(s); };
    for (let i = 0; i < 5; i++) await t.round(MIN);
    expect([t.cards().length, left < 0]).toEqual([1, true]);
    await tapOnce(t, 0)();
    await t.round(1000);
    expect([t.cards().length, t.store.devices().map((x) => x.id), t.store.site().pending]).toEqual([1, [d.id], null]);
  });
  // Discord has a card up and its answer is slow or lost, and he taps meanwhile.
  const early = (t: T, tap: (id: string) => Promise<unknown>, lost = false) => { let once = true; t.r.spy.onAnswer = (method, p) => {
    if (!once || method !== "POST" || p !== `/channels/${DM}/messages`) return;
    once = false;
    return (async () => { await tap(t.r.last().id); if (lost) throw new Error("The operation timed out."); })();
  }; };
  test("a set-up's card tapped before its post is answered, or when it never is: that tap is the answer, and the next device can ask", async () => {
    for (const which of [0, 1] as const) for (const lost of [false, true]) {
      const t = await make(), d = await device(), e = t.push(await t.enroll(d));
      early(t, (id) => tapOn(t, id, which), lost);
      for (const ms of [0, 1000, 31_000]) await t.round(ms);
      const [id, rec] = Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll) as [string, any];
      expect([t.cards().length, t.word(e.enroll.nonce)?.state, t.store.devices().length, rec.outcome, rec.buttons, t.store.state().enroll]).toEqual([1, which ? "refused" : "applied", which ? 0 : 1, "answered", false, undefined] as any);
      expect(String(t.r.msg(id).content).split("\n").pop()).toBe(which ? "Not added." : "Added: Safari on iPhone can answer from your site.");
      expect(t.r.relayed.filter((x: string) => x.includes(" added Safari")).length).toBe(which ? 0 : 1);
      t.push(await t.enroll(await device()));
      await t.round(1000);
      expect(t.cards().length).toBe(2);
    }
  });
  test("the card asking to remove a device, tapped before its post is answered, or when it never is: that tap is the answer", async () => {
    for (const which of [0, 1] as const) for (const lost of [false, true]) {
      const t = await make(), d = await device();
      t.pin(d);
      early(t, (id) => tapOn(t, id, which), lost);
      await t.r.link.forgetCard({ id: d.id, label: "Safari on iPhone" }).catch(() => {});
      const [id, rec] = Object.entries(t.r.state().messages).find(([, m]: any) => m.forget) as [string, any];
      expect([t.store.devices().length, rec.outcome, rec.buttons, t.r.ids(id)]).toEqual([which, "answered", false, []] as any);
      expect(String(t.r.msg(id).content).split("\n").pop()).toBe(which ? "Kept." : `Removed: Safari on iPhone (device ${d.id.slice(0, 8)}) can't answer from your site any more.`);
    }
  });
  test("any other card tapped before its post is answered stays up, and he is asked to tap it again: that tap counts", async () => {
    const t = await make();
    let first: unknown;
    early(t, async (id) => { first = await t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), t.r.ids(id)[0]); });
    const card = await t.ask();
    expect([first, t.r.ephemerals().at(-1)?.content, t.r.ids(card).length, t.r.state().messages[card].outcome]).toEqual(["not recorded yet", NOT_YET_TAP, 2, undefined] as any);
    await t.r.tap(JSON.parse(JSON.stringify(t.r.msg(card))), t.r.ids(card)[0]);
    expect(t.r.state().messages[card].outcome).toBe("answered");
  });
  test("an early tap that can't be saved decides nothing, and the next one counts", async () => {
    const t = await make(), d = await device();
    t.push(await t.enroll(d));
    early(t, async (id) => { t.h.fails = (_n, f) => f === "link"; await tapOn(t, id, 0); t.h.fails = () => false; }, true);
    await t.round();
    const id = t.r.last().id;
    expect([t.r.ephemerals().at(-1)?.content.includes("nothing was decided yet"), t.r.ids(id).length, t.store.devices().length]).toEqual([true, 2, 0]);
    await tapOn(t, id, 0);
    expect(t.store.devices().length).toBe(1);
  });
  test("the same device asking again while its set-up waits is told so; later taps on a card that says added tell Cain nothing more", async () => {
    const t = await make(), d = await device(), e = t.push(await t.enroll(d));
    await t.round();
    const again = t.push(await t.enroll(d)), id = t.r.last().id, seen = JSON.parse(JSON.stringify(t.r.msg(id))), ids = t.r.ids(id);
    await t.round(1000);
    expect([t.word(again.enroll.nonce)?.state, t.word(again.enroll.nonce)?.why, t.store.state().enroll?.nonce]).toEqual(["refused", SITE_WHYS.waiting, e.enroll.nonce] as any);
    for (const n of [0, 0, 1]) await t.r.tap(seen, ids[n]);
    expect(t.r.relayed.filter((x: string) => x.includes(" added Safari")).length).toBe(1);
  });
  test("a set-up's card that can't be posted, with an answer behind it: he hears after 10 minutes", async () => {
    const t = await make(), d = await device();
    t.r.failing.add(`POST /channels/${DM}/messages`);
    t.push(await t.enroll(d));
    for (const ms of [0, 6 * MIN]) await t.round(ms);
    expect(t.h.alarms.length).toBe(0);
    await t.round(6 * MIN);
    expect(t.h.alarms.length).toBe(1);
    t.r.failing.clear();
    for (const ms of [1000, 31_000]) await t.round(ms);
    expect([t.cards().length > 0, t.h.up.size]).toEqual([true, 0]);
  });
  test("the line on a device added or removed can't be queued, or home stops first: Cain still has it, and is told it may be a repeat", async () => {
    for (const kind of ["enroll", "forget"] as const) for (const how of ["full", "stop"] as const) {
      const t = await make(), d = await device(), word = kind === "enroll" ? " added Safari" : " removed Safari";
      if (kind === "enroll") { t.push(await t.enroll(d)); await t.round(); }
      else { t.pin(d); await t.r.link.forgetCard({ id: d.id, label: "Safari on iPhone" }); }
      const id = t.r.last().id;
      if (how === "full") t.r.relayFail.n = 1;
      else { const save = (t.r.link as any).d.save; (t.r.link as any).d.save = (s: any) => { save(s); if (s.messages[id].owed) { (t.r.link as any).d.save = save; throw enospc(); } }; }
      await tapOn(t, id, 0);
      const lines = () => t.r.relayed.filter((x: string) => x.includes(word));
      expect(lines()).toEqual([]);
      t.r.later(MIN);
      for (let i = 0; i < 2; i++) await t.r.link.sweep();
      expect([lines().length, lines()[0].startsWith("(This may be a repeat.) ")]).toEqual([1, true]);
    }
  });
  const setUp = async () => { const t = await make(), d = await device(), e = t.push(await t.enroll(d)); return { t, d, n: e.enroll.nonce as string }; };
  const cardOf = (t: T) => Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll)![0];
  const press = (t: T, id: string, i: number) => t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), t.r.ids(id)[i]).catch(() => {});
  test("a device saved whose card's line wasn't: the next tap, either one, says it was added", async () => {
    for (const second of [0, 1]) {
      const { t, d, n } = await setUp();
      await t.round();
      const id = cardOf(t), ids = t.r.ids(id);
      failing(t, "link", () => true);
      await press(t, id, 0);
      t.h.fails = () => false;
      await t.round(1000);
      await t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), ids[second]);
      expect([t.r.state().messages[id].label, t.store.devices().map((x) => x.id), t.h.words.get(n)]).toEqual(["Add it", [d.id], ["applied"]]);
      expect(JSON.stringify(t.r.calls)).toContain("Added: Safari on iPhone can answer from your site.");
      expect(JSON.stringify(t.r.calls)).not.toContain("Not added");
    }
  });
  test("a device that can't be saved leaves its card up, and the next tap adds it", async () => {
    const { t, d } = await setUp();
    await t.round();
    const id = cardOf(t);
    failing(t, "devices", () => true);
    await press(t, id, 0);
    expect([t.r.state().messages[id].outcome, t.r.state().messages[id].buttons, t.store.devices()]).toEqual([undefined, true, []]);
    t.h.fails = () => false;
    await press(t, id, 0);
    expect([t.r.state().messages[id].outcome, t.store.devices().map((x) => x.id)]).toEqual(["answered", [d.id]]);
  });
  test("a stop after a set-up is kept and before its card is posted: the card goes up at the start", async () => {
    const { t } = await setUp();
    (t.site as any).d.link.enrollCard = () => new Promise(() => {});
    void t.site.tick();
    while (!t.store.state().enroll) await new Promise((ok) => setTimeout(ok, 1));
    expect(t.cards().length).toBe(0);
    t.begin();
    for (let i = 0; i < 3; i++) await t.round(1000);
    expect([t.cards().length, t.w.entries.length]).toEqual([1, 0]);
  });
  test("a set-up that can't be kept for an hour waits apart, and its card goes up once it can", async () => {
    const { t, n } = await setUp(), save = t.store.saveState;
    t.store.saveState = (s) => { if (s.enroll) throw enospc(); save(s); };
    for (const ms of [0, 5 * MIN, 61 * MIN]) await t.round(ms);
    expect([t.word(n), t.w.entries.length, t.cards().length, t.h.alarms]).toEqual([undefined, 0, 0, [WAITS]] as any);
    t.store.saveState = save;
    await t.round(MIN);
    await t.round(MIN);
    expect([t.word(n), t.cards().length]).toEqual([undefined, 1]);
  });
  test("a lost list and a clock at home that is behind: what waited isn't done, and he is warned", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    writeFileSync(t.store.devicesPath, "{cut");
    t.store.devices();
    t.pin(await device(), { added: t.r.t.now - 60 * MIN });
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    await t.round();
    expect([t.word(a.nonce), answered(t, card), t.w.entries.length, t.h.kinds]).toEqual([undefined, false, 0, ["site-devices"]]);
  });
  test("a stop between an answer's press and its end: one line that it can't be told, and the App's later word replaces it", async () => {
    for (const [later, word] of [["ok", "applied"], ["stale", "refused"]]) {
      let id = "";
      const t = await make((b) => { id = b.id; return new Promise(() => {}); }), d = await device(), card = await t.calendar();
      t.pin(d);
      const a = t.ans(d, card);
      t.push(await t.plain(d, a));
      void t.site.tick();
      while (!id) await new Promise((ok) => setTimeout(ok, 1));
      t.begin();
      await t.round(1000);
      expect(t.word(a.nonce)).toBeUndefined();          // the App may still say
      await t.round(3 * MIN);
      expect(t.word(a.nonce)).toEqual({ nonce: a.nonce, state: "expired", why: "Home can't tell if it went in. Check Discord before you answer again." });
      await t.r.link.followup(`site:${id}`, "", later as any);
      await t.round(1000);
      expect(t.store.site().answers.filter((x) => x.nonce === a.nonce).map((x) => x.state)).toEqual([word] as any);
      expect(t.store.state().pressing ?? {}).toEqual({});
    }
  });
  test("the link's own save fails after the press is in it: the record has it, so it went in", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d, {});
    const a = t.ans(d, card), own = (t.r.link as any).d, save = own.save;
    let armed = true;
    own.save = (s: any) => { save(s); if (armed && s.messages[card]?.outcome) { armed = false; throw enospc(); } };
    t.push(await t.plain(d, a));
    for (const ms of [1000, 1000, 31_000, 6 * MIN]) await t.round(ms);
    expect(armed).toBe(false);
    expect(t.r.state().messages[card].outcome).toBe("answered");
    expect(t.h.words.get(a.nonce)).toEqual(["applied"]);
  });

  test("an answer saved whose line to Cain isn't queued, or not noted as queued, or right after which home stops: what he reads, the card and what Cain has agree", async () => {
    for (const [kind, from] of [["ask", "site"], ["ask", "discord"], ["ship", "discord"]] as const) for (const how of ["fine", "queue", "copy", "stop", "noted"] as const) {
      const t = await make(), d = await device(), card = await t[kind](), own = (t.r.link as any).d, { save, relay } = own;
      t.pin(d);
      const settled = (s: any) => kind === "ask" ? s.messages[card].outcome === "answered" : s.messages[card].shipping?.state === "landed";
      const once = () => { const first = !hit; hit = true; return first; };
      let hit = false;
      if (how === "queue") own.relay = (x: string) => { if (settled(t.r.state()) && once()) throw new Error("relay queue: EIO"); relay(x); };
      if (how === "noted") own.relay = (x: string) => { relay(x); if (settled(t.r.state()) && once()) throw new Error("relay queue: EIO"); };
      if (how === "copy") own.save = (s: any) => { save(s); if (settled(s) && once()) throw enospc(); };
      if (how === "stop") t.h.fails = (i, file, what) => { if (file === "link" && settled(what) && once()) t.h.stop = i; return false; };
      const a = t.ans(d, card);
      if (from === "site") { t.push(await t.plain(d, a)); await t.round(); } else await t.r.tap(JSON.parse(JSON.stringify(t.r.msg(card))), t.r.ids(card)[0]).catch(() => {});
      for (let i = 0; i < 50; i++) await Bun.sleep(0);
      if (t.h.cut !== null) t.begin();
      for (const ms of [1000, MIN, 11 * MIN]) { await t.round(ms); await t.r.link.sweep(); }
      const lines = t.r.relayed.filter((x: string) => x.includes(kind === "ask" ? '"Yes"' : "The link landed it"));
      const shown = String(t.r.msg(card).content).split("\n").pop();
      expect([kind, from, how, lines.length, lines.map((x: string) => x.startsWith("(This may be a repeat.) ")), from === "site" ? t.h.words.get(a.nonce) : "", hit])
        .toEqual([kind, from, how, how === "noted" ? 2 : 1, how === "fine" ? [false] : how === "noted" ? [false, true] : [true], from === "site" ? ["applied"] : "", how !== "fine"]);
      expect([how, shown]).toEqual([how, expect.stringMatching(kind === "ask" ? /^(You answered|Answered on your site): Yes$/ : /^Shipped/)]);
    }
  }, 60_000);

  test("a Stop that lands while home reads the Ship card from Discord: nothing is tapped, and the card stays", async () => {
    const t = await make(), d = await device(), ship = await t.ship(), a = t.ans(d, ship, { label: "Ship" });
    t.r.spy.onAnswer = (method: string, path: string) => { if (method === "GET" && path.endsWith(ship)) (t.r.link as any).stopped = () => ({ stopped: true, at: t.r.t.now + 1 }); };
    const v = await t.r.link.siteTap({ card: ship, rev: a.rev, revOf: (x: string) => revOf(t.store.key()!, x), choice: 0, label: "Ship", strong: true, nonce: a.nonce, id: "1", at: t.r.t.now } as any);
    expect([v.state, v.why, t.r.state().messages[ship].outcome, t.r.ids(ship).length > 0]).toEqual(["refused", "you tapped Stop or Turn back on after you sent it", undefined, true] as any);
  });

  test("home's clock set back three hours after a press on a calendar card: he still hears that it can't be told", async () => {
    let asked = false;
    const t = await make(() => { asked = true; return new Promise(() => {}); }), d = await device(), card = await t.calendar();
    t.pin(d);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    void t.site.tick();
    while (!asked) await new Promise((ok) => setTimeout(ok, 1));
    t.begin();
    t.r.t.now -= 180 * MIN;
    for (const ms of [3 * MIN, MIN]) await t.round(ms);
    expect(t.h.words.get(a.nonce)).toEqual([UNSURE]);
  });

  test("an answer on one of the link's own cards, home stopped right after the card is marked, and site-state.json damaged: it went in, looked at again soon or late", async () => {
    for (const ms of [1000, 11 * MIN]) for (const left of [false, true]) {
      const t = await make(), d = await device(), card = await t.ask();
      t.pin(d);
      const a = t.ans(d, card);
      t.push(await t.plain(d, a));
      let n = -1;
      t.h.fails = (i, file, what) => { if (file === "link" && n < 0 && what.messages[card]?.outcome) t.h.stop = n = i; return false; };
      await t.round();
      expect([n >= 0, answered(t, card), t.word(a.nonce)]).toEqual([true, true, undefined]);
      t.begin();
      writeFileSync(t.store.statePath, "{cut");
      if (left) t.w.entries.length = 0;             // it had left the queue: the record alone says it
      for (const wait of [ms, 3 * MIN]) await t.round(wait);
      expect([ms, left, t.h.words.get(a.nonce), t.w.entries.length]).toEqual([ms, left, ["applied"], 0]);
    }
  });
  test("a message in his DM, home stopped, and site-state.json damaged: it goes on from there, and is no second post and not late", async () => {
    for (const ms of [1000, 11 * MIN]) for (const kept of [false, true]) {
      const t = await make(), d = await device();
      t.pin(d);
      const m = t.push(await t.message(d, "Call the plumber."));
      // Stopped as soon as his DM has it and home noted that, or once its entry is in the thread too.
      let cut = false;
      t.h.fails = (i, file) => { if (!cut && t.posts().length && file === (kept ? "talk" : "state")) { cut = true; t.h.stop = i; } return false; };
      await t.round();
      t.begin();
      writeFileSync(t.store.statePath, "{cut");
      for (const wait of [ms, 31_000]) await t.round(wait);
      const mine = t.store.talk.read().entries.filter((e) => e.nonce === m.message.nonce);
      expect([ms, kept, cut, t.posts().length, mine.length, t.h.words.get(m.message.nonce), readdirSync(join(t.dir, "site-talk", "in")).length]).toEqual([ms, kept, true, 1, 1, undefined, 1]);
    }
  });
  test("a second tap on a card already answered says that it is, and a site's Ship while all is stopped leaves the card up", async () => {
    const t = await make(), card = await t.ask(), seen = JSON.parse(JSON.stringify(t.r.msg(card))), id = t.r.ids(card)[0];
    await t.r.tap(seen, id); await t.r.tap(seen, id);
    expect(t.r.ephemerals().at(-1).content).toBe("You already answered this card.");
    const ship = await t.ship(), a = t.ans(await device(), ship, { label: "Ship" });
    (t.r.link as any).stopped = () => ({ stopped: true, at: null });
    const v = await t.r.link.siteTap({ card: ship, rev: a.rev, revOf: (x: string) => revOf(t.store.key()!, x), choice: 0, label: "Ship", strong: true, nonce: a.nonce, id: "1", at: t.r.t.now } as any);
    expect([v.state, v.why, t.r.state().messages[ship].outcome]).toEqual(["refused", "nothing can ship right now", undefined] as any);
  });
  test("the calendar App's word is kept before it is said: a stop between leaves that word, never that it can't be told", async () => {
    for (const [word, state] of [["ok", "applied"], ["stale", "refused"]] as const) for (const when of ["at the press", "by its note", "by its note, after home gave up waiting"]) {
      let id = "", dead = false;
      const t = await make(async (b) => { id = b.id; if (when !== "at the press") throw new Error("timed out"); dead = true; return { status: 200, body: { status: "ok", press: word } }; });
      const d = await device(), card = await t.calendar();
      t.pin(d);
      const a = t.ans(d, card);
      t.h.fails = (_n, file) => dead && file !== "link";
      t.push(await t.plain(d, a));
      await t.round();
      if (when !== "at the press") {
        if (when !== "by its note") { await t.round(3 * MIN); expect(t.h.words.get(a.nonce)).toEqual([UNSURE]); }
        dead = true;
        await t.r.link.followup(`site:${id}`, "", word as any);
      }
      t.begin();
      dead = false;
      for (const ms of [1000, 3 * MIN, 6 * MIN]) await t.round(ms);
      expect([when, t.word(a.nonce)?.state, t.h.words.get(a.nonce)?.filter((w) => w !== UNSURE), t.w.entries.length, t.store.state().pressing ?? {}]).toEqual([when, state, [state], 0, {}]);
      expect(t.h.words.get(a.nonce)!.includes(UNSURE)).toBe(when.endsWith("waiting"));
    }
  });
  test("a set-up card an older version posted, with no nonce on it: both its buttons work for its own set-up", async () => {
    for (const which of [0, 1] as const) {
      const { t, d, n } = await setUp();
      await t.round();
      const id = cardOf(t), st = t.r.state() as any, kept = t.store.state();
      delete st.messages[id].enroll.nonce; kept.enroll!.msg = id;
      (t.r.link as any).d.save(st); t.store.saveState(kept);
      await press(t, id, which);
      await t.round(1000);
      expect([t.store.devices().map((x) => x.id), t.store.state().enroll, t.word(n)?.state, t.r.state().messages[id].outcome]).toEqual([which ? [] : [d.id], undefined, which ? "refused" : "applied", "answered"] as any);
      expect(JSON.stringify(t.r.calls)).toContain(which ? "\\n\\nNot added." : "Added: Safari on iPhone can answer from your site.");
    }
  });
  test("either button of such a card while a newer set-up of that device waits: the newer one waits on, and its own card works", async () => {
    for (const which of [0, 1] as const) {
      const { t, d } = await setUp();
      await t.round();
      const old = cardOf(t), before = t.r.state() as any, kept = t.store.state();
      delete before.messages[old].enroll.nonce; delete kept.enroll;         // that set-up is over, and its card still up
      (t.r.link as any).d.save(before); t.store.saveState(kept);
      const newer = t.push(await t.enroll(d));
      await t.round(1000);
      const st = t.r.state() as any;
      const card = Object.keys(st.messages).find((id) => st.messages[id].enroll?.nonce === newer.enroll.nonce)!;
      await press(t, old, which);
      await t.round(1000);
      expect([t.cards().length, t.store.state().enroll?.nonce, t.word(newer.enroll.nonce)]).toEqual([2, newer.enroll.nonce, undefined]);
      await press(t, card, 0);
      await t.round(1000);
      expect([t.word(newer.enroll.nonce)?.state, t.store.devices().map((x) => x.id)]).toEqual(["applied", [d.id]]);
    }
  });
  test("home's list of what was on its way lost after a press: what the link still has of it is said, or that it can't be told, and he is warned once", async () => {
    for (const [known, queued] of [[true, false], [false, false], [false, true]]) {   // queued: it stopped before the entry left the queue
      let id = "";
      const t = await make(async (b) => { id = b.id; throw new Error("timed out"); }), d = await device(), card = await t.calendar();
      t.pin(d);
      const a = t.ans(d, card);
      t.push(await t.plain(d, a));
      const kept = [...t.w.entries];
      await t.round();
      if (queued) { t.w.entries = kept; t.begin(); }
      if (known) await t.r.link.followup(`site:${id}`, "", "stale" as any);
      writeFileSync(t.store.statePath, "{cut");
      t.store.saveSite({ ...t.store.site(), answers: [] });            // and its word wasn't on his site yet
      await t.round(1000);
      expect([t.word(a.nonce)?.state, t.w.entries.length]).toEqual([known ? "refused" : undefined, 0] as any);
      for (const ms of [3 * MIN, 1000]) await t.round(ms);
      expect([t.word(a.nonce)?.state, t.word(a.nonce)?.why === SITE_WHYS.unsure, t.h.kinds]).toEqual(known ? ["refused", false, ["site-kept"]] : ["expired", true, ["site-kept"]]);
    }
  });
  test("a device removed before the end of its set-up could be saved: gone for good, and only a new yes adds it", async () => {
    const t = await make(), d = await device(), e = t.push(await t.enroll(d));
    await t.round();
    t.h.fails = (_n, file, what) => file === "state" && !what.enroll;
    await tapOnce(t, 0)();
    const at = () => [t.store.devices().length, t.store.state().enroll?.nonce];
    expect(at()).toEqual([1, e.enroll.nonce]);
    expect(() => t.site.forgetAnswer(d.id)).toThrow();   // said as not removed, and it isn't
    expect(at()).toEqual([1, e.enroll.nonce]);
    t.h.fails = (_n, file) => file === "site";           // his site's copy can't be written: it is removed all the same
    expect(t.site.forgetAnswer(d.id).ok).toBe(true);
    t.h.fails = () => false;
    expect([...at(), t.site.enrollAnswer(d.id, true, e.enroll.nonce, "").ok, ...at()]).toEqual([0, undefined, false, 0, undefined]);
    const again = t.push(await t.enroll(d));
    await t.round(1000);
    expect([t.word(e.enroll.nonce)?.state, t.store.site().devices, t.cards().length, ...at()] as any).toEqual(["applied", [], 2, 0, again.enroll.nonce]);
  });
  test("a tap on an older set-up card of a device that asked again adds nothing: only the card with its code does", async () => {
    for (const which of [0, 1] as const) {
      const t = await make(), d = await device(), ids: string[] = [], nonces: string[] = [];
      for (let i = 0; i < 2; i++) {
        await t.round(31 * MIN * i);
        nonces.push(t.push(await t.enroll(d)).enroll.nonce);
        await t.round(1000);
        ids.push(Object.entries(t.r.state().messages).filter(([id, m]: any) => m.enroll && !ids.includes(id)).map(([id]) => id)[0]);
      }
      const tap = (id: string, n: 0 | 1) => t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), [`${ENROLL_PREFIX}add:${d.id}`, `${ENROLL_PREFIX}no:${d.id}`][n]);
      await tap(ids[0], which);
      expect([t.cards().length, t.store.devices().length, t.store.state().enroll?.nonce]).toEqual([2, 0, nonces[1]]);
      expect(t.r.msg(ids[0]).content).toContain("Not added: it is no longer waiting.");
      await tap(ids[1], 0);
      expect(t.store.devices().map((x) => [x.id, x.setup])).toEqual([[d.id, nonces[1]]]);
    }
  });
  // What one card says after a tap, and what is waiting then.
  const says = (t: T, id: string) => String(t.r.msg(id).content).split("\n").pop();
  const cardFor = (t: T, n: string) => Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll?.nonce === n)![0];
  test("a late tap on one device's card while another device waits: it says how its own went, and the other waits on", async () => {
    for (const which of [0, 1] as const) for (const added of [true, false]) {
      const { t, n } = await setUp(), other = await device();
      await t.round();
      const old = cardFor(t, n), ids = t.r.ids(old), was = JSON.parse(JSON.stringify(t.r.msg(old)));
      if (added) await tapOn(t, old, 0);
      await t.round(31 * MIN);
      const e = t.push(await t.enroll(other));
      await t.round(1000);
      await t.r.tap(was, ids[which]);
      expect([says(t, old), t.store.state().enroll?.nonce]).toEqual([added ? "Added: Safari on iPhone can answer from your site." : "Not added: it is no longer waiting.", e.enroll.nonce]);
    }
  });
  test("a device on the list whose second set-up came to nothing: that one's card never says it was added by it", async () => {
    for (const which of [0, 1] as const) {
      const { t, d } = await setUp();
      await t.round();
      await tapOnce(t, 0)();
      const e = t.push(await t.enroll(d));
      await t.round(1000);
      const id = cardFor(t, e.enroll.nonce), ids = t.r.ids(id), was = JSON.parse(JSON.stringify(t.r.msg(id)));
      await t.round(31 * MIN);
      await t.r.tap(was, ids[which]);
      expect([says(t, id), t.word(e.enroll.nonce)?.state]).toEqual(["Not added: it is no longer waiting.", "expired"]);
      const st = t.r.state() as any;                     // the same card as an older version kept it: it can't tell whose set-up it was
      delete st.messages[id].enroll.nonce; (t.r.link as any).d.save(st);
      await t.r.tap(was, ids[which]);
      expect(says(t, id)).toBe("This card is over. That device is on the list of your devices.");
    }
  });
  test("a set-up's card ends when the set-up does, however late it went up", async () => {
    const { t, n } = await setUp(), post = (t.site as any).d.link.enrollCard;
    (t.site as any).d.link.enrollCard = async () => { throw new Error("offline"); };
    await t.round();
    (t.site as any).d.link.enrollCard = post;
    await t.round(9 * MIN);
    expect((t.r.state().messages[cardFor(t, n)] as any).expires).toBe(t.store.state().enroll!.expires);
  });
  test("only the save after the device's own fails: the card says added, and that the list was there is kept with it", async () => {
    const { t, n } = await setUp();
    await t.round();
    const id = cardFor(t, n);
    failing(t, "state", () => true);
    await tapOn(t, id, 0);
    expect(says(t, id)).toBe("Added: Safari on iPhone can answer from your site.");
    t.h.fails = () => false;
    (t.site as any).endEnroll();
    expect([t.store.state().had, t.word(n)?.state]).toEqual([true, "applied"]);
  });
  test("site-state.json damaged and the set-up's entry read again: what its card and the list show, or that it isn't on the list", async () => {
    for (const how of ["up", "no", "added", "over"] as const) for (const ms of [1000, 11 * MIN]) {
      const { t, d, n } = await setUp(), kept = [...t.w.entries];
      await t.round();
      const id = cardFor(t, n);
      if (how === "no" || how === "added") await tapOn(t, id, how === "no" ? 1 : 0);
      if (how === "over") await t.round(31 * MIN);
      writeFileSync(t.store.statePath, "{cut"); rmSync(t.store.sitePath, { force: true });
      t.w.entries = kept; t.begin();
      await t.round(ms);
      expect([how, t.cards().length, t.word(n)?.state, t.word(n)?.why]).toEqual([how, 1, ...({ up: [undefined, undefined], no: ["refused", SITE_WHYS.no], added: ["applied", null], over: ["refused", SITE_WHYS.no] }[how])] as any);
      if (how !== "up") continue;
      await tapOn(t, id, 0);
      await t.round(1000);
      expect([says(t, id), t.word(n)?.state, t.store.devices().map((x) => x.id)]).toEqual(["Added: Safari on iPhone can answer from your site.", "applied", [d.id]] as any);
    }
  });
  test("home stopped between the two saves of a removal: the device is still on the list, so it isn't one he removed", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    await t.round();
    t.h.stop = t.h.n;
    expect(() => t.site.forgetAnswer(d.id)).toThrow();
    t.begin();
    expect(t.store.state().gone).toEqual([d.id]);
    await t.round(1000);
    expect([t.store.state().gone, t.store.devices().length]).toEqual([[], 1]);
  });
  test("a folder that couldn't be made sure of on disk is tried again at each poll, and after 10 minutes he hears", async () => {
    const t = await make();
    let bad = true;
    writeSecret(join(t.dir, "kept"), "1", () => { if (bad) throw new Error("EIO"); });
    for (const ms of [0, 11 * MIN]) await t.round(ms);
    expect(t.h.kinds).toEqual(["site-answers"]);
    bad = false;
    await t.round(1000);
    expect([...t.h.up]).toEqual([]);
  });
  // Home's own trouble holds everything, and makes nothing too old. Each: what is wrong for over an hour.
  const full = (t: T, off: boolean) => { t.h.fails = off ? (_n, file) => file === "state" : () => false; };
  const unread = (t: T, off: boolean) => { t.store.readable = off ? () => { throw new Unread("site.json can't be read"); } : SiteStore.prototype.readable; };
  for (const [what, set] of [["its state can't be saved", full], ["its files can't be read", unread]] as const) test(`what comes while ${what} waits for home in its order, and isn't too old after it`, async () => {
    const t = await make(async () => ({ status: 200, body: { status: "ok", press: "ok" } })), d = await device(), cards = [await t.ask(), await t.calendar()], told: string[] = [];
    t.pin(d);
    await t.round();
    set(t, true);
    for (const card of cards) { const a = t.ans(d, card); told.push(a.nonce); t.push(await t.plain(d, a)); await t.round(MIN); }
    t.push(await t.message(d, "hello"));
    for (let i = 0; i < 13; i++) await t.round(5 * MIN);
    expect([t.w.entries.length, told.map((n) => t.word(n)), t.posts().length, t.h.alarms.length]).toEqual([3, [undefined, undefined], 0, 1]);
    set(t, false);
    await t.round(1000);
    expect([t.w.entries.length, told.map((n) => t.word(n)?.state), answered(t, cards[0]), t.posts().length]).toEqual([0, ["applied", "applied"], true, 1]);
  });
  test("one that the Worker showed once and then held back is as old as it says", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d);
    full(t, true);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    await t.round();
    const [held] = t.w.entries.splice(0);
    await t.round(MIN);
    t.w.entries.push(held);
    await t.round(11 * MIN);
    full(t, false);
    await t.round(1000);
    expect([t.word(a.nonce)?.why, answered(t, card)]).toEqual([SITE_WHYS.late, false]);
  });
  for (const [what, looks, state] of [["one look that fails", 1, "applied"], ["looks that fail for over 10 minutes", 4, "expired"]] as const)
    test(`${what} while home can't read its files: what waits is ${state}`, async () => {
      const t = await make(), d = await device(), card = await t.ask();
      t.pin(d);
      unread(t, true);
      const a = t.ans(d, card);
      t.push(await t.plain(d, a));
      for (let i = 0; i < 3; i++) await t.round(5 * MIN);
      t.w.down = true;
      for (let i = 0; i < looks; i++) await t.round(5 * MIN);
      t.w.down = false;
      await t.round(5 * MIN);
      unread(t, false);
      // One more that fails just as home is well again.
      t.w.down = true;
      await t.round(1000);
      t.w.down = false;
      await t.round(1000);
      expect([t.word(a.nonce)?.state, answered(t, card)]).toEqual([state, state === "applied"]);
    });
  test("a message that the Worker never stops listing goes to Cain once, however long that is", async () => {
    const t = await make(), d = await device(), m = await t.message(d, "Call the plumber.");
    t.pin(d);
    for (let i = 0; i < 20; i++) {
      t.push(m);
      if (i > 16) t.push(await t.message(d, `Later ${i}.`));
      await t.round();
      t.r.later(12 * 60 * MIN);
    }
    expect(t.posts().filter((p) => p.content.includes("plumber")).length).toBe(1);
  });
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
  test("a record added to a file that only took part of it: it is an error, the part is gone, and every record said to be kept reads", () => {
    const dir = mkdtempSync(join(tmpdir(), "cain-append-")), path = join(dir, "log.jsonl"), never = () => {};
    made.push(dir);
    const lines = () => readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l).n; } catch { return "torn"; } });
    const add = (n: number, write?: any, sync: any = never) => { try { appendSynced(path, `${JSON.stringify({ n })}\n`, sync, write); return "kept"; } catch { return "failed"; } };
    const some = (then: () => number) => { let first = true; return (fd: number, b: Uint8Array) => { if (first) { first = false; return writeSync(fd, b.subarray(0, 4)); } return then(); }; };
    // The first record of a new file, whose folder can't be synced; then one cut short, and one on a full disk.
    expect([add(1, undefined, () => { throw enospc(); }), lines(), add(2), add(3, some(() => 0)), add(4, some(() => { throw enospc(); })), lines(), add(5), lines()])
      .toEqual(["failed", [], "kept", "failed", "failed", [2], "kept", [2, 5]]);
    // A part an earlier run left: what comes next has a line of its own.
    writeFileSync(path, '{"n":2}\n{"n":');
    expect([add(6), add(7), lines()]).toEqual(["kept", "kept", [2, "torn", 6, 7]]);
  });
  // The second's post is made and its answer lost; every other fails. By its nonce the copy is the second's. Where Discord
  // gives none, one of the two has it and the other is told that it didn't go: never both, never neither.
  test("two messages with the same words, and a copy of the second only: each is told how it went", async () => {
    for (const gives of [true, false]) {
      const t = await make(), d = await device(), post = "POST /channels/";
      t.r.discord.givesNonce = gives;
      t.pin(d);
      t.r.failing.add(post);
      const a = t.push(await t.message(d, "Yes please."));
      await t.round();
      t.r.failing.delete(post);
      t.r.lose.posts = 1;
      const b = t.push(await t.message(d, "Yes please."));
      await t.round(1000);
      t.r.failing.add(post);
      for (let i = 0; i < 12; i++) await t.round(6 * MIN);
      const words = [a, b].map((m) => t.word(m.message.nonce)?.why ?? "went");
      expect([t.posts().length, t.store.talk.read().entries.length, gives ? words : words.sort()]).toEqual([1, 1, ["Couldn't be delivered", "went"]]);
    }
  });
  test("a message whose words a card or a notice of the link's has already isn't taken for it", async () => {
    const t = await make(), since = t.r.t.now, { message } = await t.r.link.ask({ text: "Lunch?", options: ["Yes", "No"], item: "none" }) as any;
    expect(await t.r.link.siteSent(t.r.posted[message].content, "n1", since, () => false)).toBeNull();
    t.r.discord.givesNonce = true;
    const his = await t.r.link.siteTalk("Lunch then.", "n2");
    expect([await t.r.link.siteSent("Lunch then.", "n1", since, () => false), (await t.r.link.siteSent("Lunch then.", "n2", since, () => false))?.id]).toEqual([null, his.id]);
  });
  // Its eighth try is under way as home stops. The next run's look begins at once and is slow: it says nothing either way.
  test("a look for a message begun right after its last try doesn't say that it isn't there, however late it ends", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    t.r.failing.add("POST /channels/");
    const m = t.push(await t.message(d, "On its way."));
    await t.round();
    const st = t.store.state(), key = Object.keys(st.posting!)[0];
    st.posting![key].last = t.r.t.now; st.posting![key].posts = TALK_TRIES_MAX; st.stuck![key].next = 0;
    t.store.saveState(st);
    t.begin();
    t.r.spy.onAnswer = (how: string, path: string) => { if (how === "GET" && path.includes("after=")) t.r.later(40_000); };
    await t.round(1000);
    t.r.spy.onAnswer = null;
    expect(t.word(m.message.nonce)).toBeUndefined();
    t.r.failing.clear();
    await t.r.link.siteTalk("From your site: On its way.", key);          // it gets there
    await t.round(6 * MIN);
    expect([t.posts().length, t.store.talk.read().entries.length, t.word(m.message.nonce)]).toEqual([1, 1, undefined]);
  });
  test("hours in which his DM can't be read are no tries: the first look that works is followed by a post", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    for (const f of ["POST /channels/", "GET /channels/"]) t.r.failing.add(f);
    const m = t.push(await t.message(d, "After the outage."));
    for (let i = 0; i < 4 * TALK_TRIES_MAX; i++) await t.round(6 * MIN);
    expect(Object.values(t.store.state().posting!)[0]).toMatchObject({ posts: 1 });
    t.r.failing.clear();
    await t.round(6 * MIN);
    expect([t.posts().length, t.store.talk.read().entries.length, t.word(m.message.nonce)]).toEqual([1, 1, undefined]);
  });
  // His DM took it each time. That it did can't be noted, and that it waits can or can't; or the reply is lost, or home stops
  // right after; and its device may be removed meanwhile.
  test("a message his DM took, whatever became of noting it: one copy, which goes on, and no word that it didn't", async () => {
    for (const how of ["not noted", "nor that it waits", "reply lost", "reply lost, and a stop"]) for (const gone of [false, true]) {
      const t = await make(), d = await device();
      t.pin(d);
      let bad = how.startsWith("no");
      t.h.fails = (_n, f, x) => bad && f === "state" && (Object.values(x.posting ?? {}).some((p: any) => p.posted) || (how === "nor that it waits" && Object.keys(x.stuck ?? {}).length > 0));
      if (!bad) t.r.lose.posts = 1;
      const m = t.push(await t.message(d, "Only once."));
      await t.round();
      if (how.endsWith("stop")) t.begin();
      for (let i = 0; i < 3; i++) await t.round(6 * MIN);
      bad = false;
      if (gone) t.store.saveDevices([]);
      for (let i = 0; i < 4; i++) await t.round(6 * MIN);
      expect([how, gone, t.posts().length, t.store.talk.read().entries.length, t.word(m.message.nonce), t.w.entries.length]).toEqual([how, gone, 1, 1, undefined, 0]);
    }
  });
  test("a message home can save nothing of for an hour stays in the queue, and goes once after that, not too late", async () => {
    for (const begins of [false, true]) {
      const t = await make(), d = await device();
      t.pin(d);
      const m = t.push(await t.message(d, "Nothing holds."));
      t.h.fails = (_n, f, x) => f === "talk" && x.entries.length > 0 || f === "state" && Object.keys({ ...(begins ? {} : x.posting), ...x.stuck }).length > 0;
      for (let i = 0; i < 12; i++) await t.round(6 * MIN);
      expect([begins, t.word(m.message.nonce), t.posts().length, t.w.entries.length]).toEqual([begins, undefined, begins ? 1 : 0, 1]);
      t.h.fails = () => false;
      for (let i = 0; i < 2; i++) await t.round(6 * MIN);
      expect([begins, t.word(m.message.nonce), t.posts().length, t.store.talk.read().entries.length, t.w.entries.length]).toEqual([begins, undefined, 1, 1, 0]);
    }
  });
  test("an answer given back whose save threw after it took its place is pressed again, not refused", async () => {
    const t = await make(), d = await device(), card = await t.ask(), link = (t.site as any).d.link, tap = link.siteTap, save = t.store.saveState;
    t.pin(d);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    link.siteTap = async () => { t.store.saveState = (s) => { save(s); t.store.saveState = save; throw enospc(); }; return { state: "refused", why: "busy", retry: true }; };
    await t.round();
    link.siteTap = tap;
    expect([t.word(a.nonce), t.w.entries.length]).toEqual([undefined, 0]);
    await t.round(MIN);
    expect([t.word(a.nonce)?.state, answered(t, card)]).toEqual(["applied", true]);
  });
  test("more answers than his site lists while it can't be written: none of their words is lost, and the rest wait", async () => {
    const t = await make(), d = await device(), all: string[] = [];
    t.pin(d);
    failing(t, "site", () => true);
    for (let i = 0; i < 70; i++) all.push(t.push(await t.message(d, `Number ${i}.`, t.r.t.now + 20 * MIN)).message.nonce);
    for (const ms of [0, 6 * MIN, 1000]) await t.round(ms);
    expect([t.site.health().ok, t.w.entries.length > 20]).toEqual([false, true]);
    t.h.fails = () => false;
    for (let i = 0; i < 4; i++) await t.round(1000);
    expect([all.filter((n) => !t.h.words.has(n)).length, t.w.entries.length, t.site.health().ok]).toEqual([0, 0, true]);
  });
  test("a poll that throws on a full disk is one that failed, not one that ends the loop", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    t.push(await t.plain(d, t.ans(d, await t.ask())));
    failing(t, "state", () => true);
    for (let i = 0; i < 13; i++) { t.r.later(6 * MIN); await t.site.tick(); }
    expect([t.site.health().ok, t.w.entries.length, t.h.alarms]).toEqual([false, 1, ["for 10 minutes now"]]);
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
  test("Cain's reply taken while site-state.json can't be read is in it as soon as it reads", async () => {
    const t = await make(), read = t.store.state.bind(t.store), his = [{ tool: "reply", ids: ["7"], reply_to: "6", since: t.r.t.now }];
    t.store.saveState({ ...read(), handoffs: his });
    t.begin();
    t.store.state = () => { throw new Unread("site-state.json can't be read"); };
    (t.site as any).hold({ tool: "reply", ids: ["9"], reply_to: "8" });
    t.store.state = read;
    (t.site as any).handoffs();
    expect(read().handoffs?.map((x) => x.ids[0])).toEqual(["7", "9"]);
    expect(t.h.logs.filter((l) => l.includes("a stop now would lose them")).length).toBe(1);
  });
  test("the list of his devices lost: he is told once, and what another device sent isn't done once one is added", async () => {
    const t = await make(), d = await device(), e = await device(), card = await t.ask();
    t.pin(d); t.pin(e);
    writeFileSync(t.store.devicesPath, "{cut");
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    const m = t.push(await t.message(d, "Still there?"));
    for (const ms of [0, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect([t.w.entries.length, t.word(a.nonce), t.h.alarms.length]).toEqual([2, undefined, 1]);
    const said = Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", t.h.kinds[0], t.h.alarms[0]]).stdout.toString();
    expect(said).toContain("Your site no longer knows your devices");
    expect(said).toContain("What you sent waits here, so don't send it again yet: add that device again from your site, and it then shows what went in.");
    t.push(await t.enroll(e));
    await t.round(1000);
    await tapOnce(t, 0)();
    for (const ms of [1000, 1000]) await t.round(ms);
    expect([t.word(a.nonce), t.word(m.message.nonce), t.posts().length, answered(t, card), t.w.entries.length, t.h.kinds, t.h.alarms[1]]).toEqual([undefined, undefined, 0, false, 0, ["site-devices", "site-devices"], LOST_HIM["site-devices"]] as any);
  });
  test("the list of his devices lost, and the device added again while what it sent waits: it goes in, and he is never told to send it again", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d);
    writeFileSync(t.store.devicesPath, "{cut");
    await t.round();
    t.push(await t.enroll(d));
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    for (const ms of [1000, 9 * MIN]) await t.round(ms);
    (t.site as any).failed("held", "site-devices");       // the alarm is up by then
    (t.site as any).failingSince -= 11 * MIN; (t.site as any).failed("held", "site-devices");
    await tapOnce(t, 0)();
    await t.round(1000);
    expect([t.word(a.nonce)?.state, answered(t, card), t.h.alarms, [...t.h.up], t.store.state().warned?.["site-devices"]]).toEqual(["applied", true, [LOST_HELD], [], undefined] as any);
  });
  test("the list of his devices lost while a message waits for another try: one that is in his DM is finished as posted, and one that isn't is said so", async () => {
    for (const [how, why] of [["ok", undefined], ["lost", undefined], ["no", SITE_WHYS.undelivered]] as const) {
      const t = await make(), d = await device(), e = await device();
      t.pin(d);
      const m = t.push(await t.message(d, "Call the plumber."));
      if (how === "lost") t.r.lose.posts = 1;
      t.r.spy.onCall = (method, p) => { if (how === "no" && method === "POST" && p === `/channels/${DM}/messages`) throw new Error("discord 403: Missing Access"); };
      failing(t, "talk", () => true);
      await t.round();
      t.h.fails = () => false; t.r.spy.onCall = undefined as any;
      writeFileSync(t.store.devicesPath, "{cut");
      t.push(await t.enroll(e));
      await t.round(1000);
      await tapOnce(t, 0)();
      for (const ms of [6 * MIN, 6 * MIN]) await t.round(ms);
      expect([t.word(m.message.nonce)?.why, t.posts().length, t.store.talk.read().entries.length, t.store.state().stuck ?? {}]).toEqual([why, how === "no" ? 0 : 1, how === "no" ? 0 : 1, {}] as any);
    }
  });
  test("the list lost, and a set-up's card that can't be posted, or whose reply is lost: it is up within a minute, and ends it", async () => {
    for (const how of ["no", "lost"]) {
      const t = await make(), d = await device(), e = await device(), up = () => (Object.values(t.r.posted) as any[]).filter((m) => String(m.content).startsWith("Add Safari")).length;
      t.pin(d);
      writeFileSync(t.store.devicesPath, "{cut");
      t.push(await t.enroll(e));
      if (how === "lost") t.r.lose.posts = 1; else t.r.failing.add("POST /channels/");
      await t.round(1000);
      t.r.failing.clear();
      for (let i = 0; i < 6; i++) await t.round(10_000);
      expect([how, up(), t.store.devicesLost()]).toEqual([how, 1, true]);
      await tapOnce(t, 0)();
      await t.round(1000);
      expect([how, up(), t.store.devices().map((x) => x.id), t.w.entries.length]).toEqual([how, 1, [e.id], 0]);
    }
  });
  test("the list lost, what waits apart from a device on it stays as it is, and is settled once a device is added", async () => {
    const t = await make(), d = await device(), e = await device();
    t.pin(d);
    t.r.failing.add("POST /channels/");
    const m = t.push(await t.message(d, "Call the plumber."));
    await t.round();
    t.r.failing.clear();
    writeFileSync(t.store.devicesPath, "{cut");
    for (let i = 0; i < 4; i++) await t.round(MIN);
    expect([t.word(m.message.nonce), Object.keys(t.store.state().stuck ?? {}).length]).toEqual([undefined, 1]);
    await lose(t, e);
    await t.round(6 * MIN);
    expect([t.word(m.message.nonce)?.why, t.posts().length, t.store.state().stuck]).toEqual([SITE_WHYS.undelivered, 0, {}] as any);
  });
  test("a message that arrived while home couldn't save what its site reads isn't too old once it can", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    let bad = true;
    t.store.overdueLive = () => { if (bad) throw enospc(); return false; };
    const m = t.push(await t.message(d, "Call the plumber."));
    for (const ms of [0, 5 * MIN, 5 * MIN, 5 * MIN]) await t.round(ms);
    bad = false;
    await t.round(1000);
    expect([t.word(m.message.nonce), t.posts().length]).toEqual([undefined, 1]);
  });
  // Review of the list of devices.
  const lose = async (t: T, e: Dev) => { t.push(await t.enroll(e)); await t.round(1000); await tapOnce(t, 0)(); };
  test("something copied from a device no longer on the list takes nothing from what that device sends once it is added again", async () => {
    const t = await make(), d = await device(), e = await device(), card = await t.ask();
    t.pin(d); t.pin(e);
    writeFileSync(t.store.devicesPath, "{cut");
    await t.round();
    await lose(t, e);
    const a = t.ans(d, card), forged = await t.plain(e, { ...a });   // his answer's number, under another's signature
    t.push(forged);
    await t.round(1000);
    expect([t.word(a.nonce)?.why, t.store.state().nonces[a.nonce]]).toEqual([undefined, undefined]);
    t.pin(d);
    t.push(await t.plain(d, a));
    await t.round(1000);
    expect([t.word(a.nonce)?.state, answered(t, card), t.store.site().answers.filter((x) => x.nonce === a.nonce).length]).toEqual(["applied", true, 1]);
  });
  test("a device he removed raises nothing, whatever it sends", async () => {
    const t = await make(), d = await device(), e = await device(), card = await t.ask();
    t.pin(d); t.pin(e);
    await t.round();
    expect(t.site.forgetAnswer(d.id).ok).toBe(true);
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    await t.round(1000);
    writeFileSync(t.store.devicesPath, "{cut");        // and the list lost after it changes nothing for that one
    await t.round(1000);
    await lose(t, e);
    const b = t.ans(d, card);
    t.push(await t.plain(d, b));
    await t.round(1000);
    expect([t.word(a.nonce), t.word(b.nonce), t.w.entries.length, answered(t, card), t.h.alarms]).toEqual([undefined, undefined, 0, false, []]);
  });
  test("whatever comes from devices that aren't added after the list was lost: one warning, kept before any of it is let go, and nothing he was told gives way", async () => {
    const t = await make(), d = await device(), e = await device(), card = await t.ask();
    t.pin(d); t.pin(e);
    const told = Array.from({ length: 50 }, () => ({ nonce: nonce(), state: "applied" as const, why: null }));
    await t.round();
    t.store.saveSite({ ...t.store.site(), answers: told });
    writeFileSync(t.store.devicesPath, "{cut");
    await t.round();
    await lose(t, e);
    await t.round(1000);
    expect([t.w.entries.length, t.h.alarms]).toEqual([0, []]);
    const sent: string[] = [], three = [t.ans(d, card), t.ans(d, card), t.ans(d, card)], batch = { v: 1, purpose: "heycain-answers", device: d.id, answers: three } as any;
    t.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    sent.push(...three.map((a) => a.nonce));
    for (let i = 0; i < 14; i++) { const x = await device(); const m = t.push(await t.message(x, "Hello.")); sent.push(m.message.nonce); }
    let full = true;
    t.h.fails = (_n, file, what) => full && file === "state" && !!what.warned;
    await t.round(1000);
    expect([t.w.entries.length, t.h.kinds]).toEqual([15, ["site-devices"]]);   // it couldn't be kept: all still there
    full = false;
    await t.round(31_000);
    const on = t.store.site().answers.map((a) => a.nonce);
    expect([t.w.entries.length, t.h.kinds.length, on.filter((n) => sent.includes(n)), told.filter((a) => on.includes(a.nonce)).length]).toEqual([0, 1, [], 49]);   // one made room for the set-up
    t.h.over.length = 0;                             // what the run's first look cleared, in case it stood from before
    t.begin();                                       // after a restart it is said again: notice.sh says the same only once
    await t.round(1000);
    expect([t.h.kinds, t.h.over.filter((k) => k === "site-devices")]).toEqual([["site-devices", "site-devices"], []]);
    await t.round(25 * 60 * MIN);
    expect([t.h.kinds.length, t.h.over.filter((k) => k === "site-devices"), t.store.state().warned]).toEqual([2, ["site-devices"], {}]);
  });
  // The warning about his devices up, a device that isn't added the cause of it.
  const warned = async () => {
    const t = await make(), e = await device(), x = await device();
    t.pin(await device());
    writeFileSync(t.store.devicesPath, "{cut");
    await t.round();
    await lose(t, e);
    await t.round(1000);
    t.push(await t.message(x, "Hello."));
    await t.round(1000);
    expect([t.w.entries.length, t.h.kinds]).toEqual([0, ["site-devices"]]);
    t.h.over.length = 0;
    return { t, x, over: () => t.h.over.filter((k) => k === "site-devices").length };
  };
  test("the warning's day is over and the save of that fails once, as another message from such a device comes: it is said again", async () => {
    const { t, x, over } = await warned();
    let once = true;
    t.h.fails = (_n, file, what) => { const f = once && file === "state" && !!what.warned && !("site-devices" in what.warned); if (f) once = false; return f; };
    await t.round(25 * 60 * MIN);
    t.push(await t.message(x, "Hello again."));
    await t.round(31_000);
    expect([once, over(), t.w.entries.length, t.h.kinds, "site-devices" in t.store.state().warned!]).toEqual([false, 1, 0, ["site-devices", "site-devices"], true]);
  });
  test("two such messages nine minutes apart: the warning stands a day after the second", async () => {
    const { t, x, over } = await warned();
    t.push(await t.message(x, "Hello again."));
    await t.round(9 * MIN);
    await t.round(24 * 60 * MIN - 1000);
    expect([t.w.entries.length, over(), t.h.kinds.length]).toEqual([0, 0, 1]);
    await t.round(1000);
    expect(over()).toBe(1);
  });
  // The App's own way to raise and clear one (capfiles.ts), which waits for notice.sh to end: here one that is slow to clear.
  test("the warning's day is over in the very poll that finds another such message: it is said again and isn't cleared", async () => {
    const { t, x } = await warned(), said = join(t.dir, "said"), notice = join(t.dir, "notice.sh");
    writeFileSync(notice, `#!/bin/bash\n[ "$1" != clear ] || sleep 1\nprintf '%s %s\\n' "$1" "$2" >> "$(dirname "$0")/said"\n`, { mode: 0o755 });
    const spawn = Bun.spawnSync;
    (Bun as any).spawnSync = (c: string[], o: any) => spawn([...c.slice(0, 4), "bash", ...c.slice(4).map((w) => w === NOTICE ? notice : w)], o);
    try {
      t.h.say = { alarm: (c, kind) => raiseAlarm(c, () => {}, kind), clear: (kind) => clearAlarm(() => {}, kind.replace("-", "")) };
      t.push(await t.message(x, "Hello again."));
      t.begin();
      await t.round(25 * 60 * MIN);
      expect(t.store.state().warned!["site-devices"]).toBe(t.r.t.now);
    } finally { (Bun as any).spawnSync = spawn; }
    expect([t.w.entries.length, readFileSync(said, "utf8").trim().split("\n").filter((l) => !l.endsWith("siteanswers"))]).toEqual([0, ["tell site-devices"]]);
  });
  test("a day on, with what such a device sent still waiting in the queue: the warning stands until all of it was looked at", async () => {
    const { t, x, over } = await warned();
    const first = t.push(await t.message(x, "Hello again.")), settle = (t.site as any).settle.bind(t.site);
    t.begin();
    let held = true;
    (t.site as any).settle = async (e: any) => { if (held) throw new Error("full"); await settle(e); };
    await t.round(25 * 60 * MIN);
    expect([over(), t.w.entries.length, !!first]).toEqual([0, 1, true]);
    held = false;
    (t.site as any).settle = settle;
    await t.round(1000);
    expect([over(), t.h.up.has("site-devices"), t.w.entries.length]).toEqual([0, true, 0]);
  });
  test("what home kept is damaged while that warning stands: it is still cleared, after a day or at the next start", async () => {
    for (const restart of [false, true]) {
      const { t, over } = await warned();
      writeFileSync(t.store.statePath, "{cut");
      if (restart) t.begin();
      await t.round(1000);
      await t.round(1000);
      expect(over()).toBe(restart ? 1 : 0);
      await t.round(25 * 60 * MIN);
      expect([over(), t.store.state().warned?.["site-devices"]]).toEqual([1, undefined]);
    }
  });
  test("each warning fits what notice.sh shows of one", () => {
    for (const s of [LOST_HELD, ...Object.values(LOST_HIM)]) expect(s.length).toBeLessThanOrEqual(160);
  });
  test("a list of devices that is gone, with nothing left beside it, is a lost one: what comes waits, he is told, and a start with no folder is not", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d);
    await t.round();
    rmSync(t.store.devicesPath);
    t.push(await t.plain(d, t.ans(d, card)));
    for (const ms of [0, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect([t.w.entries.length, t.h.alarms.length, t.h.alarms[0]?.includes("the list of your devices was lost")]).toEqual([1, 1, true]);
    const none = new SiteStore(join(t.dir, "not-there"), () => {});
    expect([none.devicesDamaged(), none.devices()]).toEqual([false, []]);
  });
  test("the list lost while he is already told of something else: he is told that too, once", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    t.pin(d);
    await t.round();
    t.w.down = true;
    for (const ms of [0, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect(t.h.alarms.length).toBe(1);
    t.w.down = false;
    writeFileSync(t.store.devicesPath, "{cut");
    t.push(await t.plain(d, t.ans(d, card)));
    for (const ms of [1000, 11 * MIN, 11 * MIN]) await t.round(ms);
    expect([t.h.alarms.length, t.h.alarms[1]?.includes("the list of your devices was lost")]).toEqual([2, true]);
  });
  test("a set-up whose card's reply was lost: it is found in his DM, and there is one card, which works", async () => {
    const t = await make(), d = await device(), e = t.push(await t.enroll(d));
    t.r.lose.posts = 1;
    await t.round();
    t.begin();
    for (const ms of [1000, 31_000, 1000]) await t.round(ms);
    expect([t.cards().length, t.word(e.enroll.nonce)]).toEqual([1, undefined]);
    await tapOnce(t, 0)();
    await t.round(1000);
    expect([t.word(e.enroll.nonce)?.state, t.store.devices().map((x) => x.id)]).toEqual(["applied", [d.id]]);
  });
  test("a set-up whose question can't be looked for in his DM: no second one, and it ends in words of its own", async () => {
    const t = await make(), d = await device(), e = t.push(await t.enroll(d)), path = `/channels/${DM}/messages`;
    t.r.lose.posts = 1;
    t.r.spy.onCall = (method, p) => { if (method === "GET" && p.startsWith(`${path}?`)) throw new Error("discord 500: unavailable"); };
    for (const ms of [0, 1000, 31_000, ...Array(6).fill(6 * MIN)]) await t.round(ms);
    expect([t.cards().length, t.word(e.enroll.nonce)?.why, t.store.state().enroll]).toEqual([1, SITE_WHYS.unasked, undefined] as any);
  });
  test("a waiting message that can't be written off holds up neither the next one nor the alarm", async () => {
    const t = await make(), d = await device(), now = t.r.t.now;
    t.pin(d);
    const envs = [await t.message(d, "One."), await t.message(d, "Two.")], keys = ["k1", "k2"];
    t.store.saveState({ ...t.store.state(), stuck: Object.fromEntries(envs.map((env, i) => [keys[i], { env, seq: 1, first: now, tries: 8, next: now, why: "" }])) } as any);
    failing(t, "state", () => true);
    for (const ms of [0, 11 * MIN]) await t.round(ms);
    expect([t.h.logs.filter((l) => l.includes("couldn't try what waits")).length, t.h.alarms.length > 0]).toEqual([4, true]);
    t.h.fails = () => false;
    await t.round(1000);
    expect([t.store.state().stuck, envs.map((x) => t.word(x.message.nonce)?.why)]).toEqual([{}, ["Too late", "Too late"]] as any);          // neither was ever posted
  });
});
