// What he sends from his site ends once, whatever write fails on the way (link/site.ts, "The one rule"). A loop fails each
// write of the link's files in turn, once or for a while, for every kind of entry, with the clock moving past every limit
// meanwhile; then the disk works again. An end is one of three: it went in, it did not, or it can't be told (UNSURE), which
// alone may be followed by one of the others. That it did not is said only where its press never began. A fake Worker queue, fake keys and the link rig; no real token or key is read.
import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Answer, bytesOf, DEVICE_LAPSE_MS, deviceIdOf, type Enroll, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { boxBytes, makeBoxPair, messageBytes, rawOf, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { ENROLL_PREFIX } from "../rootfs/opt/cain/link/core";
import { revOf, SiteAnswers, SiteStore, Unread } from "../rootfs/opt/cain/link/site";
import { MIN, PR, rig, SHA1 } from "./link-rig";

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const nonce = () => randomBytes(16).toString("hex");
const ENFORCED_MS = 3 * MIN;
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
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
  const r = rig({ extra: { siteEnroll: (id: string, yes: boolean, nonce?: string) => hold.site!.enrollAnswer(id, yes, nonce), siteSettled: (x: any) => hold.site.settled(x),
    talkSent: (n: any) => hold.site.captured(n), siteSaid: (id: string) => hold.site.saidOnSite(id), siteRetryMs: 1, ...(press ? { press } : {}) } });
  const dir = mkdtempSync(join(tmpdir(), "cain-once-")), talkIn = join(dir, "site-talk", "in");
  made.push(dir);
  const store = new SiteStore(dir, () => {});
  const w = { entries: [] as any[], seq: 0, down: false };
  const h = { n: 0, fails: (_n: number, _file: string, _what?: any): boolean => false, logs: [] as string[], alarms: [] as string[],
    done: [] as string[],                   // the files written
    words: new Map<string, string[]>() };   // words: every end his site was ever told, by nonce
  // Discord, as his DM has it: the same nonce again within ENFORCED_MS is the message already there, and after that a new
  // one. `how` says how each asking goes, the last one on and on: taken, taken with its reply lost, or a plain no.
  const sent: { n: string; at: number; p: any }[] = [], dm = { how: ["ok"] as ("ok" | "lost" | "no")[], wait: async () => {} };   // wait: what else home does before Discord replies
  const posts = () => sent;
  const siteTalk = async (text: string, n: string) => {
    const how = dm.how.length > 1 ? dm.how.shift()! : dm.how[0];
    await dm.wait();
    if (how === "no") throw new Error("discord 403: Missing Access");
    let x = sent.find((y) => y.n === n && r.t.now - y.at < ENFORCED_MS);
    if (!x) sent.push(x = { n, at: r.t.now, p: await r.link.siteTalk(text, n) });
    if (how === "lost") throw new Error("the connection was closed");
    return x.p;
  };
  const disk = (file: string, what: unknown, put: () => void) => {
    if (h.fails(h.n++, file, what)) throw enospc();
    put();
    h.done.push(file);
  };
  // The link's own record, as it stands when it is read: a save that throws leaves what was there.
  const keep = (r.link as any).d.save;
  (r.link as any).d.save = (s: any) => disk("link", s, () => keep(s));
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
  const begin = () => (hold.site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e),
      siteTalk, siteWords: (id) => r.link.siteWords(id) },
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
    r, dir, store, w, h, dm, posts, begin, get site() { return hold.site; },
    push: (body: unknown) => { w.seq = Math.max(w.seq + 1, r.t.now); w.entries.push({ seq: w.seq, received: iso(r.t.now), body }); return body as any; },
    pin: (d: Dev, over: Record<string, unknown> = {}) => writeFileSync(store.devicesPath, JSON.stringify([...store.devices(), { id: d.id, label: "Safari on iPhone",
      device_key: d.b64, passkey: { id: "cred", key: "spki" }, count: 0, added: r.t.now, last_used: r.t.now, ...over }])),
    ship: async () => ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message as string,
    ask: async () => ((await r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" })) as any).message as string,
    calendar: async () => r.link.show(await r.link.addCard({ text: "Move the dentist to 3 PM?", kind: "card", ordinary: ["k:c:a1", "k:c:d1"],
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
// What he does with the set-up's card, once it is up. Only ever once.
const tapOnce = (t: T, which: 0 | 1) => { let done = false; return async () => {
  const id = t.r.state() && Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll && !m.outcome)?.[0];
  if (done || !id) return;
  done = true;
  await t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), t.r.ids(id)[which]).catch((e) => { if (e.code !== "ENOSPC") throw e; });   // main.ts logs it
}; };

// Each kind: what is sent, what he does between polls, and what must hold at the end.
interface Kind { press?: () => (b: any) => Promise<any>; begin: (t: T) => Promise<{ each?: () => Promise<void>; holds: (lost?: boolean) => void }> }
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
    return { holds: () => answers.forEach((a, i) => same(t, a.nonce, cards[i])) };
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
for (const [how, which] of [["added", 0], ["answered No", 1], ["never answered", null]] as const) KINDS[`a set-up ${how}`] = { begin: async (t) => {
  const d = await device(), e = t.push(await t.enroll(d));
  return { each: which === null ? undefined : tapOnce(t, which), holds: (lost) => {
    const word = one(t, e.enroll.nonce), on = t.store.devices().some((x) => x.id === d.id), lines = Object.values(t.r.state().messages).filter((m: any) => m.enroll).length;
    // One that was added and whose list was lost after: either word is true, and the alarm says to add it again.
    expect([t.cards().length <= 1, lines <= 1, lost ? on : word === "applied", t.store.state().enroll, t.store.site().pending, t.store.site().devices.length]).toEqual([true, true, on, undefined, null, (on ? 1 : 0) + (lost ? 1 : 0)]);
  } };
} };

// The waits between polls while the disk is bad, and after it works again.
const SHORT = [0, 1000, 31_000], LONG = [0, 1000, 31_000, 6 * MIN, 6 * MIN, 20 * MIN, 20 * MIN, 20 * MIN], AFTER = [1000, 31_000, ...Array(4).fill(6 * MIN), 65 * MIN];
async function through(kind: Kind, fails: (n: number, file: string) => boolean, o: { waits?: number[]; restart?: boolean } = {}) {
  const t = await make(kind.press?.());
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
    expect([...clean.t.h.words.values()].flat()).not.toContain(UNSURE);
    let wrote = 0;
    await through(kind, (n) => { wrote = n + 1; return false; });
    expect(wrote).toBeGreaterThan(1);
    const bad: string[] = [];
    for (let i = 0; i < wrote + 2; i++) for (const [how, fails, waits, restart] of [
      ["once", (n: number) => n === i, SHORT, false], ["once, with a restart after", (n: number) => n === i, [0], true], ["for a minute", (n: number) => n >= i, SHORT, false], ["for over an hour", (n: number) => n >= i, LONG, false]] as const) {
      const { t, k } = await through(kind, fails, { restart, waits: [...waits] });
      try {
        k.holds();
        for (const [n, l] of t.h.words) if (l.length > 1 && (l.length > 2 || l[0] !== UNSURE)) throw new Error(`${n} ended as ${l}`);
        expect([t.w.entries.length, t.store.state().stuck ?? {}]).toEqual([0, {}]);
      } catch (e) { bad.push(`write ${i} ${how}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 300)}`); }
    }
    expect(bad).toEqual([]);
  }, 300_000);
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
        expect([t.w.entries.length, t.store.state().stuck ?? {}]).toEqual([0, {}]);
      } catch (e) { bad.push(`${how}: ${String((e as Error).message).replace(/\s+/g, " ").slice(0, 300)}`); }
    }
    expect(bad).toEqual([]);
  }, 120_000);
});

// Apart from the loop above: whatever fails or stops, and whatever Discord did, what he is told is never against it.
// No word: his message is in Discord. Any word but "can't tell": it isn't there.
const marked = (s: any) => Object.keys(s.posting ?? {}).length > 0;
const TOLD = "Home can't tell if it went in. Check Discord before you answer again.";
const DISCORD: Record<string, ("ok" | "lost" | "no")[]> = { "takes it": ["ok"], "takes it and its reply is lost": ["lost"], "says no": ["no"],
  "takes it with its reply lost, then says no": ["lost", "no"], "says no, then takes it with its reply lost": ["no", "lost"] };
const BAD = [0, 1000, 31_000, 6 * MIN, 20 * MIN, 20 * MIN, 20 * MIN], GOOD = [1000, 31_000, ...Array(8).fill(6 * MIN)];
describe("a message, stopped or failed at each write in turn: what he is told is never against what Discord got", () => {
  for (const [what, how] of Object.entries(DISCORD)) test(`Discord ${what}`, async () => {
    const run = async (fails: (n: number, file: string, what?: any) => boolean, stops: (round: number) => boolean) => {
      const t = await make(), d = await device();
      t.pin(d);
      const m = t.push(await t.message(d, "Call the plumber."));
      t.dm.how = [...how];
      let worst = 0;
      const look = () => {
        const w = t.word(m.message.nonce), n = t.posts().length;
        if (w && (w.state === "applied" || (w.why !== TOLD && n))) throw new Error(`told "${w.why}" with ${n} in Discord`);
        worst = Math.max(worst, t.h.words.get(m.message.nonce)?.length ?? 0);
      };
      t.h.n = 0; t.h.fails = fails;
      let round = 0;
      for (const ms of BAD) { await t.round(ms); look(); if (stops(round++)) t.begin(); }
      const wrote = t.h.n;
      t.h.fails = () => false;
      for (const ms of GOOD) { await t.round(ms); look(); if (stops(round++)) t.begin(); }
      const w = t.word(m.message.nonce), left = Object.values(t.store.state().stuck ?? {}).length;
      if (!w && !t.posts().length) throw new Error("no word, and nothing in Discord");
      if (worst > 1 || t.w.entries.length || left) throw new Error(`${worst} words, ${t.w.entries.length} in the queue, ${left} waiting`);
      return { wrote, why: w?.why ?? null };
    };
    const clean = await run(() => false, () => false);
    expect(clean.why).toBe(what === "takes it" ? null : what === "says no" ? "Couldn't be delivered" : TOLD);
    const bad: string[] = [], first = (r: number) => r === 0, each = () => true, never = () => false;
    for (let i = 0; i < Math.min(clean.wrote, 8) + 1; i++) for (const [name, fails, stops] of [
      ["fails, and it stops at every poll", (n: number) => n === i, each], ["and all after fail, and it stops", (n: number) => n >= i, first],
      ["and all after fail, and it stops at every poll", (n: number) => n >= i, each],
      ["and every later save of the state fails, and it stops", (n: number, f: string) => n === i || (n > i && f === "state"), first],
      ["and every later save with its mark fails, and it stops", (n: number, f: string, s: any) => n === i || (n > i && f === "state" && marked(s)), first],
      ["and every save of his talk fails, and it stops", (n: number, f: string) => n === i || f === "talk", first],
      ["and all after fail", (n: number) => n >= i, never], ["fails, and it stops", (n: number) => n === i, first]] as const)
      if (what === "takes it" || (name !== "and all after fail" && name !== "fails, and it stops" && !/his talk|its mark/.test(name)))
      try { await run(fails, stops); } catch (e) { bad.push(`write ${i} ${name}: ${String((e as Error).message).slice(0, 200)}`); }
    expect(bad).toEqual([]);
  }, 300_000);
});

// The same for a set-up, apart from the loop above: what his site and its card say is never against the list of his devices.
describe("a set-up, stopped or failed at each write in turn: what he is told is never against the list of his devices", () => {
  for (const [what, which] of [["he taps Add it", 0], ["he taps No", 1], ["he never taps", null]] as const) test(what, async () => {
    const run = async (fails: (n: number, file: string) => boolean, stops: (round: number) => boolean) => {
      const t = await make(), d = await device(), e = t.push(await t.enroll(d));
      const on = () => t.store.devices().some((x) => x.id === d.id), lines = () => t.cards().length;
      const look = () => {
        const w = t.word(e.enroll.nonce), ends = t.h.words.get(e.enroll.nonce)?.length ?? 0;
        if (w && (w.state === "applied") !== on()) throw new Error(`his site says ${w.state}, "${w.why}", and the device is ${on() ? "on" : "not on"} the list`);
        for (const [id, m] of Object.entries(t.r.state().messages) as [string, any][]) if (m.enroll && m.outcome) {
          const said = String(t.r.msg(id).content);
          if (said.includes("Added:") !== on()) throw new Error(`its card says "${said.slice(-80)}", and the device is ${on() ? "on" : "not on"} the list`);
        }
        if (ends > 1 || lines() > 1) throw new Error(`${ends} ends, ${lines()} cards`);
      };
      const tap = async () => {
        const id = Object.entries(t.r.state().messages).find(([, m]: any) => m.enroll && !m.outcome)?.[0];
        // One the link can't note leaves the card up, so he taps again after the next poll.
        if (id && which !== null) await t.r.tap(JSON.parse(JSON.stringify(t.r.msg(id))), t.r.ids(id)[which]).catch((e: any) => { if (e.code !== "ENOSPC") throw e; });
      };
      t.h.n = 0; t.h.fails = fails;
      let round = 0, wrote = 0;
      for (const ms of [...BAD, ...GOOD]) {
        if (round === BAD.length) { wrote = t.h.n; t.h.fails = () => false; }
        await t.round(ms); look();
        if (stops(round)) t.begin();                  // before his tap, and after it
        await tap(); look();
        if (stops(round++)) t.begin();
      }
      const w = t.word(e.enroll.nonce);
      if (!w || t.store.state().enroll || t.store.site().pending || t.w.entries.length) throw new Error(`no end: ${JSON.stringify([w, t.store.state().enroll, t.store.site().pending, t.w.entries.length])}`);
      return { wrote, state: w.state };
    };
    const clean = await run(() => false, () => false);
    expect(clean.state).toBe(which === 0 ? "applied" : which === 1 ? "refused" : "expired");
    const bad: string[] = [], first = (r: number) => r === 0, each = () => true, never = () => false;
    for (let i = 0; i < Math.min(clean.wrote, 10) + 1; i++) for (const [name, fails, stops] of [
      ["fails", (n: number) => n === i, never], ["fails, and it stops", (n: number) => n === i, first], ["fails, and it stops at every poll", (n: number) => n === i, each],
      ["and all after fail", (n: number) => n >= i, never], ["and all after fail, and it stops", (n: number) => n >= i, first], ["and all after fail, and it stops at every poll", (n: number) => n >= i, each],
      ["and every later save of the state fails, and it stops", (n: number, f: string) => n === i || (n > i && f === "state"), first]] as const)
      try { await run(fails, stops); } catch (e) { bad.push(`write ${i} ${name}: ${String((e as Error).message).slice(0, 220)}`); }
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
  test("a set-up whose card went up and whose line in the link's record couldn't be saved: one card, which works", async () => {
    const t = await make(), d = await device(), save = (t.r.link as any).d.save;
    t.push(await t.enroll(d));
    let left = 3;
    (t.r.link as any).d.save = (s: any) => { if (Object.values(s.messages).some((m: any) => m.enroll) && left-- > 0) throw enospc(); save(s); };
    for (let i = 0; i < 5; i++) await t.round(1000);
    expect([t.cards().length, left < 0]).toEqual([1, true]);
    await tapOnce(t, 0)();
    await t.round(1000);
    expect([t.cards().length, t.store.devices().map((x) => x.id), t.store.site().pending]).toEqual([1, [d.id], null]);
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
  test("a set-up let go after an hour of failed writes is refused in words", async () => {
    const { t, n } = await setUp(), save = t.store.saveState;
    t.store.saveState = (s) => { if (s.enroll) throw enospc(); save(s); };
    for (const ms of [0, 5 * MIN]) await t.round(ms);
    const front = (t.site as any).front;
    front.at -= 61 * MIN;
    await t.round(1000);
    expect([t.word(n), t.w.entries.length, t.cards().length]).toEqual([{ nonce: n, state: "refused", why: "Not applied" }, 0, 0] as any);
  });
  test("a lost list and a clock at home that is behind: what waited is still refused in words", async () => {
    const t = await make(), d = await device(), card = await t.ask();
    writeFileSync(t.store.devicesPath, "{cut");
    t.store.devices();
    t.pin(await device(), { added: t.r.t.now - 60 * MIN });
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    await t.round();
    expect(t.word(a.nonce)).toEqual({ nonce: a.nonce, state: "refused", why: "This device has to be added again" });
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
    expect([...at(), t.site.enrollAnswer(d.id, true, e.enroll.nonce).ok, ...at()]).toEqual([0, undefined, false, 0, undefined]);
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
      expect(t.r.msg(ids[0]).content).toContain("Not added: this card is out of date.");
      await tap(ids[1], 0);
      expect(t.store.devices().map((x) => [x.id, x.setup])).toEqual([[d.id, nonces[1]]]);
    }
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
  // Serious 1 of the second check, as it was found.
  test("a message Discord took, a stop, and then over an hour in which no step of it can be saved: no word says it didn't go", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    const m = t.push(await t.message(d, "Call the plumber."));
    let n = 0;
    // Its mark and that it was posted are saved, no step after that; letting it go can be.
    t.h.fails = (_n, f, s) => f === "drop" || (f === "state" && marked(s) && ++n > 2);
    await t.round();
    expect([t.posts().length, Object.values(t.store.state().posting ?? {}).map((p) => !!p.posted)]).toEqual([1, [true]]);
    t.begin();
    for (const ms of [1000, 20 * MIN, 20 * MIN, 25 * MIN, 1000]) await t.round(ms);
    expect([t.word(m.message.nonce), t.posts().length, t.w.entries.length]).toEqual([undefined, 1, 0]);
  });
  test("a plain no, then a try Discord takes while home saves something else, then a stop: no word says it didn't go", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    const m = t.push(await t.message(d, "Call the plumber."));
    t.dm.how = ["no", "ok", "no"];
    await t.round();
    expect([t.posts().length, Object.values(t.store.state().posting ?? {}).map((p) => p.no)]).toEqual([0, [true]]);
    t.dm.wait = () => t.site.settled({ nonce: nonce(), card: "1", label: "Yes", state: "applied", why: null });
    failing(t, "state", () => t.posts().length > 0);   // that it was posted isn't saved
    await t.round(31_000);
    t.begin();
    t.dm.wait = async () => {};
    t.h.fails = () => false;
    for (let i = 0; i < 12; i++) await t.round(20 * MIN);
    expect([t.word(m.message.nonce), t.posts().length, t.store.state().stuck]).toEqual([{ nonce: m.message.nonce, state: "expired", why: TOLD }, 1, {}] as any);
  });
  test("a step saved later brings the ones before it that couldn't be: after a stop it isn't posted again", async () => {
    const t = await make(), d = await device();
    t.pin(d);
    t.push(await t.message(d, "Call the plumber."));
    let n = 0;
    failing(t, "state", () => ++n === 2);             // that it was posted
    await t.round();
    t.h.fails = (_n, f) => f === "drop";
    await t.round(31_000);
    t.begin();
    t.h.fails = () => false;
    for (const ms of [10 * MIN, 10 * MIN]) await t.round(ms);
    expect([t.posts().length, t.store.state().stuck ?? {}, t.store.talk.read().entries.length]).toEqual([1, {}, 1]);
  });
  // The limit: a stop right after the post, with the save of it lost, and back only after Discord has forgotten the nonce.
  test("a stop between the post and its save, for longer than Discord knows the nonce, posts it twice and says nothing wrong", async () => {
    for (const [away, copies] of [[MIN, 1], [10 * MIN, 2]]) {
      const t = await make(), d = await device();
      t.pin(d);
      const m = t.push(await t.message(d, "Call the plumber."));
      let n = 0;
      failing(t, "state", () => ++n > 1);
      await t.round();
      t.begin();
      t.h.fails = () => false;
      for (const ms of [away, 6 * MIN]) await t.round(ms);
      expect([t.posts().length, t.word(m.message.nonce), t.w.entries.length]).toEqual([copies, undefined, 0]);
    }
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
  test("the list of his devices lost: what waited from another device is refused in words once one is added", async () => {
    const t = await make(), d = await device(), e = await device(), card = await t.ask();
    t.pin(d); t.pin(e);
    writeFileSync(t.store.devicesPath, "{cut");
    const a = t.ans(d, card);
    t.push(await t.plain(d, a));
    const m = t.push(await t.message(d, "Still there?"));
    for (const ms of [0, 6 * MIN, 6 * MIN]) await t.round(ms);
    expect([t.w.entries.length, t.word(a.nonce), t.h.alarms.length]).toEqual([2, undefined, 1]);
    const said = Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", "site-answers", t.h.alarms[0]]).stdout.toString();
    expect(said).toContain("Your site no longer knows your devices");
    expect(said).toContain("add each one again from your site, then send again what you sent since.");
    t.push(await t.enroll(e));
    await t.round(1000);
    await tapOnce(t, 0)();
    for (const ms of [1000, 1000]) await t.round(ms);
    const again = { state: "refused", why: "This device has to be added again" };
    expect([t.word(a.nonce), t.word(m.message.nonce), t.posts().length, answered(t, card), t.w.entries.length])
      .toEqual([{ nonce: a.nonce, ...again }, { nonce: m.message.nonce, ...again }, 0, false, 0] as any);
  });
  test("the list of his devices lost while a message waits for another try: posted is finished as posted, and maybe posted is said so", async () => {
    for (const [how, why] of [["ok", undefined], ["lost", TOLD], ["no", "This device has to be added again"]] as const) {
      const t = await make(), d = await device(), e = await device();
      t.pin(d);
      const m = t.push(await t.message(d, "Call the plumber."));
      t.dm.how = [how];
      failing(t, "talk", () => true);
      await t.round();
      t.h.fails = () => false;
      writeFileSync(t.store.devicesPath, "{cut");
      t.push(await t.enroll(e));
      await t.round(1000);
      await tapOnce(t, 0)();
      for (const ms of [6 * MIN, 6 * MIN]) await t.round(ms);
      expect([t.word(m.message.nonce)?.why, t.posts().length, t.store.talk.read().entries.length, t.store.state().stuck ?? {}]).toEqual([why, how === "no" ? 0 : 1, how === "ok" ? 1 : 0, {}] as any);
    }
  });
  test("a waiting message that can't be written off holds up neither the next one nor the alarm", async () => {
    const t = await make(), d = await device(), now = t.r.t.now;
    t.pin(d);
    const envs = [await t.message(d, "One."), await t.message(d, "Two.")], keys = ["k1", "k2"];
    t.store.saveState({ ...t.store.state(), stuck: Object.fromEntries(envs.map((env, i) => [keys[i], { env, seq: 1, first: now, tries: 1, next: now, why: "", settled: true }])) } as any);
    failing(t, "state", () => true);
    for (const ms of [0, 11 * MIN]) await t.round(ms);
    expect([t.h.logs.filter((l) => l.includes("couldn't save how a waiting message went")).length, t.h.alarms.length > 0]).toEqual([4, true]);
    t.h.fails = () => false;
    await t.round(1000);
    expect([t.store.state().stuck, envs.map((x) => t.word(x.message.nonce)?.why)]).toEqual([{}, ["Couldn't be delivered", "Couldn't be delivered"]] as any);
  });
});
