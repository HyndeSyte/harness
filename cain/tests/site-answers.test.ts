// Cain 0.28.0: answering his cards from his site, the link's side (link/site.ts and the site seam in link/core.ts).
// A fake Worker queue, fake device keys and passkeys, and the link rig; no real token or key is read.
import { describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Answer, bytesOf, challengeOf, DEVICE_LAPSE_MS, deviceIdOf, enrollCode, type Enroll, RP_ID, signWithDevice, SITE_ORIGIN, strongBytes, toBase64url,
} from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { deviceTag, ENROLL_PREFIX, FORGET_LIFE_MS, FORGET_PREFIX, KEEP_PREFIX, SITE_PENDING_MS, SITE_SHIP_LINE, STOP } from "../rootfs/opt/cain/link/core";
import { linkRoutes } from "../rootfs/opt/cain/link/http";
import { CODE_KEEP_MS, offersOf, revOf, SITE_ID_MAX, SITE_ID_MIN, SiteAnswers, siteIdOf, SiteStore } from "../rootfs/opt/cain/link/site";
import { DM, MIN, PR, rig, SHA1, SHA2 } from "./link-rig";

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const snap = (m: any) => JSON.parse(JSON.stringify(m));
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const nonce = () => randomBytes(16).toString("hex");

interface Dev { id: string; key: CryptoKey; raw: Uint8Array; b64: string; passkey: { id: string; key: string; priv: CryptoKey }; count: number }
async function device(): Promise<Dev> {
  const k = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]);
  const p = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", p.publicKey));
  return { id: await deviceIdOf(raw), key: k.privateKey, raw, b64: toBase64(raw), count: 0,
    passkey: { id: toBase64url(randomBytes(16)), key: toBase64(spki), priv: p.privateKey } };
}
// WebCrypto signs r||s; WebAuthn sends DER.
function der(p1363: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => { let i = 0; while (i < v.length - 1 && v[i] === 0) i++; let x = v.slice(i); if (x[0] & 0x80) x = new Uint8Array([0, ...x]); return [0x02, x.length, ...x]; };
  const body = [...int(p1363.slice(0, 32)), ...int(p1363.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
async function assertion(d: Dev, a: Answer) {
  d.count++;
  const client = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge: toBase64url(await challengeOf(a)), origin: SITE_ORIGIN }));
  const auth = new Uint8Array(37);
  auth.set(await sha(new TextEncoder().encode(RP_ID)), 0);
  auth[32] = 0x05;
  new DataView(auth.buffer).setUint32(33, d.count);
  const signed = new Uint8Array([...auth, ...(await sha(client))]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, d.passkey.priv, signed));
  return { credential: d.passkey.id, authenticator_data: toBase64(auth), client_data: toBase64(client), signature: toBase64(der(sig)) };
}

// The Worker's queue, as the Pi reads it: entries after a cursor, acked through a seq.
function worker() {
  const w = { entries: [] as any[], acks: [] as number[], down: false, ackDown: false, old: false, seq: 0, clock: 1_700_000_000_000, asked: [] as string[], headers: [] as Record<string, string>[],
    onFetch: null as null | (() => void) };
  const fetch = async (url: any, init: any) => {
    const u = new URL(String(url));
    w.asked.push(`${init?.method} ${u.pathname}${u.search}`);
    w.headers.push(init?.headers ?? {});
    w.onFetch?.();
    if (w.down) throw new Error("offline");
    if (w.old && u.pathname.startsWith("/answers")) return Response.json({ error: "not found" }, { status: 404 });   // the Worker before 0.28.0
    if (w.ackDown && u.pathname === "/answers/ack") return new Response("busy", { status: 503 });
    // The Worker's rules: exactly one whole-number after; QueueEntry[] oldest first.
    if (u.pathname === "/answers") {
      const after = u.searchParams.getAll("after");
      if (after.length !== 1 || !/^\d+$/.test(after[0])) return new Response("bad", { status: 400 });
      return Response.json(w.entries.filter((e) => e.seq > Number(after[0])));
    }
    if (u.pathname === "/answers/ack") {
      const b = JSON.parse(init.body);
      // Exactly {"through": n}, n no higher than a seq it handed out.
      if (Object.keys(b).join() !== "through" || typeof b.through !== "number" || b.through > w.seq) return new Response("bad", { status: 400 });
      w.acks.push(b.through);
      w.entries = w.entries.filter((e) => e.seq > b.through);
      return Response.json({ ok: true });
    }
    return new Response("no", { status: 404 });
  };
  // Seqs aren't contiguous: a new one is max(last + 1, the Worker's clock in ms).
  const push = (body: unknown) => {
    w.seq = Math.max(w.seq + 1, w.clock);
    w.clock += 7;
    w.entries.push({ seq: w.seq, received: new Date().toISOString(), body });
    return w.seq;
  };
  return { w, fetch, push };
}

async function setup(o: { extra?: Record<string, unknown>; facts?: boolean; noTokens?: boolean } = {}) {
  const hold: { site: SiteAnswers | null } = { site: null };
  const r = rig({ extra: { siteEnroll: (id: string, yes: boolean) => hold.site!.enrollAnswer(id, yes),
    siteForget: (id: string) => hold.site!.forgetAnswer(id),
    siteSettled: (x: any) => hold.site!.settled(x), siteRetryMs: 1, ...(o.extra ?? {}) } });
  const dir = mkdtempSync(join(tmpdir(), "cain-site-"));
  const store = new SiteStore(dir);
  const q = worker();
  const logs: string[] = [];
  const alarms = { raised: [] as string[], cleared: 0 };
  const site = new SiteAnswers({
    link: { siteTap: (a) => r.link.siteTap(a), siteNote: (c, t) => r.link.siteNote(c, t), enrollCard: (e) => r.link.enrollCard(e) },
    load: () => r.state(), store, now: () => r.t.now, fetch: q.fetch as any,
    tokens: () => (o.noTokens ? null : { id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: (l) => { logs.push(l); },
    alarm: (cause) => { alarms.raised.push(cause); }, clearAlarm: () => { alarms.cleared++; },
  });
  hold.site = site;
  const pin = (d: Dev, over: Record<string, unknown> = {}) => {
    store.saveDevices([...store.devices(), { id: d.id, label: "Safari on iPhone", device_key: d.b64, passkey: { id: d.passkey.id, key: d.passkey.key },
      count: 0, added: r.t.now, last_used: r.t.now, ...over }]);
  };
  const rev = (card: string) => revOf(store.key()!, r.state().messages[card].digest);
  const ans = (d: Dev, card: string, choice: number, label: string, over: Partial<Answer> = {}): Answer => ({
    v: 1, purpose: "heycain-answer", card, rev: rev(card), choice, label, at: new Date(r.t.now).toISOString(), nonce: nonce(), device: d.id, ...over } as Answer);
  const plain = async (d: Dev, a: Answer) => ({ kind: "answer", answer: a, sig: await signWithDevice(d.key, bytesOf(a)) });
  const strong = async (d: Dev, a: Answer, over?: Awaited<ReturnType<typeof assertion>>) => {
    const part = over ?? await assertion(d, a);
    return { kind: "strong", answer: a, sig: await signWithDevice(d.key, strongBytes(a, part)), assertion: part };
  };
  const ask = async (options = ["Yes", "Not now"]) => ((await r.link.ask({ text: "Book the plumber for Tuesday?", options, item: "none" })) as any).message as string;
  const ship = async () => ((await r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA1 })) as any).message as string;
  const answers = () => store.site().answers;
  return { r, store, q, site, logs, alarms, pin, rev, ans, plain, strong, ask, ship, answers, dir };
}

describe("Cain 0.28.0: the keyed rev and the site's ids", () => {
  test("rev is the first 16 hex of an HMAC of the card's digest under the Pi's own key, made once", () => {
    const dir = mkdtempSync(join(tmpdir(), "cain-site-"));
    const k = new SiteStore(dir).key()!;
    expect(k.length).toBe(32);
    expect(new SiteStore(dir).key()).toEqual(k);
    expect(revOf(k, "abc")).toBe(createHmac("sha256", k).update("abc").digest("hex").slice(0, 16));
    expect(revOf(k, "abc")).toMatch(/^[0-9a-f]{16}$/);
    expect(revOf(new SiteStore(mkdtempSync(join(tmpdir(), "cain-site-"))).key()!, "abc")).not.toBe(revOf(k, "abc"));
  });
  test("a site press id sits in [2^52, 2^53): above any Discord id of its time, never negative like a replay's", () => {
    expect(siteIdOf("0".repeat(32))).toBe(SITE_ID_MIN);
    expect(siteIdOf("f".repeat(32))).toBeLessThan(SITE_ID_MAX);
    expect(Number.isSafeInteger(siteIdOf("f".repeat(32)))).toBe(true);
  });
});

describe("Cain 0.28.0: site.json", () => {
  test("offers by message id with the keyed rev; Ship's choices strong; seq grows only on a change; devices without keys", async () => {
    const t = await setup();
    const a = await t.ask();
    t.site.refresh();
    let f = t.store.site();
    expect(f.seq).toBe(1);
    // Exactly the seven fields the feed takes (any other, or one missing, and it counts the file as absent); 0.29.0: talk.
    expect(Object.keys(JSON.parse(readFileSync(t.store.sitePath, "utf8"))).sort()).toEqual(["answers", "devices", "offers", "pending", "seq", "talk", "v"]);
    expect(f.offers[a]).toEqual({ rev: t.rev(a), choices: [{ label: "Yes", strong: false }, { label: "Not now", strong: false }] });
    t.site.refresh();
    expect(t.store.site().seq).toBe(1);
    const s = await t.ship();
    t.site.refresh();
    f = t.store.site();
    expect(f.seq).toBe(2);
    expect(f.offers[s].choices).toEqual([{ label: "Ship", strong: true }, { label: "Not now", strong: true }]);
    const d = await device();
    t.pin(d);
    t.site.refresh();
    expect(t.store.site().devices).toEqual([{ id: d.id, label: "Safari on iPhone" }]);
    expect(readFileSync(t.store.sitePath, "utf8")).not.toContain(d.b64);
    // Answers: newest first, at most 50.
    for (let i = 0; i < 55; i++) (t.site as any).record({ nonce: i.toString(16).padStart(32, "0"), state: "refused", why: `why ${i}` });
    const list = t.answers();
    expect(list.length).toBe(50);
    expect(list[0]).toEqual({ nonce: (54).toString(16).padStart(32, "0"), state: "refused", why: "Not applied" });
  });

  test("a specialist's card offers its own choices, never Stop; a card with a toggle only offers nothing", async () => {
    const t = await setup();
    const rows = [{ type: 1, components: [{ type: 2, style: 3, label: "Approve", custom_id: "k:c:a1" }, { type: 2, style: 4, label: "Decline", custom_id: "k:c:d1" }] },
      { type: 1, components: [{ type: 2, style: 4, label: "Stop", custom_id: STOP }] }];
    const card = await t.r.link.addCard({ text: "Move the dentist to 3 PM?", rows, kind: "card", ordinary: ["k:c:d1"] });
    const id = await t.r.link.show(card, { item: "none" });
    const o = offersOf(t.r.state(), t.store.key(), t.r.t.now)[id];
    expect(o.choices).toEqual([{ label: "Approve", strong: true }, { label: "Decline", strong: false }]);
    const only = await t.r.link.show(await t.r.link.addCard({ text: "Everything is stopped.", rows: [rows[1]], kind: "card" }), { item: "none" });
    expect(offersOf(t.r.state(), t.store.key(), t.r.t.now)[only]).toBeUndefined();
  });
});

describe("Cain 0.28.0: an answer from his site on Cain's ask", () => {
  test("it goes through his tap's path: the card says so, Cain hears it came from the site, it's acked and recorded", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    const a = t.ans(d, id, 0, "Yes");
    const seq = t.q.push(await t.plain(d, a));
    expect(await t.site.tick()).toBe(1);
    expect(t.r.msg(id).content).toBe("Book the plumber for Tuesday?\n\nAnswered on your site: Yes");
    expect(t.r.msg(id).components).toEqual([]);
    expect(t.r.relayed.at(-1)).toContain("from his site");
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
    // Its seq is the Worker's (not 1, 2, 3): the cursor is the last seq seen, and the ack names it.
    expect(t.q.w.acks).toEqual([seq]);
    expect(t.store.state().cursor).toBe(seq);
    expect(t.q.w.asked).toContain("GET /answers?after=0");
    expect(t.q.w.asked.at(-1)).toBe("POST /answers/ack");
    // The next poll asks after that seq, and there's nothing to ack again.
    await t.site.tick();
    expect(t.q.w.asked.at(-1)).toBe(`GET /answers?after=${seq}`);
    expect(t.q.w.acks).toEqual([seq]);
    expect(t.store.site().offers[id]).toBeUndefined();
    // No interaction token: nothing answered through Discord's interaction path; the edit is a REST PATCH.
    expect(t.r.answers()).toEqual([]);
    expect(t.r.calls.some((c) => c.method === "PATCH" && c.path === `/channels/${DM}/messages/${id}`)).toBe(true);
    // The feed's headers, never anything else.
    expect(Object.keys(t.q.w.headers[0]).sort()).toEqual(["CF-Access-Client-Id", "CF-Access-Client-Secret", "x-surface-publisher"]);
  });

  test("a malformed entry, an unknown device and a bad signature are logged only, and acked", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device(), other = await device();
    t.pin(d);
    const s1 = t.q.push({ kind: "answer", answer: t.ans(d, id, 0, "Yes") });                       // no sig
    const s2 = t.q.push(await t.plain(other, t.ans(other, id, 0, "Yes")));                        // not added
    const a = t.ans(d, id, 0, "Yes");
    const s3 = t.q.push({ kind: "answer", answer: a, sig: await signWithDevice(other.key, bytesOf(a)) });   // another key's signature
    expect(await t.site.tick()).toBe(3);
    expect(t.answers()).toEqual([]);
    expect(t.logs.join("\n")).toContain("isn't a well-formed answer");
    expect(t.logs.join("\n")).toContain("a device that isn't added");
    expect(t.logs.join("\n")).toContain("signature doesn't verify");
    expect(t.r.state().messages[id].outcome).toBeUndefined();
    expect(t.q.w.acks).toEqual([s3]);   // one ack a tick, through the cursor
  });

  test("a lapsed device is dropped and removed", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1 });
    // Review round 3: not listed on the site even before it answers, so his site shows set-up, not buttons.
    t.site.refresh();
    expect(t.store.site().devices).toEqual([]);
    const a = t.ans(d, id, 0, "Yes");
    t.q.push(await t.plain(d, a));
    await t.site.tick();
    expect(t.store.devices()).toEqual([]);
    expect(t.r.state().messages[id].outcome).toBeUndefined();
    // Said back on his site, so it never waits there for good.
    expect(t.answers()[0]).toMatchObject({ nonce: a.nonce, state: "expired" });
  });

  test("review round 2: a lapsed device used again, or set up again, while its answer's signature check is pending: not removed", async () => {
    for (const change of ["used", "set up"] as const) {
      const t = await setup();
      const id = await t.ask();
      const d = await device(), other = await device();
      t.pin(d, { last_used: t.r.t.now - DEVICE_LAPSE_MS - 1 });
      const real = t.store.devices.bind(t.store);
      let first = true;
      t.store.devices = () => {
        const out = real();
        if (first) {
          first = false;
          queueMicrotask(() => t.store.saveDevices(real().map((x) => ({ ...x, last_used: t.r.t.now, ...(change === "set up" ? { device_key: other.b64 } : {}) }))));
        }
        return out;
      };
      t.q.push(await t.plain(d, t.ans(d, id, 0, "Yes")));
      await t.site.tick();
      expect(t.store.devices().map((x) => x.id)).toEqual([d.id]);
      expect(t.answers().some((a) => a.state === "expired")).toBe(false);
    }
  });

  test("its time must be within 10 minutes; a nonce counts once", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    const old = t.ans(d, id, 0, "Yes", { at: new Date(t.r.t.now - 11 * MIN).toISOString() });
    const ahead = t.ans(d, id, 0, "Yes", { at: new Date(t.r.t.now + 11 * MIN).toISOString() });
    t.q.push(await t.plain(d, old));
    t.q.push(await t.plain(d, ahead));
    await t.site.tick();
    expect(t.answers()).toEqual([
      { nonce: ahead.nonce, state: "refused", why: "Not applied" },
      { nonce: old.nonce, state: "expired", why: "Too late" },
    ]);
    expect(t.logs.join("\n")).toContain("this device's clock is more than 10 minutes off");
    const a = t.ans(d, id, 0, "Yes");
    const env = await t.plain(d, a);
    t.q.push(env);
    t.q.push(env);
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
    expect(t.answers().filter((x) => x.nonce === a.nonce).length).toBe(1);
    expect(t.r.relayed.filter((x) => x.includes("from his site")).length).toBe(1);
  });

  test("an unknown card, a stale rev, a wrong label, and a Stop since are refused with a plain why", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    const unknown = t.ans(d, id, 0, "Yes", { card: "1300000000000000000", rev: "0".repeat(16) });
    const stale = t.ans(d, id, 0, "Yes", { rev: "0".repeat(16) });
    const label = t.ans(d, id, 0, "Not now");
    for (const a of [unknown, stale, label]) t.q.push(await t.plain(d, a));
    await t.site.tick();
    const by = Object.fromEntries(t.answers().map((x) => [x.nonce, x]));
    expect(by[unknown.nonce]).toEqual({ nonce: unknown.nonce, state: "expired", why: "Too late" });
    expect(by[stale.nonce]).toEqual({ nonce: stale.nonce, state: "refused", why: "The question changed" });
    expect(by[label.nonce]).toEqual({ nonce: label.nonce, state: "refused", why: "The question changed" });
    expect(t.logs.join("\n")).toContain("home doesn't know that card");
    // A refusal on a card still up gets one quiet line under it.
    const note = Object.values(t.r.posted).find((m: any) => m.message_reference?.message_id === id && /wasn't used: the card changed/.test(m.content)) as any;
    expect(note).toBeTruthy();
    expect(note.flags & 4096).toBe(4096);
    // His Stop after the answer was made.
    const made = t.ans(d, id, 0, "Yes", { at: new Date(t.r.t.now - MIN).toISOString() });
    t.r.stop.at = t.r.t.now;
    t.q.push(await t.plain(d, made));
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: made.nonce, state: "refused", why: "Not applied" });
    expect(t.logs.at(-1)).toContain("you tapped Stop or Turn back on after you sent it");
    expect(t.r.state().messages[id].outcome).toBeUndefined();
  });

  test("Ship needs his passkey: an ordinary answer or a batch carrying it is refused", async () => {
    const t = await setup();
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    t.q.push(await t.plain(d, t.ans(d, s, 0, "Ship")));
    const b1 = t.ans(d, s, 0, "Ship"), b2 = t.ans(d, s, 1, "Not now");
    const batch = { v: 1, purpose: "heycain-answers", device: d.id, answers: [b1, b2] } as any;
    t.q.push({ kind: "batch", batch, sig: await signWithDevice(d.key, bytesOf(batch)) });
    await t.site.tick();
    expect(t.answers().map((x) => x.why)).toEqual(["Not applied", "Not applied", "Not applied"]);
    expect(t.logs.filter((l) => l.includes("that answer needs Face ID or Windows Hello")).length).toBe(3);
    expect(t.r.github.main).toEqual([]);
  });
});

describe("Cain 0.28.0: the first answer wins, from Discord or the site", () => {
  test("his Discord tap first: the site's answer comes back already answered", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    const a = t.ans(d, id, 1, "Not now");
    await t.r.tap(snap(t.r.msg(id)), t.r.ids(id)[0]);
    t.q.push(await t.plain(d, a));
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "expired", why: "Answered in Discord first" });
    expect(t.r.state().messages[id].label).toBe("Yes");
  });
  test("the site first: his Discord tap after finds it answered", async () => {
    const t = await setup();
    const id = await t.ask();
    const before = snap(t.r.msg(id));
    const d = await device();
    t.pin(d);
    t.q.push(await t.plain(d, t.ans(d, id, 1, "Not now")));
    await t.site.tick();
    expect(await t.r.tap(before, t.r.ids(id)[0] ?? before.components[0].components[0].custom_id)).toMatch(/^dead: /);
    expect(t.r.state().messages[id].label).toBe("Not now");
  });
  test("both at once: one key, so only one goes through", async () => {
    const t = await setup();
    const id = await t.ask();
    const before = snap(t.r.msg(id));
    const d = await device();
    t.pin(d);
    t.q.push(await t.plain(d, t.ans(d, id, 1, "Not now")));
    const [, tap] = await Promise.all([t.site.tick(), t.r.tap(before, before.components[0].components[0].custom_id)]);
    const site = t.answers()[0];
    expect([site.state === "applied", tap === "to Cain"].filter(Boolean).length).toBe(1);
    expect(t.r.relayed.filter((x) => /answered|tapped/.test(x)).length).toBe(1);
  });
});

describe("Cain 0.28.0: a specialist's card from the site", () => {
  const rows = [{ type: 1, components: [{ type: 2, style: 3, label: "Approve", custom_id: "k:c:a1" }, { type: 2, style: 4, label: "Decline", custom_id: "k:c:d1" }] }];
  test("pressed with app site and an id from its nonce; applied only on the specialist's yes, with a quiet line under it", async () => {
    const pressed: any[] = [];
    const t = await setup({ extra: { press: async (b: any) => { pressed.push(b); return { status: 200, body: { status: "ok", press: "ok" } }; } } });
    const card = await t.r.link.addCard({ text: "Move the dentist to 3 PM?", rows, kind: "card", ordinary: ["k:c:a1", "k:c:d1"] });
    const id = await t.r.link.show(card, { item: "none" });
    const d = await device();
    t.pin(d);
    const a = t.ans(d, id, 0, "Approve");
    t.q.push(await t.plain(d, a));
    await t.site.tick();
    expect(pressed).toEqual([{ id: String(siteIdOf(a.nonce)), token: "", app: "site", custom_id: "k:c:a1", message_id: card }]);
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
    expect(t.r.state().messages[id].sitePending).toBeUndefined();
    const line = Object.values(t.r.posted).find((m: any) => m.message_reference?.message_id === id) as any;
    expect(line.content).toBe("Answered on your site: Approve");
    expect(line.flags & 4096).toBe(4096);
    // The specialist's own note, with no interaction token, goes out as a plain line.
    await t.r.link.followup(`site:${siteIdOf(a.nonce)}`, "Moved.");
    expect(t.r.last().content).toContain("Moved.");
  });

  test("refused by the specialist: the card is offered again and the answer recorded refused", async () => {
    const t = await setup({ extra: { press: async () => ({ status: 200, body: { status: "ok", press: "stale", said: "That event changed since the card." } }) } });
    const card = await t.r.link.addCard({ text: "Move the dentist to 3 PM?", rows, kind: "card", ordinary: ["k:c:a1"] });
    const id = await t.r.link.show(card, { item: "none" });
    const d = await device();
    t.pin(d);
    const a = t.ans(d, id, 0, "Approve");
    t.q.push(await t.plain(d, a));
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "refused", why: "Not applied" });
    expect(t.logs.join("\n")).toContain("the calendar specialist said: That event changed since the card");
    t.site.refresh();
    expect(t.store.site().offers[id]).toBeTruthy();
  });

  test("a choice the specialist didn't mark ordinary needs his passkey", async () => {
    const pressed: any[] = [];
    const t = await setup({ extra: { press: async (b: any) => { pressed.push(b); return { status: 200, body: { status: "ok", press: "ok" } }; } } });
    // Its list is empty: a specialist that takes site presses, with nothing marked ordinary.
    const id = await t.r.link.show(await t.r.link.addCard({ text: "Remove the dentist?", rows, kind: "card", ordinary: [] }), { item: "none" });
    const d = await device();
    t.pin(d);
    t.q.push(await t.plain(d, t.ans(d, id, 0, "Approve")));
    await t.site.tick();
    expect(t.answers()[0].why).toBe("Not applied");
    t.q.push(await t.strong(d, t.ans(d, id, 0, "Approve")));
    await t.site.tick();
    expect(t.answers()[0].state).toBe("applied");
    expect(pressed.length).toBe(1);
    expect(t.store.devices()[0].count).toBe(1);
  });
  test("review round 3: a card from a specialist that sent no ordinary list (an older one) isn't offered or pressed", async () => {
    const pressed: any[] = [];
    const t = await setup({ extra: { press: async (b: any) => { pressed.push(b); return { status: 200, body: { status: "ok" } }; } } });
    const id = await t.r.link.show(await t.r.link.addCard({ text: "Remove the dentist?", rows, kind: "card" }), { item: "none" });
    t.site.refresh();
    expect(t.store.site().offers[id]).toBeUndefined();
    const d = await device();
    t.pin(d);
    t.q.push(await t.strong(d, t.ans(d, id, 0, "Approve")));
    await t.site.tick();
    expect(t.answers()[0].state).not.toBe("applied");
    expect(pressed.length).toBe(0);
  });
});

describe("Cain 0.28.0: Ship from the site", () => {
  test("its line goes on the card first; it lands only after the hold", async () => {
    const t = await setup({ extra: { siteHoldMs: 60 } });
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship")));
    await t.site.tick();
    expect(t.answers()[0].state).toBe("applied");
    expect(t.r.msg(s).content).toContain(SITE_SHIP_LINE);
    expect(t.r.github.main).toEqual([]);
    await sleep(200);
    expect(t.r.github.main).toEqual([SHA1]);
    expect(t.r.relayed.at(-1)).toContain("from his site");
  });

  test("the same whole answer twice, together and again later, lands once; one over 10 minutes old lands nothing", async () => {
    const t = await setup({ extra: { siteHoldMs: 5 } });
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    const old = t.ans(d, s, 0, "Ship", { at: new Date(t.r.t.now - 11 * MIN).toISOString() });
    t.q.push(await t.strong(d, old));
    await t.site.tick();
    await sleep(40);
    expect(t.answers()).toEqual([{ nonce: old.nonce, state: "expired", why: "Too late" }]);
    expect(t.r.github.landings).toEqual([]);
    expect(t.r.buttons(s)).toEqual(["Ship", "Not now"]);
    const a = t.ans(d, s, 0, "Ship");
    const env = await t.strong(d, a);
    for (const n of [2, 1]) {
      for (let i = 0; i < n; i++) t.q.push(env);
      await t.site.tick();
      await sleep(40);
      expect(t.answers()).toEqual([{ nonce: a.nonce, state: "applied", why: null }, { nonce: old.nonce, state: "expired", why: "Too late" }]);
      expect(t.r.github.landings.length).toBe(1);
      expect(t.r.relayed.filter((x) => x.includes("from his site")).length).toBe(1);
    }
  });

  test("an answer holds only for the head its card named: a card re-made for a newer head, same words, never takes it", async () => {
    const t = await setup({ extra: { siteHoldMs: 5 } });
    const s1 = await t.ship();
    const d = await device();
    t.pin(d);
    const first = t.ans(d, s1, 0, "Ship"), words = t.r.msg(s1).content;
    const s2 = ((await t.r.link.ship({ text: "Cain 0.8.0 ready.", item: "P41", pr: PR, head: SHA2 })) as any).message as string;
    // Same words and buttons, yet another card with another rev: each button's id is made from the head too.
    expect(s2).not.toBe(s1);
    expect(t.r.msg(s2).content).toBe(words);
    expect(t.rev(s2)).not.toBe(first.rev);
    t.q.push(await t.strong(d, first));
    // Even one he signed for the newer card with the older card's rev.
    const mixed = t.ans(d, s2, 0, "Ship", { rev: first.rev });
    t.q.push(await t.strong(d, mixed));
    await t.site.tick();
    await sleep(40);
    expect(t.answers()).toEqual([{ nonce: mixed.nonce, state: "refused", why: "The question changed" }, { nonce: first.nonce, state: "expired", why: expect.any(String) }]);
    expect(t.r.github.landings).toEqual([]);
    expect(t.r.buttons(s2)).toEqual(["Ship", "Not now"]);
    t.q.push(await t.strong(d, t.ans(d, s2, 0, "Ship")));
    await t.site.tick();
    await sleep(40);
    expect(t.r.github.main).toEqual([SHA2]);
  });

  test("a Stop during the hold voids it", async () => {
    const t = await setup({ extra: { siteHoldMs: 60 } });
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship")));
    await t.site.tick();
    t.r.stop.stopped = true;
    t.r.stop.at = t.r.t.now + 1;
    await sleep(200);
    expect(t.r.github.main).toEqual([]);
    expect(t.r.github.landings).toEqual([]);
  });
});

describe("a strong answer is signed by the device as well", () => {
  const DROPPED = "its device's signature doesn't verify; dropped";
  // One Ship card up, one added device; `body` is pushed and read, and nothing may come of it but a log line and the ack.
  async function refused(make: (t: Awaited<ReturnType<typeof setup>>, d: Dev, s: string) => Promise<unknown>, line: string) {
    const t = await setup({ extra: { siteHoldMs: 5 } });
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    const seq = t.q.push(await make(t, d, s));
    await t.site.tick();
    await sleep(40);
    const said = t.logs.join("\n");
    expect(said).toContain(line);
    // The log names the check, never a key, a signature or a nonce.
    for (const secret of [d.b64, d.passkey.id, d.passkey.key]) expect(said).not.toContain(secret);
    expect(said).not.toMatch(/[A-Za-z0-9+/_-]{32,}/);
    // His site hears nothing of it, whichever check it was: the ack is all the queue sees.
    expect(t.answers()).toEqual([]);
    expect(t.q.w.acks).toEqual([seq]);
    expect(t.r.github.main).toEqual([]);
    expect(t.r.buttons(s)).toEqual(["Ship", "Not now"]);
    expect(t.r.state().messages[s].outcome).toBeUndefined();
    // Nothing is spent either: the device's own answer, both signatures over it, still lands.
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship")));
    await t.site.tick();
    expect(t.answers()[0].state).toBe("applied");
    await sleep(60);
    expect(t.r.github.main).toEqual([SHA1]);
    return t;
  }

  // The shape before this one: the passkey's part with no device signature.
  const older = async (t: Awaited<ReturnType<typeof setup>>, d: Dev, a: Answer) => { const { sig: _, ...rest } = await t.strong(d, a); return rest; };
  test("the passkey alone (the shape before this) presses nothing, and he hears it once: on his site and under the card", async () => {
    const t = await setup({ extra: { siteHoldMs: 5 } });
    const s = await t.ship(), d = await device();
    t.pin(d);
    const was = t.store.devices();
    const a = t.ans(d, s, 0, "Ship"), env = await older(t, d, a);
    for (let i = 0; i < 2; i++) {
      t.q.push(env);
      t.q.push(env);
      await t.site.tick();
      await sleep(40);
      expect(t.answers()).toEqual([{ nonce: a.nonce, state: "refused", why: "Answer in Discord, or reload and tap again" }]);
      expect(wasntUsed(t, s).map((m: any) => m.content)).toEqual([
        'Your answer from your site, "Ship", wasn\'t used: the page it came from is out of date; answer here, or reload it and tap again. The card is still up.']);
    }
    expect((wasntUsed(t, s)[0] as any).flags & 4096).toBe(4096);
    expect(t.r.github.landings).toEqual([]);
    expect(t.r.buttons(s)).toEqual(["Ship", "Not now"]);
    // A passkey alone never says the device was used.
    expect(t.store.devices()).toEqual(was);
    // An ordinary answer beside one, and the whole answer after it, still count.
    const id = await t.ask();
    t.q.push(await older(t, d, t.ans(d, id, 0, "Yes")));
    const plain = t.ans(d, id, 1, "Not now"), whole = t.ans(d, s, 0, "Ship");
    t.q.push(await t.plain(d, plain));
    t.q.push(await t.strong(d, whole));
    await t.site.tick();
    await sleep(40);
    expect(t.answers().slice(0, 2)).toEqual([{ nonce: whole.nonce, state: "applied", why: null }, { nonce: plain.nonce, state: "applied", why: null }]);
    expect(t.r.github.main).toEqual([SHA1]);
  });
  test("the passkey alone, when its refusal must be tried again: the entry stays in the queue until it is settled", async () => {
    const t = await setup();
    const s = await t.ship(), d = await device();
    t.pin(d);
    const site = t.site as any, one = site.one.bind(site), env = await older(t, d, t.ans(d, s, 0, "Ship"));
    site.one = async () => "retry";
    expect(await t.site.settle({ seq: 1, body: env } as any)).toBe("retry");
    site.one = one;
    expect(await t.site.settle({ seq: 1, body: env } as any)).toBe("done");
    expect(t.answers()[0].state).toBe("refused");
  });
  test("the passkey alone, over 10 minutes old or for a card that is closed: his site says so, and a closed card gets no line", async () => {
    const t = await setup();
    const s = await t.ship(), d = await device();
    t.pin(d);
    const late = t.ans(d, s, 0, "Ship", { at: new Date(t.r.t.now - 11 * MIN).toISOString() });
    t.q.push(await older(t, d, late));
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: late.nonce, state: "expired", why: "Too late" });
    expect(wasntUsed(t, s).length).toBe(1);
    t.q.push(await t.strong(d, t.ans(d, s, 1, "Not now")));
    await t.site.tick();
    const closed = t.ans(d, s, 0, "Ship");
    t.q.push(await older(t, d, closed));
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: closed.nonce, state: "refused", why: "Answer in Discord, or reload and tap again" });
    expect(wasntUsed(t, s).length).toBe(1);
  });
  test("the passkey alone that doesn't check out is a log line only: another passkey, another answer's, an unknown or lapsed device, an extra field", async () => {
    const NOT = "not exactly a strong envelope";
    const say = async (make: Parameters<typeof refused>[0]) => { const t = await refused(make, NOT); expect(Object.values(t.r.posted).filter((m: any) => /wasn't used/.test(m.content))).toEqual([]); };
    await say(async (t, d, s) => older(t, { ...d, passkey: { ...d.passkey, priv: (await device()).passkey.priv } }, t.ans(d, s, 0, "Ship")));
    await say(async (t, d, s) => ({ ...(await older(t, d, t.ans(d, s, 0, "Ship"))), assertion: await assertion(d, t.ans(d, s, 0, "Ship")) }));
    await say(async (t, _d, s) => { const x = await device(); return older(t, x, t.ans(x, s, 0, "Ship")); });
    await say(async (t, _d, s) => { const x = await device(); t.pin(x, { last_used: t.r.t.now - 121 * 24 * 60 * MIN }); return older(t, x, t.ans(x, s, 0, "Ship")); });
    await say(async (t, d, s) => ({ ...(await older(t, d, t.ans(d, s, 0, "Ship"))), more: 1 }));
  });
  test("a wrong signature is dropped", async () => {
    await refused(async (t, d, s) => ({ ...(await t.strong(d, t.ans(d, s, 0, "Ship"))), sig: toBase64(new Uint8Array(64).fill(7)) }), DROPPED);
  });
  test("a good passkey from a device he never added (a synced one), naming an added device, is dropped", async () => {
    await refused(async (t, d, s) => {
      const synced: Dev = { ...(await device()), id: d.id, passkey: d.passkey };
      return t.strong(synced, t.ans(d, s, 0, "Ship"));
    }, DROPPED);
  });
  test("another added device's signature is dropped", async () => {
    await refused(async (t, d, s) => {
      const second = await device();
      t.pin(second);
      const a = t.ans(d, s, 0, "Ship");
      const env = await t.strong(d, a);
      return { ...env, sig: await signWithDevice(second.key, strongBytes(a, env.assertion)) };
    }, DROPPED);
  });
  test("parts of two answers never make one: whichever of the two it names, the other's part is dropped", async () => {
    const two = async (t: Awaited<ReturnType<typeof setup>>, d: Dev, s: string) => {
      const x = t.ans(d, s, 0, "Ship"), y = { ...x, nonce: nonce() };
      return [await t.strong(d, x), await t.strong(d, y)];
    };
    await refused(async (t, d, s) => { const [x, y] = await two(t, d, s); return { ...x, sig: y.sig }; }, DROPPED);
    // An assertion swapped for another fails the device's signature, which covers the one made for this answer...
    await refused(async (t, d, s) => { const [x, y] = await two(t, d, s); return { ...x, assertion: y.assertion }; }, DROPPED);
    await refused(async (t, d, s) => { const x = t.ans(d, s, 0, "Ship"); await assertion(d, x); return { ...(await t.strong(d, x)), assertion: await assertion(d, x) }; }, DROPPED);
    // ...and even signed by the device, another answer's assertion fails the passkey's own check.
    await refused(async (t, d, s) => t.strong(d, t.ans(d, s, 0, "Ship"), await assertion(d, t.ans(d, s, 0, "Ship"))), "its passkey assertion was refused (another answer's challenge); dropped");
  });
  test("an ordinary answer's signature is never a strong one's", async () => {
    await refused(async (t, d, s) => { const env = await t.strong(d, t.ans(d, s, 0, "Ship")); return { ...env, sig: await signWithDevice(d.key, bytesOf(env.answer)) }; }, DROPPED);
  });
  test("the device's signature alone isn't enough: a passkey that isn't this device's is dropped", async () => {
    await refused(async (t, d, s) => t.strong({ ...d, passkey: { ...d.passkey, priv: (await device()).passkey.priv } }, t.ans(d, s, 0, "Ship")), "its passkey assertion was refused (a signature that does not verify); dropped");
  });
  test("the device's signature is judged first: with both parts bad, the log names it and never the passkey", async () => {
    const t = await refused(async (t, d, s) => {
      const other = await device();
      return t.strong({ ...other, id: d.id }, t.ans(d, s, 0, "Ship"));
    }, DROPPED);
    expect(t.logs.join("\n")).not.toContain("passkey");
  });
  test("the passkey's part taken off and sent first as an ordinary answer: dropped with its nonce unspent, and the real one after it counts", async () => {
    const t = await setup({ extra: { siteHoldMs: 5 } });
    const s = await t.ship(), d = await device();
    t.pin(d);
    const real = await t.strong(d, t.ans(d, s, 0, "Ship"));
    t.q.push({ kind: "answer", answer: real.answer, sig: real.sig });
    await t.site.tick();
    await sleep(40);
    expect(t.logs.join("\n")).toContain(DROPPED);
    expect(t.answers()).toEqual([]);
    expect(t.store.state().nonces[real.answer.nonce]).toBeUndefined();
    expect(t.r.github.main).toEqual([]);
    t.q.push(real);
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: real.answer.nonce, state: "applied", why: null });
    await sleep(60);
    expect(t.r.github.main).toEqual([SHA1]);
  });
  test("a removed device's strong answer is dropped; set up again, only its new keys count", async () => {
    const t = await setup();
    const s = await t.ship(), d = await device();
    t.pin(d);
    expect(t.site.remove(d.id)).toBe(true);
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship")));
    await t.site.tick();
    expect(t.logs.join("\n")).toContain("a device that isn't added");
    // Set up again it has a new device key, so a new id; the passkey may be the old one, synced.
    const again: Dev = { ...(await device()), passkey: d.passkey };
    t.pin(again);
    t.q.push(await t.strong({ ...d, id: again.id }, t.ans(again, s, 0, "Ship")));
    await t.site.tick();
    expect(t.logs.join("\n")).toContain(DROPPED);
    expect(t.answers().filter((a) => a.state === "applied")).toEqual([]);
    expect(t.r.state().messages[s].outcome).toBeUndefined();
    t.q.push(await t.strong(again, t.ans(again, s, 0, "Ship")));
    await t.site.tick();
    expect(t.answers()[0].state).toBe("applied");
  });
  test("a device removed while its two signatures are being checked: dropped", async () => {
    const t = await setup();
    const s = await t.ship(), d = await device();
    t.pin(d);
    const real = t.store.devices.bind(t.store);
    let first = true;
    t.store.devices = () => {
      const out = real();
      if (first) { first = false; queueMicrotask(() => t.store.saveDevices([])); }
      return out;
    };
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship")));
    await t.site.tick();
    expect(t.logs.join("\n")).toContain("its device was removed or its key changed while it was checked; dropped");
    expect(t.answers()).toEqual([]);
    expect(t.r.state().messages[s].outcome).toBeUndefined();
  });
});

describe("Cain 0.28.0: adding a device", () => {
  async function enroll(d: Dev, at: number) {
    const e: Enroll = { v: 1, purpose: "heycain-enroll", device_key: d.b64, passkey: { id: d.passkey.id, key: d.passkey.key, alg: -7 },
      browser: "Safari", system: "iPhone", at: new Date(at).toISOString(), nonce: nonce() } as Enroll;
    return { e, body: { kind: "enroll", enroll: e, sig: await signWithDevice(d.key, bytesOf(e)) } };
  }
  test("a card with its code; only Add it pins it; one waits at a time; No adds nothing; remove takes it off", async () => {
    const t = await setup();
    const d = await device(), other = await device();
    const first = await enroll(d, t.r.t.now);
    t.q.push(first.body);
    await t.site.tick();
    const card = t.r.last();
    expect(card.content).toBe(`Add Safari on iPhone so you can answer from your site? Tap Add it only if your site shows code ${await enrollCode(first.e)}.`);
    expect(t.r.buttons(card.id)).toEqual(["Add it", "No"]);
    expect(t.store.devices()).toEqual([]);
    // Another while it waits.
    const second = await enroll(other, t.r.t.now);
    t.q.push(second.body);
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: second.e.nonce, state: "refused", why: "Not applied" });
    // No.
    await t.r.tap(snap(card), t.r.ids(card.id)[1]);
    expect(t.store.devices()).toEqual([]);
    expect(t.r.msg(card.id).content).toContain("Not added.");
    expect(t.answers()[0]).toEqual({ nonce: first.e.nonce, state: "refused", why: "Not applied" });
    // Again, and Add it.
    const third = await enroll(d, t.r.t.now);
    t.q.push(third.body);
    await t.site.tick();
    const card2 = t.r.last();
    await t.r.tap(snap(card2), t.r.ids(card2.id)[0]);
    expect(t.store.devices()).toMatchObject([{ id: d.id, label: "Safari on iPhone", device_key: d.b64, passkey: { id: d.passkey.id, key: d.passkey.key }, count: 0 }]);
    expect(t.store.site().devices).toEqual([{ id: d.id, label: "Safari on iPhone" }]);
    expect(t.answers()[0]).toEqual({ nonce: third.e.nonce, state: "applied", why: null });
    expect(t.r.msg(card2.id).content).toContain("Added: Safari on iPhone can answer from your site.");
    // The enrollment card is never offered to the site itself.
    expect(t.store.site().offers[card2.id]).toBeUndefined();
    expect(t.site.remove(d.id)).toBe(true);
    expect(t.store.devices()).toEqual([]);
    expect(t.store.site().devices).toEqual([]);
  });
  test("an enrollment signed by another key is dropped", async () => {
    const t = await setup();
    const d = await device(), other = await device();
    const { e } = await enroll(d, t.r.t.now);
    t.q.push({ kind: "enroll", enroll: e, sig: await signWithDevice(other.key, bytesOf(e)) });
    const posts = t.r.posts();
    await t.site.tick();
    expect(t.r.posts()).toBe(posts);
    expect(t.logs.join("\n")).toContain("enrollment's signature doesn't verify");
  });
});

describe("Cain 0.28.0: the whys his site shows", () => {
  test("only a few fixed phrases, none with a word his filter holds", async () => {
    const { SITE_WHYS, siteWhy } = await import("../rootfs/opt/cain/link/site");
    for (const w of Object.values(SITE_WHYS)) expect(w).not.toMatch(/card/i);
    expect(siteWhy("applied", null)).toBeNull();
    expect(siteWhy("expired", "that card is gone from Discord")).toBe("Too late");
    expect(siteWhy("refused", "the calendar specialist said: anything at all")).toBe("Not applied");
  });
});

describe("Cain 0.28.0: the poll", () => {
  test("every 5 seconds while an offer is open, 10 otherwise; failures show in its health", async () => {
    const t = await setup();
    expect(t.site.interval()).toBe(10_000);
    await t.ask();
    t.site.refresh();
    expect(t.site.interval()).toBe(5_000);
    t.q.w.down = true;
    await t.site.tick();
    expect(t.site.health()).toMatchObject({ ok: false, failing_since: t.r.t.now });
    t.q.w.down = false;
    await t.site.tick();
    expect(t.site.health()).toMatchObject({ ok: true, failing_since: null, last_ok: t.r.t.now });
  });
});

// -- review round 2 ------------------------------------------------------------------------------------------------
async function enrollOf(d: Dev, at: number) {
  const e: Enroll = { v: 1, purpose: "heycain-enroll", device_key: d.b64, passkey: { id: d.passkey.id, key: d.passkey.key, alg: -7 },
    browser: "Safari", system: "iPhone", at: new Date(at).toISOString(), nonce: nonce() } as Enroll;
  return { e, body: { kind: "enroll", enroll: e, sig: await signWithDevice(d.key, bytesOf(e)) } };
}
const specialistRows = [{ type: 1, components: [{ type: 2, style: 3, label: "Approve", custom_id: "k:c:a1" }, { type: 2, style: 4, label: "Decline", custom_id: "k:c:d1" }] }];
const wasntUsed = (t: any, id: string) => Object.values(t.r.posted).filter((m: any) => m.message_reference?.message_id === id && /wasn't used/.test(m.content));

describe("Cain 0.28.0 review round 2: the waiting enrollment in site.json", () => {
  test("pending names the waiting device and the card's code; it goes back to null once answered; seq moves each time", async () => {
    const t = await setup();
    t.site.refresh();
    expect(t.store.site().pending).toBeNull();
    const seq0 = t.store.site().seq;
    const d = await device();
    const { e, body } = await enrollOf(d, t.r.t.now);
    t.q.push(body);
    await t.site.tick();
    const code = await enrollCode(e);
    expect(t.store.site().pending).toEqual({ id: d.id, code });
    expect(JSON.parse(readFileSync(t.store.sitePath, "utf8")).pending).toEqual({ id: d.id, code });
    const seq1 = t.store.site().seq;
    expect(seq1).toBeGreaterThan(seq0);
    // The card says to tap Add it only if his site shows this same code.
    const card = t.r.last();
    expect(card.content).toBe(`Add Safari on iPhone so you can answer from your site? Tap Add it only if your site shows code ${code}.`);
    await t.r.tap(snap(card), t.r.ids(card.id)[1]);
    expect(t.store.site().pending).toBeNull();
    expect(t.store.site().seq).toBeGreaterThan(seq1);
  });
  test("every write carries pending; Add it writes the new device and pending null in the same write; run out, it goes null", async () => {
    const t = await setup();
    const writes: any[] = [];
    const save = t.store.saveSite.bind(t.store);
    t.store.saveSite = (f) => { writes.push(snap(f)); save(f); };
    const d = await device();
    const { e, body } = await enrollOf(d, t.r.t.now);
    t.q.push(body);
    await t.site.tick();
    const code = await enrollCode(e);
    const card = t.r.last();
    await t.r.tap(snap(card), t.r.ids(card.id)[0]);
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) {
      expect("pending" in w).toBe(true);
      expect(w.pending === null || (Object.keys(w.pending).sort().join() === "code,id" && w.pending.id === d.id && w.pending.code === code)).toBe(true);
      // Never the device added while it still shows as waiting, nor waiting over with the device not yet there.
      const added = w.devices.some((x: any) => x.id === d.id);
      expect(added && w.pending !== null).toBe(false);
    }
    const first = writes.findIndex((w) => w.devices.some((x: any) => x.id === d.id));
    expect(writes[first - 1].pending).toEqual({ id: d.id, code });
    expect(writes[first].pending).toBeNull();
    // Another device's set-up whose 30 minutes run out: pending goes back to null.
    const other = await device();
    t.q.push((await enrollOf(other, t.r.t.now)).body);
    await t.site.tick();
    expect(t.store.site().pending?.id).toBe(other.id);
    t.r.later(31 * MIN);
    await t.site.tick();
    expect(t.store.site().pending).toBeNull();
  });
});

describe("Cain 0.28.0 review round 2: a specialist's press with no word yet", () => {
  async function pressed(press: (b: any) => Promise<any>) {
    const t = await setup({ extra: { press } });
    const card = await t.r.link.addCard({ text: "Move the dentist to 3 PM?", rows: specialistRows, kind: "card", ordinary: ["k:c:a1", "k:c:d1"] });
    const id = await t.r.link.show(card, { item: "none" });
    const d = await device();
    t.pin(d);
    const a = t.ans(d, id, 0, "Approve");
    t.q.push(await t.plain(d, a));
    await t.site.tick();
    return { t, id, a };
  }
  test("a 202 (in its tap journal, busy) is neither recorded nor refused; the specialist's note settles it applied", async () => {
    const { t, id, a } = await pressed(async () => ({ status: 202, body: { status: "working", queued: true } }));
    expect(t.answers()).toEqual([]);
    expect(wasntUsed(t, id)).toEqual([]);
    expect(t.r.state().messages[id].sitePending?.nonce).toBe(a.nonce);
    t.site.refresh();
    expect(t.store.site().offers[id]).toBeUndefined();
    await t.r.link.followup(`site:${siteIdOf(a.nonce)}`, "", "ok");
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
    expect(t.r.state().messages[id].sitePending).toBeUndefined();
    expect(Object.values(t.r.posted).some((m: any) => m.message_reference?.message_id === id && m.content === "Answered on your site: Approve")).toBe(true);
    // A second word on the same press changes nothing.
    await t.r.link.followup(`site:${siteIdOf(a.nonce)}`, "", "stale");
    expect(t.answers().filter((x) => x.nonce === a.nonce)).toEqual([{ nonce: a.nonce, state: "applied", why: null }]);
  });
  test("no reply at all: still pending; a later refusal from the specialist is what records it refused", async () => {
    const { t, id, a } = await pressed(async () => { throw new Error("timed out"); });
    expect(t.answers()).toEqual([]);
    expect(wasntUsed(t, id)).toEqual([]);
    await t.r.link.followup(`site:${siteIdOf(a.nonce)}`, "", "stale");
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "refused", why: "Not applied" });
    expect(wasntUsed(t, id).length).toBe(1);
    t.site.refresh();
    expect(t.store.site().offers[id]).toBeTruthy();
  });
  test("a reply whose outcome the specialist can't tell is not a refusal either", async () => {
    const { t, id } = await pressed(async () => ({ status: 200, body: { status: "error", outcome: "unknown" } }));
    expect(t.answers()).toEqual([]);
    expect(wasntUsed(t, id)).toEqual([]);
  });
  test("at the fallback the card offers again and nothing false is recorded; a word after still settles it", async () => {
    const { t, id, a } = await pressed(async () => ({ status: 202, body: { status: "working", queued: true } }));
    t.r.later(SITE_PENDING_MS + 1);
    t.site.refresh();
    expect(t.store.site().offers[id]).toBeTruthy();
    expect(t.answers()).toEqual([]);
    await t.r.link.followup(`site:${siteIdOf(a.nonce)}`, "", "ok");
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
  });
  test("a definite refusal at the press (403, turned away unread) is refused at once", async () => {
    const { t, a } = await pressed(async () => ({ status: 403, body: { status: "refused" } }));
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "refused", why: "Not applied" });
  });
});

describe("Cain 0.28.0 review round 2: a Ship from the site is shown before its hold starts", () => {
  test("his line is a new message that notifies him, with Stop; the hold starts only after it and the card's edit", async () => {
    const t = await setup({ extra: { siteHoldMs: 60 } });
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship")));
    await t.site.tick();
    const line = Object.values(t.r.posted).find((m: any) => m.content === SITE_SHIP_LINE) as any;
    expect(line).toBeTruthy();
    expect(line.message_reference).toBeUndefined();
    expect((line.flags ?? 0) & 4096).toBe(0);
    expect(t.r.buttons(line.id)).toEqual(["Stop"]);
    expect(SITE_SHIP_LINE).toBe("You tapped Ship on your site: it lands in 30 seconds unless you tap Stop.");
    const m = t.r.state().messages[s];
    expect(m.shipping).toMatchObject({ edited: true, told: true, site: true });
    expect(m.shipping!.hold).toBe(t.r.t.now + 60);
    await sleep(200);
    expect(t.r.github.main).toEqual([SHA1]);
  });
  test("an edit Discord won't take: tried again, then nothing lands, the card stays as it was, and it's refused", async () => {
    const t = await setup({ extra: { siteHoldMs: 20 } });
    const s = await t.ship();
    const before = snap(t.r.msg(s));
    const d = await device();
    t.pin(d);
    t.r.failing.add("PATCH");
    const a = t.ans(d, s, 0, "Ship");
    t.q.push(await t.strong(d, a));
    await t.site.tick();
    expect(t.r.calls.filter((c) => c.method === "PATCH" && c.path === `/channels/${DM}/messages/${s}`).length).toBe(3);
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "refused", why: "Not applied" });
    expect(t.r.msg(s).content).toBe(before.content);
    expect(t.r.buttons(s)).toEqual(["Ship", "Not now"]);
    expect(t.r.state().messages[s].outcome).toBeUndefined();
    expect(t.r.state().messages[s].shipping).toBeUndefined();
    expect(Object.values(t.r.posted).some((m: any) => m.content === SITE_SHIP_LINE)).toBe(false);
    await sleep(100);
    expect(t.r.github.landings).toEqual([]);
  });
  test("his line can't go: the card is put back on Discord, nothing lands, and it's refused", async () => {
    const t = await setup({ extra: { siteHoldMs: 20 } });
    const s = await t.ship();
    const before = snap(t.r.msg(s));
    const d = await device();
    t.pin(d);
    t.r.failing.add(`POST /channels/${DM}/messages`);
    const a = t.ans(d, s, 0, "Ship");
    t.q.push(await t.strong(d, a));
    await t.site.tick();
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "refused", why: "Not applied" });
    expect(t.r.msg(s).content).toBe(before.content);
    expect(t.r.buttons(s)).toEqual(["Ship", "Not now"]);
    expect(t.r.state().messages[s].shipping).toBeUndefined();
    await sleep(100);
    expect(t.r.github.landings).toEqual([]);
  });
});

describe("Cain 0.28.0 review round 2: a Ship from the site cut off before it was shown", () => {
  test("the sweep never lands it, and its card says so", async () => {
    const t = await setup({ extra: { siteHoldMs: 20 } });
    const s = await t.ship();
    // As a restart leaves it: answered from the site, its line not yet on the card nor told to him.
    const st = t.r.state();
    st.messages[s].outcome = "answered"; st.messages[s].label = "Ship";
    st.messages[s].shipping = { state: "landing", at: t.r.t.now, text: "Cain 0.8.0 ready.", line: SITE_SHIP_LINE, edited: false, site: true, told: false } as any;
    t.r.setState(st);
    t.r.later(6 * MIN);
    await t.r.link.sweep();
    await t.r.link.whenLanded();
    expect(t.r.github.landings).toEqual([]);
    expect(t.r.state().messages[s].shipping!.state).not.toBe("landing");
    expect(t.r.msg(s).content).not.toContain(SITE_SHIP_LINE);
  });
});

describe("Cain 0.28.0 review round 2: an answer's time is never later than when it reached home", () => {
  test("a device clock ahead can't outlast a Stop and Turn back on tapped during the hold", async () => {
    const t = await setup({ extra: { siteHoldMs: 60 } });
    const s = await t.ship();
    const d = await device();
    t.pin(d);
    const arrived = t.r.t.now;
    t.q.push(await t.strong(d, t.ans(d, s, 0, "Ship", { at: new Date(arrived + 5 * MIN).toISOString() })));
    await t.site.tick();
    expect(t.r.state().messages[s].shipping!.at).toBe(arrived);
    // Stop, then Turn back on, a moment after it reached home (before the 5 minutes its device claimed).
    t.r.stop.at = arrived + 1;
    await sleep(200);
    expect(t.r.github.main).toEqual([]);
  });
});

describe("Cain 0.28.0 review round 2: the ack", () => {
  test("one ack a good poll, through the cursor; one the Worker didn't take is sent again at the next", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    const seq = t.q.push(await t.plain(d, t.ans(d, id, 0, "Yes")));
    t.q.w.ackDown = true;
    await t.site.tick();
    expect(t.q.w.acks).toEqual([]);
    expect(t.store.state().cursor).toBe(seq);
    expect(t.store.state().acked ?? 0).toBe(0);
    expect(t.site.health().ok).toBe(false);
    t.q.w.ackDown = false;
    await t.site.tick();
    expect(t.q.w.acks).toEqual([seq]);
    expect(t.store.state().acked).toBe(seq);
    expect(t.site.health().ok).toBe(true);
    await t.site.tick();
    expect(t.q.w.acks).toEqual([seq]);
    // The answer was applied once, not again on the poll after the failed ack.
    expect(t.r.relayed.filter((x) => x.includes("from his site")).length).toBe(1);
  });
});

describe("Cain 0.28.0 review round 2: the poll loop", () => {
  test("stop() ends it for good, even mid-poll", async () => {
    const t = await setup();
    t.site.start();
    expect(t.site.armed()).toBe(true);
    t.site.stop();
    expect(t.site.armed()).toBe(false);
    const t2 = await setup();
    t2.q.w.onFetch = () => t2.site.stop();
    t2.site.start();
    await sleep(1_300);
    expect(t2.q.w.asked.length).toBe(1);
    expect(t2.site.armed()).toBe(false);
  });
  test("while polls fail it backs off, doubling to a few minutes; once one works it's back to 60 seconds", async () => {
    const t = await setup();
    t.q.w.down = true;
    const waits: number[] = [];
    for (let i = 0; i < 9; i++) { await t.site.tick(); waits.push(t.site.interval()); }
    expect(waits).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000, 300_000]);
    t.q.w.down = false;
    await t.site.tick();
    expect(t.site.interval()).toBe(10_000);
  });
  test("no tokens counts as failing: nothing is fetched, and its health says so", async () => {
    const t = await setup({ noTokens: true });
    expect(await t.site.tick()).toBe(0);
    expect(t.q.w.asked).toEqual([]);
    expect(t.site.health().ok).toBe(false);
    expect(t.site.interval()).toBe(10_000);
  });
  test("failing for 10 minutes raises one alarm; a poll that works clears it", async () => {
    const t = await setup();
    t.q.w.down = true;
    await t.site.tick();
    t.r.later(9 * MIN);
    await t.site.tick();
    expect(t.alarms.raised).toEqual([]);
    t.r.later(MIN);
    await t.site.tick();
    await t.site.tick();
    expect(t.alarms.raised.length).toBe(1);
    expect(t.alarms.raised[0]).not.toMatch(new RegExp(String.fromCharCode(0x2014) + "|card"));
    t.q.w.down = false;
    await t.site.tick();
    expect(t.alarms.cleared).toBe(1);
    await t.site.tick();
    expect(t.alarms.cleared).toBe(1);
  });
  test("a site.json with v and seq but no offers doesn't throw out of interval()", async () => {
    const t = await setup();
    writeFileSync(t.store.sitePath, JSON.stringify({ v: 1, seq: 3 }));
    expect(() => t.site.interval()).not.toThrow();
    expect(t.site.interval()).toBe(10_000);
    expect(t.store.site().offers).toEqual({});
  });
});

describe("Cain 0.28.0 review round 2: a Discord tap behind an answer from his site", () => {
  test("it is ACKed before it waits on the card's key, and gets no second interaction callback", async () => {
    let release: () => void = () => {};
    const presses: any[] = [];
    const t = await setup({ extra: { press: (b: any) => { presses.push(b); return new Promise((ok) => { release = () => ok({ status: 200, body: { status: "ok", press: "ok" } }); }); } } });
    const card = await t.r.link.addCard({ text: "Move the dentist to 3 PM?", rows: specialistRows, kind: "card", ordinary: ["k:c:a1", "k:c:d1"] });
    const id = await t.r.link.show(card, { item: "none" });
    const d = await device();
    t.pin(d);
    t.q.push(await t.plain(d, t.ans(d, id, 0, "Approve")));
    const ticking = t.site.tick();
    for (let i = 0; i < 50 && !presses.length; i++) await sleep(5);
    expect(presses.length).toBe(1);
    const tapping = t.r.tap(snap(t.r.msg(id)), "k:c:d1");
    await sleep(20);
    expect(t.r.answers()).toEqual([6]);              // deferred while the site's press holds the key
    release();
    await Promise.all([ticking, tapping]);
    expect(t.r.answers()).toEqual([6]);              // one interaction callback, never a second
  });
});

describe("Cain 0.28.0 review round 2: forget a device from Cain", () => {
  test("/site-devices lists ids and labels; /site-forget finds one by id or a label only one has, and only asks", async () => {
    const t = await setup();
    const a = await device(), b = await device(), c = await device();
    t.pin(a);
    const base = t.store.devices()[0];
    t.store.saveDevices([base, { ...base, id: b.id, label: "Chrome on Windows" }, { ...base, id: c.id, label: "Chrome on Windows" }]);
    const routes = linkRoutes({ link: t.r.link, toHarness: async () => true, site: { list: () => t.site.list(), find: (w) => t.site.find(w) } });
    const call = async (path: string, body: unknown, caller: any = "cain") => {
      const res = await routes(new Request(`http://127.0.0.1${path}`, { method: "POST" }), new URL(`http://127.0.0.1${path}`), caller, JSON.stringify(body));
      return { status: res.status, body: await res.json() as any };
    };
    const listed = await call("/site-devices", {});
    expect(listed.body.devices).toEqual([{ id: a.id, label: "Safari on iPhone", tag: a.id.slice(0, 8) }, { id: b.id, label: "Chrome on Windows", tag: b.id.slice(0, 8) },
      { id: c.id, label: "Chrome on Windows", tag: c.id.slice(0, 8) }]);
    expect(JSON.stringify(listed.body)).not.toContain(a.b64);
    expect((await call("/site-forget", { device: "safari on iphone" })).body.status).toBe("asked");
    const shared = await call("/site-forget", { device: "Chrome on Windows" });
    expect(shared.status).toBe(400);
    expect(shared.body.said).toContain("by its tag or id");
    expect((await call("/site-forget", { device: c.id })).body.status).toBe("asked");
    // Asked twice, removed nothing.
    expect(t.store.devices().map((x) => x.id)).toEqual([a.id, b.id, c.id]);
    expect((await call("/site-forget", { device: "iPad" })).status).toBe(400);
    expect((await call("/site-forget", { device: b.id }, "specialist")).status).toBe(403);
  });
});

describe("Cain 0.28.0 review round 4: a device goes only on his tap", () => {
  async function forgetSetup() {
    const t = await setup();
    const a = await device(), b = await device();
    t.pin(a);
    const base = t.store.devices()[0];
    t.store.saveDevices([base, { ...base, id: b.id, label: "Chrome on Windows" }]);
    const routes = linkRoutes({ link: t.r.link, toHarness: async () => true, site: { list: () => t.site.list(), find: (w) => t.site.find(w) } });
    const forget = async (who: string) => {
      const res = await routes(new Request("http://127.0.0.1/site-forget", { method: "POST" }), new URL("http://127.0.0.1/site-forget"), "cain", JSON.stringify({ device: who }));
      return { status: res.status, body: await res.json() as any };
    };
    return { t, a, b, forget };
  }
  test("the route alone removes nothing: it posts him a card naming the device", async () => {
    const { t, a, b, forget } = await forgetSetup();
    const posts = t.r.posts();
    const out = await forget(a.id);
    expect(out.body.status).toBe("asked");
    expect(t.r.posts()).toBe(posts + 1);
    const card = t.r.last();
    expect(card.content).toBe(`Remove Safari on iPhone (device ${a.id.slice(0, 8)}) so it can't answer your cards from your site any more?`);
    expect(t.r.buttons(card.id)).toEqual(["Remove it", "Keep it"]);
    expect(t.store.devices().map((x) => x.id)).toEqual([a.id, b.id]);
    // Never offered to the site itself.
    expect(t.store.site().offers[card.id]).toBeUndefined();
  });
  test("his Remove it removes that device once; Keep it removes nothing", async () => {
    const { t, a, b, forget } = await forgetSetup();
    await forget(a.id);
    const card = t.r.last();
    expect(await t.r.tap(snap(card), t.r.ids(card.id)[0])).toBe("device removed");
    expect(t.store.devices().map((x) => x.id)).toEqual([b.id]);
    expect(t.store.site().devices).toEqual([{ id: b.id, label: "Chrome on Windows" }]);
    expect(t.r.msg(card.id).content).toContain(`Removed: Safari on iPhone (device ${a.id.slice(0, 8)}) can't answer from your site any more.`);
    await forget(b.id);
    const kept = t.r.last();
    expect(await t.r.tap(snap(kept), t.r.ids(kept.id)[1])).toBe("device kept");
    expect(t.store.devices().map((x) => x.id)).toEqual([b.id]);
  });
  test("a second tap on the card, or a tap for another id, removes nothing", async () => {
    const { t, a, b, forget } = await forgetSetup();
    await forget(a.id);
    const card = t.r.last();
    const tapped = snap(card);
    expect(await t.r.tap(tapped, t.r.ids(card.id)[0])).toBe("device removed");
    // He adds it again; the old card's button, tapped again, does nothing.
    t.pin(a);
    expect(await t.r.tap(tapped, t.r.ids(card.id)[0])).not.toBe("device removed");
    expect(t.store.devices().map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    // A fresh card for a (a moment later); a button naming b on it does nothing.
    t.r.t.now += 1000;
    await forget(a.id);
    const card2 = t.r.last();
    expect(await t.r.tap(snap(card2), `${FORGET_PREFIX}${b.id}`)).toBe("refused: not this card's button");
    expect(t.store.devices().map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
  });
});

describe("Cain 0.28.0 fix-only round 3: the removal card", () => {
  async function twins() {
    const t = await setup();
    const a = await device(), b = await device(), c = await device();
    t.pin(a);
    const base = t.store.devices()[0];
    // b and c share a label; c is the one he means to keep.
    t.store.saveDevices([base, { ...base, id: b.id, label: "Chrome on Windows" }, { ...base, id: c.id, label: "Chrome on Windows" }]);
    const routes = linkRoutes({ link: t.r.link, toHarness: async () => true, site: { list: () => t.site.list(), find: (w) => t.site.find(w) } });
    const call = async (path: string, body: unknown) => {
      const res = await routes(new Request(`http://127.0.0.1${path}`, { method: "POST" }), new URL(`http://127.0.0.1${path}`), "cain", JSON.stringify(body));
      return { status: res.status, body: await res.json() as any };
    };
    return { t, a, b, c, call };
  }
  const it = (card: any, cid: string) => ({ type: 3, id: "11", token: "t", channel_id: DM, user: { id: "x" }, data: { custom_id: cid }, message: snap(card) });

  test("two devices with one label get visibly distinct cards, each tag as the list shows it; each Remove it takes only its own, once", async () => {
    const { t, a, b, c, call } = await twins();
    const listed = (await call("/site-devices", {})).body.devices as { id: string; label: string; tag: string }[];
    const tagOf = (id: string) => listed.find((x) => x.id === id)!.tag;
    expect(tagOf(b.id)).not.toBe(tagOf(c.id));
    expect(tagOf(b.id)).toBe(b.id.slice(0, 8));
    // He names the one he means by its tag from the list.
    expect((await call("/site-forget", { device: tagOf(b.id) })).body.said).toContain(`(device ${tagOf(b.id)})`);
    const cardB = t.r.last();
    t.r.t.now += 1000;
    expect((await call("/site-forget", { device: c.id })).body.status).toBe("asked");
    const cardC = t.r.last();
    expect(cardB.content).not.toBe(cardC.content);
    expect(cardB.content).toBe(`Remove Chrome on Windows (device ${tagOf(b.id)}) so it can't answer your cards from your site any more?`);
    expect(cardC.content).toBe(`Remove Chrome on Windows (device ${tagOf(c.id)}) so it can't answer your cards from your site any more?`);
    expect(await t.r.tap(snap(cardB), t.r.ids(cardB.id)[0])).toBe("device removed");
    expect(t.store.devices().map((x) => x.id)).toEqual([a.id, c.id]);
    expect(t.r.msg(cardB.id).content).toContain(`Removed: Chrome on Windows (device ${tagOf(b.id)})`);
    expect(await t.r.tap(snap(cardB), t.r.ids(cardB.id)[0])).not.toBe("device removed");
    expect(t.store.devices().map((x) => x.id)).toEqual([a.id, c.id]);
    expect(await t.r.tap(snap(cardC), t.r.ids(cardC.id)[0])).toBe("device removed");
    expect(t.store.devices().map((x) => x.id)).toEqual([a.id]);
    expect(await t.r.tap(snap(cardC), t.r.ids(cardC.id)[0])).not.toBe("device removed");
    expect(t.store.devices().map((x) => x.id)).toEqual([a.id]);
  });

  test("a tag two ids share gives way to the whole id, on the list and the card alike", async () => {
    expect(deviceTag("0123456789abcdef", ["0123456789abcdef", "0123456700000000"])).toBe("0123456789abcdef");
    expect(deviceTag("0123456789abcdef", ["0123456789abcdef", "fedcba9876543210"])).toBe("01234567");
    const t = await setup();
    const a = await device();
    t.pin(a);
    const base = t.store.devices()[0];
    const x = "abcdef0011111111", y = "abcdef0022222222";
    t.store.saveDevices([base, { ...base, id: x, label: "Chrome on Windows" }, { ...base, id: y, label: "Chrome on Windows" }]);
    expect(t.site.list().map((d) => d.tag)).toEqual([a.id.slice(0, 8), x, y]);
    // The shared tag names neither.
    expect(t.site.find("abcdef00").status).toBe("refused");
    const found = t.site.find(y);
    await t.r.link.forgetCard(found.device!);
    expect(t.r.last().content).toContain(`(device ${y})`);
  });

  test("forgetTap itself refuses a card already answered or past 24 hours, even with the device added again under that id", async () => {
    const { t, a, b, c, call } = await twins();
    const link = t.r.link as any;
    await call("/site-forget", { device: a.id });
    const card = t.r.last();
    const remove = t.r.ids(card.id)[0];
    expect(await t.r.tap(snap(card), remove)).toBe("device removed");
    t.pin(a);
    // Straight into forgetTap, past the shared dispatch: the card's outcome refuses it.
    expect(await link.forgetTap(it(card, remove), remove, card.id)).toMatch(/^dead: /);
    expect(await t.r.tap(snap(card), remove)).not.toBe("device removed");
    expect(t.store.devices().map((x) => x.id)).toContain(a.id);
    // A card left unanswered past its 24 hours, its device there all along.
    t.r.t.now += 1000;
    await call("/site-forget", { device: b.id });
    const old = t.r.last();
    const removeB = t.r.ids(old.id)[0];
    t.r.t.now += FORGET_LIFE_MS;
    expect(await link.forgetTap(it(old, removeB), removeB, old.id)).toMatch(/^dead: /);
    expect(t.r.state().messages[old.id].outcome).toBe("expired");
    expect(await t.r.tap(snap(old), removeB)).not.toBe("device removed");
    // Even a record whose expiry was lost or pushed out: its posting time still bounds it.
    t.r.t.now += 1000;
    await call("/site-forget", { device: b.id });
    const later = t.r.last();
    const s = t.r.state();
    s.messages[later.id].expires = t.r.t.now + 10 * FORGET_LIFE_MS;
    t.r.setState(s);
    t.r.t.now += FORGET_LIFE_MS;
    expect(await link.forgetTap(it(later, t.r.ids(later.id)[0]), t.r.ids(later.id)[0], later.id)).toMatch(/^dead: /);
    // Nothing was removed by any of them: a (added again), b and c are all still there.
    expect(t.store.devices().map((x) => x.id).sort()).toEqual([a.id, b.id, c.id].sort());
  });

  test("removal and keep buttons never share the enrollment prefix, and never reach enrollTap or any enrollment path", async () => {
    for (const p of [FORGET_PREFIX, KEEP_PREFIX]) {
      expect(p.startsWith(ENROLL_PREFIX)).toBe(false);
      expect(ENROLL_PREFIX.startsWith(p)).toBe(false);
    }
    expect(FORGET_PREFIX.startsWith(KEEP_PREFIX) || KEEP_PREFIX.startsWith(FORGET_PREFIX)).toBe(false);
    let enrolled = 0, answered = 0;
    const t = await setup({ extra: { siteEnroll: () => { answered++; return { ok: true, label: "x" }; } } });
    const link = t.r.link as any;
    const realEnrollTap = link.enrollTap.bind(link);
    link.enrollTap = (...x: any[]) => { enrolled++; return realEnrollTap(...x); };
    const a = await device(), d = await device();
    t.pin(a);
    // An enrollment card waiting on his tap.
    const pend = await enrollOf(d, t.r.t.now);
    t.q.push(pend.body);
    await t.site.tick();
    const enrollCard = t.r.last();
    expect(t.r.ids(enrollCard.id)[0].startsWith(ENROLL_PREFIX)).toBe(true);
    // A removal card for a.
    await t.r.link.forgetCard({ id: a.id, label: "Safari on iPhone" });
    const forgetCard = t.r.last();
    const [rm, keep] = t.r.ids(forgetCard.id);
    expect(rm.startsWith(ENROLL_PREFIX) || keep.startsWith(ENROLL_PREFIX)).toBe(false);
    // Removal and keep buttons, on the enrollment card: refused before enrollTap.
    for (const cid of [`${FORGET_PREFIX}${d.id}`, `${KEEP_PREFIX}${d.id}`, rm, keep])
      expect(await t.r.tap(snap(enrollCard), cid)).toBe("refused: not this card's button");
    // On a plain question: refused, never taken as its answer.
    const q = await t.ask();
    expect(await t.r.tap(snap(t.r.msg(q)), rm)).toBe("refused: not this card's button");
    expect(t.r.state().messages[q].outcome).toBeUndefined();
    // Keep it, then Remove it on a fresh card: only the removal path.
    expect(await t.r.tap(snap(forgetCard), keep)).toBe("device kept");
    t.r.t.now += 1000;
    await t.r.link.forgetCard({ id: a.id, label: "Safari on iPhone" });
    const again = t.r.last();
    expect(await t.r.tap(snap(again), t.r.ids(again.id)[0])).toBe("device removed");
    expect(enrolled).toBe(0);
    expect(answered).toBe(0);
    expect(t.store.devices().map((x) => x.id)).toEqual([]);
    expect(t.store.state().enroll?.id).toBe(d.id);
    // An enrollment button on the removal card is refused too.
    t.r.t.now += 1000;
    await t.r.link.forgetCard({ id: d.id, label: "Safari on iPhone" });
    const third = t.r.last();
    expect(await t.r.tap(snap(third), `${ENROLL_PREFIX}add:${d.id}`)).toBe("refused: not this card's button");
    expect(enrolled).toBe(0);
    expect(answered).toBe(0);
  });
});

describe("Cain 0.28.0 review round 3", () => {
  test("a set-up whose code a card showed for another device is refused: no card, recorded refused", async () => {
    const t = await setup();
    const d = await device();
    const first = await enrollOf(d, t.r.t.now);
    const code = await enrollCode(first.e);
    const st = t.store.state();
    t.store.saveState({ ...st, codes: { [code]: { id: "0000111122223333", at: t.r.t.now - 60 * MIN } } } as any);
    const posts = t.r.posts();
    t.q.push(first.body);
    await t.site.tick();
    expect(t.r.posts()).toBe(posts);
    expect(t.answers()[0]).toEqual({ nonce: first.e.nonce, state: "refused", why: "Not applied" });
    expect(t.store.site().pending).toBeNull();
  });
  test("its code is kept with its device; the same device again is fine; an old code lapses after 30 days", async () => {
    const t = await setup();
    const d = await device();
    const first = await enrollOf(d, t.r.t.now);
    const code = await enrollCode(first.e);
    t.q.push(first.body);
    await t.site.tick();
    expect((t.store.state() as any).codes[code].id).toBe(d.id);
    // A record of that code under another device past 30 days no longer counts.
    const other = await device();
    const t2 = await setup();
    const e2 = await enrollOf(other, t2.r.t.now);
    const c2 = await enrollCode(e2.e);
    t2.store.saveState({ ...t2.store.state(), codes: { [c2]: { id: "0000111122223333", at: t2.r.t.now - CODE_KEEP_MS - 1 } } } as any);
    const posts = t2.r.posts();
    t2.q.push(e2.body);
    await t2.site.tick();
    expect(t2.r.posts()).toBe(posts + 1);
  });
  test("an entry numbered far past the clock is skipped; the cursor never moves to it, and real ones still settle", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    t.q.w.entries.push({ seq: t.r.t.now + 2 * 24 * 60 * MIN, received: new Date().toISOString(), body: { kind: "junk" } });
    const a = t.ans(d, id, 0, "Yes");
    const seq = t.q.push(await t.plain(d, a));
    await t.site.tick();
    expect(t.store.state().cursor).toBe(seq);
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
    expect(t.logs.join(" | ")).toContain("far past the clock");
  });
  test("its own answer seen again after a retry (spent, not listed) records nothing; the specialist's word still settles it", async () => {
    const t = await setup();
    const id = await t.ask();
    const d = await device();
    t.pin(d);
    const a = t.ans(d, id, 0, "Yes");
    const st = t.store.state();
    t.store.saveState({ ...st, nonces: { ...st.nonces, [a.nonce]: t.r.t.now } });
    t.q.push(await t.plain(d, a));
    await t.site.tick();
    expect(t.answers()).toEqual([]);
    await t.site.settled({ nonce: a.nonce, card: id, label: "Yes", state: "applied", why: null });
    expect(t.answers()[0]).toEqual({ nonce: a.nonce, state: "applied", why: null });
  });
  test("a Worker not deployed yet (404 on the queue) is quiet and not live; once it answers, live; a 404 after that fails", async () => {
    const t = await setup();
    t.q.w.old = true;
    await t.site.tick();
    t.r.later(11 * MIN);
    await t.site.tick();
    expect(t.alarms.raised).toEqual([]);
    expect(t.site.health().ok).toBe(true);
    expect(t.store.live()).toBe(false);
    expect(t.logs.filter((l) => l.includes("not deployed")).length).toBe(1);
    t.q.w.old = false;
    await t.site.tick();
    expect(t.store.live()).toBe(true);
    t.q.w.old = true;
    await t.site.tick();
    expect(t.site.health().ok).toBe(false);
  });
});
