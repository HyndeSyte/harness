// His taps from the page to the record and back, with both real halves: the page's own code that makes, seals, sends and
// follows a tap (surface/app/src/act-keep.ts), and Cain's that opens it, files it with the real record keeper and answers
// (link/site.ts, link/act.ts), over the list Cain's own sender sealed for that device (link/life.ts). It starts from
// nothing each time. Only the clock, the site's queue and Discord are stand-ins. Everything here is invented.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACT_KEY, ActKeep, canUndo, type Kept, NO_WORD, overlaid, toldNone } from "../../surface/app/src/act-keep";
import { tapLine } from "../../surface/app/src/act-say";
import { ACT_SAID, type ActOn, actSet, actShown } from "../../surface/shared/act";
import { hidden } from "../../surface/app/src/sums";
import { type Envelope, envelopeProblem } from "../../surface/shared/answer";
import { type Life, type LifeParcel, openLife, type Thing } from "../../surface/shared/life";
import { keyIdOf } from "../rootfs/opt/cain/feed/side";
import { SiteActs } from "../rootfs/opt/cain/link/act";
import { asSent, keyOf, listOf, SiteLife } from "../rootfs/opt/cain/link/life";
import { SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { cycle } from "../rootfs/opt/cain/record/main";
import { stamped as stampedOver } from "../rootfs/opt/cain/record/marks";
import { WHO as HOME_WHO } from "../rootfs/opt/cain/surface/shared/life";
import { deviceIdOf } from "../rootfs/opt/cain/surface/shared/answer";
import { fromBase64, toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { PENDING, T0, rig } from "./rig";
// A mark set over what the file keeps: a field that is undefined here is none there.
const stamped: typeof stampedOver = (t) => stampedOver(JSON.parse(JSON.stringify(t)));

const P = "state/PENDING.md", L = "state/later.md", F = "state/life.json", MIN = 60_000, DAY = 24 * 60 * MIN;
const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n";
const dayOn = (n: number) => new Date(T0.getTime() + n * DAY).toISOString().slice(0, 10);
const THINGS = [
  { id: "P11", t: "Fix the gate", a: "home", who: "me", when: "week", proof: "note 12", can: "Ask two makers for a price" },
  { id: "L001", t: "Paint the shed", a: "farm", who: "me", when: "parked" },
  stamped({ id: "N8", t: "Mend the fence", a: "farm", who: "me", when: "week", next: "Walk the line", mine: "The far side", shows: "all" }),
  stamped({ id: "N9", t: "Mend the pump", a: "farm", who: "wait", whom: "The pump shop", when: "week", can: "Call the shop", shows: "all" }),
  stamped({ id: "N10", t: "Sell the trailer", a: "farm", who: "me", when: "week", can: "Write the ad", shows: "all" }),
  { id: "N12", t: "Pick a stall", a: "farm", who: "me", when: "later", back: dayOn(9), by: dayOn(20), guess: true, where: ["https://shop.example/stalls", "in the shed"], choice: { q: "Which stall?", opts: [{ t: "Measure the big one", day: true, who: "me" }, { t: "Ask for the small one", day: true }] } },
  { id: "N7", t: "Pick a shed", a: "farm", who: "me", when: "week", by: "2099-01-01", choice: { q: "Which shed?", opts: [{ t: "The small one" }, { t: "The big one" }] } },
];
const made: string[] = [];
// The record made here is pushed, to a folder: where a checkout has the privacy hook on, it reads this invented list.
const lists = mkdtempSync(join(tmpdir(), "cain-page-terms-")), terms = join(lists, "terms.txt"), before = process.env.PUBLIC_TEXT_TERMS;
beforeAll(() => { writeFileSync(terms, "# invented\nAcme Corp\n"); process.env.PUBLIC_TEXT_TERMS = terms; });
afterAll(() => {
  if (before === undefined) delete process.env.PUBLIC_TEXT_TERMS;
  else process.env.PUBLIC_TEXT_TERMS = before;
  rmSync(lists, { recursive: true, force: true });
});
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

// A browser's own store, shared by every page opened on it.
function browser() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}

async function world(things: object[] = THINGS) {
  const r = rig({ [P]: PENDING, [L]: LATER, [F]: JSON.stringify({ tz: "America/New_York", things, duties: [] }, null, 1) + "\n" });
  cycle(r.cfg);
  const dir = mkdtempSync(join(tmpdir(), "cain-page-act-"));
  made.push(r.root, dir);
  const log: string[] = [], told: string[] = [];
  const w = { now: T0.getTime(), seq: 1_700_000_000_000, entries: [] as { seq: number; received: string; body: unknown }[], held: null as LifeParcel | null, net: "ok" as "ok" | "offline" | "cut" | "threw", posts: 0, keeper: true };
  const store = new SiteStore(dir), file = () => readFileSync(join(r.cfg.dir, F), "utf8");
  const tokens = () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" });
  const fetch = (async (url: unknown, init: { body: string }) => {
    const u = new URL(String(url));
    if (u.pathname === "/life") { w.held = JSON.parse(init.body).parcel; return Response.json({ stored: w.held!.n }); }
    if (u.pathname === "/answers") return Response.json(w.entries.filter((e) => e.seq > Number(u.searchParams.get("after"))), { headers: { "x-surface-reads": "3,4,5,6,7" } });
    const through = JSON.parse(init.body).through;
    w.entries = w.entries.filter((e) => e.seq > through);
    return Response.json({ ok: true });
  }) as any;
  const pem = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const make = () => {
  const life: SiteLife = new SiteLife({ host: "ingest.example.com", now: () => w.now, fetch, tokens, log: () => {}, key: async () => store.talk.key(store.talkLive()),
    store: { calendarFor: () => store.lifeFor(), saveCalendarFor: (k) => store.saveLifeFor(k) }, signer: () => ({ key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") }),
    read: () => Buffer.from(file()), acts: (): boolean => site.takesActs, keep: () => store.key(), alarm: () => {}, clearAlarm: () => {}, later: () => () => {} });
  const acts = new SiteActs({ dir, queue: r.cfg.queue, outcomes: r.cfg.outcomes, read: file, keep: () => store.key(), now: () => w.now,
    sleep: async () => { r.at(new Date(w.now)); if (w.keeper && readdirSync(r.cfg.queue).some((n) => n.endsWith(".json"))) cycle(r.cfg); }, tell: (l: string) => void told.push(l), sent: () => life.look(), log: () => {} });
  const site: SiteAnswers = new SiteAnswers({
    link: { siteTap: async () => { throw new Error("no"); }, siteNote: async () => true, enrollCard: async () => "1", siteTalk: async () => { throw new Error("no post for a tap"); } },
    load: () => ({ cards: {}, messages: {} }) as any, store, life, now: () => w.now, log: (l: string) => void log.push(l), act: (t, f, s) => acts.take(t, f, s), tokens, folder: () => {}, fetch,
  });
  return { life, site };
  };
  let up = make();
  store.markLive(w.now); store.markTalkLive(w.now);
  await up.site.talkRefresh();
  const inbox = store.site().talk!.inbox, ls = browser();
  // A device of his more on the list.
  const add = async () => {
    const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)), box = await makeBoxPair(), id = await deviceIdOf(raw);
    store.saveDevices([...store.devices(), { id, label: "Safari on iPhone", device_key: toBase64(raw), passkey: { id: "cred", key: "spki" }, count: 0, added: w.now, last_used: w.now, box: await rawOf(box.publicKey) } as any]);
    up.site.refresh();
    return { id, key: k.privateKey, box };
  };
  const sender = await add(), { box } = sender;
  let list: Life | null = null;
  const read = async () => {
    up.life.look();
    for (let i = 0; i < 3; i++) await up.life.send();
    const o = await openLife(box.privateKey, inbox, sender.id, w.held!);
    if (typeof o === "string") { throw new Error(o); }
    return (list = o);
  };
  await read();
  // What the site's Worker asks of anything posted to it.
  const post = async (e: Envelope) => {
    w.posts++;
    if (w.net === "offline") return { ok: false as const, failure: "offline" };
    expect(envelopeProblem(e)).toBeNull();
    w.entries.push({ seq: ++w.seq, received: new Date(w.now).toISOString(), body: e });
    if (w.net === "threw") throw new Error("cut");
    return w.net === "cut" ? { ok: false as const, failure: "unconfirmed" } : { ok: true as const };
  };
  // One lock for every page of the browser, as navigator.locks gives them.
  let held: Promise<unknown> = Promise.resolve();
  const locks = { request: <T,>(_: string, run: () => Promise<T>): Promise<T> => { const mine = held.then(run, run); held = mine.catch(() => {}); return mine; } };
  const open = (as = sender) => new ActKeep({ ls, sender: as, inbox: () => inbox, post, list: () => list, now: () => w.now, locks });
  const thing = (id: string): Thing => list!.things.find((x) => x.k === keyOf(store.key()!, id))!;
  const home = async () => { w.now += 1000; await up.site.tick(); await up.site.tick(); };
  // Cain started again: only what is on disk is known.
  const restart = async () => { up = make(); await up.site.talkRefresh(); up.site.refresh(); };
  const board = () => new Date(w.now).toISOString(); // when home made the one its words are on
  // Home takes what came, and the page reads its word and then the list again.
  const round = async (page: ActKeep) => { await home(); w.now += 1000; const again = await page.heard(store.site().answers, board()); if (again) await read(); return again; };
  // A tap is written as sent before it goes, and left alone for 45 seconds from then: only a new time says that the post is over.
  const going = (x: Kept) => x.state === "waiting" && (!x.sends.length || x.next === x.sends[x.sends.length - 1].at + 45_000);
  const sent = async (page: ActKeep) => { for (let i = 0; i < 400 && page.list().some(going); i++) await Bun.sleep(5); await page.look(); };
  const tap = async (page: ActKeep, on: ActOn, id: string): Promise<Kept> => {
    expect(await page.tap(on, thing(id))).toBe("kept");
    await sent(page);
    expect(page.list()[0].state).toBe("waiting");
    await round(page);
    if (page.list()[0].state === "waiting") throw new Error(`no word from home: ${log.slice(-3).join("; ")}`);
    return page.list()[0];
  };
  const kept = (id: string) => JSON.parse(file()).things.find((x: { id: string }) => x.id === id);
  // The thing as Cain's own check holds a tap against it (link/act.ts).
  const checked = (id: string): Thing => asSent(listOf(file(), store.key()!, new Date(w.now).toISOString().replace(/\.\d+Z$/, "Z"), true) as Life).list.things.find((x) => x.k === keyOf(store.key()!, id))!;
  // What Cain hears: from the site's side, and from the record keeper.
  const heard = () => [...told, ...r.relayed().split(" / ").filter(Boolean)];
  return { w, r, ls, sender, add, told: heard, checked, open, thing, tap, round, sent, home, restart, read, kept, all: () => list!, words: () => store.site().answers, board };
}

describe("from the page's own code to Cain's, and back", () => {
  const each: [string, ActOn, string, object][] = [
    ["done", { act: "done" }, "P11", { end: "done", ended: dayOn(0) }],
    ["let go", { act: "gone" }, "P11", { end: "gone", ended: dayOn(0) }],
    ["later", { act: "later", day: dayOn(3) }, "P11", { when: "later", back: dayOn(3) }],
    ["take it", { act: "take" }, "P11", { who: "cain" }],
    ["take one that waits on somebody", { act: "take" }, "N9", { who: "cain" }],
    ["take one he showed whole", { act: "take" }, "N10", { who: "cain", shows: "all" }],
    ["a pick", { act: "pick", pick: "1" }, "N7", { next: "The big one" }],
    ["a pick with a day, his own to do then", { act: "pick", pick: "0", day: dayOn(4) }, "N12", { who: "me", next: "Measure the big one", by: dayOn(4), when: "now" }],
    ["a pick with a day, for Cain", { act: "pick", pick: "1", day: dayOn(4) }, "N12", { who: "cain", by: dayOn(4) }],
    ["bring back", { act: "back" }, "L001", { when: "now" }],
  ];
  for (const [name, on, id, is] of each)
    test(`${name}: home does it, the page hears it and shows it, and undo puts it back`, async () => {
      const t = await world(), page = t.open(), old = t.all(), was = t.kept(id), shown = t.thing(id);
      expect(t.all().acts).toBe(true);
      expect(await t.tap(page, on, id)).toMatchObject({ state: "applied", on });
      expect(t.kept(id)).toMatchObject(is);
      // Every field as the shared rule gives it, whatever that is.
      const ruled = actSet(shown, on, dayOn(0));
      if ("no" in ruled) throw new Error(ruled.no);
      for (const [f, v] of Object.entries(ruled.set)) expect([f, t.kept(id)[f] ?? null]).toEqual([f, f === "ended" && v ? dayOn(0) : v]);
      expect(t.thing(id)).not.toEqual(shown);
      // What the page laid over the list it had is what home's next list says, but for the day home writes on it.
      const day = ({ moved: _, ...rest }: Thing) => rest;
      expect(day(overlaid(old.things, page.list(), old).find((x) => x.k === shown.k)!)).toEqual(day(t.thing(id)));
      expect(canUndo(page.list()[0], page.list(), t.w.now)).toBe("undo");
      const did = page.list()[0];
      expect(await page.undo(did.id, t.thing(id))).toBe("kept");
      await t.sent(page);
      await t.round(page);
      expect(page.list()[0]).toMatchObject({ state: "applied", on: { act: "undo" } });
      expect(t.kept(id)).toEqual(was);
      expect(t.thing(id)).toEqual(shown);
      expect(canUndo(did, page.list(), t.w.now)).toBeNull();
      expect(t.w.posts).toBe(2);
    }, 60_000);

  test("a step he did: home hands it to Cain with its mark kept, and undo puts back all of it, as the page has it both times", async () => {
    const t = await world(), page = t.open(), old = t.all(), was = t.kept("N8"), shown = t.thing("N8");
    const day = ({ moved: _, ...rest }: Thing) => rest, laid = () => day(overlaid(old.things, page.list(), old).find((x) => x.k === shown.k)!);
    const ruled = actSet(shown, { act: "step" }, dayOn(0));
    if ("no" in ruled) throw new Error(ruled.no);
    const did = await t.tap(page, { act: "step" }, "N8");
    expect(did.state).toBe("applied");
    for (const [f, v] of Object.entries(ruled.set)) expect([f, t.kept("N8")[f] ?? null]).toEqual([f, v]);
    expect(t.thing("N8")).toMatchObject({ who: "cain", shows: "all", next: expect.stringContaining(shown.next!) });
    expect(laid()).toEqual(day(t.thing("N8")));
    expect(await page.undo(did.id, t.thing("N8"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect(page.list()[0]).toMatchObject({ state: "applied", on: { act: "undo" } });
    expect(t.kept("N8")).toEqual(was);
    expect(t.thing("N8")).toEqual(shown);
    expect(laid()).toEqual(day(shown));
  }, 60_000);

  test("a step he did on a thing with a track, page and home alike: his step is done today, the next is on, and undo puts it back", async () => {
    const steps = [{ t: "Buy the wire", s: "done", on: "2026-09-30" }, { t: "Walk the line", s: "now", who: "me" }, { t: "The men set the posts", s: "later", who: "wait" }, { t: "String it", s: "later" }];
    const t = await world([...THINGS.slice(0, 2), stamped({ ...THINGS[2], steps }), THINGS[3]]), page = t.open(), old = t.all(), shown = t.thing("N8");
    expect(shown).toMatchObject({ steps, shows: "all" });
    const laid = () => overlaid(old.things, page.list(), old).find((x) => x.k === shown.k)!;
    const did = await t.tap(page, { act: "step" }, "N8"), moved = [steps[0], { ...steps[1], s: "done", on: dayOn(0) }, { ...steps[2], s: "now" }, steps[3]];
    expect(did.state).toBe("applied");
    expect([t.kept("N8").steps, t.thing("N8").steps, laid().steps, t.thing("N8").shows, laid().shows]).toEqual([moved, moved, moved, "all", "all"]);
    expect(await page.undo(did.id, t.thing("N8"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect([t.kept("N8").steps, t.thing("N8").steps, laid().steps]).toEqual([steps, steps, steps]);
  }, 60_000);

  test("a tap on a thing whose row of the board another thing has goes in like any other", async () => {
    const t = await world([stamped({ ...THINGS[0], row: "P7" }), THINGS[1], stamped({ ...THINGS[2], row: "P7" }), THINGS[3]]), page = t.open(), did = await t.tap(page, { act: "step" }, "N8");
    expect([t.thing("N8").row, t.kept("N8").row, did.state, t.thing("N8").who]).toEqual([undefined, "P7", "applied", "cain"]);
    // Alone on its row it is sent with it, so a copy without it is an old one. One too long to be sent has no row there.
    const one = await world([stamped({ ...THINGS[0], t: "a".repeat(29), row: "P7" }), THINGS[1], stamped({ ...THINGS[2], row: "P7" }), THINGS[3]]), alone = one.open(), { row, ...bare } = one.thing("N8"), was = one.kept("N8");
    expect([row, await alone.tap({ act: "step" }, bare)]).toEqual(["P7", "kept"]);
    await one.sent(alone);
    await one.round(alone);
    expect([alone.list()[0].state, alone.list()[0].why, one.kept("N8")]).toEqual(["refused", ACT_SAID.changed, was]);
  }, 60_000);

  test("a step he gives Cain is Cain's, page and home alike, and so is the list sent after it; undo makes it his again", async () => {
    const steps = [{ t: "Buy the wire", s: "done" }, { t: "Walk the line", s: "now", who: "me" }, { t: "String it", s: "later" }];
    const { mine: _, ...whole } = THINGS[2] as Thing, t = await world([...THINGS.slice(0, 2), stamped({ ...whole, can: "Walk it", steps }), THINGS[3]]), page = t.open(), old = t.all(), k = t.thing("N8").k;
    const laid = () => overlaid(old.things, page.list(), old).find((x) => x.k === k)!;
    const did = await t.tap(page, { act: "take" }, "N8"), his = [steps[0], { ...steps[1], who: "cain" }, steps[2]];
    expect(did.state).toBe("applied");
    expect([t.kept("N8") as Thing, t.thing("N8"), laid()].map((x) => [x.who, x.steps, x.shows])).toEqual([["cain", his, "all"], ["cain", his, "all"], ["cain", his, "all"]]);
    expect(await page.undo(did.id, t.thing("N8"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect([t.thing("N8"), laid()].map((x) => [x.who, x.steps])).toEqual([["me", steps], ["me", steps]]);
  }, 60_000);
  test("a step with other words than the track's: the thing goes to Cain, the step stays on, and undo puts it back", async () => {
    const steps = [{ t: "Buy the wire", s: "done" }, { t: "Walk the line and mark it", s: "now", who: "me" }, { t: "String it", s: "later" }];
    const t = await world([...THINGS.slice(0, 2), stamped({ ...THINGS[2], steps }), THINGS[3]]), page = t.open(), old = t.all(), shown = t.thing("N8");
    const laid = () => overlaid(old.things, page.list(), old).find((x) => x.k === shown.k)!, did = await t.tap(page, { act: "step" }, "N8");
    expect([did.state, t.kept("N8").who, laid().who, t.kept("N8").mine]).toEqual(["applied", "cain", "cain", undefined]);
    expect([t.kept("N8").steps, t.thing("N8").steps, laid().steps, t.thing("N8").shows]).toEqual([steps, steps, steps, "all"]);
    expect(await page.undo(did.id, t.thing("N8"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect(t.kept("N8")).toMatchObject({ who: "me", next: "Walk the line", steps });
  }, 60_000);

  test("his step with nothing written next: he sees its words, his tap ticks it, and nothing nobody wrote is left in the record", async () => {
    const steps = [{ t: "Buy the wire", s: "done" }, { t: "Walk the line", s: "now", who: "me" }, { t: "String it", s: "later" }];
    const { next: _, ...none } = THINGS[2] as Thing, t = await world([...THINGS.slice(0, 2), stamped({ ...none, steps }), THINGS[3]]), page = t.open(), was = t.kept("N8"), shown = t.thing("N8");
    expect(["next" in was, shown.next, shown.shows]).toEqual([false, "Walk the line", "all"]);
    const back = async (id: string) => {
      expect(await page.undo(id, t.thing("N8"))).toBe("kept");
      await t.sent(page);
      await t.round(page);
      expect([page.list()[0].state, t.kept("N8"), t.thing("N8")]).toEqual(["applied", was, shown]);
    };
    const off = await t.tap(page, { act: "later", day: dayOn(9) }, "N8");
    expect([off.state, t.kept("N8").when, "next" in t.kept("N8")]).toEqual(["applied", "later", false]);
    await back(off.id);
    const did = await t.tap(page, { act: "step" }, "N8");
    expect([did.state, t.kept("N8").who, t.kept("N8").steps, t.kept("N8").shows]).toEqual(["applied", "cain", [steps[0], { ...steps[1], s: "done", on: dayOn(0) }, { ...steps[2], s: "now" }], "all"]);
    await back(did.id);
  }, 60_000);
  test("a track that isn't sound: the page leaves it out, his taps on the thing count, and it stays as it was", async () => {
    const two = [{ t: "Buy the wire", s: "now", who: "wait" }, { t: "Walk the line", s: "now" }, { t: "String it", s: "later" }];
    const t = await world([...THINGS.slice(0, 2), stamped({ ...THINGS[2], steps: two }), THINGS[3]]), page = t.open(), was = t.kept("N8");
    expect(t.thing("N8").steps).toBeUndefined();
    const did = await t.tap(page, { act: "step" }, "N8");
    expect([did.state, t.kept("N8").who, t.kept("N8").steps]).toEqual(["applied", "cain", two]);
    expect(await page.undo(did.id, t.thing("N8"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect([page.list()[0].state, t.kept("N8")]).toEqual(["applied", was]);
  }, 60_000);

  test("a word in the track that a newer home knows and the page doesn't: the page leaves the track out, his tap still counts, and undo too", async () => {
    // Home's own copy of the shared rules knows one more word for whose step it is; the page's copy doesn't.
    const words = HOME_WHO as unknown as string[], steps = [{ t: "Buy the wire", s: "done" }, { t: "Walk the line", s: "now", who: "me" }, { t: "String it", s: "later", who: "both" }];
    words.push("both");
    try {
      const t = await world([...THINGS.slice(0, 2), stamped({ ...THINGS[2], steps }), THINGS[3]]), page = t.open();
      expect([t.checked("N8").steps, t.thing("N8").steps, t.all().more]).toEqual([steps as Thing["steps"], undefined, 0]);
      const did = await t.tap(page, { act: "step" }, "N8");
      expect([did.state, t.kept("N8").who, t.kept("N8").steps.map((s: { s: string }) => s.s)]).toEqual(["applied", "cain", ["done", "done", "now"]]);
      expect(await page.undo(did.id, t.thing("N8"))).toBe("kept");
      await t.sent(page);
      await t.round(page);
      expect([page.list()[0].state, t.kept("N8").who, t.kept("N8").steps]).toEqual(["applied", "me", steps]);
    } finally {
      words.pop();
    }
  }, 60_000);

  // Every field there is, words with breaks and spaces, fields with nothing in them, ones the page never gets, and marks
  // that stand, that a changed word took off, and that nobody set: the page's word for each is the App's own.
  const full = { id: "P21", t: "Order the feed", a: "farm", who: "wait", whom: "The feed store", when: "week", by: "2099-02-01", guess: true, about: "Feed\nfor the  hens", next: "Ask what is in stock", mine: "Say how much", can: "Ask for a price", cost: "About 40", time: "An hour", ends: "The feed is in the barn", moved: "2026-09-30", from: "your message", on: "2026-09-29", choice: { q: "Which feed?", opts: [{ t: "Pellets", d: "Less waste" }, { t: "Mash" }], pick: 1, why: "They like it", safe: "2099-01-20" }, proof: "note 3", shows: "name" };
  const { cost: _cost, ...free } = full;
  const shapes: Record<string, object> = {
    "every field": stamped(full),
    "nothing set over its mark": full,
    "a word changed under its mark": { ...stamped(full), next: "Ask again" },
    "marked for all": stamped({ ...free, shows: "all" }),
    "marked for all, with a cost": stamped({ ...full, shows: "all" }),
    "empty fields": { id: "P21", t: "Order the feed", a: "farm", who: "me", when: "now", by: null, guess: false, about: "", next: null, end: null, shows: null },
    "short, with what the page never gets": { id: "P21", t: "Order the feed", a: "farm", who: "me", when: "now", proof: "note 3", odd: { x: 1 } },
  };
  for (const [name, it] of Object.entries(shapes))
    test(`the page's digest of a thing is the App's, and home takes a tap on it: ${name}`, async () => {
      const t = await world([it, ...THINGS]), page = t.open(), on: ActOn = { act: "later", day: dayOn(3) };
      expect(t.thing("P21")).toEqual(t.checked("P21"));
      expect(await actShown(t.thing("P21"))).toBe(await actShown(t.checked("P21")));
      expect(t.thing("P21").shows).toBe(name === "every field" ? "name" : name === "marked for all" ? "all" : undefined);
      // The record keeper sets no such mark, and changes nothing under one put there by hand: home would refuse the tap.
      if (name === "marked for all, with a cost") return;
      expect(await t.tap(page, on, "P21")).toMatchObject({ state: "applied" });
      // And after it, on the list that came then.
      expect(await actShown(t.thing("P21"))).toBe(await actShown(t.checked("P21")));
      expect(await t.tap(page, { act: "done" }, "P21")).toMatchObject({ state: "applied" });
    }, 60_000);

  // The page and home are put out on their own days, so for a while one knows more than the other.
  // The page's half, from the button he presses to what is signed, is in surface/app/__tests__/acts-live.
  test("locked, one with a place is drawn without it: his tap, signed over the thing as it came, is done at home; over what was drawn it isn't", async () => {
    const it = stamped({ id: "N13", t: "Order the hay", a: "farm", who: "me", when: "week", next: "Call them", where: ["https://shop.example/hay", "in the shed"], steps: [{ t: "Call them", s: "done" }, { t: "Pay them", s: "now", who: "me" }, { t: "Use it", s: "later" }], shows: "all" });
    const t = await world([it, ...THINGS]), page = t.open(), drawn = hidden(t.thing("N13"));
    expect([drawn.where, drawn.placed, drawn.next]).toEqual([undefined, true, "Pay them"]);
    expect(await page.tap({ act: "step" }, drawn as Thing)).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect([page.list()[0].state, t.kept("N13").steps]).toEqual(["refused", it.steps]);
    expect(await t.tap(page, { act: "step" }, "N13")).toMatchObject({ state: "applied" });
    expect(t.kept("N13").steps[1]).toMatchObject({ t: "Pay them", s: "done" });
    expect(t.kept("N13").where).toBeUndefined(); // the place was for the step he did
  });
  test("a page older than home, that hasn't all of a thing, and a newer one, that asks what home can't read: each hears that it wasn't done", async () => {
    const t = await world(), page = t.open(), file = t.kept("N8"), { mine: _, ...less } = t.thing("N8");
    const no = async (on: ActOn, thing: Thing) => {
      expect(await page.tap(on, thing)).toBe("kept");
      await t.sent(page);
      await t.round(page);
      expect([page.list()[0].state, t.kept("N8")]).toEqual(["refused", file]);
      return tapLine(page.list()[0], page.list(), t.w.now, dayOn(0));
    };
    expect(await no({ act: "done" }, less as Thing)).toBe("Not done. It changed, or you didn't have all of it here. Look again, or tell Cain.");
    expect(await no({ act: "done", newer: "1" } as ActOn, t.thing("N8"))).toBe("Not done. Couldn't be read at home.");
  }, 60_000);

  test("none of these: nothing is written, Cain is told, and the page knows it is his move; undone, the options are his again", async () => {
    const t = await world(), page = t.open(), was = t.kept("N7");
    const did = await t.tap(page, { act: "pick", pick: "none" }, "N7");
    expect(did.state).toBe("applied");
    expect(t.kept("N7")).toEqual(was);
    expect(toldNone(t.thing("N7"), page.list(), dayOn(0))).toBe(true);
    expect(t.told()).toEqual([expect.stringContaining("none of the choices for N7")]);
    // The buttons on his options are there while Cain isn't on it and the shared rules take a pick.
    const buttons = () => !toldNone(t.thing("N7"), page.list(), dayOn(0)) && t.thing("N7").choice!.opts.every((_, i) => !("no" in actSet(t.thing("N7"), { act: "pick", pick: `${i}` } as ActOn, dayOn(0))));
    expect([buttons(), canUndo(did, page.list(), t.w.now)]).toEqual([false, "undo"]);
    expect(await page.undo(did.id, t.thing("N7"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect(page.list()[0]).toMatchObject({ state: "applied", on: { act: "undo" } });
    expect([buttons(), t.kept("N7")]).toEqual([true, was]);
  }, 60_000);

  test("what the page lays over an older list is what home then sends", async () => {
    const t = await world(), page = t.open(), old = t.all();
    for (const [on, id] of [[{ act: "later", day: dayOn(2) }, "P11"], [{ act: "back" }, "L001"], [{ act: "pick", pick: "0" }, "N7"]] as [ActOn, string][]) await t.tap(page, on, id);
    const laid = overlaid(old.things, page.list(), old);
    for (const id of ["P11", "L001", "N7"]) {
      const { moved: _m, ...now } = t.thing(id);
      const { moved: _n, ...then } = laid.find((x) => x.k === now.k)!;
      expect(then).toEqual(now);
    }
  }, 60_000);
});

describe("one tap acts once", () => {
  test("two quick taps, a page opened in the middle, and two open pages each make one", async () => {
    const t = await world(), one = t.open(), two = t.open();
    const thing = t.thing("P11");
    expect(await Promise.all([one.tap({ act: "done" }, thing), one.tap({ act: "done" }, thing)])).toEqual(["kept", "waits"]);
    await t.sent(one);
    expect(await two.tap({ act: "done" }, thing)).toBe("waits");
    const again = t.open(); // the same browser after a reload
    await again.look();
    await again.work();
    await t.home();
    for (const p of [one, two, again]) { await p.heard(t.words(), t.board()); expect(p.list()).toHaveLength(1); expect(p.list()[0].state).toBe("applied"); }
    expect(t.w.posts).toBe(1);
    expect(t.words()).toHaveLength(1);
    // A page still on the older list can't do it a second time.
    expect(await two.tap({ act: "done" }, thing)).toBe("waits");
  }, 60_000);
  test("a post cut off on the way back is sent again, and home does it once", async () => {
    const t = await world(), page = t.open();
    t.w.net = "cut";
    expect(await page.tap({ act: "done" }, t.thing("P11"))).toBe("kept");
    await t.sent(page);
    for (let i = 0; i < 50 && !page.list()[0].failed; i++) await Bun.sleep(5);
    t.w.net = "ok"; t.w.now += MIN;
    await page.work();
    expect(t.w.entries).toHaveLength(2);
    await t.round(page);
    expect(page.list()).toHaveLength(1);
    expect(page.list()[0].state).toBe("applied");
    expect(t.words().map((a) => a.state)).toEqual(["applied", "applied"]);
  }, 60_000);
});

// Every copy of a tap has one nonce at home, whatever becomes of the first. Two copies here, the second signed anew.
describe("a second copy of a tap, against what became of the first", () => {
  const two = async (net: "ok" | "cut" | "threw" = "cut", on: ActOn = { act: "done" }, id = "P11") => {
    const t = await world(), page = t.open();
    t.w.net = net;
    expect(await page.tap(on, t.thing(id))).toBe("kept");
    await t.sent(page);
    const first = t.w.entries.splice(0);
    expect(first).toHaveLength(1);
    // Long enough for a new time, and past every wait after a failed post.
    const again = async (after = 11 * MIN) => { t.w.net = "ok"; t.w.now += after; await page.work(); await t.sent(page); return t.w.entries.splice(0); };
    const give = async (e: typeof first) => { t.w.entries.push(...e); await t.home(); };
    const changes = () => readdirSync(t.r.cfg.outcomes).length;
    const was = changes();
    return { t, page, first, again, give, acted: () => changes() - was };
  };

  test("the first got to home late: it isn't taken, and the second is", async () => {
    for (const firstLast of [false, true]) {
      const { t, page, first, again, give, acted } = await two();
      const second = await again();
      expect(page.list()[0].sends.map((s) => s.t)).toEqual([new Date(page.list()[0].at).toISOString(), new Date(t.w.now).toISOString()]);
      if (firstLast) first[0].seq = second[0].seq + 1;
      await give(firstLast ? second : first);
      await page.heard(t.words(), t.board());
      expect(page.list()[0].state).toBe(firstLast ? "applied" : "waiting");
      await give(firstLast ? first : second);
      await page.heard(t.words(), t.board());
      expect(page.list()[0].state).toBe("applied");
      expect(t.words().map((a) => a.state).sort()).toEqual(["applied", "expired"]);
      expect([t.kept("P11").end, acted()]).toEqual(["done", 1]);
    }
  }, 60_000);
  test("the first was taken and its word lost: home does nothing more, and he isn't told it was refused", async () => {
    const { t, page, first, again, give, acted } = await two("ok");
    await give(first);
    expect(t.kept("P11").end).toBe("done");
    // Its word went by unread, and the list that shows it too.
    const old = t.words();
    await give(await again(61 * MIN));
    const now = t.words().filter((a) => !old.some((o) => o.nonce === a.nonce));
    expect(now).toMatchObject([{ state: "refused", why: ACT_SAID.not }]);
    await page.heard(now, t.board());
    expect(page.list()[0]).toMatchObject({ state: "refused", why: NO_WORD });
    expect(acted()).toBe(1);
    // It comes after all: the tap went through, and can be undone.
    await page.heard(old, t.board());
    expect(page.list()[0].state).toBe("applied");
    await t.read();
    expect(await page.undo(page.list()[0].id, t.thing("P11"))).toBe("kept");
    await t.sent(page);
    await t.round(page);
    expect(page.list()[0]).toMatchObject({ state: "applied", on: { act: "undo" } });
    expect(t.kept("P11").end).toBeUndefined();
  }, 60_000);
  test("home started again with the first half done: the second doesn't act, and the first's word is the tap's", async () => {
    const { t, page, first, again, give, acted } = await two("threw");
    t.w.keeper = false;
    await give(first);
    await t.restart();
    await give(await again());
    await page.heard(t.words(), t.board());
    expect([page.list()[0].state, acted()]).toEqual(["waiting", 0]);
    t.w.keeper = true;
    await t.restart();
    for (let i = 0; i < 3; i++) { t.w.now += MIN; await t.home(); }
    await page.heard(t.words(), t.board());
    expect(page.list()[0].state).toBe("applied");
    expect([t.kept("P11").end, acted()]).toEqual(["done", 1]);
  }, 60_000);
  test("none of these is told to Cain once, however often it is sent and home started again", async () => {
    const { t, page, first, again, give } = await two("ok", { act: "pick", pick: "none" }, "N7");
    await give(first);
    await t.restart();
    await give(await again(61 * MIN));
    await t.restart();
    await give(first);
    await page.heard(t.words(), t.board());
    expect([page.list()[0].state, t.told().length]).toEqual(["applied", 1]);
  }, 60_000);
  test("a post that threw may have gone: it can't be taken back, and is undone once home has it", async () => {
    const { t, page, first, give } = await two("threw");
    const { id } = page.list()[0];
    expect([canUndo(page.list()[0], page.list(), t.w.now), await page.back(id)]).toEqual([null, false]);
    await give(first);
    await page.heard(t.words(), t.board());
    expect(canUndo(page.list()[0], page.list(), t.w.now)).toBe("undo");
  }, 60_000);
});

test("offline for an hour: kept, then signed again and taken", async () => {
  const t = await world(), page = t.open();
  t.w.net = "offline";
  expect(await page.tap({ act: "gone" }, t.thing("P11"))).toBe("kept");
  for (let i = 0; i < 100 && !page.list()[0].failed; i++) await Bun.sleep(5);
  expect(page.list()[0]).toMatchObject({ state: "waiting", failed: "offline", sends: [] });
  expect(canUndo(page.list()[0], page.list(), t.w.now)).toBe("back");
  t.w.now += 60 * MIN; t.w.net = "ok";
  const later = t.open();
  await later.look();
  await later.work(true);
  await t.round(later);
  expect(later.list()[0].state).toBe("applied");
  expect(t.kept("P11").end).toBe("gone");
}, 60_000);

test("a new key takes this one's place in the browser: a tap that waits goes from it, and one that was done can be undone from it", async () => {
  const t = await world(), page = t.open();
  await t.tap(page, { act: "done" }, "P11");
  t.w.net = "offline";
  await page.tap({ act: "done" }, t.thing("N10"));
  await t.sent(page);
  t.w.net = "ok";
  const other = await t.add(), next = t.open(other), drop = await page.give(next);
  expect([...t.ls.m.keys()].filter((n) => n.startsWith(`${ACT_KEY}${t.sender.id}`))).toHaveLength(2); // the old one goes on until the new is in use
  drop();
  expect([...t.ls.m.keys()].every((n) => n.startsWith(`${ACT_KEY}${other.id}:`))).toBe(true);
  await next.look();
  expect(next.list().map((x) => x.state)).toEqual(["waiting", "applied"]);
  await next.work(true);
  await t.round(next);
  expect([next.list()[0].state, t.kept("N10").end]).toEqual(["applied", "done"]);
  await next.undo(next.list()[1].id, t.thing("P11"));
  await t.sent(next);
  await t.round(next);
  expect([next.list()[0].state, t.kept("P11").end]).toEqual(["applied", undefined]);
}, 60_000);

test("one that changed at home since is refused in home's words, and the list then shows it as it is", async () => {
  const t = await world(), one = t.open(), before = t.thing("P11");
  await t.tap(one, { act: "later", day: dayOn(2) }, "P11");
  t.ls.m.clear(); // another browser of his did that one
  const page = t.open();
  expect(await page.tap({ act: "done" }, before)).toBe("kept");
  await t.sent(page);
  expect(await t.round(page)).toBe(true);
  expect(page.list()[0]).toMatchObject({ state: "refused", why: "It changed since you saw it" });
  expect(t.thing("P11").back).toBe(dayOn(2));
}, 60_000);

test("what a page keeps says nothing of the thing or the tap, and another device's is not read", async () => {
  const t = await world(), page = t.open();
  await t.tap(page, { act: "done" }, "P11");
  // All there is beside the sealed part: whose tap it is and its number, both made at random, and when it was written.
  const [[name, raw], ...more] = [...t.ls.m], { iv, ct, ...rest } = JSON.parse(raw);
  expect(more).toEqual([]);
  expect(name).toBe(`${ACT_KEY}${t.sender.id}:${page.list()[0].id}`);
  expect(page.list()[0].id).toMatch(/^[0-9a-f]{24}$/);
  expect(rest).toEqual({ w: expect.any(Number) });
  // The sealed part isn't the plain words in base64, and opens with this device's key and no other.
  expect(fromBase64(iv)).toHaveLength(12);
  expect(() => JSON.parse(new TextDecoder().decode(fromBase64(ct)))).toThrow();
  const again = t.open(), other = t.open({ ...t.sender, box: await makeBoxPair() });
  await again.look();
  await other.look();
  expect(again.list()).toMatchObject([{ on: { act: "done" } }]);
  expect(other.list()).toEqual([]);
}, 60_000);
