// Cain 0.29.0: talking to Cain on the site, the Pi's side (link/site.ts settleTalk and captured, link/talk.ts, the
// seam in link/core.ts, the broker's hand-over in discord/broker.ts and discord/site-in.ts, and gate/plugin.ts
// entryText). A fake Worker queue, fake device keys and box keys, and the link rig; no real token or key is read.
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_LAPSE_MS, deviceIdOf, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import {
  type BoxNote, boxBytes, CUT_TAIL, ENTRY_TEXT_MAX, makeBoxPair, type Message, messageBytes, openEntry, rawOf, sealMessage, talkProblem, THREAD_MAX,
} from "../rootfs/opt/cain/surface/shared/talk";
import { SUPPRESS_NOTIFICATIONS, stableNonce } from "../rootfs/opt/cain/link/core";
import { POLL_IDLE_MS, POLL_OPEN_MS, SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { TALK_BYTES_MAX } from "../rootfs/opt/cain/link/talk";
import { entryParts } from "../rootfs/opt/cain/gate/plugin";
import { noteOf, partNotes } from "../rootfs/opt/cain/hooks/discord-sent";
import { BrokerSession } from "../rootfs/opt/cain/discord/broker";
import { dropProblem, SITE_IN_KEEP_MS, SiteInbox } from "../rootfs/opt/cain/discord/site-in";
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
  const w = { entries: [] as any[], acks: [] as number[], seq: 0, clock: 1_700_000_000_000 };
  const fetch = async (url: any, init: any) => {
    const u = new URL(String(url));
    if (u.pathname === "/answers") return Response.json(w.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), reads === null ? {} : { headers: { "x-surface-reads": reads } });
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
  const r = rig({ extra: { talkSent: (n: any) => hold.site!.captured(n), siteSaid: (id: string) => hold.site!.saidOnSite(id),
    talkReplied: (id: string) => hold.site!.repliedTo(id) } });
  const dir = mkdtempSync(join(tmpdir(), "cain-talk-"));
  const talkIn = join(dir, "site-talk", "in");
  const folders: string[] = [];
  const store = new SiteStore(dir);
  const q = worker();
  const logs: string[] = [];
  const site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e),
      siteTalk: (text, n) => r.link.siteTalk(text, n) },
    load: () => r.state(), store, now: () => r.t.now, fetch: q.fetch as any,
    tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: (l) => { logs.push(l); },
    talkIn, folder: (d) => { folders.push(d); mkdirSync(d, { recursive: true }); },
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
  return { r, store, q, site, logs, pin, message, boxNote, posts, thread, drops, opened, inbox, talkIn, folders, dir };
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
    expect(p[0].body.nonce).toBe(stableNonce("site-talk", env.message.nonce));
    expect(p[0].body.enforce_nonce).toBe(true);
    expect(p[0].body.allowed_mentions).toEqual({ parse: [] });
    const id = t.r.last().id;
    expect(t.r.state().messages[id]).toBeUndefined();                   // never a card or notice of the link's
    expect(t.site.saidOnSite(id)).toBe(true);
    // The drop for the broker: root's file, its fields exactly, his own time.
    expect(t.drops()).toEqual([`${env.message.nonce}.json`]);
    const drop = JSON.parse(readFileSync(join(t.talkIn, `${env.message.nonce}.json`), "utf8"));
    expect(drop).toEqual({ chat_id: DM, message_id: id, user: OWNER, user_id: OWNER, ts: env.message.at, text, about: null });
    // (The rig's DM and owner ids are short stand-ins; with real snowflakes the broker's own check passes it.)
    expect(dropProblem({ ...drop, chat_id: "100000000000000001", user_id: "100000000000000002" })).toBeNull();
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

  test("his DM not taking the copy: retry, the cursor stays; the retry posts once, even past its 10 minutes", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const env = await t.message(d, "Try me.");
    const seq = t.q.push(env);
    t.r.failing.add(`POST /channels/${DM}/messages`);
    expect(await t.site.tick()).toBe(0);
    expect(t.store.state().cursor).toBe(0);
    expect(t.store.state().posting?.[env.message.nonce]).toBeDefined();
    t.r.failing.clear();
    t.r.later(12 * MIN);                                                // its clock check is behind it: it was taken already
    expect(await t.site.tick()).toBe(1);
    expect(t.store.state().cursor).toBe(seq);
    expect(t.posts().filter((c) => c.body.nonce === stableNonce("site-talk", env.message.nonce)).length).toBe(2);   // the failed try and this one
    expect(Object.values(t.r.posted).filter((m: any) => String(m.content).startsWith("From your site")).length).toBe(1);
    expect(t.store.state().posting?.[env.message.nonce]).toBeUndefined();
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
    expect(await t.site.tick()).toBe(0);
    refuse = false;
    t.r.later(MIN);
    expect(await t.site.tick()).toBe(1);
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
    // b sees nothing: the entry is a's alone (fix round 1), and stays so once b's box key is known.
    expect((await t.opened(b))[0]).toBeNull();
    const note = await t.boxNote(b);
    t.q.push(note);
    await t.site.tick();
    expect(t.store.devices().find((x) => x.id === b.id)).toMatchObject({ box: b.boxRaw });
    expect(await t.opened(b)).toEqual([null]);
    expect(Object.keys(t.store.site().talk!.thread[0].keys)).toEqual([a.id]);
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
    for (const [reads, on] of [[null, false], ["3,4,5,6", false], ["3,4,5,6,7", true]] as const) {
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
    }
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
    expect(t.store.site().seq).toBeGreaterThan(seq);                  // its row on the devices list
    expect(Object.keys(t.store.site().talk!.thread[0].keys)).toEqual([d.id]);   // fix round 1: d's message, d's alone
  });

  test("kept to its bounds: the last 40 entries, none older than 30 days, and under 256 KB sealed (the oldest go)", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Start."));
    await t.site.tick();
    const his = t.thread()[0].id;
    // Long answers of four-byte characters: 40 of them seal past 256 KB.
    const long = "\u{1F600}".repeat(ENTRY_TEXT_MAX);
    for (let i = 0; i < 45; i++) {
      t.r.later(1000);
      await t.r.link.sent({ tool: "reply", ids: [idAt(t.r.t.now, i)], question: false, call: `c${i}`, reply_to: his, text: long });
    }
    const kept = t.thread();
    expect(kept.length).toBe(THREAD_MAX);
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

describe("0.29.0: Cain's answers join the thread", () => {
  async function talking() {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Can you look at the fence?", { about: "Fence repair" }));
    await t.site.tick();
    const his = t.thread()[0];
    return { ...t, d, his };
  }
  const reply = (t: Awaited<ReturnType<typeof talking>>, n: number, o: { reply_to?: string; text?: string; tool?: "reply" | "edit"; ids?: string[] } = {}) =>
    t.r.link.sent({ tool: o.tool ?? "reply", ids: o.ids ?? [idAt(t.r.t.now, n)], question: false, call: `call-${n}`,
      ...(o.reply_to ? { reply_to: o.reply_to } : {}), text: o.text ?? `Answer ${n}.` });

  test("a reply to his site message joins as Cain's, its drop goes, and his device opens it; a reply to that answer joins too", async () => {
    const t = await talking();
    expect(t.drops().length).toBe(1);
    t.r.later(MIN);
    await reply(t, 1, { reply_to: t.his.id, text: "Yes, I'll look tomorrow." });
    const th = t.thread();
    expect(th.length).toBe(2);
    expect(th[1]).toMatchObject({ id: idAt(t.r.t.now, 1), from: "cain", about: "Fence repair", text: "Yes, I'll look tomorrow.", nonce: null, answers: t.his.id });
    expect(th[0].answered).toBe(true);
    expect(t.drops()).toEqual([]);
    expect(await t.opened(t.d)).toMatchObject([{ from: "you" }, { from: "cain", text: "Yes, I'll look tomorrow." }]);
    await reply(t, 2, { reply_to: idAt(t.r.t.now, 1), text: "Also the gate." });
    expect(t.thread().map((e) => e.text)).toEqual(["Can you look at the fence?", "Yes, I'll look tomorrow.", "Also the gate."]);
    expect(t.thread()[2].answers).toBe(t.his.id);
    // The same note sent again (its answer lost) adds nothing.
    await reply(t, 2, { reply_to: idAt(t.r.t.now, 1), text: "Also the gate." });
    expect(t.thread().length).toBe(3);
    // Fast polling after an answer, too.
    expect(t.site.interval()).toBe(POLL_OPEN_MS);
  });

  test("no reply_to: joins only while his message waits for its first answer and was posted within 30 minutes", async () => {
    const t = await talking();
    t.r.later(5 * MIN);
    await reply(t, 1);
    expect(t.thread().length).toBe(2);
    await reply(t, 2);                                                  // he has his answer: a plain reply is something else
    expect(t.thread().length).toBe(2);
    const late = await talking();
    late.r.later(31 * MIN);
    await reply(late, 1);
    expect(late.thread().length).toBe(1);
  });

  test("other replies, and edits, stay out", async () => {
    const t = await talking();
    const card = ((await t.r.link.ask({ text: "Book it?", options: ["Yes", "No"], item: "none" })) as any).message;
    await reply(t, 1, { reply_to: card });
    await reply(t, 2, { reply_to: t.r.his("plain DM").id });
    await reply(t, 3, { tool: "edit", ids: [t.his.id], text: "edited" });
    expect(t.thread().length).toBe(1);
    expect(t.drops().length).toBe(1);
  });

  test("fix round 1: a short reply sent in Discord parts is one entry; a long one goes whole, in ordered parts under one reply id", async () => {
    const t = await talking();
    const ids = [idAt(t.r.t.now, 1), idAt(t.r.t.now, 2)];
    await reply(t, 1, { reply_to: t.his.id, ids, text: "Short, though Discord took it in two." });
    expect(t.thread()[1]).toMatchObject({ id: ids[0], parts: ids, text: "Short, though Discord took it in two." });
    expect(t.thread()[1].part).toBeUndefined();
    // A long one: the note carries part 0 of n, and each later part comes as a note of its own (partNotes).
    const long = Array.from({ length: 800 }, (_, k) => `word${k}`).join(" ");   // past ENTRY_TEXT_MAX: three parts
    const { parts, n } = entryParts(long);
    expect(n).toBe(3);
    expect(parts.join("")).toBe(long);                                  // nothing cut, nothing added
    const lids = [idAt(t.r.t.now, 11), idAt(t.r.t.now, 12), idAt(t.r.t.now, 13), idAt(t.r.t.now, 14)];
    await t.r.link.sent({ tool: "reply", ids: lids, question: false, call: "long", reply_to: t.his.id, text: parts[0], part: { i: 0, n } });
    // Part 2 before part 1 (a note sent again late): kept in order all the same.
    await t.r.link.sent({ tool: "reply", ids: lids, call: "long", reply_to: t.his.id, text: parts[2], part: { i: 2, n } });
    await t.r.link.sent({ tool: "reply", ids: lids, call: "long", reply_to: t.his.id, text: parts[1], part: { i: 1, n } });
    await t.r.link.sent({ tool: "reply", ids: lids, call: "long", reply_to: t.his.id, text: parts[1], part: { i: 1, n } });   // again: nothing new
    const mine = t.thread().filter((e) => e.part?.reply === lids[0]);
    expect(mine.map((e) => [e.id, e.part!.i, e.part!.n])).toEqual([[lids[0], 0, 3], [lids[2], 2, 3], [lids[1], 1, 3]]);
    expect(mine.every((e) => e.answers === t.his.id && e.device === t.d.id)).toBe(true);
    expect(talkProblem(t.store.site().talk)).toBeNull();
    const open = (await t.opened(t.d)).filter((o) => o?.part?.reply === lids[0]);
    expect(open.sort((a, b) => a!.part!.i - b!.part!.i).map((o) => o!.text).join("")).toBe(long);
    expect(JSON.stringify(t.thread())).not.toContain(CUT_TAIL);
    // A later part whose first part never came waits, and joins once it does.
    const xids = [idAt(t.r.t.now, 21), idAt(t.r.t.now, 22), idAt(t.r.t.now, 23)];
    await t.r.link.sent({ tool: "reply", ids: xids, call: "early", reply_to: t.his.id, text: parts[1], part: { i: 1, n } });
    expect(t.thread().some((e) => e.part?.reply === xids[0])).toBe(false);
    await t.r.link.sent({ tool: "reply", ids: xids, question: false, call: "early", reply_to: t.his.id, text: parts[0], part: { i: 0, n } });
    expect(t.thread().filter((e) => e.part?.reply === xids[0]).map((e) => e.part!.i)).toEqual([0, 1]);
    // A reply to its second part is a reply in the thread.
    await reply(t, 31, { reply_to: lids[1] });
    expect(t.thread().at(-1)).toMatchObject({ from: "cain", answers: t.his.id });
  });

  test("fix round 1: a whole long text given at once (keeper.sh reply, an older note) is parted the same way", async () => {
    const t = await talking();
    const long = "line of text ".repeat(500);
    const ids = [idAt(t.r.t.now, 1), idAt(t.r.t.now, 2), idAt(t.r.t.now, 3)];
    await reply(t, 1, { reply_to: t.his.id, ids, text: long });
    const mine = t.thread().filter((e) => e.from === "cain");
    expect(mine.map((e) => e.id)).toEqual(ids);
    expect(mine.map((e) => e.text).join("")).toBe(long);
  });

  test("keeper.sh reply (Link.reply) to his site message joins the thread too", async () => {
    const t = await talking();
    const out = await t.r.link.reply({ text: "Here it is: https://example.com/fence", replyTo: t.his.id });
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
});

describe("0.29.0: the note of what went out carries its text", () => {
  test("fix round 1: noteOf carries the first part, partNotes each later one in order; every note fits the socket, nothing cut", () => {
    const answer = [{ type: "text", text: "sent (id: 1300000000000000777)" }];
    const input = (text: string) => ({ tool_name: "mcp__plugin_discord_discord__reply", tool_input: { chat_id: "1300000000000000001", text, reply_to: "1300000000000000002" }, tool_response: answer });
    const short = noteOf(input("Moved swim."), Date.now(), {})!;
    expect(short.text).toBe("Moved swim.");
    expect(short.part).toBeUndefined();
    expect(partNotes(short, "Moved swim.")).toEqual([]);
    for (const text of ["a".repeat(7000), "\u{1F600}".repeat(4000), "\u0001".repeat(ENTRY_TEXT_MAX)]) {
      const note = noteOf(input(text), Date.now(), {})!;
      const rest = partNotes(note, text);
      expect(note.part).toEqual({ i: 0, n: rest.length + 1 });
      expect([note.text, ...rest.map((p) => p.text)].join("")).toBe(text);
      expect(rest.map((p) => p.part.i)).toEqual(rest.map((_, k) => k + 1));
      expect(rest.every((p) => p.reply_to === "1300000000000000002" && p.call === note.call)).toBe(true);
      for (const x of [note, ...rest]) expect(Buffer.byteLength(JSON.stringify(x))).toBeLessThan(16_384);
    }
    // Bounded: past REPLY_PARTS_MAX parts, n still counts them all, and only the first are carried (the site says incomplete).
    const huge = entryParts("b".repeat(ENTRY_TEXT_MAX * 12));
    expect([huge.parts.length, huge.n]).toEqual([10, 12]);
  });
});

describe("0.29.0: the broker hands his session a message from his site", () => {
  function session(o: { ready?: boolean } = {}) {
    const out: any[] = [], logs: string[] = [];
    let heard = 0;
    const s = new BrokerSession({
      toClient: (l) => out.push(JSON.parse(l)), toServer: () => {}, close: () => {}, gate: async () => ({ kind: "pass", did: "posted" }),
      sent: () => {}, readsOk: () => "", outbox: { make: () => ({ dir: "", paths: [] }), drop: () => {} }, log: (l) => logs.push(l), session: "s",
      heard: () => { heard++; },
    });
    if (o.ready !== false) {
      // Claude Code's initialize, answered: the session is ready.
      void s.fromClient(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
      s.fromServer(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { capabilities: {} } }));
      out.length = 0;
    }
    return { s, out, logs, heard: () => heard };
  }
  const drop = (n: number, o: Partial<Record<string, unknown>> = {}) => ({ chat_id: DM.padStart(18, "1"), message_id: `13000000000000007${String(n).padStart(2, "0")}`,
    user: "dane", user_id: OWNER.padStart(18, "1"), ts: "2026-12-09T12:00:00.000Z", text: `Message ${n}`, about: null, ...o });

  test("one channel notification: his text (the item in front), the copy's ids, his time, via site; heard", () => {
    const k = session();
    expect(k.s.siteMessage(drop(1, { about: "Fence repair" }) as any)).toBe(true);
    expect(k.out).toEqual([{ jsonrpc: "2.0", method: "notifications/claude/channel", params: {
      content: "About Fence repair: Message 1",
      meta: { chat_id: DM.padStart(18, "1"), message_id: "1300000000000000701", user: "dane", user_id: OWNER.padStart(18, "1"), ts: "2026-12-09T12:00:00.000Z", via: "site" } } }]);
    expect(k.heard()).toBe(1);
    expect(k.s.siteMessage(drop(2) as any)).toBe(true);
    expect(k.out[1].params.content).toBe("Message 2");
    // Before Claude Code's initialize is answered there is no one to hand it to.
    expect(session({ ready: false }).s.siteMessage(drop(3) as any)).toBe(false);
  });

  function inbox() {
    const dir = mkdtempSync(join(tmpdir(), "cain-site-in-"));
    const logs: string[] = [];
    const clock = { now: Date.now() };
    const why = { now: null as string | null };
    const box = new SiteInbox({ dir, now: () => clock.now, log: (l) => logs.push(l), why: () => why.now });
    const put = (n: number, ageMs: number, body: unknown = drop(n)) => {
      const name = `${String(n).padStart(32, "0")}.json`;
      writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body));
      const t = new Date(clock.now - ageMs);
      utimesSync(join(dir, name), t, t);
      return name;
    };
    return { dir, logs, clock, why, box, put };
  }

  test("oldest first, once per connection; a new connection gets them again; files stay until taken or 10 minutes old", () => {
    const b = inbox();
    b.put(2, 1_000);
    b.put(1, 5_000);
    const got: string[] = [];
    const conn = (name: string) => ({ name, hand: (d: any) => { got.push(`${name}:${d.text}`); return true; } });
    expect(b.box.tick(conn("a"))).toBe(2);
    expect(got).toEqual(["a:Message 1", "a:Message 2"]);
    expect(b.box.tick(conn("a"))).toBe(0);
    expect(b.box.tick(conn("b"))).toBe(2);                               // his session restarted before answering
    // Fix round 1: each one handed carries a mark the link reads (handed: delivered to Cain).
    const one = `${"1".padStart(32, "0")}.json`, two = `${"2".padStart(32, "0")}.json`;
    expect(readdirSync(b.dir).sort()).toEqual([one, `${one}.handed`, two, `${two}.handed`]);
    b.clock.now += SITE_IN_KEEP_MS;
    b.box.tick(conn("b"));
    expect(readdirSync(b.dir)).toEqual([]);                             // handed, so delivered: no failure mark
    expect(b.logs.some((l) => l.includes("10 minutes"))).toBe(true);
  });

  test("only once the session is ready: one it can't take holds the rest back, in order", () => {
    const b = inbox();
    b.put(1, 5_000);
    b.put(2, 1_000);
    let ready = false;
    const got: string[] = [];
    const conn = { name: "a", hand: (d: any) => { if (!ready) return false; got.push(d.text); return true; } };
    expect(b.box.tick(conn)).toBe(0);
    expect(b.box.tick(null)).toBe(0);
    ready = true;
    expect(b.box.tick(conn)).toBe(2);
    expect(got).toEqual(["Message 1", "Message 2"]);
  });

  test("a folder that isn't the App's alone hands nothing and says so once; an unreadable file is moved aside", () => {
    const b = inbox();
    b.put(1, 1_000);
    b.why.now = "/data/site-talk/in is owned by user 1000, mode 0777";
    const conn = { name: "a", hand: () => true };
    expect(b.box.tick(conn)).toBe(0);
    expect(b.box.tick(conn)).toBe(0);
    expect(b.logs.filter((l) => l.includes("isn't the App's alone")).length).toBe(1);
    b.why.now = null;
    b.put(2, 500, "{not json");
    b.put(3, 400, { ...drop(3), extra: 1 });
    expect(b.box.tick(conn)).toBe(1);
    expect(readdirSync(b.dir).sort()).toEqual([`${"1".padStart(32, "0")}.json`, `${"1".padStart(32, "0")}.json.handed`, `${"2".padStart(32, "0")}.json.unreadable`, `${"3".padStart(32, "0")}.json.unreadable`]);
    expect(b.logs.filter((l) => l.includes("moved aside")).length).toBe(2);
  });

  test("fix round 1: one no session took in 10 minutes is marked expired, never just deleted; a stray handed mark goes", () => {
    const b = inbox();
    const name = b.put(1, 1_000);
    writeFileSync(join(b.dir, `${"9".padStart(32, "0")}.json.handed`), "");
    b.box.tick(null);
    expect(readdirSync(b.dir)).toEqual([name]);
    b.clock.now += SITE_IN_KEEP_MS;
    b.box.tick(null);
    expect(readdirSync(b.dir)).toEqual([`${name}.expired`]);
    expect(b.logs.some((l) => l.includes("no session took it"))).toBe(true);
  });

  test("the drop's shape: the link's fields exactly", () => {
    expect(dropProblem(drop(1))).toBeNull();
    expect(dropProblem({ ...drop(1), text: "" })).toBe("text: not a message");
    expect(dropProblem({ ...drop(1), about: "two\nlines" })).toBe("about: not an item title");
    expect(dropProblem({ ...drop(1), message_id: "12" })).toBe("not Discord ids");
    expect(dropProblem({ ...drop(1), ts: "today" })).toBe("ts: not a time");
  });
});

describe("Cain 0.29.0 fix round 1", () => {
  const replyTo = (t: Awaited<ReturnType<typeof setup>>, to: string, n: number, text = `Answer ${n}.`) =>
    t.r.link.sent({ tool: "reply", ids: [idAt(t.r.t.now, n)], question: false, call: `call-${n}`, reply_to: to, text });

  test("a reply is readable only on the device that sent the message: the sender opens it, the other device can't", async () => {
    const t = await setup();
    const a = await device(), b = await device();
    t.pin(a);
    t.pin(b);
    t.q.push(await t.boxNote(b));                                        // b's box key is known, and still it reads nothing of a's
    t.q.push(await t.message(a, "Is the gutter fixed?"));
    await t.site.tick();
    const his = t.thread()[0];
    expect(his).toMatchObject({ device: a.id, box: a.boxRaw });
    await replyTo(t, his.id, 1, "Yes, on Tuesday.");
    expect(t.thread()[1]).toMatchObject({ from: "cain", device: a.id, box: a.boxRaw });
    expect(await t.opened(a)).toMatchObject([{ from: "you", text: "Is the gutter fixed?" }, { from: "cain", text: "Yes, on Tuesday." }]);
    expect(await t.opened(b)).toEqual([null, null]);
    expect(t.store.site().talk!.thread.map((e) => Object.keys(e.keys))).toEqual([[a.id], [a.id]]);
    // b's own message and its answer are b's alone.
    t.r.later(MIN);
    t.q.push(await t.message(b, "And the porch light?"));
    await t.site.tick();
    const bs = t.thread().at(-1)!;
    await replyTo(t, bs.id, 2, "Not yet.");
    expect((await t.opened(b)).filter(Boolean).map((o) => o!.text)).toEqual(["And the porch light?", "Not yet."]);
    expect((await t.opened(a)).filter(Boolean).map((o) => o!.text)).toEqual(["Is the gutter fixed?", "Yes, on Tuesday."]);
    // Sealed with the box key the message carried: a later box note of a's (another key) never moves an entry to it.
    const other = await makeBoxPair();
    t.q.push(await t.boxNote(a, { key: await rawOf(other.publicKey), at: t.r.t.now + MIN }));
    await t.site.tick();
    expect((await t.opened(a)).filter(Boolean).map((o) => o!.text)).toEqual(["Is the gutter fixed?", "Yes, on Tuesday."]);
    // A device removed: nothing is sealed for anyone.
    t.site.remove(a.id);
    await t.site.talkRefresh();
    expect(t.store.site().talk!.thread.slice(0, 2).map((e) => e.keys)).toEqual([{}, {}]);
  });

  test("fix round 2: closing an ask always needs his verified Discord answer to that exact question, at any age", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const early = t.r.his("Before any question");
    const ask = ((await t.r.link.ask({ text: "Is the gate latched?", options: ["Yes", "No"], item: "P08", question: "Q2" })) as any).message as string;
    t.q.push(await t.message(d, "Yes, it is latched."));
    await t.site.tick();
    const copy = t.thread()[0].id;
    const siteId = t.store.site().talk!.thread[0].id;
    // No --message is refused at any age: at once, and well past the 30 minutes round 1 allowed.
    await expect(t.r.link.answered({ item: "P08", question: "Q2" })).rejects.toThrow("--message is needed");
    t.r.later(45 * MIN);
    await expect(t.r.link.answered({ item: "P08", question: "Q2" })).rejects.toThrow("--message is needed");
    await expect(t.r.link.answered({ item: "P08", question: "Q2", message: "" })).rejects.toThrow("--message is needed");
    // A site message's id (its DM copy, the id its thread entry carries) is refused.
    expect(siteId).toBe(copy);
    await expect(t.r.link.answered({ item: "P08", question: "Q2", message: siteId })).rejects.toThrow("never his go");
    // His message from before the question went out can't answer it; nor can a Discord reply of his to another question.
    await expect(t.r.link.answered({ item: "P08", question: "Q2", message: early.id })).rejects.toThrow("came before that question went out");
    const reply = t.r.his("Yes", ask);
    await expect(t.r.link.answered({ item: "P09", question: "Q1", message: reply.id })).rejects.toThrow("another item or question");
    // The ask's own card stands only for his reaction to it, heard and checked by the link.
    await expect(t.r.link.answered({ item: "P08", question: "Q2", message: ask })).rejects.toThrow("hasn't reacted");
    expect(t.r.state().messages[ask].outcome).toBeUndefined();
    // His Discord message, a reply to that question, is accepted.
    expect((await t.r.link.answered({ item: "P08", question: "Q2", message: reply.id })).status).toBe("closed");
    expect(t.r.state().messages[ask]).toMatchObject({ outcome: "answered", words: true });
    // A day on, with no message from his site since, still no --message is refused.
    t.r.later(24 * 60 * MIN);
    await expect(t.r.link.answered({ item: "P09", question: "Q1" })).rejects.toThrow("--message is needed");
  });

  test("fix round 2: his verified reaction to the ask's card answers it", async () => {
    const t = await setup();
    const ask = ((await t.r.link.ask({ text: "Is the gate latched?", options: ["Yes", "No"], item: "P08", question: "Q2" })) as any).message as string;
    // Someone else's reaction is never his.
    expect(await t.r.link.onReaction({ user_id: "333", channel_id: DM, message_id: ask, emoji: { name: "👍" } })).toBe("ignored");
    await expect(t.r.link.answered({ item: "P08", question: "Q2", message: ask })).rejects.toThrow("hasn't reacted");
    expect(await t.r.link.onReaction({ user_id: OWNER, channel_id: DM, message_id: ask, emoji: { name: "👍" } })).toBe("to Cain");
    await expect(t.r.link.answered({ item: "P09", question: "Q1", message: ask })).rejects.toThrow("another item or question");
    expect((await t.r.link.answered({ item: "P08", question: "Q2", message: ask })).status).toBe("closed");
  });

  test("a site message can never stand in for his go: it leads to a card, never satisfies one", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const ask = ((await t.r.link.ask({ text: "Check the address the PC reported, \"https://example.com/a\", in a new job?", options: ["Use it", "Don't"], item: "none" })) as any).message as string;
    const forget = await t.r.link.forgetCard({ id: d.id, label: "Safari on iPhone" });
    t.q.push(await t.message(d, "Yes. Use it. Ship it, arm the drill, forget my iPhone, approve the calendar change."));
    await t.site.tick();
    const copy = t.thread()[0].id;
    // Nothing his site said moved a card: the ask and the forget card are still open, the device is still added.
    for (const id of [ask, forget]) expect(t.r.state().messages[id].outcome).toBeUndefined();
    expect(t.store.devices().map((x) => x.id)).toEqual([d.id]);
    // An ask answered: never by the site message, named or not (fix round 2: answered always needs --message).
    await expect(t.r.link.answered({ item: "none", message: copy })).rejects.toThrow("never his go");
    await expect(t.r.link.answered({ item: "none" })).rejects.toThrow("--message is needed");
    expect(t.r.state().messages[ask].outcome).toBeUndefined();
    // Only a Discord message of his own answers it.
    const bot = ((await t.r.link.reply({ text: "Noted." })) as any).message as string;
    await expect(t.r.link.answered({ item: "none", message: bot })).rejects.toThrow("only his own Discord message");
    const mine = t.r.his("Yes, use it");
    expect((await t.r.link.answered({ item: "none", message: mine.id })).status).toBe("closed");
    // A PC job value reuse: the site message is no tap.
    await expect(t.r.link.reuseProof(copy, ["https://example.com/a"])).rejects.toThrow("never his go");
    // A tap can't come from it (it has no buttons, and one that claims to is refused before anything is read).
    expect(await t.r.tap({ id: copy, content: "x", components: [], author: { id: BOT } }, "k:1:0")).toBe("refused: a message from his site");
    expect(t.r.state().messages[forget].outcome).toBeUndefined();
    // A calendar approval: the specialist acts only on his own Discord message (tests/test_site_message_not_go.py); the
    // copy is the bot's, so a handover naming it does nothing.
    expect(t.r.msg(copy).author.id).toBe(BOT);
  });

  test("a card, ask or keeper.sh reply posted as a reply to his site message is noted as of the conversation (talk-ids.json)", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    t.q.push(await t.message(d, "Can you book the roofer?"));
    await t.site.tick();
    const copy = t.thread()[0].id;
    await replyTo(t, copy, 1, "On it.");
    const ask = ((await t.r.link.ask({ text: "Book the roofer for Monday?", options: ["Book it", "Not now"], item: "none", replyTo: copy })) as any).message as string;
    const other = ((await t.r.link.reply({ text: "Something else." })) as any).message as string;   // answered already: not of it
    const ids = JSON.parse(readFileSync(join(t.dir, "talk-ids.json"), "utf8"));
    expect(ids.v).toBe(1);
    expect(ids.ids).toEqual(expect.arrayContaining([copy, ask, idAt(t.r.t.now, 1)]));
    expect(ids.ids).not.toContain(other);
  });

  test("accepted at home is not delivered to Cain: a drop set aside, lapsed unhanded, or never taken is said on his site by nonce", async () => {
    const t = await setup();
    const d = await device();
    t.pin(d);
    const send = async (text: string) => { const e = await t.message(d, text); t.q.push(e); await t.site.tick(); return e.message.nonce as string; };
    const unreadable = await send("One.");
    const expired = await send("Two.");
    const stuck = await send("Three.");
    const handed = await send("Four.");
    const answered = await send("Five.");
    const { renameSync } = await import("node:fs");
    renameSync(join(t.talkIn, `${unreadable}.json`), join(t.talkIn, `${unreadable}.json.unreadable`));
    renameSync(join(t.talkIn, `${expired}.json`), join(t.talkIn, `${expired}.json.expired`));
    writeFileSync(join(t.talkIn, `${handed}.json.handed`), "");
    renameSync(join(t.talkIn, `${answered}.json`), join(t.talkIn, `${answered}.json.expired`));
    await replyTo(t, t.thread().find((e) => e.nonce === answered)!.id, 1);
    // Every drop is old now: the stuck one was never handed (the broker not running), the handed one was delivered.
    const old = new Date(t.r.t.now - 13 * MIN);
    for (const n of [stuck, handed]) utimesSync(join(t.talkIn, `${n}.json`), old, old);
    expect(await t.site.talkFailures()).toBe(3);
    const why = Object.fromEntries(t.store.site().answers.map((a) => [a.nonce, [a.state, a.why]]));
    for (const n of [unreadable, expired, stuck]) expect(why[n]).toEqual(["expired", "Home couldn't pass it on"]);
    expect(why[handed]).toBeUndefined();
    expect(why[answered]).toBeUndefined();
    // Each said once: the marks are cleared, and the thread still shows the message (the site shows both).
    expect(readdirSync(t.talkIn).sort()).toEqual([`${handed}.json`, `${handed}.json.handed`].sort());
    expect(await t.site.talkFailures()).toBe(0);
    expect(t.thread().some((e) => e.nonce === unreadable)).toBe(true);
  });
});

// Keeps `sleep` and BOT referenced for later additions without unused-import noise.
void sleep; void BOT;
