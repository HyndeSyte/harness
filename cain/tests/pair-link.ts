// The real link for tests/test_site_guard_pair.py: one JSON order a line in, one answer a line out; a tap it hands to the
// App goes out as { hand }, and the App may ask it things before its word on the tap comes in. Discord, the site's
// queue and his devices are stand-ins, and every key is made here and gone with it; the link's own code is what ships.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkRoutes } from "../rootfs/opt/cain/link/http";
import { revOf, SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { bytesOf, deviceIdOf, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { makeBoxPair, messageBytes, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { signTap } from "../rootfs/opt/cain/surface/shared/tap";
import { BOT, OWNER, rig } from "./link-rig";

const dir = mkdtempSync(join(tmpdir(), "cain-pair-"));
const queue: any[] = [], devices: any[] = [];
let site: SiteAnswers;
const r = rig({ extra: { talkSent: (n: any) => site.captured(n), siteSaid: (id: string) => site.saidOnSite(id),
  siteSettled: (x: any) => site.settled(x), siteRetryMs: 1,
  press: async (body: any) => { say({ press: body }); return { status: 200, body: (await next()).word }; } } });   // the App's reply to a card's button
const store = new SiteStore(dir);
site = new SiteAnswers({
  link: { siteTap: (a: any) => r.link.siteTap(a), siteNote: (c: any, t: any) => r.link.siteNote(c, t), enrollCard: (e: any) => r.link.enrollCard(e),
    siteTalk: (text: string, n: any) => r.link.siteTalk(text, n), siteWords: (id: string) => r.link.siteWords(id),
    siteReply: (text: string, to: string, n: string) => r.link.siteReply(text, to, n) },
  load: () => r.state(), store, now: () => r.t.now, log: () => {}, alarm: () => {}, clearAlarm: () => {}, relay: () => {},
  talkIn: join(dir, "in"), folder: () => {}, tokens: () => ({ id: "fake", secret: "fake", token: "fake" }),
  handTap: async (id: string) => {
    say({ hand: id, text: r.posted[id].content });
    for (;;) { const o = await next(); if (o.do === "word") return o.word; await serve(o); }
  },
  fetch: (async (url: any) => String(url).includes("/ack") ? Response.json({ ok: true })
    : Response.json(queue, { headers: { "x-surface-reads": "3,4,5,6,7" } })) as any,
} as any);
const route = linkRoutes({ link: r.link, toHarness: async () => true, site: { list: () => site.list(), find: (w: unknown) => site.find(w),
  proof: (id: string) => site.proof(id), from: (id: string) => site.from(id), after: (id: string) => site.after(id) } } as any);

const lines = console[Symbol.asyncIterator]();
const say = (x: unknown) => console.log(JSON.stringify(x));
async function next(): Promise<any> {
  const { value, done } = await lines.next();
  if (!done && value) return JSON.parse(value);
  rmSync(dir, { recursive: true, force: true });                       // the test is over
  process.exit(0);
}
async function serve(o: any) {
  r.t.now = o.now;
  try { say({ ok: await orders[o.do](o) }); } catch (e: any) { say({ error: String(e?.stack ?? e) }); }
}

let seq = 1_700_000_000_000;
const arrives = async (d: any, said: any) => {
  const m = await sealMessage(d.box, d.id, store.site().talk!.inbox, said, new Date(r.t.now).toISOString(), randomBytes(16).toString("hex"));
  queue.splice(0, queue.length, { seq: ++seq, received: new Date(r.t.now).toISOString(), body: { kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) } });
  await site.tick();
  const copy = site["thread"]().entries.filter((e) => e.from === "you").at(-1)!.id;
  return { copy, text: r.posted[copy].content };
};

const orders: Record<string, (o: any) => Promise<unknown>> = {
  async device({ label }) {
    const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
    const d = { id: await deviceIdOf(raw), key: k.privateKey, box: await makeBoxPair() };
    devices.push(d);
    store.saveDevices([...store.devices(), { id: d.id, label, device_key: toBase64(raw), passkey: { id: "cred", key: "spki" },
      count: 0, added: r.t.now, last_used: r.t.now } as any]);
    return d.id;
  },
  types: ({ dev, text }) => arrives(devices[dev], { about: null, text }),
  taps: async ({ dev, answer, card }) => arrives(devices[dev], { about: null, text: answer === "do" ? "Do it" : "Not now",
    tap: await signTap(devices[dev].key, devices[dev].id, { kind: card.kind, id: card.id, answer }, card.strings, new Date(r.t.now)) }),
  async answers({ dev, text, rows, label, signed }) {                     // a card's own button, pressed on his site
    const ids = rows.flatMap((x: any) => x.components.map((c: any) => c.custom_id));
    const card = await r.link.show(await r.link.addCard({ text, rows, kind: "card", ordinary: ids } as any), { item: "none" } as any);
    const labels = rows.flatMap((x: any) => x.components.map((c: any) => c.label)), nonce = randomBytes(16).toString("hex");
    const answer = { v: 1, purpose: "heycain-answer", card, rev: revOf(store.key()!, r.state().messages[card].digest), choice: labels.indexOf(label), label,
      at: new Date(r.t.now).toISOString(), nonce, device: devices[dev].id } as any;
    queue.splice(0, queue.length, { seq: ++seq, received: answer.at, body: { kind: "answer", answer, sig: await signWithDevice(devices[signed ?? dev].key, bytesOf(answer)) } });
    await site.tick();
    return store.site().answers.find((x: any) => x.nonce === nonce) ?? null;
  },
  async asks({ path }) {                                                // as the calendar App asks, on its own routes
    const url = new URL(`http://link${path}`), a = await route(new Request(url), url, "specialist" as any, "");
    return { status: a.status, body: await a.json() };
  },
  async presses({ id, content, rows, by }) {                            // a button in Discord, under a line the App posted
    const before = r.harness.length;
    const m = { id, content, author: { id: BOT }, components: rows };
    r.posted[id] = m;
    const said = await r.tap(structuredClone(m), rows[0].components.at(-1).custom_id, by ? { user: { id: by } } : { user: { id: OWNER } });
    return { said, press: r.harness.slice(before).map(([, b]: any) => b).at(-1) ?? null };
  },
};
store.markLive(r.t.now);
store.markTalkLive(r.t.now);
await site.talkRefresh();
for (;;) await serve(await next());
