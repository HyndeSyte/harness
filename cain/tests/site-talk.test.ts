// Cain 0.29.0: talking to Cain on the site, the Pi's side (link/site.ts settleTalk and captured, link/talk.ts, the
// seam in link/core.ts, and the broker's hand-over in discord/broker.ts and discord/site-in.ts). A fake Worker queue, fake device keys and box keys, and the link rig; no real token or key is read.
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_LAPSE_MS, deviceIdOf, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import {
  type BoxNote, boxBytes, makeBoxPair, type Message, messageBytes, openEntry, rawOf, sealMessage, talkProblem, THREAD_MAX,
} from "../rootfs/opt/cain/surface/shared/talk";
import { saysYes, SUPPRESS_NOTIFICATIONS, stableNonce } from "../rootfs/opt/cain/link/core";
import { BrokerSession, LISTEN_MS } from "../rootfs/opt/cain/discord/broker";
import { type Conn, SiteInbox } from "../rootfs/opt/cain/discord/site-in";
import { waitingOf } from "../rootfs/opt/cain/feed/core";
import { bytesOf } from "../rootfs/opt/cain/surface/shared/answer";
import { revOf } from "../rootfs/opt/cain/link/site";
import { TalkStore, talkFileProblem } from "../rootfs/opt/cain/link/talk";
import { ANSWER_WAIT_MS, envelopeDigest, TALK_RETRY_MS, TAP_KEEP_MS, TAP_NOT_SENDER, TAP_UNKNOWN, POLL_BACKOFF_MAX_MS, POLL_IDLE_MS, POLL_OPEN_MS, SiteAnswers, SiteStore, IN_DISCORD, OWED_MAX_MS, TALK_TRIES_MAX } from "../rootfs/opt/cain/link/site";
import { shownOf, signTap, TAP_WORDS } from "../rootfs/opt/cain/surface/shared/tap";
import { TALK_BYTES_MAX, talkKey, talkTag } from "../rootfs/opt/cain/link/talk";
import { BOT, DM, MIN, OWNER, rig } from "./link-rig";

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const nonce = () => randomBytes(16).toString("hex");
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

interface Dev { id: string; key: CryptoKey; b64: string; box: CryptoKeyPair; boxRaw: string }
async function device(): Promise<Dev> {
  const k = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const box = await makeBoxPair();
  return { id: await deviceIdOf(raw), key: k.privateKey, b64: toBase64(raw), box, boxRaw: await rawOf(box.publicKey) };
}

function worker(reads: string | null = "3,4,5,6,7") {
  const w = { entries: [] as any[], acks: [] as number[], reads, seq: 0, clock: 1_700_000_000_000 };
  const fetch = async (url: any, init: any) => {
    const u = new URL(String(url));
    if (u.pathname === "/answers") return Response.json(w.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), w.reads === null ? {} : { headers: { "x-surface-reads": w.reads } });
    if (u.pathname === "/answers/ack") {
      const b = JSON.parse(init.body);
      w.acks.push(b.through);
      w.entries = w.entries.filter((e) => e.seq > b.through);
      return Response.json({ ok: true });
    }
    return new Response("no", { status: 404 });
  };
  const push = (body: unknown) => {
    w.seq = Math.max(w.seq + 1, w.clock);
    w.clock += 7;
    w.entries.push({ seq: w.seq, received: new Date().toISOString(), body });
    return w.seq;
  };
  return { w, fetch, push };
}

// Cain's own reply id, as Discord would make it now.
const idAt = (at: number, n: number) => String(((BigInt(at) - 1420070400000n) << 22n) + BigInt(900 + n));

async function setup() {
  const hold: { site: SiteAnswers | null } = { site: null };
  const r = rig({ extra: { talkSent: (n: any) => hold.site!.captured(n), siteSaid: (id: string) => hold.site!.saidOnSite(id) } });
  const dir = mkdtempSync(join(tmpdir(), "cain-talk-"));
  const talkIn = join(dir, "site-talk", "in");
  const folders: string[] = [];
  const store = new SiteStore(dir);
  const q = worker();
  const logs: string[] = [];
  const alarms = { raised: [] as string[], cleared: 0, at: [] as string[] };   // at: talk.json's bytes when each was raised
  const relays: string[] = [];                                                // lines the link relayed to Cain's session
  const site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e),
      siteTalk: (text, n) => r.link.siteTalk(text, n), siteWords: (id) => r.link.siteWords(id) },
    load: () => r.state(), store, now: () => r.t.now, fetch: q.fetch as any,
    tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: (l) => { logs.push(l); },
    talkIn, folder: (d) => { folders.push(d); mkdirSync(d, { recursive: true }); },
    alarm: (cause) => { alarms.raised.push(cause); alarms.at.push(existsSync(store.talk.path) ? readFileSync(store.talk.path, "utf8") : ""); },
    clearAlarm: () => { alarms.cleared++; },
    relay: (text) => { relays.push(text); },
  });
  hold.site = site;
  store.markLive(r.t.now);
  store.markTalkLive(r.t.now);
  await site.talkRefresh();
  const inbox = store.site().talk!.inbox;
  const pin = (d: Dev, over: Record<string, unknown> = {}) => {
    store.saveDevices([...store.devices(), { id: d.id, label: "Safari on iPhone", device_key: d.b64, passkey: { id: "cred", key: "spki" },
      count: 0, added: r.t.now, last_used: r.t.now, ...over }]);
  };
  const message = async (d: Dev, text: string, o: { about?: string | null; at?: number; n?: string; to?: string; sigBy?: Dev } = {}) => {
    const m = await sealMessage(d.box, d.id, o.to ?? inbox, { about: o.about ?? null, text }, new Date(o.at ?? r.t.now).toISOString(), o.n ?? nonce());
    return { kind: "message", message: m, sig: await signWithDevice((o.sigBy ?? d).key, messageBytes(m)) };
  };
  const boxNote = async (d: Dev, o: { key?: string; at?: number; n?: string } = {}) => {
    const b: BoxNote = { v: 1, purpose: "heycain-box", device: d.id, key: o.key ?? d.boxRaw, at: new Date(o.at ?? r.t.now).toISOString(), nonce: o.n ?? nonce() };
    return { kind: "box", box: b, sig: await signWithDevice(d.key, boxBytes(b)) };
  };
  const posts = () => r.calls.filter((c) => c.method === "POST" && c.path === `/channels/${DM}/messages` && String(c.body.content).startsWith("From your site"));
  const thread = () => store.talk.read().entries;
  const drops = () => (existsSync(talkIn) ? readdirSync(talkIn).filter((n) => n.endsWith(".json")) : []);
  // What a device opens of site.json's talk now.
  const opened = async (d: Dev) => {
    const t = store.site().talk!;
    return Promise.all(t.thread.map((e) => openEntry(d.box.privateKey, t.inbox, d.id, e)));
  };
  return { r, store, q, site, logs, alarms, relays, pin, message, boxNote, posts, thread, drops, opened, inbox, talkIn, folders, dir };
}

describe("0.29.0: a message from his site, settled", () => {
  test("it goes into his DM as typed, silent, under a nonce from his message's, not remembered; dropped for the broker; kept in the thread", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    // An em dash and a code the gate would hold in Cain's words: his own words go as typed.
    const text = "Can you check the fence — and P64 too?";
    const env = await t.message(d, text);
    t.q.push(env);
    expect(await t.site.tick()).toBe(1);
    const p = t.posts();
    expect(p.length).toBe(1);
    expect(p[0].body.content).toBe(`From your site: ${text}`);
    expect(p[0].body.flags & SUPPRESS_NOTIFICATIONS).toBe(SUPPRESS_NOTIFICATIONS);
    expect(p[0].body.nonce).toBe(stableNonce("site-talk", talkKey(d.id, "message", env.message.nonce)));
    expect(p[0].body.enforce_nonce).toBe(true);
    expect(p[0].body.allowed_mentions).toEqual({ parse: [] });
    const id = t.r.last().id;
    expect(t.r.state().messages[id]).toBeUndefined();                   // never a card or notice of the link's
    expect(t.site.saidOnSite(id)).toBe(true);
    // The drop for the broker: root's file, its fields exactly, his own time.
    const tag = talkTag(d.id, "message", env.message.nonce);
    expect(t.drops()).toEqual([`${tag}.json`]);
    const drop = JSON.parse(readFileSync(join(t.talkIn, `${tag}.json`), "utf8"));
    expect(drop).toEqual({ chat_id: DM, message_id: id, user: OWNER, user_id: OWNER, ts: env.message.at, text, about: null });
    // (The rig's DM and owner ids are short stand-ins; with real snowflakes the broker's own check passes it.)
    expect(t.folders).toEqual([join(t.talkIn, ".."), t.talkIn]);         // both folders checked before the write
    // The thread: his entry, with his nonce, sealed for his device (its box key came with the message).
    expect(t.thread()).toMatchObject([{ id, from: "you", about: null, text, nonce: env.message.nonce, answered: false }]);
    expect(t.store.devices()[0]).toMatchObject({ box: d.boxRaw, box_at: Date.parse(env.message.at) });
    expect(talkProblem(t.store.site().talk)).toBeNull();
    expect(await t.opened(d)).toMatchObject([{ id, from: "you", text, nonce: env.message.nonce }]);
    // Delivered shows from the thread: nothing on the answers list.
    expect(t.store.site().answers).toEqual([]);
    expect(JSON.stringify(t.store.site())).not.toContain("fence");
    // Fast polling for 10 minutes.
    expect(t.site.interval()).toBe(POLL_OPEN_MS);
    t.r.later(11 * MIN);
    expect(t.site.interval()).toBe(POLL_IDLE_MS);
  });

  test("about an item: its title leads the DM line and the session's text, and his entry keeps it", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Is this still on?", { about: "Fence repair" }));
    await t.site.tick();
    expect(t.posts()[0].body.content).toBe("From your site, about Fence repair: Is this still on?");
    expect(t.thread()[0].about).toBe("Fence repair");
    const name = t.drops()[0];
    expect(JSON.parse(readFileSync(join(t.talkIn, name), "utf8")).about).toBe("Fence repair");
  });

  test("a bad signature, a device not added, or a nonce seen before: dropped, nothing posted, nothing listed", async () => {
    const t = await setup();
    const d = await device(), other = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Signed by another key.", { sigBy: other }));
    t.q.push(await t.message(other, "From a device never added."));
    const env = await t.message(d, "Once only.");
    t.q.push(env);
    t.q.push(env);
    await t.site.tick();
    expect(t.posts().map((c) => c.body.content)).toEqual(["From your site: Once only."]);
    expect(t.store.site().answers).toEqual([]);
    expect(t.logs.some((l) => l.includes("signature doesn't verify"))).toBe(true);
    expect(t.logs.some((l) => l.includes("isn't added"))).toBe(true);
    // Replayed later, by itself.
    t.q.push(env);
    await t.site.tick();
    expect(t.posts().length).toBe(1);
    expect(t.thread().length).toBe(1);
  });

  test("a lapsed device: too late on his site, and the device goes", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1 });
    const env = await t.message(d, "Hello?");
    t.q.push(env);
    await t.site.tick();
    expect(t.posts()).toEqual([]);
    expect(t.store.site().answers).toEqual([{ nonce: env.message.nonce, state: "expired", why: "Too late" }]);
    expect(t.store.devices()).toEqual([]);
  });

  test("its clock: more than 10 minutes behind is too late, ahead is refused; listed, nothing posted", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const old = await t.message(d, "Old.", { at: t.r.t.now - 11 * MIN });
    const ahead = await t.message(d, "Ahead.", { at: t.r.t.now + 11 * MIN });
    t.q.push(old);
    t.q.push(ahead);
    await t.site.tick();
    expect(t.posts()).toEqual([]);
    expect(t.store.site().answers).toEqual([
      { nonce: ahead.message.nonce, state: "refused", why: "Not applied" },
      { nonce: old.message.nonce, state: "expired", why: "Too late" },
    ]);
  });

  test("one that doesn't open with the Pi's inbox key is refused as couldn't be read at home; its box key isn't kept", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const elsewhere = await rawOf((await makeBoxPair()).publicKey);
    const env = await t.message(d, "Sealed for someone else.", { to: elsewhere });
    t.q.push(env);
    await t.site.tick();
    expect(t.posts()).toEqual([]);
    expect(t.store.site().answers).toEqual([{ nonce: env.message.nonce, state: "refused", why: "Couldn't be read at home" }]);
    expect(t.store.devices()[0].box).toBeUndefined();
  });

  test("his DM not taking the copy: it waits apart, the cursor moves on; the retry posts once, even past its 10 minutes", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const env = await t.message(d, "Try me.");
    const key = talkKey(d.id, "message", env.message.nonce);
    const seq = t.q.push(env);
    t.r.failing.add(`POST /channels/${DM}/messages`);
    expect(await t.site.tick()).toBe(1);
    expect(t.store.state().cursor).toBe(seq);
    expect(t.store.state().posting?.[key]).toEqual({ at: expect.any(Number), env: envelopeDigest(env as any) });
    expect(t.store.state().stuck?.[key]).toMatchObject({ seq, tries: 1 });
    t.r.failing.clear();
    t.r.later(12 * MIN);                                                // its clock check is behind it: it was taken already
    await t.site.tick();
    expect(t.posts().filter((c) => c.body.nonce === stableNonce("site-talk", key)).length).toBe(2);   // the failed try and this one
    expect(Object.values(t.r.posted).filter((m: any) => String(m.content).startsWith("From your site")).length).toBe(1);
    expect(t.store.state().posting?.[key]).toBeUndefined();
    expect(t.store.state().stuck).toEqual({});
    expect(t.thread().length).toBe(1);
  });

  test("a crash after the post: the same nonce gives back the message already made, and the thread keeps one entry", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const env = await t.message(d, "Once.");
    // The drop folder refuses once (after the post and the entry): the entry stays, the cursor doesn't move.
    let refuse = true;
    (t.site as any).d.folder = (dir: string) => { if (refuse) throw new Error("the folder isn't the App's alone"); mkdirSync(dir, { recursive: true }); };
    t.q.push(env);
    expect(await t.site.tick()).toBe(1);
    expect(t.drops()).toEqual([]);
    refuse = false;
    t.r.later(MIN);
    await t.site.tick();
    expect(Object.values(t.r.posted).filter((m: any) => String(m.content).startsWith("From your site")).length).toBe(1);
    expect(t.thread().length).toBe(1);
    expect(t.drops().length).toBe(1);
  });
});

describe("0.29.0: a device's box note", () => {
  test("its key is kept and the thread is sealed for it; only a later signed time replaces it; settled quietly", async () => {
    const t = await setup();
    const a = await device(), b = await device();
    t.pin(a);
    t.pin(b);
    t.q.push(await t.message(a, "First."));
    await t.site.tick();
    // b sees nothing yet: no key of its own on the entry.
    expect((await t.opened(b))[0]).toBeNull();
    const note = await t.boxNote(b);
    t.q.push(note);
    await t.site.tick();
    expect(t.store.devices().find((x) => x.id === b.id)).toMatchObject({ box: b.boxRaw });
    expect(await t.opened(b)).toMatchObject([{ from: "you", text: "First." }]);
    expect(t.store.site().answers).toEqual([]);
    expect(t.posts().length).toBe(1);
    // An older note with another key changes nothing; a later one replaces it.
    const other = await makeBoxPair();
    const otherRaw = await rawOf(other.publicKey);
    t.q.push(await t.boxNote(b, { key: otherRaw, at: t.r.t.now - MIN }));
    await t.site.tick();
    expect(t.store.devices().find((x) => x.id === b.id)!.box).toBe(b.boxRaw);
    t.q.push(await t.boxNote(b, { key: otherRaw, at: t.r.t.now + MIN }));
    await t.site.tick();
    expect(t.store.devices().find((x) => x.id === b.id)!.box).toBe(otherRaw);
    expect((await t.opened(b))[0]).toBeNull();                          // the old box key opens nothing now
    // A replayed box note, or one too old, settles quietly: nothing on the answers list.
    t.q.push(note);
    t.q.push(await t.boxNote(b, { at: t.r.t.now - 20 * MIN }));
    await t.site.tick();
    expect(t.store.site().answers).toEqual([]);
  });

  test("a removed device's keys leave the thread at the next write", async () => {
    const t = await setup();
    const a = await device();
    t.pin(a);
    t.q.push(await t.message(a, "Hello."));
    await t.site.tick();
    expect(Object.keys(t.store.site().talk!.thread[0].keys)).toEqual([a.id]);
    t.site.remove(a.id);
    await t.site.talkRefresh();
    expect(t.store.site().talk!.thread[0].keys).toEqual({});
  });
});

describe("0.29.0: site.json's talk", () => {
  test("an App installed ahead of the site's Worker keeps version 6: the inbox key waits for a queue answer that names version 7", async () => {
    for (const [reads, on] of [[null, false], ["3,4,5,6", false], ["3,4,5,6,7", true], ["3,4,5,6,7,8", true]] as const) {
      const r = rig();
      const dir = mkdtempSync(join(tmpdir(), "cain-talk-"));
      const store = new SiteStore(dir);
      const q = worker(reads);
      const site = new SiteAnswers({ link: { siteTap: async () => ({ state: "refused", why: null }) as any, siteNote: async () => true, enrollCard: async () => "1" },
        load: () => r.state(), store, now: () => r.t.now, fetch: q.fetch as any,
        tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: () => {} });
      await site.tick();
      await site.talkRefresh();
      expect([reads, store.live(), store.talkLive(), store.site().talk !== null, existsSync(join(dir, "talk-key"))]).toEqual([reads, true, on, on, on]);
      // The overdue promises and what is put off wait for 8 the same way (the feed reads this file).
      expect([reads, existsSync(join(dir, "overdue-live"))]).toEqual([reads, reads === "3,4,5,6,7,8"]);
      // But they stop as soon as a site that reads 8 is put back to one that doesn't, and start again after; the talk stays.
      if (!on) continue;
      for (const now of ["3,4,5,6,7,8", "3,4,5,6,7", "3,4,5,6,7,8", null]) {
        q.w.reads = now;
        await site.tick();
        expect([now, store.overdueLive(), store.talkLive()]).toEqual([now, now === "3,4,5,6,7,8", true]);
      }
    }
  });

  // Review of 0.35.8: overdue-live moves only on a queue answer whose body passed its checks.
  test("a malformed queue answer never moves overdue-live, whatever its header says or lacks; a good one does", async () => {
    const r = rig();
    const dir = mkdtempSync(join(tmpdir(), "cain-talk-"));
    const store = new SiteStore(dir);
    let reply: () => Response = () => Response.json([], { headers: { "x-surface-reads": "3,4,5,6,7" } });
    const site = new SiteAnswers({ link: { siteTap: async () => ({ state: "refused", why: null }) as any, siteNote: async () => true, enrollCard: async () => "1" },
      load: () => r.state(), store, now: () => r.t.now, fetch: (async () => reply()) as any,
      tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: () => {} });
    await site.tick();
    const bad = (headers: Record<string, string>) => [new Response("{broken", { headers }), Response.json({ entries: "none" }, { headers }), Response.json("x", { headers })];
    for (const res of bad({ "x-surface-reads": "3,4,5,6,7,8" })) { reply = () => res; await site.tick(); expect(store.overdueLive()).toBe(false); }
    reply = () => Response.json([], { headers: { "x-surface-reads": "3,4,5,6,7,8" } });
    await site.tick();
    expect(store.overdueLive()).toBe(true);
    for (const res of [...bad({}), ...bad({ "x-surface-reads": "3,4,5,6,7" })]) { reply = () => res; await site.tick(); expect(store.overdueLive()).toBe(true); }
    // A good answer with no header at all is a site that reads no version 8: it goes off.
    reply = () => Response.json([]);
    await site.tick();
    expect(store.overdueLive()).toBe(false);
  });

  test("null until the inbox key exists (made once the Worker says it reads version 7); then sealed, and stable across writes", async () => {
    const r = rig();
    const dir = mkdtempSync(join(tmpdir(), "cain-talk-"));
    const store = new SiteStore(dir);
    const site = new SiteAnswers({ link: { siteTap: async () => ({ state: "refused", why: null }) as any, siteNote: async () => true, enrollCard: async () => "1" },
      load: () => r.state(), store, now: () => r.t.now, fetch: (async () => new Response("", { status: 500 })) as any, tokens: () => null, log: () => {} });
    await site.talkRefresh();
    expect(store.site().talk).toBeNull();
    expect(existsSync(join(dir, "talk-key"))).toBe(false);
    store.markLive(r.t.now);
    await site.talkRefresh();
    expect(store.site().talk).toBeNull(); // a Worker that takes answers isn't enough: it must read version 7
    store.markTalkLive(r.t.now);
    await site.talkRefresh();
    const t1 = store.site();
    expect(t1.talk).toEqual({ inbox: expect.any(String), thread: [] });
    expect(JSON.parse(readFileSync(join(dir, "talk-key"), "utf8"))).toMatchObject({ kty: "EC", crv: "P-256" });
    // The same key from a new link (a restart).
    const again = new SiteStore(dir);
    expect((await again.talk.key(false))!.inbox).toBe(t1.talk!.inbox);
    await site.talkRefresh();
    site.refresh();
    expect(store.site().seq).toBe(t1.seq);
  });

  test("entries sealed once: refreshes and restarts don't bump seq; a new entry or a new device does", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "One."));
    await t.site.tick();
    const seq = t.store.site().seq;
    const raw = readFileSync(t.store.sitePath, "utf8");
    await t.site.talkRefresh();
    t.site.refresh();
    await t.site.talkRefresh();
    expect(t.store.site().seq).toBe(seq);
    // A restarted link reads the sealed forms kept with the thread.
    const fresh = new SiteAnswers({ ...(t.site as any).d, store: new SiteStore(t.dir) });
    await fresh.talkRefresh();
    expect(readFileSync(t.store.sitePath, "utf8")).toBe(raw);
    const e = await device();
    t.pin(e);
    t.q.push(await t.boxNote(e));
    await t.site.tick();
    expect(t.store.site().seq).toBeGreaterThan(seq);
    expect(Object.keys(t.store.site().talk!.thread[0].keys).sort()).toEqual([d.id, e.id].sort());
  });

  test("kept to its bounds: the last 40 entries, none older than 30 days, and under 128 KB sealed (the oldest go)", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Start."));
    await t.site.tick();
    const his = t.thread()[0].id;
    // Long answers of four-byte characters: 40 of them seal past 128 KB.
    const long = "\u{1F600}".repeat(2000);
    for (let i = 0; i < 45; i++) {
      t.r.later(1000);
      const id = idAt(t.r.t.now, i);
      t.r.posted[id] = { id, content: long, components: [], author: { id: BOT } };
      await t.r.link.sent({ tool: "reply", ids: [id], question: false, call: `c${i}`, reply_to: his });
      await t.site.bringOwed();
    }
    const kept = t.thread();
    expect(kept.length).toBe(46);                                       // home keeps more than his site shows
    const talk = t.store.site().talk!;
    expect(talkProblem(talk)).toBeNull();
    expect(Buffer.byteLength(JSON.stringify(talk))).toBeLessThan(TALK_BYTES_MAX);
    expect(talk.thread.length).toBeLessThan(THREAD_MAX);
    expect(talk.thread.at(-1)!.id).toBe(kept.at(-1)!.id);               // the newest stay
    // 31 days on, every entry is too old.
    t.r.later(31 * 24 * 60 * MIN);
    await t.site.talkRefresh();
    expect(t.store.site().talk!.thread).toEqual([]);
  });
});

describe("0.30.0: Cain's answers, read from Discord, join the thread", () => {
  async function talking() {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Can you look at the fence?", { about: "Fence repair" }));
    await t.site.tick();
    const his = t.thread()[0];
    return { ...t, d, his };
  }
  type T = Awaited<ReturnType<typeof talking>>;
  const settled = (t: T) => t.site.bringOwed();
  // Cain's plugin posts each part to Discord itself, then the hook tells the link only the ids.
  const reply = async (t: T, n: number, o: { reply_to?: string; text?: string; parts?: string[]; tool?: "reply" | "edit"; ids?: string[] } = {}) => {
    const ids = o.ids ?? (o.parts ?? [o.text ?? `Answer ${n}.`]).map((content, i) => {
      const id = idAt(t.r.t.now, n * 10 + i);
      t.r.posted[id] = { id, content, components: [], author: { id: BOT } };
      return id;
    });
    await t.r.link.sent({ tool: o.tool ?? "reply", ids, question: false, call: `call-${n}`, ...(o.reply_to ? { reply_to: o.reply_to } : {}) });
    await settled(t);
    return ids;
  };

  test("a reply to his site message joins word for word, and every device he added opens it; a reply to that answer joins too", async () => {
    const t = await talking();
    const ipad = await device();
    t.pin(ipad, { box: ipad.boxRaw, box_at: t.r.t.now });
    t.r.later(MIN);
    const [one] = await reply(t, 1, { reply_to: t.his.id, text: "Yes, I'll look tomorrow." });
    expect(t.thread()[1]).toMatchObject({ id: one, from: "cain", about: "Fence repair", text: "Yes, I'll look tomorrow.", nonce: null, answers: t.his.id });
    expect(t.thread()[0].answered).toBe(true);
    for (const d of [t.d, ipad]) expect(await t.opened(d)).toMatchObject([{ from: "you" }, { from: "cain", text: "Yes, I'll look tomorrow.", got: null }]);
    await reply(t, 2, { reply_to: one, text: "Also the gate." });
    expect(t.thread()[2]).toMatchObject({ text: "Also the gate.", answers: t.his.id });
    // The same note sent again (its answer lost) adds nothing.
    await reply(t, 2, { reply_to: one, ids: [t.thread()[2].id] });
    expect(t.thread().length).toBe(3);
    expect(t.drops().length).toBe(1);                                  // a reply isn't the broker's receipt
    expect(t.site.interval()).toBe(POLL_OPEN_MS);                      // fast polling after an answer, too
  });

  test("a long reply is every one of its Discord messages, whole and in order", async () => {
    const t = await talking();
    const parts = Array.from({ length: 12 }, (_, i) => `${i} `.padEnd(2000, "word "));
    const ids = await reply(t, 1, { reply_to: t.his.id, parts });
    expect(t.thread().slice(1).map((e) => e.text)).toEqual(parts.map((p) => p.trim()));
    await reply(t, 3, { reply_to: ids[11] });                          // a reply to any of them is in the thread
    expect(t.thread().at(-1)!.answers).toBe(t.his.id);
    expect(talkProblem(t.store.site().talk)).toBeNull();
    expect((await t.opened(t.d)).slice(1, 13).map((o) => o!.text)).toEqual(parts.map((p) => p.trim()));
  });

  test("two site messages in flight each get only their own reply; anything else stays out", async () => {
    const t = await talking();
    t.q.push(await t.message(t.d, "And the gate?"));
    await t.site.tick();
    const [a, b] = t.thread();
    const card = ((await t.r.link.ask({ text: "Book it?", options: ["Yes", "No"], item: "none" })) as any).message;
    t.r.later(MIN);
    const [one] = await reply(t, 1, { reply_to: a.id, text: "Fence: tomorrow." });
    await reply(t, 2, { reply_to: b.id, text: "Gate: Friday." });
    await reply(t, 3, { reply_to: one, text: "Fence, more." });         // a reply to Cain's answer to a stays with a
    await reply(t, 4);                                                  // no reply_to, however new his message is
    await reply(t, 5, { reply_to: idAt(t.r.t.now, 777) });              // naming a message not in the thread
    await reply(t, 6, { reply_to: card });
    await reply(t, 7, { reply_to: t.r.his("plain DM").id });
    await reply(t, 8, { tool: "edit", ids: [t.his.id] });               // an edit of no answer of Cain's
    expect(t.thread().map((e) => [e.text, e.answers ?? null, e.about])).toEqual([
      ["Can you look at the fence?", null, "Fence repair"], ["And the gate?", null, null],
      ["Fence: tomorrow.", a.id, "Fence repair"], ["Gate: Friday.", b.id, null], ["Fence, more.", a.id, "Fence repair"]]);
  });

  test("an edit of an answer shows as it reads now; a file says it is in Discord; one deleted before it was read never shows", async () => {
    const t = await talking();
    const [one] = await reply(t, 1, { reply_to: t.his.id, text: "Looking now." });
    t.r.posted[one].content = "Done: the fence man comes Friday.";
    await reply(t, 2, { tool: "edit", ids: [one] });
    const [two] = await reply(t, 3, { reply_to: t.his.id, text: "" });   // nothing in it
    t.r.posted[two].attachments = [{ id: "1" }];
    await reply(t, 4, { reply_to: t.his.id, ids: [two] });
    expect(t.thread().slice(1).map((e) => e.text)).toEqual(["Done: the fence man comes Friday.", "(A file is with this in Discord.)"]);
    const rest = t.r.link["d"].rest;
    t.r.link["d"].rest = async (m: string, p: string, b: any) => { if (p.endsWith("/999")) throw new Error("discord 404: Unknown Message"); return rest(m, p, b); };
    expect(await t.r.link.siteWords("999")).toBeNull();
  });

  test("Discord not giving an answer's words: owed across a restart and kept in order; past 10 minutes his site says to read it there", async () => {
    const t = await talking();
    const path = `GET /channels/${DM}/messages/`;
    t.r.failing.add(path);
    const [one] = await reply(t, 1, { reply_to: t.his.id, text: "First." });
    await reply(t, 2, { reply_to: t.his.id, text: "Second." });
    expect(t.thread().length).toBe(1);
    expect(t.store.talk.read().owed!.map((o) => o.id)[0]).toBe(one);
    t.r.failing.delete(path);
    const again = new SiteAnswers({ ...(t.site as any).d });
    await again.talkTick();
    expect(t.thread().slice(1).map((e) => e.text)).toEqual(["First.", "Second."]);
    expect(t.store.talk.read().owed).toEqual([]);
    t.r.failing.add(path);
    await reply(t, 3, { reply_to: t.his.id, text: "Third." });
    t.r.later(OWED_MAX_MS);
    await t.site.talkTick();
    expect(t.thread().at(-1)).toMatchObject({ from: "cain", text: IN_DISCORD });
    await t.site.talkTick();
    expect(t.thread().length).toBe(4);
    t.r.failing.delete(path);                                          // Discord is back: the words take that line's place
    await t.site.talkTick();
    expect(t.thread().slice(1).map((e) => e.text)).toEqual(["First.", "Second.", "Third."]);
    expect(t.store.talk.read().owed).toEqual([]);
  });

  test("keeper.sh reply (Link.reply) to his site message joins the thread too", async () => {
    const t = await talking();
    const out = await t.r.link.reply({ text: "Here it is: https://example.com/fence", replyTo: t.his.id });
    await settled(t);
    expect(t.thread()[1]).toMatchObject({ id: out.message, from: "cain", text: "Here it is: https://example.com/fence" });
  });

  test("his site's messages are his: a reply to one marks when he wrote, replied says it's no reply, the audit skips it", async () => {
    const t = await talking();
    const at = t.r.state().hisAt ?? 0;
    t.r.later(MIN);
    await reply(t, 1, { reply_to: t.his.id });
    expect(t.r.state().hisAt).toBeGreaterThan(at);
    expect(await t.r.link.replied(t.his.id)).toMatchObject({ status: "ok", reply_to: null, site: true });
    t.r.link.replay(14);
    await t.r.link.whenReplayed();
    const rep = t.r.replays.at(-1);
    expect(rep.messages.skipped.his).toBe(1);
    expect(rep.list.filter((h: any) => h.message === t.his.id)).toEqual([]);
  });

  test("his words and Cain's answers are never a row of what needs him: only the link's own cards are", async () => {
    const t = await talking();
    await reply(t, 1, { reply_to: t.his.id });
    const card = ((await t.r.link.ask({ text: "Book the fence man?", options: ["Yes", "No"], item: "none", replyTo: t.his.id })) as any).message;
    const state = { ...t.r.state(), dm: "100000000000000001" };
    expect(waitingOf(state, t.r.t.now)!.rows.map((x) => x.message)).toEqual([card]);
  });
});

describe("0.30.0: a message waits until Cain's session has it", () => {
  // The broker's side (discord/site-in.ts), with the rig's short stand-in ids made real ones in each file.
  async function waiting() {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const send = async (text: string) => {
      t.q.push(await t.message(d, text));
      await t.site.tick();
      for (const n of t.drops()) {
        const p = join(t.talkIn, n), x = JSON.parse(readFileSync(p, "utf8"));
        if (x.chat_id !== DM) continue;                                 // made real on an earlier send
        writeFileSync(p, JSON.stringify({ ...x, chat_id: "100000000000000001", user_id: "100000000000000002" }));
        utimesSync(p, new Date(t.r.t.now), new Date(t.r.t.now));
      }
      t.r.later(MIN);
    };
    const got: string[] = [], logs: string[] = [];
    const inbox = new SiteInbox({ dir: t.talkIn, log: (l) => { logs.push(l); }, why: () => null });
    const conn = (name: string, ready = true): Conn => ({ name, hand: (x) => { if (ready) got.push(`${name}: ${x.text}`); return ready; } });
    const says = async () => (await t.opened(d)).map((o) => o!.got);
    return { ...t, d, send, got, inbox, conn, says, logs };
  }

  test("handed one at a time, oldest first; the next look is the receipt, and then his site says Cain has it", async () => {
    const t = await waiting();
    await t.send("First.");
    await t.send("Second.");
    expect(await t.says()).toEqual([false, false]);
    t.inbox.look(null);                                                // no session
    t.inbox.look(t.conn("a", false));                                  // one that isn't ready
    expect(t.got).toEqual([]);
    t.inbox.look(t.conn("a"));
    expect(t.got).toEqual(["a: First."]);
    await t.site.talkTick();
    expect(await t.says()).toEqual([false, false]);                    // handed, its receipt not in yet
    t.inbox.look(t.conn("a"));
    await t.site.talkTick();
    expect(await t.says()).toEqual([true, false]);
    t.inbox.look(t.conn("a"));
    t.inbox.look(t.conn("a"));
    await t.site.talkTick();
    expect(t.got).toEqual(["a: First.", "a: Second."]);
    expect(await t.says()).toEqual([true, true]);
    expect(readdirSync(t.talkIn)).toEqual([]);                         // nothing of his left lying there
    expect(t.store.site().answers).toEqual([]);
  });

  test("a connection that ends before its receipt: the next one gets the message", async () => {
    const t = await waiting();
    await t.send("Still there?");
    t.inbox.look(t.conn("a"));
    t.inbox.look(t.conn("b"));
    expect(t.got).toEqual(["a: Still there?", "b: Still there?"]);
    t.inbox.look(t.conn("b"));
    await t.site.talkTick();
    expect(await t.says()).toEqual([true]);
  });

  test("no session for hours: one alarm after 10 minutes, nothing refused or sent twice, and it goes when a session comes", async () => {
    const t = await waiting();
    await t.send("Are you up?");
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([]);
    t.r.later(9 * MIN);
    await t.site.talkTick();
    t.r.later(5 * 60 * MIN);
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual(["a message you sent from your site hasn't reached Cain for 10 minutes; it is tried again"]);
    expect(t.store.site().answers).toEqual([]);
    const cleared = t.alarms.cleared;
    t.inbox.look(t.conn("a"));
    t.inbox.look(t.conn("a"));
    await t.site.talkTick();
    expect(t.got).toEqual(["a: Are you up?"]);
    expect(await t.says()).toEqual([true]);
    expect(t.alarms.cleared).toBe(cleared + 1);
  });

  test("a file that isn't the link's stays, said once, and holds nothing else up; a folder that isn't the App's alone hands nothing", async () => {
    const t = await waiting();
    await t.send("Hello.");
    const odd = join(t.talkIn, `${"0".repeat(32)}.json`);
    writeFileSync(odd, "{}");
    utimesSync(odd, new Date(0), new Date(0));
    for (let i = 0; i < 3; i++) t.inbox.look(t.conn("a"));
    expect(t.got).toEqual(["a: Hello."]);
    expect(t.logs.filter((l) => l.includes("can't be read"))).toHaveLength(1);
    expect(existsSync(odd)).toBe(true);
    const shut = new SiteInbox({ dir: t.talkIn, log: (l) => { t.logs.push(l); }, why: () => "it is a link" });
    await t.send("Second.");
    shut.look(t.conn("a")); shut.look(t.conn("a"));
    expect(t.got).toHaveLength(1);
    expect(t.logs.filter((l) => l.includes("it is a link"))).toHaveLength(1);
  });

  test("what his session gets: a channel message of his, tagged via site, with its item in front; nothing until it is listening", () => {
    const out: any[] = [];
    const s = new BrokerSession({ toClient: (l: string) => { out.push(JSON.parse(l)); }, toServer: () => {}, log: () => {} } as any);
    const m = { chat_id: "1", message_id: "2", user: "dane", user_id: "3", ts: "2026-12-12T15:00:00.000Z", text: "Still on?", about: "Fence repair" };
    expect(s.siteMessage(m)).toBe(false);
    // Only its initialize answered: Claude Code isn't listening yet, and would drop it without a word.
    const ask = (id: number, method: string, result: unknown) => {
      s.fromClient(JSON.stringify({ jsonrpc: "2.0", id, method, params: {} }));
      s.fromServer(JSON.stringify({ jsonrpc: "2.0", id, result }));
    };
    ask(1, "initialize", { capabilities: {} });
    expect(s.siteMessage(m, Date.now() + 60_000)).toBe(false);
    ask(2, "tools/list", { tools: [] });
    expect(s.siteMessage(m)).toBe(false);
    out.length = 0;
    expect(s.siteMessage(m, Date.now() + LISTEN_MS)).toBe(true);
    expect(out).toEqual([{ jsonrpc: "2.0", method: "notifications/claude/channel", params: { content: "About Fence repair: Still on?",
      meta: { chat_id: "1", message_id: "2", user: "dane", user_id: "3", ts: "2026-12-12T15:00:00.000Z", via: "site" } } }]);
  });
});

describe("0.30.0: closing an ask takes his own answer in Discord", () => {
  async function asking() {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const early = t.r.his("Yes").id;
    const card = ((await t.r.link.ask({ text: "Book the fence man?", options: ["Yes", "No"], item: "P08", question: "Q2" })) as any).message;
    const close = (message?: string) => t.r.link.answered({ item: "P08", question: "Q2", ...(message ? { message } : {}) }).then((x) => x.status, (e) => String(e.message ?? e));
    return { ...t, d, early, card, close };
  }
  const open = (t: Awaited<ReturnType<typeof asking>>) => !t.r.state().messages[t.card].outcome;

  test("never with no message, a message from his site, the bot's, one before the ask, or a reply to another question", async () => {
    const t = await asking();
    t.q.push(await t.message(t.d, "Yes, book it."));
    await t.site.tick();
    expect(await t.close()).toContain("--message is needed");
    expect(await t.close(t.thread()[0].id)).toContain("a message from his site");
    expect(await t.close((await t.r.link.reply({ text: "Noted." }) as any).message)).toContain("only his own answer in Discord");
    expect(await t.close(t.early)).toContain("came before that question");
    const other = ((await t.r.link.ask({ text: "Call them?", options: ["Yes", "No"], item: "P09", question: "Q1" })) as any);
    if (other.message) expect(await t.close(t.r.his("Yes", other.message).id)).toContain("another card or question");
    const ship = t.r.his("Not now", (await t.r.link.reply({ text: "Ready." }) as any).message);
    const s = t.r.state();
    s.messages[ship.message_reference.message_id] = { ...s.messages[t.card], kind: "ship", question: "ship" };
    t.r.setState(s);
    expect(await t.close(ship.id)).toContain("another card or question");
    expect(open(t)).toBe(true);
    expect(await t.close(t.r.his("Yes").id)).toBe("closed");
    expect(open(t)).toBe(false);
  });

  test("the ask's own card closes it only while his thumbs up or check is on it", async () => {
    const t = await asking();
    const on = (r: unknown) => { t.r.posted[t.card].reactions = r; };
    for (const r of [undefined, [{ emoji: { name: "👎" }, count: 1, me: false }], [{ emoji: { name: "👍" }, count: 1, me: true }]]) {
      on(r);
      expect(await t.close(t.card)).toContain("isn't on that question's card");
    }
    expect(open(t)).toBe(true);
    on([{ emoji: { name: "👍🏽" }, count: 1, me: false }]);
    expect(await t.close(t.card)).toBe("closed");
    expect([saysYes([{ emoji: { name: "✅" }, count: 2, me: true }]), saysYes([{ emoji: { name: "✔️" }, count: 1 }]), saysYes("👍")]).toEqual([true, true, false]);
  });
});

describe("review round 1: no stale authorization", () => {
  // The device list changes at the first wait after it was read: while the signature check is pending.
  function whilePending(t: Awaited<ReturnType<typeof setup>>, change: () => void) {
    const real = t.store.devices.bind(t.store);
    let first = true;
    t.store.devices = () => { const out = real(); if (first) { first = false; queueMicrotask(change); } return out; };
  }

  test("a device removed while its message's checks are pending: no delivery", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Removed meanwhile."));
    whilePending(t, () => t.site.remove(d.id));
    await t.site.tick();
    expect(t.posts()).toEqual([]);
    expect(t.thread()).toEqual([]);
    expect(t.drops()).toEqual([]);
    expect(t.store.state().posting ?? {}).toEqual({});
    expect(t.logs.some((l) => l.includes("removed or its key changed while it was checked"))).toBe(true);
  });

  test("a device that lapses while its message's checks are pending: no delivery, too late on his site, the device goes", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS + 1000 });
    const env = await t.message(d, "Lapsing.");
    t.q.push(env);
    whilePending(t, () => t.r.later(2000));
    await t.site.tick();
    expect(t.posts()).toEqual([]);
    expect(t.thread()).toEqual([]);
    expect(t.store.site().answers).toEqual([{ nonce: env.message.nonce, state: "expired", why: "Too late" }]);
    expect(t.store.devices()).toEqual([]);
  });

  test("a device set up again with a new key while its message's checks are pending: no delivery", async () => {
    const t = await setup();
    const d = await device(), other = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Old key."));
    whilePending(t, () => t.store.saveDevices(t.store.devices().map((x) => ({ ...x, device_key: other.b64 }))));
    await t.site.tick();
    expect(t.posts()).toEqual([]);
    expect(t.thread()).toEqual([]);
  });

  test("a device removed while its box note's check is pending: its box key isn't kept", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.boxNote(d));
    whilePending(t, () => t.store.saveDevices([]));
    await t.site.tick();
    expect(t.store.devices()).toEqual([]);
    t.pin(d);                                                            // even set up again, the note left nothing behind
    expect(t.store.devices()[0].box).toBeUndefined();
  });
});

describe("review round 1: scoped nonces", () => {
  test("the same nonce from two devices: both deliver, each under its own Discord nonce and drop", async () => {
    const t = await setup();
    const a = await device(), b = await device();
    t.pin(a);
    t.pin(b);
    const n = nonce();
    t.q.push(await t.message(a, "From a.", { n }));
    t.q.push(await t.message(b, "From b.", { n }));
    await t.site.tick();
    expect(t.posts().map((c) => c.body.content)).toEqual(["From your site: From a.", "From your site: From b."]);
    expect(t.posts().map((c) => c.body.nonce)).toEqual([stableNonce("site-talk", talkKey(a.id, "message", n)), stableNonce("site-talk", talkKey(b.id, "message", n))]);
    expect(t.drops().sort()).toEqual([`${talkTag(a.id, "message", n)}.json`, `${talkTag(b.id, "message", n)}.json`].sort());
    expect(t.thread().length).toBe(2);
  });

  test("the same nonce for a box note and a message from one device: both settle", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const n = nonce();
    t.q.push(await t.boxNote(d, { n }));
    t.q.push(await t.message(d, "Same nonce.", { n }));
    await t.site.tick();
    expect(t.logs.some((l) => l.includes("box key was noted"))).toBe(true);
    expect(t.posts().map((c) => c.body.content)).toEqual(["From your site: Same nonce."]);
  });

  test("a different envelope with a nonce marked as posting gets no clock exemption and never posts; the marked one does", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const n = nonce(), at = t.r.t.now;
    const first = await t.message(d, "The real one.", { n, at });
    t.q.push(first);
    t.r.failing.add(`POST /channels/${DM}/messages`);
    await t.site.tick();
    const key = talkKey(d.id, "message", n);
    expect(t.store.state().posting?.[key]?.env).toBe(envelopeDigest(first as any));
    t.r.later(12 * MIN);
    t.q.push(await t.message(d, "A stale other.", { n, at }));           // past its clock: no exemption
    t.q.push(await t.message(d, "A fresh other.", { n }));               // in time, but its nonce is being posted
    t.r.failing.clear();
    await t.site.tick();
    const texts = t.posts().map((c) => c.body.content);
    expect(texts.filter((x) => x !== "From your site: The real one.")).toEqual([]);
    expect(Object.values(t.r.posted).filter((m: any) => String(m.content).startsWith("From your site")).map((m: any) => m.content)).toEqual(["From your site: The real one."]);
    expect(t.thread().map((e) => e.text)).toEqual(["The real one."]);
    expect(t.store.site().answers).toEqual([]);                         // nothing said over the real one's result
  });
});

describe("review round 1: one stuck message can't block the queue", () => {
  const stuckOn = (t: Awaited<ReturnType<typeof setup>>, word: string) => {
    const link = (t.site as any).d.link;
    const real = link.siteTalk;
    const on = { fail: true };
    link.siteTalk = (text: string, n: string) => (on.fail && text.includes(word) ? Promise.reject(new Error("discord 500: unavailable")) : real(text, n));
    return on;
  };

  test("a message that can't go waits apart: later messages, box notes and card answers go on", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    stuckOn(t, "Stuck");
    const card = ((await t.r.link.ask({ text: "Book it?", options: ["Yes", "No"], item: "none" })) as any).message as string;
    const a = { v: 1, purpose: "heycain-answer", card, rev: revOf(t.store.key()!, t.r.state().messages[card].digest), choice: 0, label: "Yes",
      at: new Date(t.r.t.now).toISOString(), nonce: nonce(), device: d.id };
    t.q.push(await t.message(d, "Stuck one."));
    t.q.push(await t.message(d, "Fine one."));
    t.q.push(await t.boxNote(d, { at: t.r.t.now + 1 }));
    const last = t.q.push({ kind: "answer", answer: a, sig: await signWithDevice(d.key, bytesOf(a as any)) });
    expect(await t.site.tick()).toBe(4);
    expect(t.store.state().cursor).toBe(last);
    expect(t.posts().map((c) => c.body.content)).toContain("From your site: Fine one.");
    expect(t.thread().map((e) => e.text)).toEqual(["Fine one."]);
    expect(t.store.site().answers.map((x) => x.nonce)).toEqual([a.nonce]);   // the card answer was settled
    expect(Object.keys(t.store.state().stuck ?? {}).length).toBe(1);
  });

  test("a transient failure is tried again and goes; no alarm", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const on = stuckOn(t, "Wobbly");
    t.q.push(await t.message(d, "Wobbly one."));
    await t.site.tick();
    t.r.later(MIN);
    await t.site.tick();                                                // tried again, fails again
    expect(Object.values(t.store.state().stuck ?? {})[0]).toMatchObject({ tries: 2 });
    on.fail = false;
    t.r.later(2 * MIN);
    await t.site.tick();
    expect(t.thread().map((e) => e.text)).toEqual(["Wobbly one."]);
    expect(t.store.state().stuck).toEqual({});
    expect(t.alarms.raised.filter((x) => x.includes("couldn't be delivered"))).toEqual([]);
  });

  test("a sustained failure raises the alarm once; it clears when the message goes", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const on = stuckOn(t, "Sticky");
    t.q.push(await t.message(d, "Sticky one."));
    await t.site.tick();
    for (let i = 0; i < 4; i++) { t.r.later(3 * MIN); await t.site.tick(); }
    expect(t.alarms.raised.filter((x) => x.includes("hasn't reached Cain for 10 minutes"))).toHaveLength(1);
    const cleared = t.alarms.cleared;
    on.fail = false;
    t.r.later(5 * MIN);
    await t.site.tick();
    expect(t.thread().map((e) => e.text)).toEqual(["Sticky one."]);
    expect(t.alarms.cleared).toBe(cleared + 1);
  });

  test("past its last try it is settled for good: couldn't be delivered on his site, its nonce spent", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    stuckOn(t, "Doomed");
    const env = await t.message(d, "Doomed one.");
    t.q.push(env);
    await t.site.tick();
    for (let i = 1; i < TALK_TRIES_MAX; i++) { t.r.later(6 * MIN); await t.site.tick(); }
    expect(t.store.state().stuck).toEqual({});
    expect(t.store.site().answers).toEqual([{ nonce: env.message.nonce, state: "refused", why: "Couldn't be delivered" }]);
    expect(t.store.state().posting ?? {}).toEqual({});
    expect(t.logs.some((l) => l.includes(`after ${TALK_TRIES_MAX} tries`))).toBe(true);
    // The same envelope again settles nothing more.
    t.q.push(env);
    await t.site.tick();
    expect(t.store.site().answers.length).toBe(1);
  });
});

describe("review round 1: a thread file that can't be read", () => {
  test("TalkStore.read: empty only when the file is absent; malformed or the wrong shape throws", () => {
    const dir = mkdtempSync(join(tmpdir(), "cain-talk-"));
    const s = new TalkStore(dir);
    expect(s.read()).toEqual({ v: 1, entries: [], said: {} });
    for (const bad of ["{not json", "[]", JSON.stringify({ v: 2, entries: [], said: {} }), JSON.stringify({ v: 1, entries: [{ id: 1 }], said: {} }),
      JSON.stringify({ v: 1, entries: [] })]) {
      writeFileSync(s.path, bad);
      expect(() => s.read()).toThrow();
      expect(readFileSync(s.path, "utf8")).toBe(bad);
    }
  });

  test("a malformed thread file: the alarm fires before any write, nothing is overwritten, nothing is posted", async () => {
    const t = await talkingDamaged();
    expect(t.alarms.raised.filter((x) => x.includes("conversation kept for your site can't be read"))).toHaveLength(1);
    expect(t.alarms.at[0]).toBe(BAD);                                  // raised with the file still as it was
    expect(readFileSync(t.store.talk.path, "utf8")).toBe(BAD);
    expect(t.posts()).toEqual([]);
    expect(Object.keys(t.store.state().stuck ?? {}).length).toBe(1);   // it waits apart
    // Cain's reply, a refresh, and a check of his writing leave it as it is too.
    await t.r.link.sent({ tool: "reply", ids: [idAt(t.r.t.now, 1)], question: false, call: "c1", reply_to: idAt(t.r.t.now, 2), text: "Hi." });
    await t.site.talkRefresh();
    expect(() => t.site.saidOnSite("1")).toThrow();                     // core.ts siteSaid reads that as not his site's
    expect(readFileSync(t.store.talk.path, "utf8")).toBe(BAD);
    expect(t.alarms.raised.filter((x) => x.includes("conversation kept for your site can't be read"))).toHaveLength(1);
  });
});

const BAD = '{"v":1,"entries":[{"id":"1"';
async function talkingDamaged() {
  const t = await setup();
  const d = await device();
  t.pin(d);
  writeFileSync(t.store.talk.path, BAD);
  t.q.push(await t.message(d, "Into a damaged thread."));
  await t.site.tick();
  return t;
}

describe("review round 2: lapse decided on the device as it is now", () => {
  // The device list changes at the first wait after it was read: while the signature check is pending.
  function whilePending(t: Awaited<ReturnType<typeof setup>>, change: () => void) {
    const real = t.store.devices.bind(t.store);
    let first = true;
    t.store.devices = () => { const out = real(); if (first) { first = false; queueMicrotask(change); } return out; };
  }

  test("a lapsed device used again while its message's signature check is pending: not removed, and the message goes", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1 });
    const env = await t.message(d, "Still here.");
    t.q.push(env);
    whilePending(t, () => t.store.saveDevices(t.store.devices().map((x) => ({ ...x, last_used: t.r.t.now }))));
    await t.site.tick();
    expect(t.store.devices().map((x) => x.id)).toEqual([d.id]);
    expect(t.posts().length).toBe(1);
    expect(t.store.site().answers).toEqual([]);
  });

  test("a lapsed device set up again with a new key while its message's signature check is pending: not removed, nothing delivered", async () => {
    const t = await setup();
    const d = await device(), other = await device();
    t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1 });
    t.q.push(await t.message(d, "Old key, lapsed."));
    whilePending(t, () => t.store.saveDevices(t.store.devices().map((x) => ({ ...x, device_key: other.b64, last_used: t.r.t.now }))));
    await t.site.tick();
    expect(t.store.devices()).toMatchObject([{ id: d.id, device_key: other.b64 }]);
    expect(t.posts()).toEqual([]);
    expect(t.logs.some((l) => l.includes("removed or its key changed while it was checked"))).toBe(true);
  });

  test("a lapsed device set up again with a new key, itself lapsed, while its box note's check is pending: not removed", async () => {
    const t = await setup();
    const d = await device(), other = await device();
    t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1 });
    t.q.push(await t.boxNote(d));
    whilePending(t, () => t.store.saveDevices(t.store.devices().map((x) => ({ ...x, device_key: other.b64 }))));
    await t.site.tick();
    expect(t.store.devices()).toMatchObject([{ id: d.id, device_key: other.b64 }]);
  });
});

describe("review round 2: no second post after Discord took one", () => {
  test("a failing thread save, then a retry: one Discord post, the entry and the drop once", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const env = await t.message(d, "Post me once.");
    const key = talkKey(d.id, "message", env.message.nonce);
    const real = t.store.talk.save.bind(t.store.talk);
    let fail = true;
    t.store.talk.save = (f) => { if (fail) throw new Error("disk full"); real(f); };
    t.q.push(env);
    expect(await t.site.tick()).toBe(1);
    expect(t.posts().length).toBe(1);
    const mark = t.store.state().posting?.[key];
    expect(mark?.posted?.id).toMatch(/^\d+$/);                       // Discord's answer kept before the thread save
    expect(mark?.kept).toBeUndefined();
    expect(t.drops()).toEqual([]);
    fail = false;
    t.r.later(MIN);
    await t.site.tick();
    expect(t.posts().length).toBe(1);                                // no second POST, not even one Discord dedupes
    expect(t.thread().map((e) => e.id)).toEqual([mark!.posted!.id]);
    expect(t.drops().length).toBe(1);
    expect(t.store.state().posting?.[key]).toBeUndefined();
    expect(t.store.state().stuck).toEqual({});
  });

  test("a failing drop write, then a retry after a restart: one Discord post, the entry kept once, the drop once", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const env = await t.message(d, "Drop me once.");
    const key = talkKey(d.id, "message", env.message.nonce);
    let refuse = true;
    (t.site as any).d.folder = (dir: string) => { if (refuse) throw new Error("the folder isn't the App's alone"); mkdirSync(dir, { recursive: true }); };
    t.q.push(env);
    await t.site.tick();
    expect(t.store.state().posting?.[key]).toMatchObject({ posted: { id: expect.any(String) }, kept: true });
    refuse = false;
    // A new SiteAnswers over the same files, as after a restart of the link.
    const again = new SiteAnswers({ ...(t.site as any).d });
    t.r.later(MIN);
    await (again as any).retryStuck();
    expect(t.posts().length).toBe(1);
    expect(t.thread().length).toBe(1);
    expect(t.drops().length).toBe(1);
    expect(t.store.state().posting?.[key]).toBeUndefined();
  });

  test("the process ends between the drop and its checkpoint, and Cain's session takes it meanwhile: never handed again", async () => {
    for (const marked of [false, true]) {                               // the link read the receipt before the retry, or not
      const t = await setup();
      const d = await device();
      t.pin(d);
      const env = await t.message(d, "Once.");
      const key = talkKey(d.id, "message", env.message.nonce), tag = talkTag(d.id, "message", env.message.nonce);
      t.q.push(env);
      await t.site.tick();
      const { id } = t.thread()[0], s = t.store.state();
      delete s.nonces[key];
      s.posting = { [key]: { at: t.r.t.now, env: envelopeDigest(env as any), posted: { id, chat_id: DM, user: OWNER, user_id: OWNER }, kept: true } };
      t.store.saveState(s);
      renameSync(join(t.talkIn, `${tag}.json`), join(t.talkIn, `${tag}.got`));
      if (marked) await t.site.talkTick();
      t.q.push(env);
      await t.site.tick();
      expect(t.store.state().posting?.[key]).toBeUndefined();           // settled
      expect(t.drops()).toEqual([]);
      expect(t.posts().length).toBe(1);
    }
  });

  test("the drop written, then its checkpoint can't be saved: the broker takes it, and nothing writes it again", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const env = await t.message(d, "Hand me once.");
    const key = talkKey(d.id, "message", env.message.nonce);
    const real = t.store.saveState.bind(t.store);
    t.store.saveState = (s) => { if (s.posting?.[key]?.dropped) throw new Error("disk full"); real(s); };
    let writes = 0;
    const folder = (t.site as any).d.folder;
    (t.site as any).d.folder = (dir: string) => { if (dir === t.talkIn) writes++; folder(dir); };
    t.q.push(env);
    expect(await t.site.tick()).toBe(1);
    expect(writes).toBe(1);
    expect(t.drops().length).toBe(1);
    expect(t.alarms.raised.filter((x) => x.includes("couldn't note that it did"))).toHaveLength(1);
    expect(t.logs.some((l) => l.includes("it is not handed again"))).toBe(true);
    expect(t.store.state().posting?.[key]).toBeUndefined();         // settled, not left to a retry
    expect(t.store.state().stuck ?? {}).toEqual({});
    // The broker takes the drop; the same envelope again, a stuck retry and a fresh link recreate nothing.
    renameSync(join(t.talkIn, `${talkTag(d.id, "message", env.message.nonce)}.json`), join(t.talkIn, `${talkTag(d.id, "message", env.message.nonce)}.got`));
    await t.site.talkTick();
    expect(t.drops()).toEqual([]);
    expect(t.thread()[0].got).toBe(true);
    t.q.push(env);
    t.r.later(MIN);
    await t.site.tick();
    await (t.site as any).retryStuck();
    const again = new SiteAnswers({ ...(t.site as any).d });
    await (again as any).retryStuck();
    await again.tick();
    expect(writes).toBe(1);
    expect(t.drops()).toEqual([]);
    expect(t.posts().length).toBe(1);
    expect(t.thread().length).toBe(1);
  });
});

describe("review round 2: the damage check covers every field the thread's work reads", () => {
  const his = { id: "1", from: "you", at: "2026-12-01T10:00:00.000Z", about: null, text: "Hi.", nonce: "ab".repeat(16), key: "k", posted: 1, answered: false, drop: "0".repeat(32) };
  const cain = { id: "2", from: "cain", at: "2026-12-01T10:01:00.000Z", about: null, text: "Hello.", nonce: null, key: "k", answers: "1", parts: ["2", "3"] };
  const file = (...entries: unknown[]) => ({ v: 1, entries, said: { "1": 1 } });

  test("talkFileProblem: the shapes this part writes pass; a date that doesn't read, or any field the work uses that's wrong, doesn't", () => {
    expect(talkFileProblem(file(his, cain))).toBeNull();
    expect(talkFileProblem(file({ ...his, sealed: { sig: "s", s: { id: "1", at: his.at, iv: "i", ct: "c", keys: { a: { iv: "i", wrapped: "w" } } } } }))).toBeNull();
    for (const bad of [
      { ...his, at: "not a date" }, { ...his, at: "" }, { ...his, at: 5 }, { ...his, drop: "../x" }, { ...his, posted: "1" }, { ...his, answered: 1 },
      { ...his, nonce: null }, { ...his, about: 3 }, { ...his, key: "" }, { ...his, sealed: { sig: "s" } }, { ...his, sealed: { sig: "s", s: { id: "1", at: his.at, iv: "i", ct: "c", keys: { a: 1 } } } },
      { ...cain, nonce: "x" }, { ...cain, drop: "0".repeat(32) }, { ...cain, got: true }, { ...his, got: 1 }, { ...cain, answers: 1 },
    ]) expect(talkFileProblem(file(his, bad))).not.toBeNull();
  });

  test("a thread entry whose date doesn't parse: nothing is overwritten, the alarm is raised, nothing is posted", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const kept = JSON.stringify(file(his, { ...cain, at: "the day after tomorrow" }));
    writeFileSync(t.store.talk.path, kept);
    t.q.push(await t.message(d, "Into a thread with a bad date."));
    await t.site.tick();
    expect(t.alarms.raised.filter((x) => x.includes("conversation kept for your site can't be read"))).toHaveLength(1);
    expect(t.alarms.at[0]).toBe(kept);
    expect(t.posts()).toEqual([]);
    await t.r.link.sent({ tool: "reply", ids: [idAt(t.r.t.now, 1)], question: false, call: "c1", reply_to: "1", text: "Hi." });
    await t.site.talkRefresh();
    t.r.later(40 * 24 * 3600_000);                                   // well past the thread's 30 days: pruning would drop it
    await t.site.talkRefresh();
    expect(readFileSync(t.store.talk.path, "utf8")).toBe(kept);
  });
});

describe("0.30.0 review round 1: a message Cain's session has, with no answer threaded to it", () => {
  const LATE = "a message you sent from your site has no answer from Cain after 20 minutes; look in Discord";
  // His message, handed to Cain's session and its receipt in (got), as the broker does it.
  async function had(text = "Can you look at the fence gate before Friday, please?") {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, text));
    await t.site.tick();
    for (const n of t.drops()) {
      const p = join(t.talkIn, n), x = JSON.parse(readFileSync(p, "utf8"));
      writeFileSync(p, JSON.stringify({ ...x, chat_id: "100000000000000001", user_id: "100000000000000002" }));
    }
    const inbox = new SiteInbox({ dir: t.talkIn, log: () => {}, why: () => null });
    const conn: Conn = { name: "a", hand: () => true };
    inbox.look(conn);
    inbox.look(conn);
    await t.site.talkTick();
    const his = t.thread()[0];
    expect(his.got).toBe(true);
    const says = async () => (await t.opened(d)).map((o) => o && { from: o.from, got: o.got, late: o.late ?? false, text: o.text });
    const answer = async (n: number, o: { reply_to?: string; text?: string } = {}) => {
      const id = idAt(t.r.t.now, n);
      t.r.posted[id] = { id, content: o.text ?? `Answer ${n}.`, components: [], author: { id: BOT } };
      await t.r.link.sent({ tool: "reply", ids: [id], question: false, call: `late-${n}`, ...(o.reply_to ? { reply_to: o.reply_to } : {}) });
      await t.site.bringOwed();
      return id;
    };
    const restart = () => { t.site = new SiteAnswers({ ...(t.site as any).d }); };
    return { ...t, d, his, says, answer, restart };
  }

  test("answered with reply_to in time: no reminder, no alarm, the answer shows under Cain has it", async () => {
    const t = await had();
    t.r.later(MIN);
    await t.answer(1, { reply_to: t.his.id, text: "On it." });
    t.r.later(3 * ANSWER_WAIT_MS);
    await t.site.talkTick();
    await t.site.talkTick();
    expect(t.relays).toEqual([]);
    expect(t.alarms.raised).toEqual([]);
    expect(await t.says()).toEqual([{ from: "you", got: true, late: false, text: "Can you look at the fence gate before Friday, please?" },
      { from: "cain", got: null, late: false, text: "On it." }]);
  });

  test("none for 10 minutes: Cain is reminded once, naming the copy's id, and his site says so; an answer threaded later clears it", async () => {
    const t = await had();
    t.r.later(ANSWER_WAIT_MS - 1000);
    await t.site.talkTick();
    expect(t.relays).toEqual([]);
    t.r.later(1000);
    await t.site.talkTick();
    await t.site.talkTick();
    expect(t.relays).toHaveLength(1);
    expect(t.relays[0]).toContain(`reply_to set to ${t.his.id}`);
    expect(t.relays[0]).toContain("«Can you look at the fence gate before...»");
    expect(t.relays[0]).toContain("never do again what it asked for");
    expect(t.relays[0].length).toBeLessThan(900);                      // the add-on cuts a line at 1000
    expect(t.relays[0]).not.toContain("—");
    expect((await t.says())[0]).toMatchObject({ got: true, late: true });
    expect(t.thread()[0]).toMatchObject({ late: true });
    expect(t.thread()[0].lateAlarm).toBeUndefined();
    await t.answer(1, { reply_to: t.his.id, text: "Sorry, yes: Thursday." });
    expect(await t.says()).toEqual([{ from: "you", got: true, late: false, text: "Can you look at the fence gate before Friday, please?" },
      { from: "cain", got: null, late: false, text: "Sorry, yes: Thursday." }]);
    t.r.later(3 * ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect(t.relays).toHaveLength(1);
    expect(t.alarms.raised).toEqual([]);
  });

  test("still none 10 minutes after the reminder: the alarm once; an answer threaded then clears it", async () => {
    const t = await had();
    t.r.later(ANSWER_WAIT_MS);
    await t.site.talkTick();
    t.r.later(ANSWER_WAIT_MS - 1000);
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([]);
    t.r.later(1000);
    await t.site.talkTick();
    t.r.later(5 * ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([LATE]);
    expect(t.relays).toHaveLength(1);
    const cleared = t.alarms.cleared;
    await t.site.tick();                                               // a good poll doesn't clear it while the message stands
    expect(t.alarms.cleared).toBe(cleared);
    await t.answer(1, { reply_to: t.his.id });
    await t.site.talkTick();
    expect(t.alarms.cleared).toBe(cleared + 1);
    expect((await t.says())[0]).toMatchObject({ late: false });
  });

  test("a reply with no reply_to still never joins: the reminder and the alarm go, and his site keeps saying none is here", async () => {
    const t = await had();
    t.r.later(MIN);
    await t.answer(1, { text: "Fence gate: Thursday." });              // Cain forgot reply_to
    expect(t.thread()).toHaveLength(1);
    t.r.later(ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect(t.relays).toHaveLength(1);
    await t.answer(2, { text: "Again, Thursday." });                   // still no reply_to: still nothing joins
    t.r.later(ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect(t.thread()).toHaveLength(1);
    expect(t.alarms.raised).toEqual([LATE]);
    expect((await t.says())[0]).toMatchObject({ late: true });
  });

  test("a restart between the steps neither repeats the reminder or the alarm nor loses one owed", async () => {
    const t = await had();
    t.r.later(ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect(t.relays).toHaveLength(1);
    t.restart();
    await t.site.tick();
    await t.site.talkTick();
    expect(t.relays).toHaveLength(1);                                  // not again
    t.r.later(ANSWER_WAIT_MS);
    t.restart();
    await t.site.talkTick();                                           // owed across the restart: it goes
    expect(t.alarms.raised).toEqual([LATE]);
    const cleared = t.alarms.cleared;
    t.restart();
    await t.site.tick();                                               // the first good poll of a run clears nothing that stands
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([LATE]);
    expect(t.alarms.cleared).toBe(cleared);
    expect(t.relays).toHaveLength(1);
    expect(t.thread()[0]).toMatchObject({ late: true, lateAlarm: true });
    expect(talkFileProblem(JSON.parse(readFileSync(t.store.talk.path, "utf8")))).toBeNull();
    await t.answer(1, { reply_to: t.his.id });
    await t.site.talkTick();
    expect(t.alarms.cleared).toBe(cleared + 1);
  });

  test("a reminder whose line couldn't go is tried again, and goes once", async () => {
    const t = await had();
    const d = (t.site as any).d;
    let fail = true;
    d.relay = (text: string) => { if (fail) throw new Error("queue full"); t.relays.push(text); };
    t.r.later(ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect(t.relays).toEqual([]);
    expect(t.thread()[0].reminded).toBeUndefined();
    fail = false;
    await t.site.talkTick();
    await t.site.talkTick();
    expect(t.relays).toHaveLength(1);
  });

  test("the alarm goes though the reminder never could, and clears once answered, across a restart", async () => {
    const t = await had(), d = (t.site as any).d;
    d.relay = () => { throw new Error("queue full"); };
    t.r.later(2 * ANSWER_WAIT_MS);
    await t.site.talkTick();
    expect((await t.says())[0]).toMatchObject({ late: false });         // his site never says a reminder went that didn't
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([LATE]);
    await t.answer(1, { reply_to: t.his.id });
    const next = new SiteAnswers(d), cleared = t.alarms.cleared;
    await next.talkTick();
    await next.talkTick();
    expect(t.alarms.cleared).toBe(cleared + 1);
  });

  test("however much is said after it, or how late, a message Cain hasn't taken stays in sight; his answer joins it, and says he has it", async () => {
    const { KEPT_MAX, pruneTalk } = await import("../rootfs/opt/cain/link/talk");
    const t = await setup(), d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "First, and slow."));
    await t.site.tick();
    const his = t.thread()[0], f = t.store.talk.read();
    const at = new Date(t.r.t.now).toISOString();
    for (let i = 0; i < KEPT_MAX + 20; i++) f.entries.push({ id: String(300000000000000000n + BigInt(i)), from: "cain", at, about: null, text: "x", nonce: null, key: his.key });
    pruneTalk(f, t.r.t.now);
    expect(f.entries.length).toBe(KEPT_MAX);
    t.store.talk.save(f);
    await t.site.talkRefresh();
    const seen = await t.opened(d);
    expect(seen.length).toBe(THREAD_MAX);
    expect(seen[0]).toMatchObject({ text: "First, and slow.", got: false });
    pruneTalk(f, t.r.t.now + 31 * 24 * 60 * MIN);
    expect(f.entries.map((e) => e.text)).toEqual(["First, and slow."]);
    t.store.talk.save(f);
    const answer = async (n: number, text: string) => {
      const id = idAt(t.r.t.now, n);
      t.r.posted[id] = { id, content: text, components: [], author: { id: BOT } };
      await t.site.captured({ tool: "reply", ids: [id], reply_to: his.id });
      await t.site.bringOwed();
      return (await t.opened(d)).map((o) => [o!.text, o!.got]);
    };
    expect(await answer(1, "At last.")).toEqual([["First, and slow.", true], ["At last.", null]]);
    t.store.talk.save({ ...t.store.talk.read(), entries: [] });          // his entry gone: a reply to it still joins
    expect(await answer(2, "And more.")).toEqual([["And more.", null]]);
  });

  test("Cain's rules for a fresh start and for the reminder: check whether it was done, never take no reply as not done", () => {
    const rules = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/CLAUDE.md"), "utf8").replace(/\s+/g, " ");
    expect(rules).toContain("after a fresh start check if one with no reply of yours to it was already done, then answer it");
    expect(rules).not.toContain("never reached you, so answer it");
    expect(rules).toContain("(a sent mail, a calendar change, a merge, an install) that a restart left uncertain is looked up first, never simply repeated.");
  });

  // Thread entries of his that Cain's session has, none answered.
  const open = (n: number, at: number, key: string) => Array.from({ length: n }, (_, i) => ({ id: String(300000000000000000n + BigInt(i)), from: "you" as const,
    at: new Date(at).toISOString(), about: null, text: `Open ${i}`, nonce: i.toString(16).padStart(32, "0"), key, posted: at, answered: false, drop: talkTag("d", "message", `n${i}`), got: true, gotAt: at }));

  test("with more unanswered messages than his site shows, a new one and its answer still show", async () => {
    const t = await had();
    const f = t.store.talk.read();
    t.store.talk.save({ ...f, entries: [...open(THREAD_MAX + 5, t.r.t.now, t.his.key), ...f.entries] });
    await t.answer(1, { reply_to: t.his.id, text: "Thursday." });
    const seen = (await t.says()).map((x) => x!.text);
    expect(seen.length).toBe(THREAD_MAX);
    expect(seen.slice(-2)).toEqual([t.his.text, "Thursday."]);
  });

  test("no count of open messages, or of entries after them, takes one out of the file, nor the newest answer", async () => {
    const { KEPT_MAX, pruneTalk } = await import("../rootfs/opt/cain/link/talk");
    const now = Date.now(), all = open(KEPT_MAX + 1, now, "k");
    const answer = { id: "5", from: "cain" as const, at: new Date(now).toISOString(), about: null, text: "x", nonce: null, key: "k", answers: "4" };
    const f = { v: 1 as const, entries: [...all, answer], said: {} };
    pruneTalk(f, now);
    expect(f.entries).toEqual([...all, answer]);
  });

  test("30 days after Cain took them, every open message is gone from the file; one he never took stays until 30 days after he does", async () => {
    const t = await had(), DAY = 24 * 60 * MIN;
    const [last, ...rest] = open(300, t.r.t.now, t.his.key), { got: _g, gotAt: _a, ...waiting } = last;
    t.store.talk.save({ ...t.store.talk.read(), entries: [waiting, ...rest] });
    t.r.later(30 * DAY);
    await t.site.talkRefresh();
    expect(t.thread().length).toBe(300);
    t.r.later(1);
    await t.site.talkRefresh();
    expect(t.thread().map((e) => e.id)).toEqual([waiting.id]);
    const f = t.store.talk.read();
    t.store.talk.save({ ...f, entries: [{ ...f.entries[0], got: true, gotAt: t.r.t.now }] });
    t.r.later(30 * DAY + 1);
    await t.site.talkRefresh();
    expect(t.thread()).toEqual([]);
  });

  test("one held reply that can't be noted stops only its own conversation, which keeps its order", async () => {
    const t = await had(), save = t.store.talk.save.bind(t.store.talk);
    t.q.push(await t.message(t.d, "Another."));
    await t.site.tick();
    const other = t.thread()[1].id;
    let bad = "";
    t.store.talk.save = (f) => { if (f.owed?.some((o) => o.id === bad)) throw new Error("can't"); save(f); };
    bad = idAt(t.r.t.now, 1);
    const first = await t.answer(1, { reply_to: t.his.id, text: "First." });
    expect(first).toBe(bad);
    await t.answer(2, { reply_to: t.his.id, text: "Second." });          // the same message: waits its turn
    await t.answer(3, { reply_to: first, text: "Third." });              // to the held one: would find nothing to join
    (t.site as any).hold({ tool: "reply", ids: [idAt(t.r.t.now, 4)], reply_to: other });   // held behind it, of another conversation
    t.r.posted[idAt(t.r.t.now, 4)] = { id: idAt(t.r.t.now, 4), content: "Elsewhere.", components: [], author: { id: BOT } };
    await t.site.talkTick();
    const cain = async () => (await t.says()).filter((x) => x!.from === "cain").map((x) => x!.text);
    expect(await cain()).toEqual(["Elsewhere."]);
    expect(t.store.state().handoffs!.length).toBe(3);
    bad = "";
    await t.site.talkTick();
    expect(await cain()).toEqual(["Elsewhere.", "First.", "Second.", "Third."]);
    expect(t.store.state().handoffs).toEqual([]);
  });

  test("one Cain takes only after 36 days still gets its answer: its id stays as long as it does, and it stays 30 days from then", async () => {
    const t = await setup(), d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Very slow."));
    await t.site.tick();
    const his = t.thread()[0];
    t.r.later(36 * 24 * 60 * MIN);
    await t.site.talkRefresh();
    renameSync(join(t.talkIn, `${his.drop}.json`), join(t.talkIn, `${his.drop}.got`));
    await t.site.talkTick();
    await t.site.talkTick();
    const id = idAt(t.r.t.now, 1);
    t.r.posted[id] = { id, content: "Sorry, late.", components: [], author: { id: BOT } };
    await t.site.captured({ tool: "reply", ids: [id], reply_to: his.id });
    await t.site.bringOwed();
    expect((await t.opened(d)).map((o) => o!.text)).toEqual(["Very slow.", "Sorry, late."]);
  });

  test("while the thread can't be written, no reply still to be noted is pushed out, however many come after it", async () => {
    const t = await had(), save = t.store.talk.save;
    t.store.talk.save = () => { throw new Error("disk full"); };
    await t.answer(1, { reply_to: t.his.id, text: "The first." });
    const hold = (t.site as any), later = Array.from({ length: 99 }, (_, i) => ({ tool: "reply", ids: [String(i + 1)], reply_to: "123", since: t.r.t.now }));
    hold.keepHandoffs([...hold.handoffs(), ...later]);
    await t.site.captured({ tool: "reply", ids: [idAt(t.r.t.now, 2)], reply_to: t.his.id });
    t.store.talk.save = save;
    await t.site.talkTick();
    expect((await t.says()).map((x) => x!.text)).toContain("The first.");
    expect(t.store.state().handoffs).toEqual([]);
  });

  test("the stuck alarm goes once for each new cause, whole, never because one of two recovered, and clears after both", async () => {
    const t = await had(), save = t.store.talk.save;
    const MESSAGE = "a message you sent from your site hasn't reached Cain for 10 minutes; it is tried again", ANSWER = "an answer from Cain couldn't be put on your site; look in Discord";
    t.q.push(await t.message(t.d, "Another."));
    await t.site.tick();
    const tag = t.thread()[1].drop;
    t.r.later(5 * MIN);
    t.store.talk.save = () => { throw new Error("disk full"); };
    await t.answer(1, { reply_to: t.his.id });
    t.r.later(5 * MIN);
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([MESSAGE]);
    t.r.later(5 * MIN);
    await t.site.talkTick();
    expect(t.alarms.raised).toEqual([MESSAGE, `${MESSAGE}; ${ANSWER}`]);
    const said = Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", "site-answers", t.alarms.raised[1]]).stdout.toString();
    expect(said.toLowerCase()).toContain(`${MESSAGE}; ${ANSWER}.`.toLowerCase());   // notice.sh cuts a cause at 160: none of it goes
    t.store.talk.save = save;
    renameSync(join(t.talkIn, `${tag}.json`), join(t.talkIn, `${tag}.got`));
    await (t.site as any).receipts();
    const cleared = t.alarms.cleared;
    (t.site as any).stuckAlarm();
    expect([t.alarms.raised.length, t.alarms.cleared]).toEqual([2, cleared]);
    await t.site.talkTick();
    await t.site.talkTick();
    expect([t.alarms.raised.length, t.alarms.cleared]).toEqual([2, cleared + 1]);
  });

  test("a reply whose ids couldn't be noted is tried again, across a restart, and told after 10 minutes", async () => {
    const t = await had(), save = t.store.talk.save;
    t.store.talk.save = () => { throw new Error("disk full"); };
    await t.answer(1, { reply_to: t.his.id, text: "Thursday." });
    const next = new SiteAnswers((t.site as any).d);
    await next.talkTick();
    expect(t.alarms.raised).toEqual([]);
    t.r.later(10 * MIN);
    await next.talkTick();
    await next.talkTick();
    expect(t.alarms.raised).toEqual(["an answer from Cain couldn't be put on your site; look in Discord"]);
    t.store.talk.save = save;
    const cleared = t.alarms.cleared;
    await next.talkTick();
    await next.talkTick();
    expect((await t.says()).map((x) => x!.text)).toContain("Thursday.");
    expect([t.thread().length, t.alarms.cleared, t.relays.length]).toEqual([2, cleared + 1, 0]);   // once; nothing to remind him of
  });

  test("while the thread can't be read, its own alarm is the only one, and only so many replies wait; the first ones join once it reads", async () => {
    const { KEPT_MAX } = await import("../rootfs/opt/cain/link/talk");
    const t = await had(), good = readFileSync(t.store.talk.path, "utf8"), before = t.alarms.raised.length;
    writeFileSync(t.store.talk.path, "{not json");
    await t.answer(1, { reply_to: t.his.id, text: "Thursday." });
    const link = t.site as any, other = (i: number) => ({ tool: "reply", ids: [String(i + 1)], reply_to: "123" });
    link.keepHandoffs([...link.handoffs(), ...Array.from({ length: KEPT_MAX - 2 }, (_, i) => ({ ...other(i), since: t.r.t.now }))]);
    for (const i of [500, 501, 502]) await t.site.captured(other(i));
    expect(t.store.state().handoffs!.length).toBe(KEPT_MAX);
    link.keepHandoffs(link.handoffs().slice(0, 3));                      // the rest say no more, and each takes a disk write
    for (let i = 0; i < 3; i++) { t.r.later(10 * MIN); await t.site.talkTick(); }
    // The file is put right: neither the running link nor one just started raises an alarm before it notes them.
    writeFileSync(t.store.talk.path, good);
    link.stuckAlarm();
    t.restart();
    (t.site as any).stuckAlarm();
    await t.site.talkTick();
    expect(t.alarms.raised.slice(before)).toEqual(["the conversation kept for your site can't be read; it is left as it is until it is looked at"]);
    expect((await t.says()).map((x) => x!.text)).toContain("Thursday.");
    expect(t.store.state().handoffs).toEqual([]);
  });

  test("talk.json's new marks are his alone, and each is checked", () => {
    const base = { id: "1", from: "you", at: "2026-12-12T10:00:00.000Z", about: null, text: "x", key: "k", nonce: "n" };
    const f = (e: object) => ({ v: 1, entries: [e], said: {} });
    expect(talkFileProblem(f({ ...base, got: true, gotAt: 1, reminded: 2, lateAlarm: true, late: true }))).toBeNull();
    expect(talkFileProblem(f({ ...base, reminded: "soon" }))).not.toBeNull();
    expect(talkFileProblem(f({ ...base, lateAlarm: 1 }))).not.toBeNull();
    expect(talkFileProblem(f({ ...base, from: "cain", nonce: null, late: true }))).not.toBeNull();
    expect(talkFileProblem(f({ ...base, from: "cain", nonce: null, reminded: 1 }))).not.toBeNull();
  });
});

// His tap on a thing his site shows: a message with his device's own signed tap sealed beside the words. The link hands it to
// the calendar App itself, never to Cain's session, and a tap that isn't taken comes back into his talk with why.
describe("his tap on his site", () => {
  const TEXT = "Yes to Team dinner, Thu Jan 14";
  const tapped = async (answers: ({ status: string; him: string } | null)[]) => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const asked: string[][] = [], proofs: any[] = [];
    const deps = (t.site as any).d;
    deps.handTap = async (id: string, user: string) => { asked.push([id, user]); proofs.push(t.site.proof(id)); return answers.length > 1 ? answers.shift()! : answers[0]; };
    deps.link.siteReply = (text: string, to: string, n: string) => t.r.link.siteReply(text, to, n);
    const say = async (said: any, n = nonce(), by = d) => {
      const m = await sealMessage(by.box, by.id, t.inbox, said, new Date(t.r.t.now).toISOString(), n);
      t.q.push({ kind: "message", message: m, sig: await signWithDevice(by.key, messageBytes(m)) });
      await t.site.tick();
      return m;
    };
    const sign = () => signTap(d.key, d.id, { kind: "invitation", id: "abc", answer: "yes" }, ["Team dinner", "one"], new Date(t.r.t.now));
    const send = async () => { const tap = await sign(); return { tap, m: await say({ about: null, text: TEXT, tap }) }; };
    const replies = () => t.r.calls.filter((c) => c.method === "POST" && c.body?.message_reference && c.path === `/channels/${DM}/messages`).map((c) => c.body);
    return { ...t, d, asked, proofs, say, sign, send, replies };
  };

  test("taken: handed to the calendar App once with what his device signed, never to Cain's session; nothing of it shows outside the seal", async () => {
    const t = await tapped([{ status: "sending", him: "Your answer is on its way." }]);
    const { tap, m } = await t.send();
    expect(Object.keys(m).sort()).toEqual(["at", "box", "ct", "device", "iv", "nonce", "purpose", "v"]);
    const e = t.thread();
    expect(t.asked).toEqual([[e[0].id, OWNER]]);
    expect(t.proofs).toEqual([{ tap: tap.t, sig: tap.sig, key: t.store.devices()[0].device_key, label: t.store.devices()[0].label, added: true }]);
    expect(tap.t.shown).toBe(await shownOf(["Team dinner", "one"]));
    expect([t.drops(), t.replies()]).toEqual([[], []]);
    expect(e).toMatchObject([{ from: "you", text: TEXT, got: true }]);
    expect(e[0].drop).toBeUndefined();
    expect(t.r.calls.some((c) => c.method === "POST" && c.body?.content === `Tapped on your site: ${TEXT}`)).toBe(true);
    t.r.later(3 * ANSWER_WAIT_MS);
    await t.site.tick();
    expect(t.asked.length).toBe(1);
    expect([t.relays, t.alarms.raised]).toEqual([[], []]);               // Cain is never asked to answer it
    expect(t.site.proof(e[0].id)).toBeNull();                            // settled: what he signed is kept no longer
  });

  test("what he signed says whether the device is added this moment, only to the calendar App and only for a tap", async () => {
    const t = await tapped([null]);
    await t.say({ about: null, text: "Hello" });
    expect(t.site.proof(t.thread()[0].id)).toBeNull();
    await t.send();
    const id = t.thread()[1].id;
    expect(t.site.proof(id)?.added).toBe(true);
    const { linkRoutes } = await import("../rootfs/opt/cain/link/http");
    const route = linkRoutes({ link: t.r.link, toHarness: async () => true, site: { list: () => [], find: () => ({ status: "", said: "" }), proof: (m) => t.site.proof(m) } });
    const ask = async (caller: any, m: string) => { const url = new URL(`http://link/site-proof?m=${m}`); const r = await route(new Request(url), url, caller, ""); return { status: r.status, body: await r.json() }; };
    expect(await ask("specialist", id)).toEqual({ status: 200, body: t.site.proof(id) as any });
    expect((await ask("specialist", "1")).status).toBe(404);
    expect((await ask("cain", id)).status).toBe(403);
    t.site.remove(t.d.id);
    expect(t.site.proof(id)?.added).toBe(false);
  });

  test("which device words were typed on: only the calendar App may ask, only for typed words, only while the device is added", async () => {
    const t = await tapped([null]);
    const other = await device();
    t.pin(other);
    await t.say({ about: null, text: "Move the dentist to 4" });
    const typed = t.thread()[0].id;
    expect(t.site.from(typed)).toBe(t.d.id);
    await t.send();
    expect([t.site.from(t.thread()[1].id), t.site.from("1")]).toEqual([null, null]);   // a tap is not words, and has its own proof
    const { linkRoutes } = await import("../rootfs/opt/cain/link/http");
    const route = linkRoutes({ link: t.r.link, toHarness: async () => true, site: { list: () => [], find: () => ({ status: "", said: "" }), from: (m) => t.site.from(m) } });
    const ask = async (caller: any, m: string) => { const url = new URL(`http://link/site-from?m=${m}`); const r = await route(new Request(url), url, caller, ""); return { status: r.status, body: await r.json() }; };
    expect(await ask("specialist", typed)).toEqual({ status: 200, body: { device: t.d.id } });
    expect(await ask("specialist", "1")).toEqual({ status: 200, body: { device: null } });
    expect((await ask("cain", typed)).status).toBe(403);
    t.site.remove(t.d.id);
    expect(t.site.from(typed)).toBeNull();
  });

  test("which devices words were typed on after a message: each typed one later than it, never a tap, no device once that is gone", async () => {
    const t = await tapped([null]);
    const other = await device();
    t.pin(other);
    await t.say({ about: null, text: "Move the dentist to 4" });
    const first = t.thread()[0].id;
    await t.send();
    await t.say({ about: null, text: "No, at 5" }, undefined, other);
    expect(t.thread().filter((x: any) => x.from === "you").length).toBe(3);
    const { linkRoutes } = await import("../rootfs/opt/cain/link/http");
    const route = linkRoutes({ link: t.r.link, toHarness: async () => true, site: { list: () => [], find: () => ({ status: "", said: "" }), after: (m) => t.site.after(m) } });
    const ask = async (m: string) => { const url = new URL(`http://link/site-from?m=${m}`); return (await (await route(new Request(url), url, "specialist", "")).json() as any).after; };
    expect([await ask("1"), await ask(first), await ask(t.thread().at(-1)!.id)]).toEqual([[t.d.id, other.id], [other.id], []]);
    t.site.remove(other.id);
    expect(await ask(first)).toEqual([null]);
  });

  test("not taken: the App's words come into his talk as the answer", async () => {
    const why = "That tap wasn't taken: this device isn't added to your site now.";
    const t = await tapped([{ status: "refused", him: why }]);
    await t.send();
    await t.site.bringOwed();
    expect(t.replies().map((b) => b.content)).toEqual([why]);
    const [his, answer] = t.thread();
    expect(answer).toMatchObject({ from: "cain", text: why, answers: his.id });
    expect((await t.opened(t.d)).map((x) => x?.text)).toEqual([TEXT, why]);
    expect(t.drops()).toEqual([]);
  });

  test("the App doesn't say yet: asked again about the same copy, never posted twice, and the rest of his messages go on", async () => {
    const t = await tapped([null, { status: "unread", him: "" }, { status: "refused", him: "That tap wasn't taken." }]);
    await t.send();
    expect(t.replies()).toEqual([]);
    await t.say({ about: null, text: "Still on?" });
    expect(t.drops().length).toBe(1);
    for (let i = 0; i < 4 && !t.replies().length; i++) { t.r.later(TALK_RETRY_MS * 2 ** i + 1000); await t.site.tick(); }
    expect(t.asked.length).toBe(3);
    expect(new Set(t.asked.map((a) => a[0])).size).toBe(1);
    expect(t.proofs[2]).toEqual(t.proofs[0]);
    expect(t.replies().map((b) => b.content)).toEqual(["That tap wasn't taken."]);
    expect(t.r.calls.filter((c) => String(c.body?.content).startsWith("Tapped on your site")).length).toBe(1);
  });

  test("an App that says nothing for long: never told as not delivered, only as not confirmed; after a day he is told it isn't known", async () => {
    const t = await tapped([null]);
    await t.send();
    for (let i = 0; i < 2 * TALK_TRIES_MAX; i++) { t.r.later(2 * ANSWER_WAIT_MS + 1000); await t.site.tick(); }
    expect(t.asked.length).toBeGreaterThan(TALK_TRIES_MAX);
    expect([t.replies(), t.store.site().answers, t.relays]).toEqual([[], [], []]);
    expect(t.alarms.raised).toEqual(["a tap on your site isn't confirmed yet; your calendar shows it once it's done"]);
    t.r.later(TAP_KEEP_MS);
    await t.site.tick();
    expect(t.replies().map((b) => b.content)).toEqual([TAP_UNKNOWN]);
    expect(t.thread()[0].got).toBe(true);
    expect(t.alarms.cleared).toBeGreaterThan(0);
    const n = t.asked.length;
    t.r.later(TAP_KEEP_MS);
    await t.site.tick();
    expect(t.asked.length).toBe(n);
  });

  test("a word that settles a tap ends it; any other, or a refusal with no words for him, is asked again", async () => {
    for (const [status, him, settled] of [...TAP_WORDS.took.map((w) => [w, "", true]), ...TAP_WORDS.not.flatMap((w) => [[w, "Why.", true], [w, "", false]]), ["unread", "Why.", false], ["stale", "Why.", false]] as [string, string, boolean][]) {
      const t = await tapped([{ status, him }]);
      await t.send();
      expect([status, him, t.thread()[0].got === true, t.replies().length]).toEqual([status, him, settled, settled && him ? 1 : 0]);
    }
  });

  test("the reason is posted once, also when the link couldn't note that the tap is done", async () => {
    const t = await tapped([{ status: "refused", him: "That tap wasn't taken." }]);
    const save = t.store.talk.save.bind(t.store.talk);
    let fails = 0;
    t.store.talk.save = (f: any) => { if (f.entries.some((e: any) => e.got) && fails++ < 2) throw new Error("ENOSPC"); return save(f); };
    await t.send();
    for (let i = 0; i < 4; i++) { t.r.later(TALK_RETRY_MS * 2 ** i + 1000); await t.site.tick(); }
    expect(fails).toBeGreaterThan(1);
    expect([t.asked.length, t.replies().length, t.thread()[0].got]).toEqual([1, 1, true]);
  });

  test("a tap in his DM and his talk is never given up on as not delivered, however the asking fails; it ends when the App says", async () => {
    const t = await tapped([null]);
    let broken = true;
    const ask = (t.site as any).d.handTap;
    (t.site as any).d.handTap = async (id: string, user: string) => { if (broken) { t.asked.push([id, user]); throw new Error("ECONNREFUSED"); } return ask(id, user); };
    const { m } = await t.send();
    const key = talkKey(t.d.id, "message", m.nonce);
    for (let i = 0; i < 2 * TALK_TRIES_MAX; i++) { t.r.later(2 * ANSWER_WAIT_MS + 1000); await t.site.tick(); }
    const st = t.store.state();
    expect(st.stuck![key].tries).toBeGreaterThan(TALK_TRIES_MAX);          // past the last try of a message, and still waiting
    expect([!!st.posting![key].tap, st.posting![key].kept, st.nonces[key]]).toEqual([true, true, undefined]);
    expect([t.store.site().answers, t.replies(), t.thread()[0].got]).toEqual([[], [], undefined]);
    broken = false;
    (t.site as any).d.handTap = async () => ({ status: "sending", him: "" });
    t.r.later(2 * ANSWER_WAIT_MS + 1000);
    await t.site.tick();
    expect([t.store.state().stuck?.[key], t.thread()[0].got, t.store.site().answers, t.replies()]).toEqual([undefined, true, [], []]);
  });

  test("the tap's own rule: with its copy in his DM but no entry kept in his talk, a message is given up on after its last try and a tap never is", async () => {
    for (const isTap of [false, true]) {
      const t = await tapped([{ status: "sending", him: "" }]);
      const save = t.store.talk.save.bind(t.store.talk);
      let broken = true;
      t.store.talk.save = (f: any) => { if (broken && f.entries.length) throw new Error("ENOSPC"); return save(f); };
      const m = isTap ? (await t.send()).m : await t.say({ about: null, text: TEXT });
      const key = talkKey(t.d.id, "message", m.nonce);
      for (let i = 0; i < 2 * TALK_TRIES_MAX; i++) { t.r.later(2 * ANSWER_WAIT_MS + 1000); await t.site.tick(); }
      const st = t.store.state();
      expect([isTap, !!st.stuck?.[key], !!st.posting?.[key]?.kept, t.store.site().answers.map((a: any) => a.why), t.asked.length])
        .toEqual([isTap, isTap, false, isTap ? [] : ["Couldn't be delivered"], 0]);
      if (!isTap) continue;
      broken = false;
      t.r.later(2 * ANSWER_WAIT_MS + 1000);
      await t.site.tick();
      expect([t.store.state().stuck?.[key], t.asked.length, t.thread()[0].got, t.store.site().answers]).toEqual([undefined, 1, true, []]);
      expect(t.r.calls.filter((c) => String(c.body?.content).startsWith("Tapped on your site")).length).toBe(1);
    }
  });

  test("past the day, a reply that can't be posted keeps the tap waiting and tried again; it ends in exactly one reply", async () => {
    for (const [answer, words] of [[null, TAP_UNKNOWN], [{ status: "refused", him: "That tap wasn't taken." }, "That tap wasn't taken."]] as [any, string][]) {
      const t = await tapped([null]);
      const { m } = await t.send();
      const key = talkKey(t.d.id, "message", m.nonce);
      const deps = (t.site as any).d, reply = deps.link.siteReply;
      let fails = 0;
      deps.link.siteReply = async (...a: [string, string, string]) => { if (fails < 3) { fails++; throw new Error("Discord 503"); } return reply(...a); };
      t.r.later(TAP_KEEP_MS + 1000);
      if (answer) deps.handTap = async () => answer;
      for (let i = 0; i < 3; i++) { await t.site.tick(); expect([!!t.store.state().stuck?.[key], t.replies(), t.thread()[0].got]).toEqual([true, [], undefined]); t.r.later(POLL_BACKOFF_MAX_MS + 1000); }
      for (let i = 0; i < 3; i++) { await t.site.tick(); t.r.later(POLL_BACKOFF_MAX_MS + 1000); }
      expect([fails, t.replies().map((b) => b.content), t.store.state().stuck?.[key], t.thread()[0].got, t.store.site().answers]).toEqual([3, [words], undefined, true, []]);
    }
  });

  test("a tap signed for another device than the one that sent it is refused: no copy in his DM, nothing asked of the App", async () => {
    const t = await tapped([{ status: "sending", him: "" }]);
    const other = await device();
    t.pin(other);
    const tap = await signTap(t.d.key, other.id, { kind: "invitation", id: "abc", answer: "yes" }, ["Team dinner", "one"], new Date(t.r.t.now));
    const m = await t.say({ about: null, text: TEXT, tap });
    expect([t.asked.length, t.thread().length, t.drops().length]).toEqual([0, 0, 0]);
    expect(t.r.calls.some((c) => String(c.body?.content).startsWith("Tapped on your site"))).toBe(false);
    expect(t.store.site().answers.map((a: any) => [a.nonce, a.state, a.why])).toEqual([[m.nonce, "refused", "Not applied"]]);
    expect(t.logs.some((l) => l.includes(TAP_NOT_SENDER))).toBe(true);
  });

  test("words never make a tap, and a broken one doesn't open", async () => {
    const t = await tapped([{ status: "sending", him: "" }]);
    await t.say({ about: null, text: TEXT });
    expect([t.asked.length, t.drops().length]).toEqual([0, 1]);
    const tap = await t.sign();
    for (const bad of [null, "invitation", { ...tap, sig: "" }, { ...tap, t: { ...tap.t, purpose: "heycain-message" } }]) await t.say({ about: null, text: "x", tap: bad });
    expect([t.asked.length, t.drops().length, t.thread().length]).toEqual([0, 1, 1]);
  });
});

// A card of the calendar App that comes with something for his site to show (a change he typed there): while the card is
// open it is an entry of Cain's in his talk with the App's own strings and the label of each answer, sealed like the rest.
describe("a card he can answer on his site with a signed tap", () => {
  const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
  const SITE = { kind: "change", id: "n0nce-1", strings: ["Change your calendar? Add Dentist, today, 3:00 to 4:00 (Gmail)", 'Exactly: add "Dentist" on Gmail; starts 2026-11-11 15:00; ends 2026-11-11 16:00', "Answers: Do it / Not now"], answers: ["do", "not"] };
  const ROWS = [{ type: 1, components: [btn("Do it", "k:a:n0nce-1"), btn("Not now", "k:d:n0nce-1")] }];
  const offered = async (site: unknown = SITE, rows = ROWS) => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.boxNote(d));
    await t.site.tick();
    (t.site as any).d.link.siteOffers = () => t.r.link.siteOffers();
    const card = await t.r.link.addCard({ text: "**Change your calendar?** Add Dentist", rows, kind: "card", ordinary: ["k:a:n0nce-1", "k:d:n0nce-1"], site });
    const id = await t.r.link.show(card, { item: "none" });
    await t.site.talkRefresh();
    return { t, d, id };
  };

  test("it is in his talk with exactly the App's strings, opens on his device, and isn't offered the old way", async () => {
    const { t, d, id } = await offered();
    const offer = { kind: "change", id: "n0nce-1", strings: SITE.strings, answers: { do: "Do it", not: "Not now" } };
    expect(t.thread().map((e) => [e.id, e.from, e.text, e.offer])).toEqual([[id, "cain", SITE.strings[0], offer]]);
    expect((await t.opened(d)).map((e) => e?.offer)).toEqual([offer]);
    expect(talkFileProblem(t.store.talk.read())).toBeNull();
    // Needs you never offers it: a press with no signed tap is not the way to answer it.
    expect(t.store.site().offers[id]).toBeUndefined();
    // His device signs those strings: the digest the App checks is over exactly what was sealed.
    const tap = await signTap(d.key, d.id, { kind: "change", id: "n0nce-1", answer: "do" }, (await t.opened(d))[0]!.offer!.strings);
    expect(tap.t.shown).toBe(await shownOf(SITE.strings));
  });

  test("an id that ends in the App's mark of the plan has the buttons of its card, and is offered whole", async () => {
    const id = `n0nce-1-${"0a1b2c3d".repeat(4)}`;
    const { t } = await offered({ ...SITE, id });
    expect(t.thread().map((e) => e.offer)).toEqual([{ kind: "change", id, strings: SITE.strings, answers: { do: "Do it", not: "Not now" } }]);
    for (const other of [`n0nce-2-${"0a1b2c3d".repeat(4)}`, "n0nce-1-0a1b2c3d"]) expect((await offered({ ...SITE, id: other })).t.thread()).toEqual([]);
  });

  test("once the card's buttons come off, the entry stays as words and the offer goes", async () => {
    const { t, d, id } = await offered();
    await t.r.link.editButtons(Number(Object.keys(t.r.state().cards)[0]), []);
    await t.site.talkRefresh();
    expect(t.thread().map((e) => [e.id, e.text, e.offer])).toEqual([[id, SITE.strings[0], undefined]]);
    expect((await t.opened(d)).map((e) => [e?.text, e?.offer])).toEqual([[SITE.strings[0], undefined]]);
  });

  test("what isn't whole is no offer, by the one rule the page reads it by: the card still goes, and his talk stays whole", async () => {
    const other = [{ type: 1, components: [btn("Do it", "k:a:someone-else"), btn("Not now", "k:d:n0nce-1")] }];
    const rows = (id: string, label = "Do it") => [{ type: 1, components: [btn(label, `k:a:${id}`), btn("Not now", `k:d:${id}`)] }];
    for (const [site, r] of [[null, ROWS], ["yes", ROWS], [{ ...SITE, strings: [] }, ROWS], [{ ...SITE, strings: [7] }, ROWS], [{ ...SITE, answers: "do" }, ROWS], [{ ...SITE, id: 5 }, ROWS], [SITE, other],
      [{ ...SITE, id: "a.b" }, rows("a.b")], [{ ...SITE, id: "a:b" }, rows("a:b")], [{ ...SITE, kind: "Change" }, ROWS], [SITE, rows("n0nce-1", "D".repeat(41))],
      [{ ...SITE, strings: ["x".repeat(601)] }, ROWS]] as [unknown, typeof ROWS][]) {
      const { t, id } = await offered(site, r);
      expect([JSON.stringify(site), t.r.link.siteOffers().length, t.thread().length, typeof id]).toEqual([JSON.stringify(site), 0, 0, "string"]);
      expect(talkFileProblem(t.store.talk.read())).toBeNull();
    }
    // Extra fields of the App's are not carried: only the four parts, as checked.
    const { t } = await offered({ ...SITE, more: 1 });
    expect(Object.keys(t.thread()[0].offer!)).toEqual(["kind", "id", "strings", "answers"]);
  });

  test("an offer the link's records hold that isn't one is left out of his talk and logged; the file never takes it", async () => {
    const { t, id } = await offered();
    const good = t.r.link.siteOffers()[0].offer;
    for (const bad of [{ ...good, id: "a.b" }, { ...good, kind: "Change" }, { ...good, answers: { do: "D".repeat(41) } }, { ...good, strings: [] }]) {
      (t.site as any).d.link.siteOffers = () => [{ message: id, offer: bad }];
      await t.site.talkRefresh();
      expect([t.thread().map((e) => e.offer), talkFileProblem(t.store.talk.read())]).toEqual([[undefined], null]);
    }
    expect(t.logs.filter((l) => l.includes("isn't one; left out")).length).toBe(4);
    (t.site as any).d.link.siteOffers = () => [{ message: id, offer: good }];
    await t.site.talkRefresh();
    expect(t.thread()[0].offer).toEqual(good);
  });

  test("a tap on it closes the card on every device at once; taken, it stays closed; not taken, it is back with why under his answer", async () => {
    for (const [answers, back] of [[[{ status: "sending", him: "" }], false], [[null, null, { status: "refused", him: "That tap wasn't taken." }], true], [[null, { status: "error", him: "It couldn't be done." }], true]] as [any[], boolean][]) {
      const { t, d, id } = await offered();
      const deps = (t.site as any).d;
      let asked = 0;
      deps.handTap = async () => { asked++; return answers.length > 1 ? answers.shift() : answers[0]; };
      deps.link.siteReply = (text: string, to: string, n: string) => t.r.link.siteReply(text, to, n);
      const offer = (await t.opened(d))[0]!.offer!;
      const tap = await signTap(d.key, d.id, { kind: offer.kind, id: offer.id, answer: "do" }, offer.strings, new Date(t.r.t.now));
      const m = await sealMessage(d.box, d.id, t.inbox, { about: null, text: "Do it", tap }, new Date(t.r.t.now).toISOString(), nonce());
      t.q.push({ kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) });
      await t.site.tick();
      await t.site.talkTick();
      // While the App hasn't said, and once it took it: no offer on any device, though the card's buttons are still up in Discord.
      expect([t.r.link.siteOffers().length, t.thread().find((e) => e.id === id)!.offer]).toEqual([1, undefined]);
      for (let i = 0; i < 3; i++) { t.r.later(2 * ANSWER_WAIT_MS + 1000); await t.site.tick(); await t.site.talkTick(); }
      const mine = t.thread().find((e) => e.from === "you")!;
      expect([back, asked >= answers.length, mine.got, !!t.thread().find((e) => e.id === id)!.offer]).toEqual([back, true, true, back]);
      if (back) expect(t.r.calls.filter((c) => c.body?.message_reference?.message_id === mine.id).map((c) => c.body.content)).toEqual([answers[0].him]);
    }
  });

  test("a kept talk file with an offer that isn't one loses that offer only: the thread still loads, with the entry as words", async () => {
    const { t, id } = await offered();
    const f = JSON.parse(readFileSync(t.store.talk.path, "utf8"));
    f.entries[0].offer = { ...f.entries[0].offer, id: "a.b" };
    writeFileSync(t.store.talk.path, JSON.stringify(f));
    (t.site as any).d.link.siteOffers = () => [];
    expect(t.thread().map((e) => [e.id, e.text, e.offer])).toEqual([[id, SITE.strings[0], undefined]]);
    await t.site.talkRefresh();
    expect([t.alarms.raised, talkFileProblem(t.store.talk.read())]).toEqual([[], null]);
  });

  test("a card that comes, and one answered in Discord, changes his talk by itself: no wait for the next poll", async () => {
    const { t, d, id } = await offered();
    const card = Number(Object.keys(t.r.state().cards)[0]);
    await t.r.link.editButtons(card, []);
    t.site.soon();                                   // what every save of the link's records does (main.ts)
    await sleep(700);
    expect(t.thread().map((e) => [e.id, e.offer])).toEqual([[id, undefined]]);
    expect((await t.opened(d)).map((e) => e?.offer)).toEqual([undefined]);
    const next = await t.r.link.addCard({ text: "**Change your calendar?** Add Swim", rows: [{ type: 1, components: [btn("Do it", "k:a:n0nce-2"), btn("Not now", "k:d:n0nce-2")] }],
      kind: "card", ordinary: ["k:a:n0nce-2", "k:d:n0nce-2"], site: { ...SITE, id: "n0nce-2" } });
    const shown = await t.r.link.show(next, { item: "none" });
    t.site.soon();
    await sleep(700);
    expect(t.thread().map((e) => [e.id, e.offer?.id])).toEqual([[id, undefined], [shown, "n0nce-2"]]);
  });
});

// What came of a change he typed there, and Undo (the calendar App's `end`): under the card he said yes on, in its entry.
describe("what came of his change, on his site", () => {
  const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
  const row = (...b: any[]) => [{ type: 1, components: b }];
  const MARK = "-" + "0f".repeat(16);                                           // both ids end in the App's mark of the plan
  const ASK = { kind: "change", id: "n0nce-1" + MARK, strings: ["Change your calendar? Add Dentist", "Answers: Do it / Not now"], answers: ["do", "not"] };
  const UNDO = { kind: "undo", id: "u-1" + MARK, strings: ["Done. Added Dentist", "Answers: Undo"], answers: ["undo"] };
  const OFFER = { kind: "undo", id: UNDO.id, strings: UNDO.strings, answers: { undo: "Undo" } };
  const asked = async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.boxNote(d));
    await t.site.tick();
    const link = (t.site as any).d.link;
    link.siteOffers = () => t.r.link.siteOffers();
    link.siteEnds = () => t.r.link.siteEnds();
    const card = await t.r.link.addCard({ text: "**Change your calendar?** Add Dentist", rows: row(btn("Do it", "k:a:n0nce-1"), btn("Not now", "k:d:n0nce-1")), kind: "card", ordinary: [], site: ASK });
    const id = await t.r.link.show(card, { item: "none" });
    await t.site.talkRefresh();
    // His yes: the App takes the buttons off, then sends what came of it.
    await t.r.link.editButtons(card, []);
    const came = (end: unknown, more: object = {}) => t.r.link.addCard({ text: "**Done.** Added Dentist", rows: [], kind: "reply", end, ...more });
    const done = (n = 3) => came({ id: "n0nce-1", n, text: "Done. Added Dentist" }, { rows: row(btn("Undo", "k:c:u-1")), ordinary: ["k:c:u-1"], site: UNDO });
    const entries = async () => { await t.site.talkRefresh(); return (await t.opened(d)).map((e) => [e?.text, e?.offer]); };
    return { t, d, id, came, done, entries };
  };

  test("it takes the place of the card's words, sealed, with Undo to sign, before Cain shows the receipt and after", async () => {
    const { t, id, done, entries } = await asked();
    const receipt = await done();
    expect(await entries()).toEqual([["Done. Added Dentist", OFFER]]);
    expect([t.thread().map((e) => e.id), talkFileProblem(t.store.talk.read())]).toEqual([[id], null]);
    await t.r.link.show(receipt, { item: "none" });
    expect(await entries()).toEqual([["Done. Added Dentist", OFFER]]);          // one entry, not a second for the receipt
    expect(t.r.link.siteOffers()).toEqual([]);
    await t.r.link.editButtons(receipt, []);                                    // used, there or in Discord
    expect(await entries()).toEqual([["Done. Added Dentist", undefined]]);
  });

  test("the newest word stands whatever order they came in, and an Undo that has run out is no offer", async () => {
    const { t, came, done, entries } = await asked();
    await came({ id: "n0nce-1", n: 7, text: "Undone. It is back." });
    await done(3);
    expect(await entries()).toEqual([["Undone. It is back.", undefined]]);
    const b = await asked();
    await b.came({ id: "n0nce-1", n: 3, text: "Done." }, { rows: row(btn("Undo", "k:c:u-1")), ordinary: [], site: UNDO, expires: new Date(b.t.r.t.now + 1000).toISOString() });
    expect((await b.entries())[0][1]).toEqual(OFFER);
    b.t.r.later(2000);
    expect((await b.entries())[0]).toEqual(["Done.", undefined]);
    expect(t.logs.filter((l) => l.includes("couldn't seal"))).toEqual([]);
  });

  test("his tap on Undo closes it at once, and words that aren't whole are dropped with the card still sent", async () => {
    const { t, came, done, entries } = await asked();
    await done();
    (t.site as any).answered.add(`undo:${UNDO.id}`);                                    // handTap: at the App, or taken
    expect(await entries()).toEqual([["Done. Added Dentist", undefined]]);
    const b = await asked();
    for (const bad of [7, "x", {}, { id: "a.b", n: 1, text: "x" }, { id: "n0nce-1", n: 1.5, text: "x" }, { id: "n0nce-1", n: 1, text: " " }, { id: "n0nce-1", n: 1, text: "x".repeat(3001) }])
      expect(typeof (await b.came(bad))).toBe("number");
    expect(b.t.r.link.siteEnds()).toEqual([]);
    expect((await b.entries()).map((e) => e[0])).toEqual([ASK.strings[0]]);
    expect(typeof came).toBe("function");
  });

  test("an entry no longer kept comes back at the time of its outcome, and leaves for good with that age", async () => {
    const { t, id, done } = await asked();
    await done();
    const f = t.store.talk.read();
    f.entries = [];
    t.store.talk.save(f);
    await t.site.talkRefresh();
    expect(t.thread().map((e) => [e.id, e.text])).toEqual([[id, "Done. Added Dentist"]]);
    t.r.later(31 * 86400_000);
    for (let i = 0; i < 2; i++) { await t.site.talkRefresh(); expect(t.thread()).toEqual([]); }
  });

  test("it stays in the one entry when the card he said yes on, then the first receipt, is no longer kept", async () => {
    const { t, id, came, done } = await asked();
    const DAY = 86400_000, tidy = () => t.r.link.addCard({ text: "Another", rows: [], kind: "reply" });
    t.r.later(10 * DAY);
    await t.r.link.show(await done(3), { item: "none" });
    await t.site.talkRefresh();
    t.r.later(20 * DAY);
    await t.r.link.show(await came({ id: "n0nce-1", n: 4, text: "Undone. It is back." }), { item: "none" });
    await t.site.talkRefresh();
    for (const days of [6, 10, 10]) {                                             // the card goes, then the first receipt
      t.r.later(days * DAY);
      await tidy();
      await t.site.talkRefresh();
      expect(t.r.link.siteEnds().map((x) => x.message)).toEqual([id]);
      expect(t.thread().filter((e) => e.text.startsWith("Done") || e.text.startsWith("Undone")).length).toBeLessThan(2);
    }
    await came({ id: "n0nce-1", n: 5, text: "Undone. Read again." });             // a word this late is still under it
    expect(t.r.link.siteEnds()).toMatchObject([{ message: id, text: "Undone. Read again." }]);
  });

  test("it changes his talk by itself, with no wait for the next poll", async () => {
    const { t, done } = await asked();
    await t.site.talkRefresh();
    await done();
    t.site.soon();
    await sleep(700);
    expect(t.thread().map((e) => [e.text, e.offer?.kind])).toEqual([["Done. Added Dentist", "undo"]]);
  });
});
