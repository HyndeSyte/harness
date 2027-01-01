// His taps on his own list at home (link/act.ts), from the message his device seals to the record: the real link code, the
// real record keeper and a real git remote. Only the clock, the site's queue and Discord are stand-ins. Everything here is
// invented.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SiteActs, ACT_KEEP_MS, ACT_READ_MS, ACT_WAIT_MS } from "../rootfs/opt/cain/link/act";
import { asSent, keyOf, listOf } from "../rootfs/opt/cain/link/life";
import { SiteAnswers, SiteStore, siteWhy, TAP_NOT_SENDER } from "../rootfs/opt/cain/link/site";
import { cycle } from "../rootfs/opt/cain/record/main";
import { stamped } from "../rootfs/opt/cain/record/marks";
import { siteDir, takenName } from "../rootfs/opt/cain/record/site";
import { ACT_SAID, ACT_TEXT, type ActOn, signAct, type SignedAct, UNDO_DAYS } from "../rootfs/opt/cain/surface/shared/act";
import { DEVICE_LAPSE_MS, deviceIdOf, signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { thingHash } from "../rootfs/opt/cain/record/things";
import { momentOf } from "../rootfs/opt/cain/surface/shared/calendar";
import { openLife, sealLife, type Thing } from "../rootfs/opt/cain/surface/shared/life";
import { makeBoxPair, messageBytes, rawOf, sealMessage } from "../rootfs/opt/cain/surface/shared/talk";
import { PENDING, T0, rig } from "./rig";

const P = "state/PENDING.md", L = "state/later.md", F = "state/life.json", MIN = 60_000, DAY = 24 * 60 * MIN;
const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n";
const THINGS = [
  { id: "P11", t: "Fix the gate", a: "home", who: "me", when: "week", proof: "note 12", can: "Ask two makers for a price" },
  { id: "L001", t: "Paint the shed", a: "farm", who: "me", when: "parked" },
  { id: "N7", t: "Pick a shed", a: "farm", who: "me", when: "week", by: "2099-01-01", choice: { q: "Which shed?", opts: [{ t: "The small one" }, { t: "The big one" }] } },
];
const dayOn = (n: number) => new Date(T0.getTime() + n * DAY).toISOString().slice(0, 10);
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface Dev { id: string; key: CryptoKey; b64: string; box: CryptoKeyPair; boxRaw: string }
async function device(): Promise<Dev> {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)), box = await makeBoxPair();
  return { id: await deviceIdOf(raw), key: k.privateKey, b64: toBase64(raw), box, boxRaw: await rawOf(box.publicKey) };
}

async function home(things: { id: string }[] = THINGS) {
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
  };
  const store = new SiteStore(dir), file = () => readFileSync(join(r.cfg.dir, F), "utf8");
  const start = () => {
    const acts = new SiteActs({ dir, queue: box, outcomes: r.cfg.outcomes, read: () => (h.hide ? null : file()), keep: () => store.key(), now: () => h.now,
      sleep: async () => { h.slept++; const p = h.pause; h.pause = () => {}; p(); r.at(new Date(h.now)); if (h.keeper && queued().length) cycle(r.cfg); },
      tell: (l) => { if (h.deaf) throw new Error("home stops here"); h.relays.push(l); }, sent: () => { h.lists++; }, log: (l) => h.logs.push(l) });
    return new SiteAnswers({
      link: { siteTap: async () => { throw new Error("no"); }, siteNote: async () => true, enrollCard: async () => "1", siteTalk: async () => { h.posts++; throw new Error("no post for a tap"); } },
      alarm: (why: string) => { h.alarms.push(why); }, load: () => ({ cards: {}, messages: {} }) as any, store, now: () => h.now, log: (l) => h.logs.push(l), act: (t, f, s, on) => acts.take(t, f, s, on), acts: (say) => acts.round(say),
      tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), folder: () => {},
      fetch: (async (url: unknown, init: { body: string }) => {
        const u = new URL(String(url));
        if (u.pathname === "/answers") return Response.json(h.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), { headers: { "x-surface-reads": "3,4,5,6,7" } });
        const through = JSON.parse(init.body).through;
        h.entries = h.entries.filter((e) => e.seq > through);
        return Response.json({ ok: true });
      }) as any,
    });
  };
  let site = start();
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
  const send = async (d: Dev, act: SignedAct) => {
    const n = randomBytes(16).toString("hex");
    const m = await sealMessage(d.box, d.id, inbox, { about: null, text: ACT_TEXT, act }, new Date(h.now).toISOString(), n);
    h.entries.push({ seq: ++h.seq, received: new Date().toISOString(), body: { kind: "message", message: m, sig: await signWithDevice(d.key, messageBytes(m)) } });
    return n;
  };
  const tick = () => site.tick();
  const said = (n: string) => { const a = store.site().answers.find((x) => x.nonce === n); return a ? (a.why ?? a.state) : null; };
  const tap = async (d: Dev, on: ActOn, id: string) => { const act = await sign(d, on, id), n = await send(d, act); await tick(); return { act, n, said: said(n) }; };
  const thing = (id: string) => JSON.parse(file()).things.find((x: { id: string }) => x.id === id);
  // Cain changes the record himself, through the same keeper, with any tap still on its way there.
  const cain = (ops: unknown[]) => {
    writeFileSync(join(r.cfg.queue, "a-cain.json"), JSON.stringify({ id: `c-${randomBytes(4).toString("hex")}`, from: "cain", kind: "change", summary: "a change", ops }));
    const on = existsSync(box), away = `${box}-away`;
    if (on) renameSync(box, away);
    r.at(new Date(h.now)); cycle(r.cfg);
    if (on) { rmSync(box, { recursive: true }); renameSync(away, box); }
  };
  return { r, h, store, dir, box, pin, seen, opened, sign, send, tick, said, tap, thing, cain, queued, restart: () => { site = start(); },
    text: (p: string) => readFileSync(join(r.cfg.dir, p), "utf8") };
}
type Home = Awaited<ReturnType<typeof home>>;
const tellsCain = (t: Home) => (existsSync(t.r.cfg.relay) ? readFileSync(t.r.cfg.relay, "utf8") : "");

const REAL_FS = { ...fs };
// One call of node:fs fails, as a disk that errs does, for the paths named.
const errs = (call: "lstatSync" | "readFileSync" | "unlinkSync", on: (p: string) => boolean) => {
  const real = REAL_FS[call] as (...a: unknown[]) => unknown;
  mock.module("node:fs", () => ({ ...REAL_FS, [call]: (...a: unknown[]) => { if (on(String(a[0]))) throw Object.assign(new Error("i/o error"), { code: "EIO" }); return real(...a); } }));
};
const mended = () => { mock.module("node:fs", () => REAL_FS); };
afterEach(mended);

describe("a tap, from his device to the record and back", () => {
  test("done: the thing ends, its row closes, the list goes to his site at once, and undo puts both back as they were", async () => {
    const t = await home(), d = await t.pin(), was = t.thing("P11"), pending = t.text(P);
    const a = await t.tap(d, { act: "done" }, "P11");
    expect(a.said).toBe("applied");
    expect(t.thing("P11")).toMatchObject({ end: "done", ended: dayOn(0) });
    expect(t.text(P)).toContain("his tap on his site, ");
    expect([t.h.lists, t.h.posts, t.queued().length]).toEqual([1, 0, 0]);
    const u = await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11");
    expect(u.said).toBe("applied");
    expect(t.thing("P11")).toEqual(was);
    const rows = (s: string) => s.split("\n").filter((l) => l.startsWith("| P11 "));
    expect(rows(t.text(P))).toEqual(rows(pending));
    // Neither one is taken back again.
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe(ACT_SAID.not);
    expect((await t.tap(d, { act: "undo", undoes: u.act.t.nonce }, "P11")).said).toBe(ACT_SAID.not);
  }, 60_000);
  test("let go of one put off: its line leaves later.md, and undo brings it back", async () => {
    const t = await home(), d = await t.pin();
    const a = await t.tap(d, { act: "gone" }, "L001");
    expect([a.said, t.text(L).includes("L001"), t.thing("L001").end]).toEqual(["applied", false, "gone"]);
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "L001")).said).toBe("applied");
    expect([t.text(L).trim(), t.thing("L001")]).toEqual([LATER.trim(), THINGS[1]]);
  }, 60_000);
  test("later, back, take and pick each make their one change", async () => {
    const t = await home(), d = await t.pin();
    expect((await t.tap(d, { act: "later", day: dayOn(9) }, "N7")).said).toBe("applied");
    expect(t.thing("N7")).toMatchObject({ when: "later", back: dayOn(9), by: "2099-01-01" });
    expect((await t.tap(d, { act: "back" }, "N7")).said).toBe("applied");
    expect(t.thing("N7")).toMatchObject({ when: "now" });
    expect(t.thing("N7").back).toBeUndefined();
    const p = await t.tap(d, { act: "pick", pick: "1" }, "N7");
    expect([p.said, t.thing("N7").who, t.thing("N7").next, t.thing("N7").choice]).toEqual(["applied", "cain", "The big one", undefined]);
    expect((await t.tap(d, { act: "undo", undoes: p.act.t.nonce }, "N7")).said).toBe("applied");
    expect([t.thing("N7").who, t.thing("N7").next, t.thing("N7").choice]).toEqual(["me", undefined, THINGS[2].choice]);
    expect((await t.tap(d, { act: "take" }, "P11")).said).toBe("applied");
    expect(t.thing("P11").who).toBe("cain");
    expect(tellsCain(t)).toContain("gave you P11");
  }, 60_000);
  test("a step he did: the thing goes to Cain with what he did, nothing ends, and undo gives it back", async () => {
    const was = { ...THINGS[0], next: "Call the maker", mine: "The call", by: "2099-01-01" }, t = await home([was, ...THINGS.slice(1)]), d = await t.pin(), row = t.text(P);
    const s = await t.tap(d, { act: "step" }, "P11");
    const { moved: _m, ...now } = t.thing("P11");
    expect([s.said, now]).toEqual(["applied", { ...was, who: "cain", next: "Cain works out what comes after: Call the maker", mine: undefined, can: undefined }]);
    expect(t.text(P)).toBe(row);
    expect(t.seen("P11").who).toBe("cain");
    expect(tellsCain(t)).toContain("did the step of P11");
    expect(tellsCain(t)).not.toContain("maker");
    expect(t.h.logs.join("\n")).toContain("a tap on his list (step): done");
    expect((await t.tap(d, { act: "step" }, "P11")).said).toBe(ACT_SAID.not); // Cain has it now
    expect((await t.tap(d, { act: "undo", undoes: s.act.t.nonce }, "P11")).said).toBe("applied");
    const { moved: _, ...back } = t.thing("P11");
    expect([back, t.text(P)]).toEqual([was, row]);
  }, 60_000);
  test("a choice he made clears his part, Cain hears that it was there, and undo gives it back", async () => {
    const was = { ...THINGS[2], mine: "Measure the yard" }, t = await home([...THINGS.slice(0, 2), was]), d = await t.pin();
    const a = await t.tap(d, { act: "pick", pick: "1" }, "N7");
    expect([a.said, t.thing("N7").who, t.thing("N7").next, t.thing("N7").mine]).toEqual(["applied", "cain", "The big one", undefined]);
    expect(tellsCain(t)).toContain("was there too and was cleared");
    expect(tellsCain(t)).not.toContain("yard");
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "N7")).said).toBe("applied");
    const { moved: _, ...back } = t.thing("N7");
    expect(back).toEqual(was);
  }, 60_000);
  test("undo of a choice works after Cain set the mark again, and not after he changed a word", async () => {
    const t = await home([...THINGS.slice(0, 2), stamped({ ...THINGS[2], shows: "all" })]), d = await t.pin(), was = t.thing("N7");
    const pick = () => t.tap(d, { act: "pick", pick: "1" }, "N7"), undo = (a: Awaited<ReturnType<typeof pick>>) => t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "N7");
    const mark = () => { const { id: _, ...over } = t.thing("N7"); t.cain([{ op: "thing", item: "N7", set: { shows: "all" }, over }]); return t.thing("N7").shows; };
    const a = await pick();
    expect([a.said, t.thing("N7").shows, mark()]).toEqual(["applied", undefined, "all"]);
    expect((await undo(a)).said).toBe("applied");
    const { moved: _, ...back } = t.thing("N7");
    expect(back).toEqual(was);
    const b = await pick();
    t.cain([{ op: "thing", item: "N7", set: { next: "The small one" } }]);
    expect([(await undo(b)).said, t.thing("N7").next]).toEqual([ACT_SAID.changed, "The small one"]);
  }, 60_000);
  test("a step too long to keep whole: none of it is, and undo brings it back", async () => {
    const next = "Measure the gate, then ask both of the makers for a price and a day", t = await home([{ ...THINGS[0], next } as { id: string }]), d = await t.pin();
    const s = await t.tap(d, { act: "step" }, "P11");
    expect([s.said, t.thing("P11").next]).toEqual(["applied", "Cain works out what comes next."]);
    expect((await t.tap(d, { act: "undo", undoes: s.act.t.nonce }, "P11")).said).toBe("applied");
    expect([t.thing("P11").who, t.thing("P11").next]).toEqual(["me", next]);
  }, 60_000);
  test("no step of his: a question, a thing with none, and one whose words changed since are left as they are", async () => {
    const t = await home([{ ...THINGS[0], next: "Call the maker" } as { id: string }, THINGS[1], { ...THINGS[2], next: "Choose" } as { id: string }]), d = await t.pin();
    for (const id of ["N7", "L001"]) expect((await t.tap(d, { act: "step" }, id)).said).toBe(ACT_SAID.not);
    const late = await t.sign(d, { act: "step" }, "P11");
    t.cain([{ op: "thing", item: "P11", set: { next: "Call the other maker" } }]);
    const n = await t.send(d, late);
    await t.tick();
    expect([t.said(n), t.thing("P11").who, t.thing("P11").next]).toEqual([ACT_SAID.changed, "me", "Call the other maker"]);
    expect(tellsCain(t)).not.toContain("did the step");
  }, 60_000);
  test("none of the choices: nothing is written, and Cain hears it without a word of the thing", async () => {
    const t = await home(), d = await t.pin(), was = t.thing("N7");
    expect((await t.tap(d, { act: "pick", pick: "none" }, "N7")).said).toBe("applied");
    expect([t.thing("N7"), t.queued()]).toEqual([was, []]);
    expect(tellsCain(t)).toContain("none of the choices for N7");
    expect(tellsCain(t)).not.toContain("shed");
  }, 60_000);
  test("the log names the act and never the thing", async () => {
    const t = await home(), d = await t.pin();
    await t.tap(d, { act: "done" }, "P11");
    const all = t.h.logs.join("\n");
    expect(all).toContain("a tap on his list (done): done");
    for (const w of ["P11", "gate", t.seen("P11").k]) expect(all).not.toContain(w);
  }, 60_000);
});

describe("a tap and the mark of what may be seen while his page is locked", () => {
  const [gate, , shed] = THINGS, all = <T extends object>(t: T, shows = "all") => stamped({ ...t, shows }) as T & { id: string; shows: string; shows_of: string };
  test("a step he did keeps it, all or the name alone, and his page goes on seeing the thing; so does taking it back", async () => {
    const { choice: _, ...open } = shed, t = await home([all({ ...gate, next: "Call the maker", mine: "The call" }), THINGS[1], all({ ...open, next: "Measure it" }, "name")]), d = await t.pin();
    const s = await t.tap(d, { act: "step" }, "P11"), n = await t.tap(d, { act: "step" }, "N7");
    expect([s.said, t.seen("P11").shows, t.seen("P11").next, n.said, t.seen("N7").shows]).toEqual(["applied", "all", "Cain works out what comes after: Call the maker", "applied", "name"]);
    expect(tellsCain(t)).not.toContain("mark (shows)");
    expect((await t.tap(d, { act: "undo", undoes: s.act.t.nonce }, "P11")).said).toBe("applied");
    expect([t.seen("P11").who, t.seen("P11").mine, t.seen("P11").shows]).toEqual(["me", "The call", "all"]);
  }, 60_000);
  test("a tap that changes the words takes the mark off, and taking it back puts back the one it had", async () => {
    const t = await home([all(gate), all(shed, "name"), all({ ...gate, id: "P44", t: "Mend the pump", who: "wait", whom: "The maker" })]), d = await t.pin();
    const p = await t.tap(d, { act: "pick", pick: "1" }, "N7");
    expect([p.said, t.thing("N7").next, t.thing("N7").shows, t.thing("N7").shows_of]).toEqual(["applied", "The big one", undefined, undefined]);
    expect((await t.tap(d, { act: "undo", undoes: p.act.t.nonce }, "N7")).said).toBe("applied");
    const { moved: _, ...back } = t.thing("N7");
    expect(back).toEqual(all(shed, "name"));
    // Handed to Cain, who it waited on goes, and that was a word too.
    expect((await t.tap(d, { act: "take" }, "P44")).said).toBe("applied");
    expect([t.thing("P44").whom, t.thing("P44").shows]).toEqual([undefined, undefined]);
    expect(t.thing("P11")).toEqual(all(gate));
  }, 60_000);
  test("done, later and back change no word: the mark stands, over the words it was set over", async () => {
    const t = await home([all(gate), THINGS[1], all(shed)]), d = await t.pin(), marked = all(shed);
    for (const on of [{ act: "later", day: dayOn(9) }, { act: "back" }, { act: "done" }, { act: "back" }] as ActOn[]) {
      expect((await t.tap(d, on, "N7")).said).toBe("applied");
      expect(t.thing("N7")).toMatchObject({ t: marked.t, choice: shed.choice, shows: "all", shows_of: marked.shows_of });
      expect(t.seen("N7").shows).toBe("all");
    }
    const a = await t.tap(d, { act: "done" }, "P11");
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
    const { moved: _, ...back } = t.thing("P11");
    expect(back).toEqual(all(gate));
  }, 60_000);
  test("a thing whose mark is off already is his to tap, as his page had it: with none", async () => {
    const t = await home([{ ...all(gate), about: "Other words" }, THINGS[1], { ...shed, shows: "name" } as typeof shed]), d = await t.pin();
    expect([(await t.opened(d, "P11")).shows, (await t.opened(d, "N7")).shows]).toEqual([undefined, undefined]);
    const a = await t.tap(d, { act: "done" }, "P11"), p = await t.tap(d, { act: "pick", pick: "0" }, "N7");
    expect([a.said, p.said, t.thing("P11").shows, t.thing("N7").shows]).toEqual(["applied", "applied", undefined, undefined]);
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
  }, 60_000);
  test("a mark Cain sets or takes off after he looked is a change: the tap waits for a new look", async () => {
    const t = await home(), d = await t.pin(), plain = await t.sign(d, { act: "done" }, "P11"), { proof: _, id: __, ...words } = gate;
    t.cain([{ op: "thing", item: "P11", set: { shows: "all" }, over: words }]);
    expect(t.thing("P11").shows).toBe("all");
    const n = await t.send(d, plain), late = await t.sign(d, { act: "done" }, "P11");
    await t.tick();
    expect(t.said(n)).toBe(ACT_SAID.changed);
    t.cain([{ op: "thing", item: "P11", set: { shows: null } }]);
    const m = await t.send(d, late);
    await t.tick();
    expect([t.said(m), t.thing("P11").end]).toEqual([ACT_SAID.changed, undefined]);
  }, 60_000);
  test("his page holds the whole thing while it is locked: what it opened is what home compares, and a cut one is not", async () => {
    const t = await home([gate, THINGS[1], all(shed, "name")]), d = await t.pin();
    for (const [id, on] of [["P11", { act: "done" }], ["N7", { act: "pick", pick: "0" }]] as [string, ActOn][]) {
      const whole = await t.opened(d, id);
      const { can: _, choice: __, ...cut } = whole;
      const n = await t.send(d, await t.sign(d, on, id, cut));
      await t.tick();
      expect(t.said(n)).toBe(ACT_SAID.changed);
      const m = await t.send(d, await t.sign(d, on, id, whole));
      await t.tick();
      expect(t.said(m)).toBe("applied");
    }
  }, 60_000);
});

describe("one tap acts once", () => {
  test("the same tap in the same message, or in a new one: the first end, one change", async () => {
    const t = await home(), d = await t.pin(), act = await t.sign(d, { act: "done" }, "P11");
    const n1 = await t.send(d, act);
    t.h.entries.push({ ...t.h.entries[0], seq: ++t.h.seq });
    const n2 = await t.send(d, act);
    await t.tick();
    expect([t.said(n1), t.said(n2), t.h.lists]).toEqual(["applied", "applied", 1]);
    expect(t.text(P).split("his tap on his site").length).toBe(2);
  }, 60_000);
  test("another tap under a used nonce is no repeat of it", async () => {
    const t = await home(), d = await t.pin(), a = await t.tap(d, { act: "done" }, "P11");
    const { sealAct } = await forged(d, { ...a.act.t, act: "gone" });
    const n = await t.send(d, sealAct);
    await t.tick();
    expect([t.said(n), t.thing("P11").end]).toEqual([ACT_SAID.not, "done"]);
  }, 60_000);
  test("two devices at once: the first counts, the second is told it changed", async () => {
    const t = await home(), a = await t.pin(), b = await t.pin();
    const first = await t.sign(a, { act: "done" }, "P11"), second = await t.sign(b, { act: "gone" }, "P11");
    const n1 = await t.send(a, first), n2 = await t.send(b, second);
    await t.tick();
    expect([t.said(n1), t.said(n2), t.thing("P11").end]).toEqual(["applied", ACT_SAID.changed, "done"]);
    // The refused one stays refused when it comes again, though the thing is once more as that device saw it.
    await t.tap(a, { act: "undo", undoes: first.t.nonce }, "P11");
    const n3 = await t.send(b, second);
    await t.tick();
    expect([t.said(n3), t.thing("P11").end]).toEqual([ACT_SAID.changed, undefined]);
  }, 60_000);
  test("the keeper is slow: he is told nothing until its word, past the last try of a message, and it still lands once", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, t.queued().length]).toEqual([null, 1]);
    for (let i = 0; i < 12; i++) { t.h.now += 6 * MIN; await t.tick(); }
    expect([t.said(a.n), t.queued().length]).toEqual([null, 1]);
    t.h.keeper = true;
    t.h.now += 6 * MIN;
    await t.tick();
    expect([t.said(a.n), t.thing("P11").end]).toEqual(["applied", "done"]);
  }, 60_000);
  for (const [name, lose] of Object.entries({ "with its outcome there": false, "and its outcome lost with the crash": true })) {
    test(`a restart between the change and its result, ${name}: one change, and undo still works`, async () => {
      const t = await home(), d = await t.pin(), was = t.thing("P11");
      t.h.keeper = false;
      const a = await t.tap(d, { act: "done" }, "P11"), id = t.queued()[0];
      cycle(t.r.cfg);                                                   // it lands while the link is down
      if (lose) rmSync(join(t.r.cfg.outcomes, id));
      expect(t.thing("P11").end).toBe("done");
      t.restart();
      t.h.keeper = true;
      t.h.now += 20 * MIN;                                              // and longer than a message's clock allows
      await t.tick();
      expect(t.said(a.n)).toBe("applied");
      expect(t.text(P).split("his tap on his site").length).toBe(2);
      expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
      expect(t.thing("P11")).toEqual(was);
    }, 60_000);
  }
  test("a keeper that takes nothing for a day: the tap is taken back unread, and he is told it isn't saved", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11");
    t.h.now += ACT_KEEP_MS;
    await t.tick();
    expect([t.said(a.n), t.queued(), t.thing("P11").end]).toEqual([ACT_SAID.home, [], undefined]);
  }, 60_000);
});

// A tap already filed when he removes the device it came from, or when that device lapses: taken back while the keeper
// hasn't claimed it, and never said as refused once it has.
describe("its device goes while the tap is with the keeper", () => {
  const remove = (t: Home, d: Dev) => t.store.saveDevices(t.store.devices().filter((x) => x.id !== d.id));
  const lapse = (t: Home, d: Dev) => t.store.saveDevices(t.store.devices().map((x) => (x.id === d.id ? { ...x, last_used: t.h.now - DEVICE_LAPSE_MS - 1 } : x)));
  // The keeper's claim alone, as record/main.ts makes it: it has read nothing yet.
  const claim = (t: Home) => { const f = join(t.box, t.queued()[0]); renameSync(f, takenName(f)); };
  const again = async (t: Home) => { t.h.now += 6 * MIN; await t.tick(); };
  for (const [name, off, word] of [["removed", remove, "Not applied"], ["lapsed", lapse, "Too late"]] as const) {
    test(`${name}, not claimed: it is taken back and said, and the keeper finds nothing`, async () => {
      const t = await home(), d = await t.pin(), was = t.text(F);
      t.h.keeper = false;
      const a = await t.tap(d, { act: "done" }, "P11");
      expect([a.said, t.queued().length]).toEqual([null, 1]);
      off(t, d);
      await again(t);
      expect([t.said(a.n), t.queued()]).toEqual([word, []]);
      t.h.keeper = true;
      cycle(t.r.cfg);
      await again(t);
      expect([t.text(F), t.said(a.n), t.h.relays, t.store.devices()]).toEqual([was, word, [], []]);
    }, 60_000);
    test(`${name}, claimed: nothing is said until the keeper's word, then that it went in, and it can be taken back`, async () => {
      const t = await home(), d = await t.pin(), other = await t.pin(), was = t.thing("P11");
      t.h.keeper = false;
      t.h.pause = () => claim(t);
      const a = await t.tap(d, { act: "done" }, "P11"), taken = t.queued();
      expect(taken[0]).toEndWith(".taken.json");
      off(t, d);
      const last = t.store.devices().find((x) => x.id === d.id)?.last_used;
      await again(t);
      // Nor on a word that isn't the last or is only half written.
      const out = join(t.r.cfg.outcomes, taken[0].replace(".taken", ""));
      for (const half of [null, JSON.stringify({ id: `site-${a.act.t.nonce}-1`, state: "waiting" }), '{"id":"site-']) {
        if (half) writeFileSync(out, half);
        await again(t);
        expect([t.said(a.n), t.queued(), t.h.relays]).toEqual([null, taken, []]);
      }
      t.restart();
      t.h.keeper = true;
      await again(t);
      expect([t.said(a.n), t.thing("P11").end, t.queued(), t.h.relays.length]).toEqual(["applied", "done", [], 1]);
      expect(t.h.relays[0]).toContain("P11");
      expect(t.h.relays[0]).not.toContain("gate");
      expect(t.store.devices().find((x) => x.id === d.id)?.last_used).toBe(last!);
      expect((await t.tap(other, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
      expect(t.thing("P11")).toEqual(was);
    }, 60_000);
  }
  test("the keeper takes it whole in the same moment: its word stands", async () => {
    const t = await home(), d = await t.pin();
    t.h.pause = () => { remove(t, d); };                              // and the keeper runs before the link looks again
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, t.thing("P11").end, t.h.relays.length]).toEqual(["applied", "done", 1]);
  }, 60_000);
  test("claimed, and it can't be done: that is said, and nothing is filed again for a device that is gone", async () => {
    const t = await home(), d = await t.pin();
    const a0 = t.thing("P11");
    t.h.keeper = false;
    const act = await t.sign(d, { act: "done" }, "P11"), n = await t.send(d, act);
    t.h.pause = () => { claim(t); remove(t, d); };
    await t.tick();
    const id = `site-${act.t.nonce}-1`, f = t.queued()[0];
    rmSync(join(t.box, f));
    // Out of the queue, with a word that can't be read whole: not said as refused, and not filed again.
    writeFileSync(join(t.r.cfg.outcomes, `${id}.json`), '{"id":"site-');
    await again(t);
    expect([t.said(n), t.queued()]).toEqual([null, []]);
    writeFileSync(join(t.r.cfg.outcomes, `${id}.json`), JSON.stringify({ id, state: "conflict", why: "moved" }));
    await again(t);
    expect([t.said(n), t.queued(), t.thing("P11"), t.h.relays]).toEqual(["Not applied", [], a0, []]);
  }, 60_000);
  test("none of the choices, and the device goes while it is checked: Cain hears nothing", async () => {
    const t = await home(), d = await t.pin(), lines: string[] = [], text = t.text(F);
    let his = true;
    const acts = new SiteActs({ dir: t.dir, queue: t.box, outcomes: t.r.cfg.outcomes, read: () => { his = false; return text; }, keep: () => t.store.key(),
      now: () => t.h.now, sleep: async () => {}, tell: (l) => lines.push(l), sent: () => {}, log: () => {} });
    expect(await acts.take((await t.sign(d, { act: "pick", pick: "none" }, "N7")).t, t.h.now, () => his, {} as any)).toEqual({ gone: true });
    expect([lines, t.queued()]).toEqual([[], []]);
  }, 60_000);
});

// What goes wrong between the change and his being told of it.
describe("no word is lost, and none is said that isn't so", () => {
  const again = async (t: Home) => { t.h.now += 6 * MIN; await t.tick(); };
  const claim = (t: Home) => { const f = join(t.box, t.queued()[0]); renameSync(f, takenName(f)); };
  test("the keeper's word is damaged: it is asked for again, nothing is done twice, and undo works", async () => {
    const t = await home(), d = await t.pin(), was = t.thing("P11");
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11"), id = t.queued()[0];
    cycle(t.r.cfg);
    writeFileSync(join(t.r.cfg.outcomes, id), '{"id":"site-');
    await again(t);
    expect([t.said(a.n), t.queued()]).toEqual([null, [id]]);
    t.h.keeper = true;
    await again(t);
    expect([t.said(a.n), t.queued(), t.text(P).split("his tap on his site").length]).toEqual(["applied", [], 2]);
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
    expect(t.thing("P11")).toEqual(was);
  }, 60_000);
  for (const [name, half] of [["damaged", () => '{"id":"site-'], ["gone", null], ["one this App doesn't know", (id: string) => JSON.stringify({ id, state: "held" })]] as const)
    test(`its word is ${name} and stays so for a day: he is told home can't tell, and Cain to look, once`, async () => {
      const t = await home(), d = await t.pin();
      t.h.keeper = false;
      const a = await t.tap(d, { act: "done" }, "P11"), id = t.queued()[0];
      claim(t);
      if (half) writeFileSync(join(t.r.cfg.outcomes, id), half(id.slice(0, -5)));
      await again(t);
      expect([t.said(a.n), t.h.relays]).toEqual([null, []]);
      t.h.now += ACT_KEEP_MS;
      t.restart();
      await t.tick();
      expect(t.said(a.n)).toBe(null);                                  // home has only just started: its keeper may have too
      await again(t); await again(t); await again(t);
      expect([t.said(a.n), t.h.relays.length]).toEqual([ACT_SAID.lost, 1]);
      expect(t.h.relays[0]).toContain("P11");
      expect(t.h.relays[0]).not.toContain("gate");
    }, 60_000);
  // Home stops with a tap's end written down and Cain not told of it: the next start tells him, and then lets the line go.
  const heard = async (t: Home, word: string) => {
    expect(t.h.relays).toEqual([]);
    t.h.deaf = false;
    t.restart();
    await again(t); await again(t);
    expect(t.h.relays.length).toBe(1);
    expect(t.h.relays[0]).toContain(word);
    expect(readFileSync(join(t.dir, "acts.json"), "utf8")).not.toContain("tell");
  };
  test("home stops before Cain hears of a tap that went in for a removed device: he hears it at the next start", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    t.h.pause = () => claim(t);
    await t.tap(d, { act: "done" }, "P11");
    t.store.saveDevices([]);
    t.h.deaf = t.h.keeper = true;
    await again(t);
    expect(t.thing("P11").end).toBe("done");
    await heard(t, "its device was removed");
  }, 60_000);
  // A tap nobody can speak for: claimed, and a day on still without the keeper's word.
  const lost = async (t: Home, d: Dev, on: ActOn, id: string) => {
    t.h.keeper = false;
    const a = await t.tap(d, on, id);
    claim(t);
    t.h.now += ACT_KEEP_MS;
    await again(t); await again(t); await again(t);
    return { ...a, back: () => { t.h.keeper = true; t.r.at(new Date(t.h.now)); cycle(t.r.cfg); } };
  };
  test("home stops before Cain hears of a lost tap: he hears it at the next start", async () => {
    const t = await home(), d = await t.pin();
    t.h.deaf = true;
    const a = await lost(t, d, { act: "done" }, "P11");
    await heard(t, "Nobody can say");
    expect(t.said(a.n)).toBe(ACT_SAID.lost);
  }, 60_000);
  test("lost, then the keeper takes it after all: his site says it went in, Cain hears it once, and undo works", async () => {
    const t = await home(), d = await t.pin(), was = t.thing("P11");
    const a = await lost(t, d, { act: "done" }, "P11");
    expect([t.said(a.n), t.h.relays.length, t.thing("P11").end]).toEqual([ACT_SAID.lost, 1, undefined]);
    a.back();
    t.restart();
    const lists = t.h.lists;
    await again(t); await again(t);
    expect([t.said(a.n), t.thing("P11").end, t.h.relays.length, t.h.lists]).toEqual(["applied", "done", 2, lists + 1]);
    expect(t.h.relays[1]).toContain("it went in");
    expect(t.h.relays[1]).not.toContain("gate");
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
    expect(t.thing("P11")).toEqual(was);
  }, 60_000);
  test("lost, then the keeper says the thing had changed: his site says that, and there is nothing to undo", async () => {
    const t = await home(), d = await t.pin();
    const a = await lost(t, d, { act: "done" }, "P11");
    t.cain([{ op: "thing", item: "P11", set: { t: "Mend the fence" } }]);
    a.back();
    await again(t);
    expect([t.said(a.n), t.thing("P11").end, t.h.relays.length]).toEqual([ACT_SAID.changed, undefined, 2]);
    expect(t.h.relays[1]).toContain("it did not go in");
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).not.toBe("applied");
  }, 60_000);
  test("an undo that was lost and went in after all: what it took back can't be taken back again", async () => {
    const t = await home(), d = await t.pin(), was = t.thing("P11");
    const first = await t.tap(d, { act: "done" }, "P11");
    const a = await lost(t, d, { act: "undo", undoes: first.act.t.nonce }, "P11");
    a.back();
    await again(t);
    expect([t.said(a.n), t.thing("P11")]).toEqual(["applied", was]);
    expect(JSON.parse(readFileSync(join(t.dir, "acts.json"), "utf8")).acts[first.act.t.nonce].did).toBe(undefined);
  }, 60_000);
  test("filed, and found nowhere a day on: not said as unsaved", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11");
    rmSync(join(t.box, t.queued()[0]));
    t.h.now += ACT_KEEP_MS;
    await t.tick();
    expect([t.said(a.n), t.h.relays.length]).toEqual([ACT_SAID.lost, 1]);
  }, 60_000);
  for (const [name, call, on] of [
    ["the claimed file", "lstatSync", (p: string) => p.endsWith(".taken.json")],
    ["the keeper's word", "readFileSync", (p: string) => p.includes("site-") && p.endsWith("-1.json")],
    ["the queue", "unlinkSync", (p: string) => p.includes("site-") && p.endsWith("-1.json")],
  ] as const)
    test(`an error on ${name} is not "not there": looked at again, and it went in`, async () => {
      const t = await home(), d = await t.pin();
      t.h.keeper = false;
      const a = await t.tap(d, { act: "done" }, "P11");
      if (call !== "unlinkSync") claim(t);
      if (call === "readFileSync") cycle(t.r.cfg);
      t.store.saveDevices([]);                                          // and nothing is waited for on its device's account
      errs(call, on);
      await again(t);
      expect([t.said(a.n), t.h.relays]).toEqual([null, []]);
      mended();
      if (call === "unlinkSync") claim(t);
      cycle(t.r.cfg);
      await again(t);
      expect([t.said(a.n), t.thing("P11").end, t.h.relays.length]).toEqual(["applied", "done", 1]);
    }, 60_000);
  for (const [name, call] of [["what became of it can't be written to his site", "saveSite"], ["home stops before its nonce is spent", "saveState"]] as const)
    test(`${name}: the next try says the same, and it went in once`, async () => {
      const t = await home(), d = await t.pin(), store = t.store as unknown as Record<string, (x: unknown) => void>, real = store[call];
      const act = await t.sign(d, { act: "done" }, "P11"), n = await t.send(d, act);
      store[call] = function (this: unknown, x: unknown) {
        if (t.thing("P11").end) throw new Error("no space left");
        real.call(this, x);
      };
      await t.tick().catch(() => {});                                  // as the link's own loop takes it
      expect(t.thing("P11").end).toBe("done");
      store[call] = real;
      t.restart();
      await again(t); await again(t);
      expect([t.said(n), t.text(P).split("his tap on his site").length]).toEqual(["applied", 2]);
      expect((await t.tap(d, { act: "undo", undoes: act.t.nonce }, "P11")).said).toBe("applied");
    }, 60_000);
  // A full disk: what it is asked to write throws with a code, as node's own do, until there is room again.
  const full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  for (const [name, acts] of [["that it is on its way", false], ["what it changes", true]] as const)
    test(`a full disk, ${name} can't be written: the tap stays in the queue, the alarm follows, and with room again it goes in once`, async () => {
      const t = await home(), d = await t.pin(), real = t.store.saveState, n = await t.send(d, await t.sign(d, { act: "done" }, "P11"));
      let began = false;
      t.store.saveState = function (this: unknown, x: Parameters<typeof real>[0]) {
        if (began || !acts) throw full();
        began = !!x.posting;                                            // the first mark fits, nothing after it does
        real.call(this as typeof t.store, x);
      };
      if (acts) mock.module("node:fs", () => ({ ...REAL_FS, openSync: (...a: unknown[]) => { if (String(a[0]).includes("acts.json")) throw full(); return (REAL_FS.openSync as (...a: unknown[]) => number)(...a); } }));
      await t.tick();
      t.h.now += 5 * MIN; await t.tick();
      expect([t.h.entries.length, t.said(n), t.queued().length, t.h.alarms.length, began]).toEqual([1, null, 0, 0, acts]);
      t.h.now += 5 * MIN; await t.tick();
      expect([t.h.entries.length, t.h.alarms.length]).toEqual([1, 1]);
      mended(); t.store.saveState = real;
      await t.tick();
      expect([t.h.entries.length, t.said(n), t.text(P).split("his tap on his site").length]).toEqual([0, "applied", 2]);
    }, 60_000);
  test("what became of a late tap can't be written to his site: it waits apart until that is said", async () => {
    const t = await home(), d = await t.pin(), n = await t.send(d, await t.sign(d, { act: "done" }, "P11")), real = t.store.saveSite;
    t.h.now += 11 * MIN;
    t.store.saveSite = () => { throw full(); };
    await t.tick();
    expect([t.h.entries.length, t.said(n)]).toEqual([0, null]);
    t.store.saveSite = real;
    await again(t);
    expect([t.said(n), Object.keys(t.store.state().stuck ?? {}).length]).toEqual(["Too late", 0]);
  }, 60_000);
  test("its end can't be saved: Cain is told only once it is", async () => {
    const t = await home(), d = await t.pin(), act = await t.sign(d, { act: "done" }, "P11"), n = await t.send(d, act);
    t.h.keeper = false;
    t.h.pause = () => claim(t);
    await t.tick();
    t.store.saveDevices([]);
    t.h.keeper = true;
    fs.mkdirSync(join(t.dir, "acts.json.tmp"));                         // so no file of that name can be opened
    await again(t);
    expect([t.said(n), t.thing("P11").end, t.h.relays]).toEqual([null, "done", []]);
    rmSync(join(t.dir, "acts.json.tmp"), { recursive: true });
    await again(t); await again(t);
    expect([t.said(n), t.h.relays.length]).toEqual(["applied", 1]);
  }, 60_000);
  test("several taps and no keeper: one wait for all of them, and one alarm that says a tap", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    for (const id of ["P11", "L001", "N7"]) await t.send(d, await t.sign(d, { act: "gone" }, id));
    await t.tick();
    expect([t.queued().length, t.h.slept]).toEqual([3, ACT_WAIT_MS / 250]);
    await again(t); await again(t);
    expect(t.h.alarms).toEqual(["a tap on your site isn't confirmed yet; it is looked at again"]);
    t.h.keeper = true;
    await again(t); await again(t);
    expect(["P11", "L001", "N7"].map((id) => t.thing(id).end)).toEqual(["gone", "gone", "gone"]);
  }, 60_000);
  test("what a stop left half filed is cleared at the start, and nothing else is", async () => {
    const t = await home(), q = t.box, mine = `.site-${"0a".repeat(8)}`;
    fs.mkdirSync(q, { recursive: true });
    for (const n of [mine, ".site-note", "other.txt"]) writeFileSync(join(q, n), "{");
    t.restart();
    expect([mine, ".site-note", "other.txt"].map((n) => existsSync(join(q, n)))).toEqual([false, true, true]);
  }, 60_000);
});

// An act as someone else would write it: signed by d, whatever it says.
async function forged(d: Dev, act: SignedAct["t"]) {
  const { canonical } = await import("../rootfs/opt/cain/surface/shared/canonical");
  return { sealAct: { t: act, sig: await signWithDevice(d.key, new TextEncoder().encode(canonical(act))) } };
}

describe("a damaged file is not an empty one: what it held is looked for in what is left", () => {
  const again = async (t: Home) => { t.h.now += 6 * MIN; await t.tick(); };
  const spoil = (t: Home, name: string) => writeFileSync(join(t.dir, name), "{ half");
  test("the list of his devices: his tap stays in the queue and goes in with the list back; past ten minutes there is an alarm, and he is told it was late", async () => {
    const t = await home(), d = await t.pin(), was = readFileSync(join(t.dir, "devices.json")), back = () => writeFileSync(join(t.dir, "devices.json"), was);
    spoil(t, "devices.json");
    const a = await t.tap(d, { act: "gone" }, "L001");
    await again(t);
    expect([a.said, t.h.entries.length]).toEqual([null, 1]);
    back();
    await t.tick();
    expect([t.said(a.n), t.thing("L001").end, t.h.entries.length]).toEqual(["applied", "gone", 0]);
    spoil(t, "devices.json");
    const b = await t.tap(d, { act: "done" }, "P11");
    await again(t); await again(t);
    expect([b.said, t.h.entries.length, t.h.alarms]).toEqual([null, 1, ["for 10 minutes now"]]);
    back();
    await t.tick();
    expect([t.said(b.n), t.h.entries.length]).toEqual(["Too late", 0]);
  }, 60_000);
  test("the list of his devices, with a tap already filed: not taken back as a removed device's", async () => {
    const t = await home(), d = await t.pin(), was = readFileSync(join(t.dir, "devices.json"));
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11");
    spoil(t, "devices.json");
    await again(t); await again(t);
    expect([t.said(a.n), t.queued().length]).toEqual([null, 1]);
    writeFileSync(join(t.dir, "devices.json"), was);
    t.h.keeper = true;
    await again(t);
    expect([t.said(a.n), t.thing("P11").end]).toEqual(["applied", "done"]);
  }, 60_000);
  for (const filed of [true, false]) test(`what the queue is at, with a tap parked ${filed ? "after" : "before"} it was filed: it ends, his site says so, and undo works`, async () => {
    const t = await home(), d = await t.pin(), was = t.thing("P11");
    if (filed) t.h.keeper = false; else t.h.hide = true;
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, t.queued().length, t.h.entries.length]).toEqual([null, filed ? 1 : 0, 0]);
    spoil(t, "site-state.json");
    t.restart();
    t.h.keeper = true; t.h.hide = false;
    await t.tick(); await again(t);
    expect([t.said(a.n), t.thing("P11").end]).toEqual(["applied", "done"]);
    expect(Object.keys(t.store.state().stuck ?? {}).length).toBe(0);
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
    expect(t.thing("P11")).toEqual(was);
  }, 60_000);
  test("a stop with half of that noted, the queue past it: it is found again and ends", async () => {
    const t = await home(), d = await t.pin();
    t.h.hide = true;
    const a = await t.tap(d, { act: "done" }, "P11"), s = t.store.state();
    expect([t.h.entries.length, Object.keys(s.posting!).length, Object.keys(s.stuck!).length]).toEqual([0, 1, 1]);
    t.store.saveState({ ...s, stuck: {} });
    t.restart();
    t.h.hide = false;
    await t.tick(); await again(t);
    expect([t.said(a.n), t.thing("P11").end]).toEqual(["applied", "done"]);
    expect([t.store.state().posting, t.store.state().stuck]).toEqual([{}, {}]);
  }, 60_000);
  for (const [where, on] of [["the queue", "-3.json"], ["the claimed ones", "-2.taken.json"], ["the answers", "-1.json"]])
    test(`a new tap, and ${where} can't be looked at for a moment: nothing is made up of it, and it goes in once`, async () => {
      const t = await home(), d = await t.pin();
      errs("lstatSync", (p) => p.endsWith(on) && (where !== "the answers" || p.startsWith(t.r.cfg.outcomes)));
      const a = await t.tap(d, { act: "done" }, "P11");
      expect([a.said, existsSync(join(t.dir, "acts.json"))]).toEqual([null, false]);
      mended();
      await again(t);
      expect([t.said(a.n), t.thing("P11").end, t.text(P).split("his tap on his site").length]).toEqual(["applied", "done", 2]);
    }, 60_000);
  for (const where of ["queued", "claimed", "answered"]) test(`what his taps changed, with one ${where}: its end is the keeper's word`, async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11"), f = join(t.box, t.queued()[0]);
    if (where === "claimed") renameSync(f, takenName(f));
    if (where === "answered") cycle(t.r.cfg);
    spoil(t, "acts.json");
    await again(t);
    t.h.keeper = true;
    await again(t); await again(t);
    expect([t.said(a.n), t.thing("P11").end]).toEqual(["applied", "done"]);
    // What it was is the keeper's to know, so it can still be taken back.
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe("applied");
    expect(t.thing("P11").end).toBeUndefined();
  }, 60_000);
  test("filed twice and answered, its device then removed: the second is taken back, and the answer stands", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    const a = await t.tap(d, { act: "done" }, "P11"), f = join(t.box, t.queued()[0]), body = readFileSync(f);
    cycle(t.r.cfg);
    writeFileSync(f, body);
    t.store.saveDevices([]);
    await again(t);
    expect([t.said(a.n), t.queued(), t.h.relays.length]).toEqual(["applied", [], 1]);
    expect(t.h.relays[0]).toContain("went in, though its device was removed");
  }, 60_000);
  test("a line Cain has isn't told again while its going can't be saved", async () => {
    const t = await home(), d = await t.pin();
    t.h.keeper = false;
    t.h.pause = () => { const f = join(t.box, t.queued()[0]); renameSync(f, takenName(f)); };
    await t.tap(d, { act: "done" }, "P11");
    t.store.saveDevices([]);
    t.h.deaf = t.h.keeper = true;
    await again(t);
    expect([t.thing("P11").end, t.h.relays]).toEqual(["done", []]);
    t.h.deaf = false;
    let tmp = 0;
    const real = REAL_FS.renameSync;
    mock.module("node:fs", () => ({ ...REAL_FS, renameSync: (a: string, b: string) => { if (String(b).endsWith("acts.json")) { tmp++; throw Object.assign(new Error("i/o error"), { code: "EIO" }); } return real(a, b); } }));
    await again(t); await again(t);
    mended();
    await again(t);
    expect([tmp > 1, t.h.relays.length]).toEqual([true, 1]);
  }, 60_000);
});

describe("the thing as he saw it, or not at all", () => {
  test("it changed before the tap came: left as it is", async () => {
    const t = await home(), d = await t.pin(), act = await t.sign(d, { act: "done" }, "P11");
    t.cain([{ op: "thing", item: "P11", set: { next: "Call the maker" } }]);
    const n = await t.send(d, act);
    await t.tick();
    expect([t.said(n), t.thing("P11").end, t.thing("P11").next]).toEqual([ACT_SAID.changed, undefined, "Call the maker"]);
  }, 60_000);
  test("it changes between the read and the write: the newer change stays, and he is told", async () => {
    const t = await home(), d = await t.pin();
    t.h.pause = () => t.cain([{ op: "thing", item: "P11", set: { next: "Call the maker" } }]);   // a-cain.json goes first
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, t.thing("P11").end, t.thing("P11").next]).toEqual([ACT_SAID.changed, undefined, "Call the maker"]);
    expect(t.text(P)).not.toContain("his tap on his site");
  }, 60_000);
  test("another thing changes between the read and the write: the tap lands", async () => {
    const t = await home(), d = await t.pin();
    t.h.pause = () => t.cain([{ op: "thing", item: "N7", set: { next: "Measure the yard" } }]);
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, t.thing("P11").end, t.thing("N7").next]).toEqual(["applied", "done", "Measure the yard"]);
  }, 60_000);
  test("it moved under the tap and is again as he saw it: tried again, and it lands", async () => {
    const t = await home(), d = await t.pin();
    // The proof isn't shown to him, so the thing on his page is the same while the keeper's base is not.
    t.h.pause = () => t.cain([{ op: "thing", item: "P11", set: { proof: "note 13" } }]);
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, t.thing("P11").end, t.thing("P11").proof]).toEqual(["applied", "done", "note 13"]);
  }, 60_000);
  test("it moves under every try: given up after three, with nothing left waiting", async () => {
    const t = await home(), d = await t.pin();
    let n = 0;
    const move = () => { t.cain([{ op: "thing", item: "P11", set: { proof: `note ${++n}` } }]); t.h.pause = move; };
    t.h.pause = move;
    const a = await t.tap(d, { act: "done" }, "P11");
    expect([a.said, n, t.thing("P11").end, t.queued()]).toEqual([ACT_SAID.changed, 3, undefined, []]);
  }, 60_000);
  test("what goes to the keeper is the tap and nothing of the thing, and none of it is kept here", async () => {
    const t = await home(), d = await t.pin(), day = dayOn(3), first = await t.tap(d, { act: "later", day }, "P11"), base = thingHash(t.thing("P11"));
    t.h.keeper = false;
    const u = await t.sign(d, { act: "undo", undoes: first.act.t.nonce }, "P11");
    await t.send(d, u); await t.tick();
    const [name] = t.queued(), sent = JSON.parse(readFileSync(join(t.box, name), "utf8"));
    expect(sent.ops).toEqual([{ op: "thing", item: "P11", base, act: "undo", at: u.t.at, undoes: `site-${first.act.t.nonce}-1` }]);
    expect(readFileSync(join(t.dir, "acts.json"), "utf8")).not.toMatch(/gate|note 12|two makers/);
  }, 60_000);
  test("undo after a later change overwrites nothing", async () => {
    const t = await home(), d = await t.pin(), a = await t.tap(d, { act: "later", day: dayOn(3) }, "P11");
    t.cain([{ op: "thing", item: "P11", set: { next: "Call the maker" } }]);
    const u = await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11");
    expect([u.said, t.thing("P11").when, t.thing("P11").next]).toEqual([ACT_SAID.changed, "later", "Call the maker"]);
    expect(readdirSync(t.r.cfg.outcomes).filter((f) => f.startsWith(`site-${u.act.t.nonce}-`)).length).toBe(1);   // asked once: he hears it at once
  }, 60_000);
  test("undo of a tap nobody knows, of another thing's, and one a month old: refused", async () => {
    const t = await home(), d = await t.pin(), a = await t.tap(d, { act: "take" }, "P11");
    expect((await t.tap(d, { act: "undo", undoes: "0".repeat(32) }, "P11")).said).toBe(ACT_SAID.not);
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "N7")).said).toBe(ACT_SAID.not);
    t.h.now += UNDO_DAYS * DAY + MIN;
    expect((await t.tap(d, { act: "undo", undoes: a.act.t.nonce }, "P11")).said).toBe(ACT_SAID.not);
    expect(t.thing("P11").who).toBe("cain");
  }, 60_000);
});

describe("refused, and nothing changes", () => {
  test("a day gone by, one too far, no such choice, nothing Cain can do, an ended thing, a thing not there", async () => {
    const t = await home(), d = await t.pin(), was = t.text(F);
    const no = async (on: ActOn, id: string) => (await t.tap(d, on, id)).said;
    expect(await no({ act: "later", day: dayOn(-2) }, "P11")).toBe(ACT_SAID.not);
    expect(await no({ act: "later", day: dayOn(800) }, "P11")).toBe(ACT_SAID.not);
    expect(await no({ act: "pick", pick: "3" }, "N7")).toBe(ACT_SAID.not);
    expect(await no({ act: "take" }, "N7")).toBe(ACT_SAID.not);
    const n = await t.send(d, await t.sign(d, { act: "done" }, "P99", { ...t.seen("P11"), k: keyOf(t.store.key()!, "P99") }));
    await t.tick();
    expect(t.said(n)).toBe(ACT_SAID.gone);
    expect([t.text(F), t.queued()]).toEqual([was, []]);
    await t.tap(d, { act: "gone" }, "L001");
    expect(await no({ act: "later", day: dayOn(3) }, "L001")).toBe(ACT_SAID.not);
    expect(t.thing("L001").end).toBe("gone");
  }, 60_000);
  test("a device not his, removed or lapsed; an act another device signed; an old one in a new message", async () => {
    const t = await home(), d = await t.pin(), other = await t.pin(), was = t.text(F), act = await t.sign(d, { act: "done" }, "P11");
    const n1 = await t.send(await device(), act);
    const n2 = await t.send(other, act);                                // sealed and sent by one, signed by another
    const { sealAct } = await forged(other, act.t);
    const n3 = await t.send(d, sealAct);
    await t.tick();
    expect([t.said(n1), t.said(n2), t.said(n3)]).toEqual([null, "Not applied", "Not applied"]);
    expect(t.h.logs.join("\n")).toContain(TAP_NOT_SENDER);
    t.h.now += 11 * MIN;
    const n4 = await t.send(d, act);
    await t.tick();
    expect(t.said(n4)).toBe("Too late");
    const n5 = await t.send(d, await t.sign(d, { act: "done" }, "P11"));
    t.store.saveDevices(t.store.devices().filter((x) => x.id !== d.id));
    const n6 = await t.send(other, await t.sign(other, { act: "done" }, "P11"));
    t.store.saveDevices(t.store.devices().map((x) => ({ ...x, last_used: t.h.now - DEVICE_LAPSE_MS - 1 })));
    await t.tick();
    expect([t.said(n5), t.said(n6)]).toEqual([null, "Too late"]);
    expect([t.text(F), t.queued()]).toEqual([was, []]);
  }, 60_000);
  test("a device removed while its tap is being checked sends nothing", async () => {
    const t = await home(), d = await t.pin(), was = t.text(F), acts = new SiteActs({ dir: t.dir, queue: t.box, outcomes: t.r.cfg.outcomes,
      read: () => was, keep: () => t.store.key(), now: () => t.h.now, sleep: async () => {}, tell: () => {}, sent: () => {}, log: () => {} });
    expect(await acts.take((await t.sign(d, { act: "done" }, "P11")).t, t.h.now, () => false, {} as any)).toEqual({ gone: true });
    expect([t.queued(), Object.values<any>(JSON.parse(readFileSync(acts.path, "utf8")).acts).map((k) => k.end)]).toEqual([[], ["device"]]);
  }, 60_000);
  test("a list that can't be read: tried again, then not saved; one read in time lands", async () => {
    const t = await home(), d = await t.pin(), a = await t.sign(d, { act: "done" }, "P11"), b = await t.sign(d, { act: "take" }, "P11");
    t.h.hide = true;
    const n = await t.send(d, a);
    await t.tick();
    expect(t.said(n)).toBe(null);
    t.h.now += ACT_READ_MS;
    await t.tick();
    expect(t.said(n)).toBe(ACT_SAID.home);
    const n2 = await t.send(d, await t.sign(d, { act: "take" }, "P11"));
    await t.tick();
    t.h.hide = false;
    t.h.now += MIN;
    await t.tick();
    expect([t.said(n2), t.thing("P11").who, b.t.act]).toEqual(["applied", "cain", "take"]);
  }, 60_000);
  test("what was kept can't be read: it is set aside and the next tap works", async () => {
    const t = await home(), d = await t.pin();
    writeFileSync(join(t.dir, "acts.json"), "{ half");
    expect((await t.tap(d, { act: "done" }, "P11")).said).toBe("applied");
    expect(readFileSync(join(t.dir, "acts.json.bad"), "utf8")).toBe("{ half");
  }, 60_000);
});

test("what a tap ended with reaches his site in its own words: the feed's filter holds none of them", async () => {
  const { answerWhy, makePolicy } = await import("../rootfs/opt/cain/surface/export/lib");
  const fixture = (f: string) => readFileSync(join(import.meta.dir, "../../surface/export/fixtures", f), "utf8");
  const policy = makePolicy(fixture("private-terms.txt"), JSON.parse(fixture("exporter.json")));
  for (const why of Object.values(ACT_SAID)) {
    expect(siteWhy("refused", why)).toBe(why);
    expect(answerWhy(why, policy)).toEqual({ why, held: false });
  }
});
