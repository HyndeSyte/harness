// A tap is taken in before anything else of it is settled, and every word it has to hear is kept in its own file until his
// site has taken it (link/act.ts). The record keeper does nothing here: how a tap ends is site-act.test.ts.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACT_SAID, type ActOn, UNDO_DAYS } from "../rootfs/opt/cain/surface/shared/act";
import { clean, DAY, type Dev, home as rigged, type Home, mended, MIN, REAL_FS } from "./act-rig";

afterEach(clean);
const home = async () => { const t = await rigged(); t.h.keeper = false; return t; };
const LATE = "Too late", full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
const sent = async (t: Home, d: Dev, on: ActOn = { act: "done" }) => { const act = await t.sign(d, on, "P11"); return { act, n: await t.send(d, act), nonce: act.t.nonce }; };
const later = async (t: Home, n = 1) => { for (let i = 0; i < n; i++) { t.h.now += 6 * MIN; await t.tick(); } };
// It ended, as the keeper's word ends it.
const ends = (t: Home, nonce: string) => { const { t: _, sent: __, ...k } = t.kept()[nonce]; writeFileSync(t.own(nonce), JSON.stringify({ ...k, end: "applied", due: Object.keys(k.on) })); };

describe("taken in before all else", () => {
  test("an App without the part that takes taps: one that comes is refused at once, and never kept without an end", async () => {
    const t = await rigged(undefined, false), d = await t.pin(), a = await sent(t, d);
    await t.tick(); await later(t);
    expect([t.h.entries.length, t.h.heard.get(a.n), Object.keys(t.kept()), t.queued()]).toEqual([0, ACT_SAID.home, [], []]);
  }, 300_000);
  test("two hundred in one poll: each has its file before the queue moves, none is late however slow the keeper, and every one gets its word", async () => {
    const t = await home(), d = await t.pin(), all: { n: string; nonce: string }[] = [], act = t.store.saveState.bind(t.store), moved: number[] = [];
    for (let i = 0; i < 200; i++) all.push(await sent(t, d));
    t.store.saveState = (s) => { moved.push(Object.keys(t.kept()).length); act(s); };
    await t.tick();
    expect([t.h.entries.length, Object.keys(t.kept()).length, Math.min(...moved), t.h.heard.size]).toEqual([0, 200, 200, 0]);
    await later(t, 5);
    expect(t.h.heard.size).toBe(0);
    for (const { nonce } of all) ends(t, nonce);
    await later(t, 6);
    expect(all.filter(({ n }) => t.h.heard.get(n) !== "applied")).toEqual([]);
    expect(Object.values(t.kept()).filter((k) => k.due.length)).toEqual([]);
  }, 300_000);
  test("a disk nearly full for an hour: the queue doesn't move, the alarm follows, and with room again it is told", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d);
    mock.module("node:fs", () => ({ ...REAL_FS, openSync: (...x: any[]) => { if (/[\\/]acts[\\/]/.test(String(x[0]))) throw full(); return (REAL_FS.openSync as any)(...x); } }));
    for (let i = 0; i < 13; i++) { await t.tick().catch(() => {}); t.h.now += 5 * MIN; }
    expect([t.h.entries.length, t.h.heard.size, t.h.alarms.length > 0]).toEqual([1, 0, true]);
    mended();
    await later(t);
    expect([t.h.entries.length, t.h.heard.get(a.n)]).toEqual([0, LATE]);
  }, 300_000);
  test("sixty that came too late: no cap drops a word", async () => {
    const t = await home(), d = await t.pin(), all: { n: string }[] = [];
    for (let i = 0; i < 60; i++) all.push(await sent(t, d));
    t.h.now += 11 * MIN;
    await t.tick(); await later(t, 3);
    expect(all.filter(({ n }) => t.h.heard.get(n) !== LATE)).toEqual([]);
  }, 300_000);
  test("it comes again in a new message, past its time: waited for, and it gets the end it has", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d);
    await t.tick();
    t.h.now += 20 * MIN;
    const b = await t.send(d, a.act);
    await t.tick();
    expect([t.said(a.n), t.said(b)]).toEqual([null, null]);
    ends(t, a.nonce);
    await later(t, 2);
    const c = await t.send(d, a.act);
    await t.tick();
    expect([a.n, b, c].map((n) => t.said(n))).toEqual(["applied", "applied", "applied"]);
    expect(Object.keys(t.kept())).toEqual([a.nonce]);
  }, 300_000);
  test("the link's own files are damaged: every word is made again from the tap's file", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d), queue = [...t.h.entries];
    t.h.site = false;
    await t.tick();
    ends(t, a.nonce);
    for (const f of ["site-state.json", "site.json"]) writeFileSync(join(t.dir, f), "{");
    t.h.entries = queue; t.h.now += 11 * MIN; t.h.site = true;
    t.restart();
    await later(t, 2);
    expect([t.said(a.n), t.h.entries.length]).toEqual(["applied", 0]);
  }, 300_000);
  test("its own file is damaged: a copy is set aside, he is never told it isn't saved, and the next tap is taken in", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d);
    await t.tick();
    writeFileSync(t.own(a.nonce), "{ half");
    const b = await sent(t, d);
    await later(t, 2);
    expect([REAL_FS.readFileSync(t.own(a.nonce).replace(/json$/, "bad"), "utf8"), !!t.kept()[b.nonce]]).toEqual(["{ half", true]);
    expect([null, ACT_SAID.lost] as (string | null)[]).toContain(t.said(a.n));
  }, 300_000);
  for (const late of [true, false]) test(`home stops after every write of one ${late ? "too late" : "in time"}: one file, and its word is not lost`, async () => {
    const t = await home(), d = await t.pin();
    let stops = 0;
    for (let at = 1; ; at++) {
      let writes = 0;
      const a = await sent(t, d);
      if (late) t.h.now += 11 * MIN;
      mock.module("node:fs", () => ({ ...REAL_FS, renameSync: (...x: any[]) => {
        if (t.h.dead) throw new Error("home has stopped");
        (REAL_FS.renameSync as any)(...x);
        if (++writes === at) { t.h.dead = true; throw new Error("home has stopped"); }
      }, openSync: (...x: any[]) => { if (t.h.dead) throw new Error("home has stopped"); return (REAL_FS.openSync as any)(...x); } }));
      await t.tick().catch(() => {});
      mended();
      const stopped = t.h.dead;
      if (stopped) { stops++; t.restart(); await t.tick(); }
      await later(t, 2);
      const k = t.kept()[a.nonce];
      expect([at, t.said(a.n), !!k.t, k.due, t.h.entries.length]).toEqual([at, late ? LATE : null, !late, [], 0]);
      if (!stopped) break;
    }
    expect(stops).toBeGreaterThan(1);
  }, 300_000);
});

describe("a mark, and when a file goes", () => {
  test("a word stays marked until his site has taken that upload", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d);
    await t.tick();
    ends(t, a.nonce);
    t.h.site = false;
    await later(t, 2); t.restart(); await later(t);
    expect(t.kept()[a.nonce].due).toEqual([a.n]);
    t.h.site = true;
    await later(t, 2);
    expect([t.kept()[a.nonce].due, t.h.heard.get(a.n)]).toEqual([[], "applied"]);
  }, 300_000);
  test("only an ended tap whose word is taken is cleared, by age, and none by a clock that jumped", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d), b = await sent(t, d);
    await t.tick();
    ends(t, a.nonce);
    await later(t, 2);
    const at = t.h.now, files = () => Object.keys(t.kept()).sort();
    t.h.now += 400 * DAY;
    await t.tick(); await t.tick();
    expect(files()).toEqual([a.nonce, b.nonce].sort());
    t.h.now = at + (UNDO_DAYS + 1) * DAY;
    const c = await sent(t, await t.pin());                             // the jump ended the first device
    await later(t, 2);
    expect([files().includes(a.nonce), files().includes(c.nonce)]).toEqual([false, true]);
  }, 300_000);
});
