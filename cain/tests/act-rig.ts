// What the tests of his taps on his own list share: the real link code, the real record keeper and a real git remote. Only
// the clock, the site's queue and Discord are stand-ins. Everything here is invented.
import { mock } from "bun:test";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActDeps, SiteActs } from "../rootfs/opt/cain/link/act";
import { asSent, keyOf, listOf } from "../rootfs/opt/cain/link/life";
import { SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { cycle } from "../rootfs/opt/cain/record/main";
import { siteDir } from "../rootfs/opt/cain/record/site";
import { ACT_TEXT, type ActOn, signAct, type SignedAct } from "../rootfs/opt/cain/surface/shared/act";
import { deviceIdOf, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { momentOf } from "../rootfs/opt/cain/surface/shared/calendar";
import { openLife, sealLife, type Thing } from "../rootfs/opt/cain/surface/shared/life";
import { makeBoxPair, messageBytes, rawOf, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { PENDING, T0, rig } from "./rig";

export const P = "state/PENDING.md", L = "state/later.md", F = "state/life.json", MIN = 60_000, DAY = 24 * 60 * MIN;
export const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n";
export const THINGS = [
  { id: "P11", t: "Fix the gate", a: "home", who: "me", when: "week", proof: "note 12", can: "Ask two makers for a price" },
  { id: "L001", t: "Paint the shed", a: "farm", who: "me", when: "parked" },
  { id: "N7", t: "Pick a shed", a: "farm", who: "me", when: "week", by: "2099-01-01", choice: { q: "Which shed?", opts: [{ t: "The small one" }, { t: "The big one" }] } },
];
export const dayOn = (n: number) => new Date(T0.getTime() + n * DAY).toISOString().slice(0, 10);
export const made: string[] = [];
// After each test: what it made goes, and node:fs is whole again.
export const clean = () => { mended(); for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); };

export interface Dev { id: string; key: CryptoKey; b64: string; box: CryptoKeyPair; boxRaw: string }
export async function device(): Promise<Dev> {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)), box = await makeBoxPair();
  return { id: await deviceIdOf(raw), key: k.privateKey, b64: toBase64(raw), box, boxRaw: await rawOf(box.publicKey) };
}

export async function home(things: { id: string }[] = THINGS, taps = true) {   // taps: this App was given the part that takes them
  const r = rig({ [P]: PENDING, [L]: LATER, [F]: JSON.stringify({ tz: "America/New_York", things, duties: [] }, null, 1) + "\n" });
  cycle(r.cfg);
  const dir = mkdtempSync(join(tmpdir(), "cain-act-"));
  made.push(r.root, dir);
  const box = siteDir(r.cfg.queue);                   // not there until the first tap
  const h = {
    now: T0.getTime(), logs: [] as string[], relays: [] as string[], lists: 0, posts: 0, entries: [] as { seq: number; received: string; body: unknown }[],
    keeper: true, hide: false, deaf: false, seq: 1_700_000_000_000,
    slept: 0, alarms: [] as string[],
    pause: (() => {}) as () => void,                  // run once at the first wait for the keeper
    reading: (() => {}) as () => void,                // run at each look at the list
    site: true, up: [] as unknown[],                  // whether the site takes uploads, and the answers of the last it took
    heard: new Map<string, string>(),                 // every word it was ever given, by message
    sync: ((_: string) => {}) as (dir: string) => void,   // run at each folder made lasting
    dead: false, turn: false,                         // home has stopped; it is the keeper's turn
  };
  const keeper = (at: number) => { r.at(new Date(at)); h.turn = true; try { cycle(r.cfg); } finally { h.turn = false; } };
  const store = new SiteStore(dir), file = () => readFileSync(join(r.cfg.dir, F), "utf8");
  const start = () => {
    const acts = new SiteActs({ dir, queue: box, outcomes: r.cfg.outcomes, record: r.cfg.dir, holds: r.cfg.holds!,
      taken: () => h.up, read: () => { h.reading(); return h.hide ? null : file(); }, keep: () => store.key(), now: () => h.now,
      sleep: async () => { h.slept++; const p = h.pause; h.pause = () => {}; p(); if (h.dead) throw new Error("home has stopped"); if (h.keeper && queued().length) keeper(h.now); },
      tell: (l) => { if (h.deaf) throw new Error("home stops here"); h.relays.push(l); }, sent: () => { h.lists++; }, log: (l) => h.logs.push(l), sync: (d) => h.sync(d) } as ActDeps);
    return new SiteAnswers({
      link: { siteTap: async () => { throw new Error("no"); }, siteNote: async () => true, enrollCard: async () => "1", siteTalk: async () => { h.posts++; throw new Error("no post for a tap"); } },
      alarm: (why: string) => { h.alarms.push(why); }, load: () => ({ cards: {}, messages: {} }) as any, store, now: () => h.now, log: (l) => h.logs.push(l), acts: taps ? acts : undefined,
      tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), folder: () => {},
      fetch: (async (url: unknown, init: { body: string }) => {
        const u = new URL(String(url));
        if (h.dead) throw new Error("home has stopped");
        if (u.pathname === "/answers") return Response.json(h.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), { headers: { "x-surface-reads": "3,4,5,6,7" } });
        const through = JSON.parse(init.body).through;
        h.entries = h.entries.filter((e) => e.seq > through);
        return Response.json({ ok: true });
      }) as any,
    });
  };
  // The keeper alone, a second on: with what is in the queue, or (away) before any of it has come.
  const keep = (away = false) => {
    const on = away && existsSync(box);
    if (on) renameSync(box, `${box}-away`);
    keeper(h.now += 1000);
    if (on) { rmSync(box, { recursive: true, force: true }); renameSync(`${box}-away`, box); }
  };
  let site = start();
  keep();                                             // it has run since home started
  store.markLive(h.now); store.markTalkLive(h.now);
  await site.talkRefresh();
  const inbox = store.site().talk!.inbox;
  const pin = async () => {
    const d = await device();
    store.saveDevices([...store.devices(), { id: d.id, label: "Safari on iPhone", device_key: d.b64, passkey: { id: "cred", key: "spki" }, count: 0, added: h.now, last_used: h.now } as any]);
    return d;
  };
  const queued = () => (existsSync(box) ? readdirSync(box).filter((n) => n.endsWith(".json")) : []);
  // The thing as his page has it now.
  const seen = (id: string) => {
    const key = store.key()!, l = listOf(file(), key, momentOf(h.now));
    if (typeof l === "string") throw new Error(l);
    return asSent(l).list.things.find((x) => x.k === keyOf(key, id))!;
  };
  // The same thing by the whole road: sealed at home, opened on his device by the page's own code.
  const opened = async (d: Dev, id: string): Promise<Thing> => {
    const key = store.key()!, l = listOf(file(), key, momentOf(h.now));
    if (typeof l === "string") throw new Error(l);
    const o = await openLife(d.box.privateKey, inbox, d.id, await sealLife((await store.talk.key(false))!.priv, asSent(l).list, { [d.id]: d.boxRaw }, h.now));
    if (typeof o === "string") throw new Error(o);
    return o.things.find((x) => x.k === keyOf(key, id))!;
  };
  const sign = (d: Dev, on: ActOn, id: string, thing = seen(id)) => signAct(d.key, d.id, on, thing, new Date(h.now));
  const send = async (d: Dev, act: SignedAct | string) => {   // a tap, or words he typed
    const n = randomBytes(16).toString("hex");
    const m = await sealMessage(d.box, d.id, inbox, typeof act === "string" ? { about: null, text: act } : { about: null, text: ACT_TEXT, act }, new Date(h.now).toISOString(), n);
    h.entries.push({ seq: ++h.seq, received: new Date().toISOString(), body: { kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) } });
    return n;
  };
  const tick = async () => {
    const n = await site.tick();
    if (!h.site || h.dead) return n;
    h.up = store.site().answers;
    for (const a of store.site().answers) h.heard.set(a.nonce, a.why ?? a.state);
    return n;
  };
  // What home keeps of his taps, by nonce; one alone by its name.
  const kept = (): Record<string, any> => Object.fromEntries((existsSync(join(dir, "acts")) ? readdirSync(join(dir, "acts")) : []).filter((x) => x.endsWith(".json")).map((x) => [x.slice(0, -5), JSON.parse(readFileSync(join(dir, "acts", x), "utf8"))]));
  const own = (nonce: string) => join(dir, "acts", `${nonce}.json`);
  const said = (n: string) => { const a = store.site().answers.find((x) => x.nonce === n); return a ? (a.why ?? a.state) : null; };
  const tap = async (d: Dev, on: ActOn, id: string) => { const act = await sign(d, on, id), n = await send(d, act); await tick(); return { act, n, said: said(n) }; };
  const thing = (id: string) => JSON.parse(file()).things.find((x: { id: string }) => x.id === id);
  // Cain changes the record himself, through the same keeper, with any tap still on its way there.
  const cain = (ops: unknown[]) => {
    writeFileSync(join(r.cfg.queue, "a-cain.json"), JSON.stringify({ id: `c-${randomBytes(4).toString("hex")}`, from: "cain", kind: "change", summary: "a change", ops }));
    keep(true);
  };
  return { r, h, store, dir, box, pin, seen, opened, sign, send, tick, said, tap, thing, cain, queued, keep, kept, own, restart: () => { h.dead = false; site = start(); },
    text: (p: string) => readFileSync(join(r.cfg.dir, p), "utf8") };
}
export type Home = Awaited<ReturnType<typeof home>>;
export const tellsCain = (t: Home) => (existsSync(t.r.cfg.relay) ? readFileSync(t.r.cfg.relay, "utf8") : "");

export const REAL_FS = { ...fs };
// One call of node:fs fails, as a disk that errs does, for the paths named.
export const errs = (call: "lstatSync" | "readFileSync" | "unlinkSync" | "openSync" | "renameSync", on: (p: string) => boolean, code = "EIO") => {
  const real = REAL_FS[call] as (...a: unknown[]) => unknown;
  mock.module("node:fs", () => ({ ...REAL_FS, [call]: (...a: unknown[]) => { if (on(String(a[0]))) throw Object.assign(new Error(`${code}: i/o error`), { code }); return real(...a); } }));
};
export const mended = () => { mock.module("node:fs", () => REAL_FS); };
