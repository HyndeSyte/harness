// A tap is taken in before anything else of it is settled, and every word it has to hear is kept in its own file until his
// site has taken it (link/act.ts). The record keeper does nothing here: how a tap ends is site-act.test.ts.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SiteActs } from "../rootfs/opt/cain/link/act";
import { ACT_SAID, type ActOn, UNDO_DAYS } from "../rootfs/opt/cain/surface/shared/act";
import { signWithDevice } from "../rootfs/opt/cain/surface/shared/answer";
import { canonical } from "../rootfs/opt/cain/surface/shared/canonical";
import { clean, DAY, type Dev, errs, home as rigged, type Home, mended, MIN, REAL_FS } from "./act-rig";

afterEach(clean);
const home = async () => { const t = await rigged(); t.h.keeper = false; return t; };
const LATE = "Too late", full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
const sent = async (t: Home, d: Dev, on: ActOn = { act: "done" }, k = "P11") => { const act = await t.sign(d, on, k); return { act, n: await t.send(d, act), nonce: act.t.nonce }; };
const apart = (t: Home) => Object.values(t.store.state().stuck ?? {}).sort((a, b) => a.seq - b.seq).map((s) => (s.env as any).message.nonce as string);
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
    const t = await home(), d = await t.pin(), all: { n: string; nonce: string }[] = [], act = t.store.saveState.bind(t.store), moved: boolean[] = [];
    for (let i = 0; i < 200; i++) all.push(await sent(t, d));
    t.store.saveState = (s) => { if (s.cursor !== t.store.state().cursor) moved.push(Object.keys(t.kept()).length >= t.h.entries.filter((e) => e.seq <= s.cursor).length); act(s); };
    await t.tick();
    expect([t.h.entries.length, Object.keys(t.kept()).length, moved.length > 0, moved.every(Boolean), t.h.heard.size]).toEqual([0, 200, true, true, 0]);
    await later(t, 5);
    expect(t.h.heard.size).toBe(0);
    for (const { nonce } of all) ends(t, nonce);
    await later(t, 6);
    expect(all.filter(({ n }) => t.h.heard.get(n) !== "applied")).toEqual([]);
    expect(Object.values(t.kept()).filter((k) => k.due.length)).toEqual([]);
  }, 300_000);
  // Home can write nothing: nothing moves. Only its taps' folder can't be written: they wait apart. Neither costs a tap its time.
  for (const all of [true, false]) test(`${all ? "home can write nothing" : "no tap can be written"} for an hour: the alarm follows, and with room again it is taken in, in time`, async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d);
    const b = await sent(t, d, { act: "done" }, "L001");
    mock.module("node:fs", () => ({ ...REAL_FS, openSync: (...x: any[]) => { if (x[1] !== "r" && (all || /[\\/]acts[\\/]/.test(String(x[0])))) throw full(); return (REAL_FS.openSync as any)(...x); } }));
    for (let i = 0; i < 13; i++) { await t.tick().catch(() => {}); t.h.now += 5 * MIN; }
    expect([t.h.entries.length, t.h.heard.size, t.h.alarms.length > 0]).toEqual([all ? 2 : 0, 0, true]);
    mended();
    await later(t, 2);
    expect([t.h.entries.length, apart(t), !!t.kept()[a.nonce]?.t, !!t.kept()[b.nonce]?.t, t.h.heard.size]).toEqual([0, [], true, true, 0]);
  }, 300_000);
  // One file that can't be read for good, or can't be saved: its own fault, so it waits apart, and only what depends on it waits
  // with it: the same tap sent again, a later tap on the same thing, an undo of it.
  for (const [what, call, code] of [["read", "readFileSync", "EIO"], ["saved", "openSync", "EACCES"], ["put in its place", "renameSync", "EPERM"]] as const)
    test(`one tap's file can't be ${what} for good: it waits apart with what depends on it, a restart or not, and all else goes in at once`, async () => {
      const t = await home(), d = await t.pin(), act = await t.sign(d, { act: "done" }, "P11");
      if (call === "readFileSync") { await t.send(d, act); await t.tick(); }
      errs(call, (p) => p.includes(act.t.nonce), code);
      const a = await t.send(d, act), same = await sent(t, d), b = await sent(t, d, { act: "done" }, "L001"), u = await sent(t, d, { act: "undo", undoes: act.t.nonce });
      await t.tick();
      expect([t.h.entries.length, apart(t), [b, same, u].map((x) => existsSync(t.own(x.nonce)))]).toEqual([0, [a, same.n, u.n], [true, false, false]]);
      await later(t, 5);
      const n = await t.send(d, act);                                            // his page sends the same tap again
      t.restart();
      await later(t, 8);
      const c = await sent(t, d, { act: "done" }, "L001");
      await t.tick();
      expect([t.h.entries.length, apart(t), existsSync(t.own(c.nonce)), t.said(a), t.said(n)]).toEqual([0, [a, same.n, u.n, n], true, null, null]);
      expect(t.h.alarms.length > 0).toBe(true);
      mended();
      t.h.now += 30 * MIN;
      for (let i = 0; i < 4; i++) await later(t);
      expect([apart(t), [a, n].map((x) => Object.hasOwn(t.kept()[act.t.nonce].on, x)), !!t.kept()[act.t.nonce].t, t.kept()[u.nonce].undoes, !!t.kept()[same.nonce].t]).toEqual([[], [true, true], true, act.t.nonce, true]);
      expect([t.kept()[act.t.nonce].seq < t.kept()[same.nonce].seq, t.kept()[same.nonce].seq < t.kept()[u.nonce].seq, [a, n, same.n, u.n].map((x) => t.said(x))]).toEqual([true, true, [null, null, null, null]]);
    }, 300_000);
  test("its file took its place and the folder's sync failed: it isn't taken in until a sync that holds, and so with acts itself", async () => {
    for (const which of [/acts$/, /cain-act-[^\\/]*$/]) {
      const t = await home(), d = await t.pin(), a = await sent(t, d), at: string[] = [];
      let bad = true;
      t.h.sync = (dir) => { at.push(dir); if (bad && which.test(dir)) throw full(); };
      await t.tick().catch(() => {}); await later(t);
      expect(t.h.entries.length + apart(t).length).toBe(1);
      bad = false; at.length = 0;
      await later(t, 2);
      expect([t.h.entries.length, apart(t), !!t.kept()[a.nonce].t, at.some((x) => which.test(x))]).toEqual([0, [], true, true]);
    }
  }, 300_000);
  test("home stops just before a tap's file takes its place: nothing half written is left, and the tap is taken in", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d), left = () => readdirSync(join(t.dir, "acts")).filter((x) => x.endsWith(".tmp"));
    await t.tick();
    writeFileSync(`${t.own(a.nonce)}.tmp`, "{ half");
    writeFileSync(`${t.own("0".repeat(32))}.tmp`, "{ half");
    t.restart();
    expect(left()).toEqual([]);
    await t.tick();
    expect(Object.keys(t.kept())).toEqual([a.nonce]);
  }, 300_000);
  test("one tap's file can't be saved: another refused as too late still reads so on his site", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d);
    await t.tick();
    ends(t, a.nonce);
    errs("renameSync", (p) => p.includes(a.nonce), "EIO");
    t.h.up = [{ nonce: a.n, state: "applied", why: null }];
    const tick = t.tick, b = await sent(t, d);
    t.h.now += 11 * MIN;
    await tick().catch(() => {});
    expect(t.said(b.n)).toBe(LATE);
  }, 300_000);
  test("a tap on his list that waits apart holds no message he types after it", async () => {
    const t = await home(), d = await t.pin(), act = await t.sign(d, { act: "done" }, "P11");
    errs("openSync", (p) => p.includes(act.t.nonce), "EACCES");
    const a = await t.send(d, act);
    await t.tick();
    expect([apart(t), t.h.posts]).toEqual([[a], 0]);
    await t.send(d, "what is next?");
    await t.tick();
    expect([t.h.entries.length, t.h.posts]).toEqual([0, 1]);   // its post was tried (the rig's Discord refuses it)
  }, 300_000);
  test("a good tap whose device wasn't on the list at the first look is judged again, not refused as another's", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d), read = t.store.devices.bind(t.store);
    let first = true;
    const signer = SiteActs.prototype.signer;
    SiteActs.prototype.signer = function (n) { if (first) { first = false; t.store.devices = () => { t.store.devices = read; return []; }; } return signer.call(this, n); };
    try { await t.tick(); } finally { SiteActs.prototype.signer = signer; }
    expect([first, t.said(a.n), t.h.entries.length + apart(t).length]).toEqual([false, null, 1]);
    await later(t);
    expect([t.h.entries.length, apart(t), !!t.kept()[a.nonce].t]).toEqual([0, [], true]);
  }, 300_000);
  test("what fails is home's own, not the tap's: none is taken past, however long", async () => {
    const t = await home(), d = await t.pin(), act = await t.sign(d, { act: "done" }, "P11");
    await t.send(d, act); await sent(t, d);
    errs("readFileSync", (p) => /devices\.json$/.test(p), "EIO");
    await later(t, 12).catch(() => {});
    expect(t.h.entries.length).toBe(2);
    mended();
    await later(t);
    expect(t.h.entries.length).toBe(0);
  }, 300_000);
  test("another device's tap under a used nonce is refused, and holds nothing", async () => {
    const t = await home(), d = await t.pin(), other = await t.pin(), a = await sent(t, d);
    await t.tick();
    const act = await t.sign(other, { act: "done" }, "L001"), same = { ...act.t, nonce: a.nonce };
    const n = await t.send(other, { ...act, t: same, sig: await signWithDevice(other.key, new TextEncoder().encode(canonical(same))) }), b = await sent(t, d);
    await t.tick();
    expect([t.h.entries.length, t.said(n), t.kept()[a.nonce].by, !!t.kept()[b.nonce]]).toEqual([0, ACT_SAID.not, d.b64, true]);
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
  test("one file that can't be saved: the marks of the others still go, and it leaves nothing behind", async () => {
    const t = await home(), d = await t.pin(), a = await sent(t, d), b = await sent(t, d);
    await t.tick();
    ends(t, a.nonce); ends(t, b.nonce);
    errs("renameSync", (p) => p.includes(a.nonce), "EIO");
    await later(t, 2);
    expect([t.kept()[a.nonce].due, t.kept()[b.nonce].due, readdirSync(join(t.dir, "acts")).filter((x) => x.endsWith(".tmp"))]).toEqual([[a.n], [], []]);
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
