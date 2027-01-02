// The files the link keeps for his site (link/site.ts SiteStore), when one is damaged or can't be read: a damaged one is
// set aside before anything is written, and one that can't be read is never written over.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALARM_AFTER_MS, SiteAnswers, SiteStore, Unread, writeSecret } from "../rootfs/opt/cain/link/site";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const ID = "0123456789abcdef", NAMES = ["site.json", "site-state.json", "devices.json"] as const;
function rig() {
  const dir = mkdtempSync(join(tmpdir(), "cain-store-"));
  made.push(dir);
  // The end of the other warning is asked for once a run, standing or not: not counted here.
  const h = { now: Date.UTC(2026, 11, 29, 15), logs: [] as string[], asks: 0, alarms: 0, said: [] as string[], entries: [] as { seq: number; received: string; body: unknown }[] };
  const store = new SiteStore(dir, (l) => h.logs.push(l));
  const begin = () => new SiteAnswers({
    link: { siteTap: async () => { throw new Error("no"); }, siteNote: async () => true, enrollCard: async () => "1", siteTalk: async () => { throw new Error("no"); }, siteSent: async () => null },
    load: () => ({ cards: {}, messages: {} }) as any, store, now: () => h.now, log: (l) => h.logs.push(l), alarm: (c) => { h.alarms++; h.said.push(c); }, clearAlarm: (kind) => { if (kind === "site-kept") h.said.push(`${kind} over`); },
    tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), folder: () => {},
    fetch: (async (url: unknown) => { h.asks++; return Response.json(String(url).includes("/ack") ? {} : h.entries); }) as any,
  });
  return { dir, h, store, begin, site: begin(), at: (n: string) => join(dir, n) };
}
const ANSWER = { v: 1, purpose: "heycain-answer", card: "100000000000000001", rev: "0123456789abcdef", choice: 0, label: "Yes", at: "2026-12-29T15:00:00.000Z", nonce: "0".repeat(32), device: ID };
// A folder where the file should be: there, and no read of it works.
const block = (path: string) => { rmSync(path, { force: true }); mkdirSync(path); };

test("a damaged file is set aside whole, said once, and begun again", () => {
  const t = rig(), read = { "site.json": () => t.store.site(), "site-state.json": () => t.store.state(), "devices.json": () => t.store.devices() };
  // Each damaged one keeps its own copy: a second never goes over the first.
  for (const n of NAMES) for (const [i, bad] of ['{"v":1,"seq":4,"answ', '{"other":true}', "", "null"].entries()) {
    writeFileSync(t.at(n), bad);
    t.h.logs.length = 0;
    read[n](); read[n]();
    expect([n, readFileSync(t.at(`${n}.bad${i ? i + 1 : ""}`), "utf8"), existsSync(t.at(n)), t.h.logs.length]).toEqual([n, bad, false, 1]);
  }
  expect([t.store.site().seq, t.store.state().cursor, t.store.devices(), t.store.devicesLost()]).toEqual([0, 0, [], true]);
  for (const n of NAMES) expect(readFileSync(t.at(`${n}.bad`), "utf8")).toBe('{"v":1,"seq":4,"answ');
});

test("a file that isn't there is only empty, and one that can't be read throws; the key is never made again over it", () => {
  const t = rig();
  expect([t.store.site().seq, t.store.state(), t.store.devices(), t.store.lifeFor(), t.h.logs]).toEqual([0, { cursor: 0, nonces: {} }, [], { for: [], n: 0, at: "" }, []]);
  for (const n of [...NAMES, "site-key", "life-for.json"]) block(t.at(n));
  for (const read of [() => t.store.site(), () => t.store.state(), () => t.store.devices()]) expect(read).toThrow(Unread);
  expect([t.store.key(), t.store.lifeFor(), t.store.devicesRead()]).toEqual([null, null, { list: [], known: false }]);
});

test("while one can't be read nothing is taken or written, the alarm comes after 10 minutes, and it all goes on after", async () => {
  for (const n of NAMES) {
    const t = rig();
    const kept = { "site.json": { v: 1, seq: 7, offers: {}, answers: [{ nonce: "n1", state: "applied", why: null }], devices: [], pending: null, talk: null },
      "site-state.json": { cursor: 5, acked: 5, nonces: { n1: t.h.now } }, "devices.json": [{ id: ID, label: "Safari on iPad", device_key: "k", passkey: { id: "p", key: "k" }, count: 0, added: t.h.now, last_used: t.h.now }] };
    for (const m of NAMES) writeFileSync(t.at(m), JSON.stringify(kept[m]));
    block(t.at(n));
    t.h.entries = [{ seq: 6, received: "", body: {} }];
    expect(await t.site.tick()).toBe(0);
    t.site.refresh();
    for (const m of NAMES) if (m !== n && m !== "site.json") expect(JSON.parse(readFileSync(t.at(m), "utf8"))).toEqual(kept[m] as any);
    if (n !== "site.json") expect(JSON.parse(readFileSync(t.at("site.json"), "utf8"))).toEqual(kept["site.json"]);
    t.h.now += ALARM_AFTER_MS;
    await t.site.tick();
    expect([n, t.h.asks, t.h.alarms]).toEqual([n, 2, 1]);                 // asked only to note what came, and when
    rmSync(t.at(n), { recursive: true });
    writeFileSync(t.at(n), JSON.stringify(kept[n]));
    expect([n, await t.site.tick(), t.store.state().cursor, t.store.state().nonces.n1 !== undefined, t.store.site().answers.length, t.store.devices().length]).toEqual([n, 1, 6, true, 1, 1]);
  }
});

test("one that can't be read in the middle of an entry keeps the entry in the queue", async () => {
  const t = rig();
  t.h.entries = [{ seq: 6, received: "", body: { kind: "answer", answer: ANSWER, sig: "AAAA" } }];
  const real = t.site.settle.bind(t.site);
  t.site.settle = async () => { throw new Unread("devices.json can't be read (EIO)"); };
  expect([await t.site.tick(), t.store.state().cursor, t.site.health().ok]).toEqual([0, 0, false]);
  t.site.settle = real;
  (t.site as any).settleAnswers = async () => { throw new Error("odd"); };   // an error that is nobody's file: it is dropped
  expect([await t.site.tick(), t.store.state().cursor, t.site.health().ok]).toEqual([1, 6, true]);
});

test("a reply that comes before the state can be read waits, behind the ones already kept", async () => {
  const t = rig(), old = { tool: "reply", ids: ["100000000000000001"], reply_to: "100000000000000000", since: t.h.now };
  block(t.at("site-state.json"));
  writeFileSync(t.at("talk.json"), "{");                                  // his thread can't be read either: a reply is held
  await t.site.captured({ tool: "reply", ids: ["100000000000000003"], reply_to: "100000000000000002" });
  rmSync(t.at("site-state.json"), { recursive: true });
  writeFileSync(t.at("site-state.json"), JSON.stringify({ cursor: 1, nonces: {}, handoffs: [old] }));
  await t.site.captured({ tool: "reply", ids: ["100000000000000005"], reply_to: "100000000000000004" });
  expect(t.store.state().handoffs!.map((x: any) => x.ids[0])).toEqual(["100000000000000001", "100000000000000003", "100000000000000005"]);
});

test("a file is whole on disk, name and all: its folder is synced once it has its name", () => {
  const t = rig(), at = t.at("x"), seen: unknown[] = [];
  writeSecret(at, "one", (dir) => { seen.push(dir, readFileSync(at, "utf8"), existsSync(`${at}.tmp`)); });
  expect(seen).toEqual([t.dir, "one", false]);
  writeSecret(at, "two", () => { throw new Error("EIO"); });   // it has its name, so it is never said as not saved
  expect(readFileSync(at, "utf8")).toBe("two");
});

test("when what was still on its way is lost with its file, he is told at once, and again after a restart (notice.sh says the same only once), and the alarm stands a day", async () => {
  const t = rig(), bad = '{"cursor":5,"nonces":{},"stuck":{"k":{"se';
  writeFileSync(t.at("site-state.json"), bad);
  t.store.state();                                                       // set aside, and a stop before anything is said
  const site = t.begin();
  for (let i = 0; i < 3; i++) { await site.tick(); t.h.now += 60_000; }
  expect([t.h.said.length, t.h.said[0].startsWith("an answer, a message or a new device from your site may not have gone in"), readFileSync(t.at("site-state.json.bad"), "utf8")]).toEqual([1, true, bad]);
  await t.begin().tick();
  expect([t.h.said.length, t.h.said[1]]).toEqual([2, t.h.said[0]]);
  const last = t.begin();
  t.h.now += 24 * 3600_000;
  await last.tick();
  await last.tick();
  expect([t.h.said.slice(2), t.store.state().warned]).toEqual([["site-kept over"], {}]);
});
