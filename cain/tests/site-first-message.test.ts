// The first message from a device just added, run through both real halves: home's side (link/site.ts) settles what
// the site posts, and the site's own rule (surface/app/src/send-rule.ts boxConfirmed) reads what home then
// publishes. Each half's own tests make up the other's answer; on Dec 12, 2026 the two didn't agree (the site waited
// for a result home never lists), so no device could send a first message. Here neither side is made up.
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceIdOf, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { type BoxNote as Note, boxBytes, makeBoxPair, messageBytes, openEntry, rawOf, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { boxConfirmed, type BoxNote } from "../../surface/app/src/send-rule";
import { rig } from "./link-rig";

const nonce = () => randomBytes(16).toString("hex");

async function device() {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const box = await makeBoxPair();
  return { id: await deviceIdOf(raw), key: k.privateKey, b64: toBase64(raw), box, boxRaw: await rawOf(box.publicKey), note: null as BoxNote | null };
}
type Dev = Awaited<ReturnType<typeof device>>;

// Home with talking on, an empty conversation, and a queue the site posts to.
async function home() {
  const hold: { site: SiteAnswers | null } = { site: null };
  const r = rig({ extra: { talkSent: (n: any) => hold.site!.captured(n), siteSaid: (id: string) => hold.site!.saidOnSite(id) } });
  const dir = mkdtempSync(join(tmpdir(), "cain-first-"));
  const store = new SiteStore(dir);
  let entries: { seq: number; received: string; body: unknown }[] = [], seq = 1_700_000_000_000;
  const fetch = async (url: any, init: any) => {
    const u = new URL(String(url));
    if (u.pathname === "/answers") return Response.json(entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), { headers: { "x-surface-reads": "3,4,5,6,7" } });
    if (u.pathname !== "/answers/ack") return new Response("no", { status: 404 });
    const { through } = JSON.parse(init.body);
    entries = entries.filter((e) => e.seq > through);
    return Response.json({ ok: true });
  };
  const site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e),
      siteTalk: (text, n) => r.link.siteTalk(text, n), siteSent: (...a) => r.link.siteSent(...a), siteWords: (id) => r.link.siteWords(id) },
    load: () => r.state(), store, now: () => r.t.now, fetch: fetch as any,
    tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: () => {},
    talkIn: join(dir, "site-talk", "in"), folder: (d) => { mkdirSync(d, { recursive: true }); },
    alarm: () => {}, clearAlarm: () => {}, relay: () => {},
  });
  hold.site = site;
  store.markLive(r.t.now);
  store.markTalkLive(r.t.now);
  await site.talkRefresh();
  const iso = () => new Date(r.t.now).toISOString();
  const take = async (...bodies: unknown[]) => { for (const body of bodies) entries.push({ seq: ++seq, received: iso(), body }); await site.tick(); };
  const seal = async (d: Dev, text: string) => {
    const m = await sealMessage(d.box, d.id, store.site().talk!.inbox, { about: null, text }, iso(), nonce());
    return { kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) };
  };
  return {
    add: (d: Dev) => store.saveDevices([...store.devices(), { id: d.id, label: "Chrome on Windows", device_key: d.b64, passkey: { id: "cred", key: "spki" },
      count: 0, added: r.t.now, last_used: r.t.now }]),
    later: (ms: number) => { r.t.now += ms; },
    // What the site posts by itself, and when he taps Send.
    note: async (d: Dev) => {
      const b: Note = { v: 1, purpose: "heycain-box", device: d.id, key: d.boxRaw, at: iso(), nonce: nonce() };
      d.note = { at: b.at, nonce: b.nonce, key: b.key };
      await take({ kind: "box", box: b, sig: await signWithDevice(d.key, boxBytes(b)) });
    },
    send: async (d: Dev, text: string) => take(await seal(d, text)),
    seal, take,
    // What the site on this device makes of what home publishes now: the thread as it opens, and whether Send is on.
    sees: async (d: Dev) => {
      const { talk, answers } = store.site();
      const opened = await Promise.all(talk!.thread.map(async (e) => ({ id: e.id, at: e.at, open: await openEntry(d.box.privateKey, talk!.inbox, d.id, e) })));
      const newest = opened[opened.length - 1];
      return { texts: opened.map((o) => o.open?.text ?? null), canSend: boxConfirmed(newest ?? null, newest?.at ?? null, d.note, d.boxRaw, answers) };
    },
  };
}

describe("the first message, home's code and the site's together", () => {
  test("a device just added, with nothing said yet, can send; home takes it and the device reads it back", async () => {
    const h = await home(), pc = await device();
    h.add(pc);
    await h.note(pc);
    expect(await h.sees(pc)).toEqual({ texts: [], canSend: true });
    h.later(1_000);
    await h.send(pc, "What calendar card is waiting on me?");
    expect(await h.sees(pc)).toEqual({ texts: ["What calendar card is waiting on me?"], canSend: true });
  });

  test("the message alone is enough: home never had the device's key note", async () => {
    const h = await home(), pc = await device();
    h.add(pc);
    expect((await h.sees(pc)).canSend).toBe(true);
    await h.send(pc, "Hello");
    expect(await h.sees(pc)).toEqual({ texts: ["Hello"], canSend: true });
  });

  test("a second device added later waits until home has its key, then reads the conversation and can send", async () => {
    const h = await home(), pc = await device(), phone = await device();
    h.add(pc);
    await h.send(pc, "From the PC");
    h.add(phone);
    expect(await h.sees(phone)).toEqual({ texts: [null], canSend: false });
    h.later(1_000);
    await h.note(phone);
    expect(await h.sees(phone)).toEqual({ texts: ["From the PC"], canSend: true });
    h.later(1_000);
    await h.send(phone, "From the phone");
    expect(await h.sees(pc)).toEqual({ texts: ["From the PC", "From the phone"], canSend: true });
  });

  test("two devices send at once, before home sealed anything for either: both read both", async () => {
    const h = await home(), pc = await device(), phone = await device();
    h.add(pc);
    h.add(phone);
    expect((await h.sees(phone)).canSend).toBe(true);
    await h.take(await h.seal(pc, "From the PC"), await h.seal(phone, "From the phone"));   // both queued before home looks
    for (const d of [pc, phone]) expect(await h.sees(d)).toEqual({ texts: ["From the PC", "From the phone"], canSend: true });
  });
});
